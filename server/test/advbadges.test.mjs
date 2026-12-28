// Advanced badges (script 2.5.0): a badge for a search of several terms. Danbooru here is a small made-up list of posts that keeps the
// 2-tag limit of a logged-out search.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, decodeBackupText, restoreBackup } from '../src/backup.js';
import { advNeed, parseQuery, searchPlan } from '../src/advbadges.js';
import { scanTick } from '../src/scanner.js';
import { DEFAULT_RULES } from '../src/tagrules.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

const ICON = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
const CATEGORY = { blue_archive: 3, project_moon: 3, halo: 0, solo: 0, arona: 4 };
let env, danbooru, ad, posts, nextId, searches;

/** `n` posts by one uploader with these tags. */
function add(uploader, n, tags, rating = 'g') {
  for (let i = 0; i < n; i++) posts.push({ id: nextId++, uploader_id: uploader, tag_string: tags, rating });
}

function matching(search) {
  const words = search.split(' ').filter(Boolean);
  const free = /^-?(rating|is|id):/;
  if (words.filter((w) => !free.test(w)).length > 2) return null; // "You cannot search for more than 2 tags at a time"
  return posts.filter((p) => words.every((word) => {
    const neg = word.startsWith('-');
    const w = neg ? word.slice(1) : word;
    let hit;
    if (w.startsWith('rating:')) hit = w.slice(7).split(',').includes(p.rating);
    else if (w === 'is:sfw') hit = 'gs'.includes(p.rating);
    else if (w === 'is:nsfw') hit = 'qe'.includes(p.rating);
    else if (w.startsWith('id:')) { const [a, b] = w.slice(3).split('..').map(Number); hit = p.id >= a && p.id <= b; }
    else hit = p.tag_string.split(' ').includes(w);
    return hit !== neg;
  }));
}

function installPosts() {
  const base = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname !== 'danbooru.test' || !/^\/(posts|tags|counts\/posts)\.json$/.test(url.pathname)) return base(input, init);
    const j = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    const q = (k) => url.searchParams.get(k);
    if (url.pathname === '/tags.json') {
      return j(q('search[name_comma]').split(',').filter((t) => t in CATEGORY).map((name) => ({ name, category: CATEGORY[name], post_count: posts.filter((p) => p.tag_string.split(' ').includes(name)).length })));
    }
    if (url.pathname === '/counts/posts.json') {
      const found = matching(q('tags'));
      return found ? j({ counts: { posts: found.length } }) : j({ success: false }, 422);
    }
    if (!q('tags')) return j([{ id: nextId - 1 }]);
    searches.push({ tags: q('tags'), only: q('only') });
    const found = matching(q('tags'));
    if (!found) return j({ success: false }, 422);
    const after = Number(String(q('page')).slice(1));
    const page = found.filter((p) => p.id > after).slice(0, Number(q('limit'))).reverse();
    return j(page.map((p) => Object.fromEntries(q('only').split(',').map((k) => [k, p[k]]))));
  };
}

beforeEach(async () => {
  env = makeEnv({ SCAN_PACE_MS: 0, CENSUS_NAMES_EVERY: 0 });
  danbooru = new MockDanbooru();
  danbooru.install();
  posts = [];
  nextId = 1;
  searches = [];
  installPosts();
  add(500, 550, 'blue_archive project_moon halo');
  add(600, 700, 'blue_archive project_moon');
  add(11, 100, 'blue_archive project_moon halo solo', 'e');
  add(12, 900, 'blue_archive');
  ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  await ad.admin('POST', 'census/toggle', { on: true });
});

async function login(id) {
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const u = { c, id, key: danbooru.lastPasskey() };
  u.post = (path, body = {}) => u.c.call('POST', path, { user_id: id, passkey: u.key, ...body });
  return u;
}

const make = (u, body = {}) => u.post('/api/adv-badges/create', { query: 'project_moon blue_archive', name: 'Library of Kivotos', icon: ICON, emoji: 'kivotos_library', count: 550, ...body });
const rows = (q, ...a) => env.PROFILES_DB.raw.prepare(q).all(...a);
/** Runs the bot until the badge is counted and given out. */
async function run(state = 'live') {
  for (let i = 0; i < 12; i++) {
    const out = await scanTick(env, { limit: 900 });
    assert.equal(out.error, undefined);
    if (rows('SELECT state FROM adv_badges')[0]?.state === state) return;
  }
  assert.fail('never reached ' + state + ': ' + JSON.stringify([rows('SELECT * FROM adv_badges'), rows('SELECT tag, state, error, scanned FROM tag_census')]));
}
const profileBadges = async (id) => (await makeClient(env).call('GET', '/api/profile/' + id)).data.tag_badges;

