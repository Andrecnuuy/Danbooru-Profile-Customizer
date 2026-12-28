// Tag badges and the badge update requests, "BUR" (script 1.7.0).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, decodeBackupText, restoreBackup } from '../src/backup.js';
import { resolveDue, tagBadgeHousekeeping } from '../src/tagbadges.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.install();
});

async function login(id) {
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { c, key: danbooru.lastPasskey(), id };
}

async function admin() {
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return ad;
}

const ICON = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
const ICON2 = 'https://cdn.donmai.us/original/cc/dd/ccddeeff001122334455667788990011.png';
const ICON3 = 'https://cdn.donmai.us/original/ee/ff/eeff00112233445566778899aabbccdd.png';
const read = (id) => makeClient(env).call('GET', '/api/profile/' + id);
const claim = (u, body = {}) => u.c.call('POST', '/api/tag-badge/claim', { user_id: u.id, passkey: u.key, tag: 'blue_archive', category: 'copyright', count: 1340, total: 100000, rank: 7, tier: 'top10', ...body });
const release = (u, tag) => u.c.call('POST', '/api/tag-badge/release', { user_id: u.id, passkey: u.key, tag });
const mine = (u) => u.c.call('POST', '/api/tag-badge/mine', { user_id: u.id, passkey: u.key });
const burList = (u) => u.c.call('POST', '/api/bur/list', { user_id: u.id, passkey: u.key });
const burRequest = (u, body) => u.c.call('POST', '/api/bur/request', { user_id: u.id, passkey: u.key, tag: 'blue_archive', ...body });
const burVote = (u, request_id, vote) => u.c.call('POST', '/api/bur/vote', { user_id: u.id, passkey: u.key, request_id, vote });
const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);
const rows = (q, ...a) => env.PROFILES_DB.raw.prepare(q).all(...a);
const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);
/** Pretends the voting time of every open request has run out. */
const endRound = () => sql('UPDATE bur_requests SET ends_at = ? WHERE status = ?', now() - 5, 'open');

async function nameIt(u, name = 'Blue Archive', icon = ICON) {
  const r = await claim(u, { name, icon });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r;
}

// ------------------------------------------------------------------ claiming

test('"Reveal holders": the people with a switched-on profile who show the badge, the best tier first', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  assert.equal((await claim(b, { tier: 'top1', rank: 1, count: 5000 })).status, 200);
  const who = () => makeClient(env).call('GET', '/api/tag-badges/holders?tag=blue_archive');
  assert.deepEqual([(await who()).data.total, (await who()).data.all], [0, 2], 'nobody has a profile yet');
  for (const [id, name] of [[500, 'plain_member'], [600, 'big_contributor']]) sql("INSERT INTO profiles (user_id, user_name, data, created_at, updated_at) VALUES (?, ?, '{}', ?, ?)", id, name, now(), now());
  let res = (await who()).data;
  assert.deepEqual(res.holders.map((h) => [h.id, h.name, h.tier]), [[600, 'big_contributor', 'top1'], [500, 'plain_member', 'top10']]);
  await a.c.call('POST', '/api/tag-badge/visibility', { user_id: 500, passkey: a.key, tag: 'blue_archive', hidden: true });
  res = (await who()).data;
  assert.deepEqual([res.holders.map((h) => h.id), res.total, res.all], [[600], 1, 2], 'a hidden badge is not named');
  sql('UPDATE profiles SET disabled = 1 WHERE user_id = 600');
  assert.equal((await who()).data.total, 0, 'a disabled profile is not named');
  assert.equal((await makeClient(env).call('GET', '/api/tag-badges/holders?tag=nothing')).status, 404);
  sql("INSERT INTO tag_exclusions (tag, category, excluded_by, created_at) VALUES ('blue_archive', 'copyright', 'admin', ?)", now());
  assert.equal((await who()).status, 404, 'a voted-out tag lists nobody');
});


test('the first holder names a badge; the second holder gets that name and icon', async () => {
  const a = await login(500);
  const first = await claim(a);
  assert.equal(first.status, 409);
  assert.equal(first.data.error, 'needs_name');
  assert.equal((await mine(a)).data.badges.length, 0, 'nothing was saved without a name');

  const named = await claim(a, { name: '  Our   Blue  Archive ', icon: ICON });
  assert.equal(named.status, 200, JSON.stringify(named.data));
  assert.equal(named.data.created, true);
  assert.equal(named.data.badge.name, 'Our Blue Archive', 'spaces are tidied');
  assert.equal(named.data.badge.named_by, 500);
  assert.equal(named.data.holder.tier, 'top10');

  const b = await login(600);
  const second = await claim(b, { tier: 'top3', rank: 3, name: 'Something else', icon: ICON2 });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(second.data.created, false, 'the badge existed, the second name is ignored');
  assert.equal(second.data.badge.name, 'Our Blue Archive');
  assert.equal(second.data.badge.icon, ICON);
  assert.equal(second.data.holder.rank, 3);
});

test('the profile read carries a person\'s tag badges, also when they have no profile', async () => {
  const a = await login(500);
  await nameIt(a);
  await claim(a, { tag: 'hatsune_miku', category: 'character', count: 5000, total: 300000, tier: 'top10', rank: 8, name: 'Miku', icon: ICON2 });
  const r = await read(500);
  assert.equal(r.data.profile, null);
  assert.deepEqual(r.data.tag_badges.map((b) => b.tag), ['blue_archive', 'hatsune_miku'], 'copyright first, then character');
  const miku = r.data.tag_badges[1];
  assert.equal(miku.name, 'Miku');
  assert.equal(miku.tier, 'top10');
  assert.equal(miku.count, 5000);
  assert.equal(miku.total, 300000);
  assert.equal((await read(777)).data.tag_badges.length, 0, 'everybody else has none');
});

test('the editor\'s "me" answer lists the person\'s own tag badges', async () => {
  const a = await login(500);
  await nameIt(a);
  const r = await a.c.call('POST', '/api/me', { user_id: 500, passkey: a.key });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.tag_badges.map((b) => b.tag), ['blue_archive']);
  assert.equal(r.data.tag_badges[0].name, 'Blue Archive');
});

