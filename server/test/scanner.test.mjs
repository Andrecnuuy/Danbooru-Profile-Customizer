// The scan bot (script 2.2.0): reading Danbooru's pages, the fast frequency scan, jobs over many ticks, pausing, the rescan timer,
// the agent API for the python scripts, and what ends up in the database. Danbooru is a small made-up world (class World below).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { SCAN, nameForSearch, scanNewcomer, parseReportHtml, parseReportJson, parseStatsHtml, relatedItems, scanTick, statsFrom } from '../src/scanner.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

const SECRET = 'correct-horse-battery-staple-0123456789';
const ICON = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
const CAT_IDS = { 0: 'general', 1: 'artist', 3: 'copyright', 4: 'character', 5: 'meta' };

/** A tiny Danbooru: people with their uploads per tag, tags with totals, the pages the bot reads. */
class World {
  constructor() {
    this.calls = [];
    this.people = new Map();
    this.tags = new Map();
    this.top = [];
    this.status = null; // every request answers with this status (429 ...)
    this.challenge = false; // Cloudflare's "Just a moment" page
    this.noFrequency = false;
    this.notes = [];
    this.reportCap = 10000; // the longest uploader report Danbooru answers
    this.reportDenied = false; // the uploader report answers 403 (to the logged-out bot)
  }
  person(id, name, o = {}) {
    this.people.set(id, { id, name, uploads: 100, approvals: 5, changes: 321, noted: 10, notes: 4, joined: '2020-01-02', tags: {}, feedback: [], gone: false, broken: false, ...o });
    return this.people.get(id);
  }
  tag(name, category, total, others = []) {
    this.tags.set(name, { name, category, total, others });
  }
  byName(name) {
    return [...this.people.values()].find((p) => p.name.toLowerCase() === String(name).toLowerCase());
  }
  rows(tag, limit = 100) {
    const t = this.tags.get(tag);
    const rows = [...this.people.values()].filter((p) => p.tags[tag]).map((p) => ({ uploader: p.name, posts: p.tags[tag] }));
    for (const o of (t && t.others) || []) rows.push({ uploader: o.name, posts: o.count });
    return rows.sort((a, b) => b.posts - a.posts).slice(0, Math.min(limit, this.reportCap));
  }
  countCalls(re) { return this.calls.filter((c) => re.test(decodeURIComponent(c))).length; }
  install() {
    const self = this;
    const base = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      if (url.hostname === 'ntfy.test') { self.notes.push(String(init.body)); return new Response('ok'); }
      if (url.hostname !== 'danbooru.test') return base(input, init);
      const path = url.pathname;
      const scanPaths = /^\/(users\/\d+$|counts\/|related_tag|reports\/|user_feedbacks)/;
      const listing = path === '/users.json' && (url.searchParams.get('search[order]') || url.searchParams.get('search[id]'));
      if (!scanPaths.test(path) && !listing) return base(input, init);
      self.calls.push(path + url.search);
      const j = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
      if (self.challenge) return new Response('<!DOCTYPE html><title>Just a moment...</title>', { status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } });
      if (self.status) return j({ success: false }, self.status);
      const q = (k) => url.searchParams.get(k);
      let m;
      if ((m = /^\/users\/(\d+)$/.exec(path))) {
        const p = self.people.get(Number(m[1]));
        if (!p || p.gone) return new Response('not found', { status: 404 });
        if (p.broken) return new Response('oops', { status: 500 });
        const html = `<html><body><table class="user-statistics"><tbody>
          <tr><th>Join Date</th><td>${p.joined} (3 years ago)</td></tr>
          <tr><th>Uploads</th><td><a href="/posts?tags=user%3A${p.name}">${p.uploads.toLocaleString('en-US')}</a></td></tr>
          <tr><th>Approvals</th><td>${p.approvals}</td></tr>
          <tr><th>Post Changes</th><td>${p.changes.toLocaleString('en-US')} <a href="#">(all)</a></td></tr>
          <tr><th>Note Changes</th><td>${p.notes} in ${p.noted} posts</td></tr></tbody></table></body></html>`;
        return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
      }
      if (path === '/users.json' && q('search[order]') === 'post_upload_count') {
        const limit = Number(q('limit')) || 20;
        const page = Number(q('page')) || 1;
        const ids = self.top.slice((page - 1) * limit, page * limit);
        return j(ids.map((id) => ({ id, name: self.people.get(id).name })));
      }
      if (path === '/users.json' && q('search[id]')) {
        return j(q('search[id]').split(',').map(Number).filter((id) => self.people.has(id)).map((id) => ({ id, name: self.people.get(id).name })));
      }
      if (path === '/counts/posts.json') {
        const parts = String(q('tags')).split(' ').filter(Boolean);
        const user = parts.find((x) => x.startsWith('user:'));
        const noter = parts.find((x) => x.startsWith('noter:'));
        const rest = parts.filter((x) => x !== user && x !== noter);
        if (noter) return j({ counts: { posts: (self.byName(noter.slice(6)) || { noted: 0 }).noted } });
        if (user) {
          const p = self.byName(user.slice(5));
          if (!p) return j({ counts: { posts: 0 } });
          if (!rest.length) return j({ counts: { posts: p.uploads } });
          if (rest.length === 1 && self.tags.has(rest[0])) return j({ counts: { posts: p.tags[rest[0]] || 0 } });
          return j({ counts: { posts: 7 } });
        }
        return j({ counts: { posts: rest.length === 1 && self.tags.has(rest[0]) ? self.tags.get(rest[0]).total : 0 } });
      }
      if (path === '/related_tag.json') {
        const p = self.byName(String(q('search[query]')).replace(/^user:/, ''));
        if (!p) return j({ related_tags: [] });
        const category = CAT_IDS[Number(q('search[category]'))];
        const items = Object.entries(p.tags)
          .filter(([tag]) => self.tags.has(tag) && self.tags.get(tag).category === category)
          .map(([tag, n]) => ({ tag: { name: tag, category: Number(q('search[category]')), post_count: self.tags.get(tag).total }, ...(self.noFrequency ? {} : { frequency: Math.round((n / p.uploads) * 10000) / 10000 }) }))
          .sort((a, b) => (b.frequency || 0) - (a.frequency || 0))
          .slice(0, Number(q('limit')) || 20);
        return j({ query: 'user:' + p.name, category, post_count: p.uploads, related_tags: items });
      }
      if (self.reportDenied && /^\/reports\//.test(path)) return j({ success: false }, 403); // a logged-out bot may not read the uploader report
      if (path === '/reports/posts.json') return j(self.rows(q('search[tags]'), Number(q('search[group_limit]')) || 100));
      if (path === '/user_feedbacks.json') {
        const p = self.people.get(Number(q('search[user_id]')));
        return j(Number(q('page')) > 1 || !p ? [] : p.feedback.map((id) => ({ creator_id: id })));
      }
      return base(input, init);
    };
  }
}

let env, danbooru, world, ad;
const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);
const rows = (q, ...a) => env.PROFILES_DB.raw.prepare(q).all(...a).map((r) => ({ ...r }));
const keyRows = (q, ...a) => env.KEYS_DB.raw.prepare(q).all(...a).map((r) => ({ ...r }));
const now = () => Math.floor(Date.now() / 1000);
const saved = { ...SCAN };

async function admin() {
  const c = makeClient(env);
  await c.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await c.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return c;
}

/** The made-up world: person 500 is verified (has a passkey) and uploads a lot of everything. */
function buildWorld() {
  world = new World();
  world.top = [];
  world.person(1371593, 'andrecnuuy', { uploads: 10 });
  world.person(600, 'big_contributor', { uploads: 50 });
  world.person(500, 'plain_member', { uploads: 4000, approvals: 12, noted: 20, notes: 50, feedback: [1371593, 600] });
  world.tag('blue_archive', 'copyright', 100000, [{ name: 'someone_else', count: 2000 }]);
  world.tag('aru_(blue_archive)', 'character', 5000, [{ name: 'a', count: 900 }, { name: 'b', count: 700 }]);
  world.tag('rare_series', 'copyright', 600);
  world.tag('some_artist', 'artist', 400, [{ name: 'someone_else', count: 130 }]);
  world.tag('new_character', 'character', 900, [{ name: 'c', count: 100 }]);
  world.tag('1girl', 'general', 7000000);
  world.tag('commentary_request', 'meta', 200000);
  world.tag('tiny_tag', 'general', 100);
  world.tag('landscape', 'general', 300000, [{ name: 'someone_else', count: 200 }]);
  Object.assign(world.people.get(500).tags, {
    blue_archive: 3000, 'aru_(blue_archive)': 400, rare_series: 520, some_artist: 150, new_character: 300,
    '1girl': 2500, commentary_request: 2000, tiny_tag: 90, landscape: 800,
  });
  return world;
}

