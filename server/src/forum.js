// The members' forum (2.4.0): topics, replies, mentions.
//
//  * Members only: reading and writing both need the passkey (a verified account), so every call is a POST.
//  * A post is DText (the script draws it with Danbooru's own renderer), up to 8000 characters and 4 !post / !asset pictures.
//  * Mentions: "@name" and the "Name said:" header of a quote. Only the outermost level counts: what stands inside a quote
//    (names, @mentions, quotes of quotes) mentions nobody. Mentions are kept by name, so nobody has to be looked up to write one.
//  * The admin (/database) pins, locks and deletes. A disabled profile cannot post.

import { getProfileRow } from './store.js';
import { peopleInfo, shapeField } from './social.js';
import { askedPer, fail, json, now, rateLimit, rateLimitInMemory, toUserId, tooMany } from './util.js';

export const FORUM = {
  titleMax: 120,
  bodyMax: 8000,
  embeds: 4,
  topicsPerPage: 20,
  postsPerPage: 20,
  feedPerPage: 20,
  mentionsMax: 10,
  topicsPerDay: 10,
  postsPerHour: 40,
};
export const FORUM_CATEGORIES = ['general', 'updates', 'suggestions', 'bugs'];

// ---------------------------------------------------------------- text

/** Line breaks stay, other control characters go. */
export function cleanPost(v) {
  return String(v == null ? '' : v)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F\u2028\u2029]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

const cleanTitle = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001F\u007F\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();

/** How a name is compared: Danbooru treats upper and lower case, spaces and underscores as the same. */
export const nameKey = (name) => String(name || '').trim().toLowerCase().replace(/[\s_]+/g, '_');

