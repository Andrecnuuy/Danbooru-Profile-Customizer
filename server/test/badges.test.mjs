// Medals, feedback badges, temporary profiles (script 1.6.0), and what happens to old data and old backups.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, decodeBackupText, restoreBackup } from '../src/backup.js';
import { MockDanbooru, SRC, URLS, makeClient, makeEnv } from './helpers.mjs';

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

async function admin() {
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return ad;
}

const read = (id) => makeClient(env).call('GET', '/api/profile/' + id);
const send = (u, body = {}) => u.c.call('POST', '/api/badges', { user_id: u.id, passkey: u.key, ...body });
const scan = (u, target, body = {}) => u.c.call('POST', '/api/scan', { user_id: u.id, passkey: u.key, target_id: target, target_name: 'someone_' + target, ...body });
const saveProfile = (u, profile) => u.c.call('POST', '/api/profile', { user_id: u.id, passkey: u.key, profile });

const NUMBERS = { stats: { uploads: 5323, approvals: null, post_changes: 1200, translated_posts: 51, note_changes: 300, flags: null, joined: '2019-01-22' }, extra: {}, feedback: [] };

// ------------------------------------------------------------------ the definitions

test('the eight built-in medals exist from the first request, with levels and icons', async () => {
  const r = await read(500);
  assert.equal(r.status, 200);
  assert.equal(r.data.profile, null);
  assert.equal(r.data.badges, null);
  const defs = r.data.medal_defs;
  assert.deepEqual(defs.map((d) => d.id), ['uploads', 'approvals', 'gardener', 'flagger', 'translator', 'fell_again', 'oldge', 'unc']);
  const up = defs[0];
  assert.equal(up.name, 'Power uploader');
  assert.deepEqual(up.levels, [500, 2000, 10000, 50000]);
  assert.equal(up.icons.length, 4, 'the upload medal has an image for each level');
  assert.ok(defs.slice(1).every((d) => d.icons.length === 1), 'the others have one image (the levels are tints of it)');
  assert.deepEqual(defs.find((d) => d.id === 'oldge').levels, [1, 3, 7, 12]);
  assert.deepEqual(defs.find((d) => d.id === 'fell_again').levels, [5, 20, 50, 100]);
  assert.equal(defs.find((d) => d.id === 'fell_again').source, 'search');
  assert.equal(defs.find((d) => d.id === 'flagger').req, 'flags');
});

test('the admin can add, change, switch off and delete medals; built-in ones cannot be deleted', async () => {
  const ad = await admin();
  const icon = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
  const add = await ad.admin('PUT', 'medals/foodie', { name: 'Foodie', kind: 'progress', source: 'tag', req: 'Food_Focus', levels: [10, 50, 200, 1000], icons: [icon], unit: 'food_focus posts' });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  assert.equal(add.data.created, true);
  assert.equal(add.data.medal.req, 'food_focus', 'tag names are lower-cased');

  const pub = (await read(500)).data.medal_defs;
  assert.ok(pub.some((d) => d.id === 'foodie'));

  const once = await ad.admin('PUT', 'medals/get_10m', { name: 'GET', kind: 'once', source: 'search', req: 'user:{name} id:10000000', icons: [icon], description: 'Owns the 10,000,000th post' });
  assert.equal(once.status, 200, JSON.stringify(once.data));
  assert.deepEqual(once.data.medal.levels, [1]);

  // changing a built-in medal's thresholds, and switching one off
  const edit = await ad.admin('PUT', 'medals/uploads', { name: 'Power uploader', kind: 'progress', source: 'stat', req: 'uploads', levels: [100, 1000, 5000, 20000], icons: (await read(500)).data.medal_defs[0].icons, unit: 'posts' });
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  assert.deepEqual((await read(500)).data.medal_defs[0].levels, [100, 1000, 5000, 20000]);
  const off = await ad.admin('PUT', 'medals/oldge', { name: 'Oldge', kind: 'progress', source: 'stat', req: 'account_years', levels: [1, 3, 7, 12], icons: (await read(500)).data.medal_defs.find((d) => d.id === 'oldge').icons, enabled: false });
  assert.equal(off.status, 200);
  assert.ok(!(await read(500)).data.medal_defs.some((d) => d.id === 'oldge'), 'a switched-off medal is not sent to the script');
  const all = await ad.admin('GET', 'medals');
  assert.ok(all.data.medals.some((d) => d.id === 'oldge' && d.enabled === false), 'but the admin still sees it');

  assert.equal((await ad.admin('DELETE', 'medals/uploads')).status, 422, 'built-in medals cannot be deleted');
  assert.equal((await ad.admin('DELETE', 'medals/foodie')).status, 200);
  assert.equal((await ad.admin('DELETE', 'medals/foodie')).status, 404);
});

