// Pictures on the /database site (2.1.0): the Worker route that fetches a picture for the page, and the "Check pictures" tool.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient, makeEnv, SRC, URLS } from './helpers.mjs';
import { SERVER_VERSION } from '../src/danbooru.js';

const USER_AGENT = new RegExp(`^DanbooruProfileCustomizer/${SERVER_VERSION.replaceAll('.', '\\.')}; user #1371593$`);

const SECRET = 'correct-horse-battery-staple-0123456789';
const GOOD = 'https://cdn.donmai.us/original/ab/cd/abcdef0123456789abcdef0123456789.png';
let env;
let upstream;
let asked;

beforeEach(() => {
  env = makeEnv({ VERIFY_MODE: 'manual', ADMIN_SECRET: SECRET });
  asked = [];
  upstream = () => new Response(new Uint8Array([137, 80, 78, 71, 1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png', 'cross-origin-resource-policy': 'same-site' } });
  globalThis.fetch = async (url, init) => {
    asked.push({ url: String(url), ua: init && init.headers && (init.headers['user-agent'] || init.headers['User-Agent']) });
    return upstream(String(url));
  };
});

async function adminClient() {
  const c = makeClient(env);
  assert.equal((await c.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET })).status, 200);
  return c;
}

test('the page may show pictures from Danbooru\'s image server and from itself, nothing else', async () => {
  const res = await makeClient(env).call('GET', '/database');
  const csp = res.res.headers.get('content-security-policy');
  assert.match(csp, /img-src 'self' https:\/\/\*\.donmai\.us data:/);
  assert.ok(!/img-src[^;]*https:(?!\/\/)/.test(csp), 'no blanket https:');
});

test('the Worker fetches a picture for somebody who is logged in, with its honest user agent', async () => {
  const c = await adminClient();
  const r = await c.admin('GET', 'img?u=' + encodeURIComponent(GOOD));
  assert.equal(r.status, 200);
  assert.equal(r.res.headers.get('content-type'), 'image/png');
  assert.equal(r.res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.res.headers.get('content-security-policy'), /sandbox/);
  assert.equal((await r.res.arrayBuffer()).byteLength, 7);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].url, GOOD);
  assert.match(asked[0].ua, USER_AGENT);
});

test('without a login there is no picture, and nothing is asked of Danbooru', async () => {
  const r = await makeClient(env).call('GET', '/database/api/img?u=' + encodeURIComponent(GOOD));
  assert.equal(r.status, 401);
  assert.equal(asked.length, 0);
});

test('only picture addresses on cdn.donmai.us are accepted', async () => {
  const c = await adminClient();
  for (const u of [
    'https://evil.example/original/ab/cd/abcdef0123456789abcdef0123456789.png',
    'https://cdn.donmai.us.evil.example/original/ab/cd/abcdef0123456789abcdef0123456789.png',
    'http://cdn.donmai.us/original/ab/cd/abcdef0123456789abcdef0123456789.png',
    'https://cdn.donmai.us/original/ab/cd/abcdef0123456789abcdef0123456789.html',
    'https://cdn.donmai.us/original/ab/cd/short.png',
    'https://cdn.donmai.us/../users/1',
    'https://danbooru.donmai.us/users/1371593',
    '',
  ]) {
    const r = await c.admin('GET', 'img?u=' + encodeURIComponent(u));
    assert.equal(r.status, 400, u);
  }
  assert.equal(asked.length, 0);
  // the other sizes and the sample files are fine
  for (const u of [
    'https://cdn.donmai.us/720x720/ab/cd/abcdef0123456789abcdef0123456789.webp',
    'https://cdn.donmai.us/360x360/ab/cd/abcdef0123456789abcdef0123456789.jpg',
    'https://cdn.donmai.us/sample/ab/cd/sample-abcdef0123456789abcdef0123456789.jpg',
  ]) assert.equal((await c.admin('GET', 'img?u=' + encodeURIComponent(u))).status, 200, u);
});

test('what is not a picture, or not found, is refused', async () => {
  const c = await adminClient();
  upstream = () => new Response('<html>blocked</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  assert.equal((await c.admin('GET', 'img?u=' + encodeURIComponent(GOOD))).status, 502);
  upstream = () => new Response('nope', { status: 403, headers: { 'content-type': 'image/png' } });
  assert.equal((await c.admin('GET', 'img?u=' + encodeURIComponent(GOOD))).status, 502);
  upstream = () => { throw new Error('connection refused'); };
  const r = await c.admin('GET', 'img?u=' + encodeURIComponent(GOOD));
  assert.equal(r.status, 502);
  assert.equal(r.data.error, 'unreachable');
});

test('"Check pictures": what the Worker gets, and the headers that decide whether a browser may show it', async () => {
  const c = await adminClient();
  // a profile with a picture: that one is the sample
  const key = await issueKey(c, 500);
  const saved = await makeClient(env).call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { bio: 'x', pfp: URLS.pfp, pfp_src: SRC.pfp } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const r = await c.admin('POST', 'image-check', {});
  assert.equal(r.status, 200);
  assert.equal(r.data.sample, URLS.pfp);
  assert.equal(r.data.worker.ok, true);
  assert.equal(r.data.worker.status, 200);
  assert.equal(r.data.worker.headers['cross-origin-resource-policy'], 'same-site');
  assert.equal(r.data.worker.headers['content-type'], 'image/png');
  assert.match(r.data.user_agent, /user #1371593/);

  upstream = () => new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain', 'cf-mitigated': 'challenge' } });
  const blocked = await c.admin('POST', 'image-check', {});
  assert.equal(blocked.data.worker.ok, false);
  assert.equal(blocked.data.worker.status, 403);
  assert.equal(blocked.data.worker.headers['cf-mitigated'], 'challenge');

  upstream = () => { throw new Error('boom'); };
  const down = await c.admin('POST', 'image-check', {});
  assert.equal(down.data.worker.ok, false);
  assert.match(down.data.worker.error, /could not open a connection/);
});

test('"Check pictures" is for the admin only, and falls back to the default picture when nobody has one', async () => {
  assert.equal((await makeClient(env).admin('POST', 'image-check', {})).status, 401);
  const c = await adminClient();
  const r = await c.admin('POST', 'image-check', {});
  assert.match(r.data.sample, /902c80730ace84ab81e87c1ff5c348c3\.png$/);
});

async function issueKey(admin, id) {
  const a = makeClient(env);
  await makeClient(env).call('POST', '/api/passkey/request', { user_id: id, user_name: 'person_' + id });
  const issued = await a.call('POST', '/api/agent/issue', { user_id: id }, { authorization: 'Bearer ' + SECRET });
  assert.equal(issued.status, 200, JSON.stringify(issued.data));
  await a.call('POST', '/api/agent/sent', { user_id: id }, { authorization: 'Bearer ' + SECRET });
  return issued.data.passkey;
}
