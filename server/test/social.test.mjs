// Name styles, friends, profile comments, reports and edit pauses (script 1.9.0).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, restoreBackup } from '../src/backup.js';
import { validateNameCss } from '../src/namestyle.js';
import { ensureSchema } from '../src/schema.js';
import { validateProfile } from '../src/validate.js';
import { MockDanbooru, SRC, URLS, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.add(700, 'third_member', 20, 'Member');
  danbooru.add(800, 'fourth_member', 20, 'Member');
  danbooru.install();
});

const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);
const rows = (q, ...a) => env.PROFILES_DB.raw.prepare(q).all(...a).map((r) => ({ ...r }));

/** A person with a passkey and a profile (a picture too, so lists can show it). */
async function person(id, profile = { bio: 'hello ' + id }) {
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const key = danbooru.lastPasskey();
  if (profile) {
    const s = await c.call('POST', '/api/profile', { user_id: id, passkey: key, profile });
    assert.equal(s.status, 200, JSON.stringify(s.data));
  }
  const call = (path, body = {}) => c.call('POST', '/api/social/' + path, { user_id: id, passkey: key, ...body });
  return { c, id, key, call, save: (p) => c.call('POST', '/api/profile', { user_id: id, passkey: key, profile: p }), me: () => c.call('POST', '/api/me', { user_id: id, passkey: key }) };
}

async function admin() {
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return ad;
}

const reader = () => makeClient(env);
const names = (ids, extra = '') => reader().call('GET', `/api/names?ids=${ids.join(',')}${extra}`);

// ------------------------------------------------------------------ name styles: validation

test('name style: gradient and a plain custom look are accepted and normalized', () => {
  const ok = validateNameCss({
    base: { color: '#ff66aa', 'font-weight': 'BOLD', 'text-shadow': '0 0 4px #f0f' },
    before: { content: '(^_^) ', color: 'hotpink' },
    after: { content: ' <3', 'font-size': '0.8em' },
  });
  assert.equal(ok.error, undefined, ok.error);
  assert.equal(ok.css.base['font-weight'], 'bold');
  assert.equal(ok.css.before.content, '(^_^) ');
});

test('name style: only harmless properties and value shapes get through', () => {
  const bad = [
    { base: { color: 'url(https://evil.example/x.png)' } },
    { base: { 'background-image': 'url(https://evil.example/x.png)' } },
    { base: { 'background-image': 'linear-gradient(red, blue), url(x)' } },
    { base: { position: 'fixed' } },
    { base: { display: 'none' } },
    { base: { color: 'red !important' } },
    { base: { 'font-size': '999px' } },
    { base: { color: 'red; } body { display:none' } },
    { base: { 'font-family': 'a;b' } },
    { base: { 'text-shadow': '0 0 99px red' } },
    { before: { color: 'red' } }, // text around needs its content
    { before: { content: 'x'.repeat(40) } },
    { before: { content: 'a"b' } },
    { before: { content: 'a\\b' } },
    { before: { content: 'a\nb' } },
    { middle: { color: 'red' } },
    { base: ['color'] },
    {},
    null,
    'color: red',
  ];
  for (const input of bad) assert.ok(validateNameCss(input).error, 'should be refused: ' + JSON.stringify(input));
});