test('medal definitions are validated', async () => {
  const ad = await admin();
  const icon = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
  const ok = { name: 'X', kind: 'progress', source: 'tag', req: 'solo', levels: [1, 2, 3, 4], icons: [icon] };
  const put = (id, over) => ad.admin('PUT', 'medals/' + id, { ...ok, ...over });
  assert.equal((await put('okmedal', {})).status, 200);
  assert.equal((await put('okmedal2', { name: '  ' })).status, 422, 'a name is needed');
  assert.equal((await put('okmedal3', { levels: [1, 2, 3] })).status, 422, 'four levels');
  assert.equal((await put('okmedal4', { levels: [5, 5, 6, 7] })).status, 422, 'levels must go up');
  assert.equal((await put('okmedal5', { levels: [0, 1, 2, 3] })).status, 422);
  assert.equal((await put('okmedal6', { icons: ['https://evil.example/x.png'] })).status, 422, 'icons only on donmai.us');
  assert.equal((await put('okmedal7', { icons: [icon, icon] })).status, 422, 'one or four icons');
  assert.equal((await put('okmedal8', { icons: [icon, icon, icon, icon] })).status, 200);
  assert.equal((await put('okmedal9', { req: 'two words' })).status, 422);
  assert.equal((await put('okmedal10', { req: '-solo' })).status, 422);
  assert.equal((await put('okmedal11', { source: 'search', req: 'user:someone solo' })).status, 422, 'a search needs {name}');
  assert.equal((await put('okmedal12', { source: 'stat', req: 'made_up' })).status, 422);
  assert.equal((await put('okmedal13', { kind: 'once', source: 'stat', req: 'uploads', icons: [icon] })).status, 422, 'a one-time medal cannot count a profile number');
  assert.equal((await put('Bad Id', {})).status, 404, 'the id must look like an id');
  assert.equal((await put('x', {})).status, 404);
  assert.equal((await ad.admin('PUT', 'medals/nobody', 'nope')).status, 400, 'not even an object');
  // only the admin
  const member = await login(500);
  assert.equal((await member.c.admin('PUT', 'medals/okmedal', ok)).status, 401);
});

// ------------------------------------------------------------------ a person's own badge data