test('a claim is checked: numbers, tier, tag, category, icon', async () => {
  const a = await login(500);
  const bad = async (patch, what) => {
    const r = await claim(a, { name: 'X', icon: ICON, ...patch });
    assert.ok(r.status === 422, `${what}: ${r.status} ${JSON.stringify(r.data)}`);
    return r;
  };
  await bad({ count: 999, total: 1000 }, 'under 1000 uploads');
  await bad({ count: 'many' }, 'count is not a number');
  await bad({ total: 1000, count: 1340 }, 'total smaller than the uploads');
  await bad({ tier: 'top3', rank: 4 }, 'rank 4 is not top 3');
  await bad({ tier: 'top1', rank: null }, 'top 1 needs a rank');
  await bad({ tier: 'share', total: 100000, count: 1500, rank: null }, 'the 1%-of-the-posts rule is retired');
  await bad({ tier: 'top1pct', rank: 40, uploaders: null }, 'top 1% needs the number of uploaders');
  await bad({ tier: 'top1pct', rank: 40, uploaders: 3999 }, 'rank 40 is only the top 1% of 4000 uploaders or more');
  await bad({ tier: 'gold' }, 'unknown tier');
  await bad({ category: 'franchise' }, 'unknown category');
  await bad({ tag: 'two words' }, 'tag with a space');
  await bad({ tag: 'a,b' }, 'tag with a comma');
  await bad({ tag: '-blue' }, 'tag starting with -');
  await bad({ icon: 'https://evil.example/x.png' }, 'icon not on donmai.us');
  await bad({ icon: 'javascript:alert(1)' }, 'icon not https');
  await bad({ name: '   ' }, 'empty name');
  assert.equal((await claim(a, { name: 'Ok', icon: ICON, count: 1000, total: 100000 })).status, 200, 'exactly 1000 and exactly 1% is fine');
  // tags Danbooru really has
  for (const tag of ['100%_orange_juice', 'fate/grand_order', 're:zero_kara_hajimeru_isekai_seikatsu', '>_<', 'd.va_(overwatch)']) {
    const r = await claim(a, { tag, category: 'general', name: 'T', icon: ICON });
    assert.equal(r.status, 200, tag + ' ' + JSON.stringify(r.data));
  }
});

test('artist, general and meta tags work the same way as copyrights and characters', async () => {
  const a = await login(500);
  for (const category of ['artist', 'general', 'meta']) {
    const r = await claim(a, { tag: 'some_' + category, category, name: category, icon: ICON });
    assert.equal(r.status, 200);
    assert.equal(r.data.badge.category, category);
  }
});

test('the category of an existing badge cannot be changed by a later claim', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const r = await claim(b, { category: 'character' });
  assert.equal(r.status, 200);
  assert.equal(r.data.badge.category, 'copyright');
});

test('claiming again updates the numbers and the tier; release removes the holder', async () => {
  const a = await login(500);
  await nameIt(a);
  const up = await claim(a, { count: 2500, tier: 'top1', rank: 1 });
  assert.equal(up.data.holder.tier, 'top1');
  assert.equal((await read(500)).data.tag_badges.length, 1, 'still one badge, not two');
  assert.equal((await read(500)).data.tag_badges[0].count, 2500);

  const rel = await release(a, 'blue_archive');
  assert.equal(rel.data.released, true);
  assert.equal((await read(500)).data.tag_badges.length, 0);
  assert.equal((await release(a, 'blue_archive')).data.released, false, 'releasing twice is harmless');
  // the badge itself stays: the next holder does not need to name it again
  const b = await login(600);
  assert.equal((await claim(b)).status, 200);
});

test('writes need the passkey; reads do not', async () => {
  const a = await login(500);
  const noKey = await a.c.call('POST', '/api/tag-badge/claim', { user_id: 500, tag: 'blue_archive', category: 'copyright', count: 2000, tier: 'top1pct', name: 'x', icon: ICON });
  assert.equal(noKey.status, 401);
  const wrong = await a.c.call('POST', '/api/tag-badge/claim', { user_id: 500, passkey: 'aaaaa-bbbbb-ccccc-ddddd', tag: 'blue_archive', category: 'copyright', count: 2000, tier: 'top1pct', name: 'x', icon: ICON });
  assert.equal(wrong.status, 403);
  assert.equal((await makeClient(env).call('GET', '/api/tag-badges')).status, 200);
  assert.equal((await makeClient(env).call('GET', '/api/bur')).status, 200);
  assert.equal((await makeClient(env).call('POST', '/api/bur/vote', { user_id: 500, request_id: 1, vote: 'up' })).status, 401);
});

test('a person can hold only so many badges', async () => {
  const a = await login(500);
  for (let i = 0; i < 80; i++) sql("INSERT INTO tag_holders (user_id, tag, count, total, rank, tier, created_at, updated_at) VALUES (500, ?, 2000, NULL, NULL, 'top1pct', 1, 1)", 'tag_' + i);
  const r = await claim(a, { name: 'X', icon: ICON });
  assert.equal(r.status, 422);
  assert.equal(r.data.error, 'too_many');
});

// ------------------------------------------------------------------ the public list

test('the badge list is alphabetical, shows holders and filters by tag', async () => {
  const a = await login(500);
  await nameIt(a, 'zebra stripes');
  await claim(a, { tag: 'abc', category: 'general', name: 'Apple', icon: ICON2 });
  await claim(a, { tag: 'mid', category: 'general', name: 'middle', icon: ICON3 });
  const b = await login(600);
  await claim(b);
  const list = (await makeClient(env).call('GET', '/api/tag-badges')).data.badges;
  assert.deepEqual(list.map((x) => x.name), ['Apple', 'middle', 'zebra stripes'], 'case-insensitive alphabetical order');
  assert.equal(list.find((x) => x.tag === 'blue_archive').holders, 2);
  const some = (await makeClient(env).call('GET', '/api/tag-badges?tags=abc,missing,Blue_Archive')).data.badges;
  assert.deepEqual(some.map((x) => x.tag).sort(), ['abc', 'blue_archive']);
  assert.deepEqual((await makeClient(env).call('GET', '/api/tag-badges?tags=')).data.badges, []);
});

// ------------------------------------------------------------------ BUR

test('a request shows before and after; others vote; the winner changes the badge after 3 days', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const req = await burRequest(b, { name: 'Blue Archive (BA)', icon: ICON2 });
  assert.equal(req.status, 200, JSON.stringify(req.data));
  const r = req.data.request;
  assert.equal(r.status, 'open');
  assert.equal(r.old_name, 'Blue Archive');
  assert.equal(r.old_icon, ICON);
  assert.equal(r.new_name, 'Blue Archive (BA)');
  assert.ok(Math.abs(r.ends_at - r.created_at - 3 * DAY) <= 2, 'a round lasts 3 days');
  assert.equal(req.data.joined_round, false);

  assert.equal((await burVote(a, r.id, 'up')).data.request.ups, 1);
  assert.equal((await burVote(b, r.id, 'up')).data.request.score, 2);
  assert.equal((await burVote(a, r.id, 'down')).data.request.score, 0, 'a vote can be changed');
  assert.equal((await burVote(a, r.id, 'meh')).data.request.meh, 1, 'meh counts for neither side');
  assert.equal((await burVote(a, r.id, 'up')).data.request.score, 2);

  // still the old badge while voting runs
  assert.equal((await read(500)).data.tag_badges[0].name, 'Blue Archive');
  await resolveDue(env);
  assert.equal((await read(500)).data.tag_badges[0].name, 'Blue Archive', 'nothing is decided early');

  endRound();
  const after = (await read(500)).data.tag_badges[0];
  assert.equal(after.name, 'Blue Archive (BA)', 'the first look after the end applies the result');
  assert.equal(after.icon, ICON2);
  const list = (await burList(a)).data.requests;
  assert.equal(list[0].status, 'applied');
  assert.equal(list[0].my_vote, 'up');
  assert.equal(list[0].old_name, 'Blue Archive', 'the before part stays on the record');
});