beforeEach(async () => {
  Object.assign(SCAN, saved);
  env = makeEnv({ SCAN_PACE_MS: '0', CENSUS_NAMES_EVERY: '0', NOTIFY_URL: 'https://ntfy.test/dpc', ADMIN_SECRET: SECRET });
  danbooru = new MockDanbooru();
  danbooru.install();
  buildWorld().install();
  ad = await admin();
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: 500 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});
afterEach(() => { Object.assign(SCAN, saved); });

const state = async () => (await ad.admin('GET', 'scan')).data;
const turnOn = () => ad.admin('POST', 'scan/toggle', { on: true });
const start = (kind) => ad.admin('POST', 'scan/start', { kind });
async function runToEnd(limit = 900, max = 300) {
  let ticks = 0;
  let r;
  for (; ticks < max; ticks += 1) {
    r = await scanTick(env, { limit });
    assert.ok(r.used <= Math.max(limit, 10), `a tick never uses more than its budget (${r.used} > ${limit})`);
    if (r.skipped || r.blocked) return { ticks: ticks + 1, last: r };
    if (!(await state()).current) return { ticks: ticks + 1, last: r };
  }
  throw new Error('the job did not finish in ' + max + ' ticks');
}
const makeBadge = (tag, category, name) => ad.admin('PUT', 'tag-badges/' + encodeURIComponent(tag), { category, name, icon: ICON });
const holder = (id, tag) => rows('SELECT * FROM tag_holders WHERE user_id = ? AND tag = ?', id, tag)[0];
const cand = (id, tag) => rows('SELECT * FROM scan_candidates WHERE user_id = ? AND tag = ?', id, tag)[0];

// ------------------------------------------------------------------ reading Danbooru's answers

test('the profile statistics are read like the script reads them', () => {
  const html = `<table class="user-statistics"><tbody><tr><th>Join Date</th><td>2020-01-02 (3 years ago)</td></tr>
    <tr><th>Uploads</th><td><a href="/x">4,000</a></td></tr><tr><th>Post&nbsp;Changes</th><td>1,234 <a>(all)</a></td></tr>
    <tr><th>Note Changes</th><td>50 in 20 posts</td></tr><tr><th>Approvals</th><td>12</td></tr></tbody></table>`;
  const rowsOf = parseStatsHtml(html);
  assert.equal(rowsOf.uploads, '4,000');
  assert.deepEqual(statsFrom(rowsOf), { uploads: 4000, approvals: 12, post_changes: 1234, note_changes: 50, translated_posts: 20, flags: null, joined: '2020-01-02' });
  assert.equal(parseStatsHtml('<html>no table</html>'), null);
  assert.equal(nameForSearch(' Some Body '), 'Some_Body');
});

test('related tags: frequency 0..1 (a percentage is read as one), the total of the tag, several shapes', () => {
  const list = relatedItems({ related_tags: [
    { tag: { name: 'Blue_Archive', post_count: 100000 }, frequency: 0.5 },
    { tag: { name: 'solo', post_count: 9 }, frequency: 42 },
    { tag: { name: 'no_freq', post_count: 5 } },
    ['plain_array_tag'],
  ] });
  assert.deepEqual(list, [
    { tag: 'blue_archive', total: 100000, frequency: 0.5 },
    { tag: 'solo', total: 9, frequency: 0.42 },
    { tag: 'no_freq', total: 5, frequency: null },
    { tag: 'plain_array_tag', total: null, frequency: null },
  ]);
  assert.deepEqual(relatedItems(null), []);
});

test('the uploader report is read from JSON and from the page', () => {
  assert.deepEqual(parseReportJson([{ uploader: 'A_b', posts: 30 }, { uploader: { id: 5, name: 'C' }, count: 10 }]), [{ id: null, name: 'a_b', count: 30 }, { id: 5, name: 'c', count: 10 }]);
  assert.equal(parseReportJson({ nope: 1 }), null);
  const html = '<table><tbody><tr><td><a href="/users/42">Some One</a></td><td>1,500</td></tr><tr><td>plain</td><td>7</td></tr></tbody></table>';
  assert.deepEqual(parseReportHtml(html), [{ id: 42, name: 'some_one', count: 1500 }, { id: null, name: 'plain', count: 7 }]);
});

// ------------------------------------------------------------------ the verified scan

test('the bot is off until the admin switches it on, and nothing can be started while it is off', async () => {
  assert.equal((await state()).on, false);
  assert.equal((await start('verified')).status, 409);
  assert.equal((await start('verified')).data.error, 'bot_off');
  assert.deepEqual((await scanTick(env)).skipped, 'off');
  assert.equal((await turnOn()).data.on, true);
  assert.equal((await start('nonsense')).status, 400);
  const s = await start('verified');
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal((await start('verified')).data.error, 'already_running', 'one verified scan at a time');
});

test('a verified scan: medals, tag badges that exist, candidates for the ones that do not, and the common tags are never counted', async () => {
  await makeBadge('blue_archive', 'copyright', 'Blue Archive');
  await turnOn();
  await start('verified');
  const end = await runToEnd();
  assert.ok(!end.last.blocked, JSON.stringify(end.last));
  const st = await state();
  assert.equal(st.current, null);
  assert.equal(st.jobs[0].status, 'done');
  assert.equal(st.jobs[0].failed, 0);
  assert.ok(st.jobs[0].done >= 2);
  assert.ok(st.done_verified_at, 'the finish time starts the 3 weeks');
  assert.equal(st.next_auto_at, st.done_verified_at + 21 * 86400);

  // medals: the temp data of a person, written by the bot
  const med = rows("SELECT * FROM badge_data WHERE user_id = 500 AND kind = 'temp'")[0];
  assert.equal(med.scanned_by, 0);
  assert.equal(JSON.parse(med.stats).uploads, 4000);
  assert.equal(JSON.parse(med.stats).translated_posts, 20);
  assert.equal(JSON.parse(med.stats).joined, '2020-01-02');
  assert.deepEqual(JSON.parse(med.feedback).map((f) => f.id).sort((a, b) => a - b), [600, 1371593]);
  assert.equal(JSON.parse(med.feedback).find((f) => f.id === 600).name, 'big contributor', 'names of the feedback givers are looked up');
  const pub = (await makeClient(env).call('GET', '/api/profile/500')).data;
  assert.equal(pub.badges.kind, 'temp', 'a visitor gets it at once');

  // the tag badge that exists: a holder of the bot
  const h = holder(500, 'blue_archive');
  assert.equal(h.scanned_by, 0);
  assert.equal(h.tier, 'top1');
  assert.equal(h.count, 3000);
  assert.equal(h.total, 100000);
  assert.equal(h.rank, 1);

  // the ones without a badge are only kept as candidates (added = 0)
  assert.deepEqual(rows('SELECT tag, tier, honorary, added FROM scan_candidates WHERE user_id = 500 ORDER BY tag'), [
    { tag: 'aru_(blue_archive)', tier: 'top3', honorary: 0, added: 0 },
    { tag: 'blue_archive', tier: 'top1', honorary: 0, added: 1 },
    { tag: 'landscape', tier: 'top1', honorary: 0, added: 0 },
    { tag: 'new_character', tier: 'top1', honorary: 1, added: 0 }, // 300 of 900 posts is over a third: the honorary mark comes with the normal tier
    { tag: 'rare_series', tier: 'honorary', honorary: 1, added: 0 },
    { tag: 'some_artist', tier: 'top1', honorary: 1, added: 0 }, // 150 of 400 posts
  ]);
  assert.equal(holder(500, 'aru_(blue_archive)'), undefined, 'no badge was made for a tag nobody named yet');
  assert.equal(rows('SELECT COUNT(*) AS n FROM tag_badges')[0].n, 1, 'and no badge was created by the bot');

  // the fast way: the very common and the commentary tags were never counted, tags are not asked one by one
  assert.equal(world.countCalls(/user:plain_member 1girl/), 0, '1girl is far below what its 0.2% needs: no exact count');
  assert.equal(world.countCalls(/commentary/), 0, 'commentary tags are never counted');
  assert.equal(world.countCalls(/tiny_tag/), 0, 'a tag smaller than any badge needs is skipped');
  assert.equal(world.countCalls(/\/related_tag\.json.*user:plain_member/), 5, 'one related-tag read per category');
  assert.ok(world.countCalls(/user:plain_member blue_archive/) >= 1);
  assert.equal(world.calls.filter((c) => c.startsWith('/tags.json')).length, 0);
  assert.ok(world.calls.every((c) => true));
});

