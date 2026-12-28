// Asset tagging (script 1.5.0). An asset is a Danbooru media asset (/media_assets/<id>): it has no tags and no rating on Danbooru,
// so people with the script give it both here. That lets every viewer's own blacklist and rating settings treat a picture taken from an
// asset like a picture taken from a post. Anyone with the script may edit a record (wiki style); every change is kept in the history,
// and the admin can lock a record or put an older version back.

import { askedPer, fail, json, now, rateLimit, rateLimitInMemory, tooMany } from './util.js';
import { ipHash } from './store.js';

export const RATINGS = ['g', 's', 'q', 'e'];
export const LIMITS = { maxTags: 400, maxTagLength: 128, maxIds: 60, historyPage: 50 };

const MD5_RE = /^[0-9a-f]{32}$/;
const isId = (n) => Number.isSafeInteger(n) && n > 0 && n < 1e12;

/** Turns what the user typed (a space / newline separated tag list) into a clean sorted tag string. */
export function cleanTags(input) {
  if (typeof input !== 'string') return { error: 'The tags must be text.' };
  const seen = new Set();
  for (const raw of input.replace(/[\u0000-\u001F\u007F,]/g, ' ').split(/\s+/)) {
    const tag = raw.trim().toLowerCase();
    if (!tag) continue;
    if (tag.length > LIMITS.maxTagLength) return { error: `The tag "${tag.slice(0, 30)}..." is too long (max ${LIMITS.maxTagLength} characters).` };
    if (/^[-~*]/.test(tag) || tag.includes('*')) return { error: `"${tag}" is not a tag name (tags cannot start with - or ~ and cannot contain *).` };
    seen.add(tag);
  }
  if (!seen.size) return { error: 'Add at least one tag.' };
  if (seen.size > LIMITS.maxTags) return { error: `Too many tags (${seen.size}/${LIMITS.maxTags}).` };
  return { tags: [...seen].sort().join(' ') };
}

export function assetView(row) {
  return {
    id: row.asset_id,
    md5: row.md5,
    rating: row.rating,
    tags: row.tags,
    version: row.version,
    locked: !!row.locked,
    updated_at: row.updated_at,
    updated_by: row.updated_by ?? null,
    updated_by_name: row.updated_by_name ?? null,
  };
}

/** @returns {Promise<Map<number, object>>} asset id -> record (only the ones that exist) */
export async function getAssets(env, ids) {
  const clean = [...new Set((ids || []).filter(isId))].slice(0, LIMITS.maxIds);
  const out = new Map();
  if (!clean.length) return out;
  const rows = await env.PROFILES_DB.prepare(`SELECT * FROM assets WHERE asset_id IN (${clean.map(() => '?').join(',')})`).bind(...clean).all();
  for (const r of rows.results) out.set(r.asset_id, r);
  return out;
}

export function parseIds(text) {
  return String(text || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d{1,12}$/.test(s))
    .map(Number)
    .filter(isId);
}

// ---------------------------------------------------------------- write

/**
 * Creates or changes a record and appends a history entry, in one batch.
 * `who` is { id, name }. `admin` skips the lock and md5 rules. Returns { response } on a refusal, else { record, changed }.
 */