test('a search: which words are allowed, and how they are written down', () => {
  assert.deepEqual(parseQuery('  Project_Moon  is:sfw -solo blue_archive project_moon ').terms, 'blue_archive project_moon -solo is:sfw');
  assert.equal(parseQuery('project_moon rating:general,s').terms, 'project_moon rating:g,s');
  assert.equal(parseQuery('re:zero emilia').terms, 'emilia re:zero', 'a colon in a tag name is fine');
  for (const bad of ['', 'blue_archive', 'is:sfw rating:g', 'a ~b', 'a or b', 'a b*', 'a user:x', 'a order:score', 'a -a', 'a commentary', 'a adv:1', 'a is:parent',
    Array.from({ length: 21 }, (_, i) => 't' + i).join(' ')]) assert.ok(parseQuery(bad).error, bad);
});

test('the minimum: half of the lowest among the tags, a quarter for honorary', () => {
  const need = (...tags) => advNeed(DEFAULT_RULES, tags.map(([category, total]) => ({ category, total })));
  assert.deepEqual(need(['copyright', 5000], ['copyright', 9000]), { need: 500, honorary: 250 });
  assert.deepEqual(need(['copyright', 5000], ['character', 900]), { need: 75, honorary: 38 });
  assert.deepEqual(need(['general', 100000], ['general', 500000]), { need: 150, honorary: 75 }, '200 + 0.1% of the smaller one, halved');
  assert.deepEqual(need(['general', 100000], ['meta', 9000]), { need: 150, honorary: 75 });
});

test('what Danbooru is asked: the two rarest tags and the free words; the rest is checked here', () => {
  const sizes = new Map([['a', 900], ['b', 10], ['c', 50]]);
  assert.deepEqual(searchPlan(parseQuery('a b c -d is:sfw'), sizes), { search: 'b c is:sfw', needTags: ['a'], notTags: ['d'] });
  assert.deepEqual(searchPlan(parseQuery('a -d'), sizes), { search: 'a -d', needTags: [], notTags: [] });
});

test('check eligibility: the minimum and the size of the search, nothing is saved', async () => {
  const u = await login(500);
  const r = await u.post('/api/adv-badges/preview', { query: 'project_moon blue_archive' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.terms, r.data.need, r.data.honorary, r.data.posts, r.data.exists], ['blue_archive project_moon', 500, 250, 1350, null]);
  assert.equal((await u.post('/api/adv-badges/preview', { query: 'project_moon nothing_here' })).data.error, 'no_tag');
  assert.equal(rows('SELECT * FROM adv_badges').length, 0);
});

test('a new badge: it is counted, given to the people who earn it, and works like a tag badge', async () => {
  const a = await login(500);
  const b = await login(600);
  const r = await make(a, { emoji: ':Kivotos_Library:' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.badge.state, r.data.badge.need, r.data.badge.emoji], ['counting', 500, 'kivotos_library']);
  await run();
  const [badge] = (await profileBadges(500));
  assert.deepEqual([badge.tag, badge.category, badge.name, badge.query, badge.count, badge.total, badge.rank, badge.tier], ['adv:1', 'advanced', 'Library of Kivotos', 'blue_archive project_moon', 650 - 100, 1350, 2, 'top3']);
  assert.deepEqual((await profileBadges(600)).map((x) => [x.tag, x.count, x.tier]), [['adv:1', 700, 'top1']], 'somebody else with a passkey gets it too');
  assert.ok(searches.every((s) => s.only === 'id,uploader_id'), 'two tags: nothing to check here');

  const emojis = (await makeClient(env).call('GET', '/api/emojis')).data;
  assert.deepEqual(emojis.badges, [['kivotos_library', ICON]], 'the emoji goes by the chosen name');
  assert.deepEqual((await makeClient(env).call('GET', '/api/emojis/held?ids=500')).data.held, { 500: ['kivotos_library'] });
  const list = (await makeClient(env).call('GET', '/api/adv-badges')).data.badges;
  assert.deepEqual(list.map((x) => [x.key, x.state, x.holders, x.total, x.terms]), [['adv:1', 'live', 2, 1350, 'blue_archive project_moon']]);
  assert.equal((await makeClient(env).call('GET', '/api/tag-badges')).data.badges.length, 0, 'not in the list of tag badges');
  assert.equal((await makeClient(env).call('GET', '/api/tag-census/list')).data.rows.length, 0, 'not on the public census list');

  // a script cannot claim it, and a custom emoji cannot take its name
  const claim = await a.post('/api/tag-badge/claim', { tag: 'adv:1', category: 'copyright', count: 9000, total: 9000, rank: 1, tier: 'top1' });
  assert.equal(claim.data.error, 'advanced');
  const taken = await b.post('/api/emoji/save', { name: 'kivotos_library', url: ICON, src: 'post:101' });
  assert.equal(taken.data.error, 'name_is_badge');
  assert.equal((await a.post('/api/tag-badge/mine')).data.badges.length, 0, 'an older script does not get it in its own list');
  assert.equal((await a.post('/api/tag-badge/mine', { adv: true })).data.badges[0].query, 'blue_archive project_moon');
  assert.equal((await ad.admin('POST', 'census/delete', { tag: 'adv:1' })).data.error, 'advanced');
  // somebody else holds it: the maker cannot take it back
  assert.equal((await a.post('/api/adv-badges/delete', { key: 'adv:1' })).data.error, 'held');

  // removed by the person: the next count does not give it back, "check me" does
  assert.equal((await a.post('/api/tag-badge/release', { tag: 'adv:1' })).data.released, true);
  env.PROFILES_DB.raw.prepare('UPDATE tag_census SET next_at = 0').run();
  await run('live');
  for (let i = 0; i < 3; i++) await scanTick(env, { limit: 900 });
  assert.equal((await profileBadges(500)).length, 0);
  const check = await a.post('/api/adv-badges/check', { key: 'adv:1' });
  assert.deepEqual([check.data.tier, check.data.count, check.data.need], ['top3', 550, 500], JSON.stringify(check.data));
  assert.equal((await profileBadges(500)).length, 1);
});

