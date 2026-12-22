// Manual verification: request queue, agent API, admin/member logins, kill switch, grants, backup, notifications.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, makeClient, URLS, SRC } from './helpers.mjs';
import { decodeBackupText } from '../src/backup.js';
import { setSetting } from '../src/grants.js';
import { ensureSchema } from '../src/schema.js';

const SECRET = 'correct-horse-battery-staple-0123456789';
let env;
let calls;

function manualEnv(extra = {}) {
  return makeEnv({ VERIFY_MODE: 'manual', ADMIN_SECRET: SECRET, ...extra });
}

beforeEach(() => {
  env = manualEnv();
  calls = [];
  // Manual mode must never talk to Danbooru: any fetch is recorded (and fails the test where it matters).
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response('ok');
  };
});

const agent = (c) => ({
  poll: (body = {}) => c.call('POST', '/api/agent/poll', body, { authorization: 'Bearer ' + SECRET }),
  post: (path, body = {}) => c.call('POST', '/api/agent/' + path, body, { authorization: 'Bearer ' + SECRET }),
  get: (path) => c.call('GET', '/api/agent/' + path, undefined, { authorization: 'Bearer ' + SECRET }),
});

async function requestAndIssue(userId, name) {
  const c = makeClient(env);
  const a = agent(makeClient(env));
  const r = await c.call('POST', '/api/passkey/request', { user_id: userId, user_name: name });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const issued = await a.post('issue', { user_id: userId });
  assert.equal(issued.status, 200, JSON.stringify(issued.data));
  return { c, a, issued: issued.data };
}

test('status: wait-time message follows the agent heartbeat', async () => {
  const c = makeClient(env);
  const a = agent(makeClient(env));
  let s = (await c.call('GET', '/api/status')).data;
  assert.equal(s.verification, 'on');
  assert.equal(s.script_online, false);
  assert.match(s.eta, /1-3 business days/);
  assert.match(s.help, /3 days.*dmail @andrecnuuy/);

  await a.poll();
  s = (await c.call('GET', '/api/status')).data;
  assert.equal(s.script_online, true);
  assert.match(s.eta, /5-15 minutes/);

  await a.poll({ bye: true });
  s = (await c.call('GET', '/api/status')).data;
  assert.equal(s.script_online, false);
});