test('a request that is not mostly upvoted changes nothing', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const r = (await burRequest(b, { name: 'Nope', icon: ICON2 })).data.request;
  await burVote(a, r.id, 'down');
  await burVote(b, r.id, 'meh');
  endRound();
  assert.equal((await read(500)).data.tag_badges[0].name, 'Blue Archive');
  assert.equal((await burList(a)).data.requests[0].status, 'rejected');

  // no votes at all is not "mostly upvotes" either
  const c = (await burRequest(b, { name: 'Quiet', icon: ICON3 })).data.request;
  assert.ok(c.id > r.id);
  endRound();
  assert.equal((await read(500)).data.tag_badges[0].name, 'Blue Archive');
});

test('competing requests join the open round and the higher score wins', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const c = await login(1371593);
  const first = (await burRequest(b, { name: 'Option B', icon: ICON2 })).data.request;
  sql('UPDATE bur_requests SET ends_at = ? WHERE id = ?', now() + DAY, first.id); // a day left
  const second = await burRequest(c, { name: 'Option C', icon: ICON3 });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(second.data.joined_round, true);
  assert.ok(Math.abs(second.data.request.ends_at - (now() + DAY)) <= 2, 'it ends with the round that was already open');

  await burVote(a, first.id, 'up');
  await burVote(b, second.data.request.id, 'up');
  await burVote(c, second.data.request.id, 'up');
  endRound();
  assert.equal((await read(500)).data.tag_badges[0].name, 'Option C');
  const states = Object.fromEntries((await burList(a)).data.requests.map((r) => [r.new_name, r.status]));
  assert.deepEqual(states, { 'Option B': 'rejected', 'Option C': 'applied' });
});

test('requests that change different things do not compete, and neither one puts an old value back', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const c = await login(1371593);
  const icon = (await burRequest(b, { name: 'Blue Archive', icon: ICON2 })).data.request;
  const flavor = (await burRequest(c, { name: 'Blue Archive', icon: ICON, flavor: 'Do not forget the halo.' })).data.request;
  assert.deepEqual(icon.changes, ['icon']);
  assert.deepEqual(flavor.changes, ['flavor']);
  await burVote(a, icon.id, 'up');
  await burVote(a, flavor.id, 'up');
  await burVote(b, flavor.id, 'up'); // the higher score does not throw the icon out
  endRound();
  const badge = (await read(500)).data.tag_badges[0];
  assert.equal(badge.icon, ICON2);
  assert.equal(badge.flavor, 'Do not forget the halo.');
  assert.deepEqual((await burList(a)).data.requests.map((r) => r.status), ['applied', 'applied']);
});

test('approving one request leaves the ones about something else open, and they show the badge as it is now', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const c = await login(1371593);
  const icon = (await burRequest(b, { name: 'Blue Archive', icon: ICON2 })).data.request;
  const flavor = (await burRequest(c, { name: 'Blue Archive', icon: ICON, flavor: 'Halo.' })).data.request;
  const rival = (await burRequest(a, { name: 'Blue Archive', icon: ICON3 })).data.request;
  const ad = await admin();
  assert.equal((await ad.admin('POST', `bur/${icon.id}/approve`)).status, 200);
  const after = Object.fromEntries((await burList(a)).data.requests.map((r) => [r.id, r]));
  assert.equal(after[rival.id].status, 'rejected', 'the other icon is out');
  assert.equal(after[flavor.id].status, 'open');
  assert.equal(after[flavor.id].old_icon, ICON2);
  assert.equal(after[flavor.id].new_icon, ICON2, 'the flavor request no longer carries the old picture');
  assert.equal((await ad.admin('POST', `bur/${flavor.id}/approve`)).status, 200);
  const badge = (await read(500)).data.tag_badges[0];
  assert.equal(badge.icon, ICON2);
  assert.equal(badge.flavor, 'Halo.');
});

test('an open request does not undo a later edit by the admin', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const flavor = (await burRequest(b, { name: 'Blue Archive', icon: ICON, flavor: 'Halo.' })).data.request;
  sql('UPDATE tag_badges SET name = ?, icon = ? WHERE tag = ?', 'Kivotos', ICON3, 'blue_archive');
  await burVote(a, flavor.id, 'up');
  endRound();
  const badge = (await read(500)).data.tag_badges[0];
  assert.equal(badge.name, 'Kivotos');
  assert.equal(badge.icon, ICON3);
  assert.equal(badge.flavor, 'Halo.');
});

test('requests decided more than a week ago come in pages of older history, for everybody', async () => {
  const a = await login(500);
  await nameIt(a);
  sql('INSERT INTO bur_requests (tag, new_name, new_icon, old_name, old_icon, requested_by, requested_by_name, created_at, ends_at, status, score, decided_at) '
    + "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 120) SELECT 'blue_archive', 'N' || i, ?, 'Blue Archive', ?, 500, 'x', ?, ?, 'rejected', 0, ? - i FROM n",
    ICON2, ICON, now(), now(), now() - 8 * DAY);
  const first = (await burList(a)).data;
  assert.equal(first.requests.length, 0);
  assert.equal(first.older, 120);

  const anon = makeClient(env);
  const page = (await anon.call('GET', '/api/bur?older=0')).data;
  assert.equal(page.requests.length, 50);
  assert.equal(page.requests[0].new_name, 'N1', 'newest first');
  assert.equal(page.more, true);
  const last = (await a.c.call('POST', '/api/bur/list', { user_id: a.id, passkey: a.key, older: 100 })).data;
  assert.equal(last.requests.length, 20);
  assert.equal(last.more, false);
});

test('a tie goes to the admin; with no pick after a day the tied requests expire and the badge opens again', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const c = await login(1371593);
  const x = (await burRequest(b, { name: 'Option B', icon: ICON2 })).data.request;
  const y = (await burRequest(c, { name: 'Option C', icon: ICON3 })).data.request;
  await burVote(a, x.id, 'up');
  await burVote(a, y.id, 'up');
  endRound();
  assert.equal((await read(500)).data.tag_badges[0].name, 'Blue Archive');
  const listed = (await burList(a)).data.requests;
  assert.deepEqual(listed.map((r) => r.status).sort(), ['tie', 'tie']);

  // nobody may start a new request while the tie waits for the admin
  const blocked = await burRequest(a, { name: 'Option A', icon: ICON });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.error, 'tie_pending');
  assert.equal((await makeClient(env).call('GET', '/api/tag-badges')).data.badges[0].pending, true);

  // the admin picks
  const ad = await admin();
  const pick = await ad.admin('POST', `bur/${y.id}/pick`);
  assert.equal(pick.status, 200, JSON.stringify(pick.data));
  assert.equal((await read(500)).data.tag_badges[0].name, 'Option C');
  const states = Object.fromEntries((await ad.admin('GET', 'bur')).data.requests.map((r) => [r.new_name, r.status]));
  assert.deepEqual(states, { 'Option B': 'rejected', 'Option C': 'applied' });
  assert.equal((await ad.admin('POST', `bur/${y.id}/pick`)).status, 409, 'only a tied request can be picked');
});

