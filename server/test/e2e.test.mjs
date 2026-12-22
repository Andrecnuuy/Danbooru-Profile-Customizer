// End to end: the real Python agent script talks to the real Worker code (over HTTP) and to a fake Danbooru.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../src/index.js';
import { makeEnv } from './helpers.mjs';
import { decodeBackupText } from '../src/backup.js';

const AGENT = fileURLToPath(new URL('../../agent/dpc_agent.py', import.meta.url));
const SECRET = 'e2e-secret-e2e-secret-e2e-secret-1234';

let env, workerServer, danbooruServer, workerUrl, dbUrl, tmp;
const users = new Map();
const dmails = [];
let dmailFailures = []; // statuses to answer with, one per dmail attempt
let rejectToId = false; // answer 422 to dmails addressed by id (they are accepted by name)
const authSeen = [];

function listen(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'dpc-e2e-'));
  users.set(500, { id: 500, name: 'plain_member', level: 20, level_string: 'Member', is_banned: false });
  users.set(600, { id: 600, name: 'big_contributor', level: 35, level_string: 'Contributor', is_banned: false });
  users.set(700, { id: 700, name: 'banned_guy', level: 20, level_string: 'Member', is_banned: true });
  users.set(1371593, { id: 1371593, name: 'andrecnuuy', level: 50, level_string: 'Admin', is_banned: false });

  danbooruServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    const expected = 'Basic ' + Buffer.from('andrecnuuy:the-danbooru-key').toString('base64');
    authSeen.push({ path: url.pathname, auth: req.headers.authorization, ua: req.headers['user-agent'] });
    if (req.headers.authorization !== expected) return send(401, { success: false });
    if (url.pathname === '/profile.json') return send(200, users.get(1371593));
    let m;
    if ((m = /^\/users\/(\d+)\.json$/.exec(url.pathname))) {
      const u = users.get(Number(m[1]));
      return u ? send(200, u) : send(404, { success: false });
    }
    if (url.pathname === '/dmails.json' && req.method === 'POST') {
      const form = new URLSearchParams((await readBody(req)).toString());
      const fail = dmailFailures.shift();
      if (fail) return send(fail, { success: false, message: 'injected ' + fail });
      if (rejectToId && form.get('dmail[to_id]')) return send(422, { success: false, message: 'to_id not accepted' });
      const toName = form.get('dmail[to_name]');
      const byName = toName ? [...users.values()].find((u) => u.name === toName) : null;
      dmails.push({ to_id: byName ? byName.id : Number(form.get('dmail[to_id]')), by_name: !!byName, title: form.get('dmail[title]'), body: form.get('dmail[body]') });
      return send(201, { id: dmails.length });
    }
    send(404, {});
  });
  dbUrl = `http://127.0.0.1:${danbooruServer.address().port}`;

  env = makeEnv({ VERIFY_MODE: 'manual', ADMIN_SECRET: SECRET, DANBOORU_BASE: dbUrl });
  workerServer = await listen(async (req, res) => {
    const body = await readBody(req);
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers: { ...req.headers, 'cf-connecting-ip': '10.1.1.' + (1 + Math.floor(Math.random() * 200)) },
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
    });
    const response = await worker.fetch(request, env, { waitUntil() {} });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  workerUrl = `http://127.0.0.1:${workerServer.address().port}`;
});

after(() => {
  workerServer.close();
  danbooruServer.close();
  rmSync(tmp, { recursive: true, force: true });
});

function runAgent(args = ['--once'], extraEnv = {}) {
  return new Promise((resolve) => {
    execFile(
      'python3',
      ['-I', AGENT, ...args],
      {
        env: {
          PATH: process.env.PATH,
          TZ: 'UTC', // the tests write UTC times into the history file, the agent reads them as local time
          DANBOORU_USER_ID: '1371593',
          DANBOORU_LOGIN: 'andrecnuuy',
          DANBOORU_API_KEY: 'the-danbooru-key',
          DPC_SERVER: workerUrl,
          DPC_ADMIN_SECRET: SECRET,
          DANBOORU_BASE: dbUrl,
          BACKUP_DIR: join(tmp, 'backups'),
          HISTORY_FILE: join(tmp, 'request_history.txt'),
          RETRY_429_SECONDS: '1',
          ...extraEnv,
        },
        timeout: 60000,
      },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, out: stdout + stderr })
    );
  });
}

