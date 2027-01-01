// What version 2.3.0 added on the script side. Everything runs against the real Worker code (Danbooru is made up by the harness).
//   * badge votes: vote icons, no "null" on a card, the "Who voted" window, "Request to be made a badge" (a vote section below the update requests and a button
//     in the editor) and what bringing back an excluded tag takes.
//   * ranking (R2): ties share the better place, the person's own number is sent (`uid`), a place in the top 15 is looked up again in the live uploader
//     report, and the share alone can prove a place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { setup, until } from './harness.mjs';

const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const own = { currentUserId: 600, currentUserName: 'big_contributor' };
const ROWS = { Uploads: '<a href="/posts?tags=user:big_contributor">600</a>' };

const rep = (id, name, mine, size = 21) => {
  // a whole report of `size` uploaders, most uploads first; the person sits at the place given (0 = not in it)
  const rows = Array.from({ length: mine ? size : size + 1 }, (_, i) => ({ id: 9000 + i, name: 'uploader_' + i, count: 6000 - (i + 1) * 10 }));
  if (mine) rows[mine - 1] = { id, name, count: 6000 - mine * 10 };
  return rows;
};
const COUNTS = {
  'user:big_contributor': 20000,
  'user:big_contributor blue_archive': 1340, blue_archive: 100000,
  'user:big_contributor hatsune_miku': 2500, hatsune_miku: 200000,
  'user:big_contributor small_series': 1700, small_series: 3400,
  'user:big_contributor mid_series': 1000, mid_series: 4000,
};
const RELATED = { copyright: ['blue_archive', 'small_series', 'mid_series'], character: ['hatsune_miku'], artist: [], general: [], meta: [] };
const TAGS = { blue_archive: { category: 3, posts: 100000 }, small_series: { category: 3, posts: 3400 }, mid_series: { category: 3, posts: 4000 }, hatsune_miku: { category: 4, posts: 200000 } };
const page = (opts = {}) => setup({ userId: 600, name: 'big_contributor', ...own, profile: { bio: 'hi' }, rememberKey: true, statRows: ROWS, joined: '2014-01-01', counts: COUNTS, related: RELATED, tagInfo: TAGS, fastPace: true, ...opts });

const openCustomize = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content');
  await until(() => modal.querySelector('textarea'), 'editor');
  return modal;
};
const tbRows = (modal) => [...modal.querySelectorAll('.dpc-tb-row')];
const scan = async (h, modal) => {
  byText(modal, 'button', 'Scan my uploads').click();
  await until(() => /qualify|No new tag badges/.test(modal.querySelector('.dpc-tb .dpc-status').textContent), 'scan result');
  return modal.querySelector('.dpc-tb .dpc-status').textContent;
};
const rowOf = (modal, tag) => byText(modal, '.dpc-tb-row', tag);

// ---------------------------------------------------------------- ranking

test('2.3.0 the census says place 15, the live report says place 2: the report wins and the badge is Top 3', async () => {
  const h = await page({
    reports: { blue_archive: rep(600, 'big_contributor', 2, 300) },
    census: { blue_archive: { count: 1340, rank: 15, of: 300, total: 100000 } },
  });
  const modal = await openCustomize(h);
  await scan(h, modal);
  assert.match(rowOf(modal, 'blue_archive').textContent, /Top 3 uploader of blue_archive/);
  assert.ok(h.log.server.some((r) => r.method === 'GET' && r.path === '/api/tag-census' && /uid=600/.test(r.search)), 'whose number it is was sent');
});

test('2.3.0 the census says place 3 but the live report puts the person first: Top 1', async () => {
  const h = await page({
    reports: { blue_archive: rep(600, 'big_contributor', 1, 300) },
    census: { blue_archive: { count: 1340, rank: 3, of: 300, total: 100000 } },
  });
  const modal = await openCustomize(h);
  await scan(h, modal);
  assert.match(rowOf(modal, 'blue_archive').textContent, /Top 1 uploader of blue_archive/);
});

test('2.3.0 a census place beyond the top 15 is not looked up again (the census is trusted there)', async () => {
  const h = await page({
    reports: { blue_archive: rep(600, 'big_contributor', 2, 300) },
    census: { blue_archive: { count: 1340, rank: 16, of: 400, total: 100000 } },
  });
  const modal = await openCustomize(h);
  await scan(h, modal);
  const asked = h.log.danbooru.map((d) => decodeURIComponent(d.url));
  assert.ok(!asked.some((u) => u.includes('/reports/posts') && u.includes('search[tags]=blue_archive')), 'no report for place 16');
  assert.match(rowOf(modal, 'blue_archive').textContent, /Top 5% uploader of blue_archive, ranked 16 out of 400\+ uploaders/);
});

test('2.3.0 a report that cannot be read leaves the census place (nothing changes because a double check failed)', async () => {
  const h = await page({ reportMode: 'none', census: { blue_archive: { count: 1340, rank: 2, of: 300, total: 100000 } } });
  const modal = await openCustomize(h);
  await scan(h, modal);
  assert.match(rowOf(modal, 'blue_archive').textContent, /Top 3 uploader of blue_archive/);
});

test('2.3.0 ties in the report share the better place: two others with the same number do not push the person to place 3', async () => {
  const tied = [{ id: 9000, name: 'rival_a', count: 2500 }, { id: 9001, name: 'rival_b', count: 2500 }, { id: 600, name: 'big_contributor', count: 2500 }, ...Array.from({ length: 30 }, (_, i) => ({ id: 9100 + i, name: 'low_' + i, count: 2000 - i }))];
  const h = await page({ reports: { hatsune_miku: tied } });
  const modal = await openCustomize(h);
  await scan(h, modal);
  assert.match(rowOf(modal, 'hatsune_miku').textContent, /Top 1 uploader of hatsune_miku/, 'nobody made MORE than 2500');
});

test('2.3.0 the share alone proves a place: 1,700 of a tag\'s 3,400 posts is place 1 and 1,000 of 4,000 is in the top 3, without any report or census', async () => {
  const h = await page({ reportMode: 'none', census: {} });
  const modal = await openCustomize(h);
  const text = await scan(h, modal);
  assert.match(text, /qualify/);
  assert.match(rowOf(modal, 'small_series').textContent, /Top 1 uploader of small_series/);
  assert.match(rowOf(modal, 'mid_series').textContent, /Top 3 uploader of mid_series/);
  assert.ok(!rowOf(modal, 'blue_archive'), 'a place that cannot be proven still gives nothing');
});

// ---------------------------------------------------------------- honorary badges (R3)

const ICON_A = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
const ICON_B = 'https://cdn.donmai.us/original/cc/dd/ccddeeff001122334455667788990011.png';
const ICON_C = 'https://cdn.donmai.us/original/ee/ff/eeff00112233445566778899aabbccdd.png';
const seeded = (list) => ({
  before: async ({ env, key }) => {
    const c = makeClient(env);
    for (const b of list) {
      const r = await c.call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: key, rank: null, total: null, ...b });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    }
  },
});
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const tagBadges = (h) => [...h.doc.querySelectorAll('.dpc-badges .dpc-tbadge')];
const sectionOf = (h, title) => [...h.doc.querySelectorAll('.dpc-badges .dpc-tsec')].find((s) => s.querySelector('.dpc-bt').textContent.startsWith(title));
const nameOf = (b) => b.querySelector('.dpc-tip strong').textContent;
// a small general tag: 280 of 800 posts (35%) is below the normal 300 but over the honorary 250 and over a third
const HON = { tag: 'small_character', category: 'character', name: 'Small', icon: ICON_A, count: 100, total: 250, tier: 'honorary', honorary: true }; // 40% of the tag but below the normal 150
// 2,000 of 6,000 posts (33.4%) of a copyright: over a third AND over the normal 1,000
const BOTH = { tag: 'big_copy', category: 'copyright', name: 'BigCopy', icon: ICON_B, count: 2000, total: 6000, rank: 1, tier: 'top1', honorary: true };
// the same numbers as an older script made it: the tier is "honorary" although the normal requirement is met
const LEGACY = { tag: 'legacy_copy', category: 'copyright', name: 'Legacy', icon: ICON_C, count: 2000, total: 6000, tier: 'honorary', honorary: true };

