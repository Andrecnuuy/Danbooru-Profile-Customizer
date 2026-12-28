// The tag census (script 2.2.1): the bot reads the posts of a tag oldest to newest, counts the posts of every uploader, and the finished ranking answers
// "which place has somebody with N posts" and "how many uploaders does the tag have". Danbooru is a small made-up world (class Posts below).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { ensureSchema } from '../src/schema.js';
import { errorDetail, ingestScan, scanTick } from '../src/scanner.js';
import { BOARD_PAGE, LIMITS, STATUSES, WINDOW, Tally, addPage, boardRows, decodeCounts, encodeCounts, histOf, histOfRows, namesPending, nameStep, parseCounts, pickCensus, postsPath, statusOf, wantCensus, wantedBy } from '../src/census.js';
import { CENSUS, cleanHist, censusBounds, leadersFromHist, rankFromHist, uploadersOfHist } from '../src/tagrules.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

const SECRET = 'correct-horse-battery-staple-0123456789';

/** Danbooru's posts: for each tag a list of posts { id, uploader_id } (ids go up), the tag's total, the uploader report and the pages the bot reads. */
class Posts {
  constructor() {
    this.tags = new Map();
    this.calls = [];
    this.status = null;
    this.stuck = false; // posts.json ignores the id:> part (the same page again)
    this.junk = false; // posts.json answers something that is not a list
    this.noReport = false; // the uploader report answers 403
    this.nextId = 1000;
    this.scanLimit = 0; // > 0: like Danbooru, a search that has to walk more post ids than this before it has its page is cancelled (a 500)
    this.cancelled = 0; // ... and how many were
    this.failPosts = false;
  }
  /** `uploaders` = [[uploader id, posts], ...]; the posts of different uploaders are mixed (a round robin) so ids interleave. */
  addTag(name, uploaders, extra = {}) {
    const t = this.tags.get(name) || { posts: [], total: null, ...extra };
    this.tags.set(name, t);
    const left = uploaders.map(([id, n]) => [id, n]);
    for (let more = true; more;) {
      more = false;
      for (const u of left) if (u[1] > 0) { t.posts.push({ id: this.nextId++, uploader_id: u[0] }); u[1] -= 1; more = true; }
    }
    return t;
  }
  total(name) {
    const t = this.tags.get(name);
    return t ? (t.total ?? t.posts.length) : 0;
  }
  counts(name) {
    const m = new Map();
    for (const p of this.tags.get(name).posts) m.set(p.uploader_id, (m.get(p.uploader_id) || 0) + 1);
    return m;
  }
  install() {
    const self = this;
    const base = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      const names = url.pathname === '/users.json' && url.searchParams.get('search[id]');
      if (url.hostname !== 'danbooru.test' || !(names || /^\/(posts\.json|counts\/|reports\/|tags\.json)/.test(url.pathname))) return base(input, init);
      self.calls.push(url.pathname + url.search);
      const j = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
      const canceled = { success: false, error: 'ActiveRecord::QueryCanceled', message: 'PG::QueryCanceled: ERROR:  canceling statement due to statement timeout\n' };
      if (self.status) return j(canceled, self.status);
      const q = (k) => url.searchParams.get(k);
      if (names && self.noNames) return j({ success: false }, 500); // the name lookup fails (the rest works)
      if (names) return j(names.split(',').map(Number).map((id) => ({ id, name: 'user_' + id }))); // every account exists and is called user_ID
      if (self.noReport && url.pathname.startsWith('/reports/')) return j({ success: false }, 403); // the logged-out bot may not read Danbooru's uploader report
      if (url.pathname === '/counts/posts.json') return j({ counts: { posts: self.total(String(q('tags')).trim()) } });
      if (url.pathname === '/tags.json') { // the category of a tag (a number: 0 general, 1 artist, 3 copyright, 4 character, 5 meta)
        const nm = q('search[name]');
        const t = self.tags.get(nm);
        return j(t ? [{ name: nm, category: t.category ?? 3 }] : []);
      }
      if (url.pathname === '/reports/posts.json') {
        const t = self.tags.get(q('search[tags]'));
        if (!t) return j([]);
        const rows = [...self.counts(q('search[tags]'))].map(([id, n]) => ({ uploader: 'user_' + id, uploader_id: id, posts: n })).sort((a, b) => b.posts - a.posts);
        return j(rows.slice(0, Number(q('search[group_limit]')) || 100));
      }
      // posts.json: "TAG order:id id:>N" or, sliced, "TAG order:id id:A..B", limit, only=id,uploader_id; without tags it is the newest post
      if (self.junk) return j({ not: 'a list' });
      if (self.failPosts && q('tags')) return j(canceled, 500); // every search for posts of a tag is cancelled (the counts and the reports work)
      if (!q('tags')) return j([{ id: self.nextId - 1 }]);
      const parts = String(q('tags')).split(' ');
      const tag = parts[0];
      const slice = parts.find((x) => /^id:\d+\.\.\d+$/.test(x));
      const [from, to] = slice ? slice.slice(3).split('..').map(Number) : [null, null];
      const after = slice ? from - 1 : Number((parts.find((x) => x.startsWith('id:>')) || 'id:>0').slice(4));
      const upto = slice ? to : Infinity;
      const t = self.tags.get(tag);
      if (!t) return j([]);
      const limit = Number(q('limit')) || 20;
      if (self.stuck === true || (self.stuck instanceof Set && self.stuck.has(tag))) return j(t.posts.slice(0, limit));
      const page = t.posts.filter((p) => p.id > after && p.id <= upto).slice(0, limit);
      if (self.scanLimit) {
        // what Danbooru does: it walks the posts from the cursor on until it has a full page (or the slice / the posts are over)
        const reached = page.length >= limit ? page[page.length - 1].id : Math.min(upto, self.nextId - 1);
        if (reached - after > self.scanLimit) { self.cancelled += 1; return j(canceled, 500); }
      }
      return j(page);
    };
  }
}

let env, danbooru, posts, ad;
const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);
const rows = (q, ...a) => env.PROFILES_DB.raw.prepare(q).all(...a).map((r) => ({ ...r }));
const now = () => Math.floor(Date.now() / 1000);
const saved = {};

async function admin() {
  const c = makeClient(env);
  await c.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await c.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return c;
}

beforeEach(async () => {
  env = makeEnv({ SCAN_PACE_MS: '0', CENSUS_NAMES_EVERY: '0', ADMIN_SECRET: SECRET });
  danbooru = new MockDanbooru();
  danbooru.install();
  posts = new Posts();
  posts.install();
  ad = await admin();
});
afterEach(() => { for (const k of Object.keys(saved)) delete saved[k]; });

const censusOn = () => ad.admin('POST', 'census/toggle', { on: true });
const row = (tag) => rows('SELECT * FROM tag_census WHERE tag = ?', tag)[0];
const queue = (tag) => sql("INSERT OR REPLACE INTO tag_census (tag, category, state, requested_at, updated_at) VALUES (?, 'copyright', 'queued', ?, ?)", tag, now(), now());
async function runUntil(done, max = 200, limit = 900) {
  for (let i = 0; i < max; i += 1) {
    await scanTick(env, { limit });
    if (done()) return i + 1;
  }
  throw new Error('the census did not finish in ' + max + ' ticks: ' + JSON.stringify(rows('SELECT tag, state, scanned, last_id, win, tries, error, next_at FROM tag_census')) + ' last calls: ' + JSON.stringify(posts.calls.slice(-6)));
}

/** 300 uploaders (ids 5000..5299): uploader k made 1 + (k % 7) posts, the first five made a lot more. */
function manyUploaders(n = 300) {
  const list = [];
  for (let k = 0; k < n; k += 1) list.push([5000 + k, k < 5 ? 400 - k * 10 : 1 + (k % 7)]);
  return list;
}

// ------------------------------------------------------------------ the pieces

test('the working list: counts go in, merge into a sorted list and come back from their text; unreadable text is refused', () => {
  const t1 = new Tally(null);
  for (const id of [30, 10, 20, 10, 10, 30]) t1.add(id);
  assert.equal(t1.distinct, 3);
  const a = t1.merged();
  assert.deepEqual([...a], [10, 3, 20, 1, 30, 2], 'sorted by uploader id: id, posts, id, posts');
  const text = encodeCounts(a);
  assert.deepEqual([...decodeCounts(text)], [...a]);
  const t2 = new Tally(decodeCounts(text));
  for (const id of [20, 25, 5, 5]) t2.add(id);
  assert.equal(t2.distinct, 5, 'two new uploaders (25 and 5) on top of three saved ones');
  assert.deepEqual([...t2.merged()], [5, 2, 10, 3, 20, 2, 25, 1, 30, 2]);
  assert.equal(decodeCounts('').length, 0);
  assert.equal(decodeCounts('@@not base64@@'), null);
  assert.equal(decodeCounts(btoa('1234')), null, 'not a whole number of pairs');
  // a big list survives the text form (8192-byte pieces)
  const big = new Tally(null);
  for (let i = 1; i <= 20000; i += 1) { big.add(i * 7); if (i % 3 === 0) big.add(i * 7); }
  const m = big.merged();
  assert.deepEqual([...decodeCounts(encodeCounts(m))], [...m]);
});

test('addPage counts every post, skips posts without an uploader and reports the highest id', () => {
  const t = new Tally(null);
  const r = addPage(t, [{ id: 5, uploader_id: 1 }, { id: 9, uploader_id: 1 }, { id: 7, uploader_id: 2 }, { id: 8 }, { id: 6, uploader_id: -3 }], 4);
  assert.deepEqual(r, { last: 9, n: 5 });
  assert.equal(t.distinct, 2);
  assert.deepEqual(addPage(new Tally(null), [], 77), { last: 77, n: 0 });
});

