// Asset tagging, picture sources (post / asset links), and - the main worry - what happens to data saved before this version.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { decodeBackupText, restoreBackup } from '../src/backup.js';
import { MockDanbooru, URLS, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.install();
});

async function login(id) {
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { c, key: danbooru.lastPasskey(), id };
}

const MD5_PFP = 'abcdef0123456789abcdef0123456789'; // the md5 inside URLS.pfp
const tag = (u, id, over = {}) => u.c.call('POST', '/api/asset', { user_id: u.id, passkey: u.key, asset_id: id, md5: MD5_PFP, rating: 'g', tags: '1girl solo smile', ...over });
const save = (u, profile) => u.c.call('POST', '/api/profile', { user_id: u.id, passkey: u.key, profile });
const read = (id) => makeClient(env).call('GET', '/api/profile/' + id);

// ------------------------------------------------------------------ asset records

test('tagging an asset: needs the passkey, cleans the tags, keeps a history, anybody with the script may edit it', async () => {
  const a = await login(500);
  const noKey = await a.c.call('POST', '/api/asset', { user_id: 500, asset_id: 77, md5: MD5_PFP, rating: 'g', tags: 'solo' });
  assert.equal(noKey.status, 401);

  const first = await tag(a, 77, { tags: ' Solo  1girl\nsmile solo ,  Smile ' });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.asset.tags, '1girl smile solo', 'lower-cased, de-duplicated, sorted');
  assert.equal(first.data.asset.version, 1);
  assert.equal(first.data.changed, true);

  const same = await tag(a, 77, { tags: 'smile solo 1girl' });
  assert.equal(same.data.changed, false, 'the same tags and rating are not a change');

  const b = await login(600);
  const edit = await tag(b, 77, { rating: 'q', tags: '1girl solo smile underwear' });
  assert.equal(edit.status, 200, 'wiki style: a second user can fix it');
  assert.equal(edit.data.asset.rating, 'q');
  assert.equal(edit.data.asset.version, 2);

  const pub = await makeClient(env).call('GET', '/api/assets?ids=77,78,x');
  assert.equal(pub.status, 200);
  assert.deepEqual(Object.keys(pub.data.assets), ['77']);
  assert.equal(pub.data.assets[77].md5, MD5_PFP);

  const hist = await makeClient(env).call('GET', '/api/asset/77/history');
  assert.equal(hist.data.history.length, 2);
  const newest = hist.data.history[0];
  assert.equal(newest.before_rating, 'g');
  assert.equal(newest.after_rating, 'q');
  assert.equal(newest.user_id, 600);
  assert.equal(hist.data.history[1].before_tags, null, 'the first entry has nothing before it');
});

test('asset records are validated', async () => {
  const a = await login(500);
  assert.equal((await tag(a, 77, { rating: 'x' })).status, 400);
  assert.equal((await tag(a, 77, { rating: 'explicit' })).status, 400, 'only g s q e');
  assert.equal((await tag(a, 77, { md5: 'nope' })).status, 400);
  assert.equal((await tag(a, 77, { tags: '   ' })).status, 422);
  assert.equal((await tag(a, 77, { tags: 'solo -1girl' })).status, 422, 'a tag cannot start with -');
  assert.equal((await tag(a, 77, { tags: 'sol*' })).status, 422, 'no wildcards in a tag name');
  assert.equal((await tag(a, 0)).status, 400);
  assert.equal((await tag(a, 77, { tags: 'x'.repeat(200) })).status, 422);
  assert.equal((await tag(a, 77)).status, 200);
});