test('2.3.0 honorary badges only hold people BELOW the normal requirement; over a third AND the normal requirement stays in the normal section with a purple glow', async () => {
  const h = await page({ reportMode: 'none', census: {}, ...seeded([HON, BOTH, LEGACY]) });
  await layout(h);
  await until(() => tagBadges(h).length === 3, 'tag badges');
  const titles = [...h.doc.querySelectorAll('.dpc-badges .dpc-tsec .dpc-bt')].map((n) => n.textContent.replace(/\s*\(\d+\)$/, ''));
  assert.deepEqual(titles, ['Honorary badges', 'Copyright badges']);
  assert.deepEqual([...sectionOf(h, 'Honorary').querySelectorAll('.dpc-tbadge')].map(nameOf), ['Small']);
  assert.deepEqual([...sectionOf(h, 'Copyright').querySelectorAll('.dpc-tbadge')].map(nameOf), ['BigCopy', 'Legacy'], 'the stronger tier first');
  const by = (n) => tagBadges(h).find((b) => nameOf(b) === n);
  assert.ok(by('Small').classList.contains('dpc-honorary') && !by('Small').classList.contains('dpc-overthird'), 'a real honorary badge keeps the gold glow');
  for (const n of ['BigCopy', 'Legacy']) {
    assert.ok(by(n).classList.contains('dpc-overthird'), n + ' has the purple glow');
    assert.ok(!by(n).classList.contains('dpc-honorary'), n + ' has no gold glow');
  }
  assert.match(by('BigCopy').querySelector('.dpc-tip span').textContent, /^Top 1 uploader of big_copy .*and more than 33% of the tag$/);
  assert.equal(sectionOf(h, 'Character'), undefined, 'the honorary one is not in its category section too');
});

// ---------------------------------------------------------------- the Badge Requests window: icons, no "null", who voted, request to be made a badge

const ICONS = {
  up: 'https://cdn.donmai.us/original/c3/84/c384cfd77458cd5a170450b6749a13e7.png',
  meh: 'https://cdn.donmai.us/original/e2/46/e2460cc4e1d939144601aecda14d1534.png',
  down: 'https://cdn.donmai.us/original/92/91/9291d9d7f44ce72009c0825de3ea547d.png',
};
const posts = (h, path) => h.log.server.filter((r) => r.method === 'POST' && r.path === path);
const tnow = () => Math.floor(Date.now() / 1000);
const MIKU = { tag: 'hatsune_miku', category: 'character', name: 'Miku', icon: ICON_A, count: 2500, total: 200000, rank: 1, tier: 'top1', honorary: false };
const raw = (env, q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);

/** The Badge Requests window opened on its "Update requests" tab. */
const openUpdates = async (h) => {
  byText(h.doc, '.dpc-nav', 'Badge Requests').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'badge requests window');
  await until(() => !/Loading/.test(modal.querySelector('.dpc-bur-content').textContent), 'content');
  byText(modal, 'button', 'Update requests').click();
  await until(() => !/Loading the requests/.test(modal.querySelector('.dpc-bur-content').textContent), 'update requests');
  return modal;
};
const known = async ({ env, danbooru }, id, name) => {
  danbooru.add(id, name, 20, 'Member');
  const c = makeClient(env);
  await c.call('POST', '/api/passkey/request', { user_id: id });
  return danbooru.lastPasskey();
};
const key = (doc) => new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
const setValue = (input, value) => { input.value = value; input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true })); input.dispatchEvent(new input.ownerDocument.defaultView.Event('change', { bubbles: true })); };

test('2.3.0 a request card has no "null" on it, the vote buttons are the three icons, and Who voted lists the names of everybody who voted', async () => {
  const h = await page({
    path: '/posts',
    settings: { nameDefault: 'gradient', nameDefaultChosen: true },
    levels: { 500: 'Contributor', 700: 'Moderator', 800: 'Gold', 600: 'Contributor' },
    before: async (ctx) => {
      const { env, key: mine } = ctx;
      const c = makeClient(env);
      await c.call('GET', '/api/profile/1'); // makes the tables
      assert.equal((await c.call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: mine, ...MIKU })).status, 200);
      const k500 = await known(ctx, 500, 'plain_member');
      const k700 = await known(ctx, 700, 'third_voter');
      const k800 = await known(ctx, 800, 'nameless_one');
      const asked = await c.call('POST', '/api/bur/request', { user_id: 500, passkey: k500, tag: 'hatsune_miku', name: 'Hatsune Miku', icon: ICON_B });
      assert.equal(asked.status, 200, JSON.stringify(asked.data));
      const id = asked.data.request.id;
      for (const [uid, pk, vote] of [[500, k500, 'up'], [700, k700, 'down'], [800, k800, 'up'], [600, mine, 'meh']]) {
        const r = await c.call('POST', '/api/bur/vote', { user_id: uid, passkey: pk, request_id: id, vote });
        assert.equal(r.status, 200, JSON.stringify(r.data));
      }
      const t = tnow();
      for (const [uid, nm] of [[500, 'plain member'], [700, 'third voter'], [600, 'big contributor']]) raw(env, 'INSERT OR REPLACE INTO census_names (user_id, name, wanted_at, found_at) VALUES (?, ?, ?, ?)', uid, nm, t, t);
    },
  });
  const modal = await openUpdates(h);
  const card = await until(() => modal.querySelector('.dpc-bur-card'), 'request card');
  assert.ok(!/null/.test(card.textContent), 'no word "null" on the card: ' + card.textContent);
  assert.ok(!/undefined/.test(card.textContent));
  // icons: the three pictures, the number next to each, the word as the tooltip and the accessible name
  const buttons = [...card.querySelectorAll('.dpc-bur-votes .dpc-vote-icon')];
  assert.equal(buttons.length, 3);
  assert.deepEqual(buttons.map((b) => b.querySelector('img').getAttribute('src')), [ICONS.up, ICONS.meh, ICONS.down]);
  assert.deepEqual(buttons.map((b) => b.getAttribute('title')), ['Upvote', 'Meh', 'Downvote']);
  assert.deepEqual(buttons.map((b) => b.querySelector('span').textContent), ['2', '1', '1']);
  assert.ok(!/Upvote|Downvote|Meh/.test(buttons.map((b) => b.textContent).join('')), 'no words on the buttons');
  assert.equal(buttons.find((b) => b.classList.contains('dpc-vote-meh')).getAttribute('aria-pressed'), 'true', 'my own vote is marked');

  // Who voted
  byText(card, 'button', 'Who voted').click();
  const pop = await until(() => h.doc.querySelector('.dpc-overlay-top .dpc-popup'), 'voters window');
  await until(() => !/Loading/.test(pop.textContent), 'voters');
  assert.ok(h.log.server.some((r) => r.method === 'GET' && /^\/api\/bur\/\d+\/voters$/.test(r.path)));
  const sec = (word) => [...pop.querySelectorAll('.dpc-voters-sec')].find((x) => x.querySelector('h3').textContent.includes(word));
  assert.match(sec('Upvote').querySelector('h3').textContent, /Upvote \(2\)/);
  assert.match(sec('Meh').querySelector('h3').textContent, /Meh \(1\)/);
  assert.match(sec('Downvote').querySelector('h3').textContent, /Downvote \(1\)/);
  const names = (word) => [...sec(word).querySelectorAll('li a')].map((a) => a.textContent).sort();
  assert.deepEqual(names('Upvote'), ['plain member', 'user #800'], 'a name that is not known yet shows as user #number');
  assert.deepEqual(names('Meh'), ['big contributor']);
  assert.deepEqual(names('Downvote'), ['third voter']);
  assert.equal(sec('Meh').querySelector('li a').getAttribute('href'), '/users/600');
  // the names are coloured by the person's level (the levels are asked from Danbooru once, for everybody in the list)
  await until(() => sec('Downvote').querySelector('li a').classList.contains('user-moderator'), 'the rank colour of a voter');
  assert.ok(sec('Upvote').querySelector('li a[data-user-id="800"]').classList.contains('user-gold'));
  // ... and look like names on the site, with the viewer's gradient
  await until(() => sec('Downvote').querySelector('li a').classList.contains('dpc-lv-moderator'), 'the gradient on a name in a window');
  assert.equal(h.log.danbooru.filter((d) => /\/users\.json\?search%5Bid%5D=/.test(d.url) && /only=id,level,level_string/.test(d.url)).length >= 1, true);
  assert.match(pop.textContent, /Some names are not known yet/);
  assert.ok(!/null/.test(pop.textContent));

  // Esc closes the small window only; the window below stays
  h.doc.body.dispatchEvent(key(h.doc));
  assert.ok(!h.doc.querySelector('.dpc-overlay-top'), 'the voters window is closed');
  assert.ok(h.doc.querySelector('.dpc-modal'), 'the Badge Requests window is still open');
  // the close button and a click outside close it too
  byText(card, 'button', 'Who voted').click();
  await until(() => h.doc.querySelector('.dpc-overlay-top .dpc-popup'), 'voters window again');
  byText(h.doc.querySelector('.dpc-overlay-top'), 'button', '✕').click();
  assert.ok(!h.doc.querySelector('.dpc-overlay-top'));
  byText(card, 'button', 'Who voted').click();
  await until(() => h.doc.querySelector('.dpc-overlay-top .dpc-popup'), 'voters window a third time');
  const overlay = h.doc.querySelector('.dpc-overlay-top');
  overlay.dispatchEvent(new h.doc.defaultView.MouseEvent('mousedown', { bubbles: true }));
  assert.ok(!h.doc.querySelector('.dpc-overlay-top'));
  // a second Esc then closes the Badge Requests window
  h.doc.body.dispatchEvent(key(h.doc));
  assert.ok(!h.doc.querySelector('.dpc-modal'));
});

