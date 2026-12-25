// Script 2.2.0, the late additions: flavor text, "approve now" for badge requests, a new member scanned at once (manual passkeys).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, restoreBackup } from '../src/backup.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

const SECRET = 'correct-horse-battery-staple-0123456789';
const ICON = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
const ICON2 = 'https://cdn.donmai.us/original/cc/dd/ccddeeff001122334455667788990011.png';
let env, danbooru;
beforeEach(() => {
  env = makeEnv({ ADMIN_SECRET: SECRET });
  danbooru = new MockDanbooru();
  danbooru.install();
  for (const id of [700, 800, 900]) danbooru.add(id, 'member_' + id, 20, 'Member');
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
const claim = (u, body = {}) => u.c.call('POST', '/api/tag-badge/claim', { user_id: u.id, passkey: u.key, tag: 'blue_archive', category: 'copyright', count: 1340, total: 100000, rank: 7, tier: 'top10', ...body });
const burRequest = (u, body) => u.c.call('POST', '/api/bur/request', { user_id: u.id, passkey: u.key, tag: 'blue_archive', ...body });
const burVote = (u, request_id, vote) => u.c.call('POST', '/api/bur/vote', { user_id: u.id, passkey: u.key, request_id, vote });
const burList = () => makeClient(env).call('GET', '/api/bur');
const badge = (tag = 'blue_archive') => env.PROFILES_DB.raw.prepare('SELECT * FROM tag_badges WHERE tag = ?').get(tag);
const rows = (q, ...a) => env.PROFILES_DB.raw.prepare(q).all(...a);
const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);
const now = () => Math.floor(Date.now() / 1000);

// ------------------------------------------------------------------ flavor text

test('the first holder can give the badge a flavor text; old badges have none; everybody sees it on the badge', async () => {
  const a = await login(500);
  const r = await claim(a, { name: 'Blue Archive', icon: ICON, flavor: '  "Sensei,   we   have   a   problem."  ' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.badge.flavor, '"Sensei, we have a problem."', 'tidied like a name');
  assert.equal(r.data.holder.flavor, r.data.badge.flavor);
  const pub = (await makeClient(env).call('GET', '/api/profile/500')).data;
  assert.equal(pub.tag_badges[0].flavor, '"Sensei, we have a problem."');
  // too long: cut at 160 characters
  const b = await login(600);
  const long = await claim(b, { tag: 'rare_series', category: 'copyright', name: 'Rare', icon: ICON, flavor: 'x'.repeat(400) });
  assert.equal(long.data.badge.flavor.length, 160);
  // a badge made by an older script (no flavor field) simply has none
  const c = await login(700);
  const old = await claim(c, { tag: 'old_series', name: 'Old', icon: ICON });
  assert.equal(old.data.badge.flavor, '');
});

test('a badge update request can add or change the flavor text; a request from an older script leaves it alone', async () => {
  const a = await login(500);
  const b = await login(600);
  await claim(a, { name: 'Blue Archive', icon: ICON });
  // only the flavor text changes (the form sends the current name and icon)
  const req = await burRequest(b, { name: 'Blue Archive', icon: ICON, flavor: 'Kivotos remembers.' });
  assert.equal(req.status, 200, JSON.stringify(req.data));
  assert.equal(req.data.request.old_flavor, '');
  assert.equal(req.data.request.new_flavor, 'Kivotos remembers.');
  // the very same request again is a duplicate, and nothing at all changed is refused
  const c = await login(700);
  assert.equal((await burRequest(c, { name: 'Blue Archive', icon: ICON, flavor: 'Kivotos remembers.' })).data.error, 'duplicate');
  assert.equal((await burRequest(c, { name: 'Blue Archive', icon: ICON })).data.error, 'no_change', 'no flavor sent = flavor unchanged, and the name and icon are the same');
  // an older script sends a new name and no flavor: it changes other things, so it does not compete with the flavor text
  const rival = await burRequest(c, { name: 'Blue Archive!', icon: ICON2 });
  assert.equal(rival.status, 200, JSON.stringify(rival.data));
  assert.equal(rival.data.request.new_flavor, '', 'shown as it is now');
  const ad = await admin();
  assert.equal((await ad.admin('POST', `bur/${req.data.request.id}/approve`, {})).status, 200);
  assert.equal(badge().flavor, 'Kivotos remembers.');
  assert.equal(badge().name, 'Blue Archive');
  // the name and icon request is left standing, and winning it later keeps the new flavor text
  assert.equal(rows('SELECT status FROM bur_requests WHERE id = ?', rival.data.request.id)[0].status, 'open');
  assert.equal((await ad.admin('POST', `bur/${rival.data.request.id}/approve`, {})).status, 200);
  assert.equal(badge().name, 'Blue Archive!');
  assert.equal(badge().flavor, 'Kivotos remembers.');
  // another round: a request without a flavor field applied later keeps the flavor
  const d = await login(800);
  const later = await burRequest(d, { name: 'Blue Archive Fans', icon: ICON });
  assert.equal(later.status, 200, JSON.stringify(later.data));
  assert.equal((await ad.admin('POST', `bur/${later.data.request.id}/approve`, {})).status, 200);
  assert.equal(badge().name, 'Blue Archive Fans');
  assert.equal(badge().flavor, 'Kivotos remembers.', 'the flavor survived a request that did not mention it');
  // a request can also clear the flavor text
  const e = await login(900);
  const clear = await burRequest(e, { name: 'Blue Archive Fans', icon: ICON, flavor: '' });
  assert.equal(clear.status, 200, JSON.stringify(clear.data));
  await ad.admin('POST', `bur/${clear.data.request.id}/approve`, {});
  assert.equal(badge().flavor, '');
});

test('flavor text of a badge by the admin, of a medal (only the admin), and in the backup', async () => {
  const ad = await admin();
  const a = await login(500);
  await claim(a, { name: 'Blue Archive', icon: ICON });
  const saved = await ad.admin('PUT', 'tag-badges/blue_archive', { name: 'Blue Archive', icon: ICON, category: 'copyright', flavor: 'Told by the admin.' });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.badge.flavor, 'Told by the admin.');
  const keep = await ad.admin('PUT', 'tag-badges/blue_archive', { name: 'Blue Archive 2' });
  assert.equal(keep.data.badge.flavor, 'Told by the admin.', 'a field the editor did not send stays');
  // medals: a definition has a flavor text, only the admin sets it
  const medals = (await ad.admin('GET', 'medals')).data.medals;
  const first = medals.find((m) => m.id === 'uploads');
  assert.equal(first.flavor, '');
  const put = await ad.admin('PUT', 'medals/' + first.id, { ...first, flavor: 'Seen everywhere.' });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal(put.data.medal.flavor, 'Seen everywhere.');
  const again = await ad.admin('PUT', 'medals/' + first.id, { name: first.name, kind: first.kind, source: first.source, req: first.req, levels: first.levels, icons: first.icons });
  assert.equal(again.data.medal.flavor, 'Seen everywhere.', 'a form that does not send it keeps it');
  const pub = (await makeClient(env).call('GET', '/api/profile/500')).data;
  assert.equal(pub.medal_defs.find((m) => m.id === first.id).flavor, 'Seen everywhere.');
  // the backup carries both
  const back = await buildBackup(env, { includeHistory: false });
  assert.equal(back.tag_badges[0].flavor, 'Told by the admin.');
  assert.equal(back.medal_defs.find((m) => m.id === first.id).flavor, 'Seen everywhere.');
  sql("UPDATE tag_badges SET flavor = ''");
  sql("UPDATE medal_defs SET flavor = ''");
  await restoreBackup(env, JSON.parse(JSON.stringify(back)), { mode: 'merge' });
  assert.equal(badge().flavor, 'Told by the admin.');
  assert.equal(rows('SELECT flavor FROM medal_defs WHERE id = ?', first.id)[0].flavor, 'Seen everywhere.');
});

test('a database from before flavor text gets the columns by itself', async () => {
  const old = makeEnv();
  old.PROFILES_DB.raw.exec("CREATE TABLE tag_badges (tag TEXT PRIMARY KEY, category TEXT NOT NULL, name TEXT NOT NULL, icon TEXT NOT NULL, named_by INTEGER, named_by_name TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);");
  old.PROFILES_DB.raw.exec("INSERT INTO tag_badges VALUES ('old_tag', 'copyright', 'Old', 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png', 1, 'x', 1, 1);");
  assert.equal((await makeClient(old).call('GET', '/api/profile/500')).status, 200, 'the first request builds the rest of the schema');
  old.PROFILES_DB.raw.exec("INSERT INTO tag_holders (user_id, tag, count, total, rank, tier, created_at, updated_at) VALUES (500, 'old_tag', 1500, 90000, 3, 'top3', 1, 1);");
  const r = await makeClient(old).call('GET', '/api/profile/500');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.tag_badges[0].tag, 'old_tag');
  assert.equal(r.data.tag_badges[0].flavor, '');
  assert.ok(old.PROFILES_DB.raw.prepare("SELECT flavor FROM medal_defs LIMIT 1").get(), 'the medal list has the column too');
});

