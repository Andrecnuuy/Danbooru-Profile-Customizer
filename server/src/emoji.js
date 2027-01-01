// Emojis of the script (2.4.0).
//
//  * Custom emojis: every verified person may add up to 5 pictures of their own under a name, written :name: in comments and the forum.
//    The picture is a post or an asset (general or sensitive only; the script checks posts, the server checks assets). Animated pictures
//    need the same level as an animated profile picture. Adding, changing and deleting take effect at once; the admin can delete.
//  * Badge emojis: every tag badge is an emoji under its tag name (:blue_archive:). The script draws it in colour for people who hold
//    the badge and in greyscale for everybody else, so it asks who holds what (hidden badges do not count). An advanced badge (2.5.0) has
//    a key instead of a tag, so it goes by the emoji name its maker chose.

import { canMediaFor, levelFor } from './auth.js';
import { getSiteRules } from './siterules.js';
import { cleanName } from './manual.js';
import { getProfileRow } from './store.js';
import { parseCdnUrl, parseSource } from './validate.js';
import { fail, json, now, rateLimit, rateLimitInMemory, toUserId, tooMany } from './util.js';

export const EMOJI = { changesPerHour: 30, heldIds: 80, badgeList: 5000, listSeconds: 120 };
export const EMOJI_NAME = /^(?!\d+$)(?!https?$)[a-z0-9_]{3,32}$/;
const RATINGS_OK = ['g', 's'];

// The list is the same for everybody and read on many pages: kept in memory for a short while, so D1 is not asked every time.
const listCache = new WeakMap();
export const forgetEmojiList = (env) => listCache.delete(env.PROFILES_DB);

const view = (r) => ({ name: r.name, url: r.url, src: r.src, animated: !!r.animated, owner_id: r.owner_id, owner_name: r.owner_name || null });

export async function publicEmojis(env) {
  const kept = listCache.get(env.PROFILES_DB);
  if (kept && now() - kept.at < EMOJI.listSeconds) return json(kept.data);
  const db = env.PROFILES_DB;
  const emojis = (await db.prepare('SELECT * FROM emojis ORDER BY name').all()).results || [];
  const badges = (await db.prepare(
    `SELECT COALESCE(a.emoji, b.tag) AS tag, b.icon FROM tag_badges b LEFT JOIN adv_badges a ON a.key = b.tag
      WHERE b.icon != '' AND NOT EXISTS (SELECT 1 FROM tag_exclusions e WHERE e.tag = b.tag) ORDER BY 1 LIMIT ${EMOJI.badgeList}`
  ).all()).results || [];
  const data = { ok: true, max: (await getSiteRules(env)).emoji_per_person, emojis: emojis.map(view), badges: badges.map((b) => [b.tag, b.icon]) };
  listCache.set(env.PROFILES_DB, { at: now(), data });
  return json(data);
}

/** Which tag badges each of these people holds (the shown ones): { "12": ["blue_archive"] }. */
export async function publicHeld(env, url) {
  const ids = [...new Set((url.searchParams.get('ids') || '').split(',').map(toUserId).filter(Boolean))].slice(0, EMOJI.heldIds);
  const held = {};
  if (ids.length) {
    const rows = (await env.PROFILES_DB.prepare(
      `SELECT h.user_id, COALESCE(a.emoji, h.tag) AS tag FROM tag_holders h LEFT JOIN adv_badges a ON a.key = h.tag WHERE h.user_id IN (${ids.map(() => '?').join(',')}) AND h.hidden = 0`
    ).bind(...ids).all()).results || [];
    for (const r of rows) (held[r.user_id] = held[r.user_id] || []).push(r.tag);
  }
  return json({ ok: true, held });
}