test('2.3.0 votes on a request with a reason, no flavor change and nothing else still show no "null" (exclusion votes too)', async () => {
  const h = await page({
    path: '/posts',
    before: async (ctx) => {
      const { env, key: mine } = ctx;
      const c = makeClient(env);
      await c.call('GET', '/api/profile/1');
      assert.equal((await c.call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: mine, ...MIKU })).status, 200);
      const k500 = await known(ctx, 500, 'plain_member');
      assert.equal((await c.call('POST', '/api/bur/request', { user_id: 500, passkey: k500, kind: 'exclude', tag: 'hatsune_miku' })).status, 200);
    },
  });
  const modal = await openUpdates(h);
  const card = await until(() => modal.querySelector('.dpc-bur-card'), 'request card');
  assert.match(card.textContent, /Take the tag out of the badges/);
  assert.ok(!/null/.test(card.textContent), card.textContent);
});

test('2.3.0 "Requests to be made a badge" sits below the update requests; a general tag of 150,000 posts needs a score of 10, shows up as its own vote and can be voted on', async () => {
  const h = await page({
    path: '/posts',
    before: async ({ env }) => {
      await makeClient(env).call('GET', '/api/profile/1');
      raw(env, "INSERT INTO tag_census (tag, category, state, total, requested_at, updated_at, approval) VALUES ('big_general', 'general', 'queued', 150000, ?, ?, 'pending')", tnow(), tnow());
      raw(env, "INSERT INTO tag_census (tag, category, state, total, requested_at, updated_at, approval) VALUES ('mid_general', 'general', 'queued', 40000, ?, ?, 'pending')", tnow(), tnow());
      raw(env, "INSERT INTO tag_census (tag, category, state, total, requested_at, updated_at) VALUES ('small_general', 'general', 'queued', 5000, ?, ?)", tnow(), tnow());
    },
  });
  const modal = await openUpdates(h);
  const heads = [...modal.querySelectorAll('.dpc-bur-h')].map((n) => n.textContent);
  assert.deepEqual(heads, ['Requests to be made a badge (0)']);
  assert.match(modal.querySelector('.dpc-bur-content').textContent, /No update requests right now/, 'the update part keeps its own empty message');
  const section = modal.querySelector('.dpc-bur-h');
  assert.match(section.nextElementSibling.textContent, /General and Meta tags with 20,000 posts or more are not counted for badges until the admin approves them/);
  assert.match(section.nextElementSibling.textContent, /20,000 to 99,999 posts needs a score of 3, a tag of 100,000 posts or more a score of 10/);
  assert.match(section.nextElementSibling.textContent, /for 7 days/);

  const input = modal.querySelector('.dpc-field input[type=text]');
  const next = byText(modal, 'button', 'Next');
  // a too small tag is refused by the server, with its words
  setValue(input, 'small_general');
  next.click();
  const askSmall = await until(() => byText(modal, 'button', 'Ask for it to be a badge'), 'form');
  askSmall.click();
  await until(() => /do not need a vote/.test(modal.textContent), 'too small');
  assert.equal(posts(h, '/api/bur/request').at(-1).body.kind, 'badge');
  // the real one
  setValue(input, 'big_general');
  next.click();
  const ask = await until(() => byText(modal, 'button', 'Ask for it to be a badge'), 'form again');
  ask.click();
  await until(() => /Sent\./.test(modal.textContent), 'sent');
  const sent = posts(h, '/api/bur/request').at(-1).body;
  assert.deepEqual([sent.kind, sent.tag, sent.category], ['badge', 'big_general', 'general']);
  assert.match(modal.textContent, /Sent\. Everybody can vote for 7 days/, 'the time comes from the server (7 days, not 3)');
  assert.match(modal.textContent, /score of at least 10/);
  const stored = (await makeClient(h.env).call('GET', '/api/bur?badges=1')).data.requests[0];
  assert.deepEqual([stored.kind, stored.min_score, stored.total], ['badge', 10, 150000]);
  // the vote appears under its own heading, below the (empty) update requests, with the right words
  byText(modal, 'button', 'Show the vote').click();
  const card = await until(() => modal.querySelector('.dpc-bur-card'), 'the vote');
  assert.match(modal.querySelector('.dpc-bur-h').textContent, /Requests to be made a badge \(1\)/);
  assert.ok(modal.querySelector('.dpc-bur-h').compareDocumentPosition(card) & 4, 'the card is after the heading');
  assert.match(card.textContent, /big_general/);
  assert.match(card.textContent, /Make this tag a badge/);
  assert.match(card.textContent, /The tag has 150,000 posts\./);
  assert.match(card.textContent, /Needs a score of at least 10/);
  assert.match(card.querySelector('.dpc-bur-state').textContent, /Voting open, 6d|Voting open, 7d/);
  assert.ok(!/null/.test(card.textContent));
  // voting works like on every other card
  card.querySelector('.dpc-vote-up').click();
  await until(() => card.querySelector('.dpc-vote-up span').textContent === '1', 'upvoted');
  // the number on the tab counts it
  await until(() => /Update requests \(1\)/.test(byText(modal, 'button', 'Update requests').textContent), 'count on the tab');
  assert.ok(h.log.server.some((r) => r.path === '/api/bur/count' && /badges=1/.test(r.search || '')), 'the count includes the badge votes');
});