// ------------------------------------------------------------------ approve now

test('"approve now": the admin settles an open rename at once, throws out its rivals, and it also works for exclude and restore votes', async () => {
  const a = await login(500);
  const b = await login(600);
  const c = await login(700);
  await claim(a, { name: 'Blue Archive', icon: ICON });
  const one = (await burRequest(b, { name: 'Blue Archive 2', icon: ICON2 })).data.request;
  const two = (await burRequest(c, { name: 'Blue Archive 3', icon: ICON })).data.request;
  await burVote(a, one.id, 'up');
  assert.equal((await burList()).data.requests.filter((r) => r.status === 'open').length, 2);
  const ad = await admin();
  assert.equal((await ad.admin('POST', 'bur/999/approve', {})).status, 404);
  const ok = await ad.admin('POST', `bur/${one.id}/approve`, {});
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(badge().name, 'Blue Archive 2');
  assert.equal(badge().icon, ICON2);
  const list = (await burList()).data.requests;
  assert.equal(list.find((r) => r.id === one.id).status, 'applied');
  assert.equal(list.find((r) => r.id === one.id).score, 1, 'the votes so far are kept as the score');
  assert.equal(list.find((r) => r.id === two.id).status, 'rejected');
  assert.equal((await ad.admin('POST', `bur/${one.id}/approve`, {})).status, 409, 'an already decided request cannot be approved again');
  assert.equal((await ad.admin('POST', `bur/${two.id}/reject`, {})).status, 409);

  // exclude: the tag goes out of the badges at once
  const ex = (await burRequest(b, { kind: 'exclude', tag: 'blue_archive', reason: 'too common' })).data.request;
  assert.equal((await ad.admin('POST', `bur/${ex.id}/approve`, {})).status, 200);
  assert.ok(rows("SELECT * FROM tag_exclusions WHERE tag = 'blue_archive'").length === 1);
  assert.equal((await makeClient(env).call('GET', '/api/profile/500')).data.tag_badges.length, 0, 'the badge is hidden from the profile');
  // restore
  const back = (await burRequest(c, { kind: 'restore', tag: 'blue_archive' })).data.request;
  assert.equal((await ad.admin('POST', `bur/${back.id}/approve`, {})).status, 200);
  assert.equal(rows("SELECT * FROM tag_exclusions WHERE tag = 'blue_archive'").length, 0);
  // it needs the admin
  assert.equal((await makeClient(env).admin('POST', `bur/${ex.id}/approve`, {})).status, 401);
});

test('"approve now" refuses an exclude vote for a tag that is out already', async () => {
  const a = await login(500);
  const b = await login(600);
  await claim(a, { name: 'Blue Archive', icon: ICON });
  const first = (await burRequest(b, { kind: 'exclude', tag: 'blue_archive' })).data.request;
  const ad = await admin();
  sql("INSERT INTO tag_exclusions (tag, category, excluded_by, created_at) VALUES ('blue_archive', 'copyright', 'admin', 1)");
  const r = await ad.admin('POST', `bur/${first.id}/approve`, {});
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'no_longer_fits');
});
