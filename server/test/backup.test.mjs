import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { decodeBackupText, runBackup } from '../src/backup.js';
import { MockDanbooru, URLS, makeClient, makeEnv, SRC } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.install();
});

async function user(id, profile) {
  const c = makeClient(env);
  await c.call('POST', '/api/passkey/request', { user_id: id });
  const key = danbooru.lastPasskey();
  if (profile) {
    const r = await c.call('POST', '/api/profile', { user_id: id, passkey: key, profile });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  return { c, key };
}

async function admin() {
  const c = makeClient(env);
  await c.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await c.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200);
  return c;
}

const backupDmails = () => danbooru.dmails.filter((d) => /^profile customizer backup .*\(part \d+\/\d+\)$/.test(d.title));

test('profiles accept brand-new fields end to end, and a save replaces everything', async () => {
  const { c, key } = await user(500, { bio: 'hi', banner_bottom: URLS.banner, theme: { accent: '#fff' } });
  const pub = await makeClient(env).call('GET', '/api/profile/500');
  assert.equal(pub.data.profile.banner_bottom, URLS.banner);
  assert.deepEqual(pub.data.profile.theme, { accent: '#fff' });
  // Replaced as a whole: leaving a field out removes it.
  await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { bio: 'hi' } });
  const after = await makeClient(env).call('GET', '/api/profile/500');
  assert.equal('banner_bottom' in after.data.profile, false);
  // The server still enforces its rules on the new field.
  const bad = await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { banner_bottom: 'https://evil.example/x.png' } });
  assert.equal(bad.status, 422);
});

test('weekly backup is dmailed to the admin, and only when a week has passed', async () => {
  await user(500, { bio: 'one' });
  await user(600, { bio: 'two', theme: { a: 1 } });
  const before = danbooru.dmails.length;

  const first = await runBackup(env);
  assert.equal(first.ok, true, JSON.stringify(first));
  const sent = danbooru.dmails.slice(before);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to_id, 1371593);
  assert.match(sent[0].title, /^profile customizer backup \d{4}-\d{2}-\d{2} \(part 1\/1\)$/);
  assert.match(sent[0].body, /\[code\]\nDPC1\.1\.1\.[A-Za-z0-9+/=]+\n\[\/code\]/);
  assert.ok(sent[0].body.length < 50000);

  const again = await runBackup(env);
  assert.equal(again.skipped, true, 'not due yet');
  assert.equal(danbooru.dmails.length, before + 1);

  const forced = await runBackup(env, { force: true });
  assert.equal(forced.ok, true);
  assert.equal(danbooru.dmails.length, before + 2);
});

test('the cron trigger runs the backup, and retries after a failure', async () => {
  await user(500, { bio: 'one' });
  const a = await admin();
  danbooru.failDmail = 429;
  const jobs = [];
  await worker.scheduled({}, env, { waitUntil: (p) => jobs.push(p) });
  await Promise.all(jobs);
  let s = (await a.admin('GET', 'backup/status')).data;
  assert.equal(s.last_status, 'failed');
  assert.equal(s.last_backup_at, null);

  danbooru.failDmail = null;
  jobs.length = 0;
  await worker.scheduled({}, env, { waitUntil: (p) => jobs.push(p) });
  await Promise.all(jobs);
  s = (await a.admin('GET', 'backup/status')).data;
  assert.equal(s.last_status, 'ok');
  assert.ok(s.last_backup_at);
  assert.equal(backupDmails().length, 1);
});

test('nothing is sent when the database is empty', async () => {
  const r = await runBackup(env);
  assert.equal(r.status, 'empty');
  assert.equal(backupDmails().length, 0);
});

test('a backup too big for dmail sends a warning instead of a partial copy', async () => {
  const rnd = () => {
    const a = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let s = '';
    for (let i = 0; i < 4000; i++) s += a[Math.floor(Math.random() * a.length)];
    return s;
  };
  const stmts = [];
  for (let i = 1; i <= 90; i++) {
    stmts.push(
      env.PROFILES_DB.prepare('INSERT INTO profiles (user_id, data, version, created_at, updated_at) VALUES (?, ?, 1, 1, 1)').bind(10000 + i, JSON.stringify({ bio: rnd() }))
    );
  }
  await env.PROFILES_DB.batch(stmts);
  const r = await runBackup(env);
  assert.equal(r.status, 'too_big');
  assert.equal(r.ok, false);
  assert.equal(backupDmails().length, 0, 'no partial backup');
  assert.ok(danbooru.dmails.some((d) => d.title.startsWith('profile customizer backup too big')));
});

