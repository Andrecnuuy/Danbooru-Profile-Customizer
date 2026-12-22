import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MockDanbooru, URLS, makeClient, makeEnv, SRC } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.install();
});

async function adminKey() {
  const c = makeClient(env);
  const r = await c.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return danbooru.lastPasskey();
}

async function loggedInAdmin() {
  const key = await adminKey();
  const c = makeClient(env);
  const r = await c.admin('POST', 'login', { username: 'Andrecnuuy', passkey: key });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(c.cookie, /^dpc_admin=[0-9a-f]{64}$/);
  return c;
}

async function userWithProfile(id, profile) {
  const u = makeClient(env);
  await u.call('POST', '/api/passkey/request', { user_id: id });
  const key = danbooru.lastPasskey();
  const r = await u.call('POST', '/api/profile', { user_id: id, passkey: key, profile });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { u, key };
}

test('the admin page is served with a strict CSP and no data', async () => {
  const c = makeClient(env);
  const r = await c.call('GET', '/database');
  assert.equal(r.status, 200);
  const csp = r.res.headers.get('content-security-policy');
  const html = await r.res.text();
  const nonce = /script-src 'nonce-([^']+)'/.exec(csp)[1];
  assert.ok(html.includes(`nonce="${nonce}"`));
  assert.ok(!html.includes('__NONCE__'));
  assert.ok(!html.includes('1371593'), 'page holds no data');
});

test('login: only the admin account with the right passkey gets in', async () => {
  const key = await adminKey();
  const stranger = makeClient(env);

  // Not logged in: every admin endpoint is closed.
  for (const p of ['me', 'stats', 'profiles', 'history', 'passkeys']) {
    assert.equal((await stranger.admin('GET', p)).status, 401, p);
  }

  // Right passkey, but the wrong user name (another account's name).
  const other = makeClient(env);
  await other.call('POST', '/api/passkey/request', { user_id: 500 });
  const otherKey = danbooru.lastPasskey();
  const r1 = await stranger.admin('POST', 'login', { username: 'plain_member', passkey: otherKey });
  assert.equal(r1.status, 403, 'a valid passkey of a non-admin user is not enough');
  const r2 = await stranger.admin('POST', 'login', { username: 'andrecnuuy', passkey: otherKey });
  assert.equal(r2.status, 403, 'someone else\'s passkey does not work for the admin');
  const r3 = await stranger.admin('POST', 'login', { username: 'andrecnuuy', passkey: 'wrong-wrong-wrong-wrong' });
  assert.equal(r3.status, 403);
  const r4 = await stranger.admin('POST', 'login', { username: 'nobody_here', passkey: key });
  assert.equal(r4.status, 403);
  assert.equal(r1.data.message, r3.data.message, 'same message for every failure');
  assert.equal((await stranger.admin('GET', 'stats')).status, 401);

  const good = await stranger.admin('POST', 'login', { username: 'andrecnuuy', passkey: key });
  assert.equal(good.status, 200);
  assert.equal(good.data.user_id, 1371593);
  assert.equal((await stranger.admin('GET', 'me')).status, 200);
});

test('login attempts are rate limited', async () => {
  await adminKey();
  const c = makeClient(env);
  let last;
  for (let i = 0; i < 12; i++) last = await c.admin('POST', 'login', { username: 'andrecnuuy', passkey: 'wrong-wrong-wrong-wrong' });
  assert.equal(last.status, 429);
});

test('only the admin account can get a passkey from the login page', async () => {
  const c = makeClient(env);
  const r = await c.admin('POST', 'request-passkey', { username: 'plain_member' });
  assert.equal(r.status, 200, 'generic answer');
  assert.equal(danbooru.dmails.length, 0, 'but nothing was sent');
  await c.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  assert.equal(danbooru.dmails.length, 1);
  assert.equal(danbooru.dmails[0].to_id, 1371593);
});

test('state-changing admin calls need the admin header and a same-origin request', async () => {
  const admin = await loggedInAdmin();
  const noHeader = await admin.call('POST', '/database/api/test-dmail', {});
  assert.equal(noHeader.status, 403);
  const badOrigin = await admin.call('POST', '/database/api/test-dmail', {}, { 'x-dpc-admin': '1', origin: 'https://evil.example' });
  assert.equal(badOrigin.status, 403);
});

test('logout ends the session', async () => {
  const admin = await loggedInAdmin();
  const cookie = admin.cookie;
  assert.equal((await admin.admin('POST', 'logout', {})).status, 200);
  const again = makeClient(env);
  again.cookie = cookie;
  assert.equal((await again.admin('GET', 'me')).status, 401);
});