test('an unpicked tie expires after a day, and the badge can be requested again', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const c = await login(1371593);
  const x = (await burRequest(b, { name: 'Option B', icon: ICON2 })).data.request;
  const y = (await burRequest(c, { name: 'Option C', icon: ICON3 })).data.request;
  await burVote(a, x.id, 'up');
  await burVote(a, y.id, 'up');
  endRound();
  await resolveDue(env);
  assert.equal(rows("SELECT * FROM bur_requests WHERE status = 'tie'").length, 2);

  sql("UPDATE bur_requests SET decided_at = ? WHERE status = 'tie'", now() - DAY - 5);
  await tagBadgeHousekeeping(env);
  assert.equal(rows("SELECT * FROM bur_requests WHERE status = 'expired'").length, 2);
  assert.equal((await read(500)).data.tag_badges[0].name, 'Blue Archive', 'nothing changed');
  const again = await burRequest(a, { name: 'Option A', icon: ICON });
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.equal(again.data.joined_round, false, 'a new round, not the old one');
});

test('request rules: needs a badge, a change, one open request each, no duplicates, a full round, a daily limit', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  assert.equal((await burRequest(b, { tag: 'nothing_here', name: 'X', icon: ICON2 })).data.error, 'no_badge');
  assert.equal((await burRequest(b, { name: 'Blue Archive', icon: ICON })).data.error, 'no_change');
  assert.equal((await burRequest(b, { name: 'X', icon: 'https://evil.example/a.png' })).status, 422);
  assert.equal((await burRequest(b, { name: '', icon: ICON2 })).status, 422);
  assert.equal((await burRequest(b, { name: 'Same name, new icon', icon: ICON2 })).status, 200);
  assert.equal((await burRequest(b, { name: 'Another', icon: ICON3 })).data.error, 'already_requested');
  assert.equal((await burRequest(a, { name: 'Same name, new icon', icon: ICON2 })).data.error, 'duplicate');
  assert.equal((await burRequest(a, { name: 'Same name, new icon', icon: ICON3 })).status, 200, 'the same name with another icon is a different request');

  // a full round
  for (let i = 0; i < 4; i++) sql("INSERT INTO bur_requests (tag, new_name, new_icon, old_name, old_icon, requested_by, created_at, ends_at, status) VALUES ('blue_archive', ?, ?, 'x', 'y', ?, 1, ?, 'open')", 'filler ' + i, ICON, 900 + i, now() + DAY);
  const full = await burRequest(await login(1371593), { name: 'One more', icon: ICON3 });
  assert.equal(full.data.error, 'round_full');
});

test('votes: only up, meh or down, only on open requests, one per person', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const r = (await burRequest(b, { name: 'Next', icon: ICON2 })).data.request;
  assert.equal((await burVote(a, r.id, 'love')).status, 422);
  assert.equal((await burVote(a, 99999, 'up')).status, 404);
  await burVote(a, r.id, 'up');
  await burVote(a, r.id, 'up');
  assert.equal(rows('SELECT * FROM bur_votes').length, 1, 'voting twice is still one vote');
  endRound();
  const late = await burVote(b, r.id, 'down');
  assert.equal(late.status, 409);
  assert.equal(late.data.error, 'closed');
});

test('the public request list shows open requests and recently decided ones, not old history', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const r = (await burRequest(b, { name: 'Next', icon: ICON2 })).data.request;
  await burVote(a, r.id, 'up');
  const pub = (await makeClient(env).call('GET', '/api/bur')).data.requests;
  assert.equal(pub.length, 1);
  assert.equal(pub[0].ups, 1);
  assert.equal(pub[0].my_vote, undefined, 'the public list does not tell who voted what');
  endRound();
  assert.equal((await makeClient(env).call('GET', '/api/bur')).data.requests[0].status, 'applied');
  sql("UPDATE bur_requests SET decided_at = ?", now() - 8 * DAY);
  assert.equal((await makeClient(env).call('GET', '/api/bur')).data.requests.length, 0, 'older than a week is hidden');
  sql("UPDATE bur_requests SET decided_at = ?", now() - 91 * DAY);
  await tagBadgeHousekeeping(env);
  assert.equal(rows('SELECT * FROM bur_requests').length, 0, 'forgotten after 90 days');
  assert.equal(rows('SELECT * FROM bur_votes').length, 0);
});

test('the daily housekeeping decides finished rounds even when nobody looked', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const r = (await burRequest(b, { name: 'Next', icon: ICON2 })).data.request;
  await burVote(a, r.id, 'up');
  endRound();
  await tagBadgeHousekeeping(env);
  assert.equal(rows("SELECT name FROM tag_badges WHERE tag = 'blue_archive'")[0].name, 'Next');
});

// ------------------------------------------------------------------ the admin

test('the admin can list, rename, create and delete badges, remove holders and reject requests', async () => {
  const a = await login(500);
  await nameIt(a);
  const ad = await admin();
  const list = await ad.admin('GET', 'tag-badges');
  assert.equal(list.status, 200);
  assert.equal(list.data.badges[0].holders, 1);

  const one = await ad.admin('GET', 'tag-badges/blue_archive');
  assert.equal(one.data.holders[0].user_id, 500);

  const edit = await ad.admin('PUT', 'tag-badges/blue_archive', { name: 'Blue Archive!', icon: ICON3 });
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  assert.equal((await read(500)).data.tag_badges[0].name, 'Blue Archive!');
  assert.equal((await ad.admin('PUT', 'tag-badges/blue_archive', { name: 'x', icon: 'nope' })).status, 422);

  const made = await ad.admin('PUT', 'tag-badges/' + encodeURIComponent('fate/grand_order'), { name: 'FGO', icon: ICON2, category: 'copyright' });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(made.data.created, true);
  assert.equal(made.data.badge.tag, 'fate/grand_order');
  assert.equal((await ad.admin('GET', 'tag-badges/' + encodeURIComponent('fate/grand_order'))).status, 200);
  assert.equal((await ad.admin('PUT', 'tag-badges/something', { name: 'x', icon: ICON })).status, 422, 'a new badge needs a category');

  const b = await login(600);
  const req = (await burRequest(b, { name: 'Spam', icon: ICON2 })).data.request;
  assert.equal((await ad.admin('POST', `bur/${req.id}/reject`)).status, 200);
  assert.equal((await ad.admin('POST', `bur/${req.id}/reject`)).status, 409);
  assert.equal((await ad.admin('GET', 'bur')).data.requests[0].status, 'rejected');

  assert.equal((await ad.admin('DELETE', 'tag-badges/blue_archive/holders/500')).data.removed, true);
  assert.equal((await read(500)).data.tag_badges.length, 0);
  await claim(a);
  assert.equal((await ad.admin('DELETE', 'tag-badges/blue_archive')).status, 200);
  assert.equal((await read(500)).data.tag_badges.length, 0, 'deleting the badge takes its holders and requests with it');
  assert.equal(rows('SELECT * FROM bur_requests').length, 0);
  assert.equal((await ad.admin('DELETE', 'tag-badges/blue_archive')).status, 404);
});

