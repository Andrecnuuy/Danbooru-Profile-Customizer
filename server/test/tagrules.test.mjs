// Tag rules per category, honorary badges, tags voted out and back in, the open-votes count (script 2.2.0).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, decodeBackupText, restoreBackup } from '../src/backup.js';
import { cleanClaim } from '../src/tagbadges.js';
import { DEFAULT_RULES, honoraryCount, honoraryFor, judge, cleanRules, needFor, ownFromTop, pickCandidates, provableRank, rankFromHist, regularVerdict, uploaderBounds } from '../src/tagrules.js';
import { placeIn } from '../src/scanner.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.install();
  danbooru.add(700, 'third_voter', 20, 'Member');
  danbooru.add(800, 'fourth_voter', 20, 'Member');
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
const call = (u, path, body = {}) => u.c.call('POST', path, { user_id: u.id, passkey: u.key, ...body });
const claim = (u, body = {}) => call(u, '/api/tag-badge/claim', { tag: 'blue_archive', category: 'copyright', count: 1340, total: 100000, rank: 7, tier: 'top10', name: 'Blue Archive', icon: ICON, ...body });
const request = (u, body) => call(u, '/api/bur/request', body);
const vote = (u, request_id, v) => call(u, '/api/bur/vote', { request_id, vote: v });
const read = (id) => makeClient(env).call('GET', '/api/profile/' + id);
const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);
const rows = (q, ...a) => env.PROFILES_DB.raw.prepare(q).all(...a);
const now = () => Math.floor(Date.now() / 1000);
const endRound = async () => { sql("UPDATE bur_requests SET ends_at = ? WHERE status = 'open'", now() - 5); await makeClient(env).call('GET', '/api/bur/count'); };

// ------------------------------------------------------------------ the numbers

test('the default rules are the numbers he chose', () => {
  assert.deepEqual(DEFAULT_RULES, {
    artist: { min: 100, honorary: 100, pct: 0, plus: false },
    copyright: { min: 1000, honorary: 500, pct: 0, plus: false },
    character: { min: 150, honorary: 75, pct: 0, plus: false },
    general: { min: 200, honorary: 250, pct: 0.1, plus: true },
    meta: { min: 500, honorary: 100, pct: 0, plus: false },
  });
  assert.deepEqual(cleanRules({ artist: { min: 0, honorary: 'x' }, meta: { min: 7, honorary: 3, pct: 1.5 } }).meta, { min: 7, honorary: 3, pct: 1.5, plus: false }, 'good numbers are kept; a category saved without "plus" keeps meaning "the bigger of the two"');
  assert.equal(cleanRules({ meta: { min: 7, honorary: 3, pct: 99 } }).meta.pct, 0, 'a silly percentage falls back');
  assert.deepEqual(cleanRules({ artist: { min: 0, honorary: 'x' } }).artist, DEFAULT_RULES.artist, 'silly ones fall back');
});

test('the percent rule (2.3.0): general needs 200 PLUS 0.1% of all the posts of the tag; a rule saved without "plus" still means the bigger of the two', () => {
  const r = DEFAULT_RULES; // general: 200 uploads + 0.1% of the tag
  assert.equal(needFor(r, 'general', 100000), 300, 'a small tag: 200 + 100');
  assert.equal(needFor(r, 'general', 500000), 700, '2boys (about 500,000 posts): 200 + 500');
  assert.equal(needFor(r, 'general', 1000000), 1200, 'a big tag: 200 + 0.1% of it');
  assert.equal(needFor(r, 'general', 7000000), 7200, 'a huge tag: nobody');
  assert.equal(needFor(r, 'general', null), null, 'cannot be decided without the total');
  assert.equal(needFor(r, 'copyright', null), 1000, 'no percentage: just the base number');
  const old = cleanRules({ general: { min: 300, honorary: 250, pct: 0.2 } });
  assert.equal(old.general.plus, false);
  assert.equal(needFor(old, 'general', 100000), 300, 'saved before 2.3.0: the bigger of 300 and 0.2%');
  assert.equal(needFor(old, 'general', 1000000), 2000);
  assert.equal(judge(r, 'general', { count: 1100, total: 1000000, rank: 1 }).tier, null, '1100 is not enough for a tag with a million posts');
  assert.equal(judge(r, 'general', { count: 1200, total: 1000000, rank: 1 }).tier, 'top1');
  assert.equal(judge(r, 'general', { count: 320, total: 100000, rank: 4 }).tier, 'top10');
  assert.equal(judge(r, 'general', { count: 699, total: 500000, rank: 100 }).tier, null, '2boys: 699 is one short');
  assert.equal(judge(r, 'general', { count: 700, total: 500000, rank: 100, uploaders: 10800 }).tier, 'top1pct', '2boys: place 100 of 10,800 uploaders with 700 posts');
  assert.equal(judge(r, 'general', { count: 700, total: 500000, rank: 130, uploaders: 10800 }).tier, 'top5pct', '2boys: place 130 (1.2%) is the top 5% now');
  assert.equal(judge(r, 'general', { count: 150, total: 300, rank: 1 }).tier, null, 'honorary needs 250 for general, which is more than the normal 200 now: a small tag cannot be honorary');
  assert.equal(judge(r, 'general', { count: 1500, total: null, rank: 1 }).tier, null);
});

test('2.3.0: saved general rules that still have the old default numbers move to 200 + 0.1%; changed ones are left alone', async () => {
  const { getRules } = await import('../src/tagrules.js');
  const saveRaw = (rules) => env.KEYS_DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('tag_rules', ?)").run(JSON.stringify(rules));
  const oldAll = { artist: { min: 100, honorary: 100, pct: 0 }, copyright: { min: 1000, honorary: 500, pct: 0 }, character: { min: 150, honorary: 75, pct: 0 }, general: { min: 300, honorary: 250, pct: 0.2 }, meta: { min: 500, honorary: 100, pct: 0 } };
  await makeClient(env).call('GET', '/api/tag-rules'); // makes the tables
  saveRaw(oldAll);
  const a = await getRules(env);
  assert.deepEqual(a.general, { min: 200, honorary: 250, pct: 0.1, plus: true });
  assert.deepEqual(a.meta, { min: 500, honorary: 100, pct: 0, plus: false });
  assert.deepEqual(JSON.parse(env.KEYS_DB.raw.prepare("SELECT value FROM settings WHERE key = 'tag_rules'").get().value).general, { min: 200, honorary: 250, pct: 0.1, plus: true }, 'and it is kept');
  // somebody (the admin) changed the numbers: they stay exactly as saved, meaning "the bigger of the two"
  saveRaw({ ...oldAll, general: { min: 250, honorary: 250, pct: 0.2 } });
  const b = await getRules(env);
  assert.deepEqual(b.general, { min: 250, honorary: 250, pct: 0.2, plus: false });
  // after the move, saving "plus" off by hand sticks
  saveRaw({ ...oldAll, general: { min: 300, honorary: 250, pct: 0.2, plus: false } });
  assert.equal((await getRules(env)).general.min, 300, 'an explicit "plus: false" is a deliberate choice, not an old default');
});

