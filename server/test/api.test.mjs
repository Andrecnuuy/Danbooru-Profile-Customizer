import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MockDanbooru, URLS, makeClient, makeEnv, SRC } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.install();
});

async function getPasskey(client, userId) {
  const r = await client.call('POST', '/api/passkey/request', { user_id: userId });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return danbooru.lastPasskey();
}

test('passkey request sends the dmail in the agreed format and stores only a hash', async () => {
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: 500 });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(danbooru.dmails.length, 1);
  const d = danbooru.dmails[0];
  assert.equal(d.to_id, 500);
  assert.equal(d.title, 'user customization passkey');
  const key = danbooru.lastPasskey();
  assert.ok(key, 'passkey found in dmail body');
  assert.equal(
    d.body,
    `Here are your user customization passkey ${key}, be sure to keep it in a safe place or you'll lose access to your profile customization\n\nIf you didn't request this, you can ignore this dmail`
  );
  const row = await env.KEYS_DB.prepare('SELECT * FROM passkeys WHERE user_id = 500').first();
  assert.ok(row);
  assert.ok(!JSON.stringify(row).includes(key.replace(/-/g, '')), 'plain passkey is not stored');
  assert.match(row.passkey_hash, /^[0-9a-f]{64}$/);
});

test('a second request for the same account is refused (lost passkey = lost access)', async () => {
  const c = makeClient(env);
  await getPasskey(c, 500);
  const again = await c.call('POST', '/api/passkey/request', { user_id: 500 });
  assert.equal(again.status, 409);
  assert.equal(again.data.error, 'passkey_exists');
  assert.equal(danbooru.dmails.length, 1);
});

test('passkey request: unknown user, bad id, dmail failure rolls back', async () => {
  const c = makeClient(env);
  assert.equal((await c.call('POST', '/api/passkey/request', { user_id: 999999 })).status, 404);
  assert.equal((await c.call('POST', '/api/passkey/request', { user_id: 'abc' })).status, 400);
  danbooru.failDmail = 429;
  const r = await c.call('POST', '/api/passkey/request', { user_id: 500 });
  assert.equal(r.status, 503);
  assert.equal(await env.KEYS_DB.prepare('SELECT 1 AS x FROM passkeys WHERE user_id = 500').first(), null, 'rolled back');
  danbooru.failDmail = null;
  assert.equal((await c.call('POST', '/api/passkey/request', { user_id: 500 })).status, 200, 'can retry afterwards');
  danbooru.down = true;
  assert.equal((await c.call('POST', '/api/passkey/request', { user_id: 600 })).status, 502);
});

test('passkey requests are rate limited per IP', async () => {
  const c = makeClient(env);
  let last;
  for (let i = 0; i < 7; i++) last = await c.call('POST', '/api/passkey/request', { user_id: 99990 + i });
  assert.equal(last.status, 429);
  assert.ok(last.res.headers.get('retry-after'));
});

test('passkey verification via /api/me, with tolerant formatting', async () => {
  const c = makeClient(env);
  const key = await getPasskey(c, 500);
  const ok = await c.call('POST', '/api/me', { user_id: 500, passkey: key.toUpperCase().replace(/-/g, ' ') });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.level, 20);
  assert.equal(ok.data.can_gif, false);
  assert.equal(ok.data.profile, null);
  const bad = await c.call('POST', '/api/me', { user_id: 500, passkey: 'aaaaa-bbbbb-ccccc-ddddd' });
  assert.equal(bad.status, 403);
  const other = await c.call('POST', '/api/me', { user_id: 600, passkey: key });
  assert.equal(other.status, 403, 'a passkey only works for its own user id');
});

test('repeated wrong passkeys get blocked', async () => {
  const c = makeClient(env);
  await getPasskey(c, 500);
  let last;
  for (let i = 0; i < 25; i++) last = await c.call('POST', '/api/me', { user_id: 500, passkey: 'wrong-wrong-wrong-wrong' });
  assert.equal(last.status, 429);
});