test('2.3.0 a finished "make it a badge" vote says what happened', async () => {
  const h = await page({
    path: '/posts',
    before: async ({ env }) => {
      await makeClient(env).call('GET', '/api/profile/1');
      const t = tnow();
      raw(env, "INSERT INTO bur_requests (tag, new_name, new_icon, old_name, old_icon, requested_by, requested_by_name, created_at, ends_at, status, decided_at, kind, category, need, total) VALUES ('won_tag', '', '', '', '', 500, 'plain_member', ?, ?, 'applied', ?, 'badge', 'general', 3, 50000)", t - 8 * 3600, t - 3600, t - 3600);
      raw(env, "INSERT INTO bur_requests (tag, new_name, new_icon, old_name, old_icon, requested_by, requested_by_name, created_at, ends_at, status, decided_at, kind, category, need, total) VALUES ('lost_tag', '', '', '', '', 500, 'plain_member', ?, ?, 'rejected', ?, 'badge', 'meta', 10, 300000)", t - 8 * 3600, t - 1800, t - 1800);
    },
  });
  const modal = await openUpdates(h);
  const cards = [...modal.querySelectorAll('.dpc-bur-card')];
  assert.equal(cards.length, 2);
  assert.ok(cards.some((c) => /won_tag/.test(c.textContent) && /Accepted: the bot counts the tag now/.test(c.textContent)));
  assert.ok(cards.some((c) => /lost_tag/.test(c.textContent) && /Not accepted \(not enough upvotes\)/.test(c.textContent)));
  assert.ok(cards.every((c) => !c.querySelector('.dpc-vote-icon')), 'no buttons on a decided vote');
  assert.match(modal.textContent, /Decided in the last 7 days/);
});

test('2.3.0 the Excluded tags tab says what bringing a tag back takes: 10 within 7 days when the admin took it out, 2 within 3 days when the people did', async () => {
  const h = await page({
    path: '/posts',
    before: async ({ env }) => {
      await makeClient(env).call('GET', '/api/profile/1');
      const t = tnow();
      raw(env, "INSERT INTO tag_exclusions (tag, category, name, icon, reason, excluded_by, created_at) VALUES ('by_admin', 'general', '', '', 'too common', 'admin', ?)", t);
      raw(env, "INSERT INTO tag_exclusions (tag, category, name, icon, reason, excluded_by, created_at) VALUES ('by_people', 'general', '', '', NULL, 'vote', ?)", t);
    },
  });
  byText(h.doc, '.dpc-nav', 'Badge Requests').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'window');
  await until(() => !/Loading/.test(modal.querySelector('.dpc-bur-content').textContent), 'content');
  byText(modal, 'button', 'Excluded tags').click();
  await until(() => modal.querySelectorAll('.dpc-bur-item').length === 2, 'both tags');
  const row = (tag) => byText(modal, '.dpc-bur-item', tag);
  assert.match(row('by_admin').textContent, /to bring it back: a score of 10 within 7 days/);
  assert.match(row('by_people').textContent, /to bring it back: a score of 2 within 3 days/);
  assert.match(modal.textContent, /A tag that the admin took out is harder to bring back: a score of at least 10 within 7 days/);
  // asking to bring the admin's tag back: the answer of the server says 10 and 7 days
  byText(row('by_admin'), 'button', 'Vote to bring back').click();
  byText(row('by_admin'), 'button', 'Ask to bring it back').click();
  await until(() => /Sent\./.test(row('by_admin').textContent), 'sent');
  assert.match(row('by_admin').textContent, /Everybody can vote for 7 days/);
  assert.match(row('by_admin').textContent, /score of at least 10/);
});

test('2.3.0 a general tag the person qualifies for by posts but the bot may not count yet gets a "Request to be made a badge" button in the editor', async () => {
  const COUNTS2 = { ...COUNTS, 'user:big_contributor huge_general': 5000, huge_general: 400000, 'user:big_contributor small_general': 2000, small_general: 15000 };
  const h = await page({
    reportMode: 'none', census: {},
    counts: COUNTS2,
    related: { ...RELATED, general: ['huge_general', 'small_general'] },
    tagInfo: { ...TAGS, huge_general: { category: 0, posts: 400000 }, small_general: { category: 0, posts: 15000 } },
  });
  const modal = await openCustomize(h);
  const text = await scan(h, modal);
  assert.match(text, /could not be verified yet/);
  const box = modal.querySelector('.dpc-tb-request');
  assert.ok(box && /Waiting for the admin/.test(box.textContent), 'the box is there: ' + (box && box.textContent));
  const rows = [...box.querySelectorAll('.dpc-tb-row')];
  assert.equal(rows.length, 1, 'only the tag of 20,000 posts or more is offered');
  assert.match(rows[0].textContent, /huge_general/);
  assert.match(rows[0].textContent, /5,000 uploads of 400,000 posts/);
  assert.match(rows[0].textContent, /a vote needs a score of 10/);
  assert.ok(box.compareDocumentPosition(modal.querySelector('.dpc-tb-list')) & 4, 'the box is above the list of badges');
  byText(rows[0], 'button', 'Request to be made a badge').click();
  const send = await until(() => byText(box, 'button', 'Ask for it to be a badge'), 'form');
  send.click();
  await until(() => /Sent\./.test(box.textContent), 'sent: ' + box.textContent);
  const body = posts(h, '/api/bur/request').at(-1).body;
  assert.deepEqual([body.kind, body.tag, body.category, body.total], ['badge', 'huge_general', 'general', 400000]);
  const stored = (await makeClient(h.env).call('GET', '/api/bur?badges=1')).data.requests[0];
  assert.deepEqual([stored.kind, stored.tag, stored.min_score], ['badge', 'huge_general', 10]);
});

test('2.3.0 checking one general tag by hand offers the request too, a copyright tag never does', async () => {
  const h = await page({
    reportMode: 'none', census: {},
    counts: { ...COUNTS, 'user:big_contributor hand_general': 5000, hand_general: 60000 },
    tagInfo: { ...TAGS, hand_general: { category: 0, posts: 60000 } },
  });
  const modal = await openCustomize(h);
  const input = modal.querySelector('.dpc-tb-manual input');
  input.value = 'hand_general';
  byText(modal, 'button', 'Check this tag').click();
  const box = modal.querySelector('.dpc-tb-request');
  await until(() => /Request to be made a badge/.test(box.textContent), 'the offer');
  assert.match(box.textContent, /a vote needs a score of 3/);
  assert.match(modal.querySelector('.dpc-tb .dpc-status').textContent, /only counted by the bot after the admin approves them/);
});


test('2.3.0 the badge text says what a general badge needs: 200 plus 0.1% of the tag (the number comes from the server, "plus" included)', async () => {
  const h = await page({ reportMode: 'none', census: {} });
  const modal = await openCustomize(h);
  await until(() => /A badge needs uploads of the tag/.test(modal.textContent), 'the rules sentence');
  assert.match(modal.textContent, /general 200 plus 0\.1% of the tag/);
  assert.match(modal.textContent, /meta 500[,)]/, 'meta has no percentage rule');
  assert.doesNotMatch(modal.textContent, /whichever is more/, 'no category uses the old "bigger of the two" any more');
});