test('the ranking histogram: place, number of uploaders and the leaders come from it; a broken one is refused', () => {
  const list = new Tally(null);
  for (const [id, n] of [[1, 50], [2, 50], [3, 30], [4, 7], [5, 7], [6, 7], [7, 1]]) for (let i = 0; i < n; i += 1) list.add(id);
  const hist = histOf(list.merged());
  assert.deepEqual(hist, [[50, 2], [30, 1], [7, 3], [1, 1]]);
  assert.equal(uploadersOfHist(hist), 7);
  assert.equal(rankFromHist(hist, 60), 1);
  assert.equal(rankFromHist(hist, 50), 1, 'ties share the better place');
  assert.equal(rankFromHist(hist, 49), 3);
  assert.equal(rankFromHist(hist, 30), 3);
  assert.equal(rankFromHist(hist, 8), 4);
  assert.equal(rankFromHist(hist, 7), 4);
  assert.equal(rankFromHist(hist, 2), 7);
  assert.equal(rankFromHist(hist, 0), 8);
  assert.deepEqual(leadersFromHist(hist), { 1: 50, 3: 30 }, 'only 7 uploaders: no place 10');
  assert.deepEqual(histOfRows([{ count: 5 }, { count: 5 }, { count: 2 }]), [[5, 2], [2, 1]]);
  assert.equal(cleanHist('[[5,2],[2,1]]').length, 2);
  for (const bad of [null, '', '[]', '{}', '[[5,2],[5,1]]', '[[2,1],[5,2]]', '[[0,1]]', '[[5,0]]', '[[5.5,1]]', '[["5",1]]', 'nope']) assert.equal(cleanHist(bad), null, String(bad));
});

test('what a census row says about the number of uploaders', () => {
  const hist = [[50, 2], [7, 3], [1, 5]];
  assert.deepEqual(censusBounds({ hist, snap_posts: 400 }, 400), { min: 10, max: 10 }, 'nothing new since: exactly 10');
  assert.deepEqual(censusBounds({ hist, snap_posts: 400 }, 450), { min: 10, max: 60 }, '50 new posts can add at most 50 uploaders');
  assert.deepEqual(censusBounds({ hist, snap_posts: 400 }, 300), { min: 10, max: 10 }, 'fewer posts than then (deletions) add nobody');
  assert.deepEqual(censusBounds({ hist, snap_posts: null }, 450), { min: 10, max: null });
  assert.deepEqual(censusBounds({ state: 'big', uploaders: 15000 }, 900000), { min: 15000, max: null });
  assert.deepEqual(censusBounds({ state: 'running', uploaders: 120, scanned: 2000 }, 2600), { min: 120, max: 720 });
  assert.deepEqual(censusBounds({ state: 'queued', uploaders: 0 }, 2600), { min: null, max: null });
  assert.deepEqual(censusBounds(null, 10), { min: null, max: null });
});

test('the path of a page: the tag, oldest first, after the last post, only what is needed', () => {
  assert.equal(decodeURIComponent(postsPath('blue_archive', 22424)), '/posts.json?tags=blue_archive order:id id:>22424&limit=200&only=id,uploader_id');
  assert.equal(decodeURIComponent(postsPath('re:zero', 0)), '/posts.json?tags=re:zero order:id id:>0&limit=200&only=id,uploader_id');
});

test('which tags the scans queue: reports that were full (somebody qualified there)', () => {
  const want = wantedBy([
    { ok: true, tag: 'a', category: 'copyright', rank: 5, uploaders: 100 },
    { ok: true, tag: 'b', category: 'character', rank: 70, uploaders: 150 },
    { ok: true, tag: 'c', rank: 3, uploaders: 12 }, // a short report is the whole list
    { ok: true, tag: 'd', rank: null, uploaders: null },
    { ok: false, tag: 'e', uploaders: 500 },
  ]);
  assert.deepEqual(want, [{ tag: 'a', category: 'copyright' }, { tag: 'b', category: 'character' }]);
});

test('?counts=a:12,b:3 is read tag by tag, the tag is everything before the LAST colon', () => {
  const m = parseCounts('blue_archive:1200,re:zero_kara:35,bad,:5,x:-1,y:1.5,blue_archive:9');
  assert.deepEqual([...m], [['blue_archive', 1200], ['re:zero_kara', 35]]);
});

// ------------------------------------------------------------------ the bot reads a tag

test('a tag with a short report (fewer than 100 uploaders) is finished from the report alone, with its exact ranking', async () => {
  posts.addTag('small_tag', [[11, 30], [12, 20], [13, 20], [14, 5]]);
  queue('small_tag');
  await censusOn();
  const out = await scanTick(env, { limit: 900 });
  assert.equal(out.census, 'small_tag');
  const r = row('small_tag');
  assert.equal(r.state, 'done');
  assert.equal(r.uploaders, 4);
  assert.deepEqual(JSON.parse(r.hist), [[30, 1], [20, 2], [5, 1]]);
  assert.equal(r.snap_posts, 75);
  assert.equal(r.counts, null, 'nothing to keep: the report was the whole list');
  assert.equal(JSON.parse(r.top).length, 4);
  assert.equal(posts.calls.filter((c) => /^\/posts\.json/.test(c)).length, 0, 'not a single post was read');
  assert.ok(r.next_at > now() + 20 * 86400, 'looked at again after 3 weeks');
});

test('a bigger tag is read oldest to newest over several ticks and ends as an exact ranking; every page continues after the last post', async () => {
  const list = manyUploaders(300);
  posts.addTag('big_series', list);
  queue('big_series');
  await censusOn();
  const total = posts.total('big_series');
  assert.ok(total > 1000);
  const ticks = await runUntil(() => (row('big_series') || {}).state === 'done');
  assert.ok(ticks >= 1);
  const r = row('big_series');
  assert.equal(r.state, 'done');
  assert.equal(r.uploaders, 300);
  assert.equal(r.scanned, total);
  assert.equal(r.snap_posts, total);
  const truth = [...posts.counts('big_series').values()];
  assert.deepEqual(JSON.parse(r.hist), histOf(Uint32Array.from(truth.flatMap((n, i) => [i + 1, n]))), 'the histogram is exactly the truth');
  assert.equal(r.last_id, posts.tags.get('big_series').posts.at(-1).id);
  // every page asks for the posts after the one before, never twice the same
  const ids = posts.calls.filter((c) => /^\/posts\.json/.test(c)).map((c) => Number(/id:>(\d+)/.exec(decodeURIComponent(c))[1]));
  assert.equal(ids[0], 0);
  for (let i = 1; i < ids.length; i += 1) assert.ok(ids[i] >= ids[i - 1], 'never going back');
  assert.ok(ids.every((id, i) => i === 0 || id > 0));
  // the same report with the public lookup: a person with 385 posts is place 3 (of the 5 big ones: 400, 390, 380, 370, 360)
  const lookup = await makeClient(env).call('GET', '/api/tag-census?tags=big_series&counts=big_series:385');
  assert.equal(lookup.status, 200);
  const e = lookup.data.tags.big_series;
  assert.equal(e.rank, 3, '400 and 390 made more than 385');
  assert.equal(e.of, 300);
  assert.equal(e.state, 'done');
  assert.equal(e.usable, true);
  assert.deepEqual(e.leaders, { 1: 400, 3: 380, 10: 7 });
  assert.equal(e.hist, undefined, 'the ranking itself is not sent with a count lookup');
});

test('after 3 weeks only the new posts are read (id:>last), and the ranking is made again from the old counts plus the new ones', async () => {
  posts.addTag('big_series', manyUploaders(300));
  queue('big_series');
  await censusOn();
  await runUntil(() => (row('big_series') || {}).state === 'done');
  const before = row('big_series');
  const lastId = before.last_id;
  assert.ok(before.counts, 'the counts are kept for the next round');
  posts.calls.length = 0;
  // not due yet: nothing happens
  await scanTick(env, { limit: 900 });
  assert.equal(posts.calls.length, 0);
  // new posts: a new uploader (9001) with 4, and an old one (5000) with 10 more
  posts.addTag('big_series', [[9001, 4], [5000, 10]]);
  sql("UPDATE tag_census SET next_at = 1 WHERE tag = 'big_series'");
  await runUntil(() => (row('big_series') || {}).state === 'done' && row('big_series').last_id > lastId);
  const after = row('big_series');
  const firstPage = posts.calls.find((c) => /^\/posts\.json/.test(c));
  assert.equal(Number(/id:>(\d+)/.exec(decodeURIComponent(firstPage))[1]), lastId, 'it starts after the last post it read');
  assert.equal(posts.calls.filter((c) => /^\/posts\.json/.test(c)).length, 2, 'one page of 14 new posts and the empty page after it');
  assert.equal(after.uploaders, 301);
  assert.equal(after.scanned, before.scanned + 14);
  const hist = JSON.parse(after.hist);
  assert.equal(uploadersOfHist(hist), 301);
  assert.equal(rankFromHist(hist, 410), 1, 'uploader 5000 now has 400 + 10 = 410');
  assert.equal(rankFromHist(hist, 405), 2);
});

test('while a new pass runs the old ranking stays usable', async () => {
  posts.addTag('big_series', manyUploaders(300));
  queue('big_series');
  await censusOn();
  await runUntil(() => (row('big_series') || {}).state === 'done');
  posts.addTag('big_series', [[9002, 3]]);
  sql("UPDATE tag_census SET next_at = 1 WHERE tag = 'big_series'");
  posts.status = 500; // Danbooru is having a bad time: the pass cannot finish
  await scanTick(env, { limit: 900 });
  const r = row('big_series');
  assert.notEqual(r.hist, null, 'the finished ranking is still there');
  const got = await makeClient(env).call('GET', '/api/tag-census?tags=big_series&counts=big_series:50');
  assert.equal(got.data.tags.big_series.usable, true);
  assert.ok(got.data.tags.big_series.rank >= 1);
});