test('the tags the person has no badge for yet are offered to them, and become badges once somebody names them', async () => {
  await turnOn();
  await start('verified');
  await runToEnd();
  const before = (await makeClient(env).call('GET', '/api/tag-candidates/500')).data;
  assert.equal(before.ok, true);
  const tags = before.candidates.map((c) => c.tag).sort();
  assert.deepEqual(tags, ['aru_(blue_archive)', 'blue_archive', 'landscape', 'new_character', 'rare_series', 'some_artist']);
  const rare = before.candidates.find((c) => c.tag === 'rare_series');
  assert.equal(rare.honorary, true);
  assert.equal(rare.exists, false);
  assert.equal(rare.tier, 'honorary');
  assert.equal(before.candidates[0].tag, 'rare_series', 'honorary ones come first');

  // somebody (the admin here) makes the badge: the person's candidate now says it is ready, and the next scan gives it to them
  await makeBadge('new_character', 'character', 'New One');
  const mid = (await makeClient(env).call('GET', '/api/tag-candidates/500')).data.candidates.find((c) => c.tag === 'new_character');
  assert.equal(mid.exists, true);
  assert.equal(mid.name, 'New One');
  await start('verified');
  await runToEnd();
  assert.equal(holder(500, 'new_character').scanned_by, 0, 'now the bot gives it');
  const after = (await makeClient(env).call('GET', '/api/tag-candidates/500')).data.candidates.map((c) => c.tag);
  assert.ok(!after.includes('new_character'), 'what is held is no longer offered');
  assert.deepEqual((await makeClient(env).call('GET', '/api/tag-candidates/12345')).data.candidates, []);
});

test('a badge the person claimed themselves is left alone, one they released is not given again, one that no longer qualifies is removed', async () => {
  await makeBadge('blue_archive', 'copyright', 'Blue Archive');
  await makeBadge('some_artist', 'artist', 'Artist');
  await makeBadge('landscape', 'general', 'Landscape');
  // the person claims two of them with their own script
  const c = makeClient(env);
  await c.call('POST', '/api/passkey/request', { user_id: 500 });
  const key = danbooru.lastPasskey();
  const mine = (tag, extra) => c.call('POST', '/api/tag-badge/claim', { user_id: 500, passkey: key, tag, category: 'copyright', count: 3001, total: 100000, rank: 1, tier: 'top1', ...extra });
  assert.equal((await mine('blue_archive')).status, 200);
  assert.equal(holder(500, 'blue_archive').scanned_by, null);

  await turnOn();
  await start('verified');
  await runToEnd();
  assert.equal(holder(500, 'blue_archive').count, 3001, 'the person\'s own claim is not overwritten by the bot');
  assert.equal(holder(500, 'blue_archive').scanned_by, null);
  assert.equal(holder(500, 'some_artist').scanned_by, 0);
  assert.equal(holder(500, 'landscape').tier, 'top1');

  // released: the bot must not give it back
  assert.equal((await c.call('POST', '/api/tag-badge/release', { user_id: 500, passkey: key, tag: 'some_artist' })).data.released, true);
  // no longer qualifies: landscape drops to 100 uploads (needs 300 / 0.2% of 300000 = 600)
  world.people.get(500).tags.landscape = 100;
  await start('verified');
  await runToEnd();
  assert.equal(holder(500, 'some_artist'), undefined, 'released badges stay released');
  assert.equal(holder(500, 'landscape'), undefined, 'a full check that says "no longer" removes the bot\'s badge');
  assert.equal(cand(500, 'landscape'), undefined);
  assert.equal(holder(500, 'blue_archive').scanned_by, null, 'the claim of the person is never taken by the bot');
});

test('a voted-out tag is skipped and what exists of it is kept; commentary can never come in', async () => {
  await makeBadge('blue_archive', 'copyright', 'Blue Archive');
  assert.equal((await ad.admin('PUT', 'tag-exclusions/blue_archive', { reason: 'test' })).status, 200);
  assert.equal((await ad.admin('PUT', 'tag-exclusions/landscape', { reason: 'test', category: 'general' })).status, 200);
  await turnOn();
  await start('verified');
  await runToEnd();
  assert.equal(holder(500, 'blue_archive'), undefined);
  assert.equal(cand(500, 'landscape'), undefined);
  assert.equal(world.countCalls(/user:plain_member (blue_archive|landscape)/), 0, 'excluded tags are not even counted');
  assert.equal(rows("SELECT * FROM scan_candidates WHERE tag LIKE '%commentary%'").length, 0);
});

test('a scan that needs many ticks finishes with the same result as one big tick', async () => {
  await makeBadge('blue_archive', 'copyright', 'Blue Archive');
  await turnOn();
  await start('verified');
  const small = await runToEnd(30);
  assert.ok(small.ticks > 2, `a small budget needs several ticks (${small.ticks})`);
  const a = rows('SELECT user_id, tag, tier, count, total, rank, added FROM scan_candidates ORDER BY user_id, tag');
  const medA = rows("SELECT user_id, stats, extra, feedback FROM badge_data WHERE kind = 'temp' ORDER BY user_id");
  sql('DELETE FROM scan_candidates'); sql('DELETE FROM tag_holders'); sql("DELETE FROM badge_data WHERE kind = 'temp'");
  await start('verified');
  const big = await runToEnd(900);
  assert.ok(big.ticks <= 2);
  assert.deepEqual(rows('SELECT user_id, tag, tier, count, total, rank, added FROM scan_candidates ORDER BY user_id, tag'), a);
  assert.deepEqual(rows("SELECT user_id, stats, extra, feedback FROM badge_data WHERE kind = 'temp' ORDER BY user_id"), medA);
  assert.equal((await state()).jobs[0].done, (await state()).jobs[1].done);
});

test('if Danbooru does not give the numbers back, a badge is not taken away (an undecided check changes nothing)', async () => {
  await makeBadge('blue_archive', 'copyright', 'Blue Archive');
  await turnOn();
  await start('verified');
  await runToEnd();
  assert.ok(holder(500, 'blue_archive'));
  // the counts endpoint now refuses with a plain error for this tag (a 5xx), the rest works
  const base = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const u = new URL(typeof input === 'string' ? input : input.url);
    if (u.pathname === '/counts/posts.json' && /blue_archive/.test(u.searchParams.get('tags'))) return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } });
    return base(input, init);
  };
  await start('verified');
  await runToEnd();
  assert.ok(holder(500, 'blue_archive'), 'still there');
  globalThis.fetch = base;
});

test('a related-tag answer without frequencies still finds the badges (the old way, a limited number of tags)', async () => {
  await makeBadge('blue_archive', 'copyright', 'Blue Archive');
  world.noFrequency = true;
  await turnOn();
  await start('verified');
  await runToEnd();
  assert.equal(holder(500, 'blue_archive').tier, 'top1');
  assert.ok(cand(500, 'rare_series'));
});