// ---------------------------------------------------------------- name colours (round 4)

import { pageHtml } from './harness.mjs';
const RANKS = { member: '#0000ff', gold: '#ffaa00', platinum: '#aaaaaa', builder: '#cc00cc', contributor: '#00aa00', approver: '#ff00ff', moderator: '#00cc66', admin: '#ff0000', owner: '#aa0000' };
// (Danbooru's class for its highest level is user-superadmin)
const RANK_CSS = `<style>${Object.entries(RANKS).map(([lv, c]) => `a.user-${lv === 'owner' ? 'superadmin' : lv} { color: ${c}; }`).join('\n')}</style>`;
const NAMES = `<div id="names-here">
<a class="user user-gold" data-user-id="703" href="/users/703">plain_guy</a>
<a class="user user-member" data-user-id="702" href="/users/702">rainbow_girl</a>
</div>`;
const namesHtml = (extra = '', head = '') => pageHtml({ userId: 500, name: 'plain_member', currentUserId: 500, currentUserName: 'plain_member' }).replace('</head>', head + '</head>').replace('</body>', NAMES + extra + '</body>');
const names = (opts = {}) => setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts', ...opts });
const GRADIENT = { nameDefault: 'gradient', nameDefaultChosen: true };
const usersCalls = (h) => h.log.danbooru.filter((d) => /\/users\.json\?search%5Bid%5D=/.test(d.url));

test('2.3.0 the gradient is made of the colours Danbooru really gives the levels: they are read from the page, no probe link is left behind and names are not disturbed', async () => {
  const h = await names({ markup: namesHtml('', RANK_CSS), settings: GRADIENT });
  const a = h.doc.querySelector('#names-here a[data-user-id="703"]');
  assert.ok(a.classList.contains('dpc-lv-gold'), 'painted in the gradient of its level');
  const sheet = h.doc.getElementById('dpc-rank-colors');
  assert.ok(sheet, 'the colours of the levels are in a style sheet of their own');
  assert.match(sheet.textContent, /--dpc-c-contributor:rgb\(0, 170, 0\)/);
  assert.match(sheet.textContent, /--dpc-c-moderator:rgb\(0, 204, 102\)/);
  assert.match(sheet.textContent, /--dpc-c-owner:rgb\(170, 0, 0\)/, 'the superadmin colour, not the link blue');
  assert.equal(h.doc.querySelectorAll('.dpc-probe').length, 0, 'the hidden links used to read the colours are gone again');
  const css = h.doc.getElementById('dpc-style').textContent;
  const rule = (level) => new RegExp(`a\\.dpc-nm\\.dpc-lv-${level} \\{ [^}]*\\}`).exec(css)[0];
  const c = (level) => `var(--dpc-c-${level})`;
  const light = (level) => `color-mix(in srgb, ${c(level)} 65%, #fff)`;
  // [rank, start colour, end colour, where the blend starts and ends]: "short" = 10-30%, "long" = 12-88%
  for (const [level, from, to, a1, a2] of [
    ['member', light('member'), c('member'), 10, 30],
    ['gold', c('member'), c('gold'), 12, 88],
    ['platinum', light('platinum'), c('platinum'), 10, 30],
    ['builder', c('member'), c('builder'), 10, 30],
    ['contributor', light('contributor'), c('contributor'), 10, 30],
    ['approver', c('approver'), c('moderator'), 12, 88],
    ['moderator', light('moderator'), c('moderator'), 10, 30],
    ['admin', light('admin'), c('admin'), 10, 30],
    ['owner', light('owner'), c('owner'), 10, 30],
  ]) assert.ok(rule(level).includes(`linear-gradient(90deg, ${from} ${a1}%, ${to} ${a2}%)`), `${level}: ${rule(level)}`);
  assert.match(rule('owner'), /filter: drop-shadow/, 'the superadmin glows');
  assert.ok(!/filter/.test(rule('admin')), 'only the superadmin');
  assert.equal(h.doc.querySelectorAll('#names-here a').length, 2, 'the page has the links it had');
});

test('a page that makes builder and approver names see-through does not hide half of their gradient', async () => {
  const css = `${RANK_CSS}<style>a.user-builder, a.user-approver { color: transparent; }</style>`;
  const h = await names({ markup: namesHtml('', css), settings: GRADIENT });
  const sheet = h.doc.getElementById('dpc-rank-colors').textContent;
  for (const lv of ['builder', 'approver', 'contributor']) assert.match(sheet, new RegExp(`--dpc-c-${lv}:rgb\\(0, 170, 0\\)`), lv);
});

test('2.3.0 when the page does not colour the levels apart, the fallback colours stay (no colour sheet is made)', async () => {
  const h = await names({ markup: namesHtml(), settings: GRADIENT });
  assert.ok(h.doc.querySelector('#names-here a[data-user-id="703"]').classList.contains('dpc-lv-gold'));
  assert.equal(h.doc.getElementById('dpc-rank-colors'), null);
  assert.match(h.doc.getElementById('dpc-style').textContent, /:root \{ --dpc-c-member: #0075f8;/);
});

test('2.3.0 Danbooru\'s own colours are the default: nothing is painted and no colour is read; the colours are only read once the gradient is used', async () => {
  const h = await names({ markup: namesHtml('', RANK_CSS) });
  await until(() => h.doc.querySelector('#names-here'), 'page');
  assert.ok(![...h.doc.querySelectorAll('#names-here a')].some((a) => a.classList.contains('dpc-nm')));
  assert.equal(h.doc.getElementById('dpc-rank-colors'), null);
});

test('2.3.0 names the script draws itself get the class of the person\'s level: learned from Danbooru\'s own links on the page, asked from Danbooru for the rest (once), remembered for the next page', async () => {
  const extra = `<a class="user" id="mine" data-user-id="702" href="/users/702">rainbow_girl_again</a>
<a class="user" id="asked" data-user-id="888" href="/users/888">some_moderator</a>
<a class="user" id="never" data-user-id="999" href="/users/999">nobody_knows</a>`;
  const h = await names({ markup: namesHtml(extra), levels: { 888: 'Moderator' }, settings: { nameDefault: 'native', nameDefaultChosen: true } });
  const el = (id) => h.doc.getElementById(id);
  await until(() => el('asked').classList.contains('user-moderator'), 'the level asked from Danbooru');
  assert.ok(el('mine').classList.contains('user-member'), 'learned from the other link of the same person on the page');
  assert.equal(el('mine').getAttribute('data-dpc-lv'), 'member', 'marked as added by the script');
  assert.ok(!/user-/.test(el('never').className.replace('user', '')), 'a person whose level Danbooru does not tell stays as it is');
  assert.equal(h.doc.querySelector('#names-here a[data-user-id="703"]').className, 'user user-gold', 'Danbooru\'s own links are never touched');
  assert.equal(usersCalls(h).length, 1, 'one request for the people nobody knew');
  assert.match(decodeURIComponent(usersCalls(h)[0].url), /search\[id\]=888,999&only=id,level,level_string/);
  // the same people again later on the page (a list that is drawn again): nobody is asked twice
  h.doc.querySelector('#names-here').insertAdjacentHTML('beforeend', '<a class="user" id="again" data-user-id="999" href="/users/999">nobody_knows</a>');
  await until(() => h.doc.getElementById('again'), 'late link');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(usersCalls(h).length, 1, 'nobody is asked twice on one page');
  // the next page knows them from the saved levels
  const saved = h.store.get('levelCache');
  assert.equal(saved.v, 1);
  assert.deepEqual(saved.items[888][0], 'moderator');
  const h2 = await names({ on: h, markup: namesHtml(`<a class="user" id="asked" data-user-id="888" href="/users/888">some_moderator</a>`), storage: { levelCache: saved }, settings: { nameDefault: 'native', nameDefaultChosen: true } });
  assert.ok(h2.doc.getElementById('asked').classList.contains('user-moderator'), 'drawn at once from the saved level');
  assert.equal(usersCalls(h2).length, 0, 'nothing asked');
});

test('2.4.0 a level lookup that failed is tried again when names are drawn again', async () => {
  const h = await names({ markup: namesHtml('<a class="user" id="x" data-user-id="888" href="/users/888">x</a>'), levels: { 888: 'Moderator' }, usersFail: 1, settings: { nameDefault: 'native', nameDefaultChosen: true } });
  await until(() => usersCalls(h).length === 1, 'the lookup that fails');
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!h.doc.getElementById('x').classList.contains('user-moderator'));
  h.doc.querySelector('#names-here').insertAdjacentHTML('beforeend', '<a class="user" id="again" data-user-id="888" href="/users/888">x</a>');
  await until(() => h.doc.getElementById('x').classList.contains('user-moderator'), 'asked again');
});

test('2.3.0 the script switched off adds no level classes and asks Danbooru nothing', async () => {
  const h = await names({ markup: namesHtml('<a class="user" id="x" data-user-id="888" href="/users/888">x</a>'), levels: { 888: 'Moderator' }, settings: { enabled: false } });
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!h.doc.getElementById('x').classList.contains('user-moderator'));
  assert.equal(usersCalls(h).length, 0);
});

