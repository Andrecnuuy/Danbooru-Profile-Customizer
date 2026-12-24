// Read-only mode (script 2.2.1): the admin's maintenance switch. Nothing can be changed while it is on; reading, logging in and the switch keep working.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { scanTick } from '../src/scanner.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru, ad;
const rows = (q, ...a) => env.PROFILES_DB.raw.prepare(q).all(...a).map((r) => ({ ...r }));

async function admin() {
  const c = makeClient(env);
  await c.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await c.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return c;
}

beforeEach(async () => {
  env = makeEnv({ SCAN_PACE_MS: '0' });
  danbooru = new MockDanbooru();
  danbooru.install();
  ad = await admin();
});

const on = (note) => ad.admin('POST', 'read-only', { on: true, note });
const off = () => ad.admin('POST', 'read-only', { on: false });

test('it starts off, the admin switches it on with a note and off again, and everybody who is logged in can see it', async () => {
  const s0 = await ad.admin('GET', 'read-only');
  assert.deepEqual([s0.data.on, s0.data.note, s0.data.since], [false, '', null]);
  const r = await on('Moving the database, back at 15:00.');
  assert.equal(r.status, 200);
  assert.equal(r.data.on, true);
  assert.equal(r.data.note, 'Moving the database, back at 15:00.');
  assert.ok(r.data.since > 1700000000);
  assert.equal((await ad.admin('GET', 'read-only')).data.on, true);
  const o = await off();
  assert.deepEqual([o.data.on, o.data.note, o.data.since], [false, '', null]);
  assert.equal((await on('x'.repeat(500))).data.note.length, 200, 'the note is kept short');
  await off();
});

test('only the logged-in admin can switch it', async () => {
  const stranger = makeClient(env);
  assert.equal((await stranger.admin('POST', 'read-only', { on: true })).status, 401);
  assert.equal((await stranger.admin('GET', 'read-only')).status, 401);
  assert.equal((await ad.admin('GET', 'read-only')).data.on, false);
});

test('while it is on every change from the script is refused with a clear message, and works again the moment it is off', async () => {
  const c = makeClient(env);
  await on('Back soon.');
  const body = { user_id: 500, passkey: 'aaaaa-bbbbb-ccccc-ddddd' };
  for (const path of ['/api/passkey/request', '/api/me', '/api/profile', '/api/profile/delete', '/api/asset', '/api/badges', '/api/scan', '/api/tag-census/want', '/api/tag-badge/claim', '/api/tag-badge/release', '/api/tag-badge/visibility', '/api/bur/request', '/api/bur/vote', '/api/editor/enter', '/api/editor/save', '/api/social/friend', '/api/social/settings', '/api/social/comment', '/api/social/comment/delete', '/api/social/comment/report', '/api/social/report', '/api/level/refresh']) {
    const r = await c.call('POST', path, body);
    assert.equal(r.status, 503, path);
    assert.equal(r.data.error, 'read_only', path);
    assert.equal(r.data.read_only, true);
    assert.match(r.data.message, /read-only mode/);
    assert.match(r.data.message, /Back soon\./, 'the admin\'s note is shown');
    assert.equal(r.res.headers.get('retry-after'), '120');
    assert.equal(r.res.headers.get('access-control-allow-origin'), '*', 'the script can read the answer');
  }
  assert.equal((await c.call('POST', '/api/agent/scan', {})).status, 503, 'the python tool\'s changes wait too');
  await off();
  assert.equal((await c.call('POST', '/api/passkey/request', { user_id: 500 })).status, 200, 'works again at once');
});

test('reading keeps working in read-only mode, including the calls that are POSTs only because they carry a passkey', async () => {
  const c = makeClient(env);
  await on();
  assert.equal((await c.call('GET', '/api/profile/500')).status, 200);
  assert.equal((await c.call('GET', '/api/tag-rules')).status, 200);
  assert.equal((await c.call('GET', '/api/tag-census/list')).status, 200);
  assert.equal((await c.call('GET', '/uploaders')).status, 200);
  assert.equal((await c.call('OPTIONS', '/api/profile')).status, 204);
  const st = await c.call('GET', '/api/status');
  assert.equal(st.data.read_only, true);
  const health = await c.call('GET', '/api/health');
  assert.equal(health.data.read_only, true);
  for (const path of ['/api/bur/list', '/api/social/friends', '/api/social/relation', '/api/tag-badge/mine']) {
    const r = await c.call('POST', path, { user_id: 500 });
    assert.notEqual(r.status, 503, path + ' is only a read');
  }
  await off();
  assert.equal((await c.call('GET', '/api/status')).data.read_only, false);
});

