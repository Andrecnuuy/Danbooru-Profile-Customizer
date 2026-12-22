// Failed logins are counted per address only: strangers cannot lock out the person who has the right key.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient, makeEnv } from './helpers.mjs';

const SECRET = 'correct-horse-battery-staple-0123456789';
const MEMBER = 500;
let env;

beforeEach(() => {
  env = makeEnv({ VERIFY_MODE: 'manual', ADMIN_SECRET: SECRET });
  globalThis.fetch = async () => new Response('ok');
});

const me = (c, passkey) => c.call('POST', '/api/me', { user_id: MEMBER, passkey });
const siteLogin = (c, username, passkey) => c.admin('POST', 'login', { username, passkey });
const adminLogin = (c, secret) => siteLogin(c, 'The_Chaplain', secret);
const enter = (c, key) => c.call('POST', '/api/editor/enter', { key });

async function memberPasskey() {
  await makeClient(env).call('POST', '/api/passkey/request', { user_id: MEMBER });
  const r = await makeClient(env).call('POST', '/api/agent/issue', { user_id: MEMBER }, { authorization: 'Bearer ' + SECRET });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.passkey;
}

async function editorKey() {
  const ad = makeClient(env);
  assert.equal((await adminLogin(ad, SECRET)).status, 200);
  const r = await ad.admin('POST', 'editor-key', { action: 'refresh' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.key;
}

/** `tries` wrong logins from one address; every one of them must be a counted failure, not a refusal. */
async function failFrom(c, tries, attempt) {
  for (let i = 0; i < tries; i++) assert.equal((await attempt(c, 'wrong-wrong-wrong-wrong')).status, 403);
}

async function failFromFiveAddresses(triesEach, attempt) {
  for (let i = 0; i < 5; i++) await failFrom(makeClient(env), triesEach, attempt);
}

test('passkey: 30 failures from other addresses do not block the member', async () => {
  const passkey = await memberPasskey();
  await failFromFiveAddresses(6, me);
  const r = await me(makeClient(env), passkey);
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

test('passkey: an address is blocked after 20 failures of its own, even with the right passkey', async () => {
  const passkey = await memberPasskey();
  const c = makeClient(env);
  await failFrom(c, 20, me);
  assert.equal((await me(c, passkey)).status, 429);
});

test('/database login: 40 failures from other addresses block neither the admin nor a member', async () => {
  const passkey = await memberPasskey();
  await failFromFiveAddresses(8, adminLogin);
  const admin = await adminLogin(makeClient(env), SECRET);
  assert.equal(admin.status, 200, JSON.stringify(admin.data));
  const member = await siteLogin(makeClient(env), String(MEMBER), passkey);
  assert.equal(member.status, 200, JSON.stringify(member.data));
});

test('/database login: an address is blocked after 8 failures of its own, even with the right secret', async () => {
  const c = makeClient(env);
  await failFrom(c, 8, adminLogin);
  assert.equal((await adminLogin(c, SECRET)).status, 429);
});

test('editor key: 40 failures from other addresses do not block the right key', async () => {
  const key = await editorKey();
  await failFromFiveAddresses(8, enter);
  const r = await enter(makeClient(env), key);
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

test('editor key: an address is blocked after 8 failures of its own, even with the right key', async () => {
  const key = await editorKey();
  const c = makeClient(env);
  await failFrom(c, 8, enter);
  assert.equal((await enter(c, key)).status, 429);
});