test('the fast scan picks candidates from frequency x uploads and drops the rest', () => {
  const r = DEFAULT_RULES;
  const items = [
    { tag: 'one_girl', total: 7000000, frequency: 0.9 },     // estimate 2700 but needs 14000: out
    { tag: 'ponytail', total: 400000, frequency: 0.3 },      // estimate 900, needs 800: in
    { tag: 'rare_pose', total: 5000, frequency: 0.2 },       // estimate 600, needs 300: in
    { tag: 'tiny_tag', total: 100, frequency: 1 },           // the whole tag is smaller than any badge needs: out
    { tag: 'barely', total: 400000, frequency: 0.03 },       // estimate 90, needs 800 (half is 400): out
    { tag: 'english_commentary', total: 5000, frequency: 0.9 }, // blocked word: out
    { tag: 'no_numbers', total: 90000 },                      // no frequency: kept as "unknown"
  ];
  const got = pickCandidates(r, 'general', items, 3000);
  assert.deepEqual(got.map((c) => c.tag), ['ponytail', 'rare_pose', 'no_numbers']);
  assert.equal(got[0].estimate, 900);
  assert.equal(got[2].estimate, null);
  assert.equal(pickCandidates(r, 'general', items, 3000, { max: 1 }).filter((c) => c.estimate !== null).length, 1);
  assert.deepEqual(pickCandidates(r, 'copyright', [{ tag: 'blue_archive', total: 100000, frequency: 0.5 }], 3000).map((c) => c.estimate), [1500]);
  assert.deepEqual(pickCandidates(r, 'copyright', [{ tag: 'blue_archive', total: 100000, frequency: 0.1 }], 3000), [], 'estimate 300 is under half of 1000');
});

test('honorary needs the minimum uploads AND more than 33% of the posts', () => {
  const r = DEFAULT_RULES;
  assert.equal(honoraryFor(r, 'copyright', 600, 700), true, '85.7%');
  assert.equal(honoraryFor(r, 'meta', 330, 1000), false, 'exactly 33% is not more than 33%');
  assert.equal(honoraryFor(r, 'meta', 331, 1000), true);
  assert.equal(honoraryFor(r, 'copyright', 500, 1515), true, 'the honorary minimum and just over a third');
  assert.equal(honoraryFor(r, 'copyright', 500, 1516), false, 'under a third');
  assert.equal(honoraryCount(r, 'copyright', 1516), 501, 'the least uploads that make an honorary badge of a tag this size');
  assert.equal(honoraryCount(r, 'copyright', 900), 500, 'the category minimum when it is the bigger one');
  assert.equal(honoraryCount(r, 'copyright', null), null);
  assert.equal(honoraryFor(r, 'character', 80, 200), true, 'character: honorary from 75');
  assert.equal(honoraryFor(r, 'copyright', 499, 520), false, 'under the honorary minimum');
  assert.equal(honoraryFor(r, 'copyright', 600, null), false, 'the total of the tag must be known');
  assert.deepEqual(judge(r, 'copyright', { count: 600, total: 700, rank: 1 }), { tier: 'honorary', honorary: true, exact: true }, 'under the normal minimum: only honorary');
  assert.deepEqual(judge(r, 'copyright', { count: 1500, total: 1600, rank: 1 }), { tier: 'top1', honorary: true, exact: true }, 'both: the normal tier stays, the honorary mark is added');
  assert.deepEqual(judge(r, 'copyright', { count: 600, total: 5000, rank: 2 }), { tier: null, honorary: false, exact: true });
  assert.deepEqual(judge(r, 'artist', { count: 100, total: 90000, rank: 30, uploaders: 3000 }), { tier: 'top1pct', honorary: false, exact: true }, 'artist: 100 is enough, rank 30 of 3000 is the top 1%');
  assert.deepEqual(judge(r, 'character', { count: 160, total: 12000, rank: 5, uploaders: null }), { tier: 'top10', honorary: false, exact: true });
  assert.deepEqual(judge(r, 'character', { count: 149, total: 12000, rank: 5, uploaders: null }), { tier: null, honorary: false, exact: true }, 'character: 150 for a normal badge');
  assert.deepEqual(judge(r, 'character', { count: 90, total: 200, rank: 1 }), { tier: 'honorary', honorary: true, exact: true }, 'character: honorary at 75 and over a third');
  assert.deepEqual(judge(r, 'meta', { count: 499, total: 600, rank: 1 }), { tier: 'honorary', honorary: true, exact: true }, 'meta: honorary at 100');
  assert.deepEqual(judge(r, 'meta', { count: 499, total: 5000, rank: 1 }), { tier: null, honorary: false, exact: true }, 'meta needs 500 for a normal badge');
});

test('claims are checked against the numbers of the category', () => {
  const ok = (cat, body) => cleanClaim({ tag: 'x_tag', category: cat, ...body }, DEFAULT_RULES);
  assert.ok(ok('artist', { count: 100, total: 9000, rank: 3, tier: 'top3' }).claim, 'artist 100');
  assert.match(ok('artist', { count: 99, total: 900, rank: 3, tier: 'top3' }).error, /at least 100/);
  assert.ok(ok('character', { count: 150, total: 12000, rank: 10, tier: 'top10' }).claim, 'character 150');
  assert.match(ok('character', { count: 149, total: 12000, rank: 10, tier: 'top10' }).error, /at least 75|needs at least 150/);
  assert.match(ok('copyright', { count: 999, total: 9000, rank: 1, tier: 'top1' }).error, /at least 500|needs at least 1000/);
  assert.match(ok('general', { count: 289, total: 90000, rank: 1, tier: 'top1' }).error, /at least 290/, 'general: 200 + 0.1% of the tag');
  assert.ok(ok('general', { count: 290, total: 90000, rank: 1, tier: 'top1' }).claim);
  assert.match(ok('general', { count: 1100, total: 1000000, rank: 1, tier: 'top1' }).error, /at least 1200/, '200 + 0.1% of a million posts');
  assert.match(ok('general', { count: 1500, total: null, rank: 1, tier: 'top1' }).error, /total number of posts/);
  assert.match(ok('meta', { count: 300, total: 9000, rank: 1, tier: 'top1' }).error, /needs at least 500/, 'under the normal minimum but not honorary');
  const h = ok('copyright', { count: 600, total: 700, rank: 1, tier: 'honorary', honorary: true });
  assert.ok(h.claim && h.claim.honorary === true && h.claim.tier === 'honorary');
  assert.match(ok('copyright', { count: 600, total: 1900, rank: 1, tier: 'honorary', honorary: true }).error, /more than 33%/, '31.6% is not honorary');
  assert.ok(ok('copyright', { count: 600, total: 1700, rank: 1, tier: 'honorary', honorary: true }).claim, '35% is');
  assert.match(ok('copyright', { count: 600, total: 700, rank: 1, tier: 'honorary' }).error, /honorary mark/);
  assert.match(ok('copyright', { count: 600, total: 700, rank: 1, tier: 'top1', honorary: true }).error, /needs at least 1000/, 'the honorary mark does not allow a normal tier below the minimum');
  assert.equal(ok('copyright', { count: 5000, total: 100000, tier: 'bogus' }).claim, undefined);
});

test('commentary tags can never be badges', async () => {
  const a = await login(500);
  for (const tag of ['commentary', 'commentary_request', 'english_commentary', 'partial_commentary']) {
    const r = await claim(a, { tag, category: 'meta', count: 5000, total: 6000, tier: 'honorary', honorary: true });
    assert.equal(r.status, 422, tag);
    assert.equal(r.data.error, 'blocked', tag);
  }
  const ask = await request(a, { kind: 'exclude', tag: 'commentary_request', category: 'meta' });
  assert.equal(ask.data.error, 'blocked', 'no vote is needed for those');
  assert.equal(rows('SELECT * FROM tag_badges').length, 0);
});

