// Medals, feedback badges and temporary profiles (script 1.6.0).
//
//  * medal_defs: the list of medals (the 7 built-in ones + whatever the admin adds). Progression medals have 4 levels, one-time medals have one.
//  * badge_data: the numbers behind a person's medals, sent by the person's OWN script ("own"), or by a visitor's scan of somebody who does
//    not use the script, or has not sent theirs yet ("temp"). The viewer's script decides the medal levels from these numbers and the definitions, so
//    changing a threshold on the /database site changes every profile at once. Own data always buries temporary data.
//  * feedback: the people who left positive feedback, shown as small profile pictures (taken from their customizer profile, if they have one).

import { MEDAL_EFFECTS, STAT_SOURCES } from './medals_builtin.js';
import { siteStats } from './visits.js';
import { fail, json, now, rateLimit, tooMany } from './util.js';

export const LIMITS = { maxFeedback: 300, maxName: 48, maxFlavor: 160, tempRefreshSeconds: 6 * 3600, maxDefs: 60, listPage: 50 };

/** Numbers read from a Danbooru profile page. null = not visible / not shared. */
export const STAT_KEYS = ['uploads', 'approvals', 'post_changes', 'translated_posts', 'note_changes', 'flags'];
/**
 * More numbers of the profile's statistics table (script 2.2.2), for medals the admin makes: only saved when they were read (an old script does not send them,
 * and a number that could not be read is left out instead of being stored as "unknown" on every profile).
 */
export const STAT_KEYS_MORE = [
  'deleted_posts', 'favorites', 'votes_posts', 'votes_comments', 'votes_forum_posts', 'favorite_groups', 'wiki_changes', 'artist_changes', 'commentary_changes',
  'pool_changes', 'forum_posts', 'comments', 'commented_posts', 'appeals', 'feedback_positive', 'feedback_neutral', 'feedback_negative', 'past_names', 'level_rank',
];

const MAX_NUMBER = 1e9;
export const isCount = (n) => Number.isSafeInteger(n) && n >= 0 && n <= MAX_NUMBER;
export const isId = (n) => Number.isSafeInteger(n) && n > 0 && n < 1e12;
const ID_RE = /^[a-z][a-z0-9_]{1,31}$/;
export const IMAGE_RE = /^https:\/\/([a-z0-9-]+\.)*donmai\.us\/[^\s"'<>\\]{1,300}$/i;

// ---------------------------------------------------------------- medal definitions

/** 2.7.0: the names of the four levels as stored ('' = that level uses the name of the medal); [] when none has its own. */
function levelNames(input) {
  let list = input;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch (e) { list = []; }
  }
  if (!Array.isArray(list)) return [];
  const names = [0, 1, 2, 3].map((i) => cleanText(list[i], LIMITS.maxName));
  return names.some(Boolean) ? names : [];
}

export function defView(row) {
  let levels = [];
  let icons = [];
  try { levels = JSON.parse(row.levels); } catch (e) { /* keep empty */ }
  try { icons = JSON.parse(row.icons); } catch (e) { /* keep empty */ }
  return {
    id: row.id,
    name: row.name,
    level_names: levelNames(row.level_names),
    kind: row.kind,
    source: row.source,
    req: row.req,
    levels: Array.isArray(levels) ? levels : [],
    icons: Array.isArray(icons) ? icons : [],
    unit: row.unit || '',
    description: row.description || '',
    flavor: row.flavor || '',
    effect: row.effect === 'tiers' ? 'tiers' : 'tint',
    enabled: !!row.enabled,
    sort: row.sort,
    built_in: !!row.built_in,
  };
}

export async function listDefs(env, { all = false } = {}) {
  const rows = await env.PROFILES_DB.prepare(`SELECT * FROM medal_defs ${all ? '' : 'WHERE enabled = 1'} ORDER BY sort, id`).all();
  return rows.results.map(defView);
}

