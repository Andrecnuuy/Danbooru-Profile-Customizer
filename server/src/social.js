// Social features (script 1.9.0): the names lookup, friends, profile comments, picture reports and the edit pauses they lead to.
//
//  * Every write needs the person's passkey (a verified account): without it nobody could tell who is speaking. When the admin has switched
//    verification off, people who never got a passkey simply cannot use these features.
//  * Friends: a request goes to somebody who uses the script (a profile of their own or a passkey); the other side accepts or rejects.
//    The friend list is private unless its owner made it public.
//  * Comments: text with up to 2 picture embeds (!post #1 / !asset #1; an asset does not have to be tagged), 500 characters, 10 per page,
//    on profiles that really belong to somebody (not temporary ones). The author, the owner of the profile and the admin can delete a
//    comment. The owner can switch comments off. Anybody verified can report a comment (2.2.0); the admin reads those on /database.
//    The comment feed (2.2.0) lists the newest comments of all profiles, each with the profile it was written on.
//  * Reports: "this picture has no / the wrong rating or tags". The admin reads them on /database and can pause the profile owner's
//    editing for some hours (profile_limits). Rule-breaking content is NOT reported here (the script tells people to go to Danbooru's staff).

import { cleanText } from './badges.js';
import { cleanName } from './manual.js';
import { validateNameCss } from './namestyle.js';
import { getProfileRow, isTemp } from './store.js';
import { askedPer, fail, json, now, rateLimit, rateLimitInMemory, toUserId, tooMany } from './util.js';

export const SOCIAL = {
  maxFriends: 200,
  maxPending: 50,
  commentMax: 500,
  commentEmbeds: 2,
  perPage: 10,
  feedPerPage: 20,
  commentReportsPerDay: 10,
  namesMax: 80,
  reportsPerDay: 5,
  maxLimitHours: 24 * 30,
};

export const REPORT_ELEMENTS = ['pfp', 'banner_left', 'banner_right', 'banner_top', 'bgm', 'highlight', 'bio_embed', 'other'];
export const REPORT_PROBLEMS = ['rating', 'tags', 'both'];
export const COMMENT_REASONS = ['rude', 'spam', 'picture', 'other'];
const SRC_RE = /^(?:post|asset):[1-9]\d{0,11}$/;

const marks = (n) => Array.from({ length: n }, () => '?').join(',');

async function limited(env, keys) {
  for (const [key, limit, window] of keys) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }
  return null;
}

/** Writes need an identity that is checked: refuse people whose account was not verified with a passkey. */
function needVerified(auth) {
  return auth.verified ? null : fail(403, 'verification_required', 'This needs a verified account (a passkey).');
}

