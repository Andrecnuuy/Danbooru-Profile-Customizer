// The hidden editor entrance and temporary profiles (script 1.8.0).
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

const SHAPE = /^dpce-[a-z2-9]{5}(-[a-z2-9]{5}){5}$/;
const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);
const rows = (q, ...a) => env.PROFILES_DB.raw.prepare(q).all(...a).map((r) => ({ ...r }));
const keyRows = (q, ...a) => env.KEYS_DB.raw.prepare(q).all(...a);
const read = (id) => makeClient(env).call('GET', '/api/profile/' + id);
const enter = (c, key) => c.call('POST', '/api/editor/enter', { key });
const check = (c, token) => c.call('POST', '/api/editor/check', { token });
const eprofile = (c, token, id, extra = {}) => c.call('POST', '/api/editor/profile', { token, user_id: id, ...extra });
const esave = (c, token, id, profile, extra = {}) => c.call('POST', '/api/editor/save', { token, user_id: id, profile, ...extra });

/** The admin makes a key; a plain client (the admin's script) trades it for a token. */
async function editorSession() {
  const ad = await admin();
  const made = await ad.admin('POST', 'editor-key', { action: 'refresh' });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const c = makeClient(env);
  const r = await enter(c, made.data.key);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { ad, c, key: made.data.key, token: r.data.token };
}

// ------------------------------------------------------------------ the key

test('the admin site makes the key: shown once, only its hash is stored', async () => {
  const ad = await admin();
  let st = await ad.admin('GET', 'editor-key');
  assert.deepEqual({ exists: st.data.exists, generation: st.data.generation, sessions: st.data.sessions }, { exists: false, generation: 0, sessions: 0 });

  const made = await ad.admin('POST', 'editor-key', { action: 'refresh' });
  assert.equal(made.status, 200);
  assert.match(made.data.key, SHAPE);
  assert.equal(made.data.generation, 1);

  st = await ad.admin('GET', 'editor-key');
  assert.equal(st.data.exists, true);
  assert.equal(st.data.key, undefined, 'the status never carries the key');
  const stored = keyRows("SELECT key, value FROM settings WHERE key LIKE 'editor_key%'");
  assert.ok(!JSON.stringify(stored).includes(made.data.key), 'the key itself is not in the database');
  assert.ok(stored.some((r) => r.key === 'editor_key_hash' && /^[0-9a-f]{64}$/.test(r.value)));

  assert.equal((await ad.admin('POST', 'editor-key', { action: 'nope' })).status, 400);
});

test('only the admin can touch the key panel; a member cannot', async () => {
  const anon = makeClient(env);
  assert.equal((await anon.admin('GET', 'editor-key')).status, 401);
  assert.equal((await anon.admin('POST', 'editor-key', { action: 'refresh' })).status, 401);
});

test('the key opens a session; wrong keys and wrong shapes do not', async () => {
  const { c, token } = await editorSession();
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal((await check(c, token)).data.ok, true);

  const other = makeClient(env);
  const bad = await enter(other, 'dpce-aaaaa-bbbbb-ccccc-ddddd-eeeee-fffff');
  assert.equal(bad.status, 403);
  assert.equal(bad.data.error, 'bad_key');
  assert.equal((await enter(other, 'hello there')).status, 403);
  assert.equal((await enter(other, undefined)).status, 403);
  assert.equal((await check(other, 'f'.repeat(64))).status, 401);
  assert.equal((await check(other, 'short')).status, 401);
});

test('without a key made, nothing opens', async () => {
  const c = makeClient(env);
  assert.equal((await enter(c, 'dpce-aaaaa-bbbbb-ccccc-ddddd-eeeee-fffff')).status, 403);
});