test('name style: a property that only exists on every object is not a way in', () => {
  for (const key of ['constructor', 'Constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
    for (const part of ['base', 'before', 'after']) {
      const input = JSON.parse(`{"${part}": {"content": "x", "color": "red", "${key}": "x} body{display:none"}}`);
      const r = validateNameCss(input);
      assert.ok(r.error, `${part}.${key} should be refused: ${JSON.stringify(r)}`);
    }
  }
});

test('name style: a stored style that does not pass the check is not sent to anybody', async () => {
  await person(500, { name_style: 'custom', name_css: { base: { color: 'red' } } });
  const bad = { bio: 'x', name_style: 'custom', name_css: { base: { color: 'red', constructor: 'x} body{display:none' } } };
  sql('UPDATE profiles SET data = ? WHERE user_id = 500', JSON.stringify(bad));
  const list = await names([500]);
  assert.equal(list.data.names[500], undefined);
  const page = await reader().call('GET', '/api/profile/500');
  assert.equal(page.data.profile.bio, 'x');
  assert.equal(page.data.profile.name_css, undefined);
  assert.equal(page.data.profile.name_style, undefined);
});

test('name style: too much text is refused', () => {
  const css = { base: { 'font-family': 'Arial', color: 'red' }, before: { content: '*'.repeat(16), 'font-family': 'Arial' }, after: { content: '*'.repeat(16) } };
  assert.equal(validateNameCss(css).error, undefined);
  const long = { base: { 'background-image': 'linear-gradient(' + Array.from({ length: 80 }, (_, i) => `#${String(100 + i)}`).join(', ') + ')' } };
  assert.ok(validateNameCss(long).error);
});

test('name style travels with the profile: gradient, custom, default (absent), and a wrong one is refused', () => {
  const fine = (p) => validateProfile(p, { canMedia: false, existing: null, assets: new Map() });
  assert.equal(fine({ name_style: 'gradient' }).profile.name_style, 'gradient');
  const custom = fine({ name_style: 'custom', name_css: { base: { color: '#abc' } } });
  assert.deepEqual(custom.profile.name_css, { base: { color: '#abc' } });
  const none = fine({ bio: 'x' });
  assert.equal(none.profile.name_style, undefined);
  assert.equal(fine({ name_style: 'rainbow' }).profile.name_style, undefined, 'an unknown style falls back to Default');
  assert.equal(fine({ name_style: 'custom' }).ok, false, 'custom needs its rules');
  assert.equal(fine({ name_style: 'custom', name_css: { base: { position: 'fixed' } } }).ok, false);
  // The rules without the custom style are not kept.
  assert.equal(fine({ name_style: 'gradient', name_css: { base: { color: 'red' } } }).profile.name_css, undefined);
});

// ------------------------------------------------------------------ names lookup

test('names lookup lists explicit styles only (default names are not listed)', async () => {
  const a = await person(500, { name_style: 'gradient' });
  const b = await person(600, { name_style: 'custom', name_css: { base: { color: '#ff0000' }, after: { content: '!' } } });
  await person(700, { bio: 'default look' });
  const r = await names([500, 600, 700, 800]);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.names[500], { style: 'gradient' });
  assert.equal(r.data.names[600].style, 'custom');
  assert.equal(r.data.names[600].css.after.content, '!');
  assert.equal(r.data.names[700], undefined);
  assert.equal(r.data.names[800], undefined);
  assert.ok(a && b);
});

test('names lookup: pictures only when asked, disabled and temporary profiles are left out, big asks are refused', async () => {
  await person(500, { name_style: 'gradient', pfp: URLS.pfp, pfp_src: SRC.pfp });
  const plain = await names([500]);
  assert.equal(plain.data.names[500].pfp, undefined);
  const withPfp = await names([500], '&pfp=1');
  assert.equal(withPfp.data.names[500].pfp, URLS.pfp);

  const ad = await admin();
  assert.equal((await ad.admin('POST', 'profile/500/disable', { disabled: true })).status, 200);
  assert.deepEqual((await names([500], '&pfp=1')).data.names, {});
  await ad.admin('POST', 'profile/500/disable', { disabled: false });
  assert.equal((await names([500])).data.names[500].style, 'gradient');

  sql('INSERT INTO profile_temp (user_id, created_at) VALUES (500, 1)');
  assert.deepEqual((await names([500])).data.names, {}, 'a temporary profile has no style');

  const many = Array.from({ length: 81 }, (_, i) => i + 1);
  assert.equal((await names(many)).status, 422);
  assert.deepEqual((await names([])).data.names, {});
  assert.deepEqual((await reader().call('GET', '/api/names?ids=abc,-4,0')).data.names, {});
});

// ------------------------------------------------------------------ friends