test('nobody who is not logged in can use the badge admin routes', async () => {
  const a = await login(500);
  await nameIt(a);
  const stranger = makeClient(env);
  assert.equal((await stranger.admin('GET', 'tag-badges')).status, 401);
  assert.equal((await stranger.admin('PUT', 'tag-badges/blue_archive', { name: 'x', icon: ICON })).status, 401);
  assert.equal((await stranger.admin('DELETE', 'tag-badges/blue_archive')).status, 401);
  assert.equal((await stranger.admin('GET', 'bur')).status, 401);
  assert.equal((await stranger.admin('POST', 'bur/1/pick')).status, 401);
  assert.equal(rows('SELECT * FROM tag_badges').length, 1, 'nothing was touched');
});

// ------------------------------------------------------------------ backups

test('backups carry tag badges, holders and requests; an old backup leaves them alone', async () => {
  const a = await login(500);
  await nameIt(a);
  const b = await login(600);
  const r = (await burRequest(b, { name: 'Next', icon: ICON2 })).data.request;
  await burVote(a, r.id, 'up');

  const full = await buildBackup(env, { includeHistory: false });
  assert.equal(full.tag_badges.length, 1);
  assert.equal(full.tag_holders.length, 1);
  assert.equal(full.bur_requests.length, 1);
  assert.equal(full.bur_votes.length, 1);

  // an old backup (no tag keys): "replace" must not empty the tag tables
  const old = { format: 'dpc-backup', version: 1, created_at: 1, profiles: [], passkeys: [] };
  const checked = await decodeBackupText(JSON.stringify(old));
  const res = await restoreBackup(env, checked.backup, 'replace');
  assert.equal(res.tag_badges, 0);
  assert.equal(rows('SELECT * FROM tag_badges').length, 1);
  assert.equal(rows('SELECT * FROM tag_holders').length, 1);

  // wipe, restore from a new one
  for (const t of ['tag_badges', 'tag_holders', 'bur_requests', 'bur_votes']) sql('DELETE FROM ' + t);
  const back = await decodeBackupText(JSON.stringify(full));
  assert.ok(back.backup, JSON.stringify(back));
  const res2 = await restoreBackup(env, back.backup, 'replace');
  assert.equal(res2.tag_badges, 1);
  assert.equal(res2.bur_requests, 1);
  const after = await read(500);
  assert.equal(after.data.tag_badges[0].name, 'Blue Archive');
  assert.equal(rows('SELECT * FROM bur_votes').length, 1);
  assert.equal((await burList(a)).data.requests[0].my_vote, 'up');
  // and the restored round still ends and is decided
  endRound();
  assert.equal((await read(500)).data.tag_badges[0].name, 'Next');

  // bad rows are skipped, not fatal
  const messy = { ...full, tag_badges: [...full.tag_badges, { tag: 'bad tag', category: 'copyright', name: 'x', icon: ICON }, { tag: 'ok', category: 'nope', name: 'x', icon: ICON }], tag_holders: [...full.tag_holders, { user_id: 1, tag: 'x', count: 5, tier: 'gold' }] };
  const m = await decodeBackupText(JSON.stringify(messy));
  const res3 = await restoreBackup(env, m.backup, 'replace');
  assert.equal(res3.tag_badges, 1);
  assert.equal(rows('SELECT * FROM tag_holders').length, 1);
});

// ------------------------------------------------------------------ hiding single badges (2.0.0)

const visibility = (u, tag, hidden) => u.c.call('POST', '/api/tag-badge/visibility', { user_id: u.id, passkey: u.key, tag, hidden });
const MIKU = { tag: 'hatsune_miku', category: 'character', count: 5000, total: 300000, tier: 'top10', rank: 8, name: 'Miku', icon: ICON2 };

test('hiding a tag badge: visitors do not see it, the owner still lists it (marked hidden), showing it again brings it back', async () => {
  const a = await login(500);
  await nameIt(a);
  await claim(a, MIKU);
  assert.equal((await read(500)).data.tag_badges.length, 2);

  const hid = await visibility(a, 'hatsune_miku', true);
  assert.equal(hid.status, 200, JSON.stringify(hid.data));
  assert.deepEqual({ tag: hid.data.tag, hidden: hid.data.hidden }, { tag: 'hatsune_miku', hidden: true });
  assert.deepEqual((await read(500)).data.tag_badges.map((b) => b.tag), ['blue_archive'], 'the public profile leaves it out');
  assert.ok((await read(500)).data.tag_badges.every((b) => b.hidden === undefined), 'the public list carries no hidden flags');

  const m = (await mine(a)).data.badges;
  assert.deepEqual(m.map((b) => [b.tag, b.hidden]), [['blue_archive', false], ['hatsune_miku', true]]);
  const me = await a.c.call('POST', '/api/me', { user_id: 500, passkey: a.key });
  assert.deepEqual(me.data.tag_badges.map((b) => [b.tag, b.hidden]), [['blue_archive', false], ['hatsune_miku', true]]);

  // the badge is still held: the numbers can be re-checked, the count of holders and the badge list are unchanged
  const again = await claim(a, { ...MIKU, count: 5200, rank: 6 });
  assert.equal(again.data.holder.count, 5200);
  assert.equal(again.data.holder.hidden, true, 'updating the numbers does not show it again');
  assert.equal((await read(500)).data.tag_badges.length, 1);
  const list = (await makeClient(env).call('GET', '/api/tag-badges')).data.badges.find((b) => b.tag === 'hatsune_miku');
  assert.equal(list.holders, 1);

  const shown = await visibility(a, 'hatsune_miku', false);
  assert.equal(shown.data.hidden, false);
  assert.deepEqual((await read(500)).data.tag_badges.map((b) => b.tag), ['blue_archive', 'hatsune_miku']);
});

test('hiding: only for a badge you hold, only true or false, needs the passkey, and one person cannot hide another one\'s badge', async () => {
  const a = await login(500);
  const b = await login(600);
  await nameIt(a);
  assert.equal((await visibility(a, 'not_held_tag', true)).status, 404);
  assert.equal((await visibility(b, 'blue_archive', true)).status, 404, 'b holds nothing');
  assert.equal((await visibility(a, 'blue_archive', 'yes')).status, 422);
  assert.equal((await visibility(a, 'bad tag!', true)).status, 422);
  const noKey = await a.c.call('POST', '/api/tag-badge/visibility', { user_id: 500, tag: 'blue_archive', hidden: true });
  assert.equal(noKey.status, 401);
  assert.equal((await read(500)).data.tag_badges.length, 1, 'nothing changed');
  await claim(b, { tier: 'top3', rank: 3 });
  await visibility(b, 'blue_archive', true);
  assert.equal((await read(500)).data.tag_badges.length, 1, 'a\'s badge is untouched');
  assert.equal((await read(600)).data.tag_badges.length, 0);
});

