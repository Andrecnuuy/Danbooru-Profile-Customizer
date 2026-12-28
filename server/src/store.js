// Reads and writes the PROFILES_DB tables (profiles + history).

import { canMediaFor } from './auth.js';
import { parseStored } from './validate.js';
import { validateNameCss } from './namestyle.js';
import { hmacHex, now } from './util.js';

export async function getProfileRow(env, userId) {
  return env.PROFILES_DB.prepare('SELECT * FROM profiles WHERE user_id = ?').bind(userId).first();
}

/** True when this profile row is a temporary one (made by the admin for somebody who has not registered). */
export async function isTemp(env, userId) {
  return !!(await env.PROFILES_DB.prepare('SELECT 1 AS x FROM profile_temp WHERE user_id = ?').bind(userId).first());
}

export async function ipHash(env, ip) {
  return (await hmacHex(env.PASSKEY_PEPPER || 'x', 'ip:' + ip)).slice(0, 16);
}

/** What the userscript receives. */
export function publicView(env, row) {
  const canMedia = canMediaFor(env, row.level);
  return {
    user_id: row.user_id,
    user_name: row.user_name,
    level_string: row.level_string,
    can_gif: canMedia,
    can_bgm: canMedia,
    version: row.version,
    updated_at: row.updated_at,
    profile: checkedNameStyle(parseStored(row.data)),
  };
}

/** A stored custom name style goes out only if it still passes the check. */
function checkedNameStyle(profile) {
  if (profile.name_style !== 'custom') return profile;
  const { css } = validateNameCss(profile.name_css);
  if (css) return { ...profile, name_css: css };
  const { name_style, name_css, ...rest } = profile;
  return rest;
}

/**
 * Creates or replaces a profile and appends a history entry in one batch.
 * `level` is { level, level_string, name, checkedAt } (may contain nulls).
 * `temp`: true marks the row as a temporary profile, false removes the mark, undefined leaves it as it is.
 * Returns { changed, version }.
 */
export async function saveProfile(env, { userId, profile, level, actor, action, ip, existing, disabled, temp }) {
  const t = now();
  const data = JSON.stringify(profile);
  const before = existing ? existing.data : null;
  const changed = before !== data;
  const isDisabled = disabled === undefined ? (existing ? existing.disabled : 0) : disabled ? 1 : 0;
  const hash = await ipHash(env, ip);

  const stmts = [];
  if (existing) {
    stmts.push(
      env.PROFILES_DB.prepare(
        `UPDATE profiles SET data = ?, user_name = ?, level = ?, level_string = ?, level_checked_at = ?, disabled = ?,
           version = version + ?, updated_at = ? WHERE user_id = ?`
      ).bind(data, level.name ?? existing.user_name, level.level ?? existing.level, level.level_string ?? existing.level_string, level.checkedAt ?? existing.level_checked_at, isDisabled, changed ? 1 : 0, t, userId)
    );
  } else {
    stmts.push(
      env.PROFILES_DB.prepare(
        `INSERT INTO profiles (user_id, data, user_name, level, level_string, level_checked_at, disabled, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      ).bind(userId, data, level.name ?? null, level.level ?? null, level.level_string ?? null, level.checkedAt ?? null, isDisabled, t, t)
    );
  }
  if (changed) {
    stmts.push(
      env.PROFILES_DB.prepare(
        'INSERT INTO history (user_id, action, actor, before_data, after_data, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).bind(userId, action || (existing ? 'update' : 'create'), actor, before, data, hash, t)
    );
  }
  if (temp === true) stmts.push(env.PROFILES_DB.prepare('INSERT OR IGNORE INTO profile_temp (user_id, created_at) VALUES (?, ?)').bind(userId, t));
  else if (temp === false) stmts.push(env.PROFILES_DB.prepare('DELETE FROM profile_temp WHERE user_id = ?').bind(userId));
  await env.PROFILES_DB.batch(stmts);
  return { changed, version: existing ? existing.version + (changed ? 1 : 0) : 1 };
}

export async function deleteProfile(env, { userId, actor, action, ip, existing }) {
  if (!existing) return { deleted: false };
  const hash = await ipHash(env, ip);
  await env.PROFILES_DB.batch([
    env.PROFILES_DB.prepare('DELETE FROM profiles WHERE user_id = ?').bind(userId),
    env.PROFILES_DB.prepare('DELETE FROM profile_temp WHERE user_id = ?').bind(userId),
    env.PROFILES_DB.prepare(
      'INSERT INTO history (user_id, action, actor, before_data, after_data, ip_hash, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?)'
    ).bind(userId, action || 'delete', actor, existing.data, hash, now()),
  ]);
  return { deleted: true };
}

/** Updates only the cached level fields of an existing profile (no history entry). */
export async function updateLevel(env, userId, level) {
  if (level.level === null || level.level === undefined) return;
  await env.PROFILES_DB.prepare(
    'UPDATE profiles SET level = ?, level_string = ?, level_checked_at = ?, user_name = COALESCE(?, user_name) WHERE user_id = ?'
  )
    .bind(level.level, level.level_string, level.checkedAt, level.name, userId)
    .run();
}