/** Add an emoji, or change one of your own (`old_name`): a new name, a new picture or both. */
export async function saveEmoji(env, auth, body) {
  if (!auth.verified) return fail(403, 'verification_required', 'Emojis need a verified account (a passkey).');
  const name = String(body.name || '').trim().toLowerCase().replace(/^:|:$/g, '');
  const oldName = String(body.old_name || '').trim().toLowerCase();
  if (!EMOJI_NAME.test(name)) return fail(422, 'bad_name', 'A name is 3 to 32 letters, numbers or _ (not only numbers).');

  const picture = parseCdnUrl(body.url, 'image');
  if (picture.error) return fail(422, 'bad_picture', `The picture ${picture.error}.`);
  const src = parseSource(body.src);
  if (!src) return fail(422, 'bad_source', 'Link the picture as a post or an asset (post #123 or asset #123).');
  const animated = picture.ext === 'gif' || body.animated === true;

  const db = env.PROFILES_DB;
  const mine = (await db.prepare('SELECT name FROM emojis WHERE owner_id = ?').bind(auth.userId).all()).results || [];
  if (oldName && !mine.some((e) => e.name === oldName)) return fail(404, 'not_found', 'That emoji is not one of yours.');
  const most = (await getSiteRules(env)).emoji_per_person;
  if (!oldName && mine.length >= most) return fail(409, 'emoji_limit', `You already have ${mine.length} emojis (the most is ${most}). Delete or change one.`);
  if (name !== oldName) {
    if (await db.prepare('SELECT 1 AS x FROM emojis WHERE name = ?').bind(name).first()) return fail(409, 'name_taken', 'Another emoji already has this name.');
    if (await db.prepare("SELECT 1 AS x FROM tag_badges WHERE tag = ?1 UNION ALL SELECT 1 FROM adv_badges WHERE emoji = ?1 AND state != 'rejected'").bind(name).first()) return fail(409, 'name_is_badge', 'This name belongs to a badge. Choose another.');
  }
  if (src.type === 'asset') {
    const asset = await db.prepare('SELECT rating, md5 FROM assets WHERE asset_id = ?').bind(src.id).first();
    if (!asset) return fail(422, 'asset_untagged', `Asset #${src.id} has no rating yet. Open the asset page and press "Tag asset" first.`);
    if (!RATINGS_OK.includes(asset.rating)) return fail(422, 'bad_rating', 'An emoji must be general or sensitive.');
    if (asset.md5 !== picture.md5) return fail(422, 'bad_picture', `The picture is not the file of asset #${src.id}.`);
  }

  const person = await getProfileRow(env, auth.userId);
  const level = await levelFor(env, auth.userId, person, { nameHint: cleanName(body.user_name) });
  if (animated && !canMediaFor(env, level.level)) return fail(403, 'animated_not_allowed', 'Animated emojis are only available to Contributor level and above.');

  const limit = await rateLimit(env.KEYS_DB, `emoji:uid:${auth.userId}`, EMOJI.changesPerHour, 3600);
  if (!limit.ok) return tooMany(limit.retryAfter);

  const t = now();
  const ownerName = level.name || cleanName(body.user_name) || null;
  if (oldName) {
    await db.prepare('UPDATE emojis SET name = ?, url = ?, src = ?, animated = ?, owner_name = ?, updated_at = ? WHERE name = ? AND owner_id = ?')
      .bind(name, picture.url, src.text, animated ? 1 : 0, ownerName, t, oldName, auth.userId).run();
  } else {
    await db.prepare('INSERT INTO emojis (name, owner_id, owner_name, url, src, animated, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(name, auth.userId, ownerName, picture.url, src.text, animated ? 1 : 0, t, t).run();
  }
  forgetEmojiList(env);
  return json({ ok: true, emoji: view({ name, url: picture.url, src: src.text, animated, owner_id: auth.userId, owner_name: ownerName }) });
}

export async function deleteEmoji(env, auth, body) {
  if (!auth.verified) return fail(403, 'verification_required', 'Emojis need a verified account (a passkey).');
  const r = await env.PROFILES_DB.prepare('DELETE FROM emojis WHERE name = ? AND owner_id = ?').bind(String(body.name || '').toLowerCase(), auth.userId).run();
  forgetEmojiList(env);
  return r.meta && r.meta.changes ? json({ ok: true }) : fail(404, 'not_found', 'That emoji is not one of yours.');
}

export async function adminEmojis(env) {
  const rows = (await env.PROFILES_DB.prepare('SELECT * FROM emojis ORDER BY owner_id, name').all()).results || [];
  return json({ ok: true, emojis: rows.map(view) });
}

export async function adminDeleteEmoji(env, name) {
  const r = await env.PROFILES_DB.prepare('DELETE FROM emojis WHERE name = ?').bind(String(name).toLowerCase()).run();
  forgetEmojiList(env);
  return json({ ok: true, deleted: !!(r.meta && r.meta.changes) });
}

export async function publicEmojiRead(env, path, url, ip) {
  const limit = rateLimitInMemory(env, `read:ip:${ip}`, 600, 60);
  if (!limit.ok) return tooMany(limit.retryAfter);
  return path === '/api/emojis' ? publicEmojis(env) : publicHeld(env, url);
}