export async function saveAsset(env, { assetId, md5, rating, tags, who, ip, admin = false, expectedVersion, action }) {
  if (!isId(assetId)) return { response: fail(400, 'bad_asset', 'The asset ID must be a number.') };
  if (typeof md5 !== 'string' || !MD5_RE.test(md5.toLowerCase())) return { response: fail(400, 'bad_md5', 'The asset file fingerprint (md5) is missing.') };
  if (!RATINGS.includes(rating)) return { response: fail(400, 'bad_rating', 'Choose a rating: general, sensitive, questionable or explicit.') };
  const t = cleanTags(tags);
  if (t.error) return { response: fail(422, 'bad_tags', t.error) };
  const fingerprint = md5.toLowerCase();

  const existing = await env.PROFILES_DB.prepare('SELECT * FROM assets WHERE asset_id = ?').bind(assetId).first();
  if (existing && !admin) {
    if (existing.locked) return { response: fail(403, 'asset_locked', 'The site admin locked this asset, so it cannot be changed.') };
    if (existing.md5 !== fingerprint) {
      return { response: fail(409, 'md5_mismatch', 'This asset ID is already registered for a different file. Ask the site admin to look at it.') };
    }
  }
  if (existing && expectedVersion !== undefined && expectedVersion !== null && Number(expectedVersion) !== existing.version) {
    return { response: fail(409, 'changed', 'Somebody changed this asset in the meantime. The newest version is shown now.', { asset: assetView(existing) }) };
  }
  if (existing && existing.rating === rating && existing.tags === t.tags) {
    return { record: assetView(existing), changed: false };
  }

  const stamp = now();
  const hash = await ipHash(env, ip || '');
  const name = who && who.name ? String(who.name).slice(0, 64) : null;
  const userId = who && Number.isSafeInteger(who.id) ? who.id : null;
  const version = existing ? existing.version + 1 : 1;
  const stmts = [];
  if (existing) {
    stmts.push(
      env.PROFILES_DB.prepare(
        'UPDATE assets SET rating = ?, tags = ?, md5 = ?, version = ?, updated_by = ?, updated_by_name = ?, updated_at = ? WHERE asset_id = ?'
      ).bind(rating, t.tags, admin ? fingerprint : existing.md5, version, userId, name, stamp, assetId)
    );
  } else {
    stmts.push(
      env.PROFILES_DB.prepare(
        'INSERT INTO assets (asset_id, md5, rating, tags, version, locked, updated_by, updated_by_name, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?)'
      ).bind(assetId, fingerprint, rating, t.tags, userId, name, stamp, stamp)
    );
  }
  stmts.push(
    env.PROFILES_DB.prepare(
      `INSERT INTO asset_history (asset_id, version, action, before_rating, before_tags, after_rating, after_tags, user_id, user_name, ip_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(assetId, version, action || (existing ? 'edit' : 'create'), existing ? existing.rating : null, existing ? existing.tags : null, rating, t.tags, userId, name, hash, stamp)
  );
  await env.PROFILES_DB.batch(stmts);
  const row = await env.PROFILES_DB.prepare('SELECT * FROM assets WHERE asset_id = ?').bind(assetId).first();
  return { record: assetView(row), changed: true };
}

export async function historyOf(env, assetId, { limit = LIMITS.historyPage, offset = 0 } = {}) {
  const rows = await env.PROFILES_DB.prepare(
    `SELECT id, version, action, before_rating, before_tags, after_rating, after_tags, user_id, user_name, created_at
     FROM asset_history WHERE asset_id = ? ORDER BY id DESC LIMIT ? OFFSET ?`
  )
    .bind(assetId, Math.min(Math.max(1, limit), 200), Math.max(0, offset))
    .all();
  return rows.results;
}

export async function setLocked(env, assetId, locked, ip) {
  const row = await env.PROFILES_DB.prepare('SELECT * FROM assets WHERE asset_id = ?').bind(assetId).first();
  if (!row) return null;
  const stamp = now();
  await env.PROFILES_DB.batch([
    env.PROFILES_DB.prepare('UPDATE assets SET locked = ?, updated_at = ? WHERE asset_id = ?').bind(locked ? 1 : 0, stamp, assetId),
    env.PROFILES_DB.prepare(
      `INSERT INTO asset_history (asset_id, version, action, before_rating, before_tags, after_rating, after_tags, user_id, user_name, ip_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'admin', ?, ?)`
    ).bind(assetId, row.version, locked ? 'lock' : 'unlock', row.rating, row.tags, row.rating, row.tags, await ipHash(env, ip || ''), stamp),
  ]);
  return assetView({ ...row, locked: locked ? 1 : 0, updated_at: stamp });
}

// ---------------------------------------------------------------- public API (called from the router in index.js)

export async function publicAssets(request, env, url, clientIp) {
  const rl = rateLimitInMemory(env, `assetread:ip:${clientIp}`, 600, 60);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const ids = parseIds(url.searchParams.get('ids'));
  if (!ids.length) return json({ ok: true, assets: {} });
  const map = await getAssets(env, ids);
  const assets = {};
  for (const [id, row] of map) assets[id] = assetView(row);
  return json({ ok: true, assets });
}

export async function publicHistory(env, url, clientIp, assetId) {
  const rl = rateLimitInMemory(env, `assetread:ip:${clientIp}`, 600, 60);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
  const row = await env.PROFILES_DB.prepare('SELECT * FROM assets WHERE asset_id = ?').bind(assetId).first();
  if (!row) return fail(404, 'no_asset', 'That asset has not been tagged yet.');
  const history = await historyOf(env, assetId, { offset, limit: askedPer(url.searchParams.get('per'), LIMITS.historyPage) });
  const count = await env.PROFILES_DB.prepare('SELECT COUNT(*) AS n FROM asset_history WHERE asset_id = ?').bind(assetId).first();
  return json({ ok: true, asset: assetView(row), history, total: count ? count.n : history.length });
}

/** `auth` comes from the passkey check in index.js. `body` is the request body. */
export async function publicSave(env, auth, body, nameHint) {
  for (const [key, limit, window] of [[`assetwrite:uid:${auth.userId}`, 120, 600], [`assetwrite:ip:${auth.ip}`, 240, 600]]) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }
  const profile = await env.PROFILES_DB.prepare('SELECT user_name FROM profiles WHERE user_id = ?').bind(auth.userId).first();
  const who = { id: auth.userId, name: nameHint || (profile && profile.user_name) || null };
  const r = await saveAsset(env, {
    assetId: Number(body.asset_id),
    md5: body.md5,
    rating: body.rating,
    tags: body.tags,
    who,
    ip: auth.ip,
    expectedVersion: body.expected_version,
  });
  if (r.response) return r.response;
  return json({ ok: true, changed: r.changed, asset: r.record });
}

// ---------------------------------------------------------------- admin (the /database site)

export async function adminList(env, url) {
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 30));
  const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase().replace(/^#/, '');
  let where = '';
  const binds = [];
  if (/^\d{1,12}$/.test(q)) {
    where = 'WHERE asset_id = ?';
    binds.push(Number(q));
  } else if (q) {
    where = "WHERE (' ' || tags || ' ') LIKE ? ESCAPE '\\' OR lower(COALESCE(updated_by_name, '')) LIKE ? ESCAPE '\\'";
    const like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    binds.push(like.replace(/^%/, '% '), like);
  }
  const rows = await env.PROFILES_DB.prepare(`SELECT * FROM assets ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`).bind(...binds, limit, offset).all();
  const total = (await env.PROFILES_DB.prepare(`SELECT COUNT(*) AS n FROM assets ${where}`).bind(...binds).first()).n;
  return json({ ok: true, total, rows: rows.results.map(assetView) });
}

export async function adminDetail(env, assetId) {
  const row = await env.PROFILES_DB.prepare('SELECT * FROM assets WHERE asset_id = ?').bind(assetId).first();
  if (!row) return fail(404, 'no_asset', 'That asset has not been tagged yet.');
  return json({ ok: true, asset: assetView(row), history: await historyOf(env, assetId, { limit: 100 }) });
}

export async function adminLock(env, assetId, locked, ip) {
  const r = await setLocked(env, assetId, locked, ip);
  if (!r) return fail(404, 'no_asset', 'That asset has not been tagged yet.');
  return json({ ok: true, asset: r });
}

/** mode "undo": back to how it was BEFORE that history entry; "restore": how it was AFTER it. */
export async function adminRevert(env, assetId, historyId, mode, ip) {
  const h = await env.PROFILES_DB.prepare('SELECT * FROM asset_history WHERE id = ? AND asset_id = ?').bind(historyId, assetId).first();
  if (!h) return fail(404, 'no_history', 'That history entry does not exist.');
  const rating = mode === 'restore' ? h.after_rating : h.before_rating;
  const tags = mode === 'restore' ? h.after_tags : h.before_tags;
  if (!rating || !tags) return fail(422, 'nothing_before', 'There is nothing before the first version to go back to.');
  const row = await env.PROFILES_DB.prepare('SELECT md5 FROM assets WHERE asset_id = ?').bind(assetId).first();
  if (!row) return fail(404, 'no_asset', 'That asset has not been tagged yet.');
  const r = await saveAsset(env, { assetId, md5: row.md5, rating, tags, who: { id: null, name: 'admin' }, ip, admin: true, action: 'revert' });
  if (r.response) return r.response;
  return json({ ok: true, changed: r.changed, asset: r.record });
}