test('2.3.0 with the rank gradient on, a script-drawn name of a moderator gets the moderator gradient (not Danbooru link blue)', async () => {
  const h = await names({ markup: namesHtml('<a class="user" id="x" data-user-id="888" href="/users/888">x</a>', RANK_CSS), levels: { 888: 'Moderator' }, settings: GRADIENT });
  await until(() => h.doc.getElementById('x').classList.contains('dpc-lv-moderator'), 'the gradient of its level');
  assert.ok(h.doc.getElementById('x').classList.contains('user-moderator'));
});

test('2.3.0 the big name at the top of a profile is in the colour Danbooru gives the level, not the lavender of the script', async () => {
  const html = pageHtml({ userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member' }).replace('</head>', RANK_CSS + '</head>');
  const h = await setup({ userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member', profile: { bio: 'hi' }, markup: html });
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  const big = root.querySelector('.dpc-name');
  assert.ok(!big.classList.contains('dpc-nm'));
  assert.equal(big.style.color, 'rgb(0, 170, 0)', 'contributor green from the page, not #c797de');
  assert.equal(big.style.textShadow, 'none');
});

// ---------------------------------------------------------------- DText in comments (round 4)

import { seedProfile } from './harness.mjs';
const cmUsers = async ({ env, danbooru, store }) => {
  danbooru.add(701, 'sabi_like', 35, 'Contributor');
  store.set('passkey.600', await seedProfile(env, danbooru, 600, { bio: 'hi' }));
};
const cmAdd = (env, body, ago = 30) => env.PROFILES_DB.prepare('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(500, 701, 'sabi_like', body, tnow() - ago).run();
const cmPage = (bodies, opts = {}) => setup({
  userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hello' },
  before: async (ctx) => { await cmUsers(ctx); await makeClient(ctx.env).call('GET', '/api/comments/500'); let ago = 10; for (const b of bodies) { await cmAdd(ctx.env, b, ago); ago += 10; } },
  ...opts,
});
const cmItems = (h) => [...h.doc.querySelectorAll('.dpc-comments .dpc-cm')];
const previews = (h) => h.log.danbooru.filter((d) => d.url === '/dtext_preview');

test('2.3.0 comments: DText is shown the way Danbooru renders it (bold, links), plain text shows at once and asks nobody', async () => {
  const h = await cmPage(['plain words only, nothing special: 100% fine!', 'this is [b]very[/b] nice, see "the help":/wiki_pages/help:dtext']);
  await until(() => cmItems(h).length === 2, 'two comments');
  const rich = cmItems(h).find((n) => /very/.test(n.textContent));
  await until(() => rich.querySelector('.dpc-cm-dtext strong'), 'the rendered DText');
  assert.equal(rich.querySelector('.dpc-cm-dtext strong').textContent, 'very');
  assert.equal(rich.querySelector('.dpc-cm-dtext a.dtext-link').getAttribute('href'), '/wiki_pages/help:dtext');
  assert.ok(!/\[b\]/.test(rich.textContent), 'the tags are gone');
  const plain = cmItems(h).find((n) => /100% fine/.test(n.textContent));
  assert.ok(!plain.querySelector('.dpc-cm-dtext'), 'plain text stays plain text');
  const sent = previews(h).map((d) => new URLSearchParams(d.body || ''));
  assert.ok(!sent.some((p) => /plain words/.test(p.get('body'))), 'the plain comment was not sent to Danbooru');
  const mine = sent.filter((p) => /very/.test(p.get('body')));
  assert.equal(mine.length, 1, 'the comment that uses DText was sent once');
  assert.equal(mine[0].get('media_embeds'), 'false', 'no embeds from this request (the pictures are handled separately)');
  assert.equal(mine[0].get('disable_mentions'), 'true');
});

test('2.4.0 comments: a comment with a Danbooru emoji is rendered by Danbooru, in a box with its DText styling', async () => {
  const h = await cmPage(['good night :SenkoTail:']);
  await until(() => cmItems(h).length === 1 && cmItems(h)[0].querySelector('.dpc-cm-dtext.prose'), 'the rendered comment');
  assert.ok(previews(h).some((d) => /:SenkoTail:/.test(new URLSearchParams(d.body || '').get('body'))), 'sent to Danbooru, which knows its emojis');
});

test('2.3.0 comments: DText around pictures: the text before and after is rendered, the pictures stay pictures (two at most)', async () => {
  const h = await cmPage(['[b]look[/b] !post #35 and [i]this[/i]']);
  await until(() => cmItems(h).length === 1, 'comment');
  const item = cmItems(h)[0];
  await until(() => item.querySelector('.dpc-cm-dtext strong') && item.querySelector('.dpc-cm-dtext em') && item.querySelector('.dpc-cm-embed img'), 'text and picture');
  assert.equal(item.querySelectorAll('.dpc-cm-embed').length, 1);
  assert.equal(item.querySelector('.dpc-cm-dtext strong').textContent, 'look');
  assert.equal(item.querySelector('.dpc-cm-dtext em').textContent, 'this');
});

test('2.3.0 comments: when Danbooru cannot render, the typed text stays; emojis come through as they are', async () => {
  const h = await cmPage(['great 🎉 [b]work[/b] 💖'], { dtextDown: true });
  await until(() => cmItems(h).length === 1, 'comment');
  await new Promise((r) => setTimeout(r, 300));
  assert.match(cmItems(h)[0].querySelector('.dpc-cm-body').textContent, /great 🎉 \[b\]work\[\/b\] 💖/);
  assert.ok(!cmItems(h)[0].querySelector('.dpc-cm-dtext'));
});

test('2.3.0 comments: the DText hint test (what is worth asking Danbooru about)', async () => {
  const hint = /\[|\]|\{\{|https?:\/\/|":\S|\b(?:post|asset|topic|user|forum|pool|comment|wiki|artist|issue|pixiv|dmail|appeal|flag|note|record|feedback|favgroup|ban|bur|mod action) #\d|^\s*(?:h[1-6]\.|\*+ )|:(?!\d+:)[a-z0-9_]{3,32}:/im;
  const src = (await import('node:fs')).readFileSync(new URL('../danbooru-profile-customizer.user.js', import.meta.url), 'utf8');
  assert.ok(src.includes('const DTEXT_HINT = ' + hint.toString()), 'the test copy is the one in the script');
  for (const yes of ['[b]x[/b]', 'see "this":/posts/1', 'post #123', 'topic #4', 'https://example.com/x', '* one\n* two', 'h2. Title', '{{tag}}', '[[wiki]]', ':SenkoTail:', 'so good :AmiyaBonk: yes']) assert.ok(hint.test(yes), yes);
  for (const no of ['just words', 'he said "hi" to me', 'I love it 100%!', 'a * b', 'it is #1 on my list', ':)', 'at 10:30:45', 'ratio 1:100:1']) assert.ok(!hint.test(no), no);
});

test('2.3.0 comment form: the Preview button shows the comment the way it will look (DText and pictures), is hidden again after posting, and asks for text first', async () => {
  const h = await cmPage([]);
  const section = await until(() => h.doc.querySelector('.dpc-comments') && !h.doc.querySelector('.dpc-comments').hidden && h.doc.querySelector('.dpc-comments'), 'comment section');
  const btn = await until(() => section.querySelector('.dpc-cm-preview'), 'preview button');
  assert.equal(btn.textContent, 'Preview');
  const text = section.querySelector('textarea');
  btn.click();
  assert.match(section.querySelector('.dpc-status').textContent, /Write something first/);
  setValue(text, 'a [b]bold[/b] word !post #35');
  btn.click();
  const box = section.querySelector('.dpc-cm-previewbox');
  assert.equal(box.style.display, 'block');
  await until(() => box.querySelector('.dpc-cm-dtext strong') && box.querySelector('.dpc-cm-embed img'), 'rendered preview');
  assert.equal(box.querySelector('strong').textContent, 'bold');
  assert.equal(posts(h, '/api/social/comment').length, 0, 'a preview posts nothing');
  byText(section, 'button', 'Post comment').click();
  await until(() => h.doc.querySelectorAll('.dpc-comments .dpc-cm').length === 1, 'posted');
  assert.equal(box.style.display, 'none', 'the preview is gone after posting');
  assert.equal(text.value, '');
});

test('2.3.0 medals: {n} {v} {unit} {name} work in the name, the description and the flavor text, and the person\'s own name is used', async () => {
  const h = await setup({
    userId: 600, name: 'big_contributor', ...own, profile: { bio: 'hi' }, rememberKey: true, statRows: ROWS, joined: '2014-01-01',
    before: async ({ env }) => {
      await makeClient(env).call('GET', '/api/profile/600');
      env.PROFILES_DB.raw.prepare("UPDATE medal_defs SET name = ?, description = ?, flavor = ?, unit = ? WHERE id = 'oldge'").run('{name} the Old', '{name} has {v} {unit}, level {n}', 'Since {n} years, {name}.', 'years');
    },
  });
  await layout(h);
  const medal = await until(() => [...h.doc.querySelectorAll('.dpc-medals .dpc-medal')].find((m) => /big_contributor the Old/.test(m.textContent)), 'the medal with the filled name');
  const tip = medal.querySelector('.dpc-tip');
  assert.equal(tip.querySelector('strong').textContent, 'big_contributor the Old');
  assert.match(tip.textContent, /big_contributor has \d+ years, level \d+/);
  assert.match(tip.querySelector('.dpc-flavor').textContent, /^Since \d+ years, big_contributor\.$/);
  assert.match(medal.getAttribute('aria-label'), /^big_contributor the Old: big_contributor has/);
  assert.equal(medal.querySelector('img').getAttribute('alt'), 'big_contributor the Old');
  assert.ok(!/\{(n|v|unit|name)\}/.test(medal.textContent), 'no curly words are left');
});

// ---------------------------------------------------------------- the public medal board in the Badge Requests window

/** Two people with a switched-on profile and their own numbers, straight in the database (the board only reads). */
const seedHolders = (env, list) => {
  const t = tnow();
  for (const [id, name, uploads] of list) {
    raw(env, 'INSERT OR REPLACE INTO profiles (user_id, data, user_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', id, '{}', name, t, t);
    raw(env, "INSERT OR REPLACE INTO badge_data (user_id, kind, user_name, stats, extra, feedback, created_at, updated_at) VALUES (?, 'own', ?, ?, '{}', '[]', ?, ?)", id, name, JSON.stringify({ uploads }), t, t);
  }
};
const openView = async (h) => {
  byText(h.doc, '.dpc-nav', 'Badge Requests').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'badge requests window');
  await until(() => !/Loading/.test(modal.querySelector('.dpc-bur-content').textContent), 'content');
  return modal;
};

test('2.3.0 medals board: the medals sit above the tag badges, nobody can ask for a change, and "Reveal holders" names the people level by level', async () => {
  const h = await page({
    path: '/posts',
    levels: { 500: 'Contributor', 700: 'Gold' },
    before: async ({ env }) => {
      await makeClient(env).call('GET', '/api/profile/1');
      seedHolders(env, [[500, 'plain_member', 5323], [700, 'second_holder', 700]]);
    },
  });
  const modal = await openView(h);
  const board = await until(() => modal.querySelector('.dpc-medal-board'), 'medal board');
  assert.match(board.querySelector('h3').textContent, /^Medals \(8\)$/);
  assert.equal(board.querySelectorAll('.dpc-medal-item').length, 8);
  assert.ok(!board.querySelector('button.dpc-primary') && !/Request change|Vote to remove/.test(board.textContent), 'no request buttons on a medal');
  assert.match(board.textContent, /nobody can ask for a change here/);
  const up = board.querySelector('[data-medal="uploads"]');
  assert.match(up.textContent, /Power uploader/);
  assert.match(up.textContent, /2 people · reached by level: 1: 2, 2: 1, 3: 0, 4: 0/);
  assert.equal(board.querySelector('[data-medal="approvals"]').textContent.match(/0 people/).length, 1);
  assert.equal(up.querySelectorAll('.dpc-medal-icons img').length, 4, 'the four level pictures');
  // the order on the window: medals, then the tag badges heading (or the empty text)
  assert.ok(modal.querySelector('.dpc-bur-content').firstElementChild.classList.contains('dpc-medal-board'));
  assert.ok(!/null|undefined/.test(modal.querySelector('.dpc-bur-content').textContent));
  // nothing is revealed (or even asked) before the button is pressed
  const holders = up.querySelector('.dpc-medal-holders');
  assert.ok(holders.hidden);
  assert.equal(h.log.server.filter((r) => /\/holders$/.test(r.path)).length, 0);
  const btn = byText(up, 'button', 'Reveal holders');
  btn.click();
  await until(() => holders.querySelectorAll('a.dpc-ulink').length === 2, 'the two holders');
  assert.ok(!holders.hidden);
  assert.equal(btn.textContent, 'Hide holders');
  assert.deepEqual([...holders.querySelectorAll('h4')].map((x) => x.textContent), ['Level 2 (2000+ posts)', 'Level 1 (500+ posts)']);
  const links = [...holders.querySelectorAll('a.dpc-ulink')];
  assert.deepEqual(links.map((a) => a.textContent), ['plain_member', 'second_holder']);
  assert.deepEqual(links.map((a) => a.getAttribute('href')), ['/users/500', '/users/700']);
  assert.match(holders.textContent, /5323/);
  await until(() => links[0].classList.contains('user-contributor') && links[1].classList.contains('user-gold'), 'the real rank colours');
  assert.ok(!byText(holders, 'button', 'Show more') || byText(holders, 'button', 'Show more').hidden, 'one page is enough');
  // pressing it again hides them; showing them again asks nothing more
  btn.click();
  assert.ok(holders.hidden);
  assert.equal(btn.textContent, 'Reveal holders');
  btn.click();
  assert.ok(!holders.hidden);
  assert.equal(h.log.server.filter((r) => /^\/api\/medals\/uploads\/holders$/.test(r.path)).length, 1);
  // a medal nobody has
  byText(board.querySelector('[data-medal="approvals"]'), 'button', 'Reveal holders').click();
  await until(() => /Nobody has this medal yet/.test(board.querySelector('[data-medal="approvals"]').textContent), 'empty medal');
});

test('2.5.0 medals board: a long list of holders comes in pages, 20, 50 or 100 at a time', async () => {
  const h = await page({
    path: '/posts',
    before: async ({ env }) => {
      await makeClient(env).call('GET', '/api/profile/1');
      seedHolders(env, Array.from({ length: 55 }, (_, i) => [9000 + i, 'person_' + i, 1000 + i]));
    },
  });
  const modal = await openView(h);
  const up = (await until(() => modal.querySelector('[data-medal="uploads"]'), 'uploads medal'));
  byText(up, 'button', 'Reveal holders').click();
  await until(() => up.querySelectorAll('a.dpc-ulink').length === 20, 'first page');
  assert.match(up.textContent, /55 people/);
  const pager = () => up.querySelector('.dpc-medal-holders .dpc-pager');
  assert.deepEqual([...pager().querySelectorAll('button')].map((x) => x.textContent), ['‹', '1', '2', '3', '›']);
  byText(pager(), 'button', '3').click();
  await until(() => up.querySelectorAll('a.dpc-ulink').length === 15, 'last page');
  assert.equal(up.querySelectorAll('.dpc-medal-holders h4').length, 1, 'one heading: everybody is on level 1 or 2 (1054 is level 1 here)');
  const size = up.querySelector('.dpc-medal-holders select.dpc-per');
  size.value = '100';
  size.dispatchEvent(new h.w.Event('change'));
  await until(() => up.querySelectorAll('a.dpc-ulink').length === 55, 'everybody on one page');
  assert.equal(pager().querySelectorAll('button').length, 0);
  assert.equal(up.querySelector('.dpc-medal-holders .dpc-paging').hidden, false, 'the size can still be changed back');
  assert.deepEqual(h.log.server.filter((r) => /holders$/.test(r.path)).map((r) => r.search), ['?offset=0&per=20', '?offset=40&per=20', '?offset=0&per=100']);
});

test('2.3.0 medals board: an older server has no board, so the window looks like before', async () => {
  const h = await page({ path: '/posts', oldServer: true });
  const modal = await openView(h);
  assert.ok(!modal.querySelector('.dpc-medal-board'), 'no medals section');
  assert.ok(!/null|undefined/.test(modal.querySelector('.dpc-bur-content').textContent));
});

// ---------------------------------------------------------------- animated badge icons

test('2.3.0 a badge icon taken from an animated post (GIF, animated WebP or PNG) keeps its animation when the file is small; a big one, or one of unknown size, becomes a still picture with a note', async () => {
  const h = await page({
    path: '/posts',
    before: async ({ env, key: mine }) => {
      const c = makeClient(env);
      await c.call('GET', '/api/profile/1');
      assert.equal((await c.call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: mine, ...MIKU })).status, 200);
    },
  });
  const modal = await openView(h);
  byText(await until(() => modal.querySelector('.dpc-bur-item:not(.dpc-medal-item)'), 'badge row'), 'button', 'Request change').click();
  const form = await until(() => modal.querySelector('.dpc-bur-form:not([hidden])'), 'request form');
  const icon = form.querySelector('input[aria-label="New icon"]');
  const note = form.querySelector('.dpc-status');
  const preview = form.querySelector('.dpc-tb-preview');
  const tryIcon = async (text) => {
    preview.replaceChildren();
    note.textContent = ''; // (so the wait below sees the answer to THIS link)
    setValue(icon, text);
    await until(() => preview.querySelector('img') || /\S/.test(note.textContent), `icon ${text}`);
    const r = { src: preview.querySelector('img') ? preview.querySelector('img').getAttribute('src') : '', note: note.textContent };
    return r;
  };
  const small = await tryIcon('post #301');
  assert.match(small.src, /\/original\/.*\.gif$/, 'a small GIF keeps its animation');
  assert.equal(small.note, '');
  const webp = await tryIcon('post #303');
  assert.match(webp.src, /\/original\/.*\.webp$/, 'an animated WebP too');
  const apng = await tryIcon('post #304');
  assert.match(apng.src, /\/original\/.*\.png$/, 'and an animated PNG');
  const big = await tryIcon('post #302');
  assert.match(big.src, /\/360x360\//, 'a big GIF is a still picture');
  assert.match(big.note, /post #302 is animated, but its file is 7\.6 MB \(an animated icon can be up to 2 MB\), so a still picture is used/);
  const unknown = await tryIcon('post #306');
  assert.match(unknown.src, /\/360x360\//);
  assert.match(unknown.note, /did not say how big its file is/);
  const still = await tryIcon('post #305');
  assert.match(still.src, /\/360x360\//, 'a still WebP is the small copy, as before');
  assert.equal(still.note, '');
  const jpg = await tryIcon('post #35');
  assert.match(jpg.src, /\/180x180\//); // (this one has a real-looking md5: shown as the small copy, 2.7.0)
  assert.equal(jpg.note, '');
  // a pasted direct link is taken as it is (no note; what is SHOWN is a small copy when Danbooru cannot say that the file is light)
  const direct = await tryIcon('https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.gif');
  assert.equal(direct.note, '');
  await until(() => preview.querySelector('img').getAttribute('src'), 'the picture');
  assert.match(preview.querySelector('img').getAttribute('src'), /\/180x180\/aa\/bb\/aabbccddeeff00112233445566778899\.jpg$/);
});

test('2.4.0 a flavor text request shows one badge, and older votes are behind a button', async () => {
  const h = await page({
    path: '/posts',
    before: async (ctx) => {
      const { env, key: mine } = ctx;
      const c = makeClient(env);
      await c.call('GET', '/api/profile/1'); // makes the tables
      assert.equal((await c.call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: mine, ...MIKU })).status, 200);
      assert.equal((await c.call('POST', '/api/bur/request', { user_id: 600, passkey: mine, tag: 'hatsune_miku', name: 'Miku', icon: ICON_A, flavor: 'Leek time.' })).status, 200);
      const t = tnow() - 30 * 86400;
      raw(env, "INSERT INTO bur_requests (tag, new_name, new_icon, old_name, old_icon, requested_by, requested_by_name, created_at, ends_at, status, decided_at) VALUES ('hatsune_miku', 'Old idea', ?, 'Miku', ?, 600, 'big_contributor', ?, ?, 'rejected', ?)", ICON_B, ICON_A, t, t, t);
    },
  });
  const modal = await openUpdates(h);
  const card = await until(() => modal.querySelector('.dpc-bur-card'), 'request card');
  assert.match(card.textContent, /Only the flavor text changes/);
  assert.equal(card.querySelector('.dpc-bur-arrow'), null, 'no old badge next to the same new one');
  assert.match(card.textContent, /Flavor text: \(none\) → "Leek time\."/);
  assert.ok(!modal.textContent.includes('Old idea'), 'older history is not shown by itself');
  byText(modal, 'button', 'Show older history (1)').click();
  await until(() => modal.textContent.includes('Old idea'), 'the older request');
  assert.equal(modal.querySelector('.dpc-bur-older').style.display, 'none', 'nothing more to load');
});