function safeJson(text) {
  if (text === null || text === undefined) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- people

/** A real profile (not temporary, not disabled): the only kind that has a comment section and shows a picture. */
async function realProfile(env, userId) {
  const row = await getProfileRow(env, userId);
  if (!row || row.disabled) return null;
  if (await isTemp(env, userId)) return null;
  return row;
}

/** Somebody who uses the script: a profile of their own, or a passkey. */
export async function isMember(env, userId) {
  if (await realProfile(env, userId)) return true;
  return !!(await env.KEYS_DB.prepare('SELECT 1 AS x FROM passkeys WHERE user_id = ?').bind(userId).first());
}

/** Name and picture of people, taken from their real profiles. Map id -> { name, pfp, pfp_src }. */
export async function peopleInfo(env, ids) {
  const out = new Map();
  const list = [...new Set(ids)].filter((n) => Number.isSafeInteger(n));
  for (let i = 0; i < list.length; i += 90) {
    const part = list.slice(i, i + 90);
    const rows = await env.PROFILES_DB.prepare(
      `SELECT p.user_id AS id, p.user_name AS name, json_extract(p.data, '$.pfp') AS pfp, json_extract(p.data, '$.pfp_src') AS pfp_src,
              json_extract(p.data, '$.pfp_shape') AS shape,
              CASE WHEN json_extract(p.data, '$.birthday_public') = 1 THEN json_extract(p.data, '$.birthday') END AS bday
         FROM profiles p
        WHERE p.user_id IN (${marks(part.length)}) AND p.disabled = 0
          AND NOT EXISTS (SELECT 1 FROM profile_temp t WHERE t.user_id = p.user_id)`
    ).bind(...part).all();
    for (const r of rows.results || []) out.set(r.id, { name: r.name || null, pfp: r.pfp || null, pfp_src: r.pfp_src || null, bday: validBday(r.bday), ...shapeField(r.shape) });
  }
  return out;
}

/** A public birthday as it is stored (YYYY-MM-DD), or null: what the party hat needs next to somebody's picture. */
export const validBday = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

/** The shape somebody picked for their picture, to spread into what is sent about them. A circle (the default) sends nothing. */
export const shapeField = (v) => (v === 'square' || v === 'rounded' ? { pfp_shape: v } : {});

const personView = (id, stored, info, extra = {}) => ({
  id,
  name: (info && info.name) || stored || null,
  pfp: (info && info.pfp) || null,
  pfp_src: (info && info.pfp_src) || null,
  bday: (info && info.bday) || null,
  ...shapeField(info && info.pfp_shape),
  ...extra,
});

async function nameOf(env, userId, hint) {
  if (hint) return hint;
  const row = await env.PROFILES_DB.prepare('SELECT user_name FROM profiles WHERE user_id = ?').bind(userId).first();
  return row && row.user_name ? row.user_name : null;
}

// ---------------------------------------------------------------- names (public)

/** GET /api/names?ids=1,2,3[&pfp=1]: how people's names look, for every name on the page. Only people with an explicit style are listed
 *  (plus everybody's picture when pfp=1, used next to names in the forum). */
export async function publicNames(env, url, ip) {
  const rl = rateLimitInMemory(env, `names:ip:${ip}`, 240, 60);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const ids = [...new Set(String(url.searchParams.get('ids') || '').split(',').map((s) => Number(s)).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (ids.length > SOCIAL.namesMax) return fail(422, 'too_many', `Ask for at most ${SOCIAL.namesMax} people at a time.`);
  if (!ids.length) return json({ ok: true, names: {} });
  const wantPfp = url.searchParams.get('pfp') === '1';
  const rows = await env.PROFILES_DB.prepare(
    `SELECT p.user_id AS id, json_extract(p.data, '$.name_style') AS style, json_extract(p.data, '$.name_css') AS css,
            json_extract(p.data, '$.pfp') AS pfp, json_extract(p.data, '$.pfp_src') AS pfp_src, json_extract(p.data, '$.pfp_shape') AS shape,
            CASE WHEN json_extract(p.data, '$.birthday_public') = 1 THEN json_extract(p.data, '$.birthday') END AS bday
       FROM profiles p
      WHERE p.user_id IN (${marks(ids.length)}) AND p.disabled = 0
        AND NOT EXISTS (SELECT 1 FROM profile_temp t WHERE t.user_id = p.user_id)`
  ).bind(...ids).all();
  const names = {};
  for (const r of rows.results || []) {
    const entry = {};
    if (r.style === 'gradient') entry.style = 'gradient';
    else if (r.style === 'custom') {
      const { css } = validateNameCss(safeJson(r.css));
      if (css) {
        entry.style = 'custom';
        entry.css = css;
      }
    }
    if (wantPfp && r.pfp) {
      entry.pfp = r.pfp;
      if (r.pfp_src) entry.pfp_src = r.pfp_src;
      Object.assign(entry, shapeField(r.shape));
    }
    if (wantPfp && validBday(r.bday)) entry.bday = r.bday;
    if (Object.keys(entry).length) names[r.id] = entry;
  }
  return json({ ok: true, names });
}

// ---------------------------------------------------------------- settings

export async function settingsOf(env, userId) {
  const row = await env.PROFILES_DB.prepare('SELECT friends_public, comments_on, visit_private FROM social_settings WHERE user_id = ?').bind(userId).first();
  return { friends_public: !!(row && row.friends_public), comments_on: row ? !!row.comments_on : true, visit_private: !!(row && row.visit_private) };
}

export async function saveSettings(env, auth, body) {
  const bad = needVerified(auth);
  if (bad) return bad;
  const limit = await limited(env, [[`social:uid:${auth.userId}`, 60, 600]]);
  if (limit) return limit;
  const cur = await settingsOf(env, auth.userId);
  const next = {
    friends_public: typeof body.friends_public === 'boolean' ? body.friends_public : cur.friends_public,
    comments_on: typeof body.comments_on === 'boolean' ? body.comments_on : cur.comments_on,
    visit_private: typeof body.visit_private === 'boolean' ? body.visit_private : cur.visit_private,
  };
  // nothing to change = the script only asks what is set
  if (Object.keys(next).every((k) => typeof body[k] !== 'boolean')) return json({ ok: true, settings: cur });
  await env.PROFILES_DB.prepare(
    `INSERT INTO social_settings (user_id, friends_public, comments_on, visit_private, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET friends_public = excluded.friends_public, comments_on = excluded.comments_on, visit_private = excluded.visit_private, updated_at = excluded.updated_at`
  ).bind(auth.userId, next.friends_public ? 1 : 0, next.comments_on ? 1 : 0, next.visit_private ? 1 : 0, now()).run();
  return json({ ok: true, settings: next });
}

// ---------------------------------------------------------------- friends

const pair = (a, b) => (a < b ? [a, b] : [b, a]);

async function friendRows(env, userId) {
  const rows = await env.PROFILES_DB.prepare(
    `SELECT CASE WHEN a_id = ? THEN b_id ELSE a_id END AS id, CASE WHEN a_id = ? THEN b_name ELSE a_name END AS name, created_at
       FROM friends WHERE a_id = ? OR b_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`
  ).bind(userId, userId, userId, userId, SOCIAL.maxFriends).all();
  return rows.results || [];
}

async function friendCount(env, userId) {
  const r = await env.PROFILES_DB.prepare('SELECT COUNT(*) AS n FROM friends WHERE a_id = ? OR b_id = ?').bind(userId, userId).first();
  return r ? r.n : 0;
}

async function friendViews(env, rows) {
  const info = await peopleInfo(env, rows.map((r) => r.id));
  return rows.map((r) => personView(r.id, r.name, info.get(r.id), { since: r.created_at }));
}

/** GET /api/friends/:id: how many friends somebody has, and the list when its owner made it public. */
export async function publicFriends(env, ip, userId) {
  const rl = rateLimitInMemory(env, `read:ip:${ip}`, 600, 60);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const settings = await settingsOf(env, userId);
  const count = await friendCount(env, userId);
  const out = { ok: true, user_id: userId, friends_public: settings.friends_public, comments_on: settings.comments_on, count };
  if (settings.friends_public) out.friends = await friendViews(env, await friendRows(env, userId));
  return json(out);
}

/** The person's own view: friends, requests that wait for an answer, requests they sent, and their settings. */
export async function ownFriends(env, auth) {
  const bad = needVerified(auth);
  if (bad) return bad;
  const friends = await friendViews(env, await friendRows(env, auth.userId));
  const incoming = (await env.PROFILES_DB.prepare('SELECT from_id AS id, from_name AS name, created_at FROM friend_requests WHERE to_id = ? ORDER BY created_at DESC LIMIT ?').bind(auth.userId, SOCIAL.maxPending).all()).results || [];
  const outgoing = (await env.PROFILES_DB.prepare(
    `SELECT r.to_id AS id, r.created_at FROM friend_requests r WHERE r.from_id = ? ORDER BY r.created_at DESC LIMIT ?`
  ).bind(auth.userId, SOCIAL.maxPending).all()).results || [];
  const info = await peopleInfo(env, [...incoming.map((r) => r.id), ...outgoing.map((r) => r.id)]);
  return json({
    ok: true,
    friends,
    incoming: incoming.map((r) => personView(r.id, r.name, info.get(r.id), { at: r.created_at })),
    outgoing: outgoing.map((r) => personView(r.id, null, info.get(r.id), { at: r.created_at })),
    settings: await settingsOf(env, auth.userId),
  });
}

/** friends | sent | incoming | none, and whether a request can be sent at all. */
export async function relationTo(env, auth, other) {
  const bad = needVerified(auth);
  if (bad) return bad;
  const [a, b] = pair(auth.userId, other);
  if (await env.PROFILES_DB.prepare('SELECT 1 AS x FROM friends WHERE a_id = ? AND b_id = ?').bind(a, b).first()) return json({ ok: true, state: 'friends' });
  if (await env.PROFILES_DB.prepare('SELECT 1 AS x FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(auth.userId, other).first()) return json({ ok: true, state: 'sent' });
  if (await env.PROFILES_DB.prepare('SELECT 1 AS x FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(other, auth.userId).first()) return json({ ok: true, state: 'incoming' });
  return json({ ok: true, state: 'none', can_request: await isMember(env, other) });
}

async function befriend(env, aId, bId, aName, bName) {
  const [x, y] = pair(aId, bId);
  const xName = x === aId ? aName : bName;
  const yName = x === aId ? bName : aName;
  await env.PROFILES_DB.batch([
    env.PROFILES_DB.prepare('INSERT OR IGNORE INTO friends (a_id, b_id, a_name, b_name, created_at) VALUES (?, ?, ?, ?, ?)').bind(x, y, xName, yName, now()),
    env.PROFILES_DB.prepare('DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)').bind(aId, bId, bId, aId),
  ]);
}

/** request | accept | reject | cancel | remove, towards `body.other`. */
export async function friendAction(env, auth, body, nameHint) {
  const bad = needVerified(auth);
  if (bad) return bad;
  const other = toUserId(body.other);
  if (!other || other === auth.userId) return fail(422, 'bad_user', 'Choose another user.');
  const action = String(body.action || '');
  if (!['request', 'accept', 'reject', 'cancel', 'remove'].includes(action)) return fail(422, 'bad_action', 'Unknown action.');
  const limit = await limited(env, [[`friend:uid:${auth.userId}`, 60, 3600], [`friend:ip:${auth.ip}`, 150, 3600]]);
  if (limit) return limit;

  const db = env.PROFILES_DB;
  const me = auth.userId;
  const myName = await nameOf(env, me, nameHint);
  const [a, b] = pair(me, other);
  const isFriend = !!(await db.prepare('SELECT 1 AS x FROM friends WHERE a_id = ? AND b_id = ?').bind(a, b).first());
  const incoming = await db.prepare('SELECT from_name FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(other, me).first();
  const outgoing = await db.prepare('SELECT 1 AS x FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(me, other).first();

  if (action === 'remove') {
    await db.prepare('DELETE FROM friends WHERE a_id = ? AND b_id = ?').bind(a, b).run();
    return json({ ok: true, state: 'none' });
  }
  if (action === 'cancel') {
    await db.prepare('DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(me, other).run();
    return json({ ok: true, state: 'none' });
  }
  if (action === 'reject') {
    await db.prepare('DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(other, me).run();
    return json({ ok: true, state: 'none' });
  }

  // accept, and request when the other side already asked (then both want it)
  if (action === 'accept' || (action === 'request' && incoming)) {
    if (isFriend) return json({ ok: true, state: 'friends' });
    if (!incoming) return fail(404, 'no_request', 'There is no request from this person (any more).');
    if ((await friendCount(env, me)) >= SOCIAL.maxFriends) return fail(409, 'friends_full', `You have the most friends that fit (${SOCIAL.maxFriends}).`);
    if ((await friendCount(env, other)) >= SOCIAL.maxFriends) return fail(409, 'their_friends_full', 'This person has the most friends that fit.');
    await befriend(env, me, other, myName, incoming.from_name || null);
    return json({ ok: true, state: 'friends' });
  }

  // request
  if (isFriend) return json({ ok: true, state: 'friends' });
  if (outgoing) return json({ ok: true, state: 'sent' });
  if (!(await isMember(env, other))) return fail(404, 'not_member', 'This person does not use the script, so they cannot get friend requests.');
  const mine = await db.prepare('SELECT COUNT(*) AS n FROM friend_requests WHERE from_id = ?').bind(me).first();
  if (mine && mine.n >= SOCIAL.maxPending) return fail(409, 'too_many_requests', `You already have ${SOCIAL.maxPending} requests waiting. Cancel some first.`);
  const theirs = await db.prepare('SELECT COUNT(*) AS n FROM friend_requests WHERE to_id = ?').bind(other).first();
  if (theirs && theirs.n >= SOCIAL.maxPending) return fail(409, 'their_inbox_full', 'This person has too many requests waiting. Try again later.');
  if ((await friendCount(env, me)) >= SOCIAL.maxFriends) return fail(409, 'friends_full', `You have the most friends that fit (${SOCIAL.maxFriends}).`);
  await db.prepare('INSERT OR IGNORE INTO friend_requests (from_id, to_id, from_name, created_at) VALUES (?, ?, ?, ?)').bind(me, other, myName, now()).run();
  return json({ ok: true, state: 'sent' });
}

// ---------------------------------------------------------------- comments

/** Plain text: line breaks stay (at most 8), everything else that is not printable goes. */
export function cleanComment(v) {
  const text = String(v == null ? '' : v)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F\u2028\u2029]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text;
}

/** The pictures a comment embeds, in order: [{ type: 'post' | 'asset', id }]. Same words as in a bio. */
export function commentEmbeds(text) {
  return [...String(text || '').matchAll(/!(post|asset)\s*#(\d{1,12})/gi)].map((m) => ({ type: m[1].toLowerCase(), id: Number(m[2]) }));
}

const commentView = (r, info) => ({
  id: r.id,
  author_id: r.author_id,
  author_name: (info && info.name) || r.author_name || null,
  pfp: (info && info.pfp) || null,
  pfp_src: (info && info.pfp_src) || null,
  bday: (info && info.bday) || null,
  ...shapeField(info && info.pfp_shape),
  body: r.body,
  created_at: r.created_at,
});

/** GET /api/comments/:id?page=N: one page (10) of the comments on a profile, newest first. */
export async function publicComments(env, ip, profileId, url) {
  const rl = rateLimitInMemory(env, `read:ip:${ip}`, 600, 60);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const page = Math.max(1, Math.min(100000, Number(url.searchParams.get('page')) || 1));
  const per = askedPer(url.searchParams.get('per'), SOCIAL.perPage);
  const settings = await settingsOf(env, profileId);
  const total = (await env.PROFILES_DB.prepare('SELECT COUNT(*) AS n FROM profile_comments WHERE profile_id = ?').bind(profileId).first()).n;
  const rows = (await env.PROFILES_DB.prepare('SELECT * FROM profile_comments WHERE profile_id = ? ORDER BY id DESC LIMIT ? OFFSET ?')
    .bind(profileId, per, (page - 1) * per).all()).results || [];
  const info = await peopleInfo(env, rows.map((r) => r.author_id));
  return json({
    ok: true,
    profile_id: profileId,
    comments_on: settings.comments_on,
    total,
    page,
    per_page: per,
    pages: Math.max(1, Math.ceil(total / per)),
    comments: rows.map((r) => commentView(r, info.get(r.author_id))),
  });
}

export async function postComment(env, auth, body, nameHint) {
  const bad = needVerified(auth);
  if (bad) return bad;
  const profileId = toUserId(body.profile_id);
  if (!profileId) return fail(422, 'bad_profile', 'Which profile?');
  const text = cleanComment(body.body);
  if (!text) return fail(422, 'empty', 'Write something first.');
  if ([...text].length > SOCIAL.commentMax) return fail(422, 'too_long', `A comment can have at most ${SOCIAL.commentMax} characters.`);
  if (text.split('\n').length > 8) return fail(422, 'too_many_lines', 'A comment can have at most 8 lines.');
  if (commentEmbeds(text).length > SOCIAL.commentEmbeds) return fail(422, 'too_many_embeds', `A comment can have at most ${SOCIAL.commentEmbeds} picture embeds (!post / !asset).`);
  const limit = await limited(env, [[`comment:uid:${auth.userId}`, 20, 3600], [`comment:to:${auth.userId}:${profileId}`, 6, 3600], [`comment:ip:${auth.ip}`, 60, 3600]]);
  if (limit) return limit;

  if (!(await realProfile(env, profileId))) return fail(404, 'no_profile', 'Comments only exist on profiles of people who use the script.');
  const settings = await settingsOf(env, profileId);
  if (!settings.comments_on && profileId !== auth.userId) return fail(403, 'comments_off', 'This person switched their comments off.');

  const t = now();
  const dup = await env.PROFILES_DB.prepare('SELECT 1 AS x FROM profile_comments WHERE profile_id = ? AND author_id = ? AND body = ? AND created_at > ?').bind(profileId, auth.userId, text, t - 600).first();
  if (dup) return fail(409, 'duplicate', 'You just wrote exactly this.');
  const name = await nameOf(env, auth.userId, nameHint);
  const r = await env.PROFILES_DB.prepare('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(profileId, auth.userId, name, text, t).run();
  const total = (await env.PROFILES_DB.prepare('SELECT COUNT(*) AS n FROM profile_comments WHERE profile_id = ?').bind(profileId).first()).n;
  return json({ ok: true, id: r.meta ? r.meta.last_row_id : null, total });
}

/** The author and the owner of the profile may delete. */
export async function deleteComment(env, auth, body) {
  const bad = needVerified(auth);
  if (bad) return bad;
  const id = toUserId(body.id);
  if (!id) return fail(422, 'bad_id', 'Which comment?');
  const limit = await limited(env, [[`social:uid:${auth.userId}`, 60, 600]]);
  if (limit) return limit;
  const row = await env.PROFILES_DB.prepare('SELECT profile_id, author_id FROM profile_comments WHERE id = ?').bind(id).first();
  if (!row) return json({ ok: true, deleted: false });
  if (row.author_id !== auth.userId && row.profile_id !== auth.userId) return fail(403, 'not_yours', 'Only the author or the owner of the profile can delete a comment.');
  await env.PROFILES_DB.prepare('DELETE FROM profile_comments WHERE id = ?').bind(id).run();
  await closeCommentReports(env, id, 'resolved', 'The comment was deleted.');
  return json({ ok: true, deleted: true });
}

/** Reports about a comment that is gone are done: the admin has nothing left to decide. */
async function closeCommentReports(env, commentId, status, note) {
  await env.PROFILES_DB.prepare(`UPDATE comment_reports SET status = ?, admin_note = COALESCE(admin_note, ?), decided_at = ? WHERE comment_id = ? AND status = 'open'`)
    .bind(status, note, now(), commentId).run();
}

/** GET /api/comment-feed?page=N[&author=ID][&profile=ID]: the newest comments of every profile, each with the profile it was written on. */
export async function publicCommentFeed(env, ip, url) {
  const rl = rateLimitInMemory(env, `read:ip:${ip}`, 600, 60);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const page = Math.max(1, Math.min(5000, Number(url.searchParams.get('page')) || 1));
  const per = askedPer(url.searchParams.get('per'), SOCIAL.feedPerPage);
  const author = toUserId(url.searchParams.get('author'));
  const profile = toUserId(url.searchParams.get('profile'));
  const where = ['p.disabled = 0', 'NOT EXISTS (SELECT 1 FROM profile_temp t WHERE t.user_id = c.profile_id)'];
  const args = [];
  if (author) { where.push('c.author_id = ?'); args.push(author); }
  if (profile) { where.push('c.profile_id = ?'); args.push(profile); }
  const from = `FROM profile_comments c JOIN profiles p ON p.user_id = c.profile_id WHERE ${where.join(' AND ')}`;
  const total = (await env.PROFILES_DB.prepare(`SELECT COUNT(*) AS n ${from}`).bind(...args).first()).n;
  const rows = (await env.PROFILES_DB.prepare(`SELECT c.* ${from} ORDER BY c.id DESC LIMIT ? OFFSET ?`).bind(...args, per, (page - 1) * per).all()).results || [];
  const info = await peopleInfo(env, rows.flatMap((r) => [r.author_id, r.profile_id]));
  return json({
    ok: true,
    total,
    page,
    per_page: per,
    pages: Math.max(1, Math.ceil(total / per)),
    comments: rows.map((r) => ({ ...commentView(r, info.get(r.author_id)), profile_id: r.profile_id, profile_name: (info.get(r.profile_id) && info.get(r.profile_id).name) || null })),
  });
}

/** Somebody reports a comment (rude, spam, a picture that does not belong...). The text is copied, so it survives the comment. */
export async function reportComment(env, auth, body, nameHint) {
  const bad = needVerified(auth);
  if (bad) return bad;
  const id = toUserId(body.id);
  if (!id) return fail(422, 'bad_id', 'Which comment?');
  const reason = String(body.reason || '');
  if (!COMMENT_REASONS.includes(reason)) return fail(422, 'bad_reason', 'Choose why you are reporting it.');
  const note = cleanText(body.note, 200);
  const limit = await limited(env, [[`creport:uid:${auth.userId}`, SOCIAL.commentReportsPerDay, 86400], [`creport:ip:${auth.ip}`, 30, 86400]]);
  if (limit) return limit;
  const row = await env.PROFILES_DB.prepare('SELECT * FROM profile_comments WHERE id = ?').bind(id).first();
  if (!row) return fail(404, 'gone', 'This comment does not exist any more.');
  if (row.author_id === auth.userId) return fail(422, 'self', 'That is your own comment. You can delete it instead.');
  const dup = await env.PROFILES_DB.prepare(`SELECT 1 AS x FROM comment_reports WHERE comment_id = ? AND reporter_id = ? AND status = 'open'`).bind(id, auth.userId).first();
  if (dup) return fail(409, 'already_reported', 'You already reported this comment and it has not been looked at yet.');
  const owner = await env.PROFILES_DB.prepare('SELECT user_name FROM profiles WHERE user_id = ?').bind(row.profile_id).first();
  const r = await env.PROFILES_DB.prepare(
    `INSERT INTO comment_reports (comment_id, profile_id, profile_name, author_id, author_name, reporter_id, reporter_name, body, reason, note, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`
  ).bind(id, row.profile_id, (owner && owner.user_name) || null, row.author_id, row.author_name || null, auth.userId, await nameOf(env, auth.userId, nameHint), String(row.body).slice(0, 600), reason, note || null, now()).run();
  return json({ ok: true, id: r.meta ? r.meta.last_row_id : null });
}

// ---------------------------------------------------------------- reports and edit pauses

export async function postReport(env, auth, body, nameHint) {
  const bad = needVerified(auth);
  if (bad) return bad;
  const target = toUserId(body.target);
  if (!target) return fail(422, 'bad_user', 'Whose profile?');
  if (target === auth.userId) return fail(422, 'self', 'That is your own profile.');
  const element = String(body.element || '');
  const problem = String(body.problem || '');
  if (!REPORT_ELEMENTS.includes(element)) return fail(422, 'bad_element', 'Choose what you are reporting.');
  if (!REPORT_PROBLEMS.includes(problem)) return fail(422, 'bad_problem', 'Choose what is wrong.');
  const srcRaw = body.src === undefined || body.src === null ? '' : String(body.src).trim().toLowerCase();
  if (srcRaw && !SRC_RE.test(srcRaw)) return fail(422, 'bad_src', 'The post / asset reference is not valid (like post:123).');
  const note = cleanText(body.note, 300);
  const limit = await limited(env, [[`report:uid:${auth.userId}`, SOCIAL.reportsPerDay, 86400], [`report:ip:${auth.ip}`, 20, 86400]]);
  if (limit) return limit;

  const row = await realProfile(env, target);
  if (!row) return fail(404, 'no_profile', 'This person has no profile of their own to report.');
  const dup = await env.PROFILES_DB.prepare(
    `SELECT 1 AS x FROM profile_reports WHERE reporter_id = ? AND target_id = ? AND element = ? AND COALESCE(src, '') = ? AND status = 'open'`
  ).bind(auth.userId, target, element, srcRaw).first();
  if (dup) return fail(409, 'already_reported', 'You already reported this and it has not been looked at yet.');
  const r = await env.PROFILES_DB.prepare(
    `INSERT INTO profile_reports (target_id, target_name, reporter_id, reporter_name, element, src, problem, note, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`
  ).bind(target, row.user_name || null, auth.userId, await nameOf(env, auth.userId, nameHint), element, srcRaw || null, problem, note || null, now()).run();
  return json({ ok: true, id: r.meta ? r.meta.last_row_id : null });
}

/** The pause on somebody's profile editing, or null. */
export async function activeLimit(env, userId) {
  const row = await env.PROFILES_DB.prepare('SELECT until, reason FROM profile_limits WHERE user_id = ?').bind(userId).first();
  if (!row) return null;
  if (row.until <= now()) {
    await env.PROFILES_DB.prepare('DELETE FROM profile_limits WHERE user_id = ? AND until <= ?').bind(userId, now()).run();
    return null;
  }
  return { until: row.until, reason: row.reason || null };
}

/** The answer of a refused save. */
export function limitedResponse(limit) {
  const hours = Math.max(1, Math.ceil((limit.until - now()) / 3600));
  return fail(
    403,
    'profile_limited',
    `Editing your profile is paused for about ${hours} more hour${hours === 1 ? '' : 's'} because a picture of yours was reported (missing or wrong rating or tags). Fix the rating and tags of that post or asset, then save again after the pause.`,
    { until: limit.until }
  );
}

// ---------------------------------------------------------------- admin

export async function adminSocialOverview(env) {
  const db = env.PROFILES_DB;
  const open = (await db.prepare(`SELECT * FROM profile_reports WHERE status = 'open' ORDER BY id DESC LIMIT 200`).all()).results || [];
  const done = (await db.prepare(`SELECT * FROM profile_reports WHERE status != 'open' ORDER BY decided_at DESC, id DESC LIMIT 30`).all()).results || [];
  const comments = (await db.prepare('SELECT * FROM profile_comments ORDER BY id DESC LIMIT 100').all()).results || [];
  const limits = (await db.prepare('SELECT * FROM profile_limits WHERE until > ? ORDER BY until DESC LIMIT 200').bind(now()).all()).results || [];
  const cOpen = (await db.prepare(`SELECT * FROM comment_reports WHERE status = 'open' ORDER BY id DESC LIMIT 200`).all()).results || [];
  const cDone = (await db.prepare(`SELECT * FROM comment_reports WHERE status != 'open' ORDER BY decided_at DESC, id DESC LIMIT 30`).all()).results || [];
  const [friends, requests, commentTotal] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS n FROM friends').first(),
    db.prepare('SELECT COUNT(*) AS n FROM friend_requests').first(),
    db.prepare('SELECT COUNT(*) AS n FROM profile_comments').first(),
  ]);
  return json({
    ok: true,
    reports: [...open, ...done],
    comment_reports: [...cOpen, ...cDone],
    comments,
    limits,
    totals: { friendships: friends.n, requests: requests.n, comments: commentTotal.n },
  });
}

/** action: dismiss | resolved | limit (needs hours). */
export async function adminDecideReport(env, id, body) {
  const db = env.PROFILES_DB;
  const report = await db.prepare('SELECT * FROM profile_reports WHERE id = ?').bind(id).first();
  if (!report) return fail(404, 'not_found', 'No such report.');
  const action = String(body.action || '');
  const note = cleanText(body.note, 200) || null;
  const t = now();
  if (action === 'dismiss' || action === 'resolved') {
    await db.prepare('UPDATE profile_reports SET status = ?, admin_note = ?, decided_at = ? WHERE id = ?').bind(action === 'dismiss' ? 'dismissed' : 'resolved', note, t, id).run();
    return json({ ok: true });
  }
  if (action !== 'limit') return fail(422, 'bad_action', 'Choose dismiss, resolved or limit.');
  const hours = Number(body.hours);
  if (!Number.isInteger(hours) || hours < 1 || hours > SOCIAL.maxLimitHours) return fail(422, 'bad_hours', `Hours must be a whole number from 1 to ${SOCIAL.maxLimitHours}.`);
  const until = t + hours * 3600;
  const reason = `${report.element}${report.src ? ' (' + report.src + ')' : ''}: ${report.problem}`;
  await db.batch([
    db.prepare('UPDATE profile_reports SET status = ?, admin_note = ?, limit_hours = ?, decided_at = ? WHERE id = ?').bind('limited', note, hours, t, id),
    db.prepare(
      `INSERT INTO profile_limits (user_id, until, reason, report_id, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET until = MAX(until, excluded.until), reason = excluded.reason, report_id = excluded.report_id`
    ).bind(report.target_id, until, reason, id, t),
  ]);
  return json({ ok: true, until });
}

export async function adminDeleteComment(env, id) {
  const r = await env.PROFILES_DB.prepare('DELETE FROM profile_comments WHERE id = ?').bind(id).run();
  await closeCommentReports(env, id, 'deleted', 'The admin deleted the comment.');
  return json({ ok: true, deleted: !!(r.meta && r.meta.changes) });
}

/** action: dismiss (nothing wrong) | delete (remove the comment, which closes every open report about it) | resolved (handled another way). */
export async function adminDecideCommentReport(env, id, body) {
  const db = env.PROFILES_DB;
  const report = await db.prepare('SELECT * FROM comment_reports WHERE id = ?').bind(id).first();
  if (!report) return fail(404, 'not_found', 'No such report.');
  const action = String(body.action || '');
  const note = cleanText(body.note, 200) || null;
  const t = now();
  if (action === 'delete') {
    await db.batch([
      db.prepare('DELETE FROM profile_comments WHERE id = ?').bind(report.comment_id),
      db.prepare(`UPDATE comment_reports SET status = 'deleted', admin_note = COALESCE(?, admin_note), decided_at = ? WHERE comment_id = ? AND status = 'open'`).bind(note, t, report.comment_id),
    ]);
    return json({ ok: true });
  }
  if (action !== 'dismiss' && action !== 'resolved') return fail(422, 'bad_action', 'Choose dismiss, resolved or delete.');
  await db.prepare('UPDATE comment_reports SET status = ?, admin_note = ?, decided_at = ? WHERE id = ?').bind(action === 'dismiss' ? 'dismissed' : 'resolved', note, t, id).run();
  return json({ ok: true });
}

export async function adminClearLimit(env, userId) {
  await env.PROFILES_DB.prepare('DELETE FROM profile_limits WHERE user_id = ?').bind(userId).run();
  return json({ ok: true });
}

export { cleanName };