test('a tag that reaches the cap is "big": the list is dropped, the count only says "at least", places come from the report', async () => {
  // 16,000 different uploaders with one post each: past the cap of 15,000 (the smallest cap the settings allow)
  posts.addTag('huge_series', Array.from({ length: 16000 }, (_, i) => [100000 + i, 1]));
  queue('huge_series');
  await censusOn();
  await runUntil(() => (row('huge_series') || {}).state === 'big');
  const r = row('huge_series');
  assert.equal(r.state, 'big');
  assert.ok(r.uploaders >= 15000 && r.uploaders <= 15000 + CENSUS.page, 'stopped as soon as the page that crossed the cap was counted: ' + r.uploaders);
  assert.equal(r.counts, null, 'the working list is dropped');
  assert.equal(r.hist, null);
  assert.ok(r.scanned < 16000, 'the rest of the posts were never read');
  assert.ok(JSON.parse(r.top).length === 100, 'the report\'s top 100 is kept for the public page');
  const got = await makeClient(env).call('GET', '/api/tag-census?tags=huge_series&counts=huge_series:40');
  const e = got.data.tags.huge_series;
  assert.equal(e.state, 'big');
  assert.equal(e.at_least, true);
  assert.equal(e.usable, false);
  assert.equal(e.rank, undefined, 'no ranking to take a place from: the report decides');
  // a big tag is only refreshed in its top list after 3 weeks, never counted again
  posts.calls.length = 0;
  sql("UPDATE tag_census SET next_at = 1 WHERE tag = 'huge_series'");
  await scanTick(env, { limit: 900 });
  assert.equal(posts.calls.filter((c) => /^\/posts\.json/.test(c)).length, 0);
  assert.equal(row('huge_series').state, 'big');
  assert.ok(row('huge_series').next_at > now() + 20 * 86400);
});

// ------------------------------------------------------------------ trouble

test('a page that is not a list or never moves ahead counts as trouble: the tag waits longer and longer, never gives up, and "Try now" continues it', async () => {
  posts.addTag('odd_series', manyUploaders(300));
  queue('odd_series');
  await censusOn();
  posts.stuck = new Set(['odd_series']);
  await scanTick(env, { limit: 900 });
  let r = row('odd_series');
  assert.equal(r.state, 'running');
  assert.equal(r.tries, 1);
  assert.equal(r.error, 'stuck');
  assert.ok(r.next_at > now() && r.next_at <= now() + 61, 'waits a minute before the next try');
  const waits = [];
  for (let i = 0; i < 7; i += 1) {
    sql("UPDATE tag_census SET next_at = 0 WHERE tag = 'odd_series'");
    await scanTick(env, { limit: 900 });
    waits.push(row('odd_series').next_at - now());
  }
  r = row('odd_series');
  assert.equal(r.state, 'running', 'it never fails');
  assert.equal(r.tries, 8);
  assert.ok(waits[0] > 100 && waits[0] <= 121, '2 minutes after the second failure: ' + waits[0]);
  assert.ok(waits[1] > 220 && waits[1] <= 241, '4 minutes after the third: ' + waits[1]);
  assert.ok(waits[6] > 3500 && waits[6] <= 3601, 'an hour at most: ' + waits[6]);
  // while it waits another tag is counted (one stuck tag does not hold the others back)
  posts.addTag('other_series', manyUploaders(300));
  queue('other_series');
  await runUntil(() => row('other_series').state === 'done');
  assert.equal(row('odd_series').state, 'running');
  // "Try now" (not "Again"): what was counted stays, it continues
  posts.stuck = false;
  const retry = await ad.admin('POST', 'census/retry', { tag: 'odd_series' });
  assert.equal(retry.status, 200);
  assert.equal(row('odd_series').next_at, 0);
  assert.equal(row('odd_series').tries, 0);
  await runUntil(() => row('odd_series').state === 'done');
  posts.junk = true;
  posts.addTag('odd_series', [[1, 1]]);
  sql("UPDATE tag_census SET next_at = 1 WHERE tag = 'odd_series'");
  await scanTick(env, { limit: 900 });
  assert.equal(row('odd_series').error, 'bad_response');
});

test('Danbooru refusing (429) pauses the bot, and the census saves what it had', async () => {
  posts.addTag('big_series', manyUploaders(300));
  queue('big_series');
  await censusOn();
  posts.status = 429;
  const out = await scanTick(env, { limit: 900 });
  assert.ok(out.census_blocked, 'blocked');
  const again = await scanTick(env, { limit: 900 });
  assert.equal(again.skipped, 'paused');
});

test('a tag with more posts than the limit is not read before the admin allows it: it waits on the approval list, whatever its type', async () => {
  posts.addTag('giant', manyUploaders(300), { total: CENSUS.maxPosts + 1 });
  queue('giant');
  await censusOn();
  await scanTick(env, { limit: 900 });
  const r = row('giant');
  assert.equal(r.approval, 'pending');
  assert.equal(r.state, 'queued');
  assert.equal(r.error, null);
  assert.equal(posts.calls.filter((c) => /^\/posts\.json/.test(c)).length, 0);
  const st = (await ad.admin('GET', 'census')).data;
  assert.ok(st.approvals.some((a) => a.tag === 'giant'), 'listed for a yes or no');
});

test('the census is off until it is switched on, and a tick with both jobs off does nothing', async () => {
  posts.addTag('big_series', manyUploaders(300));
  queue('big_series');
  const out = await scanTick(env, { limit: 900 });
  assert.equal(out.skipped, 'off');
  assert.equal(row('big_series').state, 'queued');
});

// ------------------------------------------------------------------ the public side

test('the public lookups: list, one tag with its top 100 and ranking, several tags with counts; no login needed', async () => {
  posts.addTag('big_series', manyUploaders(300));
  posts.addTag('small_tag', [[11, 30], [12, 20]]);
  queue('big_series');
  queue('small_tag');
  await censusOn();
  await runUntil(() => ['big_series', 'small_tag'].every((t) => (row(t) || {}).state === 'done'));
  const c = makeClient(env);
  const list = await c.call('GET', '/api/tag-census/list?order=uploaders');
  assert.equal(list.status, 200);
  assert.equal(list.data.total, 2);
  assert.deepEqual(list.data.rows.map((r) => r.tag), ['big_series', 'small_tag']);
  assert.equal(list.data.cap, CENSUS.capDefault);
  assert.equal(list.data.rows[0].hist, undefined, 'the list does not carry rankings');
  const one = await c.call('GET', '/api/tag-census/big_series');
  assert.equal(one.status, 200);
  assert.equal(one.data.uploaders, 300);
  assert.equal(one.data.top.length, 100);
  assert.equal(one.data.top[0].rank, 1);
  assert.equal(one.data.top[0].count, 400);
  assert.ok(one.data.ranking.length > 3);
  assert.equal(uploadersOfHist(one.data.ranking), 300);
  assert.equal((await c.call('GET', '/api/tag-census/not_counted')).status, 404);
  const many = await c.call('GET', '/api/tag-census?tags=small_tag,not_counted,big_series&counts=small_tag:25,big_series:2');
  assert.equal(many.data.tags.small_tag.rank, 2, '30 is ahead of 25');
  assert.equal(many.data.tags.small_tag.of, 2);
  const ahead = [...posts.counts('big_series').values()].filter((n) => n > 2).length;
  assert.equal(many.data.tags.big_series.rank, ahead + 1);
  assert.equal(many.data.tags.not_counted, undefined);
  // the page itself
  const page = await c.call('GET', '/uploaders');
  assert.equal(page.status, 200);
  assert.match(page.res.headers.get('content-security-policy'), /script-src 'nonce-/);
  const text = await page.res.text();
  assert.match(text, /Tag uploader counts/);
  assert.doesNotMatch(text, /__NONCE__/);
});

test('the script asks for tags to be counted: it needs a passkey, adds each tag once and is limited', async () => {
  const c = makeClient(env);
  const anon = await c.call('POST', '/api/tag-census/want', { tags: ['blue_archive'] });
  assert.notEqual(anon.status, 200);
  const k = await c.call('POST', '/api/passkey/request', { user_id: 500 });
  assert.equal(k.status, 200, JSON.stringify(k.data));
  const key = danbooru.lastPasskey();
  const ok = await c.call('POST', '/api/tag-census/want', { user_id: 500, passkey: key, tags: ['blue_archive', 'blue_archive', 'commentary_request', 'rare_series', 'Bad Tag!!'] });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.queued, 2, 'blue_archive once and rare_series; the commentary tag is never counted');
  assert.deepEqual(rows('SELECT tag, state, requested_by FROM tag_census ORDER BY tag'), [
    { tag: 'blue_archive', state: 'queued', requested_by: 500 },
    { tag: 'rare_series', state: 'queued', requested_by: 500 },
  ]);
  const again = await c.call('POST', '/api/tag-census/want', { user_id: 500, passkey: key, tags: ['blue_archive'] });
  assert.equal(again.data.queued, 0, 'already there');
});

test('the queue has a limit, so asking for tags cannot fill the database', async () => {
  const many = Array.from({ length: 40 }, (_, i) => 'tag_' + i);
  sql("DELETE FROM tag_census");
  for (let i = 0; i < LIMITS.maxQueue; i += 1) sql("INSERT INTO tag_census (tag, state, requested_at, updated_at) VALUES (?, 'queued', 1, 1)", 'q_' + i);
  const c = makeClient(env);
  await c.call('POST', '/api/passkey/request', { user_id: 500 });
  const r = await c.call('POST', '/api/tag-census/want', { user_id: 500, passkey: danbooru.lastPasskey(), tags: many });
  assert.equal(r.data.queued, 0);
});

