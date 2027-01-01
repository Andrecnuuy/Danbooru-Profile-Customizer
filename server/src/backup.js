// Weekly backup by dmail, export, and restore.
//
// What is backed up: every profile row and every passkey hash (the passkeys are HMAC hashes, useless without the
// PASSKEY_PEPPER secret, so keep a copy of that secret somewhere safe). The history is not in the dmail copy
// because it grows without limit; the full export in /admin includes it.

import { sendDmail } from './danbooru.js';
import { builtinMedalStatements } from './schema.js';
import { now } from './util.js';
import { parseCdnUrl, parseSource } from './validate.js';

const FORMAT = 'dpc-backup';
const CHUNK_CHARS = 44000; // Danbooru dmail bodies are limited to 50,000 characters
const MAX_PARTS = 5; // Danbooru allows a burst of 5 dmails for the bot account
const WEEK = 7 * 86400;
const RULE_SETTINGS = ['site_rules', 'tag_rules'];

const adminId = (env) => Number(env.ADMIN_USER_ID) || 1371593;

// ---------------------------------------------------------------- meta

async function getMeta(env, key) {
  const row = await env.PROFILES_DB.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first();
  return row ? row.value : null;
}

async function setMeta(env, key, value) {
  await env.PROFILES_DB.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').bind(key, String(value)).run();
}

export async function backupStatus(env) {
  return {
    last_backup_at: Number(await getMeta(env, 'last_backup_at')) || null,
    last_attempt_at: Number(await getMeta(env, 'last_backup_attempt_at')) || null,
    last_status: (await getMeta(env, 'last_backup_status')) || 'never',
    last_detail: (await getMeta(env, 'last_backup_detail')) || '',
  };
}

/** Remembers that a full copy left the server (downloaded by the agent script or by the admin). */
export async function recordBackup(env, who, backup) {
  const t = now();
  await setMeta(env, 'last_backup_at', t);
  await setMeta(env, 'last_backup_attempt_at', t);
  await setMeta(env, 'last_backup_status', 'ok');
  await setMeta(env, 'last_backup_detail', `Downloaded by ${who}: ${backup.profiles.length} profiles, ${backup.passkeys.length} passkeys.`);
}

// ---------------------------------------------------------------- build / encode / decode

