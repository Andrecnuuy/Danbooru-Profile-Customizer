// Automatic passkeys (2.0.0): the Worker sends the passkey dmail and reads levels itself, with an admin switch back to manual.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { SERVER_VERSION } from '../src/danbooru.js';
import { buildBackup, restoreBackup } from '../src/backup.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

const USER_AGENT = new RegExp(`^DanbooruProfileCustomizer/${SERVER_VERSION.replaceAll('.', '\\.')}; user #1371593$`);

const SECRET = 'correct-horse-battery-staple-0123456789';
let env, danbooru;

const setup = (extra = {}) => {
  env = makeEnv({ VERIFY_MODE: 'manual', ADMIN_SECRET: SECRET, NOTIFY_URL: 'https://ntfy.test/topic', ...extra });
  danbooru = new MockDanbooru();
  danbooru.install();
};
beforeEach(() => setup());

const asAdmin = async () => {
  const a = makeClient(env);
  const r = await a.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return a;
};
const switchOn = async (a) => {
  const r = await a.admin('POST', 'auto/switch', { on: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.on, true);
  return r.data;
};
const request = (id, name) => makeClient(env).call('POST', '/api/passkey/request', { user_id: id, user_name: name });
const row = (id) => env.KEYS_DB.raw.prepare('SELECT * FROM passkey_requests WHERE user_id = ?').get(id);
const setting = (k) => (env.KEYS_DB.raw.prepare('SELECT value FROM settings WHERE key = ?').get(k) || {}).value;
const pushes = () => danbooru.calls.filter((c) => c.url.startsWith('https://ntfy.test'));
const mode = () => setting('auto_mode');

test('automatic passkeys are OFF by default: requests wait for the admin, nothing is sent, Danbooru is not contacted', async () => {
  const r = await request(500, 'plain_member');
  assert.equal(r.status, 200);
  assert.equal(r.data.queued, true);
  assert.equal(r.data.auto, false);
  assert.match(r.data.eta, /1-3 business days/);
  assert.equal(danbooru.dmails.length, 0);
  assert.equal(danbooru.calls.filter((c) => c.url.includes('danbooru.test')).length, 0);
  assert.equal(row(500).status, 'pending');
  const st = (await makeClient(env).call('GET', '/api/status')).data;
  assert.equal(st.auto, false);
  assert.equal(st.mode, 'manual');
});

test('the card: not configured -> cannot switch on; the test reports each step; switching on needs a passing test', async () => {
  const a = await asAdmin();
  let s = (await a.admin('GET', 'auto')).data;
  assert.equal(s.available, true);
  assert.equal(s.configured, true);
  assert.equal(s.on, false);
  assert.equal(s.sender, 'Jesus_of_Nazareth');
  assert.match(s.user_agent, USER_AGENT);

  const t = (await a.admin('POST', 'auto/test')).data;
  assert.equal(t.passed, true, JSON.stringify(t));
  assert.equal(t.steps.length, 2);
  assert.match(t.steps[0].detail, /andrecnuuy/);
  assert.match(t.steps[1].detail, /nothing was sent/);
  assert.equal(danbooru.dmails.length, 0, 'the check never delivers a dmail');
  s = (await a.admin('GET', 'auto')).data;
  assert.equal(s.tested.ok, true);

  // A key that may not create dmails: the check says so, and the switch stays off.
  danbooru.dmailPermission = false;
  const bad = (await a.admin('POST', 'auto/test')).data;
  assert.equal(bad.passed, false);
  assert.match(bad.steps[1].detail, /permission/);
  const sw = await a.admin('POST', 'auto/switch', { on: true });
  assert.equal(sw.status, 502);
  assert.equal(sw.data.error, 'check_failed');
  assert.equal(mode() === 'on', false);

  // Without the secrets nothing can be switched on.
  delete env.BOT_USERNAME;
  delete env.BOT_API_KEY;
  const none = await a.admin('POST', 'auto/switch', { on: true });
  assert.equal(none.status, 409);
  assert.equal((await a.admin('GET', 'auto')).data.configured, false);
  const noKey = (await a.admin('POST', 'auto/test')).data;
  assert.match(noKey.steps[1].detail, /secrets are not set/);

  // Only the admin, and only with the admin header.
  assert.equal((await makeClient(env).admin('POST', 'auto/switch', { on: true })).status, 401);
});

test('Danbooru bot protection on the test: reported clearly, not switched on', async () => {
  danbooru.challenge = 'always';
  const a = await asAdmin();
  const t = (await a.admin('POST', 'auto/test')).data;
  assert.equal(t.passed, false);
  assert.match(t.steps[0].detail, /403/);
  assert.equal((await a.admin('POST', 'auto/switch', { on: true })).status, 502);
});

test('ON: a request sends the dmail at once, the passkey works, the person is verified, the level is read', async () => {
  const a = await asAdmin();
  await switchOn(a);
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: 600, user_name: 'whatever i typed' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.sent, true);
  assert.equal(r.data.queued, false);
  assert.match(r.data.message, /A passkey was sent by dmail to big contributor/);
  assert.equal(danbooru.dmails.length, 1);
  const d = danbooru.dmails[0];
  assert.equal(d.to_id, 600);
  assert.equal(d.title, 'user customization passkey');
  assert.match(d.body, /You are our #1 user/);
  assert.match(d.body, /https:\/\/worker\.test\/database/);
  const key = danbooru.lastPasskey();
  assert.ok(key);

  const q = row(600);
  assert.equal(q.status, 'sent');
  assert.equal(q.issued_by, 'worker');
  assert.equal(q.member_no, 1);
  assert.equal(q.user_name, 'big contributor', 'the real Danbooru name replaces what was typed');

  // The passkey works for the script and for the site; the level was read at the same time (Contributor = GIF/BGM allowed).
  const me = await c.call('POST', '/api/me', { user_id: 600, passkey: key });
  assert.equal(me.status, 200, JSON.stringify(me.data));
  assert.equal(me.data.verified, true);
  assert.equal(me.data.can_gif, true);
  assert.equal(me.data.can_bgm, true);
  const site = makeClient(env);
  assert.equal((await site.admin('POST', 'login', { username: '600', passkey: key })).status, 200);

  // A second request cannot get another passkey.
  const again = await request(600);
  assert.equal(again.status, 409);
  assert.equal(again.data.error, 'passkey_exists');
  assert.equal(danbooru.dmails.length, 1);

  // A plain member: allowed to look, no GIF/BGM.
  const r2 = await request(500, 'plain');
  assert.equal(r2.data.sent, true);
  const me2 = await makeClient(env).call('POST', '/api/me', { user_id: 500, passkey: danbooru.lastPasskey() });
  assert.equal(me2.data.can_gif, false);
  assert.equal(row(500).member_no, 2);
  assert.equal((await a.admin('GET', 'auto')).data.last_ok_at > 0, true);
});

test('every request to Danbooru says who runs the server (user #id) and never pretends to be a browser; reads carry no login', async () => {
  const a = await asAdmin();
  await switchOn(a);
  await request(600);
  const toDanbooru = danbooru.calls.filter((c) => c.url.includes('danbooru.test'));
  assert.ok(toDanbooru.length >= 3);
  for (const c of toDanbooru) {
    assert.match(c.ua, USER_AGENT, c.url);
    assert.ok(!/mozilla|chrome|safari/i.test(c.ua), c.url);
    if (c.method === 'GET') assert.equal(c.auth, false, 'a public read needs no login: ' + c.url);
    else assert.equal(c.auth, true, 'the dmail itself is sent with the key');
  }
});

test('an unknown account or a banned one: told at once, no dmail, the admin sees a failed request', async () => {
  const a = await asAdmin();
  await switchOn(a);
  const none = await request(999999);
  assert.equal(none.status, 404);
  assert.equal(none.data.error, 'no_such_user');
  assert.equal(row(999999).status, 'failed');
  assert.match(row(999999).last_error, /No Danbooru user/);
  danbooru.users.get(500).is_banned = true;
  const banned = await request(500);
  assert.equal(banned.status, 422);
  assert.match(banned.data.message, /banned/);
  assert.equal(danbooru.dmails.length, 0);
  assert.equal(mode(), 'on', 'a problem with one person does not switch automatic mode off');
  assert.equal(pushes().length, 0);
});

test('403 from Danbooru: back to MANUAL at once, the request waits, the admin gets a push, nothing is lost', async () => {
  const a = await asAdmin();
  await switchOn(a);
  danbooru.dmailPermission = false;
  const r = await request(500, 'plain');
  assert.equal(r.status, 200);
  assert.equal(r.data.queued, true);
  assert.equal(r.data.sent, undefined);
  assert.equal(r.data.auto, false, 'the answer already describes manual mode');
  assert.match(r.data.eta, /1-3 business days/);
  assert.equal(mode(), 'off');
  assert.equal(row(500).status, 'pending');
  assert.equal(env.KEYS_DB.raw.prepare('SELECT COUNT(*) AS n FROM passkeys').get().n, 0, 'the undelivered passkey was thrown away');
  const s = (await a.admin('GET', 'auto')).data;
  assert.equal(s.on, false);
  assert.ok(s.tripped);
  assert.match(s.tripped.reason, /403|refused/);
  assert.equal(s.waiting, 1);
  const p = pushes();
  assert.equal(p.length, 2, 'one push about switching back, one about the request that now waits for the admin');
  assert.match(p[0].body, /switched back to MANUAL/);
  assert.match(p[1].body, /New passkey request: user #500/);

  // The manual way works as before: the agent issues, the admin can too.
  const agent = makeClient(env);
  const issued = await agent.call('POST', '/api/agent/issue', { user_id: 500 }, { authorization: 'Bearer ' + SECRET });
  assert.equal(issued.status, 200, JSON.stringify(issued.data));
  assert.equal(danbooru.dmails.length, 0);

  // Further requests simply queue (no more automatic tries while it is off).
  const before = danbooru.calls.length;
  const r2 = await request(600);
  assert.equal(r2.data.queued, true);
  assert.equal(danbooru.calls.length - before, 1, 'only the push, no Danbooru call');
});

test('429 on a lookup also switches back; a few connection errors in a row do too, one does not', async () => {
  const a = await asAdmin();
  await switchOn(a);
  danbooru.lookupStatus = 429;
  assert.equal((await request(500)).data.queued, true);
  assert.equal(mode(), 'off');
  assert.match((await a.admin('GET', 'auto')).data.tripped.reason, /429/);

  // Server errors: switched back only on the third failure in a row.
  danbooru.lookupStatus = null;
  await switchOn(a);
  danbooru.lookupStatus = 503;
  await request(600);
  assert.equal(mode(), 'on');
  assert.equal(row(600).status, 'pending');
  await request(1686207);
  assert.equal(mode(), 'on');
  danbooru.lookupStatus = null;
  const ok = await request(1371593, 'me');
  assert.equal(ok.data.sent, true, 'a success resets the count');
  assert.equal(setting('auto_fail_count'), '0');
  // ...and the requests that were left over from the hiccup get their turn in the background.
  for (let i = 0; i < 50 && !(row(600).status === 'sent' && row(1686207).status === 'sent'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(row(600).status, 'sent');
  assert.equal(row(1686207).status, 'sent');

  for (const id of [7101, 7102, 7103]) danbooru.add(id, 'u' + id, 20, 'Member');
  danbooru.lookupStatus = 503;
  await request(7101);
  await request(7102);
  assert.equal(mode(), 'on');
  await request(7103);
  assert.equal(mode(), 'off');
  assert.match(setting('auto_tripped_reason'), /3 failed attempts in a row/);
});

test('the hourly cap: the rest waits (no switch-back), and the "send waiting now" button works once the hour is over', async () => {
  const a = await asAdmin();
  await switchOn(a);
  for (let i = 0; i < 12; i++) danbooru.add(7000 + i, 'user_' + i, 20, 'Member');
  const results = [];
  for (let i = 0; i < 12; i++) results.push((await request(7000 + i)).data);
  assert.equal(results.filter((x) => x.sent).length, 10);
  assert.equal(results.filter((x) => x.queued).length, 2);
  assert.equal(danbooru.dmails.length, 10);
  assert.equal(mode(), 'on');
  assert.equal(row(7010).status, 'pending');
  assert.equal(row(7010).last_error, null);

  const early = (await a.admin('POST', 'auto/run')).data;
  assert.equal(early.sent, 0);
  assert.equal(early.deferred, 1, 'stops at the first one that hits the cap');
  env.KEYS_DB.raw.exec("UPDATE rate_limits SET window_start = window_start - 4000 WHERE key = 'auto:send:global'");
  const late = (await a.admin('POST', 'auto/run')).data;
  assert.equal(late.sent, 2);
  assert.equal(danbooru.dmails.length, 12);
  assert.equal(row(7010).status, 'sent');
  assert.equal(row(7011).status, 'sent');
});

test('two things at once cannot send two dmails; the agent script cannot take over a passkey the Worker is sending', async () => {
  const a = await asAdmin();
  await switchOn(a);
  danbooru.dmailPermission = true;
  // Put a request in the queue without the automatic send (as if it was left over), then deliver twice in parallel.
  env.KEYS_DB.raw.exec("INSERT INTO passkey_requests (user_id, user_name, status, requested_at, attempts) VALUES (500, 'plain', 'pending', 1, 0)");
  const { deliver } = await import('../src/autosend.js');
  const [x, y] = await Promise.all([deliver(env, 500, 'https://worker.test'), deliver(env, 500, 'https://worker.test')]);
  assert.equal([x, y].filter((r) => r.sent).length, 1);
  assert.equal(danbooru.dmails.length, 1);

  env.KEYS_DB.raw.exec("UPDATE passkey_requests SET status = 'issued', issued_by = 'worker' WHERE user_id = 500");
  const issued = await makeClient(env).call('POST', '/api/agent/issue', { user_id: 500 }, { authorization: 'Bearer ' + SECRET });
  assert.equal(issued.status, 409);
  assert.equal(issued.data.error, 'issued_by_worker');
  // The agent's poll never lists what the Worker is sending.
  const poll = await makeClient(env).call('POST', '/api/agent/poll', {}, { authorization: 'Bearer ' + SECRET });
  assert.equal(poll.data.issued.length, 0);
  assert.equal(poll.data.pending.length, 0);
});

test('a send the Worker started but never finished goes back in the queue and is sent by the next run', async () => {
  const a = await asAdmin();
  await switchOn(a);
  const t = Math.floor(Date.now() / 1000);
  env.KEYS_DB.raw.exec(`INSERT INTO passkey_requests (user_id, user_name, status, issued_by, issued_at, requested_at, attempts) VALUES (500, 'plain', 'issued', 'worker', ${t - 3600}, ${t - 3700}, 1)`);
  env.KEYS_DB.raw.exec(`INSERT INTO passkeys (user_id, passkey_hash, created_at) VALUES (500, 'x', ${t - 3600})`);
  // Recent: left alone (it may still be running). Old: recovered.
  env.KEYS_DB.raw.exec(`INSERT INTO passkey_requests (user_id, user_name, status, issued_by, issued_at, requested_at, attempts) VALUES (600, 'big', 'issued', 'worker', ${t - 5}, ${t - 10}, 1)`);
  const r = (await a.admin('POST', 'auto/run')).data;
  assert.equal(r.recovered, 1);
  assert.equal(r.sent, 1);
  assert.equal(row(500).status, 'sent');
  assert.equal(row(600).status, 'issued');
  assert.equal(danbooru.dmails.length, 1);
  assert.notEqual(env.KEYS_DB.raw.prepare('SELECT passkey_hash FROM passkeys WHERE user_id = 500').get().passkey_hash, 'x');
});

test('the daily run sends what is still waiting (the address comes from the last request), and does nothing while OFF', async () => {
  const waiting = [];
  const ctx = { waitUntil: (p) => waiting.push(p) };
  // OFF: nothing happens.
  await request(500, 'plain');
  await worker.scheduled({}, env, ctx);
  await Promise.all(waiting.splice(0));
  assert.equal(danbooru.dmails.length, 0);
  assert.equal(row(500).status, 'pending');

  const a = await asAdmin();
  await switchOn(a); // remembers https://worker.test as the address
  await worker.scheduled({}, env, ctx);
  await Promise.all(waiting.splice(0));
  assert.equal(danbooru.dmails.length, 1);
  assert.match(danbooru.dmails[0].body, /https:\/\/worker\.test\/database/);
  assert.equal(row(500).status, 'sent');
});

test('levels: the Worker reads them while ON (button, on save when stale), keeps the admin\'s decision, survives Danbooru being down', async () => {
  const a = await asAdmin();
  await switchOn(a);
  const key500 = (await request(500, 'plain'), danbooru.lastPasskey());
  const c = makeClient(env);
  let me = (await c.call('POST', '/api/me', { user_id: 500, passkey: key500 })).data;
  assert.equal(me.can_gif, false);

  // Promoted on Danbooru: the refresh button reads it right now (no queue).
  danbooru.add(500, 'plain_member', 35, 'Contributor');
  const ref = await c.call('POST', '/api/level/refresh', { user_id: 500, passkey: key500 });
  assert.equal(ref.status, 200, JSON.stringify(ref.data));
  assert.equal(ref.data.queued, undefined);
  assert.equal(ref.data.can_gif, true);
  assert.equal(ref.data.level_string, 'Contributor');

  // Within a day nobody asks Danbooru again on a normal request.
  const before = danbooru.calls.length;
  me = (await c.call('POST', '/api/me', { user_id: 500, passkey: key500 })).data;
  assert.equal(me.can_gif, true);
  assert.equal(danbooru.calls.length, before);

  // A stale level is read again when the person opens the editor.
  env.KEYS_DB.raw.exec('UPDATE grants SET checked_at = checked_at - 200000 WHERE user_id = 500');
  danbooru.add(500, 'plain_member', 20, 'Member'); // demoted
  me = (await c.call('POST', '/api/me', { user_id: 500, passkey: key500 })).data;
  assert.equal(me.can_gif, false);

  // The admin's own decision wins over what Danbooru says.
  await a.admin('POST', 'grants/500', { media: true });
  const ref2 = await c.call('POST', '/api/level/refresh', { user_id: 500, passkey: key500 });
  assert.equal(ref2.data.can_gif, true);
  assert.equal(env.KEYS_DB.raw.prepare('SELECT source FROM grants WHERE user_id = 500').get().source, 'admin');

  // Danbooru down: the button falls back to the normal queue, the editor keeps the last known level, one failure does not switch anything.
  danbooru.down = true;
  const ref3 = await c.call('POST', '/api/level/refresh', { user_id: 500, passkey: key500 });
  assert.equal(ref3.status, 200);
  assert.equal(ref3.data.queued, true);
  assert.equal(mode(), 'on');
  env.KEYS_DB.raw.exec('UPDATE grants SET checked_at = checked_at - 200000 WHERE user_id = 500');
  me = (await c.call('POST', '/api/me', { user_id: 500, passkey: key500 })).data;
  assert.equal(me.can_gif, true);
});

test('"check my level" requests (queued while it was OFF or Danbooru was down) are worked off by the next run', async () => {
  const a = await asAdmin();
  await switchOn(a);
  danbooru.dmailPermission = true;
  const key = (await request(500, 'plain'), danbooru.lastPasskey());
  danbooru.add(500, 'plain_member', 35, 'Contributor');
  env.KEYS_DB.raw.exec('UPDATE grants SET refresh_requested_at = 5 WHERE user_id = 500');
  const r = (await a.admin('POST', 'auto/run')).data;
  assert.equal(r.levels, 1);
  assert.equal(env.KEYS_DB.raw.prepare('SELECT refresh_requested_at, media FROM grants WHERE user_id = 500').get().media, 1);
  assert.equal(env.KEYS_DB.raw.prepare('SELECT refresh_requested_at FROM grants WHERE user_id = 500').get().refresh_requested_at, null);
  assert.ok(key);
});

test('switching back to manual by hand: requests queue again, the agent works as before, the switch cannot be run while off', async () => {
  const a = await asAdmin();
  await switchOn(a);
  assert.equal((await request(500)).data.sent, true);
  const off = await a.admin('POST', 'auto/switch', { on: false });
  assert.equal(off.status, 200);
  assert.equal(off.data.on, false);
  assert.equal(off.data.tripped, null);
  const r = await request(600);
  assert.equal(r.data.queued, true);
  assert.equal(r.data.auto, false);
  assert.equal(danbooru.dmails.length, 1);
  assert.equal((await a.admin('POST', 'auto/run')).status, 409);
  const issued = await makeClient(env).call('POST', '/api/agent/issue', { user_id: 600 }, { authorization: 'Bearer ' + SECRET });
  assert.equal(issued.status, 200);
  // And on again (the test passes again).
  assert.equal((await switchOn(a)).tripped, null);
});

test('the test dmail button works in manual mode now (and sends to the admin by default)', async () => {
  const a = await asAdmin();
  const r = await a.admin('POST', 'test-dmail', {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(danbooru.dmails.length, 1);
  assert.equal(danbooru.dmails[0].to_id, 1371593);
  assert.match(danbooru.dmails[0].body, /No passkey was created/);
});

test('backups keep "issued by the Worker"; the on/off switch itself is not part of a backup', async () => {
  const a = await asAdmin();
  await switchOn(a);
  await request(500, 'plain');
  const backup = await buildBackup(env, { includeHistory: true });
  assert.equal(backup.passkey_requests ? backup.passkey_requests.length : backup.requests.length, 1);
  const fresh = makeEnv({ VERIFY_MODE: 'manual', ADMIN_SECRET: SECRET });
  const { ensureSchema } = await import('../src/schema.js');
  await ensureSchema(fresh);
  await restoreBackup(fresh, JSON.parse(JSON.stringify(backup)), 'replace');
  assert.equal(fresh.KEYS_DB.raw.prepare('SELECT issued_by FROM passkey_requests WHERE user_id = 500').get().issued_by, 'worker');
  assert.equal((fresh.KEYS_DB.raw.prepare("SELECT value FROM settings WHERE key = 'auto_mode'").get() || {}).value, undefined);
});

test('old bot mode (VERIFY_MODE=bot) is untouched: no automatic card, the old flow still works', async () => {
  setup({ VERIFY_MODE: 'bot' });
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: 500 });
  assert.equal(r.status, 200);
  assert.equal(danbooru.dmails.length, 1);
  const st = (await c.call('GET', '/api/status')).data;
  assert.equal(st.auto, false);
});