export function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Checks what the admin typed in the medal editor. Returns { def } or { error }. */
export function validateDef(input, { id, existing } = {}) {
  if (!input || typeof input !== 'object') return { error: 'Bad request.' };
  const medalId = existing ? existing.id : String(id || input.id || '').trim().toLowerCase();
  if (!ID_RE.test(medalId)) return { error: 'The medal id must be 2-32 letters, digits or _, starting with a letter (like foodie).' };

  const name = cleanText(input.name, LIMITS.maxName);
  if (!name) return { error: 'Give the medal a name.' };
  const kind = input.kind === 'once' ? 'once' : 'progress';
  const source = ['stat', 'tag', 'search'].includes(input.source) ? input.source : null;
  if (!source) return { error: 'Choose what the medal counts: a profile number, uploads with a tag, or a Danbooru search.' };

  let req = cleanText(input.req, 200);
  if (source === 'stat') {
    if (!STAT_SOURCES.includes(req)) return { error: `The profile number must be one of: ${STAT_SOURCES.join(', ')}.` };
    if (kind === 'once') return { error: 'A one-time medal needs a tag or a search, not a profile number.' };
  } else if (source === 'tag') {
    req = req.toLowerCase();
    if (!req || /\s/.test(req) || /^[-~]/.test(req) || req.includes('*') || req.includes(':')) return { error: 'Write one plain tag name (no spaces, no - or ~ at the start, no *, no metatags like user:).' };
  } else {
    if (!req.includes('{name}')) return { error: 'The search must contain {name}, which is replaced by the person\'s name (like user:{name} id:10000000).' };
    if (/[&#?%]/.test(req)) return { error: 'The search cannot contain & # ? or %.' };
  }

  let levels;
  if (kind === 'once') {
    levels = [1];
    if (input.levels != null && input.levels !== '') {
      const n = Array.isArray(input.levels) ? Number(input.levels[0]) : Number(input.levels);
      if (!isCount(n) || n < 1) return { error: 'How many it takes must be a whole number of at least 1.' };
      levels = [n];
    }
  } else {
    const list = (Array.isArray(input.levels) ? input.levels : String(input.levels || '').split(/[\s,]+/)).filter((x) => x !== '' && x != null).map(Number);
    if (list.length !== 4 || !list.every((n) => isCount(n) && n >= 1)) return { error: 'A progression medal needs 4 level numbers, like 500 2000 10000 50000.' };
    if (!list.every((n, i) => i === 0 || n > list[i - 1])) return { error: 'The level numbers must go up (each bigger than the one before).' };
    levels = list;
  }

  const rawIcons = (Array.isArray(input.icons) ? input.icons : String(input.icons || '').split(/\s+/)).map((x) => String(x || '').trim()).filter(Boolean);
  const wanted = kind === 'once' ? [1] : [1, 4];
  if (!wanted.includes(rawIcons.length)) return { error: kind === 'once' ? 'Give exactly one icon link.' : 'Give one icon link (levels 2-4 get a silver / gold / purple tint) or four (one per level).' };
  if (!rawIcons.every((u) => IMAGE_RE.test(u))) return { error: 'Icons must be https image links on donmai.us (like https://cdn.donmai.us/original/ab/cd/abcd....png).' };

  const unit = cleanText(input.unit, 40);
  const description = cleanText(input.description, 200);
  // flavor text (2.2.0): a line of lore under the name; a field the editor did not send keeps its old value
  const flavor = input.flavor === undefined && existing ? existing.flavor || '' : cleanText(input.flavor, LIMITS.maxFlavor);
  // how the levels look (2.2.0): the grey / gold / purple tint (default), or the tag badge tiers
  const effect = input.effect === undefined ? (existing && MEDAL_EFFECTS.includes(existing.effect) ? existing.effect : 'tint') : MEDAL_EFFECTS.includes(input.effect) ? input.effect : 'tint';
  // (a field the editor did not send keeps its old value)
  const sort = input.sort !== undefined && input.sort !== '' && Number.isSafeInteger(Number(input.sort)) ? Math.min(Math.max(Number(input.sort), 0), 9999) : existing ? existing.sort : 100;
  const enabled = input.enabled === undefined ? (existing ? existing.enabled : 1) : input.enabled ? 1 : 0;
  // 2.7.0: a name of its own for each level of a progression medal (a field the editor did not send keeps its old value)
  const names = kind === 'once' ? [] : levelNames(input.level_names === undefined && existing ? existing.level_names : input.level_names);
  return { def: { id: medalId, name, level_names: names, kind, source, req, levels, icons: rawIcons, unit, description, flavor, effect, enabled, sort } };
}

export async function adminListDefs(env) {
  return json({ ok: true, medals: await listDefs(env, { all: true }) });
}

export async function adminSaveDef(env, medalId, input) {
  const existing = await env.PROFILES_DB.prepare('SELECT * FROM medal_defs WHERE id = ?').bind(medalId).first();
  if (!existing) {
    const count = (await env.PROFILES_DB.prepare('SELECT COUNT(*) AS n FROM medal_defs').first()).n;
    if (count >= LIMITS.maxDefs) return fail(422, 'too_many', `There can be at most ${LIMITS.maxDefs} medals.`);
  }
  const r = validateDef(input, { id: medalId, existing });
  if (r.error) return fail(422, 'bad_medal', r.error);
  const d = r.def;
  const t = now();
  if (existing) {
    await env.PROFILES_DB.prepare(
      `UPDATE medal_defs SET name = ?, level_names = ?, kind = ?, source = ?, req = ?, levels = ?, icons = ?, unit = ?, description = ?, flavor = ?, effect = ?, enabled = ?, sort = ?, updated_at = ? WHERE id = ?`
    ).bind(d.name, d.level_names.length ? JSON.stringify(d.level_names) : '', d.kind, d.source, d.req, JSON.stringify(d.levels), JSON.stringify(d.icons), d.unit, d.description, d.flavor, d.effect, d.enabled, d.sort, t, d.id).run();
  } else {
    await env.PROFILES_DB.prepare(
      `INSERT INTO medal_defs (id, name, level_names, kind, source, req, levels, icons, unit, description, flavor, effect, enabled, sort, built_in, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).bind(d.id, d.name, d.level_names.length ? JSON.stringify(d.level_names) : '', d.kind, d.source, d.req, JSON.stringify(d.levels), JSON.stringify(d.icons), d.unit, d.description, d.flavor, d.effect, d.enabled, d.sort, t, t).run();
  }
  const row = await env.PROFILES_DB.prepare('SELECT * FROM medal_defs WHERE id = ?').bind(d.id).first();
  return json({ ok: true, medal: defView(row), created: !existing });
}

export async function adminDeleteDef(env, medalId) {
  const row = await env.PROFILES_DB.prepare('SELECT * FROM medal_defs WHERE id = ?').bind(medalId).first();
  if (!row) return fail(404, 'no_medal', 'That medal does not exist.');
  if (row.built_in) return fail(422, 'built_in', 'The built-in medals cannot be deleted. Switch them off instead.');
  await env.PROFILES_DB.prepare('DELETE FROM medal_defs WHERE id = ?').bind(medalId).run();
  return json({ ok: true });
}

// ---------------------------------------------------------------- badge data

function cleanJoined(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const t = Date.parse(v + 'T00:00:00Z');
  if (!Number.isFinite(t)) return null;
  const y = new Date(t).getUTCFullYear();
  return y >= 2004 && t <= Date.now() + 86400000 ? v : null;
}

/** Checks the numbers a script sends. Unknown fields are dropped; a bad number becomes "unknown" (null). */
export function cleanBadgeInput(body, defs) {
  const src = body && typeof body === 'object' ? body : {};
  const stats = {};
  const inStats = src.stats && typeof src.stats === 'object' ? src.stats : {};
  for (const k of STAT_KEYS) stats[k] = isCount(inStats[k]) ? inStats[k] : null;
  for (const k of STAT_KEYS_MORE) if (isCount(inStats[k])) stats[k] = inStats[k];
  const joined = cleanJoined(inStats.joined);
  if (joined) stats.joined = joined;

  const extra = {};
  const inExtra = src.extra && typeof src.extra === 'object' && !Array.isArray(src.extra) ? src.extra : {};
  for (const d of defs) {
    if (d.source === 'stat') continue;
    if (isCount(inExtra[d.id])) extra[d.id] = inExtra[d.id];
  }

  const feedback = [];
  const seen = new Set();
  for (const f of Array.isArray(src.feedback) ? src.feedback : []) {
    if (!f || typeof f !== 'object' || !isId(f.id) || seen.has(f.id)) continue;
    seen.add(f.id);
    feedback.push({ id: f.id, name: cleanText(f.name, 64) });
    if (feedback.length >= LIMITS.maxFeedback) break;
  }
  if (stats.uploads === null && stats.approvals === null && stats.post_changes === null && !joined && !feedback.length && !Object.keys(extra).length) {
    return { error: 'There are no numbers in this request.' };
  }
  return { data: { stats, extra, feedback } };
}

/** Adds each feedback giver's profile picture, when the giver has a customizer profile. People first who have a picture. */
async function enrichFeedback(env, feedback) {
  const out = feedback.map((f) => ({ id: f.id, name: f.name || '', pfp: null, pfp_src: null, bday: null }));
  const byId = new Map(out.map((f) => [f.id, f]));
  const ids = [...byId.keys()];
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const rows = await env.PROFILES_DB.prepare(
      `SELECT user_id, user_name, json_extract(data, '$.pfp') AS pfp, json_extract(data, '$.pfp_src') AS pfp_src,
              CASE WHEN json_extract(data, '$.birthday_public') = 1 THEN json_extract(data, '$.birthday') END AS bday
       FROM profiles WHERE disabled = 0 AND user_id IN (${chunk.map(() => '?').join(',')})`
    ).bind(...chunk).all();
    for (const r of rows.results) {
      const f = byId.get(r.user_id);
      if (!f) continue;
      if (typeof r.pfp === 'string' && r.pfp) f.pfp = r.pfp;
      if (typeof r.pfp_src === 'string' && r.pfp_src) f.pfp_src = r.pfp_src;
      if (typeof r.bday === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.bday)) f.bday = r.bday;
      if (!f.name && r.user_name) f.name = r.user_name;
    }
  }
  return [...out.filter((f) => f.pfp), ...out.filter((f) => !f.pfp)];
}

function parseJson(text, fallback) {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : fallback;
  } catch (e) {
    return fallback;
  }
}

async function badgeView(env, row) {
  const feedback = await enrichFeedback(env, Array.isArray(parseJson(row.feedback, [])) ? parseJson(row.feedback, []) : []);
  return {
    kind: row.kind,
    user_id: row.user_id,
    user_name: row.user_name || null,
    updated_at: row.updated_at,
    stats: { ...parseJson(row.stats, {}), ...(await siteStats(env, row.user_id)) }, // friends, likes and visits are counted here, never sent in
    extra: parseJson(row.extra, {}),
    feedback,
  };
}

/**
 * What the viewer gets for a person: their own data if they ever sent it; otherwise the data a visitor read from Danbooru for them (2.1.0: also
 * when they already have a profile on the site but have not opened their own page since, so a profile is not left empty).
 * Own data always wins; the visitor's data is kept in the database underneath it.
 */
export async function getBadges(env, userId) {
  const rows = await env.PROFILES_DB.prepare('SELECT * FROM badge_data WHERE user_id = ?').bind(userId).all();
  const own = rows.results.find((r) => r.kind === 'own');
  if (own) return badgeView(env, own);
  const temp = rows.results.find((r) => r.kind === 'temp');
  return temp ? badgeView(env, temp) : null;
}

export async function upsertBadges(env, { userId, kind, name, data, scannedBy, scannedByName }) {
  const t = now();
  const existing = await env.PROFILES_DB.prepare('SELECT created_at FROM badge_data WHERE user_id = ? AND kind = ?').bind(userId, kind).first();
  await env.PROFILES_DB.prepare(
    `INSERT INTO badge_data (user_id, kind, user_name, stats, extra, feedback, scanned_by, scanned_by_name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, kind) DO UPDATE SET user_name = COALESCE(excluded.user_name, badge_data.user_name), stats = excluded.stats, extra = excluded.extra,
       feedback = excluded.feedback, scanned_by = excluded.scanned_by, scanned_by_name = excluded.scanned_by_name, updated_at = excluded.updated_at`
  ).bind(userId, kind, name || null, JSON.stringify(data.stats), JSON.stringify(data.extra), JSON.stringify(data.feedback), scannedBy ?? null, scannedByName ?? null, existing ? existing.created_at : t, t).run();
  return env.PROFILES_DB.prepare('SELECT * FROM badge_data WHERE user_id = ? AND kind = ?').bind(userId, kind).first();
}

// ---------------------------------------------------------------- public API (called from the router in index.js)

/** A person's own script sends the numbers for their own medals. `auth` comes from the passkey check. */
export async function publicSaveBadges(env, auth, body, nameHint) {
  for (const [key, limit, window] of [[`badges:uid:${auth.userId}`, 12, 3600], [`badges:ip:${auth.ip}`, 60, 3600]]) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }
  const defs = await listDefs(env, { all: true });
  const c = cleanBadgeInput(body, defs);
  if (c.error) return fail(422, 'bad_badges', c.error);
  const profile = await env.PROFILES_DB.prepare('SELECT user_name FROM profiles WHERE user_id = ?').bind(auth.userId).first();
  const row = await upsertBadges(env, { userId: auth.userId, kind: 'own', name: nameHint || (profile && profile.user_name) || null, data: c.data });
  return json({ ok: true, badges: await badgeView(env, row) });
}

/** A visitor's script sends the numbers of somebody who does not use the script: a temporary profile. */
export async function publicScan(env, auth, body, nameHint) {
  const target = Number(body.target_id);
  if (!isId(target)) return fail(400, 'bad_target', 'Which Danbooru user was scanned? A user ID is needed.');
  if (target === auth.userId) return fail(400, 'self_scan', 'Your own badges are updated from your own profile page.');
  for (const [key, limit, window] of [[`scan:uid:${auth.userId}`, 20, 3600], [`scan:ip:${auth.ip}`, 60, 3600]]) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }

  // 2.1.0: a person who has a profile but never sent their own numbers can be read too (their own data, once it exists, wins and ends this).
  const own = await env.PROFILES_DB.prepare("SELECT user_id FROM badge_data WHERE user_id = ? AND kind = 'own'").bind(target).first();
  if (own) return fail(409, 'has_profile', 'This person uses the script, so their own profile shows their badges.');

  const temp = await env.PROFILES_DB.prepare("SELECT * FROM badge_data WHERE user_id = ? AND kind = 'temp'").bind(target).first();
  if (temp && now() - temp.updated_at < LIMITS.tempRefreshSeconds) {
    return fail(409, 'recent', 'Somebody scanned this person a short while ago. The saved result is shown.', { badges: await badgeView(env, temp) });
  }
  const defs = await listDefs(env, { all: true });
  const c = cleanBadgeInput(body, defs);
  if (c.error) return fail(422, 'bad_badges', c.error);
  const scanner = await env.PROFILES_DB.prepare('SELECT user_name FROM profiles WHERE user_id = ?').bind(auth.userId).first();
  const targetName = cleanText(body.target_name, 64);
  const row = await upsertBadges(env, {
    userId: target,
    kind: 'temp',
    name: targetName || null,
    data: c.data,
    scannedBy: auth.userId,
    scannedByName: nameHint || (scanner && scanner.user_name) || null,
  });
  return json({ ok: true, badges: await badgeView(env, row) });
}

// ---------------------------------------------------------------- admin (the /database site)

export async function adminTempList(env, url) {
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || LIMITS.listPage));
  const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
  const rows = await env.PROFILES_DB.prepare(
    `SELECT b.user_id, b.user_name, b.stats, b.scanned_by, b.scanned_by_name, b.created_at, b.updated_at,
            EXISTS (SELECT 1 FROM badge_data o WHERE o.user_id = b.user_id AND o.kind = 'own') AS buried
     FROM badge_data b WHERE b.kind = 'temp' ORDER BY b.updated_at DESC LIMIT ? OFFSET ?`
  ).bind(limit, offset).all();
  const total = (await env.PROFILES_DB.prepare("SELECT COUNT(*) AS n FROM badge_data WHERE kind = 'temp'").first()).n;
  return json({
    ok: true,
    total,
    rows: rows.results.map((r) => ({
      user_id: r.user_id,
      user_name: r.user_name,
      scanned_by: r.scanned_by,
      scanned_by_name: r.scanned_by_name,
      created_at: r.created_at,
      updated_at: r.updated_at,
      buried: !!r.buried,
      uploads: parseJson(r.stats, {}).uploads ?? null,
    })),
  });
}

export async function adminTempDelete(env, userId) {
  // (no history is kept for temporary data: it is only a visitor's scan)
  const r = await env.PROFILES_DB.prepare("DELETE FROM badge_data WHERE user_id = ? AND kind = 'temp'").bind(userId).run();
  return json({ ok: true, deleted: !!(r && r.meta && r.meta.changes) });
}
