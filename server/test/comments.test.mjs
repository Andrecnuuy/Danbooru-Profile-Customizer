// Comment embeds, comment reports and the comment feed (script 2.2.0).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, restoreBackup } from '../src/backup.js';
import { commentEmbeds } from '../src/social.js';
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

async function person(id, profile = { bio: 'hello ' + id }) {
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const key = danbooru.lastPasskey();
  if (profile) {
    const s = await c.call('POST', '/api/profile', { user_id: id, passkey: key, profile });
    assert.equal(s.status, 200, JSON.stringify(s.data));
  }
  const call = (path, body = {}) => c.call('POST', '/api/social/' + path, { user_id: id, passkey: key, ...body });
  return { c, id, key, call };
}

async function admin() {
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return ad;
}

const reader = () => makeClient(env);

test('embeds are found in order, in any spacing and case', () => {
  assert.deepEqual(commentEmbeds('look !post #12 and !ASSET#345\nnothing: post #9, thumb #8'), [{ type: 'post', id: 12 }, { type: 'asset', id: 345 }]);
  assert.deepEqual(commentEmbeds(''), []);
  assert.equal(commentEmbeds('!post #1234567890123')[0].id, 123456789012, 'ids are cut at 12 digits');
});

test('comments: up to two picture embeds, an asset does not have to be tagged', async () => {
  await person(500);
  const b = await person(600);
  const ok = await b.call('comment', { profile_id: 500, body: 'cute !post #123 and !asset #999 (nobody tagged this asset)' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const three = await b.call('comment', { profile_id: 500, body: '!post #1 !post #2 !asset #3' });
  assert.equal(three.status, 422);
  assert.equal(three.data.error, 'too_many_embeds');
  assert.equal(rows('SELECT body FROM profile_comments').length, 1);
  const read = (await reader().call('GET', '/api/comments/500')).data;
  assert.equal(read.comments[0].body, 'cute !post #123 and !asset #999 (nobody tagged this asset)');
});

test('comment report: stored with a copy of the text, repeats and own comments refused, reasons checked', async () => {
  await person(500);
  const author = await person(600);
  const reporter = await person(700);
  const id = (await author.call('comment', { profile_id: 500, body: 'something rude !asset #5' })).data.id;

  assert.equal((await reporter.call('comment/report', { id, reason: 'nonsense' })).data.error, 'bad_reason');
  assert.equal((await reporter.call('comment/report', { reason: 'rude' })).data.error, 'bad_id');
  assert.equal((await reporter.call('comment/report', { id: 99999, reason: 'rude' })).status, 404);
  assert.equal((await author.call('comment/report', { id, reason: 'rude' })).data.error, 'self');
  const good = await reporter.call('comment/report', { id, reason: 'picture', note: 'the asset has no rating' });
  assert.equal(good.status, 200, JSON.stringify(good.data));
  assert.equal((await reporter.call('comment/report', { id, reason: 'rude' })).data.error, 'already_reported');

  const stored = rows('SELECT * FROM comment_reports')[0];
  assert.equal(stored.status, 'open');
  assert.equal(stored.comment_id, id);
  assert.equal(stored.profile_id, 500);
  assert.equal(stored.author_id, 600);
  assert.equal(stored.reporter_id, 700);
  assert.equal(stored.reason, 'picture');
  assert.equal(stored.body, 'something rude !asset #5');
  assert.equal(stored.note, 'the asset has no rating');

  // Without a passkey nobody reports.
  const anon = makeClient(env);
  const r = await anon.call('POST', '/api/social/comment/report', { user_id: 700, passkey: 'nope', id, reason: 'rude' });
  assert.ok(r.status === 401 || r.status === 403, String(r.status));
});

test('comment report: a limit per day', async () => {
  await person(500);
  const author = await person(600);
  const reporter = await person(700);
  let last;
  for (let i = 0; i < 12; i++) {
    const id = sql('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (500, 600, ?, ?, ?)', 'big_contributor', 'c ' + i, 1000 + i).lastInsertRowid;
    last = await reporter.call('comment/report', { id: Number(id), reason: 'spam' });
  }
  assert.equal(last.status, 429);
  assert.equal(rows('SELECT * FROM comment_reports').length, 10);
});

test('comment report: the admin sees it, deletes the comment (closing every report about it), dismisses another', async () => {
  const owner = await person(500);
  const author = await person(600);
  const r1 = await person(700);
  const id = (await author.call('comment', { profile_id: 500, body: 'bad one' })).data.id;
  const id2 = (await author.call('comment', { profile_id: 500, body: 'fine one' })).data.id;
  await r1.call('comment/report', { id, reason: 'rude' });
  await owner.call('comment/report', { id, reason: 'spam' });
  await r1.call('comment/report', { id: id2, reason: 'other' });
  const ad = await admin();
  const overview = (await ad.admin('GET', 'social')).data;
  assert.equal(overview.comment_reports.filter((x) => x.status === 'open').length, 3);

  const first = overview.comment_reports.find((x) => x.comment_id === id);
  assert.equal((await ad.admin('POST', `comment-reports/${first.id}`, { action: 'delete', note: 'gone' })).status, 200);
  assert.equal(rows('SELECT * FROM profile_comments WHERE id = ?', id).length, 0);
  assert.deepEqual(rows('SELECT status FROM comment_reports WHERE comment_id = ?', id).map((r) => r.status), ['deleted', 'deleted']);

  const second = rows('SELECT id FROM comment_reports WHERE comment_id = ?', id2)[0];
  assert.equal((await ad.admin('POST', `comment-reports/${second.id}`, { action: 'dismiss' })).status, 200);
  assert.equal(rows('SELECT status FROM comment_reports WHERE id = ?', second.id)[0].status, 'dismissed');
  assert.equal(rows('SELECT * FROM profile_comments WHERE id = ?', id2).length, 1, 'dismissing keeps the comment');

  assert.equal((await ad.admin('POST', `comment-reports/${second.id}`, { action: 'fly' })).status, 422);
  assert.equal((await ad.admin('POST', 'comment-reports/99999', { action: 'dismiss' })).status, 404);
  const anon = makeClient(env);
  assert.equal((await anon.admin('POST', `comment-reports/${second.id}`, { action: 'dismiss' })).status, 401);
});

test('comment report: when the author or the owner deletes the comment, its reports close by themselves', async () => {
  const owner = await person(500);
  const author = await person(600);
  const reporter = await person(700);
  const id = (await author.call('comment', { profile_id: 500, body: 'oops' })).data.id;
  await reporter.call('comment/report', { id, reason: 'rude' });
  await owner.call('comment/delete', { id });
  const rep = rows('SELECT status, admin_note FROM comment_reports')[0];
  assert.equal(rep.status, 'resolved');
  assert.match(rep.admin_note, /deleted/);
  const ad = await admin();
  const id2 = (await author.call('comment', { profile_id: 500, body: 'oops again' })).data.id;
  await reporter.call('comment/report', { id: id2, reason: 'rude' });
  await ad.admin('DELETE', `comments/${id2}`);
  assert.equal(rows('SELECT status FROM comment_reports WHERE comment_id = ?', id2)[0].status, 'deleted');
});

test('comment feed: newest first with the profile of each comment, twenty per page, public', async () => {
  await person(500);
  await person(600);
  await person(700);
  for (let i = 1; i <= 25; i++) sql('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)', i % 2 ? 500 : 600, 700, 'third_member', 'comment ' + i, 1000 + i);
  const first = (await reader().call('GET', '/api/comment-feed')).data;
  assert.equal(first.ok, true);
  assert.equal(first.total, 25);
  assert.equal(first.pages, 2);
  assert.equal(first.comments.length, 20);
  assert.equal(first.comments[0].body, 'comment 25');
  assert.equal(first.comments[0].profile_id, 500);
  assert.equal(first.comments[1].profile_id, 600);
  assert.equal(first.comments[0].author_id, 700);
  assert.equal(typeof first.comments[0].profile_name, 'string', 'the profile owner is named');
  const second = (await reader().call('GET', '/api/comment-feed?page=2')).data;
  assert.equal(second.comments.length, 5);
  assert.equal(second.comments[4].body, 'comment 1');
});

test('comment feed: filters by author or by profile; disabled and temporary profiles are left out', async () => {
  await person(500);
  await person(600);
  const b = await person(700);
  await b.call('comment', { profile_id: 500, body: 'to five hundred' });
  await b.call('comment', { profile_id: 600, body: 'to six hundred' });
  sql('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (500, 600, ?, ?, ?)', 'big_contributor', 'from six hundred', 2000);
  const byAuthor = (await reader().call('GET', '/api/comment-feed?author=700')).data;
  assert.equal(byAuthor.total, 2);
  const onProfile = (await reader().call('GET', '/api/comment-feed?profile=600')).data;
  assert.deepEqual(onProfile.comments.map((c) => c.body), ['to six hundred']);
  assert.equal((await reader().call('GET', '/api/comment-feed?author=junk')).data.total, 3, 'a bad filter is ignored');

  sql('UPDATE profiles SET disabled = 1 WHERE user_id = 600');
  assert.equal((await reader().call('GET', '/api/comment-feed')).data.total, 2);
  sql('UPDATE profiles SET disabled = 0 WHERE user_id = 600');
  sql('INSERT INTO profile_temp (user_id, created_at) VALUES (600, 1)');
  assert.equal((await reader().call('GET', '/api/comment-feed')).data.total, 2);
});

test('backup: comment reports make the round trip', async () => {
  await person(500);
  const author = await person(600);
  const reporter = await person(700);
  const id = (await author.call('comment', { profile_id: 500, body: 'report me' })).data.id;
  await reporter.call('comment/report', { id, reason: 'spam', note: 'ads' });
  const backup = await buildBackup(env);
  assert.equal(backup.comment_reports.length, 1);
  const env2 = makeEnv();
  await ensureSchema(env2);
  await restoreBackup(env2, JSON.parse(JSON.stringify(backup)), 'replace');
  const q = env2.PROFILES_DB.raw.prepare('SELECT * FROM comment_reports').all();
  assert.equal(q.length, 1);
  assert.equal(q[0].reason, 'spam');
  assert.equal(q[0].body, 'report me');
  await restoreBackup(env2, JSON.parse(JSON.stringify(backup)), 'merge');
  assert.equal(env2.PROFILES_DB.raw.prepare('SELECT COUNT(*) AS n FROM comment_reports').get().n, 1);
});
