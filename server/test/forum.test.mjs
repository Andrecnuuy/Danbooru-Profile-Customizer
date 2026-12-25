// The members' forum (2.4.0).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { adminHtml } from '../src/admin_page.js';
import { buildBackup, restoreBackup } from '../src/backup.js';
import { mentionsOf, splitQuotes } from '../src/forum.js';
import { ensureSchema } from '../src/schema.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.add(700, 'third_member', 20, 'Member');
  danbooru.install();
});

const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);
const rows = (q, ...a) => env.PROFILES_DB.raw.prepare(q).all(...a).map((r) => ({ ...r }));

async function person(id, name, profile = { bio: 'hello ' + id }) {
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const key = danbooru.lastPasskey();
  if (profile) {
    const s = await c.call('POST', '/api/profile', { user_id: id, user_name: name, passkey: key, profile });
    assert.equal(s.status, 200, JSON.stringify(s.data));
  }
  const call = (path, body = {}) => c.call('POST', '/api/forum/' + path, { user_id: id, user_name: name, passkey: key, ...body });
  return { c, id, key, call };
}

async function admin() {
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return ad;
}

const quote = (name, body) => `[quote]\n${name} said:\n\n${body}\n[/quote]\n\n`;

test('mentions: @name and the outermost quote header count, nothing inside a quote does', () => {
  assert.deepEqual(mentionsOf('hi @plain_member.'), [{ key: 'plain_member', kind: 'mention' }]);
  assert.deepEqual(mentionsOf(quote('plain member', 'x') + 'yes'), [{ key: 'plain_member', kind: 'quote' }]);
  // person 3 quotes person 2, whose message quoted and @-mentioned person 1: only person 2
  const nested = quote('second', quote('first', 'original @first') + 'my answer @first') + 'I agree';
  assert.deepEqual(mentionsOf(nested), [{ key: 'second', kind: 'quote' }]);
  assert.deepEqual(mentionsOf('[quote]\n[quote]\nfirst said:\n\nx\n[/quote]\ny\n[/quote]'), [], 'a header only counts when it opens the outer quote');
  assert.deepEqual(mentionsOf('[quote]\nsomeone said:\n\n@hidden'), [{ key: 'someone', kind: 'quote' }], 'a quote that is never closed holds the rest');
  assert.deepEqual(mentionsOf("mail a@b.com, `@code`, [code]@x_y[/code], [nodtext]@zz[/nodtext], @_@ and @a"), []);
  assert.deepEqual(mentionsOf("@kia'ra and @user's thing, <@Two Words>").map((m) => m.key), ['two_words', "kia'ra", 'user']);
  assert.equal(mentionsOf('"Plain Member":[/users/5] is not a mention').length, 0);
  assert.equal(mentionsOf(Array.from({ length: 30 }, (_, i) => '@member' + i).join(' ')).length, 10);
  assert.equal(splitQuotes(quote('a', 'b') + 'tail').outside.trim(), 'tail');
});

test('forum: members only, a passkey is needed to read and to write', async () => {
  const c = makeClient(env);
  const no = await c.call('POST', '/api/forum/list', { user_id: 500 });
  assert.equal(no.status, 401);
  assert.equal(no.data.error, 'passkey_required');
  assert.equal((await c.call('GET', '/api/forum/list')).status, 405);
});

test('forum: create a topic, reply, pages, and the jump to one post', async () => {
  const a = await person(500, 'plain_member');
  const b = await person(600, 'big_contributor');
  assert.equal((await a.call('create', { body: 'no title' })).data.error, 'no_title');
  assert.equal((await a.call('create', { title: 't' })).data.error, 'empty');
  assert.equal((await a.call('create', { title: 't', body: '!post #1 !post #2 !post #3 !post #4 !asset #5' })).data.error, 'too_many_embeds');
  const made = await a.call('create', { title: 'First  topic', body: 'welcome', category: 'updates' });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal((await a.call('create', { title: 'First topic', body: 'again' })).data.error, 'duplicate');
  const topicId = made.data.topic_id;
  const ids = [];
  for (let i = 1; i <= 24; i++) ids.push((await b.call('reply', { topic_id: topicId, body: 'reply ' + i })).data.post_id);
  const one = (await a.call('topic', { topic_id: topicId })).data;
  assert.equal(one.topic.title, 'First topic');
  assert.equal(one.topic.category, 'updates');
  assert.equal(one.topic.posts, 25);
  assert.equal(one.pages, 2);
  assert.equal(one.posts.length, 20);
  assert.equal(one.posts[0].first, true);
  assert.equal(one.posts[0].author.name, 'plain_member');
  const jump = (await a.call('topic', { post_id: ids[22] })).data;
  assert.equal(jump.page, 2);
  assert.ok(jump.posts.some((p) => p.id === ids[22] && p.number === 24));
  assert.equal((await a.call('topic', { topic_id: topicId, last: true })).data.page, 2);
  const list = (await a.call('list')).data;
  assert.equal(list.topics[0].last_user_name, 'big_contributor');
  assert.equal((await a.call('list', { category: 'bugs' })).data.topics.length, 0);
  assert.equal((await a.call('topic', { topic_id: 999 })).status, 404);
});

