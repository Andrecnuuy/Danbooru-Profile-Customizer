// What version 1.7.0 added (Batch 5/8): tag badges (scan, claim, name, show with tier effects, re-check) and the Badge Requests (BUR) window.
// Brought up to the 2.2.0 rules: a badge needs the top 10 or the top 5% / 1% of the uploaders (proven by the uploader report); the old "1% of the posts" tier is gone.
// Danbooru's related-tag and uploader-report answers are made up by the harness (the live site could not be reached while this was written).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { setup, tick, until } from './harness.mjs';

const md5 = (n) => n.toString(16).padStart(2, '0').repeat(16);
const cdn = (variant, hex, ext) => `https://cdn.donmai.us/${variant}/${hex.slice(0, 2)}/${hex.slice(2, 4)}/${hex}.${ext}`;
const ICON_A = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
const ICON_B = 'https://cdn.donmai.us/original/cc/dd/ccddeeff001122334455667788990011.png';
const ICON_C = 'https://cdn.donmai.us/original/ee/ff/eeff00112233445566778899aabbccdd.png';
const small = (u) => u.replace('/original/', '/180x180/').replace(/\.png$/, '.jpg'); // the copy a badge picture is loaded as (2.7.0)

const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const own = { currentUserId: 600, currentUserName: 'big_contributor' };
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const posts = (h, path) => h.log.server.filter((r) => r.method === 'POST' && r.path === path);
const serverProfile = async (h, id) => (await makeClient(h.env).call('GET', '/api/profile/' + id)).data;
const settle = async (cond, what, n = 100) => { for (let i = 0; i < n; i += 1) { if (await cond()) return; await tick(15); } throw new Error('timed out waiting for ' + what); };
const modalBtn = (h, text) => byText(h.doc, '.dpc-modal button', text);

// Danbooru's statistics table (the medals need none of it, but the page has one)
const ROWS = { Uploads: '<a href="/posts?tags=user:big_contributor">600</a>' };

/** What Danbooru knows about the tags in the tests. user:big_contributor TAG = the uploads, TAG = the posts of the tag. */
const COUNTS = {
  'user:big_contributor': 20000,
  'user:big_contributor blue_archive': 1340, blue_archive: 100000,
  'user:big_contributor genshin_impact': 3000, genshin_impact: 400000,
  'user:big_contributor rare_series': 900, rare_series: 5000,
  'user:big_contributor hatsune_miku': 2500, hatsune_miku: 200000,
  'user:big_contributor big_tag': 1500, big_tag: 300000,
  'user:big_contributor some_artist': 1200, some_artist: 9000,
  'user:big_contributor small_one': 1100, small_one: 90000,
};
const rep = (id, name, mine, size = 21) => {
  // a whole report of `size` uploaders, most uploads first; the person sits at the place given (0 = not in it). Danbooru answers the first rows of it.
  const rows = Array.from({ length: mine ? size : size + 1 }, (_, i) => ({ id: 9000 + i, name: 'uploader_' + i, count: 6000 - (i + 1) * 10 }));
  if (mine) rows[mine - 1] = { id, name, count: 6000 - mine * 10 };
  return rows;
};
const REPORTS = {
  blue_archive: rep(600, 'big_contributor', 15, 300), // place 15 of 300 uploaders: top 5% (15 x 20 = 300)
  genshin_impact: rep(600, 'big_contributor', 2),
  hatsune_miku: rep(600, 'big_contributor', 1),
  big_tag: rep(600, 'big_contributor', 0, 400).map((r, i) => ({ ...r, count: 9000 - i * 5 })), // 400 uploaders, all above the person: place 401 or worse
  some_artist: rep(600, 'big_contributor', 4),
  small_one: rep(600, 'big_contributor', 6),
};
// what the bot's census knows: place 15 of 300 uploaders is the top 5% (15 x 20 = 300)
const CENSUS = { blue_archive: { count: 1340, rank: 15, of: 300, total: 100000 } };
const RELATED = { copyright: ['blue_archive', 'genshin_impact', 'rare_series', 'big_tag'], character: ['hatsune_miku'], artist: [], general: [], meta: [] };
const TAGS = { some_artist: { category: 1, posts: 9000 }, blue_archive: { category: 3, posts: 100000 }, small_one: { category: 0, posts: 90000 } };

const page = (opts = {}) => setup({ userId: 600, name: 'big_contributor', ...own, profile: { bio: 'hi' }, rememberKey: true, statRows: ROWS, joined: '2014-01-01', counts: COUNTS, related: RELATED, reports: REPORTS, tagInfo: TAGS, census: CENSUS, fastPace: true, ...opts });

/** Claims badges on the server for user 600 before the page opens: [{ tag, category, name, icon, count, total, rank, tier }]. */
const seeded = (list, extra = {}) => ({
  before: async ({ env, key }) => {
    const c = makeClient(env);
    for (const b of list) {
      const r = await c.call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: key, rank: null, total: null, ...b });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    }
    if (extra.before) await extra.before({ env, key });
  },
});
const TOP1 = { tag: 'hatsune_miku', category: 'character', name: 'Miku', icon: ICON_A, count: 2500, total: 200000, rank: 1, tier: 'top1' };
const TOP3 = { tag: 'genshin_impact', category: 'copyright', name: 'Genshin', icon: ICON_B, count: 3000, total: 400000, rank: 2, tier: 'top3' };
const TOP10 = { tag: 'fate_grand_order', category: 'copyright', name: 'FGO', icon: ICON_C, count: 4000, total: 900000, rank: 7, tier: 'top10' };
const TOP5PCT = { tag: 'blue_archive', category: 'copyright', name: 'Blue Archive', icon: ICON_A, count: 1340, total: 100000, rank: 15, uploaders: 300, tier: 'top5pct' };
const TOP1PCT = { tag: 'genshin_impact', category: 'copyright', name: 'Genshin', icon: ICON_B, count: 2000, total: 500000, rank: 12, uploaders: 1200, tier: 'top1pct' };
const ARTIST = { tag: 'some_artist', category: 'artist', name: 'Artist fan', icon: ICON_C, count: 1200, total: 9000, rank: 4, tier: 'top10' };
/** A badge from before 2.2.0 (the "1% of the posts" tier): the Worker no longer takes such claims, but the ones that exist stay until the owner's script checks them again. */
const legacy = (tag, count, total) => async ({ env }) => {
  env.PROFILES_DB.raw.prepare("UPDATE tag_holders SET tier = 'share', rank = NULL, uploaders = NULL, count = ?, total = ? WHERE user_id = 600 AND tag = ?").run(count, total, tag);
};

