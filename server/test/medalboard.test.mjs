// The public medal board (2.3.0): GET /api/medals (every medal with how many people reached each level) and GET /api/medals/<id>/holders (who).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MockDanbooru, SRC, URLS, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.install();
  danbooru.add(701, 'second_user', 20, 'Member');
  danbooru.add(702, 'third_user', 20, 'Member');
});

async function login(id) {
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { c, key: danbooru.lastPasskey(), id };
}
async function admin() {
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return ad;
}
const anon = () => makeClient(env);
const send = (u, body) => u.c.call('POST', '/api/badges', { user_id: u.id, passkey: u.key, ...body });
const scan = (u, target, body) => u.c.call('POST', '/api/scan', { user_id: u.id, passkey: u.key, target_id: target, target_name: 'someone_' + target, ...body });
const saveProfile = (u, profile) => u.c.call('POST', '/api/profile', { user_id: u.id, passkey: u.key, profile: { bio: 'hello', pfp: URLS.pfp, pfp_src: SRC.pfp, ...profile } });
const nums = (stats, extra = {}) => ({ stats: { uploads: null, approvals: null, post_changes: null, translated_posts: null, note_changes: null, flags: null, ...stats }, extra, feedback: [] });
const medal = (data, id) => data.medals.find((m) => m.id === id);

test('with nobody on the board every medal is listed with zero holders and the same fields the script already knows', async () => {
  const r = await anon().call('GET', '/api/medals');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.medals.map((m) => m.id), ['uploads', 'approvals', 'gardener', 'flagger', 'translator', 'fell_again', 'oldge', 'unc']);
  const up = medal(r.data, 'uploads');
  assert.equal(up.name, 'Power uploader');
  assert.deepEqual(up.levels, [500, 2000, 10000, 50000]);
  assert.equal(up.icons.length, 4);
  assert.deepEqual(up.reached, [0, 0, 0, 0]);
  assert.ok(r.data.medals.every((m) => m.reached.length === m.levels.length));
});

test('people are counted per level and listed best first; own numbers beat a visitor\'s scan', async () => {
  const a = await login(500);
  const b = await login(600);
  const c = await login(701);
  for (const u of [a, b, c]) await saveProfile(u, {});
  await send(a, nums({ uploads: 5323, joined: '2004-06-01' }, { fell_again: 25 }));
  await send(b, nums({ uploads: 600, joined: '2004-06-01' }));
  await send(c, nums({ uploads: 120 })); // below the first level
  // somebody scans person 500 with big numbers: ignored, the own numbers win
  const d = await login(702);
  await scan(d, 500, nums({ uploads: 90000 }));

  const board = await anon().call('GET', '/api/medals');
  assert.deepEqual(medal(board.data, 'uploads').reached, [2, 1, 0, 0]);
  assert.deepEqual(medal(board.data, 'fell_again').reached, [1, 1, 0, 0]);
  assert.equal(medal(board.data, 'oldge').reached[3], 2, 'joined 2004: 12+ years');
  assert.deepEqual(medal(board.data, 'approvals').reached, [0, 0, 0, 0]);

  const who = await anon().call('GET', '/api/medals/uploads/holders');
  assert.equal(who.status, 200, JSON.stringify(who.data));
  assert.equal(who.data.total, 2);
  assert.deepEqual(who.data.holders.map((h) => [h.id, h.level, h.value]), [[500, 2, 5323], [600, 1, 600]]);
  assert.equal(who.data.holders[0].name, 'plain_member');
});

test('a person who hides their medals, a disabled profile, a person with no profile and a scanned stranger are not on the board', async () => {
  const a = await login(500);
  const b = await login(600);
  const c = await login(701);
  const d = await login(702);
  await saveProfile(a, {});
  await saveProfile(b, { hide_medals: true });
  await saveProfile(c, {});
  await send(a, nums({ uploads: 700 }));
  await send(b, nums({ uploads: 800 }));
  await send(c, nums({ uploads: 900 }));
  // 1686207 has no profile; the visitor's scan of this stranger makes a temporary record
  await scan(d, 1686207, nums({ uploads: 1000 }));
  assert.deepEqual((await anon().call('GET', '/api/medals/uploads/holders')).data.holders.map((h) => h.id).sort(), [500, 701]);

  const ad = await admin();
  await ad.admin('POST', 'profile/701/disable', { disabled: true });
  const after = await anon().call('GET', '/api/medals/uploads/holders');
  assert.deepEqual(after.data.holders.map((h) => h.id), [500]);
  assert.deepEqual(medal((await anon().call('GET', '/api/medals')).data, 'uploads').reached, [1, 0, 0, 0]);
  await ad.admin('POST', 'profile/701/disable', { disabled: false });
  assert.equal((await anon().call('GET', '/api/medals/uploads/holders')).data.total, 2);
});