test('hidden badges survive a backup and its restore; an old backup (no hidden column) restores as shown', async () => {
  const a = await login(500);
  await nameIt(a);
  await visibility(a, 'blue_archive', true);
  const full = await buildBackup(env, { includeHistory: false });
  assert.equal(full.tag_holders[0].hidden, 1);
  sql('DELETE FROM tag_holders');
  const back = await decodeBackupText(JSON.stringify(full));
  await restoreBackup(env, back.backup, 'replace');
  assert.equal((await read(500)).data.tag_badges.length, 0);
  assert.equal((await mine(a)).data.badges[0].hidden, true);

  const legacy = JSON.parse(JSON.stringify(full));
  for (const h of legacy.tag_holders) delete h.hidden;
  const old = await decodeBackupText(JSON.stringify(legacy));
  await restoreBackup(env, old.backup, 'replace');
  assert.equal((await read(500)).data.tag_badges.length, 1, 'no flag in the backup means shown');
});

test('a database that already has tag_holders without the hidden column gets it (nothing is lost)', async () => {
  env = makeEnv();
  env.PROFILES_DB.raw.exec(`CREATE TABLE tag_badges (tag TEXT PRIMARY KEY, category TEXT NOT NULL, name TEXT NOT NULL, icon TEXT NOT NULL, named_by INTEGER, named_by_name TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE tag_holders (user_id INTEGER NOT NULL, tag TEXT NOT NULL, count INTEGER NOT NULL, total INTEGER, rank INTEGER, tier TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, tag));
    INSERT INTO tag_badges VALUES ('blue_archive', 'copyright', 'Old badge', '${ICON}', 500, 'x', 1, 1);
    INSERT INTO tag_holders VALUES (500, 'blue_archive', 1340, 100000, NULL, 'share', 1, 1);`);
  const r = await read(500);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.tag_badges.map((b) => b.name), ['Old badge']);
  assert.equal(rows('SELECT hidden FROM tag_holders')[0].hidden, 0);
});

// ------------------------------------------------------------------ 2.1.0: reading somebody else's tag badges

const claimFor = (u, target, body = {}) => u.c.call('POST', '/api/tag-badge/claim', { user_id: u.id, passkey: u.key, target_id: target, tag: 'blue_archive', category: 'copyright', count: 1340, total: 100000, rank: 7, tier: 'top10', ...body });

test('a visitor can read somebody else\'s tag badges: the first one names the badge, the person gets it', async () => {
  const visitor = await login(500);
  const need = await claimFor(visitor, 900);
  assert.equal(need.status, 409);
  assert.equal(need.data.error, 'needs_name');
  assert.equal((await read(900)).data.tag_badges.length, 0, 'nothing was saved without a name');

  const named = await claimFor(visitor, 900, { name: 'Blue Archive', icon: ICON });
  assert.equal(named.status, 200, JSON.stringify(named.data));
  assert.equal(named.data.created, true);
  const shown = (await read(900)).data.tag_badges;
  assert.equal(shown.length, 1);
  assert.equal(shown[0].name, 'Blue Archive');
  assert.equal(shown[0].tier, 'top10');
  assert.equal((await mine(visitor)).data.badges.length, 0, 'the visitor got nothing for themselves');
  assert.equal(rows('SELECT scanned_by FROM tag_holders WHERE user_id = 900')[0].scanned_by, 500, 'marked as read by the visitor');

  // another badge for a person who already has the badge named: no naming needed; another visitor can update the numbers
  const other = await login(600);
  const upd = await claimFor(other, 900, { tier: 'top10', rank: 8, count: 2000 });
  assert.equal(upd.status, 200, JSON.stringify(upd.data));
  assert.equal((await read(900)).data.tag_badges[0].tier, 'top10');
  assert.equal(rows('SELECT scanned_by FROM tag_holders WHERE user_id = 900')[0].scanned_by, 600);
});

test('a visitor never overwrites what the person claimed themselves; the person\'s own claim takes over', async () => {
  danbooru.add(700, 'person_seven', 20, 'Member');
  const owner = await login(600);
  await nameIt(owner);
  const own = await claim(owner, { tier: 'top3', rank: 3, count: 3000 });
  assert.equal(own.status, 200);
  const visitor = await login(500);
  const r = await claimFor(visitor, 600, { tier: 'top10', rank: 9, count: 1100 });
  assert.equal(r.status, 200);
  assert.equal(r.data.kept, true);
  assert.equal(r.data.holder.tier, 'top3');
  assert.equal((await read(600)).data.tag_badges[0].count, 3000);
  assert.equal(rows('SELECT scanned_by FROM tag_holders WHERE user_id = 600')[0].scanned_by, null);

  // a badge a visitor read for somebody: when the person claims it, it is theirs
  const mid = await claimFor(visitor, 700, { name: 'Blue Archive 2', icon: ICON2, tag: 'genshin_impact' });
  assert.equal(mid.status, 200, JSON.stringify(mid.data));
  const person = await login(700);
  const mineNow = (await mine(person)).data.badges;
  assert.equal(mineNow.length, 1, 'the person sees it in their own list (and can hide or remove it)');
  const taken = await claim(person, { tag: 'genshin_impact', tier: 'top10', rank: 9, count: 1900 });
  assert.equal(taken.status, 200);
  assert.equal(rows('SELECT scanned_by FROM tag_holders WHERE user_id = 700')[0].scanned_by, null);
  // and the person can hide it, like any of their badges
  const hid = await person.c.call('POST', '/api/tag-badge/visibility', { user_id: 700, passkey: person.key, tag: 'genshin_impact', hidden: true });
  assert.equal(hid.status, 200);
  assert.equal((await read(700)).data.tag_badges.length, 0);
});

test('a person can remove a badge a visitor read for them', async () => {
  danbooru.add(800, 'person_eight', 20, 'Member');
  const visitor = await login(500);
  await claimFor(visitor, 800, { name: 'Blue Archive', icon: ICON });
  const person = await login(800);
  assert.equal((await release(person, 'blue_archive')).data.released, true);
  assert.equal((await read(800)).data.tag_badges.length, 0);
});

