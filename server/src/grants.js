// Settings, the "media allowed" grants (GIF + BGM), and the helpers that depend on the verification mode.

import { now } from './util.js';

/** "manual" (default): the admin hands out passkeys. "bot": the Worker dmails them itself (blocked by Danbooru today). */
export const isManual = (env) => env.VERIFY_MODE !== 'bot';

export function minMediaLevel(env) {
  const n = Number(env.MIN_MEDIA_LEVEL);
  return Number.isFinite(n) && n > 0 ? n : 35;
}

export function canMediaFor(env, level) {
  return typeof level === 'number' && level >= minMediaLevel(env);
}

// ---------------------------------------------------------------- settings

export async function getSetting(env, key, def = null) {
  const row = await env.KEYS_DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return row ? row.value : def;
}

export async function setSetting(env, key, value) {
  await env.KEYS_DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(key, String(value)).run();
}

/** Passkey verification is on unless the admin switched it off. */
export async function verificationOn(env) {
  return (await getSetting(env, 'verification', 'on')) !== 'off';
}

/**
 * A verified account owns a passkey that was really delivered: the admin's script (or the admin) marked the dmail as sent.
 * Passkeys without a request record (restored from an old backup, bot mode) count as delivered too.
 * Verified accounts always need their passkey, even while verification is switched off for new people.
 */
export async function isVerified(env, userId) {
  const row = await env.KEYS_DB.prepare(
    `SELECT 1 AS x FROM passkeys p LEFT JOIN passkey_requests r ON r.user_id = p.user_id
      WHERE p.user_id = ? AND (r.user_id IS NULL OR r.status = 'sent')`
  )
    .bind(userId)
    .first();
  return !!row;
}

/** Which of these user ids are verified (one query for a whole page of the list). */
export async function verifiedAmong(env, ids) {
  if (!ids.length) return new Set();
  const marks = ids.map(() => '?').join(',');
  const r = await env.KEYS_DB.prepare(
    `SELECT p.user_id AS id FROM passkeys p LEFT JOIN passkey_requests r ON r.user_id = p.user_id
      WHERE p.user_id IN (${marks}) AND (r.user_id IS NULL OR r.status = 'sent')`
  )
    .bind(...ids)
    .all();
  return new Set(r.results.map((x) => x.id));
}

const ONLINE_WINDOW = 180; // seconds; the agent polls every 30-60 s

export async function scriptSeenAt(env) {
  return Number(await getSetting(env, 'script_seen_at', '0')) || 0;
}

export async function scriptOnline(env) {
  return now() - (await scriptSeenAt(env)) < ONLINE_WINDOW;
}

// ---------------------------------------------------------------- grants

export async function getGrant(env, userId) {
  return env.KEYS_DB.prepare('SELECT * FROM grants WHERE user_id = ?').bind(userId).first();
}

/** The level numbers stored in the profile row only exist for gating: media allowed = at least MIN_MEDIA_LEVEL. */
export function effectiveLevel(env, g) {
  const media = !!(g && g.media);
  const level = media ? Math.max(minMediaLevel(env), (g && g.level) || 0) : 0;
  const label = g && g.level_string ? g.level_string : media ? 'media allowed' : null;
  return { level, level_string: label, media };
}

/** The name the admin typed when issuing a passkey by hand (or the name sent with the passkey request). */
export async function requestedName(env, userId) {
  const r = await env.KEYS_DB.prepare('SELECT user_name FROM passkey_requests WHERE user_id = ?').bind(userId).first();
  return r && r.user_name ? r.user_name : null;
}

/**
 * Profiles that have no name yet (the person was added by hand, or the agent was not running) take the name from the passkey
 * request / grant. Fills the given rows in place and saves the names, so the list heals itself the next time it is opened.
 */
export async function healNames(env, rows) {
  const missing = rows.filter((r) => !r.user_name).map((r) => r.user_id);
  if (!missing.length) return;
  const marks = missing.map(() => '?').join(',');
  const fromReq = await env.KEYS_DB.prepare(`SELECT user_id, user_name FROM passkey_requests WHERE user_id IN (${marks}) AND user_name IS NOT NULL AND user_name != ''`).bind(...missing).all();
  const fromGrant = await env.KEYS_DB.prepare(`SELECT user_id, name AS user_name FROM grants WHERE user_id IN (${marks}) AND name IS NOT NULL AND name != ''`).bind(...missing).all();
  const names = new Map();
  for (const r of fromReq.results) names.set(r.user_id, r.user_name);
  for (const r of fromGrant.results) names.set(r.user_id, r.user_name); // the name the agent read from Danbooru wins
  for (const row of rows) {
    const n = names.get(row.user_id);
    if (!row.user_name && n) {
      row.user_name = n;
      await env.PROFILES_DB.prepare('UPDATE profiles SET user_name = ? WHERE user_id = ? AND (user_name IS NULL OR user_name = \'\')').bind(n, row.user_id).run();
    }
  }
}