test('friends: request, accept, both see each other; the list is private until its owner opens it', async () => {
  const a = await person(500);
  const b = await person(600);
  assert.equal((await a.call('relation', { other: 600 })).data.state, 'none');
  assert.equal((await a.call('friend', { other: 600, action: 'request' })).data.state, 'sent');
  assert.equal((await a.call('friend', { other: 600, action: 'request' })).data.state, 'sent', 'asking twice changes nothing');
  assert.equal((await a.call('relation', { other: 600 })).data.state, 'sent');
  assert.equal((await b.call('relation', { other: 500 })).data.state, 'incoming');

  const inbox = (await b.call('friends')).data;
  assert.equal(inbox.incoming.length, 1);
  assert.equal(inbox.incoming[0].id, 500);
  assert.equal((await a.call('friends')).data.outgoing[0].id, 600);

  assert.equal((await b.call('friend', { other: 500, action: 'accept' })).data.state, 'friends');
  assert.equal((await a.call('relation', { other: 600 })).data.state, 'friends');
  assert.equal((await a.call('friends')).data.friends[0].id, 600);
  assert.equal((await b.call('friends')).data.friends[0].id, 500);
  assert.equal((await a.call('friends')).data.outgoing.length, 0);

  // Private by default: the public sees only how many.
  const pub = await reader().call('GET', '/api/friends/500');
  assert.equal(pub.data.count, 1);
  assert.equal(pub.data.friends_public, false);
  assert.equal(pub.data.friends, undefined);
  assert.equal((await a.call('settings', { friends_public: true })).data.settings.friends_public, true);
  const open = await reader().call('GET', '/api/friends/500');
  assert.equal(open.data.friends[0].id, 600);
  assert.equal(open.data.friends[0].name, 'big_contributor');
  assert.equal((await reader().call('GET', '/api/friends/600')).data.friends, undefined, 'the other list is still private');
});

test('friends: reject, cancel, remove, and asking each other at once makes them friends', async () => {
  const a = await person(500);
  const b = await person(600);
  const c = await person(700);

  await a.call('friend', { other: 600, action: 'request' });
  assert.equal((await b.call('friend', { other: 500, action: 'reject' })).data.state, 'none');
  assert.equal((await a.call('relation', { other: 600 })).data.state, 'none');

  await a.call('friend', { other: 700, action: 'request' });
  assert.equal((await a.call('friend', { other: 700, action: 'cancel' })).data.state, 'none');
  assert.equal((await c.call('friends')).data.incoming.length, 0);

  await a.call('friend', { other: 600, action: 'request' });
  const both = await b.call('friend', { other: 500, action: 'request' });
  assert.equal(both.data.state, 'friends', 'a request to somebody who already asked is an accept');
  assert.equal(rows('SELECT * FROM friend_requests').length, 0);
  assert.equal(rows('SELECT * FROM friends').length, 1);

  assert.equal((await b.call('friend', { other: 500, action: 'remove' })).data.state, 'none');
  assert.equal(rows('SELECT * FROM friends').length, 0);
  assert.equal((await b.call('friend', { other: 500, action: 'accept' })).status, 404, 'nothing to accept any more');
});

test('friends: only people who use the script can be asked, never yourself, and every call needs the passkey', async () => {
  const a = await person(500);
  assert.equal((await a.call('friend', { other: 800, action: 'request' })).status, 404, 'no profile and no passkey');
  assert.equal((await a.call('friend', { other: 500, action: 'request' })).status, 422);
  assert.equal((await a.call('friend', { other: 600, action: 'dance' })).status, 422);
  assert.equal((await a.call('friend', { action: 'request' })).status, 422);

  // Somebody with a passkey but no profile can be asked.
  await person(700, null);
  assert.equal((await a.call('friend', { other: 700, action: 'request' })).data.state, 'sent');

  const c = makeClient(env);
  for (const path of ['friends', 'relation', 'friend', 'settings', 'comment', 'comment/delete', 'report']) {
    const r = await c.call('POST', '/api/social/' + path, { user_id: 500, other: 600, action: 'request' });
    assert.equal(r.status, 401, path + ' needs a passkey');
  }
  const wrong = await c.call('POST', '/api/social/friends', { user_id: 500, passkey: 'aaaaa-bbbbb-ccccc-ddddd' });
  assert.equal(wrong.status, 403);
});

test('friends: a temporary profile cannot be asked; a person with a disabled profile cannot be either', async () => {
  const a = await person(500);
  await person(600);
  sql('INSERT OR REPLACE INTO profile_temp (user_id, created_at) VALUES (600, 1)');
  await env.KEYS_DB.raw.prepare('DELETE FROM passkeys WHERE user_id = 600').run();
  assert.equal((await a.call('friend', { other: 600, action: 'request' })).status, 404);
});