test('more terms than Danbooru takes: two tags are searched, the rest is checked on every post', async () => {
  const a = await login(500);
  const r = await make(a, { query: 'blue_archive project_moon halo -solo is:sfw', count: 550, emoji: 'halo_library', name: 'Halo Library' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await run();
  assert.ok(searches.length && searches.every((s) => s.tags.startsWith('halo ') && s.only === 'id,uploader_id,tag_string'), JSON.stringify(searches[0]));
  const [badge] = await profileBadges(500);
  assert.deepEqual([badge.count, badge.total, badge.tier], [550, 550, 'top1'], '-solo and is:sfw leave out the other uploader');
});

test('a maker who does not have the posts: the badge is rejected with the numbers, and the slot is free again', async () => {
  const a = await login(500);
  add(12, 600, 'blue_archive project_moon');
  assert.equal((await make(a, { count: 100 })).data.error, 'not_eligible');
  assert.equal((await make(a, { count: 9000 })).data.error, 'bad_count');
  assert.equal((await make(a, { emoji: 'halo' })).data.error, 'name_is_tag');
  posts = posts.filter((p) => !(p.uploader_id === 500 && p.id > 300));
  assert.equal((await make(a)).status, 200);
  assert.equal((await make(a, { query: 'blue_archive halo' })).data.error, 'name_taken');
  assert.equal((await make(a, { emoji: 'other_name' })).data.error, 'exists');
  await run('rejected');
  const mine = (await a.post('/api/adv-badges/mine')).data.badges;
  assert.match(mine[0].note, /found 300 of your uploads/);
  assert.equal(rows('SELECT * FROM tag_badges').length, 0);
  assert.equal(rows('SELECT * FROM tag_census').length, 0);
  assert.equal((await a.post('/api/adv-badges/delete', { key: mine[0].key })).status, 200);
});

test('at most 5 per person, a passkey is needed, and the admin can rename or delete one', async () => {
  const a = await login(500);
  assert.equal((await makeClient(env).call('POST', '/api/adv-badges/create', { user_id: 500 })).status, 401);
  const queries = ['blue_archive project_moon', 'blue_archive halo', 'project_moon halo', 'project_moon is:sfw', 'blue_archive is:sfw', 'halo is:sfw'];
  const results = [];
  for (const [i, query] of queries.entries()) results.push((await make(a, { query, emoji: 'name_' + i })).data.error || 'ok');
  assert.deepEqual(results, ['ok', 'ok', 'ok', 'ok', 'ok', 'adv_limit']);
  const save = await ad.admin('PUT', 'tag-badges/adv%3A1', { name: 'Renamed', category: 'advanced' });
  assert.deepEqual([save.data.badge.name, save.data.badge.category], ['Renamed', 'advanced'], JSON.stringify(save.data));
  assert.equal((await ad.admin('DELETE', 'tag-badges/adv%3A1')).status, 200);
  assert.equal(rows('SELECT * FROM adv_badges').length, 4);
  assert.equal(rows("SELECT * FROM tag_census WHERE tag = 'adv:1'").length, 0);
});

test('a backup keeps advanced badges and they are counted again after a restore', async () => {
  const a = await login(500);
  await make(a);
  await run();
  const { backup } = await decodeBackupText(JSON.stringify(await buildBackup(env, {})));
  const fresh = makeEnv();
  await makeClient(fresh).call('GET', '/api/tag-badges');
  await restoreBackup(fresh, backup, 'replace');
  const got = (q) => fresh.PROFILES_DB.raw.prepare(q).all();
  assert.deepEqual(got('SELECT key, terms, emoji, state FROM adv_badges').map((r) => ({ ...r })), [{ key: 'adv:1', terms: 'blue_archive project_moon', emoji: 'kivotos_library', state: 'live' }]);
  assert.equal(got("SELECT category FROM tag_badges WHERE tag = 'adv:1'")[0].category, 'advanced');
  assert.equal(got("SELECT COUNT(*) AS n FROM tag_holders WHERE tag = 'adv:1'")[0].n, 1);
  assert.equal(got("SELECT state FROM tag_census WHERE tag = 'adv:1'")[0].state, 'queued');
});