// ------------------------------------------------------------------ the admin's side

test('admin: the switch, the settings (cap 15,000 to 100,000, share 10 to 100), adding tags, queueing from the scans, again and remove', async () => {
  const s0 = (await ad.admin('GET', 'census')).data;
  assert.equal(s0.on, false);
  assert.equal(s0.cap, 15000);
  assert.equal(s0.cap_min, 15000);
  assert.equal(s0.cap_max, 100000);
  assert.equal(s0.share, 50);
  assert.equal((await censusOn()).status, 200);
  assert.equal((await ad.admin('GET', 'census')).data.on, true);
  assert.equal((await ad.admin('POST', 'census/settings', { cap: 9999 })).status, 422);
  assert.equal((await ad.admin('POST', 'census/settings', { cap: 100001 })).status, 422);
  assert.equal((await ad.admin('POST', 'census/settings', { share: 5 })).status, 422);
  assert.equal((await ad.admin('POST', 'census/settings', { cap: 20000, share: 70 })).status, 200);
  const s1 = (await ad.admin('GET', 'census')).data;
  assert.equal(s1.cap, 20000);
  assert.equal(s1.share, 70);
  const add = await ad.admin('POST', 'census/add', { tags: 'aaa bbb, ccc commentary_x' });
  assert.deepEqual([add.data.added, add.data.already], [3, 0]);
  assert.equal((await ad.admin('POST', 'census/add', { tags: 'aaa' })).data.already, 1);
  // from the scans: a badge holder's tag, a candidate with a full report, a person's progress with a full report
  sql("INSERT INTO tag_badges (tag, category, name, icon, created_at, updated_at) VALUES ('held_tag', 'copyright', 'Held', 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png', 1, 1)");
  sql("INSERT INTO tag_holders (user_id, tag, count, total, rank, tier, honorary, scanned_by, created_at, updated_at) VALUES (500, 'held_tag', 5, 9, 1, 'top1', 0, 0, 1, 1)");
  sql("INSERT INTO scan_candidates (user_id, tag, category, count, total, rank, uploaders, tier, honorary, added, scanned_at) VALUES (500, 'cand_tag', 'character', 200, 900, 30, 1200, 'top5pct', 0, 0, 1)");
  sql("INSERT INTO scan_candidates (user_id, tag, category, count, total, rank, uploaders, tier, honorary, added, scanned_at) VALUES (500, 'short_tag', 'character', 200, 900, 3, 40, 'top3', 0, 0, 1)");
  const q = await ad.admin('POST', 'census/queue-scans', {});
  assert.equal(q.status, 200, JSON.stringify(q.data));
  const tags = rows('SELECT tag FROM tag_census ORDER BY tag').map((r) => r.tag);
  assert.ok(tags.includes('held_tag') && tags.includes('cand_tag'), tags.join());
  assert.ok(!tags.includes('short_tag'), 'a short report is the whole list: nothing to count');
  // again / remove
  sql("UPDATE tag_census SET state = 'failed', tries = 5, error = 'stuck' WHERE tag = 'aaa'");
  assert.equal((await ad.admin('POST', 'census/again', { tag: 'aaa' })).status, 200);
  assert.deepEqual(rows("SELECT state, tries, error FROM tag_census WHERE tag = 'aaa'"), [{ state: 'queued', tries: 0, error: null }]);
  assert.equal((await ad.admin('POST', 'census/again', { tag: 'zzz_none' })).status, 404);
  assert.equal((await ad.admin('POST', 'census/delete', { tag: 'aaa' })).status, 200);
  assert.equal(row('aaa'), undefined);
});

test('logged-in people (not only the admin) read the census in the /database site, and only the admin changes it', async () => {
  posts.addTag('small_tag', [[11, 30], [12, 20]]);
  queue('small_tag');
  await censusOn();
  await scanTick(env, { limit: 900 });
  const list = await ad.admin('GET', 'census/list');
  assert.equal(list.status, 200);
  assert.equal(list.data.rows[0].tag, 'small_tag');
  const one = await ad.admin('GET', 'census/tag/small_tag');
  assert.equal(one.data.uploaders, 2);
  const stranger = makeClient(env);
  assert.notEqual((await stranger.admin('GET', 'census')).status, 200);
  assert.notEqual((await stranger.admin('POST', 'census/toggle', { on: true })).status, 200);
});

test('the census is not part of the backups (it is derived data the bot makes again)', async () => {
  const { buildBackup } = await import('../src/backup.js');
  sql("INSERT INTO tag_census (tag, state, requested_at, updated_at) VALUES ('x', 'queued', 1, 1)");
  const b = await buildBackup(env, { includeHistory: false });
  assert.equal(b.tag_census, undefined);
});

// ------------------------------------------------------------------ 2.2.2: one tag at a time, the leaderboard, the waiting list, "Count anyway"

test('the leaderboard comes from the bot\'s own counts (Danbooru\'s report is not needed) and the names are looked up afterwards', async () => {
  posts.noReport = true;
  posts.addTag('lb_series', manyUploaders(300));
  queue('lb_series');
  await censusOn();
  await runUntil(() => row('lb_series').state === 'done');
  await runUntil(() => !String(row('lb_series').top).includes(',"",'), 20);
  const view = (await ad.admin('GET', 'census/tag/lb_series')).data;
  assert.equal(view.top.length, 100);
  assert.deepEqual(view.top.slice(0, 2).map((x) => [x.rank, x.user_id, x.count, x.name]), [[1, 5000, 400, 'user 5000'], [2, 5001, 390, 'user 5001']]);
  for (let i = 1; i < view.top.length; i += 1) assert.ok(view.top[i].count <= view.top[i - 1].count, 'sorted by posts');
  assert.equal(view.top_pending, false);
  assert.equal(view.uploaders, 300);
});

test('a finished tag counted by an older version (no leaderboard) gets one made from its saved counts', async () => {
  posts.noReport = true;
  posts.addTag('old_series', manyUploaders(120));
  queue('old_series');
  await censusOn();
  await runUntil(() => row('old_series').state === 'done');
  await runUntil(() => row('old_series').top && !String(row('old_series').top).includes(',"",'), 20);
  sql("UPDATE tag_census SET top = NULL, top_at = NULL WHERE tag = 'old_series'");
  await runUntil(() => row('old_series').top && !String(row('old_series').top).includes(',"",'), 20);
  assert.equal(JSON.parse(row('old_series').top).length, 100);
});

test('tags are counted one at a time: the one that runs is finished before the next one starts', async () => {
  for (const n of ['t_a', 't_b', 't_c']) { posts.addTag(n, manyUploaders(300).concat([[9999, 6000]])); queue(n); } // (9,000 posts: three ticks each)
  await censusOn();
  const started = new Set();
  for (let i = 0; i < 200 && rows("SELECT 1 FROM tag_census WHERE state <> 'done'").length; i += 1) {
    await scanTick(env, { limit: 20 });
    const open = rows("SELECT tag FROM tag_census WHERE state = 'running' AND scanned > 0");
    assert.ok(open.length <= 1, 'only one tag is in progress, not ' + open.map((r) => r.tag).join(','));
    for (const r of open) started.add(r.tag);
  }
  assert.deepEqual([...started], ['t_a', 't_b', 't_c'], 'in the order they were asked');
  assert.deepEqual(rows('SELECT state FROM tag_census').map((r) => r.state), ['done', 'done', 'done']);
});

test('the two jobs take turns by the share setting, and a job without work gives its minute to the other', async () => {
  posts.addTag('turn_series', manyUploaders(300).concat([[9999, 40000]])); // (200 pages: more than six ticks)
  queue('turn_series');
  await censusOn();
  await ad.admin('POST', 'scan/toggle', { on: true });
  await ad.admin('POST', 'census/settings', { share: 50 });
  const realNow = Date.now;
  const firstMinute = Math.floor(realNow() / 60000) + 2000; // read once: the test may run across the end of a minute
  try {
    const turns = [];
    for (let m = 0; m < 6; m += 1) {
      Date.now = () => (firstMinute + m) * 60000;
      env.KEYS_DB.raw.prepare("UPDATE settings SET value = '0' WHERE key = 'scan_lock'").run();
      turns.push((await scanTick(env, { limit: 15 })).turn);
    }
    assert.equal(new Set(turns).size, 2, 'both get minutes: ' + turns);
    assert.equal(turns.filter((t) => t === 'census').length, 3, 'half of the minutes: ' + turns);
  } finally {
    Date.now = realNow;
  }
  // nobody to scan: the people's minutes go to the uploader scan
  const out = await scanTick(env, { limit: 900 });
  assert.ok(out.census, 'the census worked even in a people minute');
});

test('an approved tag with more than a million posts is counted to the end, and no report is asked for it', async () => {
  posts.addTag('giant2', manyUploaders(300), { total: CENSUS.maxPosts + 1 });
  queue('giant2');
  await censusOn();
  await scanTick(env, { limit: 900 });
  assert.equal(row('giant2').approval, 'pending');
  const reports = () => posts.calls.filter((c) => c.startsWith('/reports/') && c.includes('giant2')).length;
  const asked = reports();
  assert.equal((await ad.admin('POST', 'census/approve', { tag: 'giant2' })).status, 200);
  await runUntil(() => row('giant2').state === 'done');
  assert.equal(row('giant2').error, null);
  assert.ok(row('giant2').hist, 'it has a ranking of its own');
  assert.equal(reports(), asked, 'no report once its size is known');
});