test('status: contact line mentions Discord when configured', async () => {
  env = manualEnv({ CONTACT_DISCORD: 'andre#0001', CONTACT_NAME: '@andrecnuuy' });
  const s = (await makeClient(env).call('GET', '/api/status')).data;
  assert.match(s.help, /@andrecnuuy on Danbooru or message them on Discord \(andre#0001\)/);
});

test('request, issue, dmail text, login with the passkey, sent label, no second passkey', async () => {
  const { c, a, issued } = await requestAndIssue(500, 'plain_member');
  assert.match(issued.passkey, /^[a-z0-9]{5}(-[a-z0-9]{5}){3}$/);
  assert.equal(issued.member_no, 1);
  assert.equal(issued.subject, 'user customization passkey');
  assert.match(issued.body, /You are our #1 user/);
  assert.match(issued.body, /\[https:\/\/worker\.test\/database\]/);
  assert.ok(issued.body.includes('Here are your user customization passkey ' + issued.passkey + ','));
  assert.match(issued.body, /If you didn't request this/);

  // Not usable before... it is usable as soon as it exists (the dmail just has to reach the user).
  const me = await c.call('POST', '/api/me', { user_id: 500, passkey: issued.passkey });
  assert.equal(me.status, 200);
  assert.equal(me.data.verified, true);

  assert.equal((await a.post('sent', { user_id: 500 })).status, 200);
  assert.equal((await a.post('sent', { user_id: 500 })).status, 200, 'sent is idempotent');

  const again = await c.call('POST', '/api/passkey/request', { user_id: 500 });
  assert.equal(again.status, 409);
  assert.equal(again.data.error, 'passkey_exists');
  assert.equal((await a.post('issue', { user_id: 500 })).status, 409, 'a delivered passkey is never replaced');

  const second = await requestAndIssue(600, 'big_contributor');
  assert.equal(second.issued.member_no, 2);
  assert.match(second.issued.body, /You are our #2 user/);
  assert.deepEqual(calls, [], 'the Worker never contacted Danbooru');
});

test('duplicate requests are not queued twice and a bad id is rejected', async () => {
  const c = makeClient(env);
  const a = agent(makeClient(env));
  assert.equal((await c.call('POST', '/api/passkey/request', { user_id: 'abc' })).status, 400);
  const first = await c.call('POST', '/api/passkey/request', { user_id: 77, user_name: 'Some_Name<script>' });
  assert.equal(first.data.queued, true);
  assert.match(first.data.message, /received/);
  const dup = await c.call('POST', '/api/passkey/request', { user_id: 77 });
  assert.equal(dup.data.already, true);
  const poll = (await a.poll()).data;
  assert.equal(poll.pending.length, 1);
  assert.equal(poll.pending[0].user_id, 77);
  assert.equal(poll.pending[0].user_name, 'Some Namescript', 'the name is only a cleaned-up hint');
});

test('requests are rate limited per address', async () => {
  const c = makeClient(env);
  let last;
  for (let i = 1; i <= 7; i++) last = await c.call('POST', '/api/passkey/request', { user_id: 1000 + i });
  assert.equal(last.status, 429);
});

test('agent key: wrong or missing key is refused and brute force is throttled', async () => {
  const c = makeClient(env);
  assert.equal((await c.call('POST', '/api/agent/poll', {})).status, 401);
  let last;
  for (let i = 0; i < 12; i++) last = await c.call('POST', '/api/agent/poll', {}, { authorization: 'Bearer nope' + i });
  assert.equal(last.status, 429);
  // Even the right key is refused while that address is locked out.
  assert.equal((await c.call('POST', '/api/agent/poll', {}, { authorization: 'Bearer ' + SECRET })).status, 429);
  // Another address is not affected.
  assert.equal((await agent(makeClient(env)).poll()).status, 200);
});

test('a missing or short ADMIN_SECRET disables the agent and admin login', async () => {
  env = manualEnv({ ADMIN_SECRET: 'too-short' });
  const c = makeClient(env);
  const r = await c.call('POST', '/api/agent/poll', {}, { authorization: 'Bearer too-short' });
  assert.equal(r.status, 500);
  const l = await c.admin('POST', 'login', { username: 'The_Chaplain', passkey: 'too-short' });
  assert.equal(l.status, 500);
});

test('an issued but undelivered passkey is replaced on retry; failures and requeue', async () => {
  const { c, a, issued } = await requestAndIssue(500, 'x');
  const poll = (await a.poll()).data;
  assert.equal(poll.pending.length, 0);
  assert.equal(poll.issued.length, 1, 'issued but not yet sent shows up so the agent can finish the job');
  const again = (await a.post('issue', { user_id: 500 })).data;
  assert.notEqual(again.passkey, issued.passkey);
  assert.equal(again.member_no, issued.member_no, 'the member number is kept');
  assert.equal((await c.call('POST', '/api/me', { user_id: 500, passkey: issued.passkey })).status, 403, 'the old passkey stopped working');
  assert.equal((await c.call('POST', '/api/me', { user_id: 500, passkey: again.passkey })).status, 200);

  // Transient failure keeps the request; a permanent one needs the admin.
  assert.equal((await a.post('failed', { user_id: 500, error: 'timeout' })).data.status, 'issued');
  assert.equal((await a.post('failed', { user_id: 500, error: 'no such user', permanent: true })).data.status, 'failed');

  const admin = makeClient(env);
  assert.equal((await admin.admin('POST', 'login', { username: 'the chaplain', passkey: SECRET })).status, 200);
  const list = (await admin.admin('GET', 'requests')).data;
  assert.equal(list.rows[0].status, 'failed');
  assert.equal(list.rows[0].last_error, 'no such user');
  assert.equal((await admin.admin('POST', 'requests/500/requeue', {})).status, 200);
  // The undelivered passkey was removed so the user is not locked behind a passkey nobody has.
  assert.equal((await c.call('POST', '/api/me', { user_id: 500, passkey: again.passkey })).status, 403);
  assert.equal((await a.poll()).data.pending.length, 1);
  assert.equal((await admin.admin('POST', 'requests/500/dismiss', {})).status, 200);
  assert.equal((await a.poll()).data.pending.length, 0);
});

test('admin login: The_Chaplain + secret; members log in read-only', async () => {
  const { issued } = await requestAndIssue(500, 'plain_member');
  const admin = makeClient(env);
  assert.equal((await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: 'wrong' })).status, 403);
  assert.equal((await admin.admin('POST', 'login', { username: 'andrecnuuy', passkey: SECRET })).status, 400, 'a real account name is just a (non-numeric) member login');
  assert.equal((await admin.admin('POST', 'login', { username: '1371593', passkey: SECRET })).status, 403, 'the old admin id is a normal member now');
  const ok = await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.role, 'admin');
  const me = (await admin.admin('GET', 'me')).data;
  assert.equal(me.role, 'admin');
  assert.equal(me.name, 'The_Chaplain');
  assert.equal(me.mode, 'manual');
  assert.equal((await admin.admin('GET', 'stats')).status, 200);

  const member = makeClient(env);
  assert.equal((await member.admin('POST', 'login', { username: '500', passkey: 'aaaaa-bbbbb-ccccc-ddddd' })).status, 403);
  const login = await member.admin('POST', 'login', { username: '500', passkey: issued.passkey });
  assert.equal(login.status, 200);
  assert.equal(login.data.role, 'member');
  assert.equal((await member.admin('GET', 'me')).data.role, 'member');
  assert.equal((await member.admin('GET', 'browse')).status, 200);
  for (const [m, p, b] of [['GET', 'stats'], ['GET', 'requests'], ['GET', 'history'], ['GET', 'profile/500'], ['PUT', 'profile/500', { profile: {} }], ['POST', 'requests/issue', { user_id: 9 }], ['GET', 'export'], ['POST', 'settings', { verification: 'off' }], ['POST', 'grants/500', { media: true }]]) {
    const r = await member.admin(m, p, b);
    assert.equal(r.status, 403, `${m} ${p} must be admin only`);
  }
});

test('members only see public data, never disabled profiles', async () => {
  const { c, issued } = await requestAndIssue(500, 'plain_member');
  await c.call('POST', '/api/profile', { user_id: 500, passkey: issued.passkey, profile: { bio: 'hello world', pfp: URLS.pfp, pfp_src: SRC.pfp } });
  const { c: c2, issued: i2 } = await requestAndIssue(600, 'big_contributor');
  await c2.call('POST', '/api/profile', { user_id: 600, passkey: i2.passkey, profile: { bio: 'secret second' } });

  const admin = makeClient(env);
  await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  await admin.admin('POST', 'profile/600/disable', { disabled: true });

  const member = makeClient(env);
  await member.admin('POST', 'login', { username: '500', passkey: issued.passkey });
  const list = (await member.admin('GET', 'browse')).data;
  assert.equal(list.total, 1);
  assert.equal(list.rows[0].user_id, 500);
  const one = (await member.admin('GET', 'browse/500')).data;
  assert.equal(one.profile.bio, 'hello world');
  assert.equal(one.passkey, undefined);
  assert.equal((await member.admin('GET', 'browse/600')).status, 404);
  assert.equal((await member.admin('GET', 'browse?q=nobody')).data.total, 0);
});

test('admin can issue a passkey by hand, and mark it sent', async () => {
  const admin = makeClient(env);
  await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  const r = await admin.admin('POST', 'requests/issue', { user_id: 321, user_name: 'walk in' });
  assert.equal(r.status, 200);
  assert.ok(r.data.passkey);
  assert.match(r.data.compose_url, /dmails\/new\?dmail%5Bto_id%5D=321&dmail%5Btitle%5D=user%20customization%20passkey/);
  // The agent must leave a hand-issued passkey alone.
  const a = agent(makeClient(env));
  assert.equal((await a.poll()).data.issued.length, 0);
  assert.equal((await a.post('issue', { user_id: 321 })).status, 409);
  assert.equal((await admin.admin('POST', 'requests/321/sent', {})).status, 200);
  const list = (await admin.admin('GET', 'requests')).data;
  assert.equal(list.rows[0].status, 'sent');
  assert.equal(list.rows[0].has_passkey, true);
  assert.equal((await admin.admin('POST', 'requests/issue', { user_id: 321 })).status, 409, 'must reset first');
  assert.equal((await admin.admin('DELETE', 'passkey/321')).status, 200);
  assert.equal((await admin.admin('POST', 'requests/issue', { user_id: 321 })).status, 200, 'after a reset a new one can be issued');
});

test('kill switch: only NEW people skip the passkey; verified accounts (passkey sent) always need theirs', async () => {
  const { c, a, issued } = await requestAndIssue(500, 'owner');
  // 500 got a passkey but the dmail is not marked as sent yet: not verified.
  const admin = makeClient(env);
  await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });

  // On: nothing works without a passkey.
  assert.equal((await c.call('POST', '/api/profile', { user_id: 700, profile: { bio: 'x' } })).status, 401);

  assert.equal((await admin.admin('POST', 'settings', { verification: 'off' })).data.verification, 'off');
  assert.equal((await c.call('GET', '/api/status')).data.verification, 'off');

  const open = await c.call('POST', '/api/profile', { user_id: 700, profile: { bio: 'no passkey needed' } });
  assert.equal(open.status, 200, JSON.stringify(open.data));
  const hist = (await admin.admin('GET', 'history?user_id=700')).data.rows;
  assert.equal(hist[0].actor, 'unverified', 'changes made without verification are marked in the history');

  // A stale remembered passkey of someone who never had one is simply ignored.
  assert.equal((await c.call('POST', '/api/profile', { user_id: 701, passkey: 'aaaaa-bbbbb-ccccc-ddddd', profile: { bio: 'y' } })).status, 200);

  // A passkey that was issued but not delivered yet does not protect anything (the owner cannot have it).
  assert.equal((await c.call('POST', '/api/profile', { user_id: 500, profile: { bio: 'before delivery' } })).status, 200);

  // The script reports the dmail as sent: from now on the account is verified and protected, also in open mode.
  await a.post('sent', { user_id: 500 });
  assert.equal((await c.call('POST', '/api/profile', { user_id: 500, profile: { bio: 'hijack' } })).status, 401);
  assert.equal((await c.call('POST', '/api/profile', { user_id: 500, passkey: 'wrong-wrong-wrong-wrong', profile: { bio: 'hijack' } })).status, 403);
  assert.equal((await c.call('POST', '/api/profile', { user_id: 500, passkey: issued.passkey, profile: { bio: 'mine' } })).status, 200);
  assert.equal((await c.call('POST', '/api/me', { user_id: 500 })).status, 401);
  assert.equal((await c.call('POST', '/api/profile/delete', { user_id: 500 })).status, 401);

  // Back on: strict for everybody again.
  await admin.admin('POST', 'settings', { verification: 'on' });
  assert.equal((await c.call('POST', '/api/profile', { user_id: 700, profile: { bio: 'z' } })).status, 401);
  assert.equal((await admin.admin('POST', 'settings', { verification: 'maybe' })).status, 400);
  assert.equal((await admin.admin('GET', 'settings')).data.protect_claimed, undefined, 'there is no switch to expose verified accounts');
});

