// 20 / 50 / 100 per page (script 2.5.0): a script may ask for one of these sizes; without it (older scripts) every list keeps its own size.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ensureSchema } from '../src/schema.js';
import { askedPer, now } from '../src/util.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru;
beforeEach(async () => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.install();
  await ensureSchema(env);
});

const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);
const get = async (path) => (await makeClient(env).call('GET', path)).data;

async function person(id) {
  danbooru.add(id, 'member_' + id, 20, 'Member');
  const c = makeClient(env);
  await c.call('POST', '/api/passkey/request', { user_id: id });
  const key = danbooru.lastPasskey();
  const s = await c.call('POST', '/api/profile', { user_id: id, passkey: key, profile: { bio: 'hello' } });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  return { id, key, call: async (path, body = {}) => (await c.call('POST', path, { user_id: id, passkey: key, ...body })).data };
}

test('only 20, 50 and 100 are taken', () => {
  assert.equal(askedPer('20', 10), 20);
  assert.equal(askedPer(50, 10), 50);
  assert.equal(askedPer('100', 10), 100);
  for (const bad of [null, undefined, '', '10', '1000', '-1', 'abc', 21]) assert.equal(askedPer(bad, 10), 10, String(bad));
});

test('comments and the comment feed', async () => {
  await person(600);
  for (let i = 1; i <= 60; i += 1) sql('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (600, 600, ?, ?, ?)', 'member_600', 'comment ' + i, now());
  const plain = await get('/api/comments/600');
  assert.deepEqual([plain.per_page, plain.pages, plain.comments.length], [10, 6, 10]);
  const fifty = await get('/api/comments/600?per=50&page=2');
  assert.deepEqual([fifty.per_page, fifty.pages, fifty.comments.length, fifty.comments[0].body], [50, 2, 10, 'comment 10']);
  assert.equal((await get('/api/comment-feed')).comments.length, 20);
  const feed = await get('/api/comment-feed?per=100');
  assert.deepEqual([feed.per_page, feed.pages, feed.comments.length], [100, 1, 60]);
});

test('forum: topics, posts and my posts; a post id still opens the page it is on', async () => {
  const me = await person(600);
  for (let i = 1; i <= 30; i += 1) sql('INSERT INTO forum_topics (title, author_id, author_name, created_at, updated_at) VALUES (?, 600, ?, ?, ?)', 'topic ' + i, 'member_600', i, i);
  for (let i = 1; i <= 45; i += 1) sql('INSERT INTO forum_posts (topic_id, author_id, author_name, body, created_at) VALUES (1, 600, ?, ?, ?)', 'member_600', 'post ' + i, i);
  const list = await me.call('/api/forum/list');
  assert.deepEqual([list.topics.length, list.pages], [20, 2]);
  const big = await me.call('/api/forum/list', { per: 50 });
  assert.deepEqual([big.topics.length, big.pages], [30, 1]);
  const last = await me.call('/api/forum/topic', { post_id: 45, per: 20 });
  assert.deepEqual([last.page, last.pages, last.posts[0].number, last.posts.length], [3, 3, 41, 5]);
  const half = await me.call('/api/forum/topic', { post_id: 45, per: 50 });
  assert.deepEqual([half.page, half.pages, half.posts.length, half.posts[44].number], [1, 1, 45, 45]);
  const mine = await me.call('/api/forum/mine', { per: 100 });
  assert.deepEqual([mine.items.length, mine.pages], [45, 1]);
});