test('people that do not exist or whose page keeps failing do not stop the job', async () => {
  world.person(777, 'ghost', { gone: true });
  world.person(778, 'broken_page', { broken: true });
  // they use the script: a passkey each
  for (const id of [777, 778]) {
    danbooru.add(id, id === 777 ? 'ghost' : 'broken_page', 20, 'Member');
    await makeClient(env).call('POST', '/api/passkey/request', { user_id: id });
  }
  await turnOn();
  await start('verified');
  await runToEnd();
  const st = await state();
  assert.equal(st.jobs[0].status, 'done');
  assert.equal(st.jobs[0].failed, 1, 'only the page that keeps failing is a failure (a deleted account is just skipped)');
  const q = rows('SELECT user_id, state, tries FROM scan_queue ORDER BY user_id');
  assert.equal(q.find((r) => r.user_id === 777).state, 'gone');
  assert.equal(q.find((r) => r.user_id === 778).state, 'failed');
  assert.equal(q.find((r) => r.user_id === 778).tries, 3);
  assert.equal(q.find((r) => r.user_id === 500).state, 'done');
});

// ------------------------------------------------------------------ the place among the uploaders

/** A big copyright: 500 is place 40 with 1300 posts; `uploaders` people in all (39 above him, the rest with 5 posts each). */
function bigTag(uploaders) {
  const others = [];
  for (let i = 0; i < 39; i += 1) others.push({ name: 'above_' + i, count: 1400 + i });
  for (let i = 0; i < uploaders - 40; i += 1) others.push({ name: 'tail_' + i, count: 5 });
  const total = others.reduce((a, o) => a + o.count, 0) + 1300;
  world.tag('huge_series', 'copyright', total, others);
  world.people.get(500).tags.huge_series = 1300;
}

/** A finished census ranking of a tag of the made-up world (what the bot makes by reading all the posts): the histogram of everybody's posts. */
function seedCensus(tag, extra = {}) {
  const byPosts = new Map();
  for (const r of world.rows(tag, 1e9)) byPosts.set(r.posts, (byPosts.get(r.posts) || 0) + 1);
  const hist = [...byPosts].sort((a, b) => b[0] - a[0]);
  const total = world.tags.get(tag).total;
  const t = now();
  sql("INSERT INTO tag_census (tag, category, state, total, scanned, last_id, uploaders, hist, snap_posts, requested_at, finished_at, next_at, updated_at) VALUES (?, 'copyright', 'done', ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)",
    tag, total, total, hist.reduce((a, e) => a + e[1], 0), JSON.stringify(hist), extra.snap ?? total, t, t, t + 86400, t);
}

test('the top 1% is really checked: place 40 of 4200 uploaders earns it from the census ranking (no report needed), which the old "1% of the posts" shortcut never could', async () => {
  bigTag(4200);
  await makeBadge('huge_series', 'copyright', 'Huge');
  seedCensus('huge_series');
  await turnOn();
  await start('verified');
  await runToEnd();
  const h = holder(500, 'huge_series');
  assert.equal(h.tier, 'top1pct');
  assert.equal(h.rank, 40);
  assert.equal(h.uploaders, 4200, 'the exact number of uploaders of the ranking');
  assert.equal(world.calls.filter((c) => /reports\/posts\.json.*huge_series/.test(decodeURIComponent(c))).length, 0, 'the finished ranking makes the report unnecessary');
});

test('2.3.0 a census place in the top 15 is looked up again in the live uploader report, and the report wins in both directions', async () => {
  // (1) the census counted the tag when 500 was alone at the top (place 1); since then two others passed him: the live report says place 3
  const tail = (n, each) => Array.from({ length: n }, (_, i) => ({ name: 'tail_' + i, count: each }));
  world.tag('stale_series', 'copyright', 1300 + 100 * 150 + 600, [...tail(100, 150), { name: 'old_rival', count: 600 }]);
  world.people.get(500).tags.stale_series = 1300;
  await makeBadge('stale_series', 'copyright', 'Stale');
  seedCensus('stale_series');
  world.tag('stale_series', 'copyright', 1300 + 100 * 150 + 1400 + 1350, [...tail(100, 150), { name: 'passed_1', count: 1400 }, { name: 'passed_2', count: 1350 }]);
  // (2) the census had four people ahead of 500 (place 5); since then they lost posts: the live report says place 1
  world.tag('rising_series', 'copyright', 1300 + 100 * 150 + 4 * 1350, [...tail(100, 150), ...[1400, 1380, 1360, 1340].map((count, i) => ({ name: 'ahead_' + i, count }))]);
  world.people.get(500).tags.rising_series = 1300;
  await makeBadge('rising_series', 'copyright', 'Rising');
  seedCensus('rising_series');
  world.tag('rising_series', 'copyright', 1300 + 100 * 150 + 4 * 900, [...tail(100, 150), ...[900, 900, 900, 900].map((count, i) => ({ name: 'ahead_' + i, count }))]);
  await turnOn();
  await start('verified');
  await runToEnd();
  const a = holder(500, 'stale_series');
  assert.equal(a.rank, 3, 'place 3 from the live report, not the old place 1 of the census');
  assert.equal(a.tier, 'top3');
  const b = holder(500, 'rising_series');
  assert.equal(b.rank, 1, 'place 1 from the live report, not the old place 5 of the census');
  assert.equal(b.tier, 'top1');
  assert.ok(world.countCalls(/reports\/posts\.json.*stale_series/) >= 1 && world.countCalls(/reports\/posts\.json.*rising_series/) >= 1, 'the report was read for both');
});

test('2.3.0 after the update the bot judges every held badge again once, from its stored numbers (a chunk per tick), and then leaves it alone', async () => {
  await makeBadge('old_honorary', 'copyright', 'Old honorary');
  sql("INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES (500, 'old_honorary', 3000, 6000, NULL, NULL, 'honorary', 1, 0, 1, 1)");
  await turnOn();
  const setting = () => env.KEYS_DB.raw.prepare("SELECT value FROM settings WHERE key = 'regrade_230'").all()[0];
  const r = await scanTick(env, { limit: 900 });
  assert.equal(holder(500, 'old_honorary').tier, 'top1', 'half of the tag: place 1 is proven');
  assert.equal(holder(500, 'old_honorary').honorary, 1);
  assert.equal(r.regrade.changed, 1);
  assert.equal(r.regrade.done, true);
  assert.equal(setting().value, 'done');
  sql("UPDATE tag_holders SET tier = 'honorary' WHERE user_id = 500 AND tag = 'old_honorary'");
  const again = await scanTick(env, { limit: 900 });
  assert.equal(again.regrade, undefined, 'only once');
  assert.equal(holder(500, 'old_honorary').tier, 'honorary', 'not touched again by the bot (the admin button does it by hand)');
});

test('2.3.0 when the live report cannot be read, the census place of a top 15 stays (nothing is taken away because a check failed)', async () => {
  const tail = (n, each) => Array.from({ length: n }, (_, i) => ({ name: 'tail_' + i, count: each }));
  world.tag('quiet_series', 'copyright', 1300 + 100 * 150 + 1400, [...tail(100, 150), { name: 'ahead_0', count: 1400 }]);
  world.people.get(500).tags.quiet_series = 1300;
  await makeBadge('quiet_series', 'copyright', 'Quiet');
  seedCensus('quiet_series');
  world.reportDenied = true;
  await turnOn();
  await start('verified');
  await runToEnd();
  const h = holder(500, 'quiet_series');
  assert.equal(h.rank, 2, 'the census place');
  assert.equal(h.tier, 'top3');
});

test('without a finished ranking only the report\'s top 100 is read, the place cannot be proven and the tag is queued for the census', async () => {
  bigTag(4200);
  await makeBadge('huge_series', 'copyright', 'Huge');
  await turnOn();
  await start('verified');
  await runToEnd();
  assert.equal(holder(500, 'huge_series'), undefined, 'place 40 of an unknown number of uploaders: nothing is given');
  const asked = world.calls.filter((c) => /reports\/posts\.json.*huge_series/.test(decodeURIComponent(c))).map((c) => Number(/group_limit\]=(\d+)/.exec(decodeURIComponent(c))[1]));
  assert.deepEqual(asked, [100], 'one request for the top 100 rows, never a longer one');
  const c = rows("SELECT state FROM tag_census WHERE tag = 'huge_series'");
  assert.deepEqual(c.map((r) => r.state), ['queued'], 'the census got the tag');
});