test('own badge data needs the passkey, drops what it does not know, and comes back with the profile', async () => {
  const a = await login(500);
  const noKey = await a.c.call('POST', '/api/badges', { user_id: 500, ...NUMBERS });
  assert.equal(noKey.status, 401);
  assert.equal((await send(a, {})).status, 422, 'nothing to save');

  const r = await send(a, {
    stats: { ...NUMBERS.stats, uploads: -4, approvals: 'many', hacked: 99, flags: 12 },
    extra: { fell_again: 7, no_such_medal: 5, uploads: 9 },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.badges.kind, 'own');
  assert.equal(r.data.badges.stats.uploads, null, 'a bad number is "unknown", not zero');
  assert.equal(r.data.badges.stats.approvals, null);
  assert.equal(r.data.badges.stats.flags, 12);
  assert.equal(r.data.badges.stats.joined, '2019-01-22');
  assert.equal(r.data.badges.stats.hacked, undefined);
  assert.deepEqual(r.data.badges.extra, { fell_again: 7 }, 'only known search / tag medals, nothing for profile numbers');

  const got = await read(500);
  assert.equal(got.data.profile, null, 'badges exist even without a profile');
  assert.equal(got.data.badges.stats.flags, 12);
  assert.equal(got.data.badges.user_name, null);

  await saveProfile(a, { bio: 'hello', pfp: URLS.pfp, pfp_src: SRC.pfp });
  const withProfile = await read(500);
  assert.equal(withProfile.data.profile.bio, 'hello');
  assert.equal(withProfile.data.badges.stats.flags, 12, 'profile and badges come together');
  assert.ok(withProfile.data.medal_defs.length >= 7);

  // sent again: replaced
  const again = await send(a, { stats: { ...NUMBERS.stats, uploads: 6000 } });
  assert.equal(again.data.badges.stats.uploads, 6000);
});

test('badge numbers are rate limited', async () => {
  const a = await login(500);
  let last;
  for (let i = 0; i < 14; i++) last = await send(a, NUMBERS);
  assert.equal(last.status, 429);
});

test('feedback badges: the givers get their customizer picture, others get none, and picture-owners come first', async () => {
  const a = await login(500);
  const giver = await login(600);
  await saveProfile(giver, { bio: 'x', pfp: URLS.pfp, pfp_src: SRC.pfp });
  const feedback = [{ id: 700, name: 'plain_guy' }, { id: 600, name: 'big_contributor' }, { id: 700, name: 'dup' }, { id: 'x' }, { id: 0 }, null];
  const r = await send(a, { ...NUMBERS, feedback });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const list = r.data.badges.feedback;
  assert.deepEqual(list.map((f) => f.id), [600, 700], 'the one with a picture first, duplicates and junk removed');
  assert.equal(list[0].pfp, URLS.pfp);
  assert.equal(list[0].pfp_src, SRC.pfp);
  assert.equal(list[1].pfp, null, 'no customizer profile: the script shows the default face');
  assert.equal(list[1].name, 'plain_guy');

  // a giver whose profile the admin disabled shows no picture
  const ad = await admin();
  await ad.admin('POST', 'profile/600/disable', { disabled: true });
  const after = (await read(500)).data.badges.feedback;
  assert.equal(after.find((f) => f.id === 600).pfp, null);
});

// ------------------------------------------------------------------ temporary profiles

test('a visitor scan makes a temporary profile for somebody without a profile', async () => {
  const visitor = await login(500);
  assert.equal((await visitor.c.call('POST', '/api/scan', { target_id: 700, ...NUMBERS })).status, 400, 'a user id is needed');
  const noKey = await makeClient(env).call('POST', '/api/scan', { user_id: 500, target_id: 700, ...NUMBERS });
  assert.equal(noKey.status, 401);
  assert.equal((await scan(visitor, 500, NUMBERS)).status, 400, 'you cannot scan yourself');
  assert.equal((await scan(visitor, 'abc', NUMBERS)).status, 400);

  const r = await scan(visitor, 700, NUMBERS);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.badges.kind, 'temp');
  assert.equal(r.data.badges.user_name, 'someone_700');

  const seen = await read(700);
  assert.equal(seen.data.profile, null);
  assert.equal(seen.data.badges.kind, 'temp');
  assert.equal(seen.data.badges.stats.uploads, 5323);

  const again = await scan(visitor, 700, NUMBERS);
  assert.equal(again.status, 409);
  assert.equal(again.data.error, 'recent');
  assert.equal(again.data.badges.kind, 'temp', 'the saved result comes back instead');

  // after the cool-down a new scan replaces it
  await env.PROFILES_DB.prepare("UPDATE badge_data SET updated_at = updated_at - 7 * 3600 WHERE user_id = 700").run();
  const later = await scan(visitor, 700, { ...NUMBERS, stats: { ...NUMBERS.stats, uploads: 6000 } });
  assert.equal(later.status, 200);
  assert.equal(later.data.badges.stats.uploads, 6000);
});

test('a profile without own numbers still shows what a visitor read; their own numbers win from then on (2.1.0)', async () => {
  const visitor = await login(500);
  const owner = await login(600);
  await scan(visitor, 600, NUMBERS);
  assert.equal((await read(600)).data.badges.kind, 'temp');

  // 600 now registers: has a profile, but has not opened their own page yet
  await saveProfile(owner, { bio: 'real', pfp: URLS.pfp, pfp_src: SRC.pfp });
  const shown = await read(600);
  assert.equal(shown.data.profile.bio, 'real');
  assert.equal(shown.data.badges.kind, 'temp', 'the profile is not left empty');
  assert.equal(shown.data.badges.stats.uploads, 5323);

  // somebody with a profile who never sent their own numbers can be read again after the cool-down
  await env.PROFILES_DB.prepare("UPDATE badge_data SET updated_at = updated_at - 7 * 3600 WHERE user_id = 600").run();
  const again = await scan(visitor, 600, { ...NUMBERS, stats: { ...NUMBERS.stats, uploads: 5400 } });
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.equal((await read(600)).data.badges.stats.uploads, 5400);

  // a person with a profile and no data at all can be read at once
  danbooru.add(701, 'fresh_user', 20, 'Member');
  const fresh = await login(701);
  await saveProfile(fresh, { bio: 'also real', pfp: URLS.pfp, pfp_src: SRC.pfp });
  assert.equal((await read(701)).data.badges, null);
  assert.equal((await scan(visitor, 701, NUMBERS)).status, 200);
  assert.equal((await read(701)).data.badges.kind, 'temp');

  // their own numbers win from then on, and the visitor's data is kept underneath
  await send(owner, { ...NUMBERS, stats: { ...NUMBERS.stats, uploads: 111 } });
  const own = await read(600);
  assert.equal(own.data.badges.kind, 'own');
  assert.equal(own.data.badges.stats.uploads, 111);
  assert.equal((await env.PROFILES_DB.prepare("SELECT COUNT(*) AS n FROM badge_data WHERE user_id = 600 AND kind = 'temp'").first()).n, 1, 'the old data is kept');

  // once somebody sent their own numbers, they cannot be scanned any more
  const refused = await scan(visitor, 600, NUMBERS);
  assert.equal(refused.status, 409);
  assert.equal(refused.data.error, 'has_profile');
  danbooru.add(702, 'lone_user', 20, 'Member');
  const lone = await login(702);
  await send(lone, NUMBERS);
  assert.equal((await scan(visitor, 702, NUMBERS)).status, 409);
});