test('/api/tag-rules tells the script the numbers, the blocked word and the voted-out tags', async () => {
  const r = await makeClient(env).call('GET', '/api/tag-rules');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.rules.meta, { min: 500, honorary: 100, pct: 0, plus: false });
  assert.deepEqual(r.data.rules.general, { min: 200, honorary: 250, pct: 0.1, plus: true });
  assert.equal(r.data.honorary_percent, 33);
  assert.deepEqual(r.data.rules.character, { min: 150, honorary: 75, pct: 0, plus: false });
  assert.deepEqual(r.data.blocked, ['commentary']);
  assert.equal(r.data.min_score, 2);
  assert.deepEqual(r.data.excluded, []);
});

test('the admin can change the numbers; the claim check follows', async () => {
  const ad = await admin();
  const cur = await ad.admin('GET', 'tag-rules');
  assert.equal(cur.data.rules.general.min, 200);
  assert.equal(cur.data.rules.general.plus, true);
  const next = { ...cur.data.rules, general: { min: 1500, honorary: 500, pct: 0.2 } };
  const put = await ad.admin('PUT', 'tag-rules', { rules: next });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal((await makeClient(env).call('GET', '/api/tag-rules')).data.rules.general.min, 1500);
  const a = await login(500);
  const r = await claim(a, { tag: 'white_shirt', category: 'general', count: 1200, total: 90000, rank: 1, tier: 'top1' });
  assert.equal(r.status, 422, 'general now needs 1500');
  assert.equal((await ad.admin('PUT', 'tag-rules', { rules: { ...next, general: { min: 1500, honorary: 500, pct: 70 } } })).status, 422, 'a percentage above 50 is refused');
  assert.equal((await ad.admin('PUT', 'tag-rules', { rules: { ...next, general: { min: 1500, honorary: 500, pct: 0.2, plus: 'yes' } } })).status, 422, '"plus" is on or off');
  const plusOn = await ad.admin('PUT', 'tag-rules', { rules: { ...next, general: { min: 1500, honorary: 500, pct: 0.2, plus: true } } });
  assert.equal(plusOn.data.rules.general.plus, true);
  assert.match((await claim(a, { tag: 'white_shirt', category: 'general', count: 1600, total: 90000, rank: 1, tier: 'top1' })).data.message || '', /at least 1680/, 'with "added on top": 1500 plus 0.2% of 90,000 (180) = 1,680');
  const bad = await ad.admin('PUT', 'tag-rules', { rules: { ...next, meta: { min: 0, honorary: 5 } } });
  assert.equal(bad.status, 422);
});

// ------------------------------------------------------------------ showing them

test('the profile lists honorary badges first, then artist, copyright, character, general, meta', async () => {
  const a = await login(500);
  const make = (tag, category, extra = {}) => claim(a, { tag, category, name: tag.toUpperCase(), icon: ICON, count: 1500, total: 160000, rank: 2, tier: 'top3', ...extra });
  await make('meta_tag', 'meta');
  await make('general_tag', 'general');
  await make('char_tag', 'character');
  await make('copy_tag', 'copyright');
  await make('artist_tag', 'artist');
  const hon = await make('rare_copy', 'copyright', { count: 600, total: 700, rank: 1, tier: 'honorary', honorary: true });
  assert.equal(hon.status, 200, JSON.stringify(hon.data));
  assert.equal(hon.data.holder.honorary, true);
  const list = (await read(500)).data.tag_badges;
  assert.deepEqual(list.map((b) => b.tag), ['rare_copy', 'artist_tag', 'copy_tag', 'char_tag', 'general_tag', 'meta_tag']);
  assert.equal(list[0].honorary, true);
  assert.equal(list[1].honorary, false);
});

// ------------------------------------------------------------------ votes to take a tag out

