// Custom emojis and badge emojis (2.4.0).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { adminHtml } from '../src/admin_page.js';
import { buildBackup, restoreBackup } from '../src/backup.js';
import { MockDanbooru, URLS, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.add(700, 'third_member', 20, 'Member');
  danbooru.install();
});

const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);
const MD5_PFP = 'abcdef0123456789abcdef0123456789';

async function person(id) {
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const key = danbooru.lastPasskey();
  const post = (path, body) => c.call('POST', '/api/emoji/' + path, { user_id: id, passkey: key, ...body });
  return { c, id, key, save: (body) => post('save', { url: URLS.pfp, src: 'post:35', ...body }), remove: (name) => post('delete', { name }) };
}

async function admin() {
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return ad;
}

const list = async () => (await makeClient(env).call('GET', '/api/emojis')).data;
const names = async () => (await list()).emojis.map((e) => e.name);

test('emojis: five per person, edit and delete at once, names are unique', async () => {
  const a = await person(500);
  const b = await person(600);
  const made = await a.save({ name: ':Happy_Cat:' });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(made.data.emoji.name, 'happy_cat');
  assert.deepEqual(await names(), ['happy_cat'], 'the list is fresh after a change');
  assert.equal((await b.save({ name: 'happy_cat' })).data.error, 'name_taken');
  for (const bad of ['ab', '123', 'https', 'no-dash', 'x'.repeat(33)]) assert.equal((await a.save({ name: bad })).data.error, 'bad_name', bad);
  for (let i = 2; i <= 5; i++) assert.equal((await a.save({ name: 'cat_' + i })).status, 200);
  assert.equal((await a.save({ name: 'cat_6' })).data.error, 'emoji_limit');
  // changing one of your own is not a sixth
  assert.equal((await a.save({ name: 'cat_six', old_name: 'cat_5' })).status, 200);
  assert.equal((await b.save({ name: 'mine_now', old_name: 'cat_2' })).data.error, 'not_found', 'not your emoji');
  assert.equal((await b.remove('cat_2')).status, 404);
  assert.equal((await a.remove('cat_2')).status, 200);
  assert.deepEqual(await names(), ['cat_3', 'cat_4', 'cat_six', 'happy_cat']);
});

test('emojis: the passkey is needed, the picture must be a general or sensitive post or asset, animated ones need the level', async () => {
  const anon = makeClient(env);
  assert.equal((await anon.call('POST', '/api/emoji/save', { user_id: 500, name: 'nope', url: URLS.pfp, src: 'post:35' })).status, 401);
  const a = await person(700); // a plain member
  assert.equal((await a.save({ name: 'no_source', src: '' })).data.error, 'bad_source');
  assert.equal((await a.save({ name: 'elsewhere', url: 'https://example.com/a.png' })).data.error, 'bad_picture');
  assert.equal((await a.save({ name: 'moving', url: URLS.gif })).data.error, 'animated_not_allowed');
  assert.equal((await a.save({ name: 'moving', animated: true })).data.error, 'animated_not_allowed');
  assert.equal((await a.save({ name: 'untagged', src: 'asset:77' })).data.error, 'asset_untagged');
  const tag = (rating) => a.c.call('POST', '/api/asset', { user_id: 700, passkey: a.key, asset_id: 77, md5: MD5_PFP, rating, tags: '1girl solo smile' });
  assert.equal((await tag('e')).status, 200);
  assert.equal((await a.save({ name: 'spicy', src: 'asset:77' })).data.error, 'bad_rating');
  assert.equal((await tag('s')).status, 200);
  assert.equal((await a.save({ name: 'fine', src: 'asset:77' })).status, 200);
});

test('emojis: badges are emojis too (not the voted-out ones), their names are taken, and who holds them is public unless hidden', async () => {
  const a = await person(500);
  await makeClient(env).call('GET', '/api/profile/1'); // makes the tables
  const t = Math.floor(Date.now() / 1000);
  for (const tag of ['blue_archive', 'aris_(blue_archive)', 'voted_out']) sql('INSERT INTO tag_badges (tag, category, name, icon, named_by, created_at, updated_at) VALUES (?, ?, ?, ?, 500, ?, ?)', tag, 'copyright', tag, URLS.banner, t, t);
  sql("INSERT INTO tag_exclusions (tag, excluded_by, created_at) VALUES ('voted_out', 'admin', ?)", t);
  for (const [uid, tag, hidden] of [[500, 'blue_archive', 0], [500, 'aris_(blue_archive)', 1], [600, 'aris_(blue_archive)', 0]]) {
    sql('INSERT INTO tag_holders (user_id, tag, count, tier, hidden, created_at, updated_at) VALUES (?, ?, 1500, ?, ?, ?, ?)', uid, tag, 'share', hidden, t, t);
  }
  assert.deepEqual((await list()).badges, [['aris_(blue_archive)', URLS.banner], ['blue_archive', URLS.banner]]);
  assert.equal((await a.save({ name: 'blue_archive' })).data.error, 'name_is_badge');
  const held = await makeClient(env).call('GET', '/api/emojis/held?ids=500,600,700,x');
  assert.deepEqual(held.data.held, { 500: ['blue_archive'], 600: ['aris_(blue_archive)'] });
});

test('emojis: the admin lists and deletes them, and they are part of the backup', async () => {
  const a = await person(500);
  await a.save({ name: 'kept' });
  await a.save({ name: 'thrown' });
  const ad = await admin();
  assert.deepEqual((await ad.admin('GET', 'emojis')).data.emojis.map((e) => e.name), ['kept', 'thrown']);
  assert.equal((await ad.admin('DELETE', 'emojis/thrown')).data.deleted, true);
  assert.deepEqual(await names(), ['kept']);
  assert.match(adminHtml(), /Custom emojis/);

  const backup = await buildBackup(env);
  assert.equal(backup.emojis.length, 1);
  sql('DELETE FROM emojis');
  await restoreBackup(env, backup, { mode: 'replace' });
  assert.equal(env.PROFILES_DB.raw.prepare('SELECT owner_id FROM emojis WHERE name = ?').get('kept').owner_id, 500);
});