test('scans are limited per visitor', async () => {
  const v = await login(500);
  let last;
  for (let i = 0; i < 22; i++) last = await scan(v, 9000 + i, NUMBERS);
  assert.equal(last.status, 429);
});

test('the admin lists and deletes temporary profiles', async () => {
  const v = await login(500);
  await scan(v, 701, NUMBERS);
  await scan(v, 702, NUMBERS);
  const owner = await login(600);
  await scan(v, 600, NUMBERS); // later gets a profile, then sends their own numbers
  await saveProfile(owner, { bio: 'x', pfp: URLS.pfp, pfp_src: SRC.pfp });
  await send(owner, NUMBERS);

  const ad = await admin();
  const list = await ad.admin('GET', 'temp-profiles');
  assert.equal(list.status, 200);
  assert.equal(list.data.total, 3);
  const byId = Object.fromEntries(list.data.rows.map((r) => [r.user_id, r]));
  assert.equal(byId[600].buried, true);
  assert.equal(byId[701].buried, false);
  assert.equal(byId[701].scanned_by, 500);
  assert.equal(byId[701].uploads, 5323);

  assert.equal((await ad.admin('DELETE', 'temp-profiles/701')).data.deleted, true);
  assert.equal((await read(701)).data.badges, null);
  assert.equal((await ad.admin('DELETE', 'temp-profiles/701')).data.deleted, false);
  const member = await login(1686207);
  assert.equal((await member.c.admin('GET', 'temp-profiles')).status, 401);
});

// ------------------------------------------------------------------ old data and backups

test('old profiles (saved before 1.6.0) are served as before, with badges null', async () => {
  const a = await login(500);
  await saveProfile(a, { bio: 'old style', pfp: URLS.pfp, pfp_src: SRC.pfp });
  const r = await read(500);
  assert.equal(r.data.profile.bio, 'old style');
  assert.equal(r.data.badges, null);
  assert.ok(Array.isArray(r.data.medal_defs));
  // a disabled profile still stays native (no badges either)
  const ad = await admin();
  await ad.admin('POST', 'profile/500/disable', { disabled: true });
  const dis = await read(500);
  assert.equal(dis.data.disabled, true);
  assert.equal(dis.data.profile, null);
  assert.equal(dis.data.badges, undefined);
});

test('backups carry medals and badge data; an old backup leaves them alone', async () => {
  const ad = await admin();
  const icon = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
  await ad.admin('PUT', 'medals/foodie', { name: 'Foodie', kind: 'progress', source: 'tag', req: 'food_focus', levels: [10, 50, 200, 1000], icons: [icon] });
  const v = await login(500);
  await scan(v, 701, NUMBERS);
  const own = await login(600);
  await send(own, { ...NUMBERS, feedback: [{ id: 701, name: 'x' }] });

  const full = await buildBackup(env, { includeHistory: false });
  assert.ok(full.medal_defs.some((d) => d.id === 'foodie'));
  assert.equal(full.badge_data.length, 2);

  // an old backup: no medal_defs / badge_data keys. "replace" must not empty them.
  const old = { format: 'dpc-backup', version: 1, created_at: 1, profiles: [], passkeys: [] };
  const checked = await decodeBackupText(JSON.stringify(old));
  const res = await restoreBackup(env, checked.backup, 'replace');
  assert.equal(res.medals, 0);
  assert.equal(res.badges, 0);
  assert.equal((await env.PROFILES_DB.prepare('SELECT COUNT(*) AS n FROM badge_data').first()).n, 2);
  assert.ok((await read(500)).data.medal_defs.some((d) => d.id === 'foodie'));

  // a new one: wipe, then restore from it
  await env.PROFILES_DB.prepare('DELETE FROM badge_data').run();
  await env.PROFILES_DB.prepare("DELETE FROM medal_defs WHERE id = 'foodie'").run();
  const back = await decodeBackupText(JSON.stringify(full));
  assert.ok(back.backup, JSON.stringify(back));
  const res2 = await restoreBackup(env, back.backup, 'replace');
  assert.equal(res2.badges, 2);
  assert.ok(res2.medals >= 8);
  const after = await read(701);
  assert.equal(after.data.badges.kind, 'temp');
  assert.ok((await read(500)).data.medal_defs.some((d) => d.id === 'foodie'), 'the custom medal is back');
  assert.equal((await read(500)).data.medal_defs.filter((d) => d.built_in).length, 8);

  // a backup whose medal list lost a built-in medal still gets all seven
  const trimmed = { ...full, medal_defs: full.medal_defs.filter((d) => d.id === 'foodie') };
  const t2 = await decodeBackupText(JSON.stringify(trimmed));
  await restoreBackup(env, t2.backup, 'replace');
  assert.equal((await read(500)).data.medal_defs.filter((d) => d.built_in).length, 8, 'built-in medals are never missing');
});