async function badgeFor(a, tag = 'white_shirt', category = 'general') {
  const r = await claim(a, { tag, category, count: 2500, total: 300000, rank: 1, tier: 'top1', name: 'Shirt Fan' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}

test('a vote can take a badge out of everybody\'s profiles, and a second vote brings it back', async () => {
  const a = await login(500);
  const b = await login(600);
  const c = await login(700);
  await badgeFor(a);
  await claim(b, { tag: 'white_shirt', category: 'general', count: 1800, total: 300000, rank: 3, tier: 'top3' });
  assert.equal((await read(500)).data.tag_badges.length, 1);

  const ask = await request(a, { kind: 'exclude', tag: 'white_shirt', reason: 'everybody uses it' });
  assert.equal(ask.status, 200, JSON.stringify(ask.data));
  assert.equal(ask.data.request.kind, 'exclude');
  assert.equal(ask.data.request.min_score, 2);
  assert.equal(ask.data.request.category, 'general');
  const id = ask.data.request.id;
  assert.equal((await request(b, { kind: 'exclude', tag: 'white_shirt' })).data.error, 'already_open');
  assert.equal((await request(b, { kind: 'restore', tag: 'white_shirt' })).data.error, 'not_excluded');

  assert.equal((await makeClient(env).call('GET', '/api/bur/count')).data.open, 1);
  assert.equal((await vote(a, id, 'up')).status, 200);
  assert.equal((await vote(b, id, 'up')).status, 200);
  assert.equal((await vote(c, id, 'down')).status, 200);
  await endRound();
  // score 1 (2 up, 1 down) is under the minimum of 2: nothing changes
  assert.equal((await read(500)).data.tag_badges.length, 1, 'not enough support');
  assert.equal(rows("SELECT status FROM bur_requests WHERE id = ?", id)[0].status, 'rejected');
  assert.equal((await makeClient(env).call('GET', '/api/bur/count')).data.open, 0);

  const second = await request(b, { kind: 'exclude', tag: 'white_shirt' });
  const id2 = second.data.request.id;
  await vote(a, id2, 'up');
  await vote(b, id2, 'up');
  await vote(c, id2, 'meh');
  await endRound();
  const after = await read(500);
  assert.equal(after.data.tag_badges.length, 0, 'the badge is gone from the profile');
  assert.equal((await read(600)).data.tag_badges.length, 0);
  assert.equal(rows('SELECT * FROM tag_holders').length, 2, 'nothing was deleted');
  const rules = (await makeClient(env).call('GET', '/api/tag-rules')).data;
  assert.equal(rules.excluded.length, 1);
  assert.equal(rules.excluded[0].tag, 'white_shirt');
  assert.equal(rules.excluded[0].name, 'Shirt Fan', 'the old name is kept for the restore vote');
  const list = (await makeClient(env).call('GET', '/api/tag-badges')).data.badges;
  assert.equal(list.find((x) => x.tag === 'white_shirt').excluded, true);

  const again = await claim(c, { tag: 'white_shirt', category: 'general', count: 1500, total: 300000, rank: 5, tier: 'top10' });
  assert.equal(again.status, 409);
  assert.equal(again.data.error, 'excluded');

  const back = await request(c, { kind: 'restore', tag: 'white_shirt', reason: 'a real hobby tag' });
  assert.equal(back.status, 200, JSON.stringify(back.data));
  assert.equal(back.data.request.old_name, 'Shirt Fan');
  await vote(a, back.data.request.id, 'up');
  await vote(c, back.data.request.id, 'up');
  await endRound();
  assert.equal((await read(500)).data.tag_badges.length, 1, 'back on the profile');
  assert.equal((await read(600)).data.tag_badges.length, 1);
  assert.equal(rows('SELECT * FROM tag_exclusions').length, 0);
});

test('a tag that has no badge yet can be voted out too (before anybody makes it)', async () => {
  const a = await login(500);
  const b = await login(600);
  const noCat = await request(a, { kind: 'exclude', tag: 'white_background' });
  assert.equal(noCat.data.error, 'bad_category');
  const ask = await request(a, { kind: 'exclude', tag: 'white_background', category: 'general', reason: 'too common' });
  assert.equal(ask.status, 200, JSON.stringify(ask.data));
  assert.equal(ask.data.request.reason, 'too common');
  await vote(a, ask.data.request.id, 'up');
  await vote(b, ask.data.request.id, 'up');
  await endRound();
  const r = await claim(a, { tag: 'white_background', category: 'general', count: 4000, total: 400000, rank: 1, tier: 'top1' });
  assert.equal(r.data.error, 'excluded');
  assert.equal(rows('SELECT * FROM tag_badges').length, 0, 'no badge was made');
  assert.equal(rows('SELECT category FROM tag_exclusions')[0].category, 'general');
});

test('a rename vote and an exclusion vote on the same tag do not get in each other\'s way', async () => {
  const a = await login(500);
  const b = await login(600);
  await badgeFor(a);
  const rename = await request(b, { tag: 'white_shirt', name: 'Shirt Lover', icon: ICON });
  assert.equal(rename.status, 200, JSON.stringify(rename.data));
  assert.equal(rename.data.request.kind, 'rename');
  const out = await request(a, { kind: 'exclude', tag: 'white_shirt' });
  assert.equal(out.status, 200, JSON.stringify(out.data));
  assert.equal((await makeClient(env).call('GET', '/api/bur/count')).data.open, 2);
  await vote(a, rename.data.request.id, 'up');
  await vote(b, rename.data.request.id, 'up');
  await endRound();
  const badge = rows('SELECT name FROM tag_badges WHERE tag = ?', 'white_shirt')[0];
  assert.equal(badge.name, 'Shirt Lover', 'the rename won');
  assert.equal(rows("SELECT status FROM bur_requests WHERE id = ?", out.data.request.id)[0].status, 'rejected', 'the exclusion got no votes');
});

test('the admin can exclude and restore by hand, and the vote list shows the kind', async () => {
  const ad = await admin();
  const a = await login(500);
  await badgeFor(a);
  assert.equal((await ad.admin('PUT', 'tag-exclusions/white_shirt', { reason: 'too common' })).status, 200);
  assert.equal((await read(500)).data.tag_badges.length, 0);
  const list = await ad.admin('GET', 'tag-exclusions');
  assert.equal(list.data.exclusions.length, 1);
  assert.equal(list.data.exclusions[0].excluded_by, 'admin');
  assert.equal((await ad.admin('PUT', 'tag-exclusions/white_background', {})).status, 422, 'a tag without a badge needs its category');
  assert.equal((await ad.admin('PUT', 'tag-exclusions/white_background', { category: 'general' })).status, 200);
  assert.equal((await ad.admin('DELETE', 'tag-exclusions/white_shirt')).status, 200);
  assert.equal((await ad.admin('DELETE', 'tag-exclusions/white_shirt')).status, 404);
  assert.equal((await read(500)).data.tag_badges.length, 1);
  const ask = await request(a, { kind: 'exclude', tag: 'white_shirt' });
  const bur = await ad.admin('GET', 'bur');
  assert.equal(bur.data.requests.find((r) => r.id === ask.data.request.id).kind, 'exclude');
});

test('exclusions, honorary marks and request kinds survive a backup and restore', async () => {
  const a = await login(500);
  await badgeFor(a);
  await claim(a, { tag: 'rare_copy', category: 'copyright', count: 600, total: 700, rank: 1, tier: 'honorary', honorary: true, name: 'Rare' });
  const ask = await request(a, { kind: 'exclude', tag: 'white_shirt', reason: 'because' });
  await vote(a, ask.data.request.id, 'up');
  await vote(a, ask.data.request.id, 'up');
  sql("INSERT INTO tag_exclusions (tag, category, name, icon, reason, excluded_by, created_at) VALUES ('white_background', 'general', NULL, NULL, 'x', 'admin', 1)");
  const back = await buildBackup(env, { includeHistory: false });
  assert.equal(back.tag_exclusions.length, 1);
  const text = JSON.stringify(back);
  await restoreBackup(env, (await decodeBackupText(text)).backup, 'replace');
  assert.equal(rows('SELECT * FROM tag_exclusions').length, 1);
  assert.equal(rows('SELECT honorary FROM tag_holders WHERE tag = ?', 'rare_copy')[0].honorary, 1);
  const r = rows("SELECT kind, reason, category FROM bur_requests WHERE id = ?", ask.data.request.id)[0];
  assert.deepEqual({ ...r }, { kind: 'exclude', reason: 'because', category: 'general' });
});

test('a database made by the 2.1.0 Worker gets the new columns by itself', async () => {
  // the columns are added with guarded ALTERs; an old row reads as a plain rename request with no honorary mark
  await makeClient(env).call('GET', '/api/health');
  const cols = (t) => rows(`PRAGMA table_info(${t})`).map((c) => c.name);
  assert.ok(cols('tag_holders').includes('honorary'));
  for (const c of ['kind', 'reason', 'category']) assert.ok(cols('bur_requests').includes(c), c);
});

// ------------------------------------------------------------------ the place among the uploaders (no more "1% of the posts" shortcut)

test('uploader bounds: a short list is the whole list, a long one only says "at least", and the posts left over give the "at most"', () => {
  assert.deepEqual(uploaderBounds([50, 40, 30], 500), { min: 3, max: 3 }, 'fewer than 100 rows: that is everybody');
  const top = Array.from({ length: 100 }, () => 1000); // 100 uploaders with 1000 posts each = 100000 of the 130000 posts
  assert.deepEqual(uploaderBounds(top, 130000), { min: 100, max: 30100 }, 'every other uploader made at least one of the 30000 other posts');
  assert.deepEqual(uploaderBounds(top, null), { min: 100, max: null });
  assert.deepEqual(uploaderBounds(top, 90000), { min: 100, max: 100 }, 'a total smaller than the listed posts adds nobody');
});

test('2.3.0 ties: everybody with the same number of posts shares the better place, in the census and in the report alike', () => {
  const hist = [[900, 1], [700, 3], [100, 5]];
  assert.equal(rankFromHist(hist, 900), 1);
  assert.equal(rankFromHist(hist, 700), 2, 'three people with 700: all of them place 2');
  assert.equal(rankFromHist(hist, 701), 2);
  assert.equal(rankFromHist(hist, 100), 5);
  assert.equal(rankFromHist(hist, 5000), 1);
  const rows = [{ id: 1, name: 'a', count: 900 }, { id: 2, name: 'b', count: 700 }, { id: 3, name: 'c', count: 700 }, { id: 4, name: 'd', count: 700 }, { id: 5, name: 'e', count: 100 }];
  for (const [id, nm, count, rank] of [[2, 'b', 700, 2], [3, 'c', 700, 2], [4, 'd', 700, 2], [1, 'a', 900, 1], [5, 'e', 100, 5]]) {
    assert.equal(placeIn(rows, { user_id: id }, nm, count).rank, rank, nm);
  }
  assert.deepEqual(placeIn(rows, { user_id: 9 }, 'zz', 50), { rank: null, outside: true }, 'not listed and below everybody');
});

test('2.3.0 own count: the person\'s own older entry in the ranking is not somebody ahead of them', () => {
  const hist = [[1500, 1], [1400, 1], [900, 4]]; // the person was counted with 1400; since then posts were deleted and they have 1300
  assert.equal(rankFromHist(hist, 1300), 3, 'without the fix their own old 1400 puts them at 3');
  assert.equal(rankFromHist(hist, 1300, 1400), 2, 'their own entry (1400, more than the 1300 they have now) is left out');
  assert.equal(rankFromHist(hist, 1300, 1300), 3, 'an own entry that is not above their count changes nothing');
  assert.equal(rankFromHist(hist, 1300, null), 3);
  assert.equal(rankFromHist(hist, 1600, 1700), 1, 'nobody ahead: never below place 1');
  assert.equal(ownFromTop([[5, 'a', 900], [7, 'b', 1400]], 7), 1400);
  assert.equal(ownFromTop([[5, 'a', 900]], 7), null);
  assert.equal(ownFromTop(null, 7), null);
  assert.equal(ownFromTop([[5, 'a', 900]], 'x'), null);
});

test('2.3.0 the share alone proves a place: x2 = place 1, x4 = place 3, x11 = place 10 (checked against every way the others could have posted)', () => {
  // the worst place somebody with `count` of `total` posts can have: j others with at least count + 1 each need total >= count + j x (count + 1)
  const worst = (count, total) => 1 + Math.floor((total - count) / (count + 1));
  for (let total = 1; total <= 220; total += 1) {
    for (let count = 1; count <= total; count += 1) {
      const p = provableRank(count, total);
      assert.ok(p >= worst(count, total), `never better than what is certain: ${count} of ${total}: proves ${p}, worst is ${worst(count, total)}`);
    }
  }
  assert.equal(provableRank(500, 1000), 1);
  assert.equal(provableRank(501, 1000), 1);
  assert.equal(provableRank(499, 1000), 2);
  assert.equal(provableRank(250, 1000), 3);
  assert.equal(provableRank(249, 1000), 4);
  assert.equal(provableRank(100, 1100), 10);
  assert.equal(provableRank(100, 1101), 11);
  assert.equal(provableRank(0, 10), null);
  assert.equal(provableRank(11, 10), null, 'more than the tag has: nonsense numbers prove nothing');
  assert.equal(provableRank(5, null), null);
});

test('2.3.0 a place proven by the share gives the tier without any list, never a final "none" and never over a place that is better', () => {
  const r = DEFAULT_RULES;
  const none = { rank: null, uploaders: null, uploadersMax: null, outside: false };
  assert.deepEqual(regularVerdict(r, 'copyright', { ...none, count: 1700, total: 3400 }), { tier: 'top1', exact: true });
  assert.deepEqual(regularVerdict(r, 'copyright', { ...none, count: 1000, total: 4000 }), { tier: 'top3', exact: true });
  assert.deepEqual(regularVerdict(r, 'copyright', { ...none, count: 1000, total: 11000 }), { tier: 'top10', exact: true });
  assert.deepEqual(regularVerdict(r, 'copyright', { ...none, count: 1000, total: 11001 }), { tier: null, exact: false }, 'not provable: unknown, like before');
  // the upper bound also feeds the percentage tiers: place 11 or better of at least 1100 uploaders is the top 1%
  assert.deepEqual(regularVerdict(r, 'copyright', { ...none, count: 1000, total: 11001, uploaders: 1200, uploadersMax: 1200 }), { tier: 'top1pct', exact: true });
  assert.deepEqual(regularVerdict(r, 'copyright', { ...none, count: 1000, total: 11001, uploaders: 300, uploadersMax: 300 }), { tier: 'top5pct', exact: true }, '11 x 20 = 220 <= 300');
  // a bound that fails the percentage test is not a final "none" (the real place may be better)
  assert.deepEqual(regularVerdict(r, 'copyright', { ...none, count: 1000, total: 11001, uploaders: 12, uploadersMax: 12 }), { tier: null, exact: false });
  // a known place that is worse than the proof is out of date: the proof wins; a better known place stays
  assert.deepEqual(regularVerdict(r, 'copyright', { ...none, count: 1700, total: 3400, rank: 3, uploaders: 50, uploadersMax: 50 }), { tier: 'top1', exact: true });
  assert.deepEqual(regularVerdict(r, 'copyright', { ...none, count: 1000, total: 4000, rank: 1 }), { tier: 'top1', exact: true });
  // somebody below the whole report is outside: no proof is mixed in (the report says they are not near the top)
  assert.deepEqual(regularVerdict(r, 'copyright', { ...none, count: 1700, total: 3400, outside: true, uploaders: 150, uploadersMax: 150 }), { tier: null, exact: true });
  // below the base number nothing changes
  assert.deepEqual(regularVerdict(r, 'copyright', { ...none, count: 900, total: 1000 }), { tier: null, exact: true });
});

test('the top 1% is certain, impossible or unknown, and unknown never gives or takes a badge', () => {
  const r = DEFAULT_RULES;
  const base = { count: 1300, total: 400000 };
  // his case: place 40 needs 4000 uploaders
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: 40, uploaders: 4200, uploadersMax: 4200 }), { tier: 'top1pct', exact: true });
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: 40, uploaders: 100, uploadersMax: 300000 }), { tier: null, exact: false }, 'only 100 rows seen: cannot tell');
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: 40, uploaders: 2500, uploadersMax: 2500 }), { tier: 'top5pct', exact: true }, 'everybody listed and only 2500: place 40 is 1.6%, not the top 1% but the top 5%');
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: 40, uploaders: 800, uploadersMax: 800 }), { tier: 'top5pct', exact: true }, 'exactly 5%');
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: 40, uploaders: 799, uploadersMax: 799 }), { tier: null, exact: true }, 'just outside the top 5%');
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: 40, uploaders: 3000, uploadersMax: 3900 }), { tier: 'top5pct', exact: true }, 'at most 3900 uploaders: the top 1% is impossible, the top 5% is proven');
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: 40, uploaders: 3000, uploadersMax: 5000 }), { tier: 'top5pct', exact: true }, 'a cut-off list proves the top 5% where it cannot prove the top 1%');
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: 400, uploaders: 3000, uploadersMax: 30000 }), { tier: null, exact: false }, 'place 400 needs 8000 uploaders for the top 5%: unknown');
  assert.equal(regularVerdict(r, 'copyright', { ...base, rank: 10, uploaders: null }).tier, 'top10', 'the first ten need no total');
  // not in the listed rows
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: null, uploaders: 100, uploadersMax: 2000, outside: true }), { tier: null, exact: true }, 'below place 100 needs 2020 uploaders even for the top 5%, at most 2000');
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: null, uploaders: 100, uploadersMax: 4000, outside: true }), { tier: null, exact: true }, '2.2.1: beyond the report\'s rows there is no top 1% / 5%, whatever the number of uploaders (a final answer)');
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: null, uploaders: 100, uploadersMax: 400000, outside: true }), { tier: null, exact: true });
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: null, uploaders: 15000, uploadersMax: null, outside: true }), { tier: null, exact: true }, 'a too big tag: the place is below the report');
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: 120, uploaders: 15000, uploadersMax: null }), { tier: 'top1pct', exact: true }, 'place 120 of a tag with at least 15,000 uploaders (a Gold member\'s report reaches 150)');
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: null, uploaders: 100, uploadersMax: 4000, outside: false }), { tier: null, exact: false }, 'not found although they are above the last row: a name problem, not an answer');
  assert.deepEqual(regularVerdict(r, 'copyright', { ...base, rank: null, uploaders: null }), { tier: null, exact: false }, 'no report at all');
  // not enough uploads is a final answer by itself; a missing total with a percentage rule is not
  assert.deepEqual(regularVerdict(r, 'copyright', { count: 900, total: 100000, rank: 1 }), { tier: null, exact: true });
  assert.deepEqual(regularVerdict(r, 'general', { count: 900, total: null, rank: 1 }), { tier: null, exact: false });
  // the share shortcut is gone: 1.3% of the posts and no place proves nothing
  assert.equal(judge(r, 'copyright', { count: 1300, total: 90000, rank: null, uploaders: null }).tier, null);
});