const withoutCode = (text) => String(text || '')
  .replace(/(?:\[code(?:[ \t]*=[ \t]*\w+)?\]|<code>)[\s\S]*?(?:\[\/code\]|<\/code>|$)/gi, ' ')
  .replace(/(?:\[nodtext\]|<nodtext>)[\s\S]*?(?:\[\/nodtext\]|<\/nodtext>|$)/gi, ' ')
  .replace(/^```[\s\S]*?(?:^```[ \t]*$|$(?![\s\S]))/gm, ' ')
  .replace(/`[^`\n]*`/g, ' ');

/** Splits a text into what is outside every quote and the "Name said:" headers of the outermost quotes. */
export function splitQuotes(body) {
  const text = withoutCode(body);
  const tag = /\[(\/?)quote\]|<(\/?)(?:quote|blockquote)>/gi;
  const quoted = [];
  let outside = '';
  let depth = 0;
  let last = 0;
  for (const m of text.matchAll(tag)) {
    if (depth === 0) outside += text.slice(last, m.index) + '\n';
    if (m[1] || m[2]) {
      if (depth > 0) depth--;
    } else {
      if (depth === 0) {
        const head = /^\s*([^\n]{1,80}?) said(?: in [^\n]{1,60}?)?:[ \t]*(?:\n|$)/.exec(text.slice(m.index + m[0].length));
        if (head) quoted.push(head[1].replace(/^"(.*)":.*$/, '$1').replace(/^<?@/, '').replace(/>$/, ''));
      }
      depth++;
    }
    last = m.index + m[0].length;
  }
  if (depth === 0) outside += text.slice(last);
  return { outside, quoted };
}

const DELIMITED = /(?<=^|[\s/"'()[\]{}])<@([^\n<>]{2,40})>/g;
const BARE = /(?<=^|[\s/"'()[\]{}])@((?:[^\s!-/:-@[-`{-~]|[._/'\-+!])+)/g;

/** Who a post mentions: [{ key, kind: 'quote' | 'mention' }]. A person both quoted and @-mentioned counts as quoted. */
export function mentionsOf(body) {
  const { outside, quoted } = splitQuotes(body);
  const out = new Map();
  for (const name of quoted) {
    const key = nameKey(name);
    if (key.length >= 2) out.set(key, 'quote');
  }
  const add = (name) => {
    const key = nameKey(name);
    if (key.length >= 2 && !out.has(key)) out.set(key, 'mention');
  };
  for (const m of outside.matchAll(DELIMITED)) add(m[1]);
  for (const m of outside.replace(DELIMITED, ' ').matchAll(BARE)) {
    const name = m[1].replace(/[._/'\-+!]+$/, '').replace(/'[sd]$/i, '');
    if (name[1] !== '@' && /^[._]?[^!-/:-@[-`{-~]/.test(name)) add(name);
  }
  return [...out].slice(0, FORUM.mentionsMax).map(([key, kind]) => ({ key, kind }));
}

/** The first words of a post, without its quotes, for the lists. */
const excerpt = (body) => splitQuotes(body).outside.replace(/\s+/g, ' ').trim().slice(0, 160);

const embedCount = (text) => (String(text).match(/!(?:post|asset)\s*#\d{1,12}/gi) || []).length;

// ---------------------------------------------------------------- helpers

function needVerified(auth) {
  return auth.verified ? null : fail(403, 'verification_required', 'The forum is for verified accounts (a passkey).');
}

async function limited(env, keys) {
  for (const [key, limit, window] of keys) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }
  return null;
}

const pageOf = (v) => Math.max(1, Math.min(100000, Math.floor(Number(v)) || 1));
const pages = (total, per) => Math.max(1, Math.ceil(total / per));

/** The name shown next to what somebody writes. What the server read from Danbooru wins over what the script says. */
async function authorName(env, userId, hint) {
  const grant = await env.KEYS_DB.prepare('SELECT name FROM grants WHERE user_id = ?').bind(userId).first();
  if (grant && grant.name) return grant.name;
  const profile = await env.PROFILES_DB.prepare('SELECT user_name FROM profiles WHERE user_id = ?').bind(userId).first();
  if (profile && profile.user_name) return profile.user_name;
  const request = await env.KEYS_DB.prepare('SELECT user_name FROM passkey_requests WHERE user_id = ?').bind(userId).first();
  return (request && request.user_name) || hint || null;
}

async function myNameKeys(env, userId, hint) {
  return [...new Set([nameKey(hint), nameKey(await authorName(env, userId, hint))])].filter((k) => k.length >= 2);
}

const view = (info, id, stored) => {
  const p = info.get(id);
  return { id, name: (p && p.name) || stored || null, pfp: (p && p.pfp) || null, pfp_src: (p && p.pfp_src) || null, bday: (p && p.bday) || null, ...shapeField(p && p.pfp_shape) };
};

const topicView = (t) => ({
  id: t.id,
  title: t.title,
  category: t.category,
  sticky: !!t.sticky,
  locked: !!t.locked,
  posts: t.posts,
  author_id: t.author_id,
  author_name: t.author_name,
  created_at: t.created_at,
  updated_at: t.updated_at,
  last_user_id: t.last_user_id,
  last_user_name: t.last_user_name,
});

/** Writes who a post mentions (again after an edit). The author is never "mentioned" by their own post. */
async function saveMentions(env, post, ownKey) {
  const db = env.PROFILES_DB;
  const stmts = [db.prepare('DELETE FROM forum_mentions WHERE post_id = ?').bind(post.id)];
  for (const m of mentionsOf(post.body)) {
    if (m.key === ownKey) continue;
    stmts.push(db.prepare('INSERT OR IGNORE INTO forum_mentions (post_id, topic_id, name_key, kind) VALUES (?, ?, ?, ?)').bind(post.id, post.topic_id, m.key, m.kind));
  }
  await db.batch(stmts);
}

/** The count and the last writer of a topic, after a post came or went. */
async function refreshTopic(env, topicId) {
  const db = env.PROFILES_DB;
  const count = (await db.prepare('SELECT COUNT(*) AS n FROM forum_posts WHERE topic_id = ?').bind(topicId).first()).n;
  const last = await db.prepare('SELECT author_id, author_name, created_at FROM forum_posts WHERE topic_id = ? ORDER BY id DESC LIMIT 1').bind(topicId).first();
  if (!count || !last) return;
  await db.prepare('UPDATE forum_topics SET posts = ?, updated_at = ?, last_user_id = ?, last_user_name = ? WHERE id = ?')
    .bind(count, last.created_at, last.author_id, last.author_name, topicId).run();
}

export async function deleteTopic(env, topicId) {
  const db = env.PROFILES_DB;
  await db.batch([
    db.prepare('DELETE FROM forum_mentions WHERE topic_id = ?').bind(topicId),
    db.prepare('DELETE FROM forum_posts WHERE topic_id = ?').bind(topicId),
    db.prepare('DELETE FROM forum_topics WHERE id = ?').bind(topicId),
  ]);
}

async function deletePost(env, post) {
  const db = env.PROFILES_DB;
  await db.batch([
    db.prepare('DELETE FROM forum_mentions WHERE post_id = ?').bind(post.id),
    db.prepare('DELETE FROM forum_posts WHERE id = ?').bind(post.id),
  ]);
  await refreshTopic(env, post.topic_id);
}

const firstPostId = async (env, topicId) => {
  const r = await env.PROFILES_DB.prepare('SELECT MIN(id) AS id FROM forum_posts WHERE topic_id = ?').bind(topicId).first();
  return r ? r.id : null;
};

/** How many posts mention me that I have not looked at. */
async function unreadCount(env, userId, keys) {
  if (!keys.length) return 0;
  const seen = await env.PROFILES_DB.prepare('SELECT post_id FROM forum_seen WHERE user_id = ?').bind(userId).first();
  const r = await env.PROFILES_DB.prepare(
    `SELECT COUNT(DISTINCT m.post_id) AS n FROM forum_mentions m JOIN forum_posts p ON p.id = m.post_id
     WHERE m.name_key IN (${keys.map(() => '?').join(',')}) AND m.post_id > ? AND p.author_id != ?`
  ).bind(...keys, seen ? seen.post_id : 0, userId).first();
  return r.n;
}

// ---------------------------------------------------------------- reading

async function listTopics(env, auth, body, nameHint) {
  const page = pageOf(body.page);
  const per = askedPer(body.per, FORUM.topicsPerPage);
  const category = FORUM_CATEGORIES.includes(body.category) ? body.category : null;
  const where = category ? 'WHERE category = ?' : '';
  const args = category ? [category] : [];
  const db = env.PROFILES_DB;
  const total = (await db.prepare(`SELECT COUNT(*) AS n FROM forum_topics ${where}`).bind(...args).first()).n;
  const rows = (await db.prepare(`SELECT * FROM forum_topics ${where} ORDER BY sticky DESC, updated_at DESC, id DESC LIMIT ? OFFSET ?`)
    .bind(...args, per, (page - 1) * per).all()).results || [];
  return json({
    ok: true,
    topics: rows.map(topicView),
    page,
    pages: pages(total, per),
    total,
    unread: await unreadCount(env, auth.userId, await myNameKeys(env, auth.userId, nameHint)),
  });
}

/** One page of a topic. `post_id` opens the page that post is on (a click in "Mentions" or "My posts"). */
async function readTopic(env, auth, body) {
  const db = env.PROFILES_DB;
  let topicId = toUserId(body.topic_id);
  const postId = toUserId(body.post_id);
  let page = pageOf(body.page);
  const per = askedPer(body.per, FORUM.postsPerPage);
  if (postId) {
    const post = await db.prepare('SELECT topic_id FROM forum_posts WHERE id = ?').bind(postId).first();
    if (!post) return fail(404, 'gone', 'This post does not exist any more.');
    topicId = post.topic_id;
    const before = (await db.prepare('SELECT COUNT(*) AS n FROM forum_posts WHERE topic_id = ? AND id < ?').bind(topicId, postId).first()).n;
    page = Math.floor(before / per) + 1;
  }
  const topic = topicId ? await db.prepare('SELECT * FROM forum_topics WHERE id = ?').bind(topicId).first() : null;
  if (!topic) return fail(404, 'gone', 'This topic does not exist any more.');
  const total = (await db.prepare('SELECT COUNT(*) AS n FROM forum_posts WHERE topic_id = ?').bind(topicId).first()).n;
  if (body.last) page = pages(total, per);
  const rows = (await db.prepare('SELECT * FROM forum_posts WHERE topic_id = ? ORDER BY id LIMIT ? OFFSET ?')
    .bind(topicId, per, (page - 1) * per).all()).results || [];
  const info = await peopleInfo(env, rows.map((r) => r.author_id));
  const first = await firstPostId(env, topicId);
  return json({
    ok: true,
    topic: topicView(topic),
    page,
    pages: pages(total, per),
    total,
    post_id: postId || null,
    posts: rows.map((r, i) => ({
      id: r.id,
      number: (page - 1) * per + i + 1,
      first: r.id === first,
      author: view(info, r.author_id, r.author_name),
      body: r.body,
      created_at: r.created_at,
      edited_at: r.edited_at || null,
    })),
  });
}

/** Posts that mention me (kind = 'mentions') or that I wrote (kind = 'mine'), newest first. */
async function feed(env, auth, body, nameHint, kind) {
  const db = env.PROFILES_DB;
  const page = pageOf(body.page);
  const per = askedPer(body.per, FORUM.feedPerPage);
  let from;
  let args;
  if (kind === 'mine') {
    from = 'FROM forum_posts p JOIN forum_topics t ON t.id = p.topic_id WHERE p.author_id = ?';
    args = [auth.userId];
  } else {
    const keys = await myNameKeys(env, auth.userId, nameHint);
    if (!keys.length) return json({ ok: true, items: [], page: 1, pages: 1, total: 0 });
    from = `FROM forum_posts p JOIN forum_topics t ON t.id = p.topic_id
      JOIN (SELECT post_id, MAX(kind) AS kind FROM forum_mentions WHERE name_key IN (${keys.map(() => '?').join(',')}) GROUP BY post_id) m ON m.post_id = p.id
      WHERE p.author_id != ?`;
    args = [...keys, auth.userId];
  }
  const total = (await db.prepare(`SELECT COUNT(*) AS n ${from}`).bind(...args).first()).n;
  const rows = (await db.prepare(`SELECT p.*, t.title${kind === 'mine' ? '' : ', m.kind'} ${from} ORDER BY p.id DESC LIMIT ? OFFSET ?`)
    .bind(...args, per, (page - 1) * per).all()).results || [];
  const info = await peopleInfo(env, rows.map((r) => r.author_id));
  const seen = await db.prepare('SELECT post_id FROM forum_seen WHERE user_id = ?').bind(auth.userId).first();
  const seenId = seen ? seen.post_id : 0;
  // opening the mentions marks them as seen (not while the server is read-only)
  if (kind === 'mentions' && page === 1 && rows.length && rows[0].id > seenId && !body.read_only) {
    await db.prepare('INSERT INTO forum_seen (user_id, post_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET post_id = excluded.post_id').bind(auth.userId, rows[0].id).run();
  }
  return json({
    ok: true,
    page,
    pages: pages(total, per),
    total,
    items: rows.map((r) => ({
      post_id: r.id,
      topic_id: r.topic_id,
      title: r.title,
      kind: r.kind || null,
      fresh: kind === 'mentions' && r.id > seenId,
      author: view(info, r.author_id, r.author_name),
      excerpt: excerpt(r.body),
      created_at: r.created_at,
    })),
  });
}

// ---------------------------------------------------------------- writing

function checkBody(text) {
  if (!text) return fail(422, 'empty', 'Write something first.');
  if ([...text].length > FORUM.bodyMax) return fail(422, 'too_long', `A post can have at most ${FORUM.bodyMax} characters.`);
  if (embedCount(text) > FORUM.embeds) return fail(422, 'too_many_embeds', `A post can have at most ${FORUM.embeds} picture embeds (!post / !asset).`);
  return null;
}

async function mayWrite(env, userId) {
  const row = await getProfileRow(env, userId);
  return row && row.disabled ? fail(403, 'profile_disabled', 'This account was disabled by the site admin.') : null;
}

async function insertPost(env, auth, topicId, text, name, nameHint) {
  const t = now();
  const r = await env.PROFILES_DB.prepare('INSERT INTO forum_posts (topic_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(topicId, auth.userId, name, text, t).run();
  const id = r.meta.last_row_id;
  await saveMentions(env, { id, topic_id: topicId, body: text }, nameKey(name || nameHint));
  await refreshTopic(env, topicId);
  return id;
}

async function createTopic(env, auth, body, nameHint) {
  const bad = await mayWrite(env, auth.userId);
  if (bad) return bad;
  const title = cleanTitle(body.title);
  if (!title) return fail(422, 'no_title', 'Give the topic a title.');
  if ([...title].length > FORUM.titleMax) return fail(422, 'title_too_long', `A title can have at most ${FORUM.titleMax} characters.`);
  const text = cleanPost(body.body);
  const wrong = checkBody(text);
  if (wrong) return wrong;
  const category = FORUM_CATEGORIES.includes(body.category) ? body.category : 'general';
  const limit = await limited(env, [[`ftopic:uid:${auth.userId}`, FORUM.topicsPerDay, 86400], [`fpost:ip:${auth.ip}`, 120, 3600]]);
  if (limit) return limit;
  const db = env.PROFILES_DB;
  const t = now();
  const dup = await db.prepare('SELECT id FROM forum_topics WHERE author_id = ? AND title = ? AND created_at > ?').bind(auth.userId, title, t - 600).first();
  if (dup) return fail(409, 'duplicate', 'You just made a topic with this title.');
  const name = await authorName(env, auth.userId, nameHint);
  const r = await db.prepare('INSERT INTO forum_topics (title, category, author_id, author_name, posts, created_at, updated_at, last_user_id, last_user_name) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)')
    .bind(title, category, auth.userId, name, t, t, auth.userId, name).run();
  const topicId = r.meta.last_row_id;
  const postId = await insertPost(env, auth, topicId, text, name, nameHint);
  return json({ ok: true, topic_id: topicId, post_id: postId });
}

async function reply(env, auth, body, nameHint) {
  const bad = await mayWrite(env, auth.userId);
  if (bad) return bad;
  const topicId = toUserId(body.topic_id);
  const text = cleanPost(body.body);
  const wrong = checkBody(text);
  if (wrong) return wrong;
  const db = env.PROFILES_DB;
  const topic = topicId ? await db.prepare('SELECT locked FROM forum_topics WHERE id = ?').bind(topicId).first() : null;
  if (!topic) return fail(404, 'gone', 'This topic does not exist any more.');
  if (topic.locked) return fail(403, 'locked', 'This topic is locked.');
  const limit = await limited(env, [[`fpost:uid:${auth.userId}`, FORUM.postsPerHour, 3600], [`fpost:ip:${auth.ip}`, 120, 3600]]);
  if (limit) return limit;
  const dup = await db.prepare('SELECT 1 AS x FROM forum_posts WHERE topic_id = ? AND author_id = ? AND body = ? AND created_at > ?').bind(topicId, auth.userId, text, now() - 600).first();
  if (dup) return fail(409, 'duplicate', 'You just wrote exactly this.');
  const name = await authorName(env, auth.userId, nameHint);
  const postId = await insertPost(env, auth, topicId, text, name, nameHint);
  return json({ ok: true, post_id: postId });
}

/** My own post, in a topic that is not locked. */
async function ownPost(env, auth, body) {
  const id = toUserId(body.post_id);
  const post = id ? await env.PROFILES_DB.prepare('SELECT p.*, t.locked FROM forum_posts p JOIN forum_topics t ON t.id = p.topic_id WHERE p.id = ?').bind(id).first() : null;
  if (!post) return { response: fail(404, 'gone', 'This post does not exist any more.') };
  if (post.author_id !== auth.userId) return { response: fail(403, 'not_yours', 'You can only change your own posts.') };
  if (post.locked) return { response: fail(403, 'locked', 'This topic is locked.') };
  return { post };
}

async function edit(env, auth, body, nameHint) {
  const bad = await mayWrite(env, auth.userId);
  if (bad) return bad;
  const { post, response } = await ownPost(env, auth, body);
  if (response) return response;
  const text = cleanPost(body.body);
  const wrong = checkBody(text);
  if (wrong) return wrong;
  const limit = await limited(env, [[`fedit:uid:${auth.userId}`, 60, 3600]]);
  if (limit) return limit;
  await env.PROFILES_DB.prepare('UPDATE forum_posts SET body = ?, edited_at = ? WHERE id = ?').bind(text, now(), post.id).run();
  await saveMentions(env, { id: post.id, topic_id: post.topic_id, body: text }, nameKey(post.author_name || nameHint));
  return json({ ok: true, post_id: post.id });
}

async function remove(env, auth, body) {
  const { post, response } = await ownPost(env, auth, body);
  if (response) return response;
  const limit = await limited(env, [[`fedit:uid:${auth.userId}`, 60, 3600]]);
  if (limit) return limit;
  if (post.id === (await firstPostId(env, post.topic_id))) {
    const others = (await env.PROFILES_DB.prepare('SELECT COUNT(*) AS n FROM forum_posts WHERE topic_id = ? AND id != ?').bind(post.topic_id, post.id).first()).n;
    if (others) return fail(409, 'has_replies', 'This topic has replies, so its first post stays. You can edit it instead.');
    await deleteTopic(env, post.topic_id);
    return json({ ok: true, topic_deleted: true });
  }
  await deletePost(env, post);
  return json({ ok: true, topic_deleted: false });
}

// ---------------------------------------------------------------- the calls

export async function forumCall(env, auth, path, nameHint, readOnlyOn) {
  const bad = needVerified(auth);
  if (bad) return bad;
  const rl = rateLimitInMemory(env, `forum:uid:${auth.userId}`, 240, 60);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const body = { ...auth.body, read_only: readOnlyOn };
  switch (path) {
    case '/api/forum/list':
      return listTopics(env, auth, body, nameHint);
    case '/api/forum/topic':
      return readTopic(env, auth, body);
    case '/api/forum/mentions':
      return feed(env, auth, body, nameHint, 'mentions');
    case '/api/forum/mine':
      return feed(env, auth, body, nameHint, 'mine');
    case '/api/forum/unread':
      return json({ ok: true, unread: await unreadCount(env, auth.userId, await myNameKeys(env, auth.userId, nameHint)) });
    case '/api/forum/create':
      return createTopic(env, auth, body, nameHint);
    case '/api/forum/reply':
      return reply(env, auth, body, nameHint);
    case '/api/forum/edit':
      return edit(env, auth, body, nameHint);
    case '/api/forum/delete':
      return remove(env, auth, body);
    default:
      return fail(404, 'not_found', 'Not found.');
  }
}

// ---------------------------------------------------------------- admin

export async function adminForumOverview(env) {
  const db = env.PROFILES_DB;
  const topics = (await db.prepare('SELECT * FROM forum_topics ORDER BY sticky DESC, updated_at DESC, id DESC LIMIT 200').all()).results || [];
  const posts = (await db.prepare('SELECT p.id, p.topic_id, p.author_id, p.author_name, p.body, p.created_at, t.title FROM forum_posts p JOIN forum_topics t ON t.id = p.topic_id ORDER BY p.id DESC LIMIT 100').all()).results || [];
  return json({ ok: true, topics: topics.map(topicView), posts });
}

/** action: sticky | unsticky | lock | unlock | delete. */
export async function adminForumTopic(env, id, body) {
  const db = env.PROFILES_DB;
  const topic = await db.prepare('SELECT id FROM forum_topics WHERE id = ?').bind(id).first();
  if (!topic) return fail(404, 'not_found', 'No such topic.');
  const action = String(body.action || '');
  const sets = { sticky: ['sticky', 1], unsticky: ['sticky', 0], lock: ['locked', 1], unlock: ['locked', 0] };
  if (action === 'delete') await deleteTopic(env, id);
  else if (Object.hasOwn(sets, action)) await db.prepare(`UPDATE forum_topics SET ${sets[action][0]} = ? WHERE id = ?`).bind(sets[action][1], id).run();
  else return fail(422, 'bad_action', 'Choose sticky, unsticky, lock, unlock or delete.');
  return json({ ok: true });
}

export async function adminForumDeletePost(env, id) {
  const post = await env.PROFILES_DB.prepare('SELECT id, topic_id FROM forum_posts WHERE id = ?').bind(id).first();
  if (!post) return json({ ok: true, deleted: false });
  if (post.id === (await firstPostId(env, post.topic_id))) await deleteTopic(env, post.topic_id);
  else await deletePost(env, post);
  return json({ ok: true, deleted: true });
}
