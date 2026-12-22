// Upgrade path: what the live Worker (1.4.0 schema, before the 2.0.0 update) has, run through the new code.
// The fixture was produced by the 1.4.0 Worker itself: a real backup, plus the plain passkeys of two members.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeEnv, makeClient, URLS, SRC } from './helpers.mjs';
import { encodeBackup } from '../src/backup.js';

const SECRET = 'correct-horse-battery-staple-0123456789';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/live-1.4.0.json', import.meta.url), 'utf8'));
let env;

beforeEach(() => {
  env = makeEnv({ VERIFY_MODE: 'manual', ADMIN_SECRET: SECRET });
  globalThis.fetch = async (url) => {
    throw new Error('the upgrade must not talk to Danbooru: ' + url);
  };
});

async function adminClient() {
  const admin = makeClient(env);
  assert.equal((await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET })).status, 200);
  return admin;
}

test('an old-format backup restores into the new Worker; old passkeys and old profiles keep working', async () => {
  const admin = await adminClient();
  // The old Worker's "download file" backup is plain JSON.
  const rest = await admin.admin('POST', 'restore', { text: JSON.stringify(fixture.backup), mode: 'replace' });
  assert.equal(rest.status, 200, JSON.stringify(rest.data));

  const c = makeClient(env);
  // Old passkeys still verify (same pepper, same hashing).
  const me = await c.call('POST', '/api/me', { user_id: 500, passkey: fixture.keys['500'] });
  assert.equal(me.status, 200, JSON.stringify(me.data));
  assert.equal(me.data.verified, true);
  assert.equal(me.data.profile.bio, fixture.profiles['500'].bio);
  assert.equal((await c.call('POST', '/api/me', { user_id: 500, passkey: fixture.keys['600'] })).status, 403, 'a passkey belongs to one member');

  // The public read still serves the old profiles, new optional fields simply absent or defaulted.
  const pub = await c.call('GET', '/api/profile/500');
  assert.equal(pub.status, 200);
  assert.equal(pub.data.profile.bio, fixture.profiles['500'].bio);
  assert.equal(pub.data.can_gif, false);
  const big = await c.call('GET', '/api/profile/600');
  assert.equal(big.data.can_gif, true);
  assert.equal(big.data.profile.layout, 'simple');
  assert.equal(big.data.profile.banner_ratio, '1:3');

  // A request that was still waiting in the old queue is still waiting.
  const queue = (await admin.admin('GET', 'requests')).data.rows;
  assert.ok(queue.some((r) => r.user_id === 700 && r.status === 'pending'));
  assert.ok(queue.some((r) => r.user_id === 500 && r.status === 'sent'));
});

test('the dmail form of the old backup (DPC1 parts) restores too', async () => {
  const admin = await adminClient();
  const b64 = await encodeBackup(fixture.backup);
  const half = Math.floor(b64.length / 2);
  const text = `part 2 of 2\nDPC1.2.2.${b64.slice(half)}\n\npart 1 of 2\nDPC1.1.2.${b64.slice(0, half)}\n`;
  const rest = await admin.admin('POST', 'restore', { text, mode: 'replace' });
  assert.equal(rest.status, 200, JSON.stringify(rest.data));
  assert.equal((await makeClient(env).call('POST', '/api/me', { user_id: 600, passkey: fixture.keys['600'] })).status, 200);
});

test('after the update a member with an old profile can save again (the old values are still valid)', async () => {
  const admin = await adminClient();
  await admin.admin('POST', 'restore', { text: JSON.stringify(fixture.backup), mode: 'replace' });
  const c = makeClient(env);
  const me = (await c.call('POST', '/api/me', { user_id: 500, passkey: fixture.keys['500'] })).data;
  // Send back exactly what the server gave (as the script does when someone changes one thing).
  const saved = await c.call('POST', '/api/profile', { user_id: 500, passkey: fixture.keys['500'], profile: { ...me.profile, bio: 'edited after the update' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.profile.bio, 'edited after the update');
  assert.equal(saved.data.version, me.version + 1);
});

test('a database that only has the two base .sql schemas gets every new table by itself', async () => {
  const c = makeClient(env);
  const names = (db) => db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  // Touch a few features that need the extra tables.
  assert.equal((await c.call('GET', '/api/status')).status, 200);
  await c.call('POST', '/api/passkey/request', { user_id: 5, user_name: 'newcomer' });
  const admin = await adminClient();
  assert.equal((await admin.admin('GET', 'auto')).status, 200);
  assert.equal((await admin.admin('GET', 'requests')).status, 200);
  const all = new Set([...names(env.KEYS_DB), ...names(env.PROFILES_DB)]);
  for (const t of ['passkeys', 'passkey_requests', 'grants', 'settings', 'profiles']) assert.ok(all.has(t), 'missing table ' + t);
});

test('automatic passkeys are OFF after the update; nothing contacts Danbooru; the agent flow is unchanged', async () => {
  const admin = await adminClient();
  const card = (await admin.admin('GET', 'auto')).data;
  assert.equal(card.on, false);
  assert.equal(card.tripped, null);
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: 800, user_name: 'someone new' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const agent = makeClient(env);
  const poll = await agent.call('POST', '/api/agent/poll', {}, { authorization: 'Bearer ' + SECRET });
  assert.equal(poll.status, 200);
  assert.ok(poll.data.pending.some((p) => p.user_id === 800), 'the agent still sees the request');
  const issued = await agent.call('POST', '/api/agent/issue', { user_id: 800 }, { authorization: 'Bearer ' + SECRET });
  assert.equal(issued.status, 200);
  assert.equal(issued.data.passkey.split('-').length, 4);
});

test('the new Worker can write a backup and read it straight back (round trip with the new tables)', async () => {
  const admin = await adminClient();
  await admin.admin('POST', 'restore', { text: JSON.stringify(fixture.backup), mode: 'replace' });
  const dl = await admin.admin('GET', 'backup/file');
  assert.equal(dl.status, 200);
  const text = await dl.res.text();
  const c = makeClient(env);
  for (const t of ['passkeys', 'passkey_requests', 'grants']) await env.KEYS_DB.prepare(`DELETE FROM ${t}`).run();
  await env.PROFILES_DB.prepare('DELETE FROM profiles').run();
  const back = await admin.admin('POST', 'restore', { text, mode: 'replace' });
  assert.equal(back.status, 200, JSON.stringify(back.data));
  assert.equal((await c.call('POST', '/api/me', { user_id: 600, passkey: fixture.keys['600'] })).status, 200);
});

test('a new direct-link picture needs the post it comes from (script 1.5.0+); unchanged old ones do not', async () => {
  const admin = await adminClient();
  await admin.admin('POST', 'restore', { text: JSON.stringify(fixture.backup), mode: 'replace' });
  const c = makeClient(env);
  const me = (await c.call('POST', '/api/me', { user_id: 500, passkey: fixture.keys['500'] })).data;
  const bad = await c.call('POST', '/api/profile', { user_id: 500, passkey: fixture.keys['500'], profile: { ...me.profile, banner_right: URLS.banner } });
  assert.notEqual(bad.status, 200, 'an old script (no post) is told to update');
  assert.match(JSON.stringify(bad.data), /1\.5\.0|Update the script/i);
  assert.ok(SRC.banner);
});