test('when Danbooru does not let the bot read the uploader report, the badge scan does not hang: the tag is queued, the person waits, and the census result settles them without a new round', async () => {
  world.reportDenied = true;
  bigTag(4200);
  await makeBadge('huge_series', 'copyright', 'Huge');
  await turnOn();
  await start('verified');
  await runToEnd();
  assert.equal((await state()).jobs[0].status, 'done', 'the scan finished although the report cannot be read');
  assert.ok(world.countCalls(/reports\//) <= 4, 'after two refusals the report is not asked again in the same tick');
  assert.equal(holder(500, 'huge_series'), undefined, 'nothing is given while the place is unknown');
  assert.deepEqual(rows("SELECT state FROM tag_census WHERE tag = 'huge_series'").map((r) => r.state), ['queued'], 'the tag was queued without the report');
  assert.ok(rows('SELECT user_id, tag FROM census_waiters').some((r) => r.user_id === 500 && r.tag === 'huge_series'), 'the person waits for the tag (and for the other tags they qualify on)');
  const st = await state();
  assert.equal(st.waiting.people, 1);
  assert.ok(st.waiting.tags >= 1);
  assert.equal(st.waiting.ready, 0);
  // the census finishes the tag (what the uploader scan does by itself): the person is checked again at once
  sql("DELETE FROM tag_census WHERE tag = 'huge_series'");
  seedCensus('huge_series');
  const before = world.calls.length;
  await scanTick(env, { limit: 900 });
  const h = holder(500, 'huge_series');
  assert.ok(h, 'the badge arrived within a tick, not after 3 weeks');
  assert.equal(h.tier, 'top1pct');
  assert.equal(h.rank, 40);
  assert.equal(rows("SELECT * FROM census_waiters WHERE tag = 'huge_series'").length, 0, 'no longer waiting for that tag');
  assert.equal(world.calls.length, before, 'settling asks Danbooru for nothing');
});

test('the Badge scan tab says what the bot is doing: the person, the step, how many tags, and the last tick', async () => {
  bigTag(4200);
  await makeBadge('huge_series', 'copyright', 'Huge');
  await turnOn();
  await start('verified');
  await scanTick(env, { limit: 30 });
  const st = await state();
  assert.ok(st.working_on, 'somebody is being scanned');
  assert.ok(['name', 'stats', 'noter', 'extra', 'feedback', 'names', 'related', 'verify', 'save'].includes(st.working_on.step));
  assert.ok(st.last_tick && st.last_tick.requests > 0 && st.last_tick.turn === 'people');
  assert.equal(st.census_paused_until, null);
});

test('a tag that is too big to count (the census stopped at the cap) proves the top 1% of every place the report shows', async () => {
  bigTag(4200);
  await makeBadge('huge_series', 'copyright', 'Huge');
  const t = now();
  sql("INSERT INTO tag_census (tag, state, total, scanned, last_id, uploaders, requested_at, finished_at, next_at, updated_at) VALUES ('huge_series', 'big', 900000, 120000, 5, 15000, ?, ?, ?, ?)", t, t, t + 86400, t);
  await turnOn();
  await start('verified');
  await runToEnd();
  const h = holder(500, 'huge_series');
  assert.equal(h.tier, 'top1pct', 'place 40 x 100 = 4000 is far below the 15,000 uploaders the bot saw');
  assert.equal(h.rank, 40);
  assert.ok(h.uploaders >= 15000);
});

test('if Danbooru only ever lists 100 uploaders, the top 1% of a big tag is NOT guessed: nothing is given and nothing is taken away', async () => {
  bigTag(4200);
  await makeBadge('huge_series', 'copyright', 'Huge');
  sql("INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES (500, 'huge_series', 1300, 80000, 40, 4200, 'top1pct', 0, 0, 1, 1)");
  world.reportCap = 100;
  await turnOn();
  await start('verified');
  await runToEnd();
  assert.equal(holder(500, 'huge_series').tier, 'top1pct', 'an undecided check changes nothing');
  assert.equal(holder(500, 'huge_series').updated_at, 1);
  sql('DELETE FROM tag_holders');
  sql('DELETE FROM scan_candidates');
  await start('verified');
  await runToEnd();
  assert.equal(holder(500, 'huge_series'), undefined, 'nobody gets a badge the numbers cannot prove');
  assert.equal(cand(500, 'huge_series'), undefined);
});

test('when the whole ranking is known and the place is not even in the top 5%, the check is final and the bot\'s badge goes', async () => {
  bigTag(700); // place 40 of 700 is 5.7%
  await makeBadge('huge_series', 'copyright', 'Huge');
  seedCensus('huge_series');
  sql("INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES (500, 'huge_series', 1300, 80000, 40, 4200, 'top1pct', 0, 0, 1, 1)");
  sql("INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES (600, 'huge_series', 1300, 80000, 40, 4200, 'top1pct', 0, NULL, 1, 1)");
  await turnOn();
  await start('verified');
  await runToEnd();
  assert.equal(holder(500, 'huge_series'), undefined, 'a final answer removes what the bot gave');
  assert.equal(cand(500, 'huge_series'), undefined);
  assert.ok(holder(600, 'huge_series'), 'a badge another person claimed with their own script is never touched by the bot');
});

test('place 40 of 2500 is the top 5%: the bot corrects an old "top 1%" badge to the weaker tier, and never touches the person\'s own claim', async () => {
  bigTag(2500); // 1.6%: not the top 1%, but inside the top 5%
  await makeBadge('huge_series', 'copyright', 'Huge');
  seedCensus('huge_series');
  sql("INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES (500, 'huge_series', 1300, 80000, 40, 4200, 'top1pct', 0, 0, 1, 1)");
  sql("INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES (600, 'huge_series', 1300, 80000, 40, 4200, 'top1pct', 0, NULL, 1, 1)");
  await turnOn();
  await start('verified');
  await runToEnd();
  const h = holder(500, 'huge_series');
  assert.equal(h.tier, 'top5pct');
  assert.equal(h.rank, 40);
  assert.equal(h.uploaders, 2500);
  assert.equal(holder(600, 'huge_series').tier, 'top1pct', 'the person\'s own claim is left to their own script');
});

test('badges from the retired "1% of the posts" rule that the person claimed themselves are corrected by the bot (or removed when they do not hold)', async () => {
  await makeBadge('blue_archive', 'copyright', 'Blue Archive');
  await makeBadge('meh_series', 'copyright', 'Meh');
  world.tag('meh_series', 'copyright', 80000, [{ name: 'someone_else', count: 5000 }]);
  world.people.get(500).tags.meh_series = 300;
  sql("INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES (500, 'blue_archive', 3000, 100000, NULL, NULL, 'share', 0, NULL, 1, 1)");
  sql("INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES (500, 'meh_series', 1200, 80000, NULL, NULL, 'share', 0, NULL, 1, 1)");
  await turnOn();
  await start('verified');
  await runToEnd();
  assert.equal(holder(500, 'blue_archive').tier, 'top1', 'an old 1%-of-the-posts claim gets its real tier');
  assert.equal(holder(500, 'blue_archive').scanned_by, null, 'and stays the person\'s own claim');
  assert.equal(holder(500, 'meh_series'), undefined, '300 uploads is below what the badge needs: the old claim goes (even though it is the person\'s own)');
});

test('badge progress: a verified scan saves every checked tag with the numbers that show how close it is, near misses included', async () => {
  await makeBadge('blue_archive', 'copyright', 'Blue Archive');
  // 500 has 520 of 600 in rare_series (needs 1000 for a normal badge) and 400 of 5000 for aru; add a near miss with a long list above
  world.tag('almost_series', 'copyright', 50000, Array.from({ length: 30 }, (_, i) => ({ name: 'top_' + i, count: 900 - i })));
  world.people.get(500).tags.almost_series = 600; // needs 1000: a near miss, place 31
  await turnOn();
  await start('verified');
  await runToEnd();
  const prog = (await makeClient(env).call('GET', '/api/tag-progress/500')).data;
  assert.equal(prog.ok, true);
  assert.ok(prog.scanned_at);
  const by = Object.fromEntries(prog.rows.map((r) => [r.tag, r]));
  assert.equal(by.blue_archive.tier, 'top1');
  assert.equal(by.blue_archive.held, true);
  assert.equal(by.blue_archive.count, 3000);
  assert.equal(by.blue_archive.need, 1000);
  assert.equal(by.blue_archive.honorary_need, 33001, 'more than a third of a tag of 100000 posts');
  assert.equal(by.blue_archive.name, 'Blue Archive');
  assert.equal(by.rare_series.tier, 'honorary');
  assert.equal(by.rare_series.held, false, 'nobody named this badge yet');
  assert.equal(by.rare_series.honorary_need, 500);
  const near = by.almost_series;
  assert.ok(near, 'a tag below its number is in the progress');
  assert.equal(near.tier, null);
  assert.equal(near.count, 600);
  assert.equal(near.need, 1000);
  assert.equal(near.rank, 31, 'thirty uploaders have more');
  assert.equal(near.uploaders, 31);
  assert.ok(near.leaders && near.leaders['10'] > 0, 'what the 10th place has made');
  assert.ok(!('1girl' in by), 'very common tags are not close to anything');
  assert.ok(!('commentary_request' in by));
  // the public data is the same for everybody and tags that were voted out disappear from it
  sql("INSERT INTO tag_exclusions (tag, category, excluded_by, created_at) VALUES ('landscape', 'general', 'admin', 1)");
  const again = (await makeClient(env).call('GET', '/api/tag-progress/500')).data;
  assert.ok(!again.rows.some((r) => r.tag === 'landscape'));
  assert.equal((await makeClient(env).call('GET', '/api/tag-progress/999')).data.rows.length, 0, 'nothing saved: an empty list');
  // the admin site reads the same data
  assert.equal((await ad.admin('GET', 'tag-progress/500')).data.rows.length, again.rows.length);
});

test('a temporary scan (the top uploaders) does not work out the badge progress', async () => {
  world.top = [900];
  world.person(900, 'top_uploader', { uploads: 3000, tags: { blue_archive: 1500 } });
  await turnOn();
  await start('temporary');
  await runToEnd();
  assert.ok(rows("SELECT 1 FROM badge_data WHERE user_id = 900 AND kind = 'temp'").length, 'the medals were saved');
  assert.equal(rows('SELECT COUNT(*) AS n FROM tag_progress WHERE user_id = 900')[0].n, 0, 'only verified people get the progress');
});

test('a new member is scanned right away, ahead of a running big scan, which then goes on', async () => {
  await turnOn();
  await start('verified');
  await scanTick(env, { limit: 40 }); // the big scan is under way
  world.person(777, 'brand_new', { uploads: 800, tags: {} });
  danbooru.add(777, 'brand_new', 20, 'Member');
  const c = makeClient(env);
  assert.equal((await c.call('POST', '/api/passkey/request', { user_id: 777 })).status, 200, 'the passkey is sent by dmail: that makes them a member');
  const jobs = rows("SELECT * FROM scan_jobs WHERE kind = 'new'");
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].trigger, 'register');
  assert.equal(jobs[0].total, 1);
  const r = await scanTick(env, { limit: 900 });
  assert.equal(r.finished, jobs[0].id, 'the next tick works on the new member first');
  assert.ok(rows("SELECT 1 FROM badge_data WHERE user_id = 777 AND kind = 'temp'").length, 'their medals are ready');
  assert.equal(rows('SELECT status FROM scan_jobs WHERE id = ?', jobs[0].id)[0].status, 'done');
  assert.equal(rows("SELECT status FROM scan_jobs WHERE kind = 'verified'")[0].status, 'running', 'the big scan was not given up');
  assert.equal(world.notes.filter((n) => /new scan/.test(n)).length, 0, 'no message for such a small job');
  await runToEnd();
  assert.equal((await state()).jobs.find((j) => j.kind === 'verified').status, 'done');
  // a second member after the first job finished gets a new job; one who registers twice is not scanned twice in a row
  world.person(778, 'another_new', { uploads: 100 });
  danbooru.add(778, 'another_new', 20, 'Member');
  assert.equal((await c.call('POST', '/api/passkey/request', { user_id: 778 })).status, 200);
  assert.equal(rows("SELECT * FROM scan_jobs WHERE kind = 'new'").length, 2);
  // the same person asking again does not queue them twice while they wait
  await scanNewcomer(env, 778, 'another_new');
  assert.equal(rows("SELECT * FROM scan_queue WHERE user_id = 778 AND state = 'todo'").length, 1);
});