test('a tag left "too big (not read)" by an older version goes to the approval list; one that was voted in is counted', async () => {
  posts.addTag('old_giant', manyUploaders(300), { total: CENSUS.maxPosts + 1 });
  posts.addTag('voted_giant', manyUploaders(300), { total: CENSUS.maxPosts + 1 });
  for (const tag of ['old_giant', 'voted_giant']) sql("INSERT INTO tag_census (tag, category, state, total, error, requested_at, updated_at, next_at) VALUES (?, 'general', 'big', ?, 'too_many_posts', 1, 1, 9999999999)", tag, CENSUS.maxPosts + 1);
  sql("INSERT INTO bur_requests (tag, new_name, new_icon, old_name, old_icon, requested_by, created_at, ends_at, status, score, kind) VALUES ('voted_giant', '', '', '', '', 1, 1, 2, 'applied', 10, 'badge')");
  await ensureSchema({ ...env, PROFILES_DB: Object.create(env.PROFILES_DB) }); // as a new Worker instance does
  assert.equal(row('old_giant').state, 'queued');
  assert.equal(row('voted_giant').approval, 'approved');
  await censusOn();
  await runUntil(() => row('old_giant').approval === 'pending' && row('voted_giant').state === 'done');
});

test('the badge scan and the uploader scan feed each other: a person who qualifies where no ranking exists waits, the tag is counted first, and they are checked again the minute it is done', async () => {
  const ICON = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
  sql("INSERT INTO tag_badges (tag, category, name, icon, created_at, updated_at) VALUES ('wait_series', 'copyright', 'Waiting', ?, 1, 1)", ICON);
  posts.noReport = true;
  posts.addTag('zz_older_request', manyUploaders(300));
  sql("INSERT INTO tag_census (tag, category, state, requested_at, updated_at) VALUES ('zz_older_request', 'copyright', 'queued', 1, 1)");
  posts.addTag('wait_series', manyUploaders(300));
  const summary = await ingestScan(env, { userId: 777, name: 'waiter', data: null, progress: false, tags: [
    { tag: 'wait_series', category: 'copyright', ok: true, count: 1500, total: 100000, rank: null, uploaders: null, uploaders_max: null, outside: false, want: true },
  ] });
  assert.equal(summary.waiting, 1);
  assert.equal(summary.census, 1, 'the tag was queued');
  assert.equal(rows('SELECT * FROM census_waiters').length, 1);
  assert.equal(rows('SELECT COUNT(*) AS n FROM tag_holders WHERE user_id = 777')[0].n, 0, 'nothing is given or taken while the rank is unknown');
  await censusOn();
  await runUntil(() => row('wait_series').state === 'done');
  assert.equal(row('zz_older_request').scanned, 0, 'the tag somebody waits for went first, although another was asked earlier');
  await runUntil(() => rows('SELECT * FROM census_waiters').length === 0, 20);
  const holder = rows('SELECT * FROM tag_holders WHERE user_id = 777 AND tag = ?', 'wait_series')[0];
  assert.ok(holder, 'the badge was given');
  assert.equal(holder.rank, 1);
  assert.equal(holder.scanned_by, 0);
});

test('people are put on the waiting list only when they qualify by count and no finished ranking exists (and not for a tag the census gave up on)', async () => {
  const r = (tag, extra = {}) => ({ tag, category: 'copyright', ok: true, count: 400, total: 3000, rank: null, uploaders: null, uploaders_max: null, outside: false, ...extra });
  await ingestScan(env, { userId: 778, name: 'x', data: null, progress: false, tags: [r('with_want', { want: true }), r('no_want')] });
  assert.deepEqual(rows('SELECT tag FROM census_waiters WHERE user_id = 778').map((x) => x.tag), ['with_want']);
  // the same person again: one row per tag and person, the newest count
  await ingestScan(env, { userId: 778, name: 'x', data: null, progress: false, tags: [r('with_want', { want: true, count: 450 })] });
  const w = rows('SELECT * FROM census_waiters WHERE user_id = 778');
  assert.equal(w.length, 1);
  assert.equal(w[0].count, 450);
  assert.equal(wantedBy([{ tag: 'a', want: true }, { tag: 'b', uploaders: 10 }, { tag: 'c', uploaders: 100 }]).map((x) => x.tag).join(), 'a,c');
});

// ------------------------------------------------------------------ 2.3.0: the leaderboard shows up even without names, and every place can be browsed (100 per page)

const board = async (tag, page) => {
  const r = await worker.fetch(new Request(`https://x.test/api/tag-census/${tag}${page ? '?page=' + page : ''}`), env);
  return { status: r.status, cache: r.headers.get('cache-control'), data: await r.json() };
};
/** A finished tag with 300 uploaders (see manyUploaders), counted by the bot. */
async function finished(tag = 'wide_tag') {
  posts.addTag(tag, manyUploaders(300));
  queue(tag);
  await censusOn();
  await runUntil(() => row(tag).state === 'done');
  return tag;
}

test('2.3.0 ?uid= : the person\'s own older entry in the ranking is not counted as somebody ahead of them (only the top rows keep who is who)', async () => {
  const tag = await finished();
  const top = JSON.parse(row(tag).top);
  const first = top[0]; // [id, name, posts]: the biggest uploader
  const second = top[1];
  const place = async (count, uid) => (await makeClient(env).call('GET', `/api/tag-census?tags=${tag}&counts=${tag}:${count}${uid ? '&uid=' + uid : ''}`)).data.tags[tag].rank;
  const between = first[2] - 1; // the biggest uploader has deleted posts and has one less than the stored number now
  assert.equal(await place(between), 2, 'without uid: the stored number of the person themselves counts as one ahead');
  assert.equal(await place(between, first[0]), 1, 'with uid: that entry is themselves');
  assert.equal(await place(between, second[0]), 2, 'somebody else\'s id changes nothing');
  assert.equal(await place(between, 'x'), 2, 'a bad uid is ignored');
  assert.equal(await place(first[2] + 5, first[0]), 1, 'an own entry that is not above the count changes nothing');
});

test('a page of the leaderboard equals the same places of the fully sorted list, ties included (older account first)', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const list = [];
  for (let id = 100; id < 700; id += 1) list.push(id, 1 + Math.floor(rnd() * 18)); // lots of equal counts
  const hist = histOf(list);
  const sorted = [];
  for (let i = 0; i < list.length; i += 2) sorted.push([list[i], list[i + 1]]);
  sorted.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  for (let page = 1; page <= 7; page += 1) {
    assert.deepEqual(boardRows(list, hist, page), sorted.slice((page - 1) * BOARD_PAGE, page * BOARD_PAGE), 'page ' + page);
  }
  assert.deepEqual(boardRows(list, hist, 7), [], 'a page past the end is empty');
  assert.deepEqual(boardRows(list, hist, 3, 7), sorted.slice(14, 21), 'other page sizes work too');
});

test('page 1 appears even when the names cannot be looked up, deeper pages are cut from the finished list, and names fill in by themselves', async () => {
  posts.noNames = true;
  const tag = await finished();
  sql('UPDATE tag_census SET top = NULL WHERE tag = ?', tag); // a tag counted by an older version: no leaderboard saved yet
  await scanTick(env, { limit: 900 }); // nothing to count: the names step runs
  let b = await board(tag);
  assert.equal(b.data.top.length, 100, 'the leaderboard exists although Danbooru would not give any name');
  assert.equal(b.data.top[0].rank, 1);
  assert.equal(b.data.top[0].name, null);
  assert.equal(b.data.top_pending, true);
  assert.equal(b.data.pages, 3);
  assert.equal(b.data.uploaders, 300);
  posts.noNames = false;
  await scanTick(env, { limit: 900 });
  b = await board(tag);
  assert.equal(b.data.top[0].name, 'user ' + b.data.top[0].user_id, 'names arrive when the lookup works again');
  assert.equal(b.data.top_pending, false);
  // the second page: places 101-200 from the list of every uploader
  const p2 = await board(tag, 2);
  assert.equal(p2.status, 200);
  assert.equal(p2.data.page, 2);
  assert.equal(p2.data.top[0].rank, 101);
  assert.equal(p2.data.top.length, 100);
  assert.equal(p2.cache, 'no-store', 'names are missing here: the page must not be cached');
  assert.equal(p2.data.top_pending, true);
  assert.equal(p2.data.top[0].name, null);
  const counts = posts.counts(tag);
  const expected = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(100, 200);
  assert.deepEqual(p2.data.top.map((x) => [x.user_id, x.count]), expected, 'exactly the places 101 to 200');
  // the bot looks the names up a minute or so later (one request for up to 100 accounts)
  const before = posts.calls.filter((c) => c.startsWith('/users.json')).length;
  await scanTick(env, { limit: 900 });
  assert.equal(posts.calls.filter((c) => c.startsWith('/users.json')).length, before + 1, 'one request for the whole page');
  const again = await board(tag, 2);
  assert.equal(again.data.top[0].name, 'user ' + again.data.top[0].user_id);
  assert.equal(again.data.top_pending, false);
  assert.match(again.cache, /max-age=60/);
  const p3 = await board(tag, 3);
  assert.equal(p3.data.top.length, 100);
  assert.equal((await board(tag, 4)).status, 404, 'there are only three pages');
  assert.equal((await board(tag, 4)).data.error, 'no_page');
});

test('names that are already known (a person with a profile here, a name looked up before) are used without asking Danbooru', async () => {
  const tag = await finished('known_names');
  const p = await board(tag, 2);
  const id = p.data.top[0].user_id;
  const other = p.data.top[1].user_id;
  const t = now();
  sql("INSERT INTO profiles (user_id, data, user_name, created_at, updated_at) VALUES (?, '{}', 'Some_Person', ?, ?)", id, t, t);
  sql("INSERT OR REPLACE INTO census_names (user_id, name, wanted_at, found_at) VALUES (?, 'Remembered', ?, ?)", other, t, t);
  const q = await board(tag, 2);
  assert.equal(q.data.top[0].name, 'Some Person');
  assert.equal(q.data.top[1].name, 'Remembered');
  assert.equal(q.data.top[2].name, null, 'the others still wait for the bot');
});