test('saving a profile: needs the passkey, validates, versions, writes history, serves publicly', async () => {
  const c = makeClient(env);
  const key = await getPasskey(c, 500);

  const noKey = await c.call('POST', '/api/profile', { user_id: 500, profile: { bio: 'hi' } });
  assert.equal(noKey.status, 401);
  const wrong = await c.call('POST', '/api/profile', { user_id: 500, passkey: 'nope-nope-nope-nope-x', profile: { bio: 'hi' } });
  assert.equal(wrong.status, 403);

  const body = {
    bio: 'Hello [b]world[/b]\n!post #35: a caption',
    pfp: URLS.pfp,
    pfp_src: SRC.pfp,
    banner_left: URLS.banner,
    banner_left_src: SRC.banner,
    highlights: [{ post_id: 35, text: 'my favourite' }],
  };
  const saved = await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: body });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.version, 1);
  assert.equal(saved.data.profile.bio, body.bio);
  assert.equal(saved.data.can_gif, false);

  // Someone else (no passkey) reads it.
  const reader = makeClient(env);
  const pub = await reader.call('GET', '/api/profile/500');
  assert.equal(pub.status, 200);
  assert.equal(pub.data.profile.pfp, URLS.pfp);
  assert.equal(pub.data.user_name, 'plain_member');
  assert.equal(pub.res.headers.get('access-control-allow-origin'), '*');

  // Update, then a no-op save.
  const upd = await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { ...body, bio: 'changed' } });
  assert.equal(upd.data.version, 2);
  const noop = await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { ...body, bio: 'changed' } });
  assert.equal(noop.data.changed, false);
  assert.equal(noop.data.version, 2);

  const hist = await env.PROFILES_DB.prepare('SELECT action, actor FROM history WHERE user_id = 500 ORDER BY id').all();
  assert.deepEqual(hist.results.map((h) => h.action), ['create', 'update']);

  // Nobody else can write to it with their own key.
  const k2 = await getPasskey(makeClient(env), 600);
  const hijack = await c.call('POST', '/api/profile', { user_id: 500, passkey: k2, profile: { bio: 'hacked' } });
  assert.equal(hijack.status, 403);
  assert.equal((await reader.call('GET', '/api/profile/500')).data.profile.bio, 'changed');
});

test('rejects bad links and too many embeds', async () => {
  const c = makeClient(env);
  const key = await getPasskey(c, 500);
  const r1 = await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { pfp: 'https://evil.example/a.png' } });
  assert.equal(r1.status, 422);
  assert.match(r1.data.message, /Danbooru direct link/);
  const r2 = await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { bio: '!post #1\n!post #2\n!post #3\n!post #4' } });
  assert.equal(r2.status, 422);
  assert.equal((await c.call('GET', '/api/profile/500')).data.profile, null, 'nothing was saved');
});

test('GIF and BGM need Contributor; Level refresh unlocks them after a promotion', async () => {
  const c = makeClient(env);
  const key = await getPasskey(c, 500);
  const withMedia = { pfp: URLS.gif, pfp_src: SRC.gif, bgm: URLS.mp4, bgm_src: SRC.mp4 };
  const denied = await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: withMedia });
  assert.equal(denied.status, 422);
  assert.equal(denied.data.errors.length, 2);

  // Save something so the profile exists with a cached Member level.
  assert.equal((await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { bio: 'x' } })).status, 200);

  // Promoted on Danbooru, but the cached level is still Member until a refresh.
  danbooru.add(500, 'plain_member', 35, 'Contributor');
  const stillDenied = await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: withMedia });
  assert.equal(stillDenied.status, 422, 'cache is still fresh');

  const refresh = await c.call('POST', '/api/level/refresh', { user_id: 500, passkey: key });
  assert.equal(refresh.status, 200);
  assert.equal(refresh.data.level_string, 'Contributor');
  assert.equal(refresh.data.can_bgm, true);

  const ok = await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: withMedia });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.can_gif, true);
  const pub = await makeClient(env).call('GET', '/api/profile/500');
  assert.equal(pub.data.can_bgm, true);
  assert.equal(pub.data.profile.bgm, URLS.mp4);
});