async function api(method, path, body) {
  const r = await fetch(workerUrl + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
}
const history = () => (existsSync(join(tmp, 'request_history.txt')) ? readFileSync(join(tmp, 'request_history.txt'), 'utf8').trim().split('\n').map((l) => l.split('\t')) : []);

async function adminSession() {
  const r = await fetch(workerUrl + '/database/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dpc-admin': '1' },
    body: JSON.stringify({ username: 'The_Chaplain', passkey: SECRET }),
  });
  const cookie = r.headers.get('set-cookie').split(';')[0];
  return (path) => fetch(workerUrl + '/database/api/' + path, { headers: { cookie } }).then((x) => x.json());
}

test('--check verifies the settings without touching the heartbeat', async () => {
  const r = await runAgent(['--check']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Danbooru login works: andrecnuuy/);
  assert.match(r.out, /Server accepted the admin secret/);
  assert.equal((await api('GET', '/api/status')).data.script_online, false);
});

test('wrong secret stops with a clear message', async () => {
  const r = await runAgent(['--once'], { DPC_ADMIN_SECRET: 'x'.repeat(32) });
  assert.equal(r.code, 2);
  assert.match(r.out, /server refused the secret/);
});

test('a request is dmailed once, recorded in the history file, confirmed, and the level grants media', async () => {
  const req = await api('POST', '/api/passkey/request', { user_id: 600, user_name: 'big_contributor' });
  assert.equal(req.status, 200);

  const r = await runAgent(['--once']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /user #600 \(big contributor\): passkey dmailed \(member #1\)/);

  assert.equal(dmails.length, 1);
  assert.equal(dmails[0].to_id, 600);
  assert.equal(dmails[0].title, 'user customization passkey');
  assert.match(dmails[0].body, /You are our #1 user/);
  assert.match(dmails[0].body, new RegExp(dbUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') === '' ? '' : 'database'));
  const passkey = /passkey ([a-z0-9]{5}(?:-[a-z0-9]{5}){3}),/.exec(dmails[0].body)[1];

  // The history file has the user id and the passkey, in order.
  const h = history();
  assert.deepEqual(h.map((x) => x[2]), ['issued', 'dmailed', 'confirmed']);
  assert.equal(h[0][1], '600');
  assert.equal(h[0][3], passkey);

  // The passkey works, the site says "sent", and the level check made GIF/BGM available.
  const me = await api('POST', '/api/me', { user_id: 600, passkey });
  assert.equal(me.status, 200);
  assert.equal(me.data.can_gif, true);
  const get = await adminSession();
  const list = await get('requests');
  assert.equal(list.rows[0].status, 'sent');
  assert.equal(list.rows[0].issued_by, 'agent');

  // A second round sends nothing more.
  const again = await runAgent(['--once']);
  assert.equal(again.code, 0, again.out);
  assert.equal(dmails.length, 1);
  assert.equal((await api('POST', '/api/passkey/request', { user_id: 600 })).status, 409);

  // The agent shows as running while it works and "not running" once it said goodbye.
  assert.equal((await api('GET', '/api/status')).data.script_online, false);

  // Every request carries the right login and a user agent, like the uploader script.
  assert.ok(authSeen.every((a) => a.ua.startsWith('user #')));
});

test('a normal member (level 20) gets the dmail but no GIF/BGM; unknown and banned users are skipped without dmail', async () => {
  const before = dmails.length;
  await api('POST', '/api/passkey/request', { user_id: 500, user_name: 'plain_member' });
  await api('POST', '/api/passkey/request', { user_id: 999, user_name: 'ghost' });
  await api('POST', '/api/passkey/request', { user_id: 700, user_name: 'banned_guy' });
  const r = await runAgent(['--once']);
  assert.equal(r.code, 0, r.out);
  assert.equal(dmails.length, before + 1);
  assert.equal(dmails[before].to_id, 500);
  assert.match(dmails[before].body, /You are our #2 user/);
  assert.match(r.out, /user #999.*no such Danbooru user/);
  assert.match(r.out, /user #700.*banned/);

  const get = await adminSession();
  const rows = Object.fromEntries((await get('requests')).rows.map((x) => [x.user_id, x]));
  assert.equal(rows[500].status, 'sent');
  assert.equal(rows[999].status, 'failed');
  assert.equal(rows[999].last_error, 'No Danbooru user has that ID.');
  assert.equal(rows[700].status, 'failed');
  assert.equal(rows[500].media, false);
  const passkey = history().filter((x) => x[1] === '500' && x[2] === 'issued')[0][3];
  assert.equal((await api('POST', '/api/me', { user_id: 500, passkey })).data.can_gif, false);
});

test('Level refresh requests are answered by the agent', async () => {
  users.get(500).level = 35;
  users.get(500).level_string = 'Contributor';
  const passkey = history().filter((x) => x[1] === '500' && x[2] === 'issued')[0][3];
  const q = await api('POST', '/api/level/refresh', { user_id: 500, passkey });
  assert.equal(q.data.queued, true);
  const r = await runAgent(['--once']);
  assert.match(r.out, /user #500: level refreshed \(Contributor\)/);
  assert.equal((await api('POST', '/api/me', { user_id: 500, passkey })).data.can_gif, true);
});

test('a temporary Danbooru rate limit is waited out; a permanent dmail error is reported and not retried forever', async () => {
  await api('POST', '/api/passkey/request', { user_id: 1371593, user_name: 'andrecnuuy' });
  dmailFailures = [429];
  let r = await runAgent(['--once']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /rate limit \(429\)/);
  assert.equal(dmails.at(-1).to_id, 1371593);

  users.set(800, { id: 800, name: 'closed_dmails', level: 20, level_string: 'Member', is_banned: false });
  await api('POST', '/api/passkey/request', { user_id: 800 });
  dmailFailures = [422, 422]; // by id, then by name
  r = await runAgent(['--once']);
  assert.match(r.out, /dmail failed: Danbooru answered HTTP 422/);
  const get = await adminSession();
  const row = (await get('requests')).rows.find((x) => x.user_id === 800);
  assert.equal(row.status, 'failed');
  assert.match(row.last_error, /HTTP 422/);
  const before = dmails.length;
  await runAgent(['--once']);
  assert.equal(dmails.length, before, 'a failed request waits for the admin instead of being retried forever');
});

test('Danbooru refusing the API key stops the script and keeps the request waiting', async () => {
  users.set(801, { id: 801, name: 'next_user', level: 20, level_string: 'Member', is_banned: false });
  await api('POST', '/api/passkey/request', { user_id: 801 });
  dmailFailures = [403];
  const r = await runAgent(['--once']);
  assert.equal(r.code, 2);
  assert.match(r.out, /permission that allows sending dmails/);
  // The next run finishes the job with a fresh passkey.
  const ok = await runAgent(['--once']);
  assert.equal(ok.code, 0, ok.out);
  assert.equal(dmails.at(-1).to_id, 801);
});

test('crash recovery: a dmail that went out but was never confirmed is confirmed, not sent twice', async () => {
  users.set(802, { id: 802, name: 'crash_user', level: 20, level_string: 'Member', is_banned: false });
  await api('POST', '/api/passkey/request', { user_id: 802 });
  // Simulate: the agent issued the passkey and Danbooru accepted the dmail, then the script died before confirming.
  const issue = await fetch(workerUrl + '/api/agent/issue', { method: 'POST', headers: { authorization: 'Bearer ' + SECRET, 'content-type': 'application/json' }, body: JSON.stringify({ user_id: 802 }) }).then((x) => x.json());
  const stamp = new Date().toISOString().slice(0, 19);
  writeFileSync(join(tmp, 'request_history.txt'), readFileSync(join(tmp, 'request_history.txt'), 'utf8') + `${stamp}\t802\tissued\t${issue.passkey}\tcrash user\t\n${stamp}\t802\tdmailed\t${issue.passkey}\tcrash user\t\n`);
  const before = dmails.length;
  const r = await runAgent(['--once']);
  assert.match(r.out, /user #802: the dmail had already gone out, confirming/);
  assert.equal(dmails.length, before);
  const get = await adminSession();
  assert.equal((await get('requests')).rows.find((x) => x.user_id === 802).status, 'sent');
  assert.equal((await api('POST', '/api/me', { user_id: 802, passkey: issue.passkey })).status, 200, 'the passkey from the file is the one that works');

  // And one that was issued but never dmailed gets a fresh passkey and a dmail.
  users.set(803, { id: 803, name: 'half_way', level: 20, level_string: 'Member', is_banned: false });
  await api('POST', '/api/passkey/request', { user_id: 803 });
  await fetch(workerUrl + '/api/agent/issue', { method: 'POST', headers: { authorization: 'Bearer ' + SECRET, 'content-type': 'application/json' }, body: JSON.stringify({ user_id: 803 }) });
  const r2 = await runAgent(['--once']);
  assert.equal(r2.code, 0, r2.out);
  assert.equal(dmails.at(-1).to_id, 803);
});

test('the hourly limit keeps a flood from becoming a dmail flood', async () => {
  for (const id of [810, 811, 812]) {
    users.set(id, { id, name: 'u' + id, level: 20, level_string: 'Member', is_banned: false });
    await api('POST', '/api/passkey/request', { user_id: id });
  }
  const before = dmails.length;
  const countedSoFar = history().filter((x) => x[2] === 'dmailed').length; // the hour limit is counted from the history file
  const r = await runAgent(['--once'], { MAX_DMAILS_PER_HOUR: String(countedSoFar + 1) });
  // Everything sent so far counts against the hour, so exactly one more may go.
  assert.equal(dmails.length, before + 1, r.out);
  assert.match(r.out, /Hourly dmail limit reached/);
  const get = await adminSession();
  const waiting = (await get('requests')).rows.filter((x) => x.status === 'pending');
  assert.equal(waiting.length, 2);
});

test('the backup is saved with the date in its name, only once a day, and restores', async () => {
  const r = await runAgent(['--backup-now']);
  assert.equal(r.code, 0, r.out);
  const files = readdirSync(join(tmp, 'backups'));
  assert.equal(files.length, 1);
  assert.match(files[0], /^dpc-backup-\d{4}-\d{2}-\d{2}\.txt$/);
  const text = readFileSync(join(tmp, 'backups', files[0]), 'utf8');
  const decoded = await decodeBackupText(text);
  assert.ok(decoded.backup.passkeys.length >= 5);
  assert.ok(decoded.backup.requests.length >= 5);

  const get = await adminSession();
  const st = await get('backup/status');
  assert.match(st.last_detail, /Downloaded by agent/);

  // A normal round does not download another one within 24 hours.
  const mtime = readdirSync(join(tmp, 'backups')).length;
  const again = await runAgent(['--once']);
  assert.doesNotMatch(again.out, /Backup saved/);
  assert.equal(readdirSync(join(tmp, 'backups')).length, mtime);
});

test('--test-dmail sends a dmail to yourself', async () => {
  const before = dmails.length;
  const r = await runAgent(['--test-dmail']);
  assert.match(r.out, /Test dmail sent/);
  assert.equal(dmails.length, before + 1);
  assert.equal(dmails.at(-1).to_id, 1371593);
});

test('if Danbooru rejects a dmail addressed by id, the name is tried', async () => {
  users.set(820, { id: 820, name: 'name_only', level: 20, level_string: 'Member', is_banned: false });
  await api('POST', '/api/passkey/request', { user_id: 820 });
  rejectToId = true;
  const r = await runAgent(['--once']);
  rejectToId = false;
  assert.equal(r.code, 0, r.out);
  assert.equal(dmails.at(-1).to_id, 820);
  assert.equal(dmails.at(-1).by_name, true);
  const get = await adminSession();
  assert.equal((await get('requests')).rows.find((x) => x.user_id === 820).status, 'sent');
});