test('friends: limits on how many requests wait', async () => {
  const a = await person(500);
  for (let i = 0; i < 50; i++) sql('INSERT INTO friend_requests (from_id, to_id, from_name, created_at) VALUES (?, ?, NULL, 1)', 500, 10000 + i);
  await person(600);
  const r = await a.call('friend', { other: 600, action: 'request' });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'too_many_requests');
});

// ------------------------------------------------------------------ comments

test('comments: write, read newest first, ten per page', async () => {
  const owner = await person(500);
  const guest = await person(600);
  for (let i = 1; i <= 23; i++) {
    sql('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (500, 600, ?, ?, ?)', 'big_contributor', 'comment ' + i, 1000 + i);
  }
  const first = (await reader().call('GET', '/api/comments/500')).data;
  assert.equal(first.total, 23);
  assert.equal(first.pages, 3);
  assert.equal(first.comments.length, 10);
  assert.equal(first.comments[0].body, 'comment 23');
  assert.equal(first.comments[0].author_name, 'big_contributor');
  const last = (await reader().call('GET', '/api/comments/500?page=3')).data;
  assert.equal(last.comments.length, 3);
  assert.equal(last.comments[2].body, 'comment 1');
  assert.equal((await reader().call('GET', '/api/comments/500?page=99')).data.comments.length, 0);

  const posted = await guest.call('comment', { profile_id: 500, body: '  nice profile!  ' });
  assert.equal(posted.status, 200, JSON.stringify(posted.data));
  assert.equal(posted.data.total, 24);
  const again = (await reader().call('GET', '/api/comments/500')).data;
  assert.equal(again.comments[0].body, 'nice profile!');
  assert.ok(owner);
});

test('comments: text rules, duplicates, people without a profile', async () => {
  const a = await person(500);
  const b = await person(600);
  assert.equal((await b.call('comment', { profile_id: 500, body: '   ' })).status, 422);
  assert.equal((await b.call('comment', { profile_id: 500, body: 'x'.repeat(501) })).data.error, 'too_long');
  assert.equal((await b.call('comment', { profile_id: 500, body: Array(10).fill('line').join('\n') })).data.error, 'too_many_lines');
  assert.equal((await b.call('comment', { profile_id: 500, body: 'x'.repeat(500) })).status, 200);
  assert.equal((await b.call('comment', { profile_id: 500, body: 'x'.repeat(500) })).data.error, 'duplicate');
  assert.equal((await b.call('comment', { profile_id: 999, body: 'hi' })).status, 404);
  assert.equal((await b.call('comment', { body: 'hi' })).status, 422);
  // Control characters are dropped, not stored.
  assert.equal((await b.call('comment', { profile_id: 500, body: 'a\u0000b\u0007c' })).status, 200);
  assert.equal((await reader().call('GET', '/api/comments/500')).data.comments[0].body, 'abc');
  assert.ok(a);
});

test('comments: the author and the owner can delete, nobody else; the owner can switch them off', async () => {
  const owner = await person(500);
  const author = await person(600);
  const other = await person(700);
  const id = (await author.call('comment', { profile_id: 500, body: 'first' })).data.id;
  assert.ok(id);
  assert.equal((await other.call('comment/delete', { id })).status, 403);
  assert.equal((await author.call('comment/delete', { id })).data.deleted, true);

  const id2 = (await author.call('comment', { profile_id: 500, body: 'second' })).data.id;
  assert.equal((await owner.call('comment/delete', { id: id2 })).data.deleted, true);
  assert.equal((await owner.call('comment/delete', { id: id2 })).data.deleted, false, 'already gone');

  assert.equal((await owner.call('settings', { comments_on: false })).data.settings.comments_on, false);
  assert.equal((await reader().call('GET', '/api/comments/500')).data.comments_on, false);
  const off = await author.call('comment', { profile_id: 500, body: 'still here?' });
  assert.equal(off.status, 403);
  assert.equal(off.data.error, 'comments_off');
  assert.equal((await owner.call('comment', { profile_id: 500, body: 'my own note' })).status, 200, 'the owner may still write on their own page');
});