test('level refresh fails cleanly when Danbooru is unreachable', async () => {
  const c = makeClient(env);
  const key = await getPasskey(c, 500);
  danbooru.down = true;
  const r = await c.call('POST', '/api/level/refresh', { user_id: 500, passkey: key });
  assert.equal(r.status, 502);
});

test('deleting your own profile', async () => {
  const c = makeClient(env);
  const key = await getPasskey(c, 500);
  await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { bio: 'bye' } });
  const del = await c.call('POST', '/api/profile/delete', { user_id: 500, passkey: key });
  assert.equal(del.data.deleted, true);
  assert.equal((await c.call('GET', '/api/profile/500')).data.profile, null);
  const hist = await env.PROFILES_DB.prepare('SELECT action FROM history WHERE user_id = 500 ORDER BY id').all();
  assert.deepEqual(hist.results.map((h) => h.action), ['create', 'delete']);
});

test('CORS preflight and unknown routes', async () => {
  const c = makeClient(env);
  const pre = await c.call('OPTIONS', '/api/profile');
  assert.equal(pre.status, 204);
  assert.equal(pre.res.headers.get('access-control-allow-origin'), '*');
  assert.equal((await c.call('GET', '/api/nope')).status, 405);
  assert.equal((await c.call('GET', '/nope')).status, 404);
  assert.equal((await c.call('GET', '/api/health')).data.ok, true);
});

// ---- Danbooru's bot protection ("Just a moment...") ----

test('bot protection that lets requests through only when the API key is in the URL: the server adapts and the dmail is sent', async () => {
  danbooru.challenge = 'unless-api-key-in-url';
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: 500 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(danbooru.dmails.length, 1, 'exactly one dmail, even though earlier attempts were challenged');
  assert.equal(danbooru.dmails[0].to_id, 500);
});

test('bot protection that blocks everything: a clear error, no passkey stored, no dmail', async () => {
  danbooru.challenge = 'always';
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: 500 });
  assert.equal(r.status, 502);
  assert.match(r.data.message, /HTTP 403/);
  assert.equal(danbooru.dmails.length, 0);
  assert.equal(await env.KEYS_DB.prepare('SELECT * FROM passkeys WHERE user_id = 500').first(), null);
});

test('a real 403 from the Danbooru API (JSON) is not retried as if it were bot protection', async () => {
  const before = danbooru.calls.length;
  danbooru.failDmail = 403;
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: 500 });
  assert.equal(r.status, 502);
  const dmailCalls = danbooru.calls.slice(before).filter((x) => x.url.includes('/dmails.json'));
  assert.equal(dmailCalls.length, 1);
});

test('/api/health?deep=1 reports what Danbooru answers to an honest, anonymous request and never reveals the key', async () => {
  danbooru.challenge = 'unless-api-key-in-url';
  const c = makeClient(env);
  const r = await c.call('GET', '/api/health?deep=1');
  assert.equal(r.status, 200);
  const d = r.data.danbooru;
  assert.match(d.user_agent, /^DanbooruProfileCustomizer\/\d+\.\d+\.\d+; user #1371593$/);
  assert.ok(Object.keys(d.pages).some((k) => k.includes('safebooru.donmai.us')));
  assert.ok(Object.values(d.pages).some((v) => /^403/.test(String(v))), 'the bot-protection page is reported');
  assert.ok(!JSON.stringify(r.data).includes('secret-key'));
  assert.ok(danbooru.calls.every((x) => !x.auth), 'the public check sends no login');
});