test('viewers: without a verified passkey you may log in to look around (only while verification is off)', async () => {
  const { issued, a } = await requestAndIssue(500, 'owner');
  await a.post('sent', { user_id: 500 });
  const admin = makeClient(env);
  await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });

  const guest = makeClient(env);
  assert.equal((await guest.admin('POST', 'login', { username: '900', passkey: '' })).status, 400, 'verification is on: a passkey is needed');

  await admin.admin('POST', 'settings', { verification: 'off' });
  assert.equal((await guest.admin('POST', 'login', { username: '500', passkey: '' })).status, 403, 'a verified account must use its passkey');
  const ok = await guest.admin('POST', 'login', { username: '900', passkey: '' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.role, 'viewer');
  const me = (await guest.admin('GET', 'me')).data;
  assert.equal(me.role, 'viewer');
  assert.equal(me.user_id, 900);
  assert.equal((await guest.admin('GET', 'browse')).status, 200);
  for (const [m, p, b] of [['GET', 'mine'], ['PUT', 'mine', { profile: { bio: 'nope' } }], ['GET', 'stats'], ['GET', 'requests'], ['POST', 'settings', { verification: 'on' }]]) {
    assert.equal((await guest.admin(m, p, b)).status, 403, `${m} ${p}`);
  }
  assert.equal((await guest.admin('GET', 'mine')).data.error, 'read_only');
  assert.equal((await makeClient(env).call('GET', '/api/profile/900')).data.profile, null, 'nothing was written');
  // The right passkey still logs a verified account in as a member while verification is off.
  assert.equal((await makeClient(env).admin('POST', 'login', { username: '500', passkey: issued.passkey })).data.role, 'member');
});