test('reading others has the same limits: a usable target, at most 80 badges per person, and the tier rules', async () => {
  const visitor = await login(500);
  assert.equal((await claimFor(visitor, 'abc')).status, 400);
  assert.equal((await claimFor(visitor, -5)).status, 400);
  assert.equal((await claimFor(visitor, 900, { tier: 'top1', rank: 4, name: 'X', icon: ICON })).status, 422, 'a wrong tier is refused as for anybody');
  // the 80 cap counts the target's badges
  const t = now();
  for (let i = 0; i < 80; i++) sql('INSERT OR IGNORE INTO tag_badges (tag, category, name, icon, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', 'tag_' + i, 'copyright', 'T' + i, ICON, t, t);
  for (let i = 0; i < 80; i++) sql('INSERT INTO tag_holders (user_id, tag, count, total, rank, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 901, 'tag_' + i, 1500, 100000, null, 'share', t, t);
  const full = await claimFor(visitor, 901, { name: 'Blue Archive', icon: ICON });
  assert.equal(full.status, 422);
  assert.equal(full.data.error, 'too_many');
});

test('who read a badge survives a backup', async () => {
  const visitor = await login(500);
  await claimFor(visitor, 900, { name: 'Blue Archive', icon: ICON });
  const text = JSON.stringify(await buildBackup(env, { includeHistory: true }));
  sql('DELETE FROM tag_holders');
  const back = await decodeBackupText(text);
  const out = await restoreBackup(env, back.backup, 'replace');
  assert.ok(out);
  assert.equal(rows('SELECT scanned_by FROM tag_holders WHERE user_id = 900')[0].scanned_by, 500);
});

test('a database that already has tag_holders (without scanned_by) gets the column by itself', async () => {
  const fresh = makeEnv();
  fresh.PROFILES_DB.raw.exec('DROP TABLE IF EXISTS tag_holders');
  fresh.PROFILES_DB.raw.exec('CREATE TABLE tag_holders (user_id INTEGER NOT NULL, tag TEXT NOT NULL, count INTEGER NOT NULL, total INTEGER, rank INTEGER, tier TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, tag))');
  fresh.PROFILES_DB.raw.prepare("INSERT INTO tag_holders (user_id, tag, count, total, rank, tier, created_at, updated_at) VALUES (1, 'old_tag', 1200, 90000, NULL, 'share', 1, 1)").run();
  const c = makeClient(fresh);
  assert.equal((await c.call('GET', '/api/profile/1')).status, 200);
  const cols = fresh.PROFILES_DB.raw.prepare('PRAGMA table_info(tag_holders)').all().map((r) => r.name);
  assert.ok(cols.includes('scanned_by'));
  assert.equal(fresh.PROFILES_DB.raw.prepare('SELECT COUNT(*) AS n FROM tag_holders').get().n, 1, 'the old rows are still there');
});

// ------------------------------------------------------------------ 2.3.0: Re-grade (the admin button and the bot's one-time pass)

function seedHolder(user, tag, category, over = {}) {
  const row = { count: 2000, total: 6000, rank: null, uploaders: null, tier: 'honorary', honorary: 1, ...over };
  sql('INSERT OR IGNORE INTO tag_badges (tag, category, name, icon, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)', tag, category, tag, ICON);
  sql('INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 1)', user, tag, row.count, row.total, row.rank, row.uploaders, row.tier, row.honorary);
}
const holderRow = (user, tag) => rows('SELECT tier, honorary, updated_at FROM tag_holders WHERE user_id = ? AND tag = ?', user, tag)[0];

test('Re-grade: "honorary" with the normal requirement met becomes the tier the share proves; real honorary and good tiers stay; nothing is taken away', async () => {
  await login(500); // makes the tables
  seedHolder(500, 'both_a', 'copyright'); // 2,000 of 6,000 (a third and more), 1,000 needed: place 2 or better is proven (top 3)
  seedHolder(500, 'both_b', 'copyright', { count: 3000, total: 6000 }); // half of the tag: place 1
  seedHolder(500, 'real_honorary', 'character', { count: 100, total: 250 }); // below the normal 150: stays honorary
  seedHolder(500, 'good_tier', 'copyright', { count: 1500, total: 200000, rank: 7, tier: 'top10', honorary: 0 }); // nothing to fix
  seedHolder(500, 'lost_it', 'copyright', { count: 400, total: 90000, rank: 3, tier: 'top3', honorary: 0 }); // below 1,000: the numbers no longer earn anything: kept as it is
  seedHolder(500, 'wrong_mark', 'copyright', { count: 1500, total: 200000, rank: 2, tier: 'top3', honorary: 1 }); // the mark says over a third: it is not (0.75%): the mark goes, the tier stays
  const ad = await admin();
  const r = await ad.admin('POST', 'tag-badges/regrade', {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.checked, 6);
  assert.equal(r.data.changed, 3);
  assert.equal(r.data.kept, 1);
  assert.equal(r.data.next, null, 'the end was reached');
  assert.deepEqual(holderRow(500, 'both_a').tier, 'top3');
  assert.equal(holderRow(500, 'both_a').honorary, 1, 'it is still over a third of the tag');
  assert.equal(holderRow(500, 'both_b').tier, 'top1');
  assert.equal(holderRow(500, 'real_honorary').tier, 'honorary');
  assert.equal(holderRow(500, 'good_tier').tier, 'top10');
  assert.equal(holderRow(500, 'lost_it').tier, 'top3', 'never taken away here');
  assert.deepEqual([holderRow(500, 'wrong_mark').tier, holderRow(500, 'wrong_mark').honorary], ['top3', 0]);
  assert.equal(r.data.moves['honorary+honorary -> top3+honorary'], 1);
  // a second run has nothing left to change
  const again = await ad.admin('POST', 'tag-badges/regrade', {});
  assert.equal(again.data.changed, 0);
});

test('Re-grade works in chunks (a cursor) and needs the admin', async () => {
  await login(500);
  for (let i = 0; i < 7; i += 1) seedHolder(500 + i, 'chunk_tag', 'copyright', { count: 3000, total: 6000 });
  const { regradeBadges } = await import('../src/tagbadges.js');
  const a = await regradeBadges(env, { limit: 3 });
  assert.deepEqual([a.checked, a.changed], [3, 3]);
  assert.ok(Array.isArray(a.next));
  const b = await regradeBadges(env, { after: a.next, limit: 3 });
  assert.deepEqual([b.checked, b.changed], [3, 3]);
  const c = await regradeBadges(env, { after: b.next, limit: 3 });
  assert.deepEqual([c.checked, c.changed, c.next], [1, 1, null]);
  assert.equal(rows("SELECT COUNT(*) AS n FROM tag_holders WHERE tier = 'top1'")[0].n, 7);
  const anon = await makeClient(env).admin('POST', 'tag-badges/regrade', {});
  assert.ok(anon.status === 401 || anon.status === 403, 'not for visitors: ' + anon.status);
});

// ------------------------------------------------------------------ 2.3.0: Re-grade, step two: the census (wrongly ranked badges, the retired "1% of the posts" rule)

function seedRanking(tag, hist, { total = 200000, snap = total } = {}) {
  const n = hist.reduce((a, e) => a + e[1], 0);
  sql("INSERT OR REPLACE INTO tag_census (tag, category, state, total, scanned, last_id, uploaders, hist, snap_posts, requested_at, finished_at, next_at, updated_at) VALUES (?, 'copyright', 'done', ?, ?, 1, ?, ?, ?, 1, 1, 1, 1)",
    tag, total, total, n, JSON.stringify(hist), snap);
}
const full = (user, tag) => rows('SELECT tier, honorary, rank, uploaders, scanned_by, updated_at FROM tag_holders WHERE user_id = ? AND tag = ?', user, tag)[0];
const botOn = () => env.KEYS_DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('scan_on', '1')").run();

test('Re-grade, census step: a badge far from the top is corrected from the ranking (tie rule), a top-15 place and a ranking that no longer supports it are only flagged, nothing is taken away', async () => {
  await login(600); // makes the tables
  // 5,000 uploaders: 40 made more than 1,500, one has exactly 1,500, the rest made 1,000
  seedRanking('deep_tag', [[2000, 40], [1500, 1], [1000, 4959]]);
  seedHolder(600, 'deep_tag', 'copyright', { count: 1500, total: 200000, rank: 9, tier: 'top10', honorary: 0 }); // really place 41 of 5,000: top 1%
  // a tie: 3,000 uploads shared by two people behind one person with 5,000: place 2 for both (not 3)
  seedRanking('tie_tag', [[5000, 1], [3000, 2], [1000, 30]]);
  seedHolder(601, 'tie_tag', 'copyright', { count: 3000, total: 200000, rank: 3, tier: 'top3', honorary: 0 }); // top 15: only flagged
  seedHolder(602, 'tie_tag', 'copyright', { count: 3000, total: 200000, rank: 3, tier: 'top3', honorary: 0 });
  sql('UPDATE tag_holders SET scanned_by = NULL WHERE user_id = 602'); // 602 claimed it themselves: their own script keeps it up to date
  // the retired rule: a "share" badge in a tag where the person is place 20 of 300: no tier in these rules (kept, flagged)
  seedRanking('share_tag', [[5000, 19], [1500, 1], [1000, 280]]);
  seedHolder(603, 'share_tag', 'copyright', { count: 1500, total: 150000, rank: null, tier: 'share', honorary: 0 });
  sql('UPDATE tag_holders SET scanned_by = NULL WHERE user_id = 603');
  // the retired rule, tag never counted: only a real check can say
  seedHolder(604, 'unknown_tag', 'copyright', { count: 1500, total: 150000, rank: null, tier: 'share', honorary: 0 });
  sql('UPDATE tag_holders SET scanned_by = NULL WHERE user_id = 604');
  const ad = await admin();
  const r = await ad.admin('POST', 'tag-badges/regrade', {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.checked, 5);
  assert.deepEqual(r.data.census, { fixed: 1, live: 3, owner: 1, undecided: 0, none: 1 });
  const a = full(600, 'deep_tag');
  assert.deepEqual([a.tier, a.rank, a.uploaders], ['top1pct', 41, 5000], 'place 41 of 5,000 uploaders is within 1%');
  assert.deepEqual([full(601, 'tie_tag').tier, full(601, 'tie_tag').rank], ['top3', 3], 'a top 15 place is not decided from an old ranking');
  assert.equal(full(603, 'share_tag').tier, 'share', 'the retired badge is not taken away here');
  assert.equal(full(604, 'unknown_tag').tier, 'share');
  assert.equal(r.data.wanted_scan, 3, 'the bot-given top 15 badge, the old 1% badge of 603 and of 604; 602 is left to their own script');
  assert.equal(r.data.scan.bot_on, false, 'the bot is off: nobody is queued');
  assert.equal(r.data.scan.queued, 0);
  assert.equal(rows('SELECT COUNT(*) AS n FROM tag_holders')[0].n, 5, 'nothing was removed');
  assert.equal(r.data.moves['top10 -> top1pct'], 1);
});

test('Re-grade, census step: a badge written after the fix is not looked at again; the cut is set once', async () => {
  await login(600);
  seedRanking('tie_tag', [[5000, 1], [3000, 2], [1000, 30]]);
  const ad = await admin();
  const first = await ad.admin('POST', 'tag-badges/regrade', {});
  assert.equal(first.status, 200);
  const cut = Number(env.KEYS_DB.raw.prepare("SELECT value FROM settings WHERE key = 'rank_fix_230'").get().value);
  assert.ok(cut > 0);
  seedHolder(601, 'tie_tag', 'copyright', { count: 3000, total: 200000, rank: 3, tier: 'top3', honorary: 0 });
  sql('UPDATE tag_holders SET updated_at = ? WHERE user_id = 601', cut + 5); // written by a scan or claim after the fix
  seedHolder(602, 'tie_tag', 'copyright', { count: 3000, total: 200000, rank: 3, tier: 'top3', honorary: 0 }); // written long before
  const r = await ad.admin('POST', 'tag-badges/regrade', {});
  assert.equal(r.data.wanted_scan, 1);
  assert.equal(r.data.census.live, 1);
  assert.equal(Number(env.KEYS_DB.raw.prepare("SELECT value FROM settings WHERE key = 'rank_fix_230'").get().value), cut, 'the cut stays');
});

test('Re-grade, census step: with the bot on, the flagged script users are queued into a priority scan of their own; others are only counted', async () => {
  await login(600); // 600 is a script user (has a passkey)
  seedRanking('tie_tag', [[5000, 1], [3000, 2], [1000, 30]]);
  seedHolder(600, 'tie_tag', 'copyright', { count: 3000, total: 200000, rank: 3, tier: 'top3', honorary: 0 });
  seedHolder(777, 'tie_tag', 'copyright', { count: 3000, total: 200000, rank: 3, tier: 'top3', honorary: 0 }); // somebody the bot met once, no script
  botOn();
  const ad = await admin();
  const r = await ad.admin('POST', 'tag-badges/regrade', {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.wanted_scan, 2);
  assert.equal(r.data.scan.bot_on, true);
  assert.equal(r.data.scan.queued, 1);
  assert.equal(r.data.scan.others, 1);
  const job = rows("SELECT id, kind, trigger, status, total FROM scan_jobs WHERE trigger = 'regrade'")[0];
  assert.deepEqual([job.kind, job.trigger, job.status, job.total], ['new', 'regrade', 'running', 1]);
  assert.deepEqual(rows('SELECT user_id, state FROM scan_queue WHERE job_id = ?', job.id).map((q) => [q.user_id, q.state]), [[600, 'todo']]);
  // pressing it again does not make a second job or a second entry
  await ad.admin('POST', 'tag-badges/regrade', {});
  assert.equal(rows("SELECT COUNT(*) AS n FROM scan_jobs WHERE trigger = 'regrade'")[0].n, 1);
  assert.equal(rows('SELECT COUNT(*) AS n FROM scan_queue WHERE job_id = ?', job.id)[0].n, 1);
});
