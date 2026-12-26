// Profile likes, profile visits, private browsing and the medal numbers this site counts itself (2.5.0).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, restoreBackup } from '../src/backup.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.add(700, 'third_member', 20, 'Member');
  danbooru.install();
});

async function person(id) {
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const key = danbooru.lastPasskey();
  const s = await c.call('POST', '/api/profile', { user_id: id, passkey: key, profile: { bio: 'hello ' + id } });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  return {
    c, id, key,
    social: (path, body = {}) => c.call('POST', '/api/social/' + path, { user_id: id, passkey: key, ...body }),
    visit: async (profile) => (await c.call('POST', '/api/visit', { profile_id: profile, user_id: id, user_name: 'user' + id, passkey: key })).data,
  };
}
const stranger = (profile, body = {}) => makeClient(env).call('POST', '/api/visit', { profile_id: profile, ...body });

test('every opening of a profile counts, your own never does, and the owner sees who came most', async () => {
  const owner = await person(500);
  const a = await person(600);
  const b = await person(700);
  for (let i = 0; i < 3; i++) await a.visit(500);
  await b.visit(500);
  await stranger(500);
  assert.equal((await owner.visit(500)).visits, 5, 'the owner looking is not a visit');
  const list = (await owner.social('visitors')).data;
  assert.equal(list.total, 5);
  assert.equal(list.anonymous, 1, 'a visitor without an account is nobody in particular');
  assert.deepEqual(list.visitors.map((v) => [v.id, v.visits]), [[600, 3], [700, 1]]);
  assert.equal((await a.social('visitors')).data.total, 0, 'only your own list');
});

test('a wrong passkey cannot put somebody else\'s name on a visit', async () => {
  const owner = await person(500);
  await person(600);
  const r = await stranger(500, { user_id: 600, passkey: 'not-the-passkey' });
  assert.equal(r.data.visits, 1);
  assert.equal(r.data.bad_passkey, true, 'the script is told to forget it');
  const list = (await owner.social('visitors')).data;
  assert.deepEqual([list.anonymous, list.visitors.length], [1, 0]);
});

test('private browsing hides the visitor, and hides who visits them, also after it is switched off', async () => {
  const owner = await person(500);
  const shy = await person(600);
  assert.equal((await shy.social('settings', { visit_private: true })).data.settings.visit_private, true);
  assert.equal((await shy.social('settings-read')).data.settings.visit_private, true);
  await shy.visit(500); // the private person looks at others: counted, not named
  await owner.visit(600); // somebody looks at the private person: not named either
  await shy.social('settings', { visit_private: false });
  const seen = (await owner.social('visitors')).data;
  assert.deepEqual([seen.total, seen.anonymous, seen.visitors.length], [1, 1, 0]);
  const theirs = (await shy.social('visitors')).data;
  assert.deepEqual([theirs.total, theirs.anonymous, theirs.visitors.length], [1, 1, 0]);
  await shy.visit(500);
  assert.equal((await owner.social('visitors')).data.visitors[0].id, 600, 'from now on they are named again');
});

test('a thumbs up is one per person, can be taken back, and never your own', async () => {
  await person(500);
  const a = await person(600);
  const b = await person(700);
  assert.deepEqual([(await a.social('like', { other: 500 })).data.likes, (await a.social('like', { other: 500 })).data.likes], [1, 1]);
  assert.equal((await b.social('like', { other: 500 })).data.likes, 2);
  assert.equal((await a.visit(500)).liked, true);
  assert.equal((await a.social('like', { other: 500, on: false })).data.likes, 1);
  assert.equal((await a.social('like', { other: 600 })).status, 422);
  assert.equal((await makeClient(env).call('POST', '/api/social/like', { user_id: 600, other: 500 })).status, 401);
});

test('friends, likes and visits are numbers a medal can be made of', async () => {
  const owner = await person(500);
  const a = await person(600);
  await a.social('friend', { other: 500, action: 'request' });
  await owner.social('friend', { other: 600, action: 'accept' });
  await a.social('like', { other: 500 });
  await a.visit(500);
  await a.visit(500);
  await owner.c.call('POST', '/api/badges', { user_id: 500, passkey: owner.key, stats: { uploads: 5, friend_count: 999 } });
  const profile = (await makeClient(env).call('GET', '/api/profile/500')).data;
  assert.deepEqual(
    [profile.badges.stats.friend_count, profile.badges.stats.like_count, profile.badges.stats.visit_count], [1, 1, 2], 'counted here, not taken from the script');
  env.PROFILES_DB.raw.prepare("INSERT INTO medal_defs (id, name, kind, source, req, levels, icons, enabled, sort, built_in, created_at, updated_at) VALUES ('popular', 'Popular', 'progress', 'stat', 'visit_count', '[2,10]', '[\"https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.jpg\"]', 1, 99, 0, 1, 1)").run();
  const holders = (await makeClient(env).call('GET', '/api/medals/popular/holders')).data;
  assert.deepEqual(holders.holders.map((h) => [h.id, h.value, h.level]), [[500, 2, 1]]);
});

test('a backup keeps likes, visits and the privacy choice', async () => {
  await person(500);
  const a = await person(600);
  await a.social('like', { other: 500 });
  await a.visit(500);
  await a.social('settings', { visit_private: true });
  const backup = JSON.parse(JSON.stringify(await buildBackup(env)));
  const other = makeEnv();
  await makeClient(other).call('GET', '/api/status');
  await restoreBackup(other, backup, { mode: 'replace' });
  const one = (q) => ({ ...other.PROFILES_DB.raw.prepare(q).get() });
  assert.equal(one('SELECT COUNT(*) AS n FROM profile_likes').n, 1);
  assert.equal(one('SELECT visits FROM profile_counts WHERE user_id = 500').visits, 1);
  assert.equal(one('SELECT visit_private FROM social_settings WHERE user_id = 600').visit_private, 1);
});