test('comments: not on a temporary or a disabled profile; slow down after many', async () => {
  const b = await person(600);
  await person(500);
  sql('INSERT INTO profile_temp (user_id, created_at) VALUES (500, 1)');
  assert.equal((await b.call('comment', { profile_id: 500, body: 'hi' })).status, 404);
  sql('DELETE FROM profile_temp');
  sql('UPDATE profiles SET disabled = 1 WHERE user_id = 500');
  assert.equal((await b.call('comment', { profile_id: 500, body: 'hi' })).status, 404);
  sql('UPDATE profiles SET disabled = 0 WHERE user_id = 500');
  let last;
  for (let i = 0; i < 8; i++) last = await b.call('comment', { profile_id: 500, body: 'spam ' + i });
  assert.equal(last.status, 429);
});

// ------------------------------------------------------------------ reports and edit pauses

test('reports: valid ones are stored, wrong ones refused, repeats refused, a limit per day', async () => {
  const reporter = await person(500);
  await person(600, { bio: 'x', pfp: URLS.pfp, pfp_src: SRC.pfp });
  const good = await reporter.call('report', { target: 600, element: 'pfp', problem: 'rating', src: 'post:101', note: 'it is explicit' });
  assert.equal(good.status, 200, JSON.stringify(good.data));
  const stored = rows('SELECT * FROM profile_reports')[0];
  assert.equal(stored.status, 'open');
  assert.equal(stored.target_id, 600);
  assert.equal(stored.reporter_id, 500);
  assert.equal(stored.src, 'post:101');

  assert.equal((await reporter.call('report', { target: 600, element: 'pfp', problem: 'rating', src: 'post:101' })).data.error, 'already_reported');
  assert.equal((await reporter.call('report', { target: 500, element: 'pfp', problem: 'tags' })).data.error, 'self');
  assert.equal((await reporter.call('report', { target: 600, element: 'nope', problem: 'tags' })).data.error, 'bad_element');
  assert.equal((await reporter.call('report', { target: 600, element: 'pfp', problem: 'meh' })).data.error, 'bad_problem');
  assert.equal((await reporter.call('report', { target: 600, element: 'pfp', problem: 'tags', src: 'https://evil.example' })).data.error, 'bad_src');
  assert.equal((await reporter.call('report', { target: 800, element: 'pfp', problem: 'tags' })).status, 404, 'no profile to report');
  assert.equal((await reporter.call('report', { element: 'pfp', problem: 'tags' })).status, 422);

  // Five tries a day count (the valid first one, the repeat and the missing profile used three of them).
  for (const el of ['banner_left', 'banner_right']) assert.equal((await reporter.call('report', { target: 600, element: el, problem: 'both' })).status, 200);
  assert.equal((await reporter.call('report', { target: 600, element: 'bgm', problem: 'both' })).status, 429, 'five reports a day');
});

test('edit pause: the admin limits, the person cannot save until it is over, it can be cleared', async () => {
  const reporter = await person(500);
  const target = await person(600, { bio: 'x', pfp: URLS.pfp, pfp_src: SRC.pfp });
  await reporter.call('report', { target: 600, element: 'pfp', problem: 'both', src: 'post:101' });
  const ad = await admin();

  const overview = await ad.admin('GET', 'social');
  assert.equal(overview.status, 200);
  assert.equal(overview.data.reports.length, 1);
  const id = overview.data.reports[0].id;

  assert.equal((await ad.admin('POST', `reports/${id}`, { action: 'limit', hours: 0 })).status, 422);
  assert.equal((await ad.admin('POST', `reports/${id}`, { action: 'limit', hours: 24 * 31 })).status, 422);
  assert.equal((await ad.admin('POST', `reports/${id}`, { action: 'limit', hours: 1.5 })).status, 422);
  assert.equal((await ad.admin('POST', `reports/${id}`, { action: 'explode' })).status, 422);
  assert.equal((await ad.admin('POST', 'reports/9999', { action: 'dismiss' })).status, 404);
  const done = await ad.admin('POST', `reports/${id}`, { action: 'limit', hours: 6, note: 'fix the rating' });
  assert.equal(done.status, 200, JSON.stringify(done.data));

  const before = await target.me();
  assert.ok(before.data.limited_until > Math.floor(Date.now() / 1000) + 5 * 3600);
  assert.match(before.data.limit_reason, /pfp/);

  const refused = await target.save({ bio: 'new bio' });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.error, 'profile_limited');
  assert.match(refused.data.message, /paused/);
  assert.equal(rows('SELECT json_extract(data, \'$.bio\') AS bio FROM profiles WHERE user_id = 600')[0].bio, 'x');
  assert.equal((await reader().call('GET', '/api/profile/600')).status, 200, 'the profile itself stays visible');

  // The admin can still edit it, and other people are not affected.
  assert.equal((await ad.admin('PUT', 'profile/600', { profile: { bio: 'admin fixed' } })).status, 200);
  assert.equal((await reporter.save({ bio: 'mine' })).status, 200);

  const list = (await ad.admin('GET', 'social')).data;
  assert.equal(list.limits.length, 1);
  assert.equal(list.reports[0].status, 'limited');
  assert.equal(list.reports[0].limit_hours, 6);

  assert.equal((await ad.admin('DELETE', 'limits/600')).status, 200);
  assert.equal((await target.save({ bio: 'back again' })).status, 200);
  assert.equal((await target.me()).data.limited_until, null);
});