export async function buildBackup(env, { includeHistory = false } = {}) {
  const profiles = (await env.PROFILES_DB.prepare('SELECT * FROM profiles ORDER BY user_id').all()).results;
  const passkeys = (await env.KEYS_DB.prepare('SELECT user_id, passkey_hash, created_at, last_used_at FROM passkeys ORDER BY user_id').all()).results;
  const grants = (await env.KEYS_DB.prepare('SELECT * FROM grants ORDER BY user_id').all()).results;
  const requests = (await env.KEYS_DB.prepare('SELECT * FROM passkey_requests ORDER BY user_id').all()).results;
  // Asset records (script 1.5.0). A server that has not created the table yet simply has none.
  let assets = [];
  try {
    assets = (await env.PROFILES_DB.prepare('SELECT * FROM assets ORDER BY asset_id').all()).results;
  } catch { /* table not there yet */ }
  // Medal definitions and badge data (script 1.6.0).
  let medal_defs = [];
  let badge_data = [];
  try {
    medal_defs = (await env.PROFILES_DB.prepare('SELECT * FROM medal_defs ORDER BY sort, id').all()).results;
    badge_data = (await env.PROFILES_DB.prepare('SELECT * FROM badge_data ORDER BY user_id, kind').all()).results;
  } catch { /* tables not there yet */ }
  // Tag badges and badge update requests (script 1.7.0).
  let tag_badges = [];
  let tag_holders = [];
  let bur_requests = [];
  let bur_votes = [];
  try {
    tag_badges = (await env.PROFILES_DB.prepare('SELECT * FROM tag_badges ORDER BY tag').all()).results;
    tag_holders = (await env.PROFILES_DB.prepare('SELECT * FROM tag_holders ORDER BY tag, user_id').all()).results;
    bur_requests = (await env.PROFILES_DB.prepare('SELECT * FROM bur_requests ORDER BY id').all()).results;
    bur_votes = (await env.PROFILES_DB.prepare('SELECT * FROM bur_votes ORDER BY request_id, voter_id').all()).results;
  } catch { /* tables not there yet */ }
  // Which profile rows are temporary ones (script 1.8.0).
  let profile_temp = [];
  try {
    profile_temp = (await env.PROFILES_DB.prepare('SELECT * FROM profile_temp ORDER BY user_id').all()).results;
  } catch { /* table not there yet */ }
  // Friends, profile comments, reports and edit pauses (script 1.9.0).
  const social = {};
  for (const table of ['social_settings', 'friend_requests', 'friends', 'profile_likes', 'profile_visits', 'profile_counts', 'profile_comments', 'profile_reports', 'comment_reports', 'profile_limits', 'forum_topics', 'forum_posts', 'forum_mentions', 'forum_seen', 'emojis', 'profile_suggestions', 'suggestion_votes', 'suggest_blocked']) {
    try {
      social[table] = (await env.PROFILES_DB.prepare(`SELECT * FROM ${table}`).all()).results;
    } catch { social[table] = []; /* table not there yet */ }
  }
  // Tags voted out of the badges (script 2.2.0). The scan bot's queue and finds are not saved: a new scan makes them again.
  let tag_exclusions = [];
  try {
    tag_exclusions = (await env.PROFILES_DB.prepare('SELECT * FROM tag_exclusions ORDER BY tag').all()).results;
  } catch { /* table not there yet */ }
  // Advanced badges (script 2.5.0).
  let adv_badges = [];
  try {
    adv_badges = (await env.PROFILES_DB.prepare('SELECT * FROM adv_badges ORDER BY id').all()).results;
  } catch { /* table not there yet */ }
  const backup = { format: FORMAT, version: 1, created_at: now(), profiles, passkeys, grants, requests, assets, medal_defs, badge_data, tag_badges, tag_holders, bur_requests, bur_votes, tag_exclusions, adv_badges, profile_temp, ...social };
  // The numbers of the Rules tab (2.7.0) and the tag badge numbers, only when they were ever changed.
  const rules = (await env.KEYS_DB.prepare(`SELECT key, value FROM settings WHERE key IN (${RULE_SETTINGS.map(() => '?').join(',')}) ORDER BY key`).bind(...RULE_SETTINGS).all()).results;
  if (rules.length) backup.rule_settings = Object.fromEntries(rules.map((r) => [r.key, r.value]));
  if (includeHistory) {
    backup.history = (await env.PROFILES_DB.prepare('SELECT * FROM history ORDER BY id').all()).results;
    try {
      backup.asset_history = (await env.PROFILES_DB.prepare('SELECT * FROM asset_history ORDER BY id').all()).results;
    } catch { /* table not there yet */ }
  }
  return backup;
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipeThrough(bytes, stream) {
  const writer = stream.writable.getWriter();
  writer.write(bytes).catch(() => {});
  writer.close().catch(() => {});
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

export async function encodeBackup(backup) {
  const gz = await pipeThrough(new TextEncoder().encode(JSON.stringify(backup)), new CompressionStream('gzip'));
  return bytesToBase64(gz);
}

/**
 * Accepts either plain backup JSON, or the text of the backup dmails (all parts, any order, rendered or raw).
 * Returns { backup } or { error }.
 */
export async function decodeBackupText(text) {
  const t = String(text || '').trim();
  if (!t) return { error: 'Nothing to restore: paste the backup text or choose a file.' };
  try {
    if (t.startsWith('{')) {
      return checkBackup(JSON.parse(t));
    }
    const parts = new Map();
    let total = 0;
    for (const m of t.matchAll(/DPC1\.(\d+)\.(\d+)\.([A-Za-z0-9+/=]+)/g)) {
      parts.set(Number(m[1]), m[3]);
      total = Math.max(total, Number(m[2]));
    }
    if (!parts.size) return { error: 'Could not find any backup data in that text.' };
    const missing = [];
    for (let i = 1; i <= total; i++) if (!parts.has(i)) missing.push(i);
    if (missing.length) return { error: `The backup is incomplete: part ${missing.join(', ')} of ${total} is missing.` };
    const b64 = [...parts.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]).join('');
    const json = new TextDecoder().decode(await pipeThrough(base64ToBytes(b64), new DecompressionStream('gzip')));
    return checkBackup(JSON.parse(json));
  } catch (e) {
    return { error: 'That text is not a valid backup (' + (e && e.message ? e.message : 'unreadable') + ').' };
  }
}

function checkBackup(b) {
  if (!b || b.format !== FORMAT || !Array.isArray(b.profiles) || !Array.isArray(b.passkeys)) {
    return { error: 'That is not a Profile Customizer backup.' };
  }
  return { backup: b };
}

// ---------------------------------------------------------------- send by dmail

/**
 * Sends the backup to the admin account. With force=false it only runs when the last successful backup is older than a week
 * (the cron trigger calls it every day, so a failed attempt is retried the next day).
 */
export async function runBackup(env, { force = false } = {}) {
  const t = now();
  const last = Number(await getMeta(env, 'last_backup_at')) || 0;
  if (!force && t - last < WEEK - 3600) return { skipped: true };

  await setMeta(env, 'last_backup_attempt_at', t);
  const finish = async (status, detail, ok) => {
    await setMeta(env, 'last_backup_status', status);
    await setMeta(env, 'last_backup_detail', detail);
    if (ok) await setMeta(env, 'last_backup_at', t);
    return { ok, status, detail };
  };

  const backup = await buildBackup(env);
  if (!backup.profiles.length && !backup.passkeys.length) return finish('empty', 'Nothing to back up yet.', true);

  const payload = await encodeBackup(backup);
  const chunks = [];
  for (let i = 0; i < payload.length; i += CHUNK_CHARS) chunks.push(payload.slice(i, i + CHUNK_CHARS));
  const day = new Date(t * 1000).toISOString().slice(0, 10);

  if (chunks.length > MAX_PARTS) {
    const warn = await sendDmail(
      env,
      adminId(env),
      `profile customizer backup too big (${day})`,
      `The database has grown too big to back up by dmail (${chunks.length} parts, the limit is ${MAX_PARTS}).\n\n` +
        `Use "npx wrangler d1 export" for both databases, or the "Download full export" button in /database.`
    );
    return finish('too_big', `${chunks.length} parts needed, limit is ${MAX_PARTS}.` + (warn.ok ? ' Warning dmail sent.' : ''), false);
  }

  for (let i = 0; i < chunks.length; i++) {
    const n = i + 1;
    const body =
      `profile customizer backup, part ${n} of ${chunks.length}\n` +
      `created ${new Date(t * 1000).toISOString()}, ${backup.profiles.length} profiles, ${backup.passkeys.length} passkeys\n\n` +
      `To restore: open /admin on your server, go to the Backup tab, paste ALL the parts and press Restore.\n\n` +
      `[code]\nDPC1.${n}.${chunks.length}.${chunks[i]}\n[/code]`;
    const sent = await sendDmail(env, adminId(env), `profile customizer backup ${day} (part ${n}/${chunks.length})`, body);
    if (!sent.ok) {
      return finish('failed', `Part ${n} of ${chunks.length} could not be sent: ${sent.message || sent.status}`, false);
    }
  }
  return finish('ok', `${chunks.length} dmail${chunks.length === 1 ? '' : 's'}, ${backup.profiles.length} profiles, ${backup.passkeys.length} passkeys.`, true);
}

// ---------------------------------------------------------------- restore

const isId = (n) => Number.isSafeInteger(n) && n > 0;
const optInt = (n) => (Number.isSafeInteger(n) ? n : null);

/** The profile database was restored, the passkey database was not. Any other error means that nothing was changed. */
export class PartialRestoreError extends Error {
  name = 'PartialRestoreError';
}

/**
 * mode "merge":   write the backup's rows over the current ones, keep everything else.
 * mode "replace": delete all current profiles and passkeys first.
 * Every restored profile also gets a history entry, so a restore can itself be undone.
 * Each database gets everything in one batch, so it is either restored completely or left as it was.
 */
export async function restoreBackup(env, backup, mode) {
  const t = now();
  const warnings = [];
  const profiles = [];
  for (const p of backup.profiles) {
    let ok = p && isId(p.user_id) && typeof p.data === 'string';
    if (ok) {
      try {
        const v = JSON.parse(p.data);
        ok = v !== null && typeof v === 'object' && !Array.isArray(v);
      } catch {
        ok = false;
      }
    }
    if (ok) profiles.push(p);
    else warnings.push(`Skipped a profile row${p && p.user_id ? ` (user ${p.user_id})` : ''}: invalid data.`);
  }
  const passkeys = [];
  for (const k of backup.passkeys) {
    if (k && isId(k.user_id) && typeof k.passkey_hash === 'string' && /^[0-9a-f]{64}$/.test(k.passkey_hash)) passkeys.push(k);
    else warnings.push(`Skipped a passkey row${k && k.user_id ? ` (user ${k.user_id})` : ''}: invalid data.`);
  }

  const existing = new Map((await env.PROFILES_DB.prepare('SELECT user_id, data FROM profiles').all()).results.map((r) => [r.user_id, r.data]));
  // The admin's current passkey always survives a restore, so restoring can never lock the admin out.
  const adminKey = await env.KEYS_DB.prepare('SELECT user_id, passkey_hash, created_at, last_used_at FROM passkeys WHERE user_id = ?').bind(adminId(env)).first();

  const grants = Array.isArray(backup.grants) ? backup.grants.filter((g) => g && isId(g.user_id)) : null;
  const requests = Array.isArray(backup.requests) ? backup.requests.filter((r) => r && isId(r.user_id) && typeof r.status === 'string') : null;

  // Older backups have no asset records: leave that table alone rather than emptying it.
  const assetRows = Array.isArray(backup.assets)
    ? backup.assets.filter((a) => a && isId(a.asset_id) && typeof a.md5 === 'string' && /^[0-9a-f]{32}$/.test(a.md5) && ['g', 's', 'q', 'e'].includes(a.rating) && typeof a.tags === 'string')
    : null;

  // Older backups have no medals or badge data: leave those tables alone.
  const isJsonText = (v, type) => {
    if (typeof v !== 'string' || v.length > 60000) return false;
    try {
      const j = JSON.parse(v);
      return type === 'array' ? Array.isArray(j) : !!j && typeof j === 'object' && !Array.isArray(j);
    } catch { return false; }
  };
  const medalRows = Array.isArray(backup.medal_defs)
    ? backup.medal_defs.filter((d) => d && typeof d.id === 'string' && /^[a-z][a-z0-9_]{1,31}$/.test(d.id) && typeof d.name === 'string' && ['progress', 'once'].includes(d.kind) && ['stat', 'tag', 'search'].includes(d.source) && typeof d.req === 'string' && isJsonText(d.levels, 'array') && isJsonText(d.icons, 'array'))
    : null;
  const badgeRows = Array.isArray(backup.badge_data)
    ? backup.badge_data.filter((b) => b && isId(b.user_id) && ['own', 'temp'].includes(b.kind) && isJsonText(b.stats, 'object') && isJsonText(b.extra, 'object') && isJsonText(b.feedback, 'array'))
    : null;

  // Tag badges (1.7.0): the four tables go together; older backups have none of them and leave the tables alone.
  const TAG = /^[^\s,*\u0000-\u001F\u007F]{1,100}$/u;
  const CATS = ['copyright', 'character', 'artist', 'general', 'meta', 'advanced'];
  const tierOk = ['share', 'top5pct', 'top1pct', 'top10', 'top3', 'top1', 'honorary'];
  const burKinds = ['rename', 'exclude', 'restore', 'badge'];
  const burOk = ['open', 'applied', 'rejected', 'tie', 'expired'];
  const tagBadgeRows = Array.isArray(backup.tag_badges)
    ? backup.tag_badges.filter((b) => b && typeof b.tag === 'string' && TAG.test(b.tag) && CATS.includes(b.category) && typeof b.name === 'string' && b.name && typeof b.icon === 'string' && b.icon)
    : null;
  const tagHolderRows = tagBadgeRows && Array.isArray(backup.tag_holders)
    ? backup.tag_holders.filter((h) => h && isId(h.user_id) && typeof h.tag === 'string' && TAG.test(h.tag) && Number.isSafeInteger(h.count) && tierOk.includes(h.tier))
    : null;
  const burRows = tagBadgeRows && Array.isArray(backup.bur_requests)
    ? backup.bur_requests.filter((r) => r && isId(r.id) && typeof r.tag === 'string' && typeof r.new_name === 'string' && typeof r.new_icon === 'string' && typeof r.old_name === 'string' && typeof r.old_icon === 'string' && isId(r.requested_by) && Number.isSafeInteger(r.ends_at) && burOk.includes(r.status))
    : null;
  const voteRows = burRows && Array.isArray(backup.bur_votes)
    ? backup.bur_votes.filter((v) => v && isId(v.request_id) && isId(v.voter_id) && [-1, 0, 1].includes(v.vote))
    : null;

  // Friends, comments, reports and pauses (1.9.0): each table is restored only when the backup has it.
  const listOf = (name, ok) => (Array.isArray(backup[name]) ? backup[name].filter((r) => r && typeof r === 'object' && ok(r)) : null);
  const socialSettingRows = listOf('social_settings', (r) => isId(r.user_id));
  const friendRequestRows = listOf('friend_requests', (r) => isId(r.from_id) && isId(r.to_id) && r.from_id !== r.to_id);
  const friendRows = listOf('friends', (r) => isId(r.a_id) && isId(r.b_id) && r.a_id < r.b_id);
  const likeRows = listOf('profile_likes', (r) => isId(r.profile_id) && isId(r.liker_id));
  const visitRows = listOf('profile_visits', (r) => isId(r.profile_id) && (r.visitor_id === 0 || isId(r.visitor_id)) && Number.isSafeInteger(r.visits));
  const countRows = listOf('profile_counts', (r) => isId(r.user_id) && Number.isSafeInteger(r.visits));
  const commentRows = listOf('profile_comments', (r) => isId(r.profile_id) && isId(r.author_id) && typeof r.body === 'string' && r.body && r.body.length <= 2000);
  const reportRows = listOf('profile_reports', (r) => isId(r.target_id) && isId(r.reporter_id) && typeof r.element === 'string' && typeof r.problem === 'string');
  const commentReportRows = listOf('comment_reports', (r) => isId(r.comment_id) && isId(r.profile_id) && isId(r.author_id) && isId(r.reporter_id) && typeof r.body === 'string' && typeof r.reason === 'string');
  const limitRows = listOf('profile_limits', (r) => isId(r.user_id) && Number.isSafeInteger(r.until));
  const topicRows = listOf('forum_topics', (r) => isId(r.id) && isId(r.author_id) && typeof r.title === 'string' && r.title);
  const postRows = listOf('forum_posts', (r) => isId(r.id) && isId(r.topic_id) && isId(r.author_id) && typeof r.body === 'string' && r.body && r.body.length <= 20000);
  const mentionRows = listOf('forum_mentions', (r) => isId(r.post_id) && isId(r.topic_id) && typeof r.name_key === 'string' && r.name_key);
  const seenRows = listOf('forum_seen', (r) => isId(r.user_id) && isId(r.post_id));
  const emojiRows = listOf('emojis', (r) => isId(r.owner_id) && typeof r.name === 'string' && /^[a-z0-9_]{3,32}$/.test(r.name) && typeof r.url === 'string' && !parseCdnUrl(r.url, 'image').error && parseSource(r.src));
  const suggestionRows = listOf('profile_suggestions', (r) => isId(r.id) && isId(r.target_id) && isId(r.author_id) && typeof r.reason === 'string' && isJsonText(r.changes, 'object') && isJsonText(r.before, 'object') && Number.isSafeInteger(r.ends_at) && ['open', 'applied', 'rejected', 'cancelled'].includes(r.status));
  const suggestionVoteRows = listOf('suggestion_votes', (r) => isId(r.suggestion_id) && isId(r.voter_id) && [-1, 0, 1].includes(r.vote));
  const suggestBlockRows = listOf('suggest_blocked', (r) => isId(r.user_id));

  // Lists of statements, run at the very end as one batch (one transaction) per database.
  const profileStmts = [];
  const keyStmts = [];
  if (mode === 'replace') {
    for (const [table, rows] of [['social_settings', socialSettingRows], ['friend_requests', friendRequestRows], ['friends', friendRows], ['profile_likes', likeRows], ['profile_visits', visitRows], ['profile_counts', countRows], ['profile_comments', commentRows], ['profile_reports', reportRows], ['comment_reports', commentReportRows], ['profile_limits', limitRows], ['forum_topics', topicRows], ['forum_posts', postRows], ['forum_mentions', mentionRows], ['forum_seen', seenRows], ['emojis', emojiRows], ['profile_suggestions', suggestionRows], ['suggestion_votes', suggestionVoteRows], ['suggest_blocked', suggestBlockRows]]) {
      if (rows) profileStmts.push(env.PROFILES_DB.prepare(`DELETE FROM ${table}`));
    }
    if (tagBadgeRows) {
      profileStmts.push(env.PROFILES_DB.prepare('DELETE FROM tag_badges'));
      profileStmts.push(env.PROFILES_DB.prepare('DELETE FROM tag_holders'));
      profileStmts.push(env.PROFILES_DB.prepare('DELETE FROM bur_requests'));
      profileStmts.push(env.PROFILES_DB.prepare('DELETE FROM bur_votes'));
      if (Array.isArray(backup.tag_exclusions)) profileStmts.push(env.PROFILES_DB.prepare('DELETE FROM tag_exclusions'));
      if (Array.isArray(backup.adv_badges)) profileStmts.push(env.PROFILES_DB.prepare('DELETE FROM adv_badges'));
    }
    if (medalRows) profileStmts.push(env.PROFILES_DB.prepare('DELETE FROM medal_defs'));
    if (badgeRows) profileStmts.push(env.PROFILES_DB.prepare('DELETE FROM badge_data'));
    if (assetRows) profileStmts.push(env.PROFILES_DB.prepare('DELETE FROM assets'));
    profileStmts.push(env.PROFILES_DB.prepare('DELETE FROM profiles'));
    profileStmts.push(env.PROFILES_DB.prepare('DELETE FROM profile_temp'));
    keyStmts.push(env.KEYS_DB.prepare('DELETE FROM passkeys'));
    // Older backups have no grants/requests: leave those tables alone rather than emptying them.
    if (grants) keyStmts.push(env.KEYS_DB.prepare('DELETE FROM grants'));
    if (requests) keyStmts.push(env.KEYS_DB.prepare('DELETE FROM passkey_requests'));
  }

  profileStmts.push(
    profiles.flatMap((p) => [
      env.PROFILES_DB.prepare(
        `INSERT OR REPLACE INTO profiles (user_id, data, user_name, level, level_string, level_checked_at, disabled, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        p.user_id,
        p.data,
        typeof p.user_name === 'string' ? p.user_name : null,
        optInt(p.level),
        typeof p.level_string === 'string' ? p.level_string : null,
        optInt(p.level_checked_at),
        p.disabled ? 1 : 0,
        optInt(p.version) || 1,
        optInt(p.created_at) || t,
        optInt(p.updated_at) || t
      ),
      env.PROFILES_DB.prepare(
        'INSERT INTO history (user_id, action, actor, before_data, after_data, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)'
      ).bind(p.user_id, 'restore', 'admin', existing.get(p.user_id) ?? null, p.data, t),
    ])
  );

  // Temporary profile marks (1.8.0): a restored profile is temporary only if the backup says so (an older backup has no temporary profiles).
  const tempIds = new Set(Array.isArray(backup.profile_temp) ? backup.profile_temp.filter((r) => r && isId(r.user_id)).map((r) => r.user_id) : []);
  profileStmts.push(
    profiles.map((p) =>
      tempIds.has(p.user_id)
        ? env.PROFILES_DB.prepare('INSERT OR REPLACE INTO profile_temp (user_id, created_at) VALUES (?, ?)').bind(p.user_id, t)
        : env.PROFILES_DB.prepare('DELETE FROM profile_temp WHERE user_id = ?').bind(p.user_id)
    )
  );

  keyStmts.push(
    passkeys.map((k) =>
      env.KEYS_DB.prepare('INSERT OR REPLACE INTO passkeys (user_id, passkey_hash, created_at, last_used_at) VALUES (?, ?, ?, ?)').bind(
        k.user_id,
        k.passkey_hash,
        optInt(k.created_at) || t,
        optInt(k.last_used_at)
      )
    )
  );

  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
  if (assetRows) {
    profileStmts.push(
      assetRows.map((a) =>
        env.PROFILES_DB.prepare(
          'INSERT OR REPLACE INTO assets (asset_id, md5, rating, tags, version, locked, updated_by, updated_by_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(a.asset_id, a.md5, a.rating, str(a.tags, 20000), optInt(a.version) || 1, a.locked ? 1 : 0, optInt(a.updated_by), str(a.updated_by_name, 64), optInt(a.created_at) || t, optInt(a.updated_at) || t)
      )
    );
  }
  if (medalRows) {
    profileStmts.push(
      medalRows.map((d) =>
        env.PROFILES_DB.prepare(
          `INSERT OR REPLACE INTO medal_defs (id, name, level_names, kind, source, req, levels, icons, unit, description, flavor, effect, enabled, sort, built_in, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(d.id, str(d.name, 48), isJsonText(d.level_names, 'array') ? d.level_names : '', d.kind, d.source, str(d.req, 200), d.levels, d.icons, str(d.unit, 40) || '', str(d.description, 200) || '', str(d.flavor, 160) || '', d.effect === 'tiers' ? 'tiers' : 'tint', d.enabled === 0 || d.enabled === false ? 0 : 1, optInt(d.sort) ?? 100, d.built_in ? 1 : 0, optInt(d.created_at) || t, optInt(d.updated_at) || t)
      )
    );
    // A restore never leaves out the built-in medals.
    profileStmts.push(builtinMedalStatements(env.PROFILES_DB));
  }
  if (badgeRows) {
    profileStmts.push(
      badgeRows.map((b) =>
        env.PROFILES_DB.prepare(
          `INSERT OR REPLACE INTO badge_data (user_id, kind, user_name, stats, extra, feedback, scanned_by, scanned_by_name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(b.user_id, b.kind, str(b.user_name, 64), b.stats, b.extra, b.feedback, optInt(b.scanned_by), str(b.scanned_by_name, 64), optInt(b.created_at) || t, optInt(b.updated_at) || t)
      )
    );
  }
  if (tagBadgeRows) {
    profileStmts.push(
      tagBadgeRows.map((b) =>
        env.PROFILES_DB.prepare(
          'INSERT OR REPLACE INTO tag_badges (tag, category, name, icon, flavor, named_by, named_by_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(b.tag, b.category, str(b.name, 48), str(b.icon, 400), str(b.flavor, 160) || '', optInt(b.named_by), str(b.named_by_name, 64), optInt(b.created_at) || t, optInt(b.updated_at) || t)
      )
    );
  }
  if (tagHolderRows) {
    profileStmts.push(
      tagHolderRows.map((h) =>
        env.PROFILES_DB.prepare(
          'INSERT OR REPLACE INTO tag_holders (user_id, tag, count, total, rank, tier, hidden, scanned_by, honorary, uploaders, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(h.user_id, h.tag, h.count, optInt(h.total), optInt(h.rank), h.tier, h.hidden ? 1 : 0, optInt(h.scanned_by), h.honorary ? 1 : 0, optInt(h.uploaders), optInt(h.created_at) || t, optInt(h.updated_at) || t)
      )
    );
  }
  if (burRows) {
    profileStmts.push(
      burRows.map((r) =>
        env.PROFILES_DB.prepare(
          `INSERT OR REPLACE INTO bur_requests (id, tag, new_name, new_icon, old_name, old_icon, requested_by, requested_by_name, created_at, ends_at, status, score, decided_at, kind, reason, category, old_flavor, new_flavor, need, total)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(r.id, r.tag, str(r.new_name, 48), str(r.new_icon, 400), str(r.old_name, 48), str(r.old_icon, 400), r.requested_by, str(r.requested_by_name, 64), optInt(r.created_at) || t, r.ends_at, r.status, optInt(r.score) || 0, optInt(r.decided_at), burKinds.includes(r.kind) ? r.kind : 'rename', str(r.reason, 200), CATS.includes(r.category) ? r.category : null, typeof r.old_flavor === 'string' ? str(r.old_flavor, 160) : null, typeof r.new_flavor === 'string' ? str(r.new_flavor, 160) : null, optInt(r.need), optInt(r.total))
      )
    );
  }
  const advRows = tagBadgeRows && Array.isArray(backup.adv_badges)
    ? backup.adv_badges.filter((a) => a && isId(a.id) && a.key === `adv:${a.id}` && typeof a.terms === 'string' && typeof a.emoji === 'string' && typeof a.search === 'string'
      && isId(a.need) && isId(a.hon_need) && ['counting', 'counted', 'live', 'rejected'].includes(a.state) && isId(a.created_by) && typeof a.name === 'string' && typeof a.icon === 'string')
    : null;
  if (advRows) {
    // the counts are not in the backup: a badge that was being given out is counted again (a live one keeps its holders until its next count)
    profileStmts.push(
      advRows.map((a) =>
        env.PROFILES_DB.prepare(
          `INSERT OR REPLACE INTO adv_badges (id, key, terms, emoji, search, need_tags, not_tags, need, hon_need, state, note, total, created_by, created_by_name, name, icon, flavor, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(a.id, a.key, str(a.terms, 2500), str(a.emoji, 32), str(a.search, 400), str(a.need_tags, 2500) || '', str(a.not_tags, 2500) || '', a.need, a.hon_need,
          a.state === 'counted' ? 'counting' : a.state, str(a.note, 400), optInt(a.total), a.created_by, str(a.created_by_name, 64), str(a.name, 48), str(a.icon, 400), str(a.flavor, 160), optInt(a.created_at) || t, optInt(a.updated_at) || t)
      )
    );
    profileStmts.push(env.PROFILES_DB.prepare(
      `INSERT OR IGNORE INTO tag_census (tag, category, state, requested_by, requested_at, updated_at, approval)
       SELECT key, 'advanced', 'queued', created_by, ?, ?, 'approved' FROM adv_badges WHERE state != 'rejected'`
    ).bind(t, t));
  }
  if (tagBadgeRows && Array.isArray(backup.tag_exclusions)) {
    const rows = backup.tag_exclusions.filter((e) => e && typeof e.tag === 'string' && TAG.test(e.tag));
    profileStmts.push(
      rows.map((e) =>
        env.PROFILES_DB.prepare('INSERT OR REPLACE INTO tag_exclusions (tag, category, name, icon, reason, excluded_by, request_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(e.tag, CATS.includes(e.category) ? e.category : null, str(e.name, 48), str(e.icon, 400), str(e.reason, 200), str(e.excluded_by, 16) || 'vote', optInt(e.request_id), optInt(e.created_at) || t)
      )
    );
  }
  if (voteRows) {
    profileStmts.push(
      voteRows.map((v) =>
        env.PROFILES_DB.prepare('INSERT OR REPLACE INTO bur_votes (request_id, voter_id, vote, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
          .bind(v.request_id, v.voter_id, v.vote, optInt(v.created_at) || t, optInt(v.updated_at) || t)
      )
    );
  }
  if (socialSettingRows) {
    profileStmts.push(socialSettingRows.map((r) =>
      env.PROFILES_DB.prepare('INSERT OR REPLACE INTO social_settings (user_id, friends_public, comments_on, visit_private, updated_at) VALUES (?, ?, ?, ?, ?)').bind(r.user_id, r.friends_public ? 1 : 0, r.comments_on === 0 ? 0 : 1, r.visit_private ? 1 : 0, optInt(r.updated_at) || t)));
  }
  if (likeRows) {
    profileStmts.push(likeRows.map((r) => env.PROFILES_DB.prepare('INSERT OR REPLACE INTO profile_likes (profile_id, liker_id, created_at) VALUES (?, ?, ?)').bind(r.profile_id, r.liker_id, optInt(r.created_at) || t)));
  }
  if (visitRows) {
    profileStmts.push(visitRows.map((r) => env.PROFILES_DB.prepare('INSERT OR REPLACE INTO profile_visits (profile_id, visitor_id, visitor_name, visits, last_at) VALUES (?, ?, ?, ?, ?)').bind(r.profile_id, r.visitor_id, str(r.visitor_name, 64), r.visits, optInt(r.last_at) || t)));
  }
  if (countRows) {
    profileStmts.push(countRows.map((r) => env.PROFILES_DB.prepare('INSERT OR REPLACE INTO profile_counts (user_id, visits) VALUES (?, ?)').bind(r.user_id, r.visits)));
  }
  if (friendRequestRows) {
    profileStmts.push(friendRequestRows.map((r) =>
      env.PROFILES_DB.prepare('INSERT OR REPLACE INTO friend_requests (from_id, to_id, from_name, created_at) VALUES (?, ?, ?, ?)').bind(r.from_id, r.to_id, str(r.from_name, 64), optInt(r.created_at) || t)));
  }
  if (friendRows) {
    profileStmts.push(friendRows.map((r) =>
      env.PROFILES_DB.prepare('INSERT OR REPLACE INTO friends (a_id, b_id, a_name, b_name, created_at) VALUES (?, ?, ?, ?, ?)').bind(r.a_id, r.b_id, str(r.a_name, 64), str(r.b_name, 64), optInt(r.created_at) || t)));
  }
  if (commentRows) {
    profileStmts.push(commentRows.map((r) =>
      env.PROFILES_DB.prepare('INSERT OR REPLACE INTO profile_comments (id, profile_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(isId(r.id) ? r.id : null, r.profile_id, r.author_id, str(r.author_name, 64), r.body, optInt(r.created_at) || t)));
  }
  if (reportRows) {
    const okStatus = ['open', 'dismissed', 'resolved', 'limited'];
    profileStmts.push(reportRows.map((r) =>
      env.PROFILES_DB.prepare(
        `INSERT OR REPLACE INTO profile_reports (id, target_id, target_name, reporter_id, reporter_name, element, src, problem, note, status, admin_note, limit_hours, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(isId(r.id) ? r.id : null, r.target_id, str(r.target_name, 64), r.reporter_id, str(r.reporter_name, 64), str(r.element, 24), str(r.src, 40), str(r.problem, 12), str(r.note, 300), okStatus.includes(r.status) ? r.status : 'dismissed', str(r.admin_note, 200), optInt(r.limit_hours), optInt(r.created_at) || t, optInt(r.decided_at))));
  }
  if (commentReportRows) {
    const okStatus = ['open', 'dismissed', 'resolved', 'deleted'];
    profileStmts.push(commentReportRows.map((r) =>
      env.PROFILES_DB.prepare(
        `INSERT OR REPLACE INTO comment_reports (id, comment_id, profile_id, profile_name, author_id, author_name, reporter_id, reporter_name, body, reason, note, status, admin_note, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(isId(r.id) ? r.id : null, r.comment_id, r.profile_id, str(r.profile_name, 64), r.author_id, str(r.author_name, 64), r.reporter_id, str(r.reporter_name, 64), str(r.body, 600) || '', str(r.reason, 12), str(r.note, 200), okStatus.includes(r.status) ? r.status : 'dismissed', str(r.admin_note, 200), optInt(r.created_at) || t, optInt(r.decided_at))));
  }
  if (limitRows) {
    profileStmts.push(limitRows.map((r) =>
      env.PROFILES_DB.prepare('INSERT OR REPLACE INTO profile_limits (user_id, until, reason, report_id, created_at) VALUES (?, ?, ?, ?, ?)').bind(r.user_id, r.until, str(r.reason, 200), optInt(r.report_id), optInt(r.created_at) || t)));
  }
  if (topicRows) {
    profileStmts.push(topicRows.map((r) =>
      env.PROFILES_DB.prepare(
        `INSERT OR REPLACE INTO forum_topics (id, title, category, author_id, author_name, sticky, locked, posts, created_at, updated_at, last_user_id, last_user_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(r.id, str(r.title, 120), str(r.category, 20) || 'general', r.author_id, str(r.author_name, 64), r.sticky ? 1 : 0, r.locked ? 1 : 0, optInt(r.posts) || 0, optInt(r.created_at) || t, optInt(r.updated_at) || t, optInt(r.last_user_id), str(r.last_user_name, 64))));
  }
  if (postRows) {
    profileStmts.push(postRows.map((r) =>
      env.PROFILES_DB.prepare('INSERT OR REPLACE INTO forum_posts (id, topic_id, author_id, author_name, body, created_at, edited_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(r.id, r.topic_id, r.author_id, str(r.author_name, 64), r.body, optInt(r.created_at) || t, optInt(r.edited_at))));
  }
  if (mentionRows) {
    profileStmts.push(mentionRows.map((r) =>
      env.PROFILES_DB.prepare('INSERT OR REPLACE INTO forum_mentions (post_id, topic_id, name_key, kind) VALUES (?, ?, ?, ?)').bind(r.post_id, r.topic_id, str(r.name_key, 64), r.kind === 'quote' ? 'quote' : 'mention')));
  }
  if (seenRows) {
    profileStmts.push(seenRows.map((r) => env.PROFILES_DB.prepare('INSERT OR REPLACE INTO forum_seen (user_id, post_id) VALUES (?, ?)').bind(r.user_id, r.post_id)));
  }
  if (emojiRows) {
    profileStmts.push(emojiRows.map((r) =>
      env.PROFILES_DB.prepare('INSERT OR REPLACE INTO emojis (name, owner_id, owner_name, url, src, animated, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(r.name, r.owner_id, str(r.owner_name, 64), r.url, r.src, r.animated ? 1 : 0, optInt(r.created_at) || t, optInt(r.updated_at) || t)));
  }
  if (suggestionRows) {
    profileStmts.push(suggestionRows.map((r) =>
      env.PROFILES_DB.prepare(
        `INSERT OR REPLACE INTO profile_suggestions (id, target_id, target_name, author_id, author_name, reason, changes, before, created_at, ends_at, status, score, note, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(r.id, r.target_id, str(r.target_name, 64), r.author_id, str(r.author_name, 64), str(r.reason, 300), r.changes, r.before, optInt(r.created_at) || t, r.ends_at, r.status, Number.isSafeInteger(r.score) ? r.score : 0, str(r.note, 300), optInt(r.decided_at))));
  }
  if (suggestionVoteRows) {
    profileStmts.push(suggestionVoteRows.map((r) =>
      env.PROFILES_DB.prepare('INSERT OR REPLACE INTO suggestion_votes (suggestion_id, voter_id, voter_name, vote, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(r.suggestion_id, r.voter_id, str(r.voter_name, 64), r.vote, optInt(r.created_at) || t, optInt(r.updated_at) || t)));
  }
  if (suggestBlockRows) {
    profileStmts.push(suggestBlockRows.map((r) => env.PROFILES_DB.prepare('INSERT OR REPLACE INTO suggest_blocked (user_id, created_at) VALUES (?, ?)').bind(r.user_id, optInt(r.created_at) || t)));
  }
  if (grants) {
    keyStmts.push(
      grants.map((g) =>
        env.KEYS_DB.prepare(
          'INSERT OR REPLACE INTO grants (user_id, media, source, level, level_string, name, checked_at, refresh_requested_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(g.user_id, g.media ? 1 : 0, g.source === 'admin' ? 'admin' : 'agent', optInt(g.level), str(g.level_string, 40), str(g.name, 64), optInt(g.checked_at), optInt(g.refresh_requested_at), optInt(g.updated_at) || t)
      )
    );
  }
  if (requests) {
    const okStatus = ['pending', 'issued', 'sent', 'failed', 'dismissed'];
    keyStmts.push(
      requests.map((r) =>
        env.KEYS_DB.prepare(
          'INSERT OR REPLACE INTO passkey_requests (user_id, user_name, status, issued_by, member_no, requested_at, issued_at, sent_at, last_error, attempts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(r.user_id, str(r.user_name, 64), okStatus.includes(r.status) ? r.status : 'dismissed', r.issued_by === 'admin' ? 'admin' : r.issued_by === 'agent' ? 'agent' : r.issued_by === 'worker' ? 'worker' : null, optInt(r.member_no), optInt(r.requested_at) || t, optInt(r.issued_at), optInt(r.sent_at), str(r.last_error, 300), optInt(r.attempts) || 0)
      )
    );
  }

  if (adminKey) {
    keyStmts.push(
      env.KEYS_DB.prepare('INSERT OR REPLACE INTO passkeys (user_id, passkey_hash, created_at, last_used_at) VALUES (?, ?, ?, ?)')
        .bind(adminKey.user_id, adminKey.passkey_hash, adminKey.created_at, adminKey.last_used_at)
    );
  }

  // The rule numbers: a backup without them (an older one, or nothing was changed) leaves the current ones alone.
  for (const key of RULE_SETTINGS) {
    const value = backup.rule_settings && backup.rule_settings[key];
    if (typeof value !== 'string' || value.length > 20000) continue;
    try { JSON.parse(value); } catch { continue; }
    keyStmts.push(env.KEYS_DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(key, value));
  }

  // Profiles first: this is the bigger batch, so the likelier one to fail, and then nothing has changed anywhere. The other way round, a
  // failure would leave live profiles with old passkeys, locking out everybody who got a passkey after the backup was made.
  // D1 refuses an empty batch (merging an empty backup).
  if (profileStmts.flat().length) await env.PROFILES_DB.batch(profileStmts.flat());
  try {
    if (keyStmts.flat().length) await env.KEYS_DB.batch(keyStmts.flat());
  } catch (err) {
    throw new PartialRestoreError(
      'Only part of the backup was restored. Restored: profiles and everything that belongs to them (pictures, medals, badges, friends, comments, reports). ' +
        'Not restored: passkeys, media permissions and passkey requests, which are still as they were before. ' +
        `Run the same restore again to finish it, that is safe. Reason: ${err.message}`
    );
  }

  return { profiles: profiles.length, temp_profiles: profiles.filter((p) => tempIds.has(p.user_id)).length, passkeys: passkeys.length, grants: grants ? grants.length : 0, requests: requests ? requests.length : 0, assets: assetRows ? assetRows.length : 0, medals: medalRows ? medalRows.length : 0, badges: badgeRows ? badgeRows.length : 0, tag_badges: tagBadgeRows ? tagBadgeRows.length : 0, bur_requests: burRows ? burRows.length : 0, friends: friendRows ? friendRows.length : 0, comments: commentRows ? commentRows.length : 0, warnings };
}