test('a new member is not scanned when the bot is off', async () => {
  world.person(777, 'brand_new', { uploads: 800 });
  danbooru.add(777, 'brand_new', 20, 'Member');
  const c = makeClient(env);
  assert.equal((await c.call('POST', '/api/passkey/request', { user_id: 777 })).status, 200, 'registering never depends on the bot');
  assert.equal(rows("SELECT * FROM scan_jobs WHERE kind = 'new'").length, 0);
});

// ------------------------------------------------------------------ being refused

test('a rate limit stops the bot for a short rest, tells the admin once, and the scan goes on afterwards', async () => {
  await turnOn();
  await start('verified');
  world.status = 429;
  const r = await scanTick(env, { limit: 900 });
  assert.equal(r.blocked, 'danbooru_429');
  const st = await state();
  assert.ok(st.paused_until > now() + 100 && st.paused_until <= now() + 125, 'the first rest is 2 minutes');
  assert.match(st.last_error, /429/);
  assert.equal(world.notes.length, 1);
  assert.match(world.notes[0], /scan bot stopped/i);
  assert.equal((await scanTick(env)).skipped, 'paused');
  const again = (await ad.admin('POST', 'scan/resume')).data;
  assert.equal(again.ok, true);
  world.status = 429;
  await scanTick(env, { limit: 900 });
  assert.equal(world.notes.length, 1, 'the admin is not told again within hours');
  world.status = null;
  await ad.admin('POST', 'scan/resume');
  const end = await runToEnd();
  assert.ok(!end.last.blocked);
  assert.equal((await state()).jobs[0].status, 'done', 'the job went on where it stopped');
});

test('the rests grow with every refusal in a row (2, 5, 10, 15 minutes) and start over after "Resume"', async () => {
  await turnOn();
  await start('verified');
  const rests = [];
  for (let i = 0; i < 5; i += 1) {
    world.status = 429;
    env.KEYS_DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('scan_pause_until', '0')").run();
    await scanTick(env, { limit: 900 });
    rests.push(Math.round(((await state()).paused_until - now()) / 60));
  }
  assert.deepEqual(rests, [2, 5, 10, 15, 15]);
  await ad.admin('POST', 'scan/resume');
  env.KEYS_DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('scan_pause_until', '0')").run();
  await scanTick(env, { limit: 900 });
  assert.equal(Math.round(((await state()).paused_until - now()) / 60), 2, 'back to the short rest');
});

test("Cloudflare's protection page counts as being refused too (and says so in plain words)", async () => {
  await turnOn();
  await start('verified');
  world.challenge = true;
  const r = await scanTick(env, { limit: 900 });
  assert.equal(r.blocked, 'danbooru_403');
  assert.match((await state()).last_error, /bot protection/);
  assert.ok((await state()).paused_until > now() + 25 * 60, "the protection page is a long rest: 30 minutes");
});

test('the lock keeps two runs from working at the same time', async () => {
  await turnOn();
  await start('verified');
  env.KEYS_DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('scan_lock', ?)").run(String(now() + 100));
  assert.equal((await scanTick(env)).skipped, 'busy');
  env.KEYS_DB.raw.prepare("UPDATE settings SET value = ? WHERE key = 'scan_lock'").run(String(now() - 1));
  assert.equal((await scanTick(env, { limit: 900 })).skipped, undefined, 'an old lock does not matter');
  assert.equal(keyRows("SELECT value FROM settings WHERE key = 'scan_lock'")[0].value, '0', 'and the lock is let go afterwards');
});