test('an account Danbooru does not know is shown without a name and is not asked again at once; unanswered requests stop after three tries', async () => {
  const tag = await finished('unknown_names');
  const ids = (await board(tag, 2)).data.top.map((x) => x.user_id);
  assert.ok(ids.length);
  posts.noNames = true;
  for (let i = 0; i < 4; i += 1) await scanTick(env, { limit: 900 });
  assert.equal(rows('SELECT MAX(tries) AS n FROM census_names')[0].n, 3, 'three failed tries and no more');
  const calls = posts.calls.length;
  await scanTick(env, { limit: 900 });
  assert.equal(posts.calls.length, calls, 'nothing is asked any more');
  assert.equal((await board(tag, 2)).data.top_pending, false, 'nothing is pending that the bot would still try');
});

test('a tag that is being counted, a tag that is too big and a short list have only one page', async () => {
  posts.addTag('too_big_one', manyUploaders(300), { total: 5000000 });
  queue('too_big_one');
  await censusOn();
  await runUntil(() => row('too_big_one').approval === 'pending');
  assert.equal((await board('too_big_one', 2)).status, 404);
  posts.addTag('tiny_one', [[1, 5], [2, 4], [3, 3]]);
  queue('tiny_one');
  await runUntil(() => row('tiny_one').state === 'done');
  assert.equal((await board('tiny_one')).data.pages, 1);
  const f = await finished('recount_one');
  sql("UPDATE tag_census SET state = 'running' WHERE tag = ?", f); // a new pass is going on
  assert.equal((await board(f)).data.pages, 1, 'while it is counted again the deeper pages are not offered');
  assert.equal((await board(f, 2)).status, 404);
});

test('the names get their turn although a tag is always waiting to be counted (every Nth minute; here every minute)', async () => {
  const tag = await finished('turn_one');
  sql('UPDATE tag_census SET top = NULL WHERE tag = ?', tag);
  env.CENSUS_NAMES_EVERY = '1';
  posts.addTag('busy_one', manyUploaders(300));
  queue('busy_one');
  const calls = posts.calls.length;
  const r = await scanTick(env, { limit: 900 });
  assert.equal(r.names_turn, true);
  assert.ok(row('busy_one').state === 'queued' && !row('busy_one').scanned, 'the tag that waits to be counted was left alone this minute');
  assert.ok(posts.calls.slice(calls).every((c) => c.startsWith('/users.json')), 'only names were asked');
  assert.equal((await board(tag)).data.top[0].name !== null, true);
  // names all there: the census has its minute again
  const r2 = await scanTick(env, { limit: 900 });
  assert.equal(r2.names_turn, false);
  assert.ok(row('busy_one').scanned > 0 || row('busy_one').state !== 'queued');
});