test('restore works through the admin page after a total wipe (admin passkey is in the backup)', async () => {
  const a1 = await user(500, { bio: 'one', pfp: URLS.pfp, pfp_src: SRC.pfp });
  await user(600, { bio: 'two', highlights: [{ post_id: 9, text: 'x' }] });
  const adm = await admin();
  await runBackup(env, { force: true });
  const text = backupDmails().at(-1).body;

  // The attacker (or an accident) empties the database, but the admin session cookie is still valid in KEYS_DB.
  await env.PROFILES_DB.prepare('DELETE FROM profiles').run();
  await env.KEYS_DB.prepare('DELETE FROM passkeys').run();
  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.profile, null);

  const r = await adm.admin('POST', 'restore', { text, mode: 'merge' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.profiles, 2);
  assert.equal(r.data.passkeys, 3); // 500, 600 and the admin

  const pub = await makeClient(env).call('GET', '/api/profile/500');
  assert.equal(pub.data.profile.bio, 'one');
  assert.equal(pub.data.user_name, 'plain_member');
  // Original passkeys work again with the same pepper.
  const me = await a1.c.call('POST', '/api/me', { user_id: 500, passkey: a1.key });
  assert.equal(me.status, 200);
  assert.equal(me.data.profile.pfp, URLS.pfp);
  // Each restored profile has a history entry.
  const hist = await adm.admin('GET', 'history?user_id=600');
  assert.equal(hist.data.rows[0].action, 'restore');
});

test('rendered dmail text (code block without the tags) and shuffled parts also restore', async () => {
  await user(500, { bio: 'one' });
  const adm = await admin();
  const backup = { format: 'dpc-backup', version: 1, created_at: 1, profiles: [{ user_id: 77, data: '{"bio":"seventy-seven"}', user_name: 'x', version: 1, created_at: 1, updated_at: 1 }], passkeys: [] };
  const { encodeBackup } = await import('../src/backup.js');
  const b64 = await encodeBackup(backup);
  const half = Math.floor(b64.length / 2);
  // Parts pasted in the wrong order, with the surrounding words of a rendered dmail and no [code] tags.
  const text = `profile customizer backup, part 2 of 2\ncreated now\n\nDPC1.2.2.${b64.slice(half)}\n\nprofile customizer backup, part 1 of 2\nDPC1.1.2.${b64.slice(0, half)}\n`;
  const decoded = await decodeBackupText(text);
  assert.ok(decoded.backup, decoded.error);
  assert.equal(decoded.backup.profiles[0].user_id, 77);

  const r = await adm.admin('POST', 'restore', { text, mode: 'merge' });
  assert.equal(r.data.profiles, 1);
  assert.equal((await makeClient(env).call('GET', '/api/profile/77')).data.profile.bio, 'seventy-seven');
  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.profile.bio, 'one', 'merge keeps other data');
});