test('older badge requests, badge holders and medal holders', async () => {
  const old = now() - 30 * 86400;
  for (let i = 1; i <= 30; i += 1) {
    sql(`INSERT INTO bur_requests (tag, new_name, new_icon, old_name, old_icon, requested_by, created_at, ends_at, status, decided_at)
         VALUES ('tag_${i}', 'n', 'i', 'o', 'i', 600, ?, ?, 'approved', ?)`, old, old, old + i);
  }
  const all = await get('/api/bur?older=0');
  assert.deepEqual([all.requests.length, all.more], [30, false], 'without a size: 50 at a time');
  const twenty = await get('/api/bur?older=0&per=20');
  assert.deepEqual([twenty.requests.length, twenty.more], [20, true]);
  const rest = await get('/api/bur?older=20&per=20');
  assert.deepEqual([rest.requests.length, rest.more], [10, false]);

  sql("INSERT INTO tag_badges (tag, category, name, icon, created_at, updated_at) VALUES ('wide', 'general', 'Wide', 'x', 1, 1)");
  for (let i = 1; i <= 30; i += 1) {
    sql("INSERT INTO profiles (user_id, user_name, data, disabled, created_at, updated_at) VALUES (?, ?, '{}', 0, 1, 1)", 2000 + i, 'holder_' + i);
    sql("INSERT INTO tag_holders (user_id, tag, count, tier, created_at, updated_at) VALUES (?, 'wide', ?, 'share', 1, 1)", 2000 + i, 100 + i);
  }
  const plain = await get('/api/tag-badges/holders?tag=wide');
  assert.deepEqual([plain.holders.length, plain.limit], [30, 50]);
  const page2 = await get('/api/tag-badges/holders?tag=wide&per=20&offset=20');
  assert.deepEqual([page2.holders.length, page2.limit, page2.total, page2.holders[0].count], [10, 20, 30, 110]);
});

test('the change history of an asset says how long it is', async () => {
  sql("INSERT INTO assets (asset_id, md5, rating, tags, created_at, updated_at) VALUES (9, 'x', 'g', '1girl', 1, 1)");
  for (let i = 1; i <= 70; i += 1) sql("INSERT INTO asset_history (asset_id, version, action, created_at) VALUES (9, ?, 'edit', ?)", i, i);
  const plain = await get('/api/asset/9/history');
  assert.deepEqual([plain.history.length, plain.total], [50, 70]);
  const page4 = await get('/api/asset/9/history?per=20&offset=60');
  assert.deepEqual([page4.history.length, page4.total, page4.history[0].version], [10, 70, 10]);
});

test('the tag census list and a leaderboard', async () => {
  for (let i = 1; i <= 60; i += 1) sql("INSERT INTO tag_census (tag, category, state, uploaders, requested_at, updated_at) VALUES (?, 'general', 'queued', 0, 1, 1)", 'tag_' + String(i).padStart(2, '0'));
  const plain = await get('/api/tag-census/list?page=1');
  assert.deepEqual([plain.rows.length, plain.per_page], [50, 50]);
  const twenty = await get('/api/tag-census/list?page=3&per=20&sort=name');
  assert.deepEqual([twenty.rows.length, twenty.per_page, twenty.total, twenty.rows[0].tag], [20, 20, 60, 'tag_41']);
  // a finished tag with 300 uploaders: the stored top 100 and the saved counts
  const counts = [];
  for (let i = 0; i < 300; i += 1) counts.push(5000 + i, 1000 - i);
  const top = [];
  for (let i = 0; i < 100; i += 1) top.push([5000 + i, 'user ' + (5000 + i), 1000 - i]);
  const hist = counts.filter((x, i) => i % 2 === 1).map((n) => [n, 1]);
  const { encodeCounts } = await import('../src/census.js');
  sql("INSERT INTO tag_census (tag, category, state, uploaders, counts, hist, top, requested_at, updated_at) VALUES ('wide_tag', 'general', 'done', 300, ?, ?, ?, 1, 1)", encodeCounts(new Uint32Array(counts)), JSON.stringify(hist), JSON.stringify(top));
  const first = await get('/api/tag-census/wide_tag');
  assert.deepEqual([first.pages, first.per_page, first.top.length], [3, 100, 100]);
  const inside = await get('/api/tag-census/wide_tag?per=50&page=2');
  assert.deepEqual([inside.pages, inside.top.length, inside.top[0].rank, inside.top[0].user_id], [6, 50, 51, 5050]);
  const beyond = await get('/api/tag-census/wide_tag?per=20&page=6');
  assert.deepEqual([beyond.pages, beyond.top.length, beyond.top[0].rank, beyond.top[0].user_id, beyond.top[19].rank], [15, 20, 101, 5100, 120]);
});