test('an asset id keeps its file: another file cannot be registered under it; edit conflicts are noticed; the admin can lock and revert', async () => {
  const a = await login(500);
  await tag(a, 77);
  const wrong = await tag(a, 77, { md5: '11111111111111111111111111111111', tags: 'other' });
  assert.equal(wrong.status, 409);
  assert.equal(wrong.data.error, 'md5_mismatch');

  const stale = await tag(a, 77, { rating: 's', tags: 'solo', expected_version: 5 });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.error, 'changed');
  assert.equal(stale.data.asset.version, 1, 'the newest record is sent along');
  assert.equal((await tag(a, 77, { rating: 's', tags: 'solo', expected_version: 1 })).status, 200);

  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  assert.equal((await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() })).status, 200);

  const list = await ad.admin('GET', 'assets?q=77');
  assert.equal(list.data.total, 1);
  const lock = await ad.admin('POST', 'assets/77/lock', { locked: true });
  assert.equal(lock.data.asset.locked, true);
  const denied = await tag(a, 77, { rating: 'e', tags: 'anything' });
  assert.equal(denied.status, 403);
  assert.equal(denied.data.error, 'asset_locked');
  await ad.admin('POST', 'assets/77/lock', { locked: false });

  const detail = await ad.admin('GET', 'assets/77');
  const edit = detail.data.history.find((h) => h.action === 'edit');
  const undo = await ad.admin('POST', 'assets/77/revert', { history_id: edit.id, mode: 'undo' });
  assert.equal(undo.status, 200, JSON.stringify(undo.data));
  assert.equal(undo.data.asset.rating, 'g');
  assert.equal(undo.data.asset.tags, '1girl smile solo');
  const created = detail.data.history.find((h) => h.action === 'create');
  assert.equal((await ad.admin('POST', 'assets/77/revert', { history_id: created.id, mode: 'undo' })).status, 422, 'nothing before the first version');

  const byTag = await ad.admin('GET', 'assets?q=smile');
  assert.equal(byTag.data.total, 1);
  assert.equal((await ad.admin('GET', 'assets?q=nothinghere')).data.total, 0);
  // Everyone else may not use the admin API.
  assert.equal((await makeClient(env).admin('GET', 'assets')).status, 401);
});

// ------------------------------------------------------------------ pictures: post / asset sources