test('the /uploaders page has Previous, Next and a jump box for the places of a leaderboard', async () => {
  const page = await (await worker.fetch(new Request('https://x.test/uploaders'), env)).text();
  assert.match(page, /makePager/);
  for (const word of ['Previous', 'Next', 'Jump', 'Places ']) assert.ok(page.includes(word), word);
  assert.ok(!/[`]/.test(page.slice(page.indexOf('<script')).replace(/^[^]*?<script[^>]*>/, '').split('</script>')[0]), 'no backtick inside the page script');
});

test('two requests that arrive together on a fresh database both work, and neither waits on the other one', async () => {
  const fresh = makeEnv({ SCAN_PACE_MS: '0' });
  const [a, b] = await Promise.all([
    worker.fetch(new Request('https://x.test/api/tag-census/list'), fresh),
    worker.fetch(new Request('https://x.test/api/tag-census?tags=a'), fresh),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
});

test('a setup that never finishes (its visitor left) does not take the next request down with it', async () => {
  const stuck = makeEnv({ SCAN_PACE_MS: '0' });
  const batch = stuck.PROFILES_DB.batch;
  let first = true;
  stuck.PROFILES_DB.batch = (list) => {
    if (!first) return batch(list);
    first = false;
    return new Promise(() => {});
  };
  const ask = () => worker.fetch(new Request('https://x.test/api/tag-census/list'), stuck);
  ask();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const next = await Promise.race([ask(), new Promise((resolve) => setTimeout(() => resolve({ status: 'hung' }), 2000))]);
  assert.equal(next.status, 200);
});

// ------------------------------------------------------------------ 2.3.0: the whitelist (general and meta tags with 20,000+ posts wait for the admin)

const queueAs = (tag, category) => sql("INSERT OR REPLACE INTO tag_census (tag, category, state, requested_at, updated_at) VALUES (?, ?, 'queued', ?, ?)", tag, category, now(), now());
const postsRead = (tag) => posts.calls.filter((c) => c.startsWith('/posts.json') && decodeURIComponent(c).includes(tag + ' order:id')).length;
const smallList = () => [[1, 5], [2, 4], [3, 3], [4, 2], [5, 1]];

test('a general tag with 20,000 posts or more waits for approval and is not read; a smaller one is free; meta is gated too; other categories are not', async () => {
  posts.addTag('huge_general', smallList(), { total: 450000, category: 0 });
  posts.addTag('edge_general', smallList(), { total: 20000, category: 0 });
  posts.addTag('just_under', smallList(), { total: 19999, category: 0 });
  posts.addTag('huge_meta', smallList(), { total: 90000, category: 5 });
  posts.addTag('huge_copyright', smallList(), { total: 90000, category: 3 });
  for (const [t, c] of [['huge_general', 'general'], ['edge_general', 'general'], ['just_under', 'general'], ['huge_meta', 'meta'], ['huge_copyright', 'copyright']]) queueAs(t, c);
  await censusOn();
  await runUntil(() => ['just_under', 'huge_copyright'].every((t) => row(t).state === 'done'));
  for (const t of ['huge_general', 'edge_general', 'huge_meta']) {
    const r = row(t);
    assert.equal(r.approval, 'pending', t);
    assert.equal(r.state, 'queued', t + ' stays in the queue, untouched');
    assert.equal(r.scanned, 0);
    assert.equal(postsRead(t), 0, t + ' was not read');
  }
  assert.equal(row('huge_general').total, 450000, 'its size is kept for the admin');
  assert.equal(row('just_under').approval, null, 'under 20,000: free');
  assert.equal(row('huge_copyright').approval, null, 'a copyright is never asked about');
  assert.equal(row('just_under').state, 'done');
});

test('a tag the queue knows no category for gets it from Danbooru, and a gated one then waits (the category is saved)', async () => {
  posts.addTag('mystery_tag', smallList(), { total: 70000, category: 0 });
  assert.equal(await wantCensus(env, ['mystery_tag'], 5), 1);
  assert.equal(row('mystery_tag').category, null);
  await censusOn();
  await runUntil(() => row('mystery_tag').approval === 'pending');
  assert.equal(row('mystery_tag').category, 'general');
  assert.ok(posts.calls.some((c) => c.startsWith('/tags.json')));
});

test('waiting for approval does not hold up the others, does not count against the queue limit, and the admin list shows what waits (biggest first, with the people waiting)', async () => {
  posts.addTag('gen_a', smallList(), { total: 30000, category: 0 });
  posts.addTag('gen_b', smallList(), { total: 600000, category: 0 });
  posts.addTag('free_one', smallList(), { total: 100, category: 3 });
  queueAs('gen_a', 'general'); queueAs('gen_b', 'general'); queueAs('free_one', 'copyright');
  sql("INSERT INTO census_waiters (tag, user_id, user_name, category, count, total, at) VALUES ('gen_b', 500, 'p', 'general', 900, 600000, ?)", now());
  await censusOn();
  await runUntil(() => row('free_one').state === 'done' && row('gen_a').approval === 'pending' && row('gen_b').approval === 'pending');
  const st = (await ad.admin('GET', 'census')).data;
  assert.deepEqual(st.approvals.map((x) => [x.tag, x.total, x.waiting]), [['gen_b', 600000, 1], ['gen_a', 30000, 0]]);
  assert.equal(st.free_below, 20000);
  assert.deepEqual(st.gated, ['general', 'meta']);
  assert.equal(st.counts.pending, 2);
  assert.equal(st.counts.queued || 0, 0, 'the waiting tags are not counted as queued');
  assert.ok(!st.rows.some((r) => r.tag === 'gen_a' || r.tag === 'gen_b'), 'not in the list of ongoing work');
  const ok = await ad.admin('POST', 'census/approve', { tag: 'gen_a' });
  assert.deepEqual([ok.status, ok.data.approved], [200, 1]);
  await runUntil(() => row('gen_a').state === 'done');
  assert.equal(row('gen_a').approval, 'approved');
  assert.equal(row('gen_b').approval, 'pending', 'the other one still waits');
});

test('denying a tag: it is excluded from the badges (a vote can bring it back), nobody waits for it, it leaves the public list; "over N" denies only the waiting tags that big', async () => {
  posts.addTag('gen_small', smallList(), { total: 30000, category: 0 });
  posts.addTag('gen_mid', smallList(), { total: 150000, category: 0 });
  posts.addTag('gen_big', smallList(), { total: 800000, category: 0 });
  for (const t of ['gen_small', 'gen_mid', 'gen_big']) queueAs(t, 'general');
  sql("INSERT INTO census_waiters (tag, user_id, user_name, category, count, total, at) VALUES ('gen_big', 500, 'p', 'general', 900, 800000, ?)", now());
  await censusOn();
  await runUntil(() => ['gen_small', 'gen_mid', 'gen_big'].every((t) => row(t).approval === 'pending'));
  const r = await ad.admin('POST', 'census/deny', { over: 100000 });
  assert.deepEqual([r.status, r.data.denied], [200, 2]);
  assert.equal(row('gen_big').approval, 'denied');
  assert.equal(row('gen_mid').approval, 'denied');
  assert.equal(row('gen_small').approval, 'pending');
  const ex = rows("SELECT tag, excluded_by, reason, category FROM tag_exclusions ORDER BY tag");
  assert.deepEqual(ex.map((x) => [x.tag, x.excluded_by, x.category]), [['gen_big', 'admin', 'general'], ['gen_mid', 'admin', 'general']]);
  assert.match(ex[0].reason, /Not approved/);
  assert.equal(rows("SELECT * FROM census_waiters WHERE tag = 'gen_big'").length, 0, 'nobody waits for a denied tag');
  const pub = await makeClient(env).call('GET', '/api/tag-census/list');
  assert.ok(!pub.data.rows.some((x) => x.tag === 'gen_big' || x.tag === 'gen_mid'), 'denied tags are not public');
  assert.ok(pub.data.rows.some((x) => x.tag === 'gen_small' && x.status === 'approval'));
  // a denied tag is never picked up, whatever happens
  await scanTick(env, { limit: 900 });
  assert.equal(postsRead('gen_big'), 0);
  // the admin changes his mind: Approve brings back a denied tag and removes its exclusion
  const back = await ad.admin('POST', 'census/approve', { tag: 'gen_mid' });
  assert.equal(back.data.approved, 1);
  assert.equal(row('gen_mid').approval, 'approved');
  assert.deepEqual(rows('SELECT tag FROM tag_exclusions').map((x) => x.tag), ['gen_big']);
  // only tags that wait can be denied
  const none = await ad.admin('POST', 'census/deny', { tag: 'gen_mid' });
  assert.equal(none.data.denied, 0);
});

test('tags that are already being counted or counted are never held back, a tag the admin types in needs no approval, and "Start over" keeps an approval', async () => {
  posts.addTag('running_big', manyUploaders(300), { total: 900000, category: 0 });
  sql("INSERT INTO tag_census (tag, category, state, total, scanned, last_id, uploaders, requested_at, updated_at) VALUES ('running_big', 'general', 'running', 900000, 40, 1005, 12, ?, ?)", now(), now());
  posts.addTag('typed_in', smallList(), { total: 123456, category: 0 });
  await censusOn();
  const add = await ad.admin('POST', 'census/add', { tags: 'typed_in' });
  assert.equal(add.data.added, 1);
  assert.equal(row('typed_in').approval, 'approved');
  await runUntil(() => row('typed_in').state === 'done');
  assert.equal(row('running_big').approval, null, 'the running tag was never asked about');
  const again = await ad.admin('POST', 'census/again', { tag: 'typed_in' });
  assert.equal(again.status, 200);
  assert.equal(row('typed_in').approval, 'approved', 'counted again without a new question');
  assert.equal(row('typed_in').state, 'queued');
});

test('tags on the exclusion list are not queued and not picked up', async () => {
  posts.addTag('voted_out', smallList(), { total: 100, category: 3 });
  sql("INSERT INTO tag_exclusions (tag, category, reason, excluded_by, created_at) VALUES ('voted_out', 'copyright', 'x', 'vote', ?)", now());
  assert.equal(await wantCensus(env, ['voted_out'], 1), 0, 'not queued');
  queueAs('voted_out', 'copyright');
  await censusOn();
  await scanTick(env, { limit: 900 });
  assert.equal(postsRead('voted_out'), 0);
  assert.equal(row('voted_out').state, 'queued');
});

test('statusOf names where a tag is, and the database query gives the same word for every kind of row', async () => {
  const t = now();
  const base = { state: 'queued', next_at: 0, error: null, approval: null };
  const cases = [
    [{ ...base, approval: 'denied' }, 'denied'], [{ ...base, approval: 'pending' }, 'approval'], [{ ...base, state: 'done', next_at: t + 999 }, 'counted'],
    [{ ...base, state: 'big', error: 'too_many_posts', next_at: t + 999 }, 'unread'], [{ ...base, state: 'big', next_at: t + 999 }, 'counted'],
    [{ ...base, state: 'running' }, 'counting'], [{ ...base, state: 'running', next_at: t + 60, error: 'danbooru_500' }, 'resting'],
    [{ ...base, next_at: t + 60 }, 'resting'], [{ ...base, state: 'failed' }, 'resting'], [{ ...base }, 'waiting'], [{ ...base, approval: 'approved' }, 'waiting'],
  ];
  for (const [r, want] of cases) assert.equal(statusOf(r, t), want, JSON.stringify(r));
  cases.forEach(([r], i) => {
    sql('INSERT INTO tag_census (tag, category, state, next_at, error, approval, requested_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'case_' + i, i % 2 ? 'general' : 'artist', r.state, r.next_at, r.error, r.approval, t, t);
  });
  const all = (await makeClient(env).call('GET', '/api/tag-census/list?order=status')).data;
  // (denied rows are not in the public list; the others come in the order counting, waiting, resting, approval, counted, unread)
  const seen = all.rows.map((x) => [x.tag, x.status]);
  for (const [tag, status] of seen) assert.equal(status, cases[Number(tag.slice(5))][1], tag);
  const order = seen.map(([, s]) => STATUSES.indexOf(s));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'grouped by status');
  assert.equal(seen.length, cases.length - 1, 'denied left out');
  for (const status of STATUSES.filter((x) => x !== 'denied')) {
    const f = (await makeClient(env).call('GET', '/api/tag-census/list?status=' + status)).data;
    assert.deepEqual(f.rows.map((x) => x.status), f.rows.map(() => status), status);
    assert.equal(f.total, cases.filter(([, w]) => w === status).length, 'how many ' + status);
    assert.equal(f.groups.status[status], f.total);
  }
  const g = (await makeClient(env).call('GET', '/api/tag-census/list?category=general')).data;
  assert.ok(g.rows.length && g.rows.every((x) => x.category === 'general'));
  assert.equal(g.groups.category.general + g.groups.category.artist, all.total, 'category counts are over the whole list');
  const byCat = (await makeClient(env).call('GET', '/api/tag-census/list?order=category&sort=name')).data.rows.map((x) => x.category);
  assert.deepEqual(byCat, [...byCat].sort((a, b) => ['artist', 'copyright', 'character', 'general', 'meta'].indexOf(a) - ['artist', 'copyright', 'character', 'general', 'meta'].indexOf(b)), 'grouped by category');
});

test('the admin list can be filtered by status and tag type and grouped, and tells how many tags each status has over the whole scan', async () => {
  const t = now();
  const seed = (tag, category, state, over = {}) => sql(
    'INSERT INTO tag_census (tag, category, state, requested_at, updated_at, next_at, error, total, approval) VALUES (?, ?, ?, ?, ?, ?, ?, 100, NULL)',
    tag, category, state, t, t - (over.age || 0), over.next_at || 0, over.error || null);
  seed('now_artist', 'artist', 'running');
  seed('wait_general', 'general', 'queued', { age: 10 });
  seed('wait_copy', 'copyright', 'queued', { age: 20 });
  seed('rest_char', 'character', 'failed', { next_at: t + 600, error: 'http_500' });
  seed('rest_general', 'general', 'running', { next_at: t + 600, age: 5 });
  seed('big_meta', 'meta', 'big', { error: 'too_many_posts' });
  seed('done_general', 'general', 'done');
  seed('done_copy', 'copyright', 'big'); // stopped at the uploader limit: counted
  sql("INSERT INTO tag_census (tag, category, state, requested_at, updated_at, total, approval, next_at) VALUES ('waits_for_you', 'general', 'queued', ?, ?, 50000, 'pending', 0)", t, t);
  const get = async (q = '') => (await ad.admin('GET', 'census' + q)).data;
  const tags = (d) => d.rows.map((r) => r.tag);

  const plain = await get();
  assert.equal(plain.rows.length, 8, 'without a filter: as before, every tag but the ones that wait for approval or were denied');
  assert.deepEqual(plain.by_status, { counting: 1, waiting: 2, resting: 2, unread: 1, counted: 2 });
  assert.deepEqual(plain.by_category, { artist: 1, copyright: 2, character: 1, general: 3, meta: 1 });
  assert.equal(plain.matching, 8);

  const open = await get('?status=open');
  assert.deepEqual(tags(open).sort(), ['big_meta', 'now_artist', 'rest_char', 'rest_general', 'wait_copy', 'wait_general']);
  assert.equal(open.matching, 6);
  assert.deepEqual((await get('?status=waiting')).rows.map((r) => [r.tag, r.status]).sort(), [['wait_copy', 'waiting'], ['wait_general', 'waiting']]);
  assert.deepEqual(tags(await get('?status=resting')).sort(), ['rest_char', 'rest_general']);
  assert.deepEqual(tags(await get('?status=counting')), ['now_artist']);
  assert.deepEqual(tags(await get('?status=unread')), ['big_meta']);
  assert.deepEqual(tags(await get('?status=counted')).sort(), ['done_copy', 'done_general']);
  assert.deepEqual(tags(await get('?status=open&category=general')).sort(), ['rest_general', 'wait_general'], 'status and type together');
  assert.equal((await get('?status=open&category=general')).matching, 2);
  assert.equal((await get('?status=nonsense&category=nonsense')).rows.length, 8, 'silly values are ignored');

  const byStatus = await get('?status=open&group=status');
  assert.deepEqual(byStatus.rows.map((r) => r.status), ['counting', 'waiting', 'waiting', 'resting', 'resting', 'unread'], 'grouped: counting, waiting, resting, unread');
  const byType = await get('?status=open&group=category');
  assert.deepEqual(byType.rows.map((r) => r.category), ['artist', 'copyright', 'character', 'general', 'general', 'meta']);
  assert.ok(!tags(await get()).includes('waits_for_you') && !tags(open).includes('waits_for_you'), 'the tags that wait for approval have their own list');
  assert.equal(plain.counts.pending, 1);
});

// ------------------------------------------------------------------ 2.3.0: tags that Danbooru cannot walk in one go (the "danbooru_500 (try 51)" tags)

const truth = (tag) => [...posts.counts(tag)].sort((a, b) => a[0] - b[0]);
const stored = (tag) => { const l = decodeCounts(row(tag).counts); const out = []; for (let i = 0; i < l.length; i += 2) out.push([l[i], l[i + 1]]); return out.sort((a, b) => a[0] - b[0]); };

test('2.3.0 a tag whose posts start late: Danbooru cancels the walk from post 1 (a 500), the bot reads it in slices of post ids and counts every post exactly once', async () => {
  posts.scanLimit = 100000; // Danbooru gives up on a search that has to look at more than this many posts before it has its page
  posts.nextId = 3000000; // the posts of this tag start at id 3,000,000: a walk from the beginning has to pass three million posts
  posts.addTag('late_series', manyUploaders(300));
  queue('late_series');
  await censusOn();
  await runUntil(() => row('late_series').state === 'done');
  const r = row('late_series');
  assert.ok(posts.cancelled >= 1, 'Danbooru did cancel the long walk');
  assert.equal(r.error, null);
  assert.ok(r.win > 0, 'the slice is remembered: ' + r.win);
  assert.equal(r.scanned, posts.tags.get('late_series').posts.length);
  assert.deepEqual(stored('late_series'), truth('late_series'), 'every uploader has exactly the posts he made (nothing missed, nothing counted twice)');
  assert.equal(r.uploaders, 300);
  assert.ok(posts.calls.some((c) => /id%3A\d+\.\.\d+/.test(c)), 'a slice was asked for');
  assert.ok(posts.calls.some((c) => c.startsWith('/posts.json?limit=1')), 'the newest post was asked for (it says where the end is)');
  assert.ok(r.last_id >= posts.nextId - 1 - 1, 'the cursor is at the end: ' + r.last_id);
});

test('2.3.0 a stretch of posts nobody made with the tag is crossed in a few requests (the slice doubles while Danbooru answers fast)', async () => {
  posts.scanLimit = 600000;
  posts.nextId = 6000000;
  posts.addTag('very_late_series', manyUploaders(300));
  queue('very_late_series');
  await censusOn();
  await runUntil(() => row('very_late_series').state === 'done');
  const slices = posts.calls.filter((c) => /very_late_series.*id%3A\d+\.\.\d+/.test(decodeURIComponent(c)) || /id%3A\d+\.\.\d+/.test(c));
  assert.ok(slices.length < 40, 'six million ids need far fewer than 6,000,000 / 262,144 x 2 requests: ' + slices.length);
  assert.deepEqual(stored('very_late_series'), truth('very_late_series'));
});

test('2.3.0 a tag Danbooru reads without trouble is never sliced (the slice stays 0 and the old search is used)', async () => {
  posts.scanLimit = 5000000;
  posts.addTag('plain_series', manyUploaders(300));
  queue('plain_series');
  await censusOn();
  await runUntil(() => row('plain_series').state === 'done');
  assert.equal(row('plain_series').win, 0);
  assert.equal(posts.cancelled, 0);
  assert.ok(!posts.calls.some((c) => /id%3A\d+\.\./.test(c)), 'no slice was asked for');
  assert.deepEqual(stored('plain_series'), truth('plain_series'));
});

test('2.3.0 the later pass over a sliced tag (3 weeks on) reads only the new posts, and the slice is kept', async () => {
  posts.scanLimit = 100000;
  posts.nextId = 3000000;
  posts.addTag('grow_series', manyUploaders(300));
  queue('grow_series');
  await censusOn();
  await runUntil(() => row('grow_series').state === 'done');
  const before = row('grow_series');
  posts.addTag('grow_series', [[5000, 4], [9100, 3]]); // new posts since: ids above the old end
  sql("UPDATE tag_census SET next_at = 1 WHERE tag = 'grow_series'");
  await runUntil(() => row('grow_series').scanned > before.scanned);
  await runUntil(() => row('grow_series').state === 'done' && row('grow_series').scanned === before.scanned + 7);
  assert.deepEqual(stored('grow_series'), truth('grow_series'), 'old and new posts counted once each');
  assert.equal(row('grow_series').win > 0, true);
});

test('2.3.0 when every slice fails too, the note says what Danbooru answered and how small the slice was, and the tag waits as before', async () => {
  posts.addTag('doomed_series', manyUploaders(300));
  queue('doomed_series');
  await censusOn();
  posts.failPosts = true;
  await scanTick(env, { limit: 900 });
  const r = row('doomed_series');
  assert.match(r.error, /^danbooru_500: canceling statement due to statement timeout( \(slice of \d+ post ids\))?$/);
  assert.equal(r.tries, 1);
  assert.ok(r.next_at > now(), 'waits before the next try');
  assert.ok(posts.calls.length <= 1 + WINDOW.shrinksPerTick + 8, 'a bounded number of requests for one failing tick: ' + posts.calls.length);
});

test('2.3.0 a restart ("Start over") forgets the slice', async () => {
  posts.scanLimit = 100000;
  posts.nextId = 3000000;
  posts.addTag('again_series', manyUploaders(300));
  queue('again_series');
  await censusOn();
  await runUntil(() => row('again_series').state === 'done');
  assert.ok(row('again_series').win > 0);
  const r = await ad.admin('POST', 'census/again', { tag: 'again_series' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(row('again_series').win, 0);
  assert.equal(row('again_series').state, 'queued');
});

test('what Danbooru said about a failed search is read from its answer (JSON, cut-off JSON, a web page)', () => {
  assert.equal(errorDetail('{"success":false,"error":"ActiveRecord::QueryCanceled","message":"PG::QueryCanceled: ERROR:  canceling statement due to statement timeout\\n","backtrace":["a"]}'), 'canceling statement due to statement timeout');
  assert.equal(errorDetail('{"success":false,"message":"PG::QueryCanceled: ERROR: boom","backtrace":["cut'), 'boom');
  assert.equal(errorDetail('<html><body>502 Bad Gateway</body></html>'), '');
  assert.equal(errorDetail(''), '');
  assert.equal(errorDetail('{"error":"SomeError"}'), 'SomeError');
});

test('2.3.0 the admin list says that a tag is read in slices and where it is now (and the page script still compiles)', async () => {
  posts.scanLimit = 100000;
  posts.nextId = 6000000;
  posts.addTag('watched_series', manyUploaders(300));
  queue('watched_series');
  await censusOn();
  await scanTick(env, { limit: 900 });
  const view = (await ad.admin('GET', 'census')).data.rows.find((r) => r.tag === 'watched_series');
  assert.equal(view.state, 'running');
  assert.ok(view.slice > 0 && view.last_id > 0, JSON.stringify(view));
  const page = await (await worker.fetch(new Request('https://x.test/database'), env)).text();
  assert.ok(page.includes('read in slices of '), 'the admin page tells');
});

test('2.4.0 the bot picks the same tag as before: waited for, running, queued, then due again', async () => {
  await censusOn();
  const t = now();
  const add = (tag, state, { asked = 100, updated = 100, next = 0, approval = null } = {}) => sql('INSERT INTO tag_census (tag, category, state, requested_at, updated_at, next_at, approval) VALUES (?, \'copyright\', ?, ?, ?, ?, ?)', tag, state, asked, updated, next, approval);
  add('due_newer', 'done', { updated: 50 });
  add('due_older', 'big', { updated: 40 });
  add('not_due', 'done', { updated: 1, next: t + 1000 });
  add('queued_late', 'queued', { asked: 300 });
  add('queued_early', 'queued', { asked: 200 });
  add('queued_pending', 'queued', { asked: 1, approval: 'pending' });
  add('queued_resting', 'queued', { asked: 2, next: t + 1000 });
  add('running_one', 'running', { asked: 900 });
  add('waited_queued', 'queued', { asked: 999 });
  sql("INSERT INTO census_waiters (tag, user_id, category, count, at) VALUES ('waited_queued', 7, 'copyright', 500, 1)");
  const order = [];
  for (;;) {
    const r = await pickCensus(env, t);
    if (!r) break;
    assert.equal(r.pri, undefined);
    order.push(r.tag);
    sql('UPDATE tag_census SET next_at = ? WHERE tag = ?', t + 1000, r.tag);
  }
  assert.deepEqual(order, ['waited_queued', 'running_one', 'queued_early', 'queued_late', 'due_older', 'due_newer']);
});

test('2.4.0 a minute with nothing to do never reads the census tables from end to end', async () => {
  await censusOn();
  const seen = [];
  const real = env.PROFILES_DB.prepare;
  env.PROFILES_DB.prepare = (q) => { seen.push(q); return real(q); };
  const nobody = { take() {} };
  assert.equal(await namesPending(env), false);
  assert.equal(await pickCensus(env, now()), null);
  assert.equal(await nameStep(env, { reader: null, meter: nobody, Blocked: Error, Out: Error }), null);
  env.PROFILES_DB.prepare = real;
  assert.ok(seen.length >= 4);
  for (const q of seen) {
    const plan = env.PROFILES_DB.raw.prepare('EXPLAIN QUERY PLAN ' + q).all(...(q.includes('?') ? [now()] : [])).map((r) => r.detail);
    for (const step of plan) assert.doesNotMatch(step, /^SCAN (c|tag_census|census_names)( AS \w+)?$/, step + ' in ' + q);
  }
});