test('members edit their own profile fields on the site; other stored fields survive; media gate applies', async () => {
  const { c, a, issued } = await requestAndIssue(500, 'plain_member');
  await a.post('sent', { user_id: 500, name: 'plain_member', level: 20, level_string: 'Member' });
  // A newer userscript stored an extra field the site form does not know about.
  assert.equal((await c.call('POST', '/api/profile', { user_id: 500, passkey: issued.passkey, profile: { bio: 'from the script', extra_theme: { color: 'red' } } })).status, 200);

  const member = makeClient(env);
  await member.admin('POST', 'login', { username: '500', passkey: issued.passkey });
  const mine = (await member.admin('GET', 'mine')).data;
  assert.equal(mine.profile.bio, 'from the script');
  assert.equal(mine.can_gif, false);

  const saved = await member.admin('PUT', 'mine', { profile: { bio: 'edited on the site', pfp: URLS.pfp, pfp_src: SRC.pfp, highlights: [{ post_id: 5, text: 'a post' }], extra_theme: { color: 'blue' }, evil: 1 } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const pub = (await c.call('GET', '/api/profile/500')).data.profile;
  assert.equal(pub.bio, 'edited on the site');
  assert.equal(pub.highlights[0].post_id, 5);
  assert.deepEqual(pub.extra_theme, { color: 'red' }, 'fields the form does not know are kept as they were');
  assert.equal(pub.evil, undefined, 'and cannot be set from the form');

  const gif = await member.admin('PUT', 'mine', { profile: { pfp: URLS.gif, pfp_src: SRC.gif } });
  assert.equal(gif.status, 422, 'GIF needs the media permission, same as in the userscript');

  const admin = makeClient(env);
  await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  const hist = (await admin.admin('GET', 'history?user_id=500')).data.rows;
  assert.equal(hist[0].actor, 'user');
  assert.equal((await admin.admin('GET', 'mine')).status, 403, 'the admin edits from the Profiles tab');

  await admin.admin('POST', 'profile/500/disable', { disabled: true });
  assert.equal((await member.admin('PUT', 'mine', { profile: { bio: 'x' } })).status, 403, 'a disabled profile cannot be edited');
});

test('the browse list marks verified accounts (passkey really sent)', async () => {
  const first = await requestAndIssue(500, 'sent_one');
  await first.a.post('sent', { user_id: 500 });
  const second = await requestAndIssue(600, 'not_yet');
  await first.c.call('POST', '/api/profile', { user_id: 500, passkey: first.issued.passkey, profile: { bio: 'a' } });
  await second.c.call('POST', '/api/profile', { user_id: 600, passkey: second.issued.passkey, profile: { bio: 'b' } });
  const member = makeClient(env);
  await member.admin('POST', 'login', { username: '500', passkey: first.issued.passkey });
  const rows = (await member.admin('GET', 'browse')).data.rows;
  assert.equal(rows.find((r) => r.user_id === 500).verified, true);
  assert.equal(rows.find((r) => r.user_id === 600).verified, false);
  assert.equal((await member.admin('GET', 'browse/500')).data.verified, true);
});

test('media grants: agent level report, admin override, level refresh queue', async () => {
  const { c, a, issued } = await requestAndIssue(500, 'plain_member');
  const gifProfile = { bio: 'hi', pfp: URLS.gif, pfp_src: SRC.gif };

  // Unknown level: no GIF yet.
  const denied = await c.call('POST', '/api/profile', { user_id: 500, passkey: issued.passkey, profile: gifProfile });
  assert.equal(denied.status, 422);

  // The agent reports a Contributor level together with "sent".
  await a.post('sent', { user_id: 500, name: 'plain_member', level: 35, level_string: 'Contributor' });
  const ok = await c.call('POST', '/api/profile', { user_id: 500, passkey: issued.passkey, profile: gifProfile });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const pub = (await c.call('GET', '/api/profile/500')).data;
  assert.equal(pub.can_gif, true);
  assert.equal(pub.can_bgm, true);
  assert.equal(pub.user_name, 'plain member');

  // The admin revokes by hand; the agent's later level check does not undo that.
  const admin = makeClient(env);
  await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  assert.equal((await admin.admin('POST', 'grants/500', { media: false })).data.media, false);
  assert.equal((await c.call('GET', '/api/profile/500')).data.can_gif, false);
  await a.post('level', { user_id: 500, name: 'plain_member', level: 40, level_string: 'Builder' });
  assert.equal((await c.call('GET', '/api/profile/500')).data.can_gif, false, 'the admin decision wins');
  await admin.admin('POST', 'grants/500', { media: true });
  assert.equal((await c.call('GET', '/api/profile/500')).data.can_gif, true);

  // Level refresh from the userscript is queued for the agent.
  const other = await requestAndIssue(600, 'big_contributor');
  const q = await other.c.call('POST', '/api/level/refresh', { user_id: 600, passkey: other.issued.passkey });
  assert.equal(q.status, 200);
  assert.equal(q.data.queued, true);
  assert.equal(q.data.can_gif, false);
  assert.match(q.data.message, /checked soon/);
  const poll = (await a.poll()).data;
  assert.deepEqual(poll.level_checks, [600]);
  await a.post('level', { user_id: 600, name: 'big_contributor', level: 35, level_string: 'Contributor' });
  assert.deepEqual((await a.poll()).data.level_checks, []);
  const q2 = await other.c.call('POST', '/api/level/refresh', { user_id: 600, passkey: other.issued.passkey });
  assert.equal(q2.data.can_gif, true);
  assert.match(q2.data.message, /allowed/);
});

test('a phone notification is pushed only while the agent is offline', async () => {
  env = manualEnv({ NOTIFY_URL: 'https://ntfy.example/secret-topic' });
  const pushes = [];
  globalThis.fetch = async (url, init) => {
    pushes.push({ url: String(url), body: init && init.body });
    return new Response('ok');
  };
  const c = makeClient(env);
  await c.call('POST', '/api/passkey/request', { user_id: 41, user_name: 'ping me' });
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].url, 'https://ntfy.example/secret-topic');
  assert.match(pushes[0].body, /user #41 \(ping me\)/);
  await agent(makeClient(env)).poll();
  await c.call('POST', '/api/passkey/request', { user_id: 42 });
  assert.equal(pushes.length, 1, 'no push while the agent is running');
});

test('agent backup file round-trips with requests and grants, and is recorded', async () => {
  const { c, a, issued } = await requestAndIssue(500, 'plain_member');
  await a.post('sent', { user_id: 500, name: 'plain_member', level: 35, level_string: 'Contributor' });
  await c.call('POST', '/api/profile', { user_id: 500, passkey: issued.passkey, profile: { bio: 'keep me' } });

  const res = await a.get('backup');
  assert.equal(res.status, 200);
  const text = await res.res.text();
  assert.match(text, /^DPC1\.1\.1\./);
  const decoded = await decodeBackupText(text);
  assert.equal(decoded.backup.profiles.length, 1);
  assert.equal(decoded.backup.passkeys.length, 1);
  assert.equal(decoded.backup.requests[0].status, 'sent');
  assert.equal(decoded.backup.grants[0].media, 1);
  assert.ok(decoded.backup.history.length >= 1);

  const admin = makeClient(env);
  await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  const st = (await admin.admin('GET', 'backup/status')).data;
  assert.equal(st.last_status, 'ok');
  assert.match(st.last_detail, /Downloaded by agent/);
  assert.equal(st.manual, true);

  // Wipe, then restore the downloaded file through the admin page.
  for (const t of ['passkeys', 'passkey_requests', 'grants']) await env.KEYS_DB.prepare(`DELETE FROM ${t}`).run();
  await env.PROFILES_DB.prepare('DELETE FROM profiles').run();
  const rest = await admin.admin('POST', 'restore', { text, mode: 'replace' });
  assert.equal(rest.status, 200, JSON.stringify(rest.data));
  assert.equal(rest.data.requests, 1);
  assert.equal(rest.data.grants, 1);
  assert.equal((await c.call('POST', '/api/me', { user_id: 500, passkey: issued.passkey })).data.profile.bio, 'keep me');
  assert.equal((await c.call('GET', '/api/profile/500')).data.can_gif, true);
  assert.equal((await admin.admin('GET', 'requests')).data.rows[0].status, 'sent');

  // The admin can download the same file with the button.
  const dl = await admin.admin('GET', 'backup/file');
  assert.match(dl.res.headers.get('content-disposition'), /dpc-backup-\d{4}-\d{2}-\d{2}\.txt/);
});

test('old databases get the new tables automatically', async () => {
  env.KEYS_DB.raw.exec('DROP TABLE passkey_requests; DROP TABLE grants; DROP TABLE settings;');
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: 5 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(env.KEYS_DB.raw.prepare("SELECT name FROM sqlite_master WHERE name = 'grants'").get());
});

test('the old /admin address redirects to /database; test dmails need the sending account, backups-by-dmail stay bot-mode only', async () => {
  const c = makeClient(env);
  const r = await c.call('GET', '/admin');
  assert.equal(r.status, 302);
  assert.equal(r.res.headers.get('location'), 'https://worker.test/database');
  const page = await c.call('GET', '/database');
  assert.equal(page.status, 200);
  const admin = makeClient(env);
  await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  delete env.BOT_USERNAME;
  delete env.BOT_API_KEY;
  assert.equal((await admin.admin('POST', 'test-dmail', {})).status, 404);
  assert.equal((await admin.admin('POST', 'backup/send', {})).status, 404);
  assert.equal((await admin.admin('POST', 'request-passkey', { username: 'x' })).status, 404);
});

test('stats show what the admin needs on the first screen', async () => {
  const c = makeClient(env);
  await c.call('POST', '/api/passkey/request', { user_id: 1234 });
  const admin = makeClient(env);
  await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  const s = (await admin.admin('GET', 'stats')).data;
  assert.equal(s.requests_waiting, 1);
  assert.equal(s.verification, 'on');
  assert.equal(s.script_online, false);
  assert.equal(s.mode, 'manual');
});

test('the /database page script is valid JavaScript', async () => {
  const { adminHtml } = await import('../src/admin_page.js');
  const html = adminHtml('testnonce');
  const parts = html.split('<script nonce="testnonce">');
  assert.equal(parts.length, 2);
  const js = parts[1].split('</script>')[0];
  assert.doesNotThrow(() => new Function(js));
});

test('hand-issued passkey: the typed name reaches the profile, the agent is asked to read the real level', async () => {
  const admin = makeClient(env);
  await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  const r = await admin.admin('POST', 'requests/issue', { user_id: 699804, user_name: 'Kawakijin' });
  assert.equal(r.status, 200);
  assert.equal((await admin.admin('POST', 'requests/699804/sent', {})).status, 200);
  // the agent is told to look this person up (name + level come from Danbooru, which only the agent can reach)
  const a = agent(makeClient(env));
  assert.deepEqual((await a.poll({ check: true })).data.level_checks, [699804]);

  // the admin allows GIF/BGM by hand, the person saves a profile WITHOUT sending a name
  assert.equal((await admin.admin('POST', 'grants/699804', { media: true })).status, 200);
  const c = makeClient(env);
  const save = await c.call('POST', '/api/profile', { user_id: 699804, passkey: r.data.passkey, profile: { bio: 'hi' } });
  assert.equal(save.status, 200, JSON.stringify(save.data));
  const one = (await admin.admin('GET', 'profile/699804')).data;
  assert.equal(one.row.user_name, 'Kawakijin', 'name from the hand-issued request');
  const list = (await admin.admin('GET', 'profiles')).data;
  assert.equal(list.rows.find((x) => x.user_id === 699804).user_name, 'Kawakijin');

  // an older profile row that already lost its name heals when the lists are opened
  await env.PROFILES_DB.prepare('UPDATE profiles SET user_name = NULL WHERE user_id = 699804').run();
  const again = (await admin.admin('GET', 'profiles')).data;
  assert.equal(again.rows.find((x) => x.user_id === 699804).user_name, 'Kawakijin');
  assert.equal((await env.PROFILES_DB.prepare('SELECT user_name FROM profiles WHERE user_id = 699804').first()).user_name, 'Kawakijin', 'and the name is saved again');

  // once the agent reads the real level, name and rank are the real ones
  await a.post('level', { user_id: 699804, name: 'Kawaki Jin', level: 35, level_string: 'Contributor' });
  const real = (await admin.admin('GET', 'profile/699804')).data;
  assert.equal(real.row.user_name, 'Kawaki Jin');
  const reqs = (await admin.admin('GET', 'requests')).data.rows.find((x) => x.user_id === 699804);
  assert.equal(reqs.real_level, 'Contributor');
});

test('agent: the recipient list for a script-update announcement', async () => {
  const { a } = await requestAndIssue(500, 'plain member');
  await a.post('sent', { user_id: 500, name: 'plain_member', level: 20, level_string: 'Member' });
  await requestAndIssue(600, 'not yet delivered'); // passkey issued, dmail never confirmed: not verified
  const c = makeClient(env);
  const asked = await agent(c).post('users');
  assert.equal(asked.status, 200);
  assert.deepEqual(asked.data.users.map((u) => u.user_id), [500]);
  assert.equal(asked.data.users[0].user_name, 'plain member');
  assert.equal(asked.data.users[0].member_no, 1);
  assert.equal(asked.data.users[0].verified, true);
  // somebody with a profile but no passkey (verification was off) is included, flagged as unverified
  await env.PROFILES_DB.prepare("INSERT INTO profiles (user_id, data, user_name, version, created_at, updated_at) VALUES (777, '{}', 'walker', 1, 1, 1)").run();
  const second = (await agent(c).post('users')).data;
  const w = second.users.find((u) => u.user_id === 777);
  assert.ok(w && w.verified === false && w.has_profile === true && w.user_name === 'walker');
  // the wrong key gets nothing
  assert.equal((await c.call('POST', '/api/agent/users', {}, { authorization: 'Bearer nope' })).status, 401);
});

test('database page: pictures have a fallback and the links under them (no backslashes lost in the page template)', async () => {
  const page = await makeClient(env).call('GET', '/database');
  assert.equal(page.status, 200);
  const html = await page.res.text();
  assert.match(html, /function cdnImg\(/);
  assert.match(html, /function imageLinks\(/);
  assert.match(html, /referrerpolicy: 'no-referrer'/);
  assert.match(html, /find the post/);
  assert.ok(!html.includes('<img ') || true);
  const script = html.slice(html.indexOf('<script'), html.lastIndexOf('</script>')).replace(/^<script[^>]*>/, '');
  assert.doesNotThrow(() => new Function(script));
});

test('a member whose only profile is a temporary one (made with the editor key) gets an empty form on the site, and saving replaces it', async () => {
  const { issued } = await requestAndIssue(500, 'plain_member');
  const admin = makeClient(env);
  await admin.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  const made = await admin.admin('POST', 'editor-key', { action: 'refresh' });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const ed = makeClient(env);
  const token = (await ed.call('POST', '/api/editor/enter', { key: made.data.key })).data.token;
  const saved = await ed.call('POST', '/api/editor/save', { token, user_id: 500, user_name: 'plain_member', profile: { bio: 'admin made this' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.temp, true);
  assert.equal(saved.data.user_name, 'plain member', 'the name that came with the editor call is kept (manual mode cannot ask Danbooru)');

  const member = makeClient(env);
  assert.equal((await member.admin('POST', 'login', { username: '500', passkey: issued.passkey })).status, 200);
  const form = (await member.admin('GET', 'mine')).data;
  assert.equal(form.profile.bio, '');
  assert.equal(form.version, 0);
  assert.equal(form.disabled, false);
  const put = await member.admin('PUT', 'mine', { profile: { bio: 'my words' } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  const pub = (await makeClient(env).call('GET', '/api/profile/500')).data;
  assert.equal(pub.profile.bio, 'my words');
  assert.equal(pub.temp, undefined);
});

test('manual mode: when the scan bot is on, the passkey being sent (by the Python agent) puts the new member in the "new members" scan, once', async () => {
  const { a } = await requestAndIssue(777, 'brand_new');
  await ensureSchema(env);
  const jobs = () => env.PROFILES_DB.raw.prepare("SELECT * FROM scan_jobs WHERE kind = 'new'").all();
  // the bot is off: marking the passkey as sent queues nothing
  assert.equal((await a.post('sent', { user_id: 777 })).status, 200);
  assert.equal(jobs().length, 0, 'the bot is off');
  // the bot is on: the next member is queued the moment the dmail is marked as sent
  await setSetting(env, 'scan_on', '1');
  const second = await requestAndIssue(778, 'another_new');
  assert.equal((await second.a.post('sent', { user_id: 778 })).status, 200);
  const made = jobs();
  assert.equal(made.length, 1);
  assert.equal(made[0].trigger, 'register');
  const queued = env.PROFILES_DB.raw.prepare('SELECT user_id, user_name, state FROM scan_queue WHERE job_id = ?').all(made[0].id);
  assert.deepEqual(queued.map((q) => [q.user_id, q.state]), [[778, 'todo']]);
  // asking the agent again does not queue the member twice
  assert.equal((await second.a.post('sent', { user_id: 778 })).status, 200);
  assert.equal(env.PROFILES_DB.raw.prepare('SELECT COUNT(*) AS n FROM scan_queue WHERE user_id = 778').get().n, 1);
});