test('a temporary record of somebody who has a profile but never sent numbers is used until they send their own', async () => {
  const a = await login(500);
  const d = await login(702);
  await saveProfile(a, {});
  await scan(d, 500, nums({ uploads: 2500 }));
  assert.deepEqual((await anon().call('GET', '/api/medals/uploads/holders')).data.holders.map((h) => [h.id, h.level]), [[500, 2]]);
  await send(a, nums({ uploads: 100 }));
  assert.equal((await anon().call('GET', '/api/medals/uploads/holders')).data.total, 0);
});

test('medals the admin makes work: a tag medal, a medal that reads the public birthday, a switched-off medal and a bad id', async () => {
  const a = await login(500);
  const b = await login(600);
  await saveProfile(a, { birthday: '24/03/2001', birthday_public: true });
  await saveProfile(b, { birthday: '24/03/2001', birthday_public: false });
  const ad = await admin();
  const icon = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
  assert.equal((await ad.admin('PUT', 'medals/foodie', { name: 'Foodie', kind: 'progress', source: 'tag', req: 'food_focus', levels: [10, 50, 200, 1000], icons: [icon], unit: 'posts' })).status, 200);
  assert.equal((await ad.admin('PUT', 'medals/adult', { name: 'Adult', kind: 'progress', source: 'stat', req: 'age_years', levels: [18, 21, 30, 40], icons: [icon] })).status, 200);
  await send(a, nums({ uploads: 10 }, { foodie: 60 })); // (the numbers of a medal are only kept once the medal exists)
  await send(b, nums({ uploads: 10 }, { foodie: 5 }));
  const foodie = await anon().call('GET', '/api/medals/foodie/holders');
  assert.deepEqual(foodie.data.holders.map((h) => [h.id, h.level]), [[500, 2]]);
  assert.deepEqual(medal((await anon().call('GET', '/api/medals')).data, 'foodie').reached, [1, 1, 0, 0]);
  const adult = await anon().call('GET', '/api/medals/adult/holders');
  assert.deepEqual(adult.data.holders.map((h) => h.id), [500], 'a private birthday is not read');
  assert.ok(adult.data.holders[0].value >= 21 && adult.data.holders[0].level >= 2);
  // a one-time medal that needs 1
  await ad.admin('PUT', 'medals/solo', { name: 'Solo', kind: 'once', source: 'tag', req: 'solo_tag', levels: [1], icons: [icon] });
  await send(b, nums({ uploads: 10 }, { solo: 1 }));
  assert.deepEqual((await anon().call('GET', '/api/medals/solo/holders')).data.holders.map((h) => [h.id, h.level]), [[600, 1]]);
  // switched off: gone from the board, and 404 for the holders
  await ad.admin('PUT', 'medals/foodie', { name: 'Foodie', kind: 'progress', source: 'tag', req: 'food_focus', levels: [10, 50, 200, 1000], icons: [icon], enabled: false });
  assert.ok(!medal((await anon().call('GET', '/api/medals')).data, 'foodie'));
  const off = await anon().call('GET', '/api/medals/foodie/holders');
  assert.equal(off.status, 404);
  assert.equal(off.data.error, 'no_medal');
  assert.equal((await anon().call('GET', '/api/medals/nothing_here/holders')).status, 404);
  assert.equal((await anon().call('GET', '/api/medals/x%27%20OR%201=1/holders')).status, 404);
});

test('the holders list is paged, the offset is limited, and nothing can be changed through the board', async () => {
  // 55 people with a medal: made straight in the database (the board only reads)
  await anon().call('GET', '/api/medals'); // (the tables are made by the first request)
  await anon().call('GET', '/api/profile/500');
  const t = Math.floor(Date.now() / 1000);
  for (let i = 0; i < 55; i++) {
    const id = 9000 + i;
    await env.PROFILES_DB.prepare('INSERT INTO profiles (user_id, data, user_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').bind(id, '{}', 'person_' + i, t, t).run();
    await env.PROFILES_DB.prepare("INSERT INTO badge_data (user_id, kind, user_name, stats, extra, feedback, created_at, updated_at) VALUES (?, 'own', ?, ?, '{}', '[]', ?, ?)")
      .bind(id, 'person_' + i, JSON.stringify({ uploads: 1000 + i }), t, t).run();
  }
  const p1 = (await anon().call('GET', '/api/medals/uploads/holders')).data;
  assert.equal(p1.total, 55);
  assert.equal(p1.holders.length, 50);
  assert.equal(p1.holders[0].value, 1054, 'best first');
  const p2 = (await anon().call('GET', '/api/medals/uploads/holders?offset=50')).data;
  assert.equal(p2.holders.length, 5);
  assert.equal(p2.holders[4].value, 1000);
  assert.equal((await anon().call('GET', '/api/medals/uploads/holders?offset=-4')).data.offset, 0);
  assert.equal((await anon().call('GET', '/api/medals/uploads/holders?offset=99999999')).data.holders.length, 0);
  assert.equal((await anon().call('POST', '/api/medals', {})).status, 404, 'there is no way to write to the board');
});