test('edit pause: ends by itself; a longer one is not shortened by a later short one', async () => {
  const reporter = await person(500);
  const target = await person(600);
  const ad = await admin();
  await reporter.call('report', { target: 600, element: 'pfp', problem: 'tags' });
  await reporter.call('report', { target: 600, element: 'banner_left', problem: 'tags' });
  const [r1, r2] = (await ad.admin('GET', 'social')).data.reports.map((r) => r.id).sort((x, y) => x - y);
  await ad.admin('POST', `reports/${r1}`, { action: 'limit', hours: 48 });
  const long = rows('SELECT until FROM profile_limits WHERE user_id = 600')[0].until;
  await ad.admin('POST', `reports/${r2}`, { action: 'limit', hours: 1 });
  assert.equal(rows('SELECT until FROM profile_limits WHERE user_id = 600')[0].until, long);

  sql('UPDATE profile_limits SET until = ? WHERE user_id = 600', Math.floor(Date.now() / 1000) - 5);
  assert.equal((await target.save({ bio: 'free again' })).status, 200);
  assert.equal(rows('SELECT * FROM profile_limits').length, 0, 'the old row is cleaned up');
});

test('reports: the admin can dismiss or mark as resolved, and delete comments', async () => {
  const reporter = await person(500);
  const target = await person(600);
  const ad = await admin();
  await reporter.call('report', { target: 600, element: 'pfp', problem: 'rating' });
  const id = (await ad.admin('GET', 'social')).data.reports[0].id;
  assert.equal((await ad.admin('POST', `reports/${id}`, { action: 'dismiss', note: 'fine' })).status, 200);
  assert.equal(rows('SELECT status, admin_note FROM profile_reports')[0].status, 'dismissed');
  assert.equal(rows('SELECT * FROM profile_limits').length, 0);
  assert.ok((await target.me()).data.limited_until === null);

  await reporter.call('report', { target: 600, element: 'pfp', problem: 'rating' });
  const id2 = (await ad.admin('GET', 'social')).data.reports.find((r) => r.status === 'open').id;
  assert.equal((await ad.admin('POST', `reports/${id2}`, { action: 'resolved' })).status, 200);

  const cid = (await reporter.call('comment', { profile_id: 600, body: 'hello' })).data.id;
  assert.equal((await ad.admin('DELETE', `comments/${cid}`)).data.deleted, true);
  assert.equal(rows('SELECT * FROM profile_comments').length, 0);
});

test('only the admin sees reports; a visitor and a member are refused', async () => {
  const anon = makeClient(env);
  for (const [m, p, b] of [['GET', 'social'], ['POST', 'reports/1', { action: 'dismiss' }], ['DELETE', 'comments/1'], ['DELETE', 'limits/1']]) {
    assert.equal((await anon.admin(m, p, b)).status, 401, m + ' ' + p);
  }
});

// ------------------------------------------------------------------ verification off, /api/me, backup

test('without a verified passkey nobody can write social data', async () => {
  const ad = await admin();
  await ad.admin('POST', 'settings', { verification: 'off' });
  const c = makeClient(env);
  const r = await c.call('POST', '/api/social/comment', { user_id: 555, profile_id: 500, body: 'hi' });
  assert.equal(r.status, 403);
  assert.equal(r.data.error, 'verification_required');
  assert.equal((await c.call('POST', '/api/social/friend', { user_id: 555, other: 500, action: 'request' })).status, 403);
  assert.equal((await c.call('POST', '/api/social/report', { user_id: 555, target: 500, element: 'pfp', problem: 'tags' })).status, 403);
  // Reading stays open.
  assert.equal((await c.call('GET', '/api/comments/500')).status, 200);
});