test('the key is case-insensitive and may have spaces around it', async () => {
  const ad = await admin();
  const made = await ad.admin('POST', 'editor-key', { action: 'refresh' });
  const r = await enter(makeClient(env), '  ' + made.data.key.toUpperCase() + ' ');
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

test('guessing is stopped: 8 wrong keys from one address, then everything waits', async () => {
  const { key } = await editorSession();
  const guesser = makeClient(env);
  for (let i = 0; i < 8; i++) assert.equal((await enter(guesser, 'dpce-aaaaa-bbbbb-ccccc-ddddd-eeeee-fffff')).status, 403);
  const blocked = await enter(guesser, key);
  assert.equal(blocked.status, 429, 'even the right key waits after too many wrong ones');
  assert.equal((await enter(makeClient(env), key)).status, 200, 'other addresses are not affected');
});

test('refreshing the key logs every session out and the old key stops working', async () => {
  const { ad, c, key, token } = await editorSession();
  assert.equal((await check(c, token)).status, 200);
  const st = await ad.admin('GET', 'editor-key');
  assert.equal(st.data.sessions, 1);

  const again = await ad.admin('POST', 'editor-key', { action: 'refresh' });
  assert.equal(again.data.generation, 2);
  assert.notEqual(again.data.key, key);
  assert.equal((await check(c, token)).status, 401, 'old session is gone');
  assert.equal((await enter(makeClient(env), key)).status, 403, 'old key is refused');
  assert.equal((await enter(makeClient(env), again.data.key)).status, 200);
  assert.equal((await ad.admin('GET', 'editor-key')).data.sessions, 1);
});

test('a session of an older key generation is refused even if its row is still there', async () => {
  const { c, token } = await editorSession();
  env.KEYS_DB.raw.prepare("UPDATE settings SET value = '7' WHERE key = 'editor_key_gen'").run();
  assert.equal((await check(c, token)).status, 401);
});

test('"off" closes the entrance and ends the sessions', async () => {
  const { ad, c, key, token } = await editorSession();
  const off = await ad.admin('POST', 'editor-key', { action: 'off' });
  assert.equal(off.data.exists, false);
  assert.equal((await check(c, token)).status, 401);
  assert.equal((await enter(makeClient(env), key)).status, 403);
  assert.equal((await ad.admin('GET', 'editor-key')).data.exists, false);
});

test('sessions expire; the daily job deletes the old ones', async () => {
  const { c, token } = await editorSession();
  env.KEYS_DB.raw.prepare('UPDATE editor_sessions SET expires_at = ?').run(Math.floor(Date.now() / 1000) - 5);
  assert.equal((await check(c, token)).status, 401);
  const worker = (await import('../src/index.js')).default;
  await worker.scheduled({}, env, { waitUntil: (p) => p });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(keyRows('SELECT * FROM editor_sessions').length, 0);
});

// ------------------------------------------------------------------ editing somebody else

test('the editor reads somebody who has no profile: empty, with GIF and music allowed', async () => {
  const { c, token } = await editorSession();
  const r = await eprofile(c, token, 800, { user_name: 'stranger' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.editor, true);
  assert.equal(r.data.exists, false);
  assert.equal(r.data.profile, null);
  assert.equal(r.data.temp, false);
  assert.equal(r.data.can_gif, true);
  assert.equal(r.data.can_bgm, true);
  assert.equal((await eprofile(c, 'f'.repeat(64), 800)).status, 401, 'a token is needed');
  assert.equal((await eprofile(c, token, 'abc')).status, 400);
});

test('saving for somebody who has not registered makes a temporary profile, shown to everybody', async () => {
  const { ad, c, token } = await editorSession();
  const r = await esave(c, token, 800, { bio: 'Made by the admin', pfp: URLS.pfp, pfp_src: SRC.pfp }, { user_name: 'stranger' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.temp, true);
  assert.equal(r.data.profile.bio, 'Made by the admin');

  const pub = await read(800);
  assert.equal(pub.data.profile.bio, 'Made by the admin');
  assert.equal(pub.data.temp, true, 'the viewer is told it is temporary');
  assert.equal(pub.data.user_name, 'stranger');

  const hist = rows('SELECT action, actor FROM history WHERE user_id = 800');
  assert.deepEqual(hist, [{ action: 'admin_edit', actor: 'admin' }]);
  assert.deepEqual(rows('SELECT user_id FROM profile_temp'), [{ user_id: 800 }]);

  const list = await ad.admin('GET', 'profiles');
  assert.equal(list.data.rows.find((x) => x.user_id === 800).temp, true);

  // an edit afterwards keeps it temporary
  const again = await esave(c, token, 800, { bio: 'Made again' });
  assert.equal(again.data.temp, true);
  assert.equal((await read(800)).data.profile.bio, 'Made again');
  assert.equal(rows('SELECT * FROM profile_temp').length, 1);
});

test('the editor reads a temporary profile back for editing', async () => {
  const { c, token } = await editorSession();
  await esave(c, token, 800, { bio: 'hello' }, { user_name: 'stranger' });
  const r = await eprofile(c, token, 800);
  assert.equal(r.data.exists, true);
  assert.equal(r.data.temp, true);
  assert.equal(r.data.profile.bio, 'hello');
  assert.equal(r.data.version, 1);
});

test('editing a registered person keeps their profile real, and is logged as an admin edit', async () => {
  const user = await login(500);
  const mine = await user.c.call('POST', '/api/profile', { user_id: 500, passkey: user.key, profile: { bio: 'my own bio' } });
  assert.equal(mine.status, 200, JSON.stringify(mine.data));

  const { c, token } = await editorSession();
  const r = await esave(c, token, 500, { bio: 'cleaned by the admin' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.temp, false);
  assert.equal(rows('SELECT * FROM profile_temp').length, 0);
  const hist = rows('SELECT action, actor FROM history WHERE user_id = 500 ORDER BY id');
  assert.deepEqual(hist.map((h) => h.action), ['create', 'admin_edit']);
  assert.equal(hist[1].actor, 'admin');
  assert.equal((await read(500)).data.temp, undefined);
});

test('the editor checks the profile like the admin site does (limits, links)', async () => {
  const { c, token } = await editorSession();
  const long = await esave(c, token, 800, { bio: 'x'.repeat(5000) });
  assert.equal(long.status, 422);
  const badLink = await esave(c, token, 800, { pfp: 'https://example.com/a.png' });
  assert.equal(badLink.status, 422);
  assert.equal((await esave(c, 'f'.repeat(64), 800, { bio: 'x' })).status, 401);
  assert.equal((await esave(c, token, 0, { bio: 'x' })).status, 400);
  assert.equal(rows('SELECT * FROM profiles').length, 0);
});

test('editor writes are rate limited', async () => {
  const { c, token } = await editorSession();
  let last;
  for (let i = 0; i < 61; i++) last = await esave(c, token, 800, { bio: 'n' + i });
  assert.equal(last.status, 429);
});

// ------------------------------------------------------------------ the key never reaches a profile

test('text that looks like the editor key is never saved (own save, editor save, admin site)', async () => {
  const ad = await admin();
  const made = await ad.admin('POST', 'editor-key', { action: 'refresh' });
  const user = await login(500);
  const own = await user.c.call('POST', '/api/profile', { user_id: 500, passkey: user.key, profile: { bio: 'oops ' + made.data.key + ' oops' } });
  assert.equal(own.status, 422);
  assert.match(own.data.message, /editor key/);
  const hl = await user.c.call('POST', '/api/profile', { user_id: 500, passkey: user.key, profile: { bio: 'x', highlights: [{ post_id: '5', text: made.data.key.toUpperCase() }] } });
  assert.equal(hl.status, 422);

  const c = makeClient(env);
  const t = (await enter(c, made.data.key)).data.token;
  assert.equal((await esave(c, t, 800, { bio: made.data.key })).status, 422);
  assert.equal((await ad.admin('PUT', 'profile/800', { profile: { bio: made.data.key } })).status, 422);
  assert.equal(rows('SELECT * FROM profiles').length, 0);
  // ordinary text with dashes is fine
  assert.equal((await user.c.call('POST', '/api/profile', { user_id: 500, passkey: user.key, profile: { bio: 'dpce-ok and abcde-fghij' } })).status, 200);
});

// ------------------------------------------------------------------ a temporary profile gives way to the real one

test('the person\'s own editor starts empty, and their first save replaces the temporary profile', async () => {
  const { c, token } = await editorSession();
  await esave(c, token, 500, { bio: 'admin made this', pfp: URLS.pfp, pfp_src: SRC.pfp, banner_left: URLS.banner, banner_left_src: SRC.banner });
  assert.equal((await read(500)).data.temp, true);

  const user = await login(500);
  const me = await user.c.call('POST', '/api/me', { user_id: 500, passkey: user.key });
  assert.equal(me.data.profile, null, 'nothing of the temporary profile is handed over');
  assert.equal(me.data.version, 0);

  const mine = await user.c.call('POST', '/api/profile', { user_id: 500, passkey: user.key, profile: { bio: 'my words' } });
  assert.equal(mine.status, 200, JSON.stringify(mine.data));
  assert.equal(mine.data.profile.bio, 'my words');
  assert.equal(mine.data.profile.banner_left, '', 'the temporary pictures are not merged');
  assert.equal(mine.data.profile.pfp, '');

  const pub = await read(500);
  assert.equal(pub.data.profile.bio, 'my words');
  assert.equal(pub.data.temp, undefined, 'it is a real profile now');
  assert.equal(rows('SELECT * FROM profile_temp').length, 0);
  // the old text is kept in the history, never shown
  const hist = rows('SELECT action, actor, before_data FROM history WHERE user_id = 500 ORDER BY id');
  assert.deepEqual(hist.map((h) => h.action), ['admin_edit', 'update']);
  assert.ok(hist[1].before_data.includes('admin made this'));
  // and a later admin edit does not turn it back into a temporary one
  assert.equal((await esave(c, token, 500, { bio: 'again' })).data.temp, false);
});

test('a temporary profile does not lend its old direct links to the person\'s own save', async () => {
  const ad = await admin();
  // the admin site may keep an old direct link without a post
  const put = await ad.admin('PUT', 'profile/500', { profile: { bio: 'b', pfp: URLS.pfp } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  const { c, token } = await editorSession();
  sql('INSERT INTO profile_temp (user_id, created_at) VALUES (500, 1)');
  assert.equal((await eprofile(c, token, 500)).data.temp, true);

  const user = await login(500);
  const same = await user.c.call('POST', '/api/profile', { user_id: 500, passkey: user.key, profile: { bio: 'b', pfp: URLS.pfp } });
  assert.equal(same.status, 422, 'a new direct link needs its post, because nothing of the temporary profile counts as theirs');
});

test('an admin-disabled temporary profile does not block the person from registering', async () => {
  const { ad, c, token } = await editorSession();
  await esave(c, token, 500, { bio: 'temp' });
  await ad.admin('POST', 'profile/500/disable', { disabled: true });
  const user = await login(500);
  const mine = await user.c.call('POST', '/api/profile', { user_id: 500, passkey: user.key, profile: { bio: 'mine' } });
  assert.equal(mine.status, 200, JSON.stringify(mine.data));
  assert.equal((await read(500)).data.profile.bio, 'mine');
  assert.equal(rows('SELECT disabled FROM profiles WHERE user_id = 500')[0].disabled, 0);
});

test('a disabled real profile still blocks its owner (unchanged)', async () => {
  const user = await login(500);
  await user.c.call('POST', '/api/profile', { user_id: 500, passkey: user.key, profile: { bio: 'mine' } });
  const ad = await admin();
  await ad.admin('POST', 'profile/500/disable', { disabled: true });
  const r = await user.c.call('POST', '/api/profile', { user_id: 500, passkey: user.key, profile: { bio: 'again' } });
  assert.equal(r.status, 403);
});

test('"remove my customization" does nothing to a temporary profile; the admin can delete it', async () => {
  const { ad, c, token } = await editorSession();
  await esave(c, token, 500, { bio: 'temp' });
  const user = await login(500);
  const del = await user.c.call('POST', '/api/profile/delete', { user_id: 500, passkey: user.key });
  assert.equal(del.data.deleted, false);
  assert.equal((await read(500)).data.profile.bio, 'temp');
  const gone = await ad.admin('DELETE', 'profile/500');
  assert.equal(gone.data.deleted, true);
  assert.equal(rows('SELECT * FROM profile_temp').length, 0, 'the mark goes with the profile');
});

// ------------------------------------------------------------------ badges and scans around a temporary profile

const NUMBERS = { stats: { uploads: 5323, approvals: null, post_changes: 1200, translated_posts: 51, note_changes: 300, flags: null, joined: '2019-01-22' }, extra: {}, feedback: [] };

test('scanned badges stay visible on a temporary profile, and a visitor can still scan', async () => {
  const visitor = await login(500);
  const scan = await visitor.c.call('POST', '/api/scan', { user_id: 500, passkey: visitor.key, target_id: 800, target_name: 'stranger', ...NUMBERS });
  assert.equal(scan.status, 200, JSON.stringify(scan.data));

  const { c, token } = await editorSession();
  await esave(c, token, 800, { bio: 'temp' });
  const pub = await read(800);
  assert.equal(pub.data.temp, true);
  assert.equal(pub.data.badges.kind, 'temp', 'the scan result is not buried by a temporary profile');

  // a second scan is refused only because one was made a moment ago, not because "this person has a profile"
  const again = await visitor.c.call('POST', '/api/scan', { user_id: 500, passkey: visitor.key, target_id: 800, ...NUMBERS });
  assert.equal(again.data.error, 'recent');
  sql("UPDATE badge_data SET updated_at = 1 WHERE user_id = 800");
  const third = await visitor.c.call('POST', '/api/scan', { user_id: 500, passkey: visitor.key, target_id: 800, ...NUMBERS });
  assert.equal(third.status, 200, JSON.stringify(third.data));
});

test('a real profile keeps showing the scan until its owner sends their own numbers (2.1.0); then the scan is buried', async () => {
  const visitor = await login(500);
  const other = await login(600);
  await visitor.c.call('POST', '/api/scan', { user_id: 500, passkey: visitor.key, target_id: 600, ...NUMBERS });
  assert.equal((await read(600)).data.badges.kind, 'temp');
  await other.c.call('POST', '/api/profile', { user_id: 600, passkey: other.key, profile: { bio: 'real' } });
  assert.equal((await read(600)).data.badges.kind, 'temp', 'a profile with no own numbers is not left empty');
  // the owner opens their own page: their numbers win and a scan is refused
  const own = await other.c.call('POST', '/api/badges', { user_id: 600, passkey: other.key, ...NUMBERS });
  assert.equal(own.status, 200, JSON.stringify(own.data));
  assert.equal((await read(600)).data.badges.kind, 'own');
  const r = await visitor.c.call('POST', '/api/scan', { user_id: 500, passkey: visitor.key, target_id: 600, ...NUMBERS });
  assert.equal(r.data.error, 'has_profile');
});

// ------------------------------------------------------------------ backups

test('a backup remembers which profiles are temporary, and a restore puts the marks back', async () => {
  const { c, token } = await editorSession();
  await esave(c, token, 800, { bio: 'temp one' });
  const user = await login(500);
  await user.c.call('POST', '/api/profile', { user_id: 500, passkey: user.key, profile: { bio: 'real one' } });

  const backup = await buildBackup(env, {});
  assert.deepEqual(backup.profile_temp.map((r) => r.user_id), [800]);

  sql('DELETE FROM profile_temp');
  sql('INSERT INTO profile_temp (user_id, created_at) VALUES (500, 1)'); // wrong marks that the restore must fix
  const res = await restoreBackup(env, (await decodeBackupText(JSON.stringify(backup))).backup, 'replace');
  assert.equal(res.temp_profiles, 1);
  assert.deepEqual(rows('SELECT user_id FROM profile_temp'), [{ user_id: 800 }]);
  assert.equal((await read(800)).data.temp, true);
  assert.equal((await read(500)).data.temp, undefined);
});

test('the editor key and its sessions are not part of a backup', async () => {
  await editorSession();
  const backup = await buildBackup(env, { includeHistory: true });
  const text = JSON.stringify(backup);
  assert.ok(!text.includes('editor_key'));
  assert.ok(!text.includes('editor_sessions'));
  assert.equal(backup.settings, undefined);
});