test('view, edit, disable and delete profiles', async () => {
  await userWithProfile(500, { bio: 'hello', pfp: URLS.pfp, pfp_src: SRC.pfp });
  const admin = await loggedInAdmin();

  const list = await admin.admin('GET', 'profiles');
  assert.equal(list.data.total, 1);
  assert.equal(list.data.rows[0].user_id, 500);
  assert.equal((await admin.admin('GET', 'profiles?q=plain')).data.total, 1);
  assert.equal((await admin.admin('GET', 'profiles?q=zzz')).data.total, 0);
  assert.equal((await admin.admin('GET', 'profiles?q=500')).data.total, 1);

  const one = await admin.admin('GET', 'profile/500');
  assert.equal(one.data.row.profile.bio, 'hello');
  assert.ok(one.data.passkey.created_at);

  // Admin edit may use media regardless of level.
  const edit = await admin.admin('PUT', 'profile/500', { profile: { bio: 'edited by admin', bgm: URLS.mp4 } });
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.profile.bio, 'edited by admin');
  const bad = await admin.admin('PUT', 'profile/500', { profile: { pfp: 'https://evil.example/x.png' } });
  assert.equal(bad.status, 422);

  const dis = await admin.admin('POST', 'profile/500/disable', { disabled: true });
  assert.equal(dis.data.disabled, true);
  const hidden = await makeClient(env).call('GET', '/api/profile/500');
  assert.equal(hidden.data.profile, null);
  assert.equal(hidden.data.disabled, true);
  await admin.admin('POST', 'profile/500/disable', { disabled: false });
  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.profile.bio, 'edited by admin');

  const del = await admin.admin('DELETE', 'profile/500');
  assert.equal(del.data.deleted, true);
  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.profile, null);
});

test('a disabled profile cannot be changed by its owner', async () => {
  const { u, key } = await userWithProfile(500, { bio: 'hello' });
  const admin = await loggedInAdmin();
  await admin.admin('POST', 'profile/500/disable', { disabled: true });
  const r = await u.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { bio: 'sneaky' } });
  assert.equal(r.status, 403);
});

test('history lists every change and can undo / restore them', async () => {
  const { u, key } = await userWithProfile(500, { bio: 'v1' });
  await u.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { bio: 'v2' } });
  await u.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { bio: 'vandalised', pfp: URLS.pfp, pfp_src: SRC.pfp } });
  const admin = await loggedInAdmin();

  const hist = await admin.admin('GET', 'history?user_id=500');
  assert.equal(hist.data.total, 3);
  const [h3, h2, h1] = hist.data.rows; // newest first
  assert.deepEqual(h3.fields.sort(), ['bio', 'pfp', 'pfp_src']);
  assert.equal(h3.before.bio, 'v2');
  assert.equal(h3.after.bio, 'vandalised');
  assert.equal(h1.action, 'create');

  // Undo the vandalism.
  const undo = await admin.admin('POST', `history/${h3.id}/revert`, { mode: 'undo' });
  assert.equal(undo.status, 200, JSON.stringify(undo.data));
  const now1 = (await makeClient(env).call('GET', '/api/profile/500')).data.profile;
  assert.equal(now1.bio, 'v2');
  assert.equal(now1.pfp, '');

  // Restore the very first version.
  await admin.admin('POST', `history/${h1.id}/revert`, { mode: 'restore' });
  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.profile.bio, 'v1');

  // The reverts are in the history too, made by the admin.
  const after = await admin.admin('GET', 'history?user_id=500');
  assert.equal(after.data.total, 5);
  assert.deepEqual(after.data.rows.slice(0, 2).map((r) => [r.actor, r.action]), [['admin', 'revert'], ['admin', 'revert']]);

  // Undoing the "create" entry removes the profile entirely; restoring brings it back.
  await admin.admin('POST', `history/${h1.id}/revert`, { mode: 'undo' });
  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.profile, null);
  await admin.admin('POST', `history/${h3.id}/revert`, { mode: 'restore' });
  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.profile.bio, 'vandalised');

  assert.equal((await admin.admin('POST', 'history/99999/revert', { mode: 'undo' })).status, 404);
});