test('claims: the top 1% tier carries the number of uploaders, the old share tier is refused with a clear message', async () => {
  const a = await login(500);
  const good = await claim(a, { tier: 'top1pct', rank: 40, uploaders: 4200, count: 1300, total: 400000 });
  assert.equal(good.status, 200, JSON.stringify(good.data));
  assert.equal(good.data.holder.uploaders, 4200);
  assert.equal(good.data.holder.rank, 40);
  const shown = (await read(500)).data.tag_badges[0];
  assert.equal(shown.uploaders, 4200, 'the public profile carries it for the tooltip');
  const old = await claim(a, { tier: 'share', rank: null, count: 1500, total: 100000 });
  assert.equal(old.status, 422);
  assert.match(old.data.message, /retired.*Update the script/s);
  assert.equal((await claim(a, { tier: 'top1pct', rank: 40, uploaders: 3999 })).status, 422);
  assert.equal((await claim(a, { tier: 'top1pct', rank: 40 })).status, 422);
  assert.equal((await claim(a, { tier: 'top10', rank: 8, uploaders: 'many' })).status, 422);
  // a backup keeps the number
  const back = await buildBackup(env, { includeHistory: false });
  assert.equal(back.tag_holders.find((h) => h.user_id === 500).uploaders, 4200);
});