async function mirrorToProfile(env, userId, g) {
  const eff = effectiveLevel(env, g);
  const name = g.name || (await requestedName(env, userId));
  await env.PROFILES_DB.prepare(
    'UPDATE profiles SET level = ?, level_string = ?, level_checked_at = ?, user_name = COALESCE(?, user_name) WHERE user_id = ?'
  )
    .bind(eff.level, eff.level_string, g.checked_at || g.updated_at, name || null, userId)
    .run();
}

/** Level facts reported by the agent (it can reach Danbooru). An admin override is kept, the facts are still recorded. */
export async function applyAgentLevel(env, userId, { name, level, level_string }) {
  const t = now();
  const g = await getGrant(env, userId);
  const lvl = typeof level === 'number' && Number.isFinite(level) ? level : null;
  // An unknown level (the lookup failed) changes nothing; an admin decision is never overridden.
  const media = g && g.source === 'admin' ? g.media : lvl !== null ? (lvl >= minMediaLevel(env) ? 1 : 0) : g ? g.media : 0;
  const cleanName = typeof name === 'string' && name.trim() ? name.trim().replace(/_/g, ' ').slice(0, 64) : null;
  const str = typeof level_string === 'string' && level_string.trim() ? level_string.trim().slice(0, 40) : null;
  await env.KEYS_DB.prepare(
    `INSERT INTO grants (user_id, media, source, level, level_string, name, checked_at, refresh_requested_at, updated_at)
     VALUES (?, ?, 'agent', ?, ?, ?, ?, NULL, ?)
     ON CONFLICT(user_id) DO UPDATE SET media = excluded.media, level = excluded.level, level_string = excluded.level_string,
       name = COALESCE(excluded.name, name), checked_at = excluded.checked_at, refresh_requested_at = NULL, updated_at = excluded.updated_at`
  )
    .bind(userId, media, lvl, str, cleanName, t, t)
    .run();
  const fresh = await getGrant(env, userId);
  await mirrorToProfile(env, userId, fresh);
  return fresh;
}

/** The admin decides by hand (overrides the agent's level check). */
export async function setMediaByAdmin(env, userId, media) {
  const t = now();
  await env.KEYS_DB.prepare(
    `INSERT INTO grants (user_id, media, source, updated_at) VALUES (?, ?, 'admin', ?)
     ON CONFLICT(user_id) DO UPDATE SET media = excluded.media, source = 'admin', updated_at = excluded.updated_at`
  )
    .bind(userId, media ? 1 : 0, t)
    .run();
  const fresh = await getGrant(env, userId);
  await mirrorToProfile(env, userId, fresh);
  return fresh;
}

/** "Level refresh" button: the agent re-checks this user's Danbooru level on its next poll. */
export async function requestLevelRefresh(env, userId) {
  const t = now();
  await env.KEYS_DB.prepare(
    `INSERT INTO grants (user_id, media, source, updated_at, refresh_requested_at) VALUES (?, 0, 'agent', ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET refresh_requested_at = excluded.refresh_requested_at`
  )
    .bind(userId, t, t)
    .run();
}

export async function pendingLevelChecks(env, limit = 20) {
  const r = await env.KEYS_DB.prepare('SELECT user_id FROM grants WHERE refresh_requested_at IS NOT NULL ORDER BY refresh_requested_at LIMIT ?').bind(limit).all();
  return r.results.map((x) => x.user_id);
}

/** Manual-mode replacement for the Danbooru level lookup. Same shape as levelFor() in auth.js. */
export async function manualLevel(env, userId, cached, nameHint) {
  const g = await getGrant(env, userId);
  const eff = effectiveLevel(env, g);
  const known = (g && g.name) || (cached && cached.user_name) || (await requestedName(env, userId)) || nameHint || null;
  return {
    level: eff.level,
    level_string: eff.level_string,
    name: known,
    checkedAt: g ? g.checked_at || g.updated_at : null,
    refreshed: false,
  };
}