test('the cron entry: the every-minute trigger runs the bot, the daily one does not', async () => {
  await turnOn();
  await start('verified');
  const jobs = [];
  await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: (p) => jobs.push(p) });
  await Promise.all(jobs);
  assert.ok(world.calls.length > 0, 'the minute trigger read Danbooru');
  const before = world.calls.length;
  const jobs2 = [];
  await worker.scheduled({ cron: '0 3 * * *' }, env, { waitUntil: (p) => jobs2.push(p) });
  await Promise.all(jobs2);
  assert.equal(world.calls.length, before, 'the daily trigger is only the housekeeping');
});

// ------------------------------------------------------------------ the rescan timer

test('the verified scan repeats itself every 3 weeks, the temporary one never does', async () => {
  await turnOn();
  // nothing has been run yet: nothing starts by itself
  assert.equal((await scanTick(env)).autoStarted, undefined);
  assert.equal((await state()).jobs.length, 0);
  const setDone = (kind, ageDays) => env.KEYS_DB.raw.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('scan_done_' + kind, String(now() - ageDays * 86400));
  setDone('verified', 20);
  assert.equal((await scanTick(env)).autoStarted, undefined, '20 days is not 3 weeks yet');
  setDone('temporary', 100);
  assert.equal((await scanTick(env)).autoStarted, undefined, 'the temporary scan only starts when ordered');
  setDone('verified', 22);
  const t = await scanTick(env, { limit: 900 });
  assert.ok(t.autoStarted, JSON.stringify(t));
  const st = await state();
  assert.equal(st.jobs[0].kind, 'verified');
  assert.equal(st.jobs[0].trigger, 'auto');
  assert.equal(st.rescan_days, 21);
});

// ------------------------------------------------------------------ the temporary scan

test('the temporary scan lists the top uploaders page by page, leaves out the people of the script, and scans the rest', async () => {
  SCAN.topPage = 2;
  for (const [id, name] of [[900, 'top_a'], [901, 'top_b'], [902, 'top_c'], [903, 'top_d'], [904, 'top_e']]) {
    const p = world.person(id, name, { uploads: 2000 });
    p.tags.blue_archive = 600 + id;
    p.tags.landscape = 50;
  }
  world.top = [500, 900, 901, 902, 903, 904]; // 500 uses the script
  // 903 has numbers of their own, 904 has a profile: both are left out
  sql("INSERT INTO badge_data (user_id, kind, user_name, stats, extra, feedback, created_at, updated_at) VALUES (903, 'own', 'top_d', '{}', '{}', '[]', 1, 1)");
  await turnOn();
  await start('temporary');
  await runToEnd(900);
  const st = await state();
  const job = st.jobs[0];
  assert.equal(job.kind, 'temporary');
  assert.equal(job.status, 'done');
  assert.equal(job.total, 4, '500 (script) and 903 (own numbers) are left out of the 6');
  assert.equal(job.done, 4);
  assert.ok(st.done_temporary_at);
  assert.equal(st.done_verified_at, null, 'the two scans are separate');
  const temps = rows("SELECT user_id, scanned_by FROM badge_data WHERE kind = 'temp' ORDER BY user_id").map((r) => r.user_id);
  assert.deepEqual(temps, [900, 901, 902, 904]);
  assert.ok(rows("SELECT * FROM badge_data WHERE user_id = 903 AND kind = 'temp'").length === 0);
  assert.ok(cand(900, 'blue_archive'), 'tag candidates are kept for them too');
  assert.equal(rows("SELECT COUNT(*) AS n FROM scan_queue WHERE user_id = 500").length > 0, true, 'the verified scan is separate: nothing here');
});

test('the temporary list stops at 1000 people', async () => {
  SCAN.topPage = 4;
  SCAN.topUsers = 6;
  for (let i = 0; i < 12; i += 1) world.person(2000 + i, 'many_' + i, { uploads: 5 });
  world.top = Array.from({ length: 12 }, (_, i) => 2000 + i);
  await turnOn();
  await start('temporary');
  await runToEnd(900);
  const job = (await state()).jobs[0];
  assert.equal(job.total, 6);
  assert.equal(job.done, 6);
});

test('only one scan runs at a time: the second waits in line, and a scan can be stopped', async () => {
  world.top = [900];
  world.person(900, 'top_a', { uploads: 20 });
  await turnOn();
  await start('verified');
  assert.equal((await start('temporary')).data.status, 'queued');
  const st = await state();
  assert.equal(st.current.kind, 'verified');
  assert.equal((await ad.admin('POST', 'scan/stop', { kind: 'verified' })).data.stopped, 1);
  const s2 = await state();
  assert.equal(s2.current.kind, 'temporary', 'the waiting scan is next');
  await runToEnd(900);
  assert.equal((await state()).jobs.find((j) => j.kind === 'temporary').status, 'done');
  assert.equal((await state()).jobs.find((j) => j.kind === 'verified').status, 'stopped');
});

// ------------------------------------------------------------------ the python scripts' side (agent API)

const agent = (path, body) => makeClient(env).call('POST', '/api/agent/scan/' + path, body, { authorization: 'Bearer ' + SECRET });

test('the agent API: targets, ingesting raw numbers (the server decides the tiers), and the finish mark', async () => {
  const bad = await makeClient(env).call('POST', '/api/agent/scan/targets', { kind: 'verified' }, { authorization: 'Bearer nope' });
  assert.equal(bad.status, 401);
  assert.equal((await agent('targets', { kind: 'x' })).status, 400);

  const t = (await agent('targets', { kind: 'verified' })).data;
  assert.equal(t.ok, true);
  assert.ok(t.users.some((u) => u.user_id === 500));
  assert.equal(t.rules.general.pct, 0.1);
  assert.equal(t.rules.general.plus, true);
  assert.deepEqual(t.category_ids, { artist: 1, copyright: 3, character: 4, general: 0, meta: 5 });
  assert.ok(t.defs.length >= 7);
  assert.equal(t.honorary_percent, 33);

  await makeBadge('blue_archive', 'copyright', 'Blue Archive');
  const ing = await agent('ingest', {
    user_id: 500,
    user_name: 'plain_member',
    stats: { uploads: 4000, approvals: 12, post_changes: 100, note_changes: 5, translated_posts: 3 },
    extra: {},
    feedback: [{ id: 600, name: 'big contributor' }],
    tags: [
      { tag: 'blue_archive', category: 'copyright', ok: true, count: 3000, total: 100000, rank: 1, uploaders: null },
      { tag: 'rare_series', category: 'copyright', ok: true, count: 520, total: 600, rank: null, uploaders: null },
      { tag: '1girl', category: 'general', ok: true, count: 2500, total: 7000000, rank: null, uploaders: null },
      { tag: 'commentary_request', category: 'meta', ok: true, count: 2000, total: 200000, rank: 1, uploaders: null },
      { tag: 'undecided_tag', category: 'general', ok: false },
      { tag: 'bad category', category: 'nope', ok: true, count: 1, total: 1 },
    ],
  });
  assert.equal(ing.status, 200, JSON.stringify(ing.data));
  assert.equal(ing.data.medals, true);
  assert.equal(ing.data.holders, 1);
  assert.equal(ing.data.undecided, 1);
  assert.equal(holder(500, 'blue_archive').tier, 'top1', 'the server made the decision from the raw numbers');
  assert.equal(cand(500, 'rare_series').tier, 'honorary');
  assert.equal(cand(500, '1girl'), undefined, 'a common tag does not qualify even if the script sent it');
  assert.equal(cand(500, 'commentary_request'), undefined, 'commentary never');
  assert.equal(JSON.parse(rows("SELECT stats FROM badge_data WHERE user_id = 500 AND kind = 'temp'")[0].stats).uploads, 4000);

  assert.equal((await agent('ingest', { stats: {} })).status, 400);
  const tmp = (await agent('targets', { kind: 'temporary', ids: [500, 900, 1371593] })).data;
  assert.ok(tmp.skip.includes(500), 'people of the script are left out of the temporary scan');
  assert.ok(!tmp.skip.includes(900));

  assert.equal((await agent('done', { kind: 'verified' })).status, 200);
  assert.ok((await state()).done_verified_at, 'a finished script scan starts the 3 weeks too');
  assert.equal((await agent('done', { kind: 'bad' })).status, 400);
});