const tagBadges = (h) => [...h.doc.querySelectorAll('.dpc-badges .dpc-tbadge')];
const sections = (h) => [...h.doc.querySelectorAll('.dpc-badges .dpc-tsec')].map((s) => s.querySelector('.dpc-bt').textContent.replace(/\s*\(\d+\)$/, ''));
const tipOf = (b) => b.querySelector('.dpc-tip span').textContent; // how the badge was earned (the other lines are the share of the tag and the flavor text)
const tipLines = (b) => [...b.querySelectorAll('.dpc-tip span')].map((n) => n.textContent);
const nameOf = (b) => b.querySelector('.dpc-tip strong').textContent;

const openCustomize = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content');
  await until(() => modal.querySelector('textarea'), 'editor');
  return modal;
};
const setValue = (input, value) => { input.value = value; input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true })); input.dispatchEvent(new input.ownerDocument.defaultView.Event('change', { bubbles: true })); };
const tbRows = (modal) => [...modal.querySelectorAll('.dpc-tb-row')];
const scan = async (h, modal) => {
  byText(modal, 'button', 'Scan my uploads').click();
  await until(() => /qualify|No new tag badges/.test(modal.querySelector('.dpc-tb .dpc-status').textContent), 'scan result');
  return modal.querySelector('.dpc-tb .dpc-status').textContent;
};

// ------------------------------------------------------------------ showing badges

test('tag badges sit below the medals, split into Copyright, Character and Other sections', async () => {
  const h = await page(seeded([TOP5PCT, TOP3, TOP1, ARTIST]));
  await layout(h);
  await until(() => tagBadges(h).length === 4, 'tag badges');
  assert.deepEqual(sections(h), ['Artist badges', 'Copyright badges', 'Character badges']); // one section per category (general and meta only appear when somebody holds one)
  const box = h.doc.querySelector('.dpc-badges');
  const order = [...box.querySelectorAll('.dpc-bt')].map((n) => n.textContent.replace(/\s*\(\d+\)$/, ''));
  assert.ok(order.indexOf('Achievement medals') < order.indexOf('Copyright badges'), 'below the medals');
  assert.ok(order.indexOf('Artist badges') < order.indexOf('Copyright badges'), 'the sections follow the order of the categories');
  assert.ok(order.indexOf('Copyright badges') < order.indexOf('Character badges'));
  assert.ok(order.indexOf('Character badges') < order.indexOf('Feedback badges') || !order.includes('Feedback badges'));
  const names = (n) => [...h.doc.querySelectorAll(`.dpc-tsec:nth-of-type(${n}) .dpc-tbadge`)];
  assert.equal(h.doc.querySelectorAll('.dpc-tsec')[1].querySelectorAll('.dpc-tbadge').length, 2);
  assert.deepEqual([...h.doc.querySelectorAll('.dpc-tsec')[1].querySelectorAll('.dpc-tbadge')].map(nameOf), ['Genshin', 'Blue Archive'], 'the strongest first (top 3 before top 5%), alphabetical among equals');
  void names;
  assert.equal(h.doc.querySelector('.dpc-tbadge img').getAttribute('src'), small(ICON_C), 'the first one is the artist badge (2.7.0: as a small copy)');
});

test('the hover box says how the badge was earned: top 1%, top 5%, top 10, top 3 or top 1, and how much of the tag the person made', async () => {
  const h = await page(seeded([TOP5PCT, TOP10, TOP3, TOP1]));
  await until(() => tagBadges(h).length === 4, 'tag badges');
  const by = (name) => tagBadges(h).find((b) => nameOf(b) === name);
  assert.equal(tipOf(by('Blue Archive')), 'Top 5% uploader of blue_archive, ranked 15 out of 300+ uploaders (1,340 uploads of 100,000 posts)');
  assert.equal(tipOf(by('FGO')), 'Top 10 uploader of fate_grand_order (4,000 uploads of 900,000 posts)');
  assert.equal(tipOf(by('Genshin')), 'Top 3 uploader of genshin_impact (3,000 uploads of 400,000 posts)');
  assert.equal(tipOf(by('Miku')), 'Top 1 uploader of hatsune_miku (2,500 uploads of 200,000 posts)');
  assert.deepEqual(tipLines(by('Blue Archive')).slice(1), ['Contributed 1.3% of the posts']);
  assert.match(by('Miku').getAttribute('aria-label'), /^Miku: Top 1 uploader/);
  const h2 = await page(seeded([TOP1PCT]));
  await until(() => tagBadges(h2).length === 1, 'tag badge');
  assert.match(tipOf(tagBadges(h2)[0]), /^Top 1% uploader of genshin_impact, ranked 12 out of 1,200\+ uploaders/);
});