test('a new picture needs the post or asset it comes from; an asset must be tagged and be that file', async () => {
  const a = await login(500);

  const bare = await save(a, { pfp: URLS.pfp });
  assert.equal(bare.status, 422);
  assert.match(bare.data.message, /post or an asset/);
  assert.match(bare.data.message, /1\.5\.0/, 'the message tells an old script to update');

  const asPost = await save(a, { pfp: URLS.pfp, pfp_src: 'post:123' });
  assert.equal(asPost.status, 200, JSON.stringify(asPost.data));
  assert.equal(asPost.data.profile.pfp_src, 'post:123');

  const untagged = await save(a, { pfp: URLS.pfp, pfp_src: 'asset:77' });
  assert.equal(untagged.status, 422);
  assert.match(untagged.data.message, /asset #77 has not been tagged/);

  await tag(a, 77);
  const ok = await save(a, { pfp: URLS.pfp, pfp_src: 'asset:77', banner_left: URLS.banner, banner_left_src: 'post:9' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));

  // Another person claims asset 77 for a different file.
  const b = await login(600);
  const otherFile = await save(b, { pfp: URLS.banner, pfp_src: 'asset:77' });
  assert.equal(otherFile.status, 422);
  assert.match(otherFile.data.message, /not the file of asset #77/);

  assert.equal((await save(a, { pfp: URLS.pfp, pfp_src: 'asset 77' })).status, 422, 'the stored form is post:123 / asset:123');
  assert.equal((await save(a, { pfp: URLS.pfp, pfp_src: 'user:77' })).status, 422);

  // The tag records of the assets a profile uses come with the profile.
  const pub = await read(500);
  assert.equal(pub.data.assets[77].rating, 'g');
  assert.equal(pub.data.assets[77].tags, '1girl smile solo');
});

test('the bio may only embed assets that are tagged (an embed that was already there stays)', async () => {
  const a = await login(500);
  const r = await save(a, { bio: 'look\n!asset #88: a picture' });
  assert.equal(r.status, 422);
  assert.match(r.data.message, /asset #88/);
  assert.equal((await save(a, { bio: 'posts are fine\n!post #88' })).status, 200);

  await tag(a, 88);
  assert.equal((await save(a, { bio: 'look\n!asset #88: a picture' })).status, 200);
  const pub = await read(500);
  assert.equal(pub.data.assets[88].rating, 'g', 'embedded assets come with the profile too');

  // An embed of an asset nobody tagged, written before this version: leaving it alone must keep working.
  await env.PROFILES_DB.prepare('UPDATE profiles SET data = ? WHERE user_id = 500').bind(JSON.stringify({ bio: 'old\n!asset #99' })).run();
  assert.equal((await save(a, { bio: 'old\n!asset #99\nand a new line' })).status, 200);
  assert.equal((await save(a, { bio: 'old\n!asset #99\n!asset #100' })).status, 422, 'but a new untagged one is refused');
});

test('a changed picture cannot keep the link of the old one (an old script that only changed the picture)', async () => {
  const a = await login(500);
  assert.equal((await save(a, { pfp: URLS.pfp, pfp_src: 'post:123' })).status, 200);
  const stale = await save(a, { pfp: URLS.banner, pfp_src: 'post:123' });
  assert.equal(stale.status, 422);
  assert.match(stale.data.message, /does not match/);
  const fresh = await save(a, { pfp: URLS.banner, pfp_src: 'post:124' });
  assert.equal(fresh.status, 200);
  // The same post with another size of the same file is fine.
  const smaller = URLS.banner.replace('/original/', '/sample/').replace('.jpg', '.webp');
  const same = await save(a, { pfp: smaller, pfp_src: 'post:124' });
  assert.equal(same.status, 200, JSON.stringify(same.data));
});

test('clearing a picture drops its link', async () => {
  const a = await login(500);
  await save(a, { pfp: URLS.pfp, pfp_src: 'post:123' });
  const r = await save(a, { pfp: '', pfp_src: 'post:123', bio: 'x' });
  assert.equal(r.status, 200);
  assert.equal(r.data.profile.pfp, '');
  assert.equal('pfp_src' in r.data.profile, false);
});

test('the admin may still set any link, and a restore of an old version does not fail on its old links', async () => {
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  const put = await ad.admin('PUT', 'profile/500', { profile: { bio: 'by the admin', pfp: URLS.pfp } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal((await read(500)).data.profile.pfp, URLS.pfp);
  const hist = (await ad.admin('GET', 'history?user_id=500')).data.rows;
  const undo = await ad.admin('POST', 'history/' + hist[0].id + '/revert', { mode: 'restore' });
  assert.equal(undo.status, 200, JSON.stringify(undo.data));
});

test('the member page on /database takes the post / asset next to the link', async () => {
  const a = await login(500);
  await save(a, { bio: 'hello' });
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  // (members log in with their passkey; here the same route is reached through the member session of the manual-mode tests)
  const member = makeClient(env);
  const lg = await member.admin('POST', 'login', { username: '500', passkey: a.key });
  if (lg.status !== 200) return; // bot mode has no member sessions: the route itself is covered in the manual-mode tests
  const bad = await member.admin('PUT', 'mine', { profile: { pfp: URLS.pfp } });
  assert.equal(bad.status, 422);
  const ok = await member.admin('PUT', 'mine', { profile: { pfp: URLS.pfp, pfp_src: 'post:5' } });
  assert.equal(ok.status, 200);
});

// ------------------------------------------------------------------ the worry: data written by the previous versions

test('data saved by the previous version keeps working: reading, saving untouched, the history, the browse list', async () => {
  const a = await login(500);
  await save(a, { bio: 'x' }); // makes the profiles row (and a cached level)
  // A row exactly as the previous version stored it: direct links, no *_src fields.
  const legacy = {
    bio: 'old bio\n!post #35: a caption', pfp: URLS.pfp, banner_left: URLS.banner, banner_right: '', highlights: [{ post_id: 35, text: 'old' }], bgm: '',
    banner_ratio: '1:2', layout: 'simple', theme_future: { accent: '#fff' },
  };
  await env.PROFILES_DB.prepare('UPDATE profiles SET data = ? WHERE user_id = 500').bind(JSON.stringify(legacy)).run();

  const pub = await read(500);
  assert.equal(pub.status, 200);
  assert.equal(pub.data.profile.pfp, URLS.pfp, 'the old link is served as it is');
  assert.equal(pub.data.profile.banner_left, URLS.banner);
  assert.equal(pub.data.profile.layout, 'simple');
  assert.equal(pub.data.profile.pfp_src, undefined, 'nothing was invented');
  assert.deepEqual(pub.data.assets, {}, 'no asset records, no errors');

  // The owner saves again without touching the pictures (what the script does when only the bio changed).
  const again = await save(a, { ...legacy, bio: 'new bio' });
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.equal(again.data.profile.pfp, URLS.pfp);
  assert.equal(again.data.profile.pfp_src, undefined);

  // And the owner may now link the old picture to its post, without changing the link.
  const linked = await save(a, { ...legacy, bio: 'new bio', pfp_src: 'post:321' });
  assert.equal(linked.status, 200, JSON.stringify(linked.data));
  assert.equal(linked.data.profile.pfp_src, 'post:321');

  // An old script (sends no *_src) saving after that keeps the link, because the picture is the same.
  const oldScript = await save(a, { ...legacy, bio: 'third' });
  assert.equal(oldScript.status, 200);
  assert.equal(oldScript.data.profile.pfp_src, 'post:321');

  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal((await ad.admin('GET', 'profiles')).status, 200);
  assert.equal((await ad.admin('GET', 'browse/500')).status, 200);
  assert.equal((await ad.admin('GET', 'history?user_id=500')).status, 200);
});

test('a server that still has the old tables only: the new tables appear by themselves on the first request', async () => {
  // makeEnv builds the original three tables only (schema-profiles.sql), like a deployment from before this version.
  const names = (await env.PROFILES_DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).results.map((r) => r.name);
  assert.equal(names.includes('assets'), false, 'the test database really starts without the asset tables');
  const r = await makeClient(env).call('GET', '/api/assets?ids=1');
  assert.equal(r.status, 200);
  const after = (await env.PROFILES_DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).results.map((x) => x.name);
  assert.ok(after.includes('assets') && after.includes('asset_history'));
});

test('backups: an old backup (no assets) restores and leaves the asset records alone; a new one carries them', async () => {
  const a = await login(500);
  await tag(a, 77);
  await save(a, { bio: 'hi', pfp: URLS.pfp, pfp_src: 'asset:77' });

  // How a backup of the previous version looks: no "assets" key at all.
  const old = { format: 'dpc-backup', version: 1, created_at: 1, profiles: [{ user_id: 700, data: JSON.stringify({ bio: 'old', pfp: URLS.pfp }), user_name: 'o', version: 1 }], passkeys: [] };
  const checked = await decodeBackupText(JSON.stringify(old));
  assert.ok(checked.backup, JSON.stringify(checked));
  const res = await restoreBackup(env, checked.backup, 'replace');
  assert.equal(res.profiles, 1);
  assert.equal(res.assets, 0);
  assert.equal((await makeClient(env).call('GET', '/api/assets?ids=77')).data.assets[77].rating, 'g', 'asset records survive an old backup, even a "replace" one');
  assert.equal((await read(700)).data.profile.pfp, URLS.pfp, 'and the old profile is served as it was');

  // A backup of this version.
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  const exp = await ad.admin('GET', 'export');
  const full = await exp.res.json();
  assert.equal(full.assets.length, 1);
  assert.ok(Array.isArray(full.asset_history));

  await env.PROFILES_DB.prepare('DELETE FROM assets').run();
  const back = await decodeBackupText(JSON.stringify(full));
  const res2 = await restoreBackup(env, back.backup, 'merge');
  assert.equal(res2.assets, 1);
  assert.equal((await makeClient(env).call('GET', '/api/assets?ids=77')).data.assets[77].tags, '1girl smile solo');
});