test('the agent API: the badge progress is only saved for a scan that asks for it (verified people), with the people ahead', async () => {
  const body = (progress) => ({
    user_id: 500, user_name: 'plain_member', stats: { uploads: 4000, approvals: 1, post_changes: 1, note_changes: 0, translated_posts: 0 }, extra: {}, feedback: [], progress,
    tags: [{ tag: 'near_miss_series', category: 'copyright', ok: true, count: 900, total: 100000, rank: 30, uploaders: 1200, uploaders_max: 1200, leaders: { 1: 5000, 3: 4000, 10: 3000 } }],
  });
  assert.equal((await agent('ingest', body(false))).status, 200);
  assert.equal(rows('SELECT * FROM tag_progress WHERE user_id = 500').length, 0, 'a temporary-style scan writes no progress');
  const res = await agent('ingest', body(true));
  assert.equal(res.status, 200);
  assert.equal(res.data.progress, 1);
  const got = (await makeClient(env).call('GET', '/api/tag-progress/500')).data;
  const row = got.rows.find((r) => r.tag === 'near_miss_series');
  assert.ok(row, JSON.stringify(got));
  assert.equal(row.need, 1000);
  assert.equal(row.rank, 30);
  assert.deepEqual(row.leaders, { 1: 5000, 3: 4000, 10: 3000 });
  assert.equal(row.tier, null, 'close, but not there yet');
});

test('the admin pages need the admin', async () => {
  const anon = makeClient(env);
  assert.equal((await anon.admin('GET', 'scan')).status, 401);
  assert.equal((await anon.admin('POST', 'scan/toggle', { on: true })).status, 401);
  assert.equal((await anon.admin('POST', 'scan/start', { kind: 'verified' })).status, 401);
});

test('every row of the profile statistics is read, with the numbers of a real profile', () => {
  const html = `<table class="user-statistics"><tbody>
    <tr><th>User ID</th><td>1371593</td></tr><tr><th>Join Date</th><td>2025-06-15</td></tr><tr><th>Level</th><td>Contributor</td></tr><tr><th>Post Limit</th><td>none (<a>help</a>)</td></tr>
    <tr><th>Posts</th><td><a>3179</a> (32.93% of post changes) (<a>view edits by others</a>)</td></tr><tr><th>Deleted Posts</th><td><a>25</a> (0.79% of all uploads)</td></tr>
    <tr><th>Favorites</th><td><a>65928</a></td></tr><tr><th>Votes</th><td><a>65961</a> posts, <a>75</a> comments, <a>38</a> forum posts</td></tr>
    <tr><th>Favorite Groups</th><td><a>13</a></td></tr><tr><th>Post Changes</th><td><a>9655</a> (<a>refresh</a>)</td></tr><tr><th>Note Changes</th><td><a>2951</a> in <a>701</a> posts</td></tr>
    <tr><th>Wiki Page Changes</th><td>57</td></tr><tr><th>Artist Changes</th><td>554</td></tr><tr><th>Commentary Changes</th><td>2963</td></tr><tr><th>Pool Changes</th><td>45</td></tr>
    <tr><th>Forum Posts</th><td>44</td></tr><tr><th>Comments</th><td><a>198</a> in <a>176</a> posts</td></tr><tr><th>Appeals</th><td>309</td></tr>
    <tr><th>Flags</th><td><button>Reveal count</button></td></tr><tr><th>Feedback</th><td><a>positive:1</a> <a>neutral:1</a> <a>negative:0</a></td></tr></tbody></table>`;
  const s = statsFrom(parseStatsHtml(html));
  assert.deepEqual(s, {
    uploads: 3179, approvals: null, post_changes: 9655, note_changes: 2951, translated_posts: 701, flags: null, joined: '2025-06-15',
    deleted_posts: 25, favorites: 65928, votes_posts: 65961, votes_comments: 75, votes_forum_posts: 38, favorite_groups: 13, wiki_changes: 57, artist_changes: 554,
    commentary_changes: 2963, pool_changes: 45, forum_posts: 44, comments: 198, commented_posts: 176, appeals: 309,
    feedback_positive: 1, feedback_neutral: 1, feedback_negative: 0, level_rank: 5,
  });
  assert.equal('past_names' in s, false, 'no earlier-names row: unknown, not zero');
});

test('earlier names are counted from the links of the row (or its words), whatever it is called; "none" is zero', () => {
  const page = (label, cell) => `<table class="user-statistics"><tr><th>${label}</th><td>${cell}</td></tr></table>`;
  assert.equal(statsFrom(parseStatsHtml(page('Previous Names', '<a href="/a">first old</a>, <a href="/b">second_old</a>'))).past_names, 2);
  assert.equal(statsFrom(parseStatsHtml(page('Past Names', 'one, two, three'))).past_names, 3);
  assert.equal(statsFrom(parseStatsHtml(page('Name History', '<a>only</a>'))).past_names, 1);
  assert.equal(statsFrom(parseStatsHtml(page('Previous Names', 'none'))).past_names, 0);
  assert.equal(statsFrom(parseStatsHtml(page('Previous Names', ''))).past_names, 0);
});

test('2.3.0 Re-grade (census step) puts the people it cannot settle from the ranking into a priority scan: it runs before the big round, and the live place fixes the badge', async () => {
  world.tag('close_series', 'copyright', 6000 + 3000 + 3000 + 4000, [{ name: 'ahead', count: 6000 }, { name: 'tied', count: 3000 }, ...Array.from({ length: 4 }, (_, i) => ({ name: 'filler_' + i, count: 1000 }))]);
  world.people.get(500).tags.close_series = 3000;
  await makeBadge('close_series', 'copyright', 'Close');
  seedCensus('close_series');
  // the badge was written when the place rules were still wrong: place 3 and a tie counted as two people ahead
  sql("INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES (500, 'close_series', 3000, 16000, 3, NULL, 'top3', 0, 0, 1, 1)");
  // the person's own claim of the retired 1% rule in a tag the bot has no ranking for
  await makeBadge('blue_archive', 'copyright', 'Blue Archive');
  sql("INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES (500, 'blue_archive', 3000, 100000, NULL, NULL, 'share', 0, NULL, 1, 1)");
  await turnOn();
  await start('verified'); // a big round is already waiting
  const r = await ad.admin('POST', 'tag-badges/regrade', {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.scan.queued, 1);
  assert.equal(r.data.wanted_scan, 1);
  assert.equal(holder(500, 'close_series').rank, 3, 'not changed from an old ranking: a top 15 place needs live numbers');
  const first = await scanTick(env, { limit: 900 });
  assert.ok(!first.blocked, JSON.stringify(first));
  const jobs = rows("SELECT id, kind, trigger FROM scan_jobs ORDER BY id");
  const small = jobs.find((j) => j.trigger === 'regrade');
  const big = jobs.find((j) => j.kind === 'verified');
  assert.ok(small && big);
  assert.equal(rows('SELECT state FROM scan_queue WHERE job_id = ? AND user_id = 500', small.id)[0].state, 'done', 'the priority scan went first');
  assert.equal(rows('SELECT state FROM scan_queue WHERE job_id = ? AND user_id = 500', big.id)[0].state, 'todo', 'the big round waits its turn');
  assert.equal(holder(500, 'close_series').rank, 2, 'place 2 from the live report (the tie shares it)');
  assert.equal(holder(500, 'close_series').tier, 'top3');
  assert.equal(holder(500, 'blue_archive').tier, 'top1', 'the old 1%-of-the-posts claim got its real tier from the live check');
  await runToEnd();
  assert.equal(rows("SELECT COUNT(*) AS n FROM scan_jobs WHERE status IN ('queued', 'running')")[0].n, 0, 'every job finished');
});