test('effects: top 10 shines, top 3 shines with a silver glow, top 1 shines with a gold glow, a top 5% / top 1% by percentage has none', async () => {
  const h = await page(seeded([TOP5PCT, TOP10, TOP3, TOP1]));
  await until(() => tagBadges(h).length === 4, 'tag badges');
  const face = (name) => tagBadges(h).find((b) => nameOf(b) === name).querySelector('.dpc-medal-face');
  assert.ok(!face('Blue Archive').classList.contains('dpc-shine'), 'top 5%: no shine');
  for (const name of ['FGO', 'Genshin', 'Miku']) assert.ok(face(name).classList.contains('dpc-shine'), name + ' shines');
  const cls = (name) => tagBadges(h).find((b) => nameOf(b) === name).className;
  assert.ok(!/dpc-tier-top3|dpc-tier-top1\b/.test(cls('FGO')), 'top 10 has no ring');
  assert.match(cls('Genshin'), /dpc-tier-top3/);
  assert.match(cls('Miku'), /dpc-tier-top1/);
  const css = h.doc.getElementById('dpc-style').textContent;
  assert.match(css, /\.dpc-tier-top3 \.dpc-medal-face img \{ filter: drop-shadow\([^}]*#cfd5df/);
  assert.match(css, /\.dpc-tier-top1 \.dpc-medal-face img \{ filter: drop-shadow\([^}]*#ffd34d/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.dpc-shine::after \{ animation: none/, 'the shine respects reduced motion');
});

test('another person\'s page shows their tag badges too, and the setting can hide all badges', async () => {
  const visitor = await setup({ userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member', profile: { bio: 'hi' }, statRows: ROWS, ...seeded([TOP3]) });
  await until(() => tagBadges(visitor).length === 1, 'tag badge');
  assert.equal(nameOf(tagBadges(visitor)[0]), 'Genshin');
  const hidden = await page({ settings: { showBadges: false }, ...seeded([TOP3]) });
  await layout(hidden);
  await tick(150);
  assert.equal(tagBadges(hidden).length, 0);
});

test('nobody has tag badges: no tag sections at all', async () => {
  const h = await page();
  await layout(h);
  await tick(150);
  assert.equal(h.doc.querySelectorAll('.dpc-tsec').length, 0);
});

test('a person without a profile still shows their tag badges (the empty layout)', async () => {
  const h = await setup({ userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member', statRows: ROWS,
    before: async ({ env, danbooru }) => {
      const c = makeClient(env);
      await c.call('POST', '/api/passkey/request', { user_id: 600 });
      const r = await c.call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: danbooru.lastPasskey(), ...TOP1 });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    } });
  await until(() => tagBadges(h).length === 1, 'tag badge');
  assert.equal(nameOf(tagBadges(h)[0]), 'Miku');
});

// ------------------------------------------------------------------ the editor: scan and claim

test('the editor has a Tag badges section with a scan button', async () => {
  const h = await page();
  const modal = await openCustomize(h);
  assert.ok(byText(modal, 'h3', 'Tag badges'));
  assert.ok(byText(modal, 'button', 'Scan my uploads'));
  assert.match(modal.textContent, /copyright 1,000, character 150.*and the top 5% of its uploaders \(or a rank in the top 10/);
  assert.match(modal.textContent, /Over 33% of a small tag earns an honorary badge/);
  assert.match(modal.textContent, /No tag badges yet/);
});

test('scanning finds the tags that qualify: by place (top 1, top 3, top 5%), and not the others', async () => {
  const h = await page();
  const modal = await openCustomize(h);
  const text = await scan(h, modal);
  assert.match(text, /You qualify for 3 new tag badges/);
  const rows = tbRows(modal);
  assert.deepEqual(rows.map((r) => r.querySelector('strong').textContent).sort(), ['blue_archive', 'genshin_impact', 'hatsune_miku']);
  // not found: rare_series (900 uploads, a copyright badge needs 1000), big_tag (1500 uploads but 400 uploaders are far ahead: nowhere near the top 5%)
  assert.ok(!modal.textContent.includes('rare_series'));
  assert.ok(!modal.textContent.includes('big_tag'));
  assert.match(byText(modal, '.dpc-tb-row', 'genshin_impact').textContent, /Top 3 uploader of genshin_impact \(3,000 uploads of 400,000 posts\)/);
  assert.match(byText(modal, '.dpc-tb-row', 'hatsune_miku').textContent, /Top 1 uploader/);
  assert.match(byText(modal, '.dpc-tb-row', 'blue_archive').textContent, /Top 5% uploader of blue_archive, ranked 15 out of 300\+ uploaders/);
  // the engine counted the person's uploads of every candidate, and read the report only for the ones with 1000+
  const asked = h.log.danbooru.map((d) => decodeURIComponent(d.url));
  assert.ok(asked.some((u) => u.includes('/related_tag.json') && u.includes('user:big_contributor') && u.includes('category%5D=3') === false));
  assert.ok(!asked.some((u) => u.includes('/reports/posts') && u.includes('rare_series')), 'no report for a tag under 1000 uploads');
  assert.ok(asked.some((u) => u.includes('/reports/posts') && u.includes('search[group]=uploader') && u.includes('search[group_limit]=100') && u.includes('search[tags]=genshin_impact') && u.includes('search[from]=2005-05-24')));
  // 2.2.1: place 15 comes from the server's census ranking (the bot counted every uploader: 300), no longer from a longer report.
  // 2.3.0: a place in the top 15 is looked up once more in the live report (the same place here: nothing changes)
  assert.equal(asked.filter((u) => u.includes('/reports/posts') && u.includes('search[tags]=blue_archive')).length, 1, 'the top 15 place is double-checked once in the report');
  assert.ok(h.log.server.some((r) => r.method === 'GET' && r.path === '/api/tag-census' && /tags=blue_archive/.test(decodeURIComponent(r.search)) && /counts=blue_archive:1340/.test(decodeURIComponent(r.search)) && /uid=600/.test(r.search)), 'the script asked the server for the place of 1,340 posts, with whose number it is');
  assert.ok(h.log.server.some((r) => r.method === 'POST' && r.path === '/api/tag-census/want' && r.body.tags.includes('genshin_impact')), 'a tag the bot has not counted yet is put in its queue');
});

test('a tag nobody has a badge for yet: the first holder names it and picks the icon', async () => {
  const h = await page();
  const modal = await openCustomize(h);
  await scan(h, modal);
  const row = byText(modal, '.dpc-tb-row', 'hatsune_miku');
  assert.match(row.textContent, /Nobody has a badge for hatsune_miku yet. You are the first/);
  const [nameInput, iconInput] = row.querySelectorAll('input');
  // empty name: nothing is sent
  const before = posts(h, '/api/tag-badge/claim').length;
  byText(row, 'button', 'Create badge and claim').click();
  await tick(50);
  assert.match(row.textContent, /Give the badge a name/);
  setValue(nameInput, 'Our Miku');
  setValue(iconInput, 'https://evil.example/miku.png');
  byText(row, 'button', 'Create badge and claim').click();
  await until(() => /must be an image link on donmai\.us/.test(row.textContent), 'icon complaint');
  assert.equal(posts(h, '/api/tag-badge/claim').length, before, 'a bad icon is not sent');
  setValue(iconInput, ICON_A);
  await until(() => row.querySelector('.dpc-tb-preview img'), 'icon preview');
  byText(row, 'button', 'Create badge and claim').click();
  await until(() => /You now have the "Our Miku" badge/.test(modal.textContent), 'claimed');
  assert.match(modal.textContent, /you named it/);
  const sent = posts(h, '/api/tag-badge/claim').at(-1).body;
  assert.equal(sent.tag, 'hatsune_miku');
  assert.equal(sent.category, 'character');
  assert.equal(sent.tier, 'top1');
  assert.equal(sent.rank, 1);
  assert.equal(sent.count, 2500);
  assert.equal(sent.total, 200000);
  assert.equal(sent.name, 'Our Miku');
  assert.equal(sent.icon, ICON_A);
  const saved = (await serverProfile(h, 600)).tag_badges;
  assert.deepEqual(saved.map((b) => [b.tag, b.name, b.tier]), [['hatsune_miku', 'Our Miku', 'top1']]);
  // it moved to "Your tag badges"
  assert.ok(byText(modal, '.dpc-tb-head', 'Your tag badges'));
  assert.match(byText(modal, '.dpc-tb-row', 'Our Miku').textContent, /Remove/);
});

test('the icon can be a post: post #35 gives a small version of its picture', async () => {
  const h = await page();
  const modal = await openCustomize(h);
  await scan(h, modal);
  const row = byText(modal, '.dpc-tb-row', 'hatsune_miku');
  const [nameInput, iconInput] = row.querySelectorAll('input');
  setValue(nameInput, 'Miku');
  setValue(iconInput, 'post #35');
  await until(() => row.querySelector('.dpc-tb-preview img'), 'preview');
  assert.equal(row.querySelector('.dpc-tb-preview img').getAttribute('src'), cdn('180x180', md5(35), 'jpg')); // shown small (2.7.0)
  byText(row, 'button', 'Create badge and claim').click();
  await until(() => /You now have/.test(modal.textContent), 'claimed');
  assert.equal(posts(h, '/api/tag-badge/claim').at(-1).body.icon, cdn('360x360', md5(35), 'jpg'));
  // a video is not an icon
  const h2 = await page();
  const m2 = await openCustomize(h2);
  await scan(h2, m2);
  const r2 = byText(m2, '.dpc-tb-row', 'hatsune_miku');
  const inputs = r2.querySelectorAll('input');
  setValue(inputs[0], 'Miku');
  setValue(inputs[1], 'post #36');
  await until(() => /is a \.mp4 file, an icon must be an image/.test(r2.textContent), 'video refused');
});

test('a badge that already exists: claim it with one click and keep its name', async () => {
  let other;
  const h = await page({
    before: async ({ env, danbooru }) => {
      const c = makeClient(env);
      await c.call('POST', '/api/passkey/request', { user_id: 500 });
      other = danbooru.lastPasskey();
      const r = await c.call('POST', '/api/tag-badge/claim', { user_id: 500, passkey: other, ...TOP3, name: 'Genshin (named by 500)', rank: 9, tier: 'top10' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    },
  });
  const modal = await openCustomize(h);
  await scan(h, modal);
  const row = byText(modal, '.dpc-tb-row', 'Genshin (named by 500)');
  assert.ok(row, 'shown under the name the first holder chose');
  assert.equal(row.querySelector('img').getAttribute('src'), small(ICON_B));
  assert.match(row.textContent, /genshin_impact/);
  assert.ok(!row.querySelector('input'), 'no naming form');
  byText(row, 'button', 'Claim this badge').click();
  await until(() => /You now have the "Genshin \(named by 500\)" badge/.test(modal.textContent), 'claimed');
  assert.ok(!/you named it/.test(modal.textContent));
  const saved = (await serverProfile(h, 600)).tag_badges.find((b) => b.tag === 'genshin_impact');
  assert.equal(saved.name, 'Genshin (named by 500)');
  assert.equal(saved.tier, 'top3');
  assert.equal(saved.rank, 2);
});

test('manual tags: an artist tag that qualifies, one that does not, one that does not exist', async () => {
  const h = await page();
  const modal = await openCustomize(h);
  const input = modal.querySelector('.dpc-tb-manual input');
  const check = () => byText(modal, 'button', 'Check this tag').click();
  const status = () => modal.querySelector('.dpc-tb .dpc-status').textContent;

  setValue(input, 'no_such_tag');
  check();
  await until(() => /Danbooru has no tag called no_such_tag/.test(status()), 'no such tag');

  setValue(input, 'Small One'); // typed with spaces and capitals: cleaned to small_one
  check();
  await until(() => /small_one: 1100 uploads of 90000 posts \(1\.2%\)|You qualify for small_one/.test(status()), 'small_one');
  // 1100 of 90000 = 1.2% => qualifies by share, as a general tag
  assert.match(status(), /You qualify for small_one/);

  setValue(input, 'some_artist');
  check();
  await until(() => byText(modal, '.dpc-tb-row', 'some_artist'), 'artist row');
  const row = byText(modal, '.dpc-tb-row', 'some_artist');
  assert.match(row.textContent, /Artist/);
  const [nameInput, iconInput] = row.querySelectorAll('input');
  setValue(nameInput, 'Artist fan');
  setValue(iconInput, ICON_C);
  byText(row, 'button', 'Create badge and claim').click();
  await until(() => /You now have the "Artist fan" badge/.test(modal.textContent), 'claimed');
  assert.equal(posts(h, '/api/tag-badge/claim').at(-1).body.category, 'artist');
  const asked = h.log.danbooru.map((d) => decodeURIComponent(d.url));
  assert.ok(!asked.some((u) => u.includes('/related_tag.json') && u.includes('some_artist')), 'manual tags are checked, never scanned for');

  setValue(input, 'blue_archive'); // qualifies, but the scan below proves artist/general/meta tags are never part of it
  check();
  await until(() => byText(modal, '.dpc-tb-row', 'blue_archive'), 'blue archive row');
});

test('a manual tag that does not qualify says why', async () => {
  const h = await page({ counts: { ...COUNTS, 'user:big_contributor rare_series': 640 }, tagInfo: { ...TAGS, rare_series: { category: 3, posts: 5000 }, big_tag: { category: 3, posts: 300000 } } });
  const modal = await openCustomize(h);
  const input = modal.querySelector('.dpc-tb-manual input');
  setValue(input, 'rare_series');
  byText(modal, 'button', 'Check this tag').click();
  await until(() => /rare_series: 640 uploads of 5,000 posts\. A normal copyright badge needs 1,000, and an honorary one needs more than 33% of the tag/.test(modal.textContent), 'reason');
  setValue(input, 'big_tag');
  byText(modal, 'button', 'Check this tag').click();
  await until(() => /big_tag: 1,500 uploads of 300,000 posts\. A badge needs the top 10 or the top 5% of the uploaders of the tag/.test(modal.textContent), 'place reason');
});

test('remove a badge in the editor: it is released on the server', async () => {
  const h = await page(seeded([TOP1, TOP5PCT]));
  const modal = await openCustomize(h);
  assert.equal(tbRows(modal).length, 2, 'the held badges are listed');
  byText(byText(modal, '.dpc-tb-row', 'Miku'), 'button', 'Remove').click();
  await until(() => posts(h, '/api/tag-badge/release').length === 1, 'the release call');
  await settle(async () => (await serverProfile(h, 600)).tag_badges.length === 1, 'released on the server');
  assert.deepEqual((await serverProfile(h, 600)).tag_badges.map((b) => b.tag), ['blue_archive']);
  assert.ok(!modal.textContent.includes('Top 1 uploader of hatsune_miku'), 'gone from the window');
});

test('scanning again brings a held badge up to date quietly (a new tier)', async () => {
  const h = await page(seeded([TOP1], { before: legacy('hatsune_miku', 1100, 50000) }));
  const modal = await openCustomize(h);
  await scan(h, modal);
  const saved = (await serverProfile(h, 600)).tag_badges.find((b) => b.tag === 'hatsune_miku');
  assert.equal(saved.tier, 'top1');
  assert.equal(saved.count, 2500);
  assert.equal(saved.name, 'Miku', 'the badge keeps its name');
  const row = byText(modal, '.dpc-tb-row', 'hatsune_miku');
  assert.ok(byText(row, 'button', 'Remove'), 'it stays under "Your tag badges"');
  assert.ok(!byText(row, 'button', 'Claim') && !byText(row, 'button', 'Create'), 'it is not offered as a new badge');
});

// ------------------------------------------------------------------ what Danbooru does not answer

test('the uploader report is read from the page when the .json address does not answer', async () => {
  const h = await page({ reportMode: 'html' });
  const modal = await openCustomize(h);
  await scan(h, modal);
  assert.match(byText(modal, '.dpc-tb-row', 'genshin_impact').textContent, /Top 3 uploader/);
  assert.match(byText(modal, '.dpc-tb-row', 'hatsune_miku').textContent, /Top 1 uploader/);
});

test('without any report nothing can be proven: nobody gets a badge, and the tags that need the report are told apart from refused ones', async () => {
  const h = await page({ reportMode: 'none', census: {} });
  const modal = await openCustomize(h);
  const text = await scan(h, modal);
  // no "1% of the posts" shortcut any more: without the uploader report (and no census ranking) the place is unknown, so nothing is given (and nothing would be taken away)
  assert.equal(tbRows(modal).length, 0);
  assert.match(text, /No new tag badges/);
  assert.match(text, /4 tags \(.*\) could not be verified yet: the number of uploaders of these tags is not known .*so the top 5% cannot be proven\. Nothing was given or taken away for them/);
  assert.equal(posts(h, '/api/tag-badge/claim').length, 0);
});

test('related tags that Danbooru does not answer: the scan says so instead of claiming nothing exists', async () => {
  const h = await page({ related: () => null });
  const modal = await openCustomize(h);
  const text = await scan(h, modal);
  assert.match(text, /Danbooru did not list any tags to check right now/);
  assert.match(text, /Part of the tag list could not be read/);
});

test('an old Worker (no tag badge routes): the page and the editor still work, and the scan says what is wrong', async () => {
  const h = await page({ oldServer: true });
  await layout(h);
  const modal = await openCustomize(h);
  byText(modal, 'button', 'Scan my uploads').click();
  await until(() => /Could not ask the server|server answered with an error/.test(modal.querySelector('.dpc-tb .dpc-status').textContent), 'old server message');
  assert.equal(tagBadges(h).length, 0);
});

// ------------------------------------------------------------------ keeping badges up to date

test('own page: the held badges are checked again; a better tier is saved and shown', async () => {
  const h = await page(seeded([TOP1], { before: legacy('hatsune_miku', 1100, 50000) }));
  await until(() => posts(h, '/api/tag-badge/claim').length >= 1, 'the re-check claim');
  await until(() => tagBadges(h)[0] && tagBadges(h)[0].classList.contains('dpc-tier-top1'), 're-drawn as top 1');
  assert.ok(tagBadges(h)[0].querySelector('.dpc-shine'));
  assert.equal((await serverProfile(h, 600)).tag_badges[0].tier, 'top1');
  assert.ok(Number(h.store.get('tagCheck.600')) > 0, 'a finished check is remembered');
});

test('own page: when a full check says the person no longer qualifies, the badge goes (and the page redraws)', async () => {
  const h = await page({ counts: { ...COUNTS, 'user:big_contributor hatsune_miku': 60 }, ...seeded([TOP1, TOP5PCT]) });
  await until(() => posts(h, '/api/tag-badge/release').length === 1, 'release');
  assert.equal(posts(h, '/api/tag-badge/release')[0].body.tag, 'hatsune_miku');
  await until(() => tagBadges(h).length === 1, 'redrawn without it');
  assert.equal(nameOf(tagBadges(h)[0]), 'Blue Archive');
  assert.deepEqual((await serverProfile(h, 600)).tag_badges.map((b) => b.tag), ['blue_archive']);
});

test('own page: a check that could not finish never takes a badge away, and waits half an hour before trying again', async () => {
  // Danbooru does not answer the count for the tag (a rate limit, say)
  const counts = { ...COUNTS };
  delete counts['user:big_contributor hatsune_miku'];
  const h = await page({ counts, ...seeded([TOP1]) });
  await layout(h);
  await until(() => h.log.danbooru.some((d) => decodeURIComponent(d.url).includes('user:big_contributor hatsune_miku')), 'the check ran');
  await tick(150);
  assert.equal(posts(h, '/api/tag-badge/release').length, 0);
  assert.equal(tagBadges(h).length, 1);
  assert.equal((await serverProfile(h, 600)).tag_badges.length, 1);
  assert.ok(!h.store.get('tagCheck.600'), 'not marked as checked');
  assert.ok(Number(h.store.get('tagTry.600')) > 0, 'the failed try is remembered');
  // a second page load right away does not try again
  const asked = h.log.danbooru.length;
  const again = await page({ counts, storage: { 'tagTry.600': Math.floor(Date.now() / 1000) }, ...seeded([TOP1]) });
  await layout(again);
  await tick(200);
  assert.ok(!again.log.danbooru.some((d) => decodeURIComponent(d.url).includes('user:big_contributor hatsune_miku')));
  void asked;
});

test('own page: a report that cannot be read and a share under 1% is "undecided": the badge stays', async () => {
  const h = await page({ reportMode: 'none', ...seeded([{ ...TOP3, tier: 'top3' }]) });
  await layout(h);
  await until(() => h.log.danbooru.some((d) => /reports\/posts/.test(d.url)), 'the report was tried');
  await tick(200);
  assert.equal(posts(h, '/api/tag-badge/release').length, 0);
  assert.equal(tagBadges(h).length, 1);
});

test('a fresh check (less than 12 hours old) is not repeated, and other people\'s pages are never checked', async () => {
  const now = Math.floor(Date.now() / 1000);
  const fresh = await page({ storage: { 'tagCheck.600': now }, ...seeded([TOP1]) });
  await layout(fresh);
  await tick(200);
  assert.ok(!fresh.log.danbooru.some((d) => decodeURIComponent(d.url).includes('user:big_contributor hatsune_miku')));
  const visitor = await setup({ userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member', profile: { bio: 'hi' }, statRows: ROWS, counts: COUNTS, reports: REPORTS, census: CENSUS, fastPace: true, ...seeded([TOP1]) });
  await layout(visitor);
  await tick(200);
  assert.ok(!visitor.log.danbooru.some((d) => /counts\/posts|reports\/posts/.test(d.url) && decodeURIComponent(d.url).includes('hatsune_miku')), 'a visitor\'s script reads nothing about the badges');
  // a check older than 12 hours runs again
  const old = await page({ storage: { 'tagCheck.600': now - 13 * 3600 }, ...seeded([TOP1]) });
  await until(() => old.log.danbooru.some((d) => decodeURIComponent(d.url).includes('user:big_contributor hatsune_miku')), 'old check repeated');
});

// ------------------------------------------------------------------ the Badge Requests window

const openBur = async (h) => {
  byText(h.doc, '.dpc-nav', 'Badge Requests').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'badge requests window');
  await until(() => !/Loading/.test(modal.querySelector('.dpc-bur-content').textContent), 'content');
  return modal;
};
const burPage = (list, opts = {}) => page({ path: '/posts', ...seeded(list), ...opts });

test('the Badge Requests button sits in the "Profile Customizer" group next to Customize Profile and Customizer setting', async () => {
  const h = await burPage([]);
  const items = [...h.doc.querySelectorAll('#main-menu > *')];
  assert.equal(items[5].textContent.trim(), 'Profile Customizer', 'the group button');
  assert.deepEqual([...h.doc.querySelectorAll('#dpc-nav-row a')].map((a) => a.textContent.trim()).slice(0, 3), ['Customize Profile', 'Customizer setting', 'Badge Requests']);
});

test('View: every badge with its icon, name, tag and holders, alphabetical, searchable', async () => {
  const h = await burPage([TOP1, TOP3, TOP5PCT, ARTIST]);
  const modal = await openBur(h);
  const names = () => [...modal.querySelectorAll('.dpc-bur-item .dpc-bur-side strong')].map((n) => n.textContent);
  assert.deepEqual(names(), ['Artist fan', 'Blue Archive', 'Genshin', 'Miku']);
  const row = byText(modal, '.dpc-bur-item', 'Miku');
  assert.equal(row.querySelector('img').getAttribute('src'), small(ICON_A));
  assert.match(row.textContent, /hatsune_miku/);
  assert.match(row.textContent, /Character · 1 holder/);
  const search = modal.querySelector('.dpc-bur-search');
  setValue(search, 'genshin');
  assert.deepEqual(names(), ['Genshin']);
  setValue(search, 'hatsune');
  assert.deepEqual(names(), ['Miku'], 'also by tag');
  setValue(search, 'zzz');
  assert.match(modal.textContent, /No badge matches that/);
});

test('View: no badges yet', async () => {
  const h = await burPage([]);
  const modal = await openBur(h);
  assert.match(modal.textContent, /There are no tag badges yet/);
});

test('request a change: new name and icon go to the server with the badge before and after', async () => {
  const h = await burPage([TOP1]);
  const modal = await openBur(h);
  const row = byText(modal, '.dpc-bur-item', 'Miku');
  byText(row, 'button', 'Request change').click();
  const form = row.querySelector('.dpc-bur-form');
  assert.ok(!form.hidden);
  const [nameInput, iconInput] = form.querySelectorAll('input');
  assert.equal(nameInput.value, 'Miku', 'the current name is the starting point');
  // nothing changed: refused before anything is sent
  byText(form, 'button', 'Send request').click();
  await tick(50);
  assert.match(form.textContent, /Change the name, the icon or the flavor text first/);
  assert.equal(posts(h, '/api/bur/request').length, 0);
  setValue(nameInput, 'Hatsune Miku');
  setValue(iconInput, ICON_B);
  byText(form, 'button', 'Send request').click();
  await until(() => /Sent\. Voting runs for 3 days/.test(form.textContent), 'sent');
  const sent = posts(h, '/api/bur/request')[0].body;
  assert.deepEqual([sent.tag, sent.name, sent.icon], ['hatsune_miku', 'Hatsune Miku', ICON_B]);
  const stored = (await makeClient(h.env).call('GET', '/api/bur')).data.requests[0];
  assert.deepEqual([stored.old_name, stored.old_icon, stored.new_name, stored.new_icon, stored.status], ['Miku', ICON_A, 'Hatsune Miku', ICON_B, 'open']);
  // the name alone is enough: the icon stays
  const h2 = await burPage([TOP1]);
  const m2 = await openBur(h2);
  const r2 = byText(m2, '.dpc-bur-item', 'Miku');
  byText(r2, 'button', 'Request change').click();
  setValue(r2.querySelector('.dpc-bur-form input'), 'Miku!');
  byText(r2, 'button', 'Send request').click();
  await until(() => /Sent\./.test(r2.textContent), 'sent');
  assert.equal(posts(h2, '/api/bur/request')[0].body.icon, ICON_A);
});

test('request a change: a bad icon and the server\'s own refusals are told in words', async () => {
  const h = await burPage([TOP1]);
  const modal = await openBur(h);
  const row = byText(modal, '.dpc-bur-item', 'Miku');
  byText(row, 'button', 'Request change').click();
  const form = row.querySelector('.dpc-bur-form');
  const [nameInput, iconInput] = form.querySelectorAll('input');
  setValue(nameInput, 'New');
  setValue(iconInput, 'https://evil.example/a.png');
  byText(form, 'button', 'Send request').click();
  await until(() => /must be an image link on donmai\.us/.test(form.textContent), 'icon refused');
  assert.equal(posts(h, '/api/bur/request').length, 0);
  setValue(iconInput, '');
  byText(form, 'button', 'Send request').click();
  await until(() => /Sent\./.test(form.textContent), 'sent');
  // the same person asking again for the same badge
  setValue(nameInput, 'Another');
  byText(form, 'button', 'Send request').click();
  await until(() => /already have an open request/.test(form.textContent), 'second request refused');
});

test('Update requests: before -> after, and the votes (upvote, meh, downvote) are saved and can be changed', async () => {
  let other;
  const h = await burPage([TOP1], {
    before: async ({ env, danbooru, key }) => {
      const c = makeClient(env);
      await c.call('POST', '/api/passkey/request', { user_id: 500 });
      other = danbooru.lastPasskey();
      const claim = await c.call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: key, ...TOP1 });
      assert.equal(claim.status, 200);
      const r = await c.call('POST', '/api/bur/request', { user_id: 500, passkey: other, tag: 'hatsune_miku', name: 'Hatsune Miku', icon: ICON_B });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    },
  });
  const modal = await openBur(h);
  byText(modal, 'button', 'Update requests').click();
  const card = await until(() => modal.querySelector('.dpc-bur-card'), 'request card');
  assert.match(card.querySelector('.dpc-bur-head').textContent, /hatsune_miku/);
  assert.match(card.querySelector('.dpc-bur-state').textContent, /Voting open, 2d 2\d+h left|Voting open, 3d/);
  const sides = [...card.querySelectorAll('.dpc-bur-change .dpc-bur-side')];
  assert.deepEqual(sides.map((s) => s.querySelector('strong').textContent), ['Miku', 'Hatsune Miku'], 'before then after');
  assert.deepEqual(sides.map((s) => s.querySelector('img').getAttribute('src')), [small(ICON_A), small(ICON_B)]);
  assert.match(card.textContent, /Asked by (plain_member|user #500)/);
  assert.match(card.textContent, /You have not voted yet/);

  // 2.3.0: the vote buttons are icons (a picture and the number); the word is the tooltip / accessible name
  const vote = (key) => card.querySelector(`.dpc-bur-votes .dpc-vote-${key}`);
  const n = (key) => vote(key).querySelector('span').textContent;
  vote('up').click();
  await until(() => n('up') === '1', 'upvoted');
  assert.equal(vote('up').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(posts(h, '/api/bur/vote').at(-1).body.vote, 'up');
  vote('down').click();
  await until(() => n('down') === '1' && n('up') === '0', 'changed to a downvote');
  vote('meh').click();
  await until(() => n('meh') === '1' && n('down') === '0', 'meh');
  const stored = (await makeClient(h.env).call('GET', '/api/bur')).data.requests[0];
  assert.deepEqual([stored.ups, stored.meh, stored.downs], [0, 1, 0]);
  assert.ok(!/You have not voted yet/.test(card.textContent));
});

test('Update requests: nothing open', async () => {
  const h = await burPage([TOP1]);
  const modal = await openBur(h);
  byText(modal, 'button', 'Update requests').click();
  await until(() => /No update requests right now/.test(modal.textContent), 'empty');
});

test('Update requests: a finished vote shows its result and the badge on the profile is the new one', async () => {
  let ids;
  const h = await burPage([TOP1], {
    before: async ({ env, danbooru, key }) => {
      const c = makeClient(env);
      assert.equal((await c.call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: key, ...TOP1 })).status, 200);
      await c.call('POST', '/api/passkey/request', { user_id: 500 });
      const k500 = danbooru.lastPasskey();
      const r = await c.call('POST', '/api/bur/request', { user_id: 500, passkey: k500, tag: 'hatsune_miku', name: 'Hatsune Miku', icon: ICON_B });
      ids = r.data.request.id;
      await c.call('POST', '/api/bur/vote', { user_id: 500, passkey: k500, request_id: ids, vote: 'up' });
      env.PROFILES_DB.raw.prepare('UPDATE bur_requests SET ends_at = ?').run(Math.floor(Date.now() / 1000) - 5);
    },
  });
  const modal = await openBur(h);
  byText(modal, 'button', 'Update requests').click();
  const card = await until(() => modal.querySelector('.dpc-bur-card'), 'card');
  assert.match(card.textContent, /Accepted: the badge was changed/);
  assert.match(modal.textContent, /Decided in the last 7 days/);
  assert.ok(!card.querySelector('.dpc-bur-votes .dpc-vote-icon'), 'no vote buttons once it is decided');
  const profile = (await serverProfile(h, 600)).tag_badges[0];
  assert.deepEqual([profile.name, profile.icon], ['Hatsune Miku', ICON_B]);
});

test('Update requests: without a passkey you can look but not vote, and are told to unlock first', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', currentUserId: 500, currentUserName: 'plain_member', path: '/posts', mode: 'manual', statRows: ROWS, fastPace: true,
    before: async ({ env, danbooru }) => {
      // verification is on (manual mode) and this browser has no passkey; somebody else has a badge and a request
      const c = makeClient(env);
      env.PROFILES_DB.raw; // (the tables are created by the first request below)
      await c.call('GET', '/api/profile/1');
      const now = Math.floor(Date.now() / 1000);
      env.PROFILES_DB.raw.prepare("INSERT INTO tag_badges (tag, category, name, icon, created_at, updated_at) VALUES ('hatsune_miku', 'character', 'Miku', ?, ?, ?)").run(ICON_A, now, now);
      env.PROFILES_DB.raw.prepare("INSERT INTO bur_requests (tag, new_name, new_icon, old_name, old_icon, requested_by, created_at, ends_at, status) VALUES ('hatsune_miku', 'Hatsune Miku', ?, 'Miku', ?, 600, ?, ?, 'open')").run(ICON_B, ICON_A, now, now + 86400);
      void danbooru;
    } });
  const modal = await openBur(h);
  byText(modal, 'button', 'Update requests').click();
  const card = await until(() => modal.querySelector('.dpc-bur-card'), 'card');
  assert.match(modal.textContent, /unlock it with your passkey first/);
  assert.ok(!card.querySelector('.dpc-bur-votes .dpc-vote-icon'), 'no vote buttons');
  assert.equal(card.querySelector('.dpc-bur-votes .dpc-bur-count[aria-label="Upvote 0"]') !== null, true, 'the counts are shown without buttons');
});

test('the Badge Requests window asks for a login first', async () => {
  const h = await setup({ userId: 600, name: 'big_contributor', currentUserId: null, currentUserName: null, statRows: ROWS });
  byText(h.doc, '.dpc-nav', 'Badge Requests').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'window');
  assert.match(modal.textContent, /Log in to Danbooru first/);
});