test('replace mode wipes first; bad or incomplete backups are refused without changing anything', async () => {
  await user(500, { bio: 'one' });
  const adm = await admin();
  const { encodeBackup } = await import('../src/backup.js');
  const b64 = await encodeBackup({ format: 'dpc-backup', version: 1, profiles: [{ user_id: 88, data: '{"bio":"eighty-eight"}' }], passkeys: [] });

  const missing = await adm.admin('POST', 'restore', { text: `DPC1.1.2.${b64}`, mode: 'replace' });
  assert.equal(missing.status, 422);
  assert.match(missing.data.message, /part 2 of 2 is missing/);
  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.profile.bio, 'one');

  assert.equal((await adm.admin('POST', 'restore', { text: 'hello world', mode: 'merge' })).status, 422);
  assert.equal((await adm.admin('POST', 'restore', { text: '{"format":"other"}', mode: 'merge' })).status, 422);
  assert.equal((await adm.admin('POST', 'restore', { text: '', mode: 'merge' })).status, 422);

  const ok = await adm.admin('POST', 'restore', { text: `DPC1.1.1.${b64}`, mode: 'replace' });
  assert.equal(ok.status, 200);
  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.profile, null, 'replace removed the old data');
  assert.equal((await makeClient(env).call('GET', '/api/profile/88')).data.profile.bio, 'eighty-eight');

  // Rows with broken data are skipped with a warning.
  const bad = await encodeBackup({ format: 'dpc-backup', version: 1, profiles: [{ user_id: 1, data: 'not json' }, { user_id: -3, data: '{}' }], passkeys: [{ user_id: 2, passkey_hash: 'short' }] });
  const w = await adm.admin('POST', 'restore', { text: `DPC1.1.1.${bad}`, mode: 'merge' });
  assert.equal(w.data.profiles, 0);
  assert.equal(w.data.warnings.length, 3);
});

test('full export includes the history and needs the admin session', async () => {
  const u = await user(500, { bio: 'one' });
  await u.c.call('POST', '/api/profile', { user_id: 500, passkey: u.key, profile: { bio: 'two' } });
  assert.equal((await makeClient(env).admin('GET', 'export')).status, 401);
  const adm = await admin();
  const r = await adm.admin('GET', 'export');
  assert.equal(r.status, 200);
  assert.match(r.res.headers.get('content-disposition'), /attachment; filename="profile-customizer-export-/);
  const text = await r.res.text();
  const data = JSON.parse(text);
  assert.equal(data.format, 'dpc-backup');
  assert.equal(data.history.length, 2);
  assert.equal(data.profiles.length, 1);
  // The export can be restored too.
  const back = await adm.admin('POST', 'restore', { text, mode: 'merge' });
  assert.equal(back.status, 200);
});

test('the admin backup button sends a backup and reports the status', async () => {
  await user(500, { bio: 'one' });
  const adm = await admin();
  const before = backupDmails().length;
  const r = await adm.admin('POST', 'backup/send', {});
  assert.equal(r.status, 200);
  assert.equal(backupDmails().length, before + 1);
  const s = (await adm.admin('GET', 'backup/status')).data;
  assert.equal(s.last_status, 'ok');
  danbooru.failDmail = 403;
  const f = await adm.admin('POST', 'backup/send', {});
  assert.equal(f.status, 502);
});

test('disaster recovery: both databases wiped, admin asks for a new passkey, logs in and restores from the dmails', async () => {
  const u = await user(500, { bio: 'precious', pfp: URLS.pfp, pfp_src: SRC.pfp });
  await user(600, { bio: 'also precious' });
  await admin();
  await runBackup(env, { force: true });
  const text = backupDmails().map((d) => d.body).join('\n');

  // Everything is gone: profiles, history, passkeys, sessions.
  for (const t of ['profiles', 'history']) await env.PROFILES_DB.prepare(`DELETE FROM ${t}`).run();
  for (const t of ['passkeys', 'admin_sessions', 'rate_limits']) await env.KEYS_DB.prepare(`DELETE FROM ${t}`).run();
  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.profile, null);

  // The admin gets a fresh passkey by dmail, logs in and restores.
  const c = makeClient(env);
  assert.equal((await c.admin('POST', 'request-passkey', { username: 'andrecnuuy' })).status, 200);
  const freshKey = danbooru.lastPasskey();
  assert.equal((await c.admin('POST', 'login', { username: 'andrecnuuy', passkey: freshKey })).status, 200);
  const r = await c.admin('POST', 'restore', { text, mode: 'replace' });
  assert.equal(r.status, 200, JSON.stringify(r.data));

  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.profile.bio, 'precious');
  assert.equal((await makeClient(env).call('GET', '/api/profile/600')).data.profile.bio, 'also precious');
  // Users keep their old passkeys; the admin keeps the new one (not locked out).
  assert.equal((await u.c.call('POST', '/api/me', { user_id: 500, passkey: u.key })).status, 200);
  const again = makeClient(env);
  assert.equal((await again.admin('POST', 'login', { username: 'andrecnuuy', passkey: freshKey })).status, 200);
});