// ------------------------------------------------------------------ 2.3.0: bringing tags back, "request to be made a badge"

/** Puts `n` votes (default: up) on a request from made-up voters, so a score of 10 needs no ten logins. */
const addVotes = (requestId, n, v = 1, from = 9000) => {
  for (let i = 0; i < n; i++) sql('INSERT OR REPLACE INTO bur_votes (request_id, voter_id, vote, created_at, updated_at) VALUES (?, ?, ?, 1, 1)', requestId, from + i, v);
};
const censusRow = (tag) => rows('SELECT tag, category, state, approval, total, next_at FROM tag_census WHERE tag = ?', tag)[0];
const badgeAsk = (u, tag, body = {}) => request(u, { kind: 'badge', tag, category: 'general', ...body });
/** Danbooru's live post count for a few tags (the mock answers 404 for everything it does not know). */
function liveCounts(map) {
  const base = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.pathname === '/counts/posts.json') {
      const tag = url.searchParams.get('tags');
      return tag in map ? new Response(JSON.stringify({ counts: { posts: map[tag] } }), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('{}', { status: 500 });
    }
    return base(input, init);
  };
}

test('bringing a tag back: one the admin took out needs a score of 10 within 7 days, one the people voted out 2 within 3 days', async () => {
  const ad = await admin();
  const a = await login(500);
  await badgeFor(a);
  assert.equal((await ad.admin('PUT', 'tag-exclusions/white_shirt', { reason: 'too common' })).status, 200);
  sql("INSERT INTO tag_exclusions (tag, category, name, icon, reason, excluded_by, request_id, created_at) VALUES ('white_background', 'general', NULL, NULL, 'x', 'vote', NULL, 1)");

  const rules = (await makeClient(env).call('GET', '/api/tag-rules')).data;
  assert.deepEqual(rules.admin_restore, { need: 10, days: 7 });
  const byTag = Object.fromEntries(rules.excluded.map((e) => [e.tag, e]));
  assert.deepEqual([byTag.white_shirt.restore_need, byTag.white_shirt.restore_days], [10, 7], 'the admin took it out');
  assert.deepEqual([byTag.white_background.restore_need, byTag.white_background.restore_days], [2, 3], 'the people voted it out');

  const peoples = await request(a, { kind: 'restore', tag: 'white_background' });
  assert.equal(peoples.status, 200, JSON.stringify(peoples.data));
  assert.equal(peoples.data.request.min_score, 2);
  const p = rows('SELECT created_at, ends_at, need FROM bur_requests WHERE id = ?', peoples.data.request.id)[0];
  assert.deepEqual([p.ends_at - p.created_at, p.need], [3 * 86400, 2]);

  const admins = await request(a, { kind: 'restore', tag: 'white_shirt', reason: 'a real hobby tag' });
  assert.equal(admins.status, 200, JSON.stringify(admins.data));
  assert.equal(admins.data.request.min_score, 10);
  const q = rows('SELECT created_at, ends_at, need FROM bur_requests WHERE id = ?', admins.data.request.id)[0];
  assert.deepEqual([q.ends_at - q.created_at, q.need], [7 * 86400, 10]);

  // 9 points are not enough, and the vote waits for its 7 days (the 3-day vote ends by itself earlier)
  addVotes(admins.data.request.id, 9);
  addVotes(peoples.data.request.id, 2);
  await endRound();
  assert.equal(rows('SELECT status FROM bur_requests WHERE id = ?', admins.data.request.id)[0].status, 'rejected');
  assert.equal(rows('SELECT status FROM bur_requests WHERE id = ?', peoples.data.request.id)[0].status, 'applied');
  assert.equal(rows('SELECT tag FROM tag_exclusions').map((x) => x.tag).join(), 'white_shirt', 'only the people-voted tag came back');
  assert.equal((await read(500)).data.tag_badges.length, 0, 'still out');

  // a second try with exactly 10 (a down vote takes one away) brings it back
  const again = await request(a, { kind: 'restore', tag: 'white_shirt' });
  addVotes(again.data.request.id, 11);
  addVotes(again.data.request.id, 1, -1, 9500);
  await endRound();
  assert.equal(rows('SELECT status, score FROM bur_requests WHERE id = ?', again.data.request.id)[0].status, 'applied');
  assert.equal(rows('SELECT * FROM tag_exclusions').length, 0);
  assert.equal((await read(500)).data.tag_badges.length, 1, 'the badge is back on the profile');
});

test('A tag that is a badge already but still held back by the whitelist can be voted to be counted', async () => {
  const [a, b, c, d] = [await login(500), await login(600), await login(700), await login(800)];
  await badgeFor(b); // white_shirt is a badge already
  sql("INSERT INTO tag_census (tag, category, state, requested_by, requested_at, updated_at, approval, total) VALUES ('white_shirt', 'general', 'queued', 0, 1, 1, 'pending', 300000)");

  const ask = await badgeAsk(a, 'white_shirt', { total: 300000 });
  assert.equal(ask.status, 200, JSON.stringify(ask.data));
  const id = ask.data.request.id;
  sql('UPDATE bur_requests SET need = 3 WHERE id = ?', id);
  for (const u of [b, c, d]) await vote(u, id, 'up');
  await endRound();
  assert.equal(rows('SELECT status FROM bur_requests WHERE id = ?', id)[0].status, 'applied');
  assert.equal(rows("SELECT approval FROM tag_census WHERE tag = 'white_shirt'")[0].approval, 'approved');
  assert.equal((await badgeAsk(a, 'white_shirt', { total: 300000 })).data.error, 'already_badge', 'approved: nothing to ask any more');
});