test('/api/me carries the social switches', async () => {
  const a = await person(500);
  let me = (await a.me()).data;
  assert.deepEqual(me.social, { friends_public: false, comments_on: true, visit_private: false });
  assert.equal(me.limited_until, null);
  await a.call('settings', { friends_public: true, comments_on: false });
  me = (await a.me()).data;
  assert.deepEqual(me.social, { friends_public: true, comments_on: false, visit_private: false });
  assert.equal((await a.call('settings', { friends_public: 'yes' })).data.settings.friends_public, true, 'a non-boolean changes nothing');
});

test('backup: friends, requests, comments, reports and pauses make the round trip', async () => {
  const a = await person(500);
  const b = await person(600);
  await a.call('friend', { other: 600, action: 'request' });
  await b.call('friend', { other: 500, action: 'accept' });
  await person(700);
  await a.call('friend', { other: 700, action: 'request' });
  await b.call('comment', { profile_id: 500, body: 'hello there' });
  await a.call('report', { target: 600, element: 'pfp', problem: 'tags' });
  await a.call('settings', { friends_public: true });
  const ad = await admin();
  const rid = (await ad.admin('GET', 'social')).data.reports[0].id;
  await ad.admin('POST', `reports/${rid}`, { action: 'limit', hours: 3 });

  const backup = await buildBackup(env);
  assert.equal(backup.friends.length, 1);
  assert.equal(backup.friend_requests.length, 1);
  assert.equal(backup.profile_comments.length, 1);
  assert.equal(backup.profile_reports.length, 1);
  assert.equal(backup.profile_limits.length, 1);
  assert.equal(backup.social_settings.length, 1);

  const env2 = makeEnv();
  await ensureSchema(env2); // a real restore runs inside a request, which creates the tables first
  const result = await restoreBackup(env2, JSON.parse(JSON.stringify(backup)), 'replace');
  assert.equal(result.friends, 1);
  assert.equal(result.comments, 1);
  const q = (t) => env2.PROFILES_DB.raw.prepare('SELECT COUNT(*) AS n FROM ' + t).get().n;
  assert.deepEqual(['friends', 'friend_requests', 'profile_comments', 'profile_reports', 'profile_limits', 'social_settings'].map(q), [1, 1, 1, 1, 1, 1]);

  // Restoring the same backup twice (merge) does not double the comments or reports.
  await restoreBackup(env2, JSON.parse(JSON.stringify(backup)), 'merge');
  assert.equal(q('profile_comments'), 1);
  assert.equal(q('profile_reports'), 1);
});

test('backup: an older backup without the social tables leaves them alone', async () => {
  const a = await person(500);
  const b = await person(600);
  await b.call('comment', { profile_id: 500, body: 'keep me' });
  const backup = await buildBackup(env);
  for (const k of ['friends', 'friend_requests', 'profile_comments', 'profile_reports', 'profile_limits', 'social_settings']) delete backup[k];
  await restoreBackup(env, JSON.parse(JSON.stringify(backup)), 'replace');
  assert.equal(rows('SELECT * FROM profile_comments').length, 1);
  assert.ok(a);
});

// ------------------------------------------------------------------ name styles: animations, hover, pictures

const CASINO = {
  base: { 'font-weight': 'bold', 'text-decoration': 'none', display: 'inline-block', animation: 'casino-flash 1s infinite linear' },
  hover: { animation: 'casino-flash 0.5s infinite linear, shake 0.5s' },
  after: { content: ' 🎰 ', 'font-size': '0.9em' },
  keyframes: {
    'casino-flash': Object.fromEntries(['#ff0000', '#ffd700', '#00ff00', '#00ffff', '#ff0000'].map((c, i) => [String(i * 25), { color: c, 'text-shadow': `0 0 5px ${c}` }])),
    shake: { 0: { transform: 'translate(1px, 1px) rotate(0deg)' }, 50: { transform: 'translate(-1px, 2px) rotate(-1deg)' }, 100: { transform: 'translate(1px, -2px) rotate(-1deg)' } },
  },
};