test('in the /database site every change is refused except logging in and out, the switch and sending the backup; reading works', async () => {
  await on();
  assert.equal((await ad.admin('GET', 'stats')).status, 200);
  assert.equal((await ad.admin('GET', 'census')).status, 200);
  assert.equal((await ad.admin('GET', 'export')).status, 200, 'the export is only a copy');
  for (const [m, path, body] of [['POST', 'census/add', { tags: 'aaa' }], ['POST', 'census/toggle', { on: true }], ['POST', 'scan/toggle', { on: true }], ['POST', 'scan/tick', {}], ['POST', 'settings', { value: {} }], ['POST', 'restore', {}], ['DELETE', 'passkey/500'], ['PUT', 'tag-rules', { rules: {} }]]) {
    const r = await ad.admin(m, path, body);
    assert.equal(r.status, 503, m + ' ' + path);
    assert.equal(r.data.error, 'read_only');
  }
  // logging in and out still works, so the admin can always get back in to switch it off
  const again = await admin();
  assert.equal((await again.admin('GET', 'read-only')).data.on, true);
  assert.equal((await again.admin('POST', 'logout', {})).status, 200);
  assert.notEqual((await ad.admin('POST', 'backup/send', {})).status, 503, 'a backup is a copy: allowed');
  await off();
  assert.equal((await ad.admin('POST', 'census/add', { tags: 'aaa' })).status, 200);
});

test('the bots pause: a scan or census tick does nothing, and starts again after the switch is off', async () => {
  await ad.admin('POST', 'census/toggle', { on: true });
  env.PROFILES_DB.raw.prepare("INSERT INTO tag_census (tag, state, requested_at, updated_at) VALUES ('some_tag', 'queued', 1, 1)").run();
  await on();
  const out = await scanTick(env, { limit: 900 });
  assert.equal(out.skipped, 'read_only');
  assert.equal(out.ran, false);
  assert.equal(rows("SELECT state FROM tag_census WHERE tag = 'some_tag'")[0].state, 'queued');
  await off();
  const out2 = await scanTick(env, { limit: 900 });
  assert.notEqual(out2.skipped, 'read_only');
});

test('the daily and the per-minute cron jobs change nothing in read-only mode', async () => {
  await on();
  env.PROFILES_DB.raw.prepare("INSERT INTO bur_requests (id, tag, new_name, new_icon, old_name, old_icon, requested_by, created_at, ends_at, status, kind) VALUES (1, 'x', 'n', 'i', 'o', 'i', 500, 1, 2, 'open', 'rename')").run();
  const jobs = [];
  const ctx = { waitUntil: (p) => jobs.push(p) };
  await worker.scheduled({ cron: '0 3 * * *' }, env, ctx);
  await worker.scheduled({ cron: '* * * * *' }, env, ctx);
  await Promise.all(jobs);
  assert.equal(rows('SELECT status FROM bur_requests WHERE id = 1')[0].status, 'open', 'an ended vote waits for the end of the maintenance');
});

test('2.4.0 a used-up daily database quota is said as such, not as maintenance, on changes and on reads', async () => {
  const c = makeClient(env);
  const used = () => { throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue."); };
  env.KEYS_DB.prepare = used;
  env.PROFILES_DB.prepare = used;
  for (const [method, path, body] of [['GET', '/api/profile/500'], ['POST', '/api/profile', { user_id: 500 }], ['GET', '/api/health']]) {
    const r = await c.call(method, path, body);
    assert.equal(r.status, 503, path + ' ' + JSON.stringify(r.data));
    assert.equal(r.data.error, 'daily_limit');
    assert.equal(r.data.limit, 'read');
    assert.equal(r.data.resets_at % 86400, 0);
    assert.match(r.data.message, /not maintenance/);
  }
});

test('2.4.0 a database that cannot be read for another reason does not claim that the admin does maintenance', async () => {
  const c = makeClient(env);
  env.KEYS_DB.prepare = () => { throw new Error('D1_ERROR: Network connection lost.'); };
  const r = await c.call('POST', '/api/profile', { user_id: 500 });
  assert.equal(r.status, 503, JSON.stringify(r.data));
  assert.equal(r.data.error, 'database_unavailable');
  assert.doesNotMatch(r.data.message, /maintenance/);
});