test('"Request to be made a badge": general and meta tags from 20,000 posts, 3 points up to 99,999 posts, 10 from 100,000, a 7-day vote', async () => {
  const a = await login(500);
  const b = await login(600);
  const c = await login(700); // one person can send 6 requests a day
  await badgeFor(b); // white_shirt is a badge already
  sql("INSERT INTO tag_exclusions (tag, category, name, icon, reason, excluded_by, request_id, created_at) VALUES ('out_tag', 'general', NULL, NULL, 'x', 'admin', NULL, 1)");

  assert.equal((await badgeAsk(a, 'big_tag', { category: 'copyright', total: 50000 })).data.error, 'bad_category', 'only general and meta tags need it');
  assert.equal((await badgeAsk(a, 'big_tag', { category: 'artist', total: 50000 })).data.error, 'bad_category');
  assert.equal((await badgeAsk(a, 'big_tag', { category: undefined, total: 50000 })).data.error, 'bad_category');
  assert.equal((await badgeAsk(a, 'commentary_request', { category: 'meta', total: 500000 })).data.error, 'blocked');
  const small = await badgeAsk(a, 'small_tag', { total: 19999 });
  assert.equal(small.status, 422);
  assert.equal(small.data.error, 'too_small');

  const mid = await badgeAsk(a, 'mid_tag', { total: 20000, reason: 'I made most of them' });
  assert.equal(mid.status, 200, JSON.stringify(mid.data));
  assert.equal(mid.data.request.kind, 'badge');
  assert.equal(mid.data.request.min_score, 3);
  assert.equal(mid.data.request.total, 20000);
  assert.equal(mid.data.request.category, 'general');
  const m = rows('SELECT created_at, ends_at, need, total, status FROM bur_requests WHERE id = ?', mid.data.request.id)[0];
  assert.deepEqual([m.ends_at - m.created_at, m.need, m.total, m.status], [7 * 86400, 3, 20000, 'open']);

  const top = await badgeAsk(b, 'upper_tag', { category: 'meta', total: 99999 });
  assert.equal(top.data.request.min_score, 3, '99,999 posts is still the middle size');
  assert.equal(top.data.request.category, 'meta');
  const big = await badgeAsk(b, 'huge_tag', { total: 100000 });
  assert.equal(big.data.request.min_score, 10, '100,000 posts and more needs 10');

  assert.equal((await badgeAsk(b, 'mid_tag', { total: 20000 })).data.error, 'already_open');
  assert.equal((await badgeAsk(b, 'white_shirt', { total: 300000 })).data.error, 'already_badge');
  assert.equal((await badgeAsk(b, 'out_tag', { total: 300000 })).data.error, 'excluded');
  assert.equal((await badgeAsk(b, '-bad', { total: 300000 })).data.error, 'bad_tag');
  assert.equal((await badgeAsk(c, 'no_size_tag')).data.error, 'cannot_check', 'no census row, no live count, no number from the script');
  // a tag that is being counted with its approval needs no vote
  sql("INSERT INTO tag_census (tag, category, state, requested_by, requested_at, updated_at, approval, total) VALUES ('counting_tag', 'general', 'running', 0, 1, 1, 'approved', 40000)");
  assert.equal((await badgeAsk(c, 'counting_tag', { total: 40000 })).data.error, 'already_approved');
});

test('the size of a tag for the vote: the census number first, then Danbooru\'s live count, and only then what the script says', async () => {
  const a = await login(500);
  liveCounts({ live_tag: 150000, census_tag: 150000 });
  sql("INSERT INTO tag_census (tag, category, state, requested_by, requested_at, updated_at, approval, total) VALUES ('census_tag', 'general', 'queued', 0, 1, 1, 'pending', 30000)");
  const fromCensus = await badgeAsk(a, 'census_tag', { total: 999999 });
  assert.deepEqual([fromCensus.data.request.total, fromCensus.data.request.min_score], [30000, 3], 'the stored number wins');
  const live = await badgeAsk(a, 'live_tag', { total: 25000 });
  assert.deepEqual([live.data.request.total, live.data.request.min_score], [150000, 10], 'Danbooru\'s number beats the script\'s');
  const unreadable = await badgeAsk(a, 'script_tag', { total: 45000 });
  assert.deepEqual([unreadable.data.request.total, unreadable.data.request.min_score], [45000, 3], 'live count failed: the script\'s number');
  assert.equal((await badgeAsk(a, 'silly_tag', { total: 'lots' })).data.error, 'cannot_check');
});

test('the "make it a badge" votes show only for scripts that ask for them (?badges=1)', async () => {
  const a = await login(500);
  await badgeFor(a);
  const rename = await request(a, { tag: 'white_shirt', name: 'Shirt Lover', icon: ICON });
  const exclude = await request(a, { kind: 'exclude', tag: 'white_shirt' });
  const wish = await badgeAsk(a, 'wish_tag', { total: 60000 });
  assert.equal(wish.status, 200, JSON.stringify(wish.data));
  const anon = makeClient(env);
  const ids = (res) => res.data.requests.map((r) => r.id).sort((x, y) => x - y);
  assert.deepEqual(ids(await anon.call('GET', '/api/bur')), [rename.data.request.id, exclude.data.request.id].sort((x, y) => x - y), 'an older script never sees them');
  assert.ok(ids(await anon.call('GET', '/api/bur?badges=1')).includes(wish.data.request.id));
  assert.equal((await anon.call('GET', '/api/bur/count')).data.open, 2);
  assert.equal((await anon.call('GET', '/api/bur/count?badges=1')).data.open, 3);
  assert.ok(!ids(await call(a, '/api/bur/list')).includes(wish.data.request.id));
  const listed = await call(a, '/api/bur/list', { badges: true });
  assert.ok(ids(listed).includes(wish.data.request.id));
  assert.equal(listed.data.requests.find((r) => r.id === wish.data.request.id).kind, 'badge');
  // voting works like on any request, and the person's own vote comes back in the list
  assert.equal((await vote(a, wish.data.request.id, 'up')).status, 200);
  assert.equal((await call(a, '/api/bur/list', { badges: true })).data.requests.find((r) => r.id === wish.data.request.id).my_vote, 'up');
});