test('passkeys list and reset, then the user can request a new one', async () => {
  const { u } = await userWithProfile(500, { bio: 'hello' });
  const admin = await loggedInAdmin();
  const list = await admin.admin('GET', 'passkeys');
  assert.ok(list.data.rows.some((k) => k.user_id === 500));
  assert.ok(!JSON.stringify(list.data).includes('hash'), 'hashes are never exposed');

  const before = danbooru.dmails.length;
  assert.equal((await u.call('POST', '/api/passkey/request', { user_id: 500 })).status, 409);
  assert.equal((await admin.admin('DELETE', 'passkey/500')).data.deleted, 1);
  assert.equal((await u.call('POST', '/api/passkey/request', { user_id: 500 })).status, 200);
  assert.equal(danbooru.dmails.length, before + 1);
});

test('test dmail button', async () => {
  const admin = await loggedInAdmin();
  const before = danbooru.dmails.length;
  const r = await admin.admin('POST', 'test-dmail', {});
  assert.equal(r.status, 200);
  assert.equal(r.data.to_id, 1371593);
  assert.equal(danbooru.dmails.length, before + 1);
  assert.equal(danbooru.dmails.at(-1).title, 'test dmail from the profile customizer server');
  assert.ok(!/passkey [a-z0-9]{5}-/.test(danbooru.dmails.at(-1).body), 'no passkey inside a test dmail');
  const byName = await admin.admin('POST', 'test-dmail', { to_name: 'big_contributor' });
  assert.equal(byName.data.to_id, 600);
  danbooru.failDmail = 403;
  assert.equal((await admin.admin('POST', 'test-dmail', {})).status, 502);
});

test('stats', async () => {
  await userWithProfile(500, { bio: 'hello' });
  const admin = await loggedInAdmin();
  const s = await admin.admin('GET', 'stats');
  assert.equal(s.data.profiles, 1);
  assert.equal(s.data.passkeys, 2); // admin + user 500
  assert.equal(s.data.history, 1);
});


test('2.2.2 admin page: new tab names, the retry buttons and the plain-words texts are in the page, and the page script still parses', async () => {
  const { adminHtml } = await import('../src/admin_page.js');
  const html = adminHtml('abc');
  for (const text of ["scan: 'Badge scan'", "census: 'Uploaders scan'", 'Count anyway', 'Try now', 'Start over', 'What it is doing', 'In plain words']) {
    assert.ok(html.includes(text), 'the page has: ' + text);
  }
  assert.ok(!html.includes("'Scan bot'"), 'the old tab name is gone');
  const m = html.match(/<script[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(m, 'there is a script');
  assert.doesNotThrow(() => new Function(m[1]));
});

test('2.3.0 admin page: the medal editor has its help text, the Preview button and the starter description, every icon goes through the image loader, and the page script parses', async () => {
  const { adminHtml } = await import('../src/admin_page.js');
  const html = adminHtml('abc');
  for (const text of ['These words can be used in the name, the description and the flavor text', "text: 'Preview'", 'Preview for a made-up person called', "STARTER = '{n}+ {unit} ({v})'"]) {
    assert.ok(html.includes(text), 'the page has: ' + text);
  }
  assert.equal((html.match(/h\('img'/g) || []).length, 1, 'one place makes pictures: cdnImg, with its fallback chain through the Worker (the medal and badge icons used to be plain pictures that Danbooru refused)');
  assert.ok(html.includes('function cdnImg('));
  // the page scripts must not contain anything that breaks the template string they live in
  const m = html.match(/<script[^>]*>([\s\S]*?)<\/script>/);
  assert.doesNotThrow(() => new Function(m[1]));
});

test('2.3.0 admin page: the rules editor has the "Added on top" box and sends it; Re-grade tells about the census step and the priority scan; the page script parses', async () => {
  const { adminHtml } = await import('../src/admin_page.js');
  const html = adminHtml('abc');
  for (const text of ["'Added on top'", 'plus: !!inputs[c].plus.checked', 'plus.checked = !!v.plus', 'places corrected on the spot', 'priority scan', 'the scan bot is OFF']) {
    assert.ok(html.includes(text), 'the page has: ' + text);
  }
  const m = html.match(/<script[^>]*>([\s\S]*?)<\/script>/);
  assert.doesNotThrow(() => new Function(m[1]));
});

test('every download link on the admin page works', async () => {
  const c = await loggedInAdmin();
  const { adminHtml } = await import('../src/admin_page.js');
  const links = [...adminHtml('abc').matchAll(/href: '([^']+)', download: ''/g)].map((m) => m[1]);
  assert.ok(links.length >= 2, 'the backup file and the full export');
  for (const link of links) assert.equal((await c.call('GET', link)).status, 200, link);
});

test('the Worker exports only its handlers (the local Cloudflare runtime refuses to start with anything else)', async () => {
  assert.deepEqual(Object.keys(await import('../src/index.js')), ['default']);
});