test('name style: animations, a hover look and keyframes are accepted and normalized', () => {
  const r = validateNameCss(CASINO);
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.css.base.animation, 'casino-flash 1s linear infinite');
  assert.equal(r.css.hover.animation, 'casino-flash 0.5s linear infinite, shake 0.5s');
  assert.deepEqual(Object.keys(r.css.keyframes), ['casino-flash', 'shake']);
  const unused = validateNameCss({ base: { color: 'red' }, keyframes: CASINO.keyframes });
  assert.equal(unused.css.keyframes, undefined, 'an animation nothing uses is dropped');
});

test('name style: animations that are missing, too fast, flashing or out of bounds are refused', () => {
  const with_ = (base, keyframes = CASINO.keyframes) => validateNameCss({ base, keyframes });
  assert.match(with_({ animation: 'nothing 1s infinite' }).error, /no @keyframes/);
  assert.ok(with_({ animation: 'shake 0.1s infinite' }).error, 'faster than half a second');
  const strobe = { s: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [String(i * 10), { color: i % 2 ? 'black' : 'white' }])) };
  assert.match(with_({ animation: 's 1s infinite' }, strobe).error, /flashes too fast/);
  assert.equal(with_({ animation: 's 2s infinite' }, strobe).error, undefined);
  for (const bad of [{ transform: 'translate(500px, 0)' }, { position: 'fixed' }, { color: 'red; }' }, { transform: 'matrix(1,0,0,1,0,0)' }, { filter: 'url(#x)' }]) {
    assert.ok(with_({ animation: 'k 1s infinite' }, { k: { 0: bad } }).error, JSON.stringify(bad));
  }
  assert.ok(with_({ animation: 'constructor 1s' }, CASINO.keyframes).error);
  assert.ok(with_({ color: 'red' }, { '__proto__x}': { 0: { color: 'red' } } }).error);
  assert.ok(validateNameCss({ base: { color: 'red' }, keyframes: { k: { '1} body {': { color: 'red' } } } }).error);
});

test('name style: a picture is one of Danbooru\'s own files, or a direct link with its post or asset', () => {
  const logo = '/packs/static/danbooru-logo-128x128-ea111b6658173e847734.png';
  const own = validateNameCss({ after: { content: ' ', image: logo, width: '50px', height: '50px' } });
  assert.equal(own.error, undefined, own.error);
  assert.equal(own.css.after.image, logo);
  assert.equal(validateNameCss({ before: { content: '', image: URLS.pfp, 'image-src': SRC.pfp } }).error, undefined);
  for (const after of [{ image: URLS.pfp }, { image: 'https://evil.example/x.png', 'image-src': 'post:1' }, { image: '/packs/static/../../x.png' }, { image: '//evil.example/x.png' }, { image: `${logo}") body{`, content: 'x' }]) {
    assert.ok(validateNameCss({ after }).error, JSON.stringify(after));
  }
});

test('name style: a post used as a picture must be that file and rated general or sensitive', async () => {
  const md5 = 'abcdef0123456789abcdef0123456789';
  danbooru.posts.set(101, { id: 101, rating: 's', md5 });
  danbooru.posts.set(201, { id: 201, rating: 'e', md5 });
  danbooru.posts.set(202, { id: 202, rating: 'g', md5: '0'.repeat(32) });
  const picture = (src) => ({ name_style: 'custom', name_css: { after: { content: '', image: URLS.pfp, 'image-src': src } } });
  const p = await person(500);
  for (const [src, why] of [['post:201', /general or sensitive/], ['post:202', /not the file/], ['post:999', /does not exist/]]) {
    const r = await p.save(picture(src));
    assert.equal(r.status, 422, JSON.stringify(r.data));
    assert.match(r.data.message, why);
  }
  const ok = await p.save(picture('post:101'));
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await names([500])).data.names[500].css.after['image-src'], 'post:101');
  danbooru.posts.delete(101);
  assert.equal((await p.save(picture('post:101'))).status, 200, 'a picture that was there already is not asked about again');
});

test('name style: when Danbooru does not answer the server, the save goes through', async () => {
  const p = await person(500);
  danbooru.down = true;
  const r = await p.save({ name_style: 'custom', name_css: { after: { content: '', image: URLS.pfp, 'image-src': 'post:101' } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});