test('a "make it a badge" vote that wins lets the uploaders scan count the tag; one that falls short changes nothing', async () => {
  const a = await login(500);
  const b = await login(600);
  // a tag nobody has queued yet, one that waits for approval, one that was denied (not through the vote's tag list)
  sql("INSERT INTO tag_census (tag, category, state, requested_by, requested_at, updated_at, approval, total, next_at) VALUES ('waiting_tag', 'meta', 'queued', 0, 1, 1, 'pending', 70000, 99999999999)");
  const fresh = await badgeAsk(a, 'fresh_tag', { total: 30000 });
  const waiting = await badgeAsk(a, 'waiting_tag', { category: 'meta', total: 70000 });
  const short = await badgeAsk(b, 'short_tag', { total: 30000 });
  const big = await badgeAsk(b, 'bigger_tag', { total: 250000 });
  for (const r of [fresh, waiting, short, big]) assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await vote(a, fresh.data.request.id, 'up')).status, 200);
  addVotes(fresh.data.request.id, 3, 1, 9001); // 4 up
  addVotes(fresh.data.request.id, 1, -1, 9100); // 1 down -> 3
  addVotes(waiting.data.request.id, 3);
  addVotes(short.data.request.id, 4);
  addVotes(short.data.request.id, 2, -1, 9100); // 4 - 2 = 2: one short
  addVotes(big.data.request.id, 9); // 9 of 10
  await endRound();
  const status = (r) => rows('SELECT status, score FROM bur_requests WHERE id = ?', r.data.request.id)[0];
  assert.deepEqual({ ...status(fresh) }, { status: 'applied', score: 3 });
  assert.deepEqual({ ...status(waiting) }, { status: 'applied', score: 3 });
  assert.deepEqual({ ...status(short) }, { status: 'rejected', score: 2 });
  assert.deepEqual({ ...status(big) }, { status: 'rejected', score: 9 });
  assert.equal(censusRow('fresh_tag').approval, 'approved', 'queued for the scan');
  assert.equal(censusRow('fresh_tag').state, 'queued');
  assert.equal(censusRow('fresh_tag').category, 'general');
  assert.equal(censusRow('waiting_tag').approval, 'approved', 'the waiting tag is approved now');
  assert.equal(censusRow('waiting_tag').next_at, 0, 'and may start at once');
  assert.equal(censusRow('short_tag'), undefined);
  assert.equal(censusRow('bigger_tag'), undefined);
});

test('a "make it a badge" vote is dropped when the tag meanwhile became a badge or was excluded; the admin can approve one at once', async () => {
  const ad = await admin();
  const a = await login(500);
  const late = await badgeAsk(a, 'late_tag', { total: 30000 });
  const quick = await badgeAsk(a, 'quick_tag', { total: 30000 });
  const ok = await ad.admin('POST', `bur/${quick.data.request.id}/approve`);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.applied, 'badge');
  assert.equal(censusRow('quick_tag').approval, 'approved');
  assert.equal((await ad.admin('POST', `bur/${quick.data.request.id}/approve`)).data.error, 'not_open');

  addVotes(late.data.request.id, 5);
  assert.equal((await ad.admin('PUT', 'tag-exclusions/late_tag', { category: 'general' })).status, 200);
  await endRound();
  assert.equal(rows('SELECT status FROM bur_requests WHERE id = ?', late.data.request.id)[0].status, 'rejected', 'the exclusion came first');
  assert.equal(censusRow('late_tag'), undefined);
});

test('denying a waiting tag closes its open vote and puts it on the excluded list; winning the restore vote approves it again', async () => {
  const ad = await admin();
  const a = await login(500);
  sql("INSERT INTO tag_census (tag, category, state, requested_by, requested_at, updated_at, approval, total, next_at) VALUES ('denied_tag', 'general', 'queued', 0, 1, 1, 'pending', 400000, 99999999999)");
  const wish = await badgeAsk(a, 'denied_tag', { total: 400000 });
  assert.equal(wish.data.request.min_score, 10);
  assert.equal((await ad.admin('POST', 'census/deny', { tag: 'denied_tag' })).data.denied, 1);
  assert.equal(rows('SELECT status FROM bur_requests WHERE id = ?', wish.data.request.id)[0].status, 'rejected');
  assert.equal(rows('SELECT excluded_by FROM tag_exclusions WHERE tag = ?', 'denied_tag')[0].excluded_by, 'admin');
  assert.equal((await badgeAsk(a, 'denied_tag', { total: 400000 })).data.error, 'excluded', 'the way back is the restore vote');
  const back = await request(a, { kind: 'restore', tag: 'denied_tag' });
  assert.equal(back.status, 200, JSON.stringify(back.data));
  assert.equal(back.data.request.min_score, 10, 'the admin took it out: 10 points');
  addVotes(back.data.request.id, 10);
  await endRound();
  assert.equal(rows('SELECT * FROM tag_exclusions').length, 0);
  assert.equal(censusRow('denied_tag').approval, 'approved');
  assert.equal(censusRow('denied_tag').next_at, 0);
});

test('"make it a badge" votes and what a vote needs survive a backup and its restore; an older backup restores without them', async () => {
  const a = await login(500);
  const wish = await badgeAsk(a, 'wish_tag', { total: 120000, reason: 'my favourite' });
  assert.equal(wish.status, 200, JSON.stringify(wish.data));
  const back = await buildBackup(env, { includeHistory: false });
  const mineRow = back.bur_requests.find((r) => r.id === wish.data.request.id);
  assert.deepEqual([mineRow.kind, mineRow.need, mineRow.total], ['badge', 10, 120000]);
  await restoreBackup(env, (await decodeBackupText(JSON.stringify(back))).backup, 'replace');
  const r = rows('SELECT kind, need, total, category, reason FROM bur_requests WHERE id = ?', wish.data.request.id)[0];
  assert.deepEqual({ ...r }, { kind: 'badge', need: 10, total: 120000, category: 'general', reason: 'my favourite' });
  // an older backup has neither column: the row restores with no stored need (the rules' default applies)
  const old = JSON.parse(JSON.stringify(back));
  for (const x of old.bur_requests) { delete x.need; delete x.total; }
  await restoreBackup(env, (await decodeBackupText(JSON.stringify(old))).backup, 'replace');
  const o = rows('SELECT kind, need, total FROM bur_requests WHERE id = ?', wish.data.request.id)[0];
  assert.deepEqual({ ...o }, { kind: 'badge', need: null, total: null });
});

test('"Who voted": the names behind each expression of a request, newest first, unknown voters without a name, no such request = 404', async () => {
  const a = await login(500);
  const b = await login(600);
  const wish = await badgeAsk(a, 'who_tag', { total: 30000 });
  const id = wish.data.request.id;
  assert.equal((await vote(a, id, 'up')).status, 200);
  assert.equal((await vote(b, id, 'down')).status, 200);
  sql("INSERT INTO profiles (user_id, data, user_name, created_at, updated_at) VALUES (500, '{}', 'plain_member', 1, 1)");
  sql("INSERT INTO census_names (user_id, name, wanted_at, found_at) VALUES (600, 'big_contributor', 1, 1)");
  sql('INSERT INTO bur_votes (request_id, voter_id, vote, created_at, updated_at) VALUES (?, 9001, 0, 1, 1)', id);
  sql('INSERT INTO bur_votes (request_id, voter_id, vote, created_at, updated_at) VALUES (?, 9002, 1, 1, 1)', id);
  const res = await makeClient(env).call('GET', `/api/bur/${id}/voters`);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.request_id, id);
  const names = (list) => list.map((x) => [x.id, x.name]);
  assert.equal(res.data.up.length, 2);
  assert.deepEqual(names(res.data.up).find((x) => x[0] === 500)[1], 'plain member');
  assert.deepEqual(names(res.data.up).find((x) => x[0] === 9002), [9002, null], 'a voter nobody knows: no name');
  assert.deepEqual(names(res.data.down), [[600, 'big_contributor']]);
  assert.deepEqual(names(res.data.meh), [[9001, null]]);
  assert.equal(res.data.up[0].id, 500, 'the newest vote comes first');
  assert.equal(res.data.names_pending, true, 'two voters nobody knows are put on the bot name list');
  assert.deepEqual(rows('SELECT user_id FROM census_names WHERE name IS NULL ORDER BY user_id').map((x) => x.user_id), [9001, 9002]);
  assert.equal((await makeClient(env).call('GET', '/api/bur/987654/voters')).status, 404);
});