test('forum: mentions and quotes show up for the right person, are counted until looked at', async () => {
  const a = await person(500, 'plain_member');
  const b = await person(600, 'big_contributor');
  const c = await person(700, 'third_member');
  const topicId = (await a.call('create', { title: 'talk', body: 'start, @big_contributor look' })).data.topic_id;
  await b.call('reply', { topic_id: topicId, body: quote('plain member', 'start') + 'ok' });
  await c.call('reply', { topic_id: topicId, body: quote('big contributor', quote('plain member', 'start') + 'ok') + 'me too' });

  assert.equal((await b.call('unread')).data.unread, 2);
  const forA = (await a.call('mentions')).data;
  assert.equal(forA.total, 1, 'only the direct quote, not the quote inside a quote');
  assert.equal(forA.items[0].kind, 'quote');
  assert.equal(forA.items[0].fresh, true);
  assert.equal(forA.items[0].title, 'talk');
  assert.equal(forA.items[0].excerpt, 'ok');
  assert.equal((await a.call('unread')).data.unread, 0, 'looked at');
  assert.equal((await a.call('mentions')).data.items[0].fresh, false);
  const forB = (await b.call('mentions')).data;
  assert.deepEqual(forB.items.map((i) => i.kind), ['quote', 'mention']);
  assert.equal((await c.call('mentions')).data.total, 0);
  const mine = (await b.call('mine')).data;
  assert.equal(mine.total, 1);
  assert.equal(mine.items[0].topic_id, topicId);
});

test('forum: editing redoes the mentions; only your own posts; the first post stays while there are replies', async () => {
  const a = await person(500, 'plain_member');
  const b = await person(600, 'big_contributor');
  const made = (await a.call('create', { title: 'x', body: 'hello' })).data;
  const reply = (await b.call('reply', { topic_id: made.topic_id, body: 'hi' })).data;
  assert.equal((await a.call('edit', { post_id: reply.post_id, body: 'no' })).data.error, 'not_yours');
  assert.equal((await a.call('delete', { post_id: reply.post_id })).data.error, 'not_yours');
  assert.equal((await b.call('edit', { post_id: reply.post_id, body: 'hi @plain_member' })).status, 200);
  assert.equal((await a.call('unread')).data.unread, 1);
  assert.equal((await a.call('delete', { post_id: made.post_id })).data.error, 'has_replies');
  assert.equal((await b.call('delete', { post_id: reply.post_id })).data.topic_deleted, false);
  assert.equal((await a.call('unread')).data.unread, 0);
  assert.equal((await a.call('list')).data.topics[0].posts, 1);
  assert.equal((await a.call('delete', { post_id: made.post_id })).data.topic_deleted, true);
  assert.equal(rows('SELECT * FROM forum_topics').length, 0);
});

test('forum: the admin pins, locks and deletes; a disabled profile cannot post', async () => {
  const a = await person(500, 'plain_member');
  const ad = await admin();
  const first = (await a.call('create', { title: 'old', body: 'x' })).data;
  const second = (await a.call('create', { title: 'new', body: 'y' })).data;
  sql('UPDATE forum_topics SET updated_at = updated_at - 100 WHERE id = ?', first.topic_id);
  assert.equal((await a.call('list')).data.topics[0].title, 'new');
  assert.equal((await ad.admin('POST', `forum/topics/${first.topic_id}`, { action: 'sticky' })).status, 200);
  assert.equal((await a.call('list')).data.topics[0].title, 'old', 'a pinned topic is on top');
  await ad.admin('POST', `forum/topics/${first.topic_id}`, { action: 'lock' });
  assert.equal((await a.call('reply', { topic_id: first.topic_id, body: 'z' })).data.error, 'locked');
  assert.equal((await a.call('edit', { post_id: first.post_id, body: 'z' })).data.error, 'locked');
  assert.equal((await ad.admin('POST', `forum/topics/${first.topic_id}`, { action: 'nonsense' })).status, 422);
  assert.equal((await ad.admin('GET', 'forum')).data.topics.length, 2);
  assert.equal((await ad.admin('DELETE', `forum/posts/${second.post_id}`)).data.deleted, true);
  assert.equal((await a.call('list')).data.total, 1);
  sql('UPDATE profiles SET disabled = 1 WHERE user_id = 500');
  assert.equal((await a.call('create', { title: 'again', body: 'y' })).data.error, 'profile_disabled');
});

test('forum: read-only mode keeps reading and refuses writing', async () => {
  const a = await person(500, 'plain_member');
  const ad = await admin();
  const made = (await a.call('create', { title: 'x', body: 'hello' })).data;
  await ad.admin('POST', 'read-only', { on: true });
  assert.equal((await a.call('list')).status, 200);
  assert.equal((await a.call('topic', { topic_id: made.topic_id })).status, 200);
  assert.equal((await a.call('mentions')).status, 200);
  assert.equal((await a.call('reply', { topic_id: made.topic_id, body: 'no' })).status, 503);
});

test('forum: is part of the backup and comes back', async () => {
  const a = await person(500, 'plain_member');
  await a.call('create', { title: 'keep me', body: 'hello @big_contributor', category: 'bugs' });
  await ensureSchema(env);
  const backup = await buildBackup(env);
  assert.equal(backup.forum_topics.length, 1);
  assert.equal(backup.forum_posts.length, 1);
  assert.equal(backup.forum_mentions.length, 1);
  sql('DELETE FROM forum_topics');
  sql('DELETE FROM forum_posts');
  sql('DELETE FROM forum_mentions');
  await restoreBackup(env, backup, 'replace');
  assert.equal((await a.call('list')).data.topics[0].title, 'keep me');
  assert.equal(rows('SELECT name_key FROM forum_mentions')[0].name_key, 'big_contributor');
});

test('the admin page with the forum tab still parses', () => {
  const html = adminHtml('nonce');
  const script = /<script[^>]*>([\s\S]*)<\/script>/.exec(html)[1];
  assert.ok(script.includes('function viewForum'));
  new Function(script);
});