// ------------------------------------------------------------------ 2.2.2: every number of the profile can be a medal

test('every number of the profile statistics can be chosen for a medal, and a wrong one is refused', async () => {
  const ad = await admin();
  const icon = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
  const medal = (req) => ({ name: 'X', kind: 'progress', source: 'stat', req, levels: [1, 5, 10, 20], icons: [icon] });
  const wanted = ['deleted_posts', 'favorites', 'votes_posts', 'votes_comments', 'votes_forum_posts', 'favorite_groups', 'note_changes', 'wiki_changes', 'artist_changes',
    'commentary_changes', 'pool_changes', 'forum_posts', 'comments', 'commented_posts', 'appeals', 'feedback_positive', 'feedback_neutral', 'feedback_negative', 'past_names', 'level_rank'];
  for (const req of wanted) {
    const r = await ad.admin('PUT', 'medals/m_' + req, medal(req));
    assert.equal(r.status, 200, req + ': ' + JSON.stringify(r.data));
  }
  const bad = await ad.admin('PUT', 'medals/m_bad', medal('user_id'));
  assert.equal(bad.status, 422);
  assert.match(bad.data.message || bad.data.error || JSON.stringify(bad.data), /must be one of/);
});

test('the new numbers are stored when a script sends them, and left out when it does not (older scripts)', async () => {
  const u = await login(500);
  const sent = await send(u, { stats: { uploads: 10, approvals: null, post_changes: 5, translated_posts: 1, note_changes: 2, flags: null, favorites: 65928, deleted_posts: 25, past_names: 2, level_rank: 5, votes_posts: -3, comments: 'many' } });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  const st = (await read(500)).data.badges.stats;
  assert.equal(st.favorites, 65928);
  assert.equal(st.deleted_posts, 25);
  assert.equal(st.past_names, 2);
  assert.equal(st.level_rank, 5);
  assert.equal('votes_posts' in st, false, 'a bad number is left out');
  assert.equal('comments' in st, false);
  const old = await send(u, { stats: { uploads: 10, approvals: null, post_changes: 5, translated_posts: 1, note_changes: 2, flags: null } });
  assert.equal(old.status, 200);
  assert.equal('favorites' in (await read(500)).data.badges.stats, false, 'an older script does not send them: nothing is kept from before');
});

// ------------------------------------------------------------------ 2.2.2: the order of the badges on a profile

test('the order of the badges is saved with the profile, cleaned, and shown to everybody', async () => {
  const u = await login(500);
  const saved = await saveProfile(u, { bio: 'x', badge_order: { medals: ['uploader', 'uploader', 'bad id!', 'translator'], tags: ['Blue_Archive', 'two words', 'aru_(blue_archive)'], feedback: [3, 'x', 2, 3, -1] } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const view = (await read(500)).data.profile;
  assert.deepEqual(view.badge_order, { medals: ['uploader', 'translator'], tags: ['blue_archive', 'aru_(blue_archive)'], feedback: [3, 2] });
  // nothing usable in it: nothing is stored
  await saveProfile(u, { bio: 'x', badge_order: { medals: [], tags: ['no way'], feedback: ['a'] } });
  assert.equal('badge_order' in (await read(500)).data.profile, false);
  // a list that is far too long is cut, not refused
  await saveProfile(u, { bio: 'x', badge_order: { feedback: Array.from({ length: 900 }, (_, i) => i + 1) } });
  assert.equal((await read(500)).data.profile.badge_order.feedback.length, 300);
  const bad = await saveProfile(u, { bio: 'x', badge_order: ['a'] });
  assert.equal(bad.status, 422);
});
