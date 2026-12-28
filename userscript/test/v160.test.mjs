// What version 1.6.0 added (Batch 4/8): achievement medals, feedback badges, the shine on level 3-4 medals, and the temporary profiles
// of people who do not use the script. (Pixel sizes and the real Danbooru markup are not checked here: jsdom has no layout, and its
// page is a stand-in. The statistics labels are the ones this script expects; see the notes in the release message.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { seedProfile, setup, tick, until } from './harness.mjs';

const md5 = (n) => n.toString(16).padStart(2, '0').repeat(16);
const cdn = (variant, hex, ext) => `https://cdn.donmai.us/${variant}/${hex.slice(0, 2)}/${hex.slice(2, 4)}/${hex}.${ext}`;
const original = (id, ext) => cdn('original', md5(id), ext);
const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const own = { currentUserId: 600, currentUserName: 'big_contributor' };
const page = (opts = {}) => setup({ userId: 600, name: 'big_contributor', ...own, ...opts });
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const serverProfile = async (h, id) => (await makeClient(h.env).call('GET', '/api/profile/' + id)).data;
const medals = (h) => [...h.doc.querySelectorAll('.dpc-badges .dpc-medal')];
const medalNames = (h) => medals(h).map((m) => m.querySelector('.dpc-tip strong').textContent);
const medalOf = (h, name) => medals(h).find((m) => m.querySelector('.dpc-tip strong').textContent === name);
const posts = (h, path) => h.log.server.filter((r) => r.method === 'POST' && r.path === path);

// Danbooru's statistics table, as the script reads it
const ROWS = { Uploads: '<a href="/posts?tags=user:big_contributor">600</a>', Approvals: '<a href="/post_approvals">2,500</a>', 'Post Changes': '<a href="/post_versions">30,000</a>', 'Note Changes': '<a href="/note_versions">300</a> in 60 posts' };
const COUNTS = { 'approver:big_contributor ai-generated': 7 };
const ownPage = (opts = {}) => page({ profile: { bio: 'hi' }, rememberKey: true, statRows: ROWS, joined: '2014-01-01', counts: COUNTS, ...opts });

test('an own profile page: the script reads the numbers, sends them, and shows the medals the numbers earn', async () => {
  const h = await ownPage();
  await layout(h);
  await until(() => medals(h).length >= 5, 'medals');
  assert.deepEqual(medalNames(h), ['Power uploader', 'Approver', 'Gardener', 'Translator', 'Fell for it again', 'Oldge']);
  // the levels: 600 uploads = 1, 2,500 approvals = 2, 30,000 changes = 3, 60 translated posts = 1, 7 ai posts = 1, 12+ years = 4
  assert.deepEqual(medals(h).map((m) => m.dataset.level), ['1', '2', '3', '1', '1', '4']);
  // the numbers were saved by the server
  const sent = posts(h, '/api/badges');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.stats.uploads, 600);
  assert.equal(sent[0].body.stats.translated_posts, 60);
  assert.equal(sent[0].body.stats.joined, '2014-01-01');
  assert.equal(sent[0].body.extra.fell_again, 7);
  const saved = (await serverProfile(h, 600)).badges;
  assert.equal(saved.kind, 'own');
  assert.equal(saved.stats.approvals, 2500);
});

test('the hover box: the medal name above, "needed+ unit (value)" under it', async () => {
  const h = await ownPage();
  await until(() => medals(h).length >= 5, 'medals');
  const words = (name) => [...medalOf(h, name).querySelectorAll('.dpc-tip span')].map((n) => n.textContent).join('|');
  assert.equal(words('Power uploader'), '500+ posts (600)');
  assert.equal(words('Approver'), '2000+ approvals (2500)');
  assert.equal(words('Gardener'), '25000+ post changes (30000)');
  assert.equal(words('Oldge').replace(/\(\d+\)/, '(N)'), '12+ years on Danbooru (N)');
  assert.match(medalOf(h, 'Gardener').getAttribute('aria-label'), /^Gardener: 25000\+/);
});

test('icons: four icons = one per level; one icon = the same picture, tinted silver / gold / purple from level 2 on; shine from level 3', async () => {
  const h = await ownPage({ statRows: { ...ROWS, Uploads: '2,500' } }); // uploads level 2
  await until(() => medals(h).length >= 5, 'medals');
  const face = (name) => medalOf(h, name).querySelector('.dpc-medal-face');
  const src = (name) => face(name).querySelector('img').getAttribute('src');
  assert.match(src('Power uploader'), /9e137223946ca1febc77098a76952e65/); // the second of the four uploader icons
  assert.ok(!face('Power uploader').className.match(/dpc-lv/), 'four icons are not tinted');
  assert.match(src('Approver'), /67f6569072b4f1eb987863fc35dcc51a/);
  assert.ok(face('Approver').classList.contains('dpc-lv2'));
  assert.ok(!face('Approver').classList.contains('dpc-shine'), 'level 2: no shine');
  assert.ok(face('Gardener').classList.contains('dpc-lv3') && face('Gardener').classList.contains('dpc-shine'), 'level 3: gold + shine');
  assert.ok(face('Oldge').classList.contains('dpc-lv4') && face('Oldge').classList.contains('dpc-shine'), 'level 4: purple + shine');
  assert.ok(face('Translator').classList.contains('dpc-lv1'));
  assert.ok(!/\.dpc-lv1\b/.test(h.doc.getElementById('dpc-style').textContent), 'level 1 keeps the original colours: there is no tint rule for it');
});

test('the flag medal needs the person to share the flag count', async () => {
  const shared = await ownPage({ profile: { bio: 'hi', share_flag_count: true, flag_count: 120 }, nativeFlags: 120, ownFlags: 120 });
  await until(() => medals(shared).length >= 5, 'medals');
  assert.ok(medalNames(shared).includes('Flagger'));
  assert.equal(medalOf(shared, 'Flagger').dataset.level, '1');
  const hidden = await ownPage({ nativeFlags: 120, ownFlags: 120 });
  await until(() => medals(hidden).length >= 5, 'medals');
  assert.ok(!medalNames(hidden).includes('Flagger'));
  assert.equal(posts(hidden, '/api/badges')[0].body.stats.flags, null);
});

test('numbers the script could not read are left out, not guessed', async () => {
  const h = await ownPage({ statRows: { Uploads: '900' }, counts: {} });
  await until(() => medals(h).length >= 1, 'medals');
  assert.deepEqual(medalNames(h), ['Power uploader', 'Oldge']);
  const sent = posts(h, '/api/badges')[0].body;
  assert.equal(sent.stats.approvals, null);
  assert.equal(sent.stats.translated_posts, null);
  assert.deepEqual(sent.extra, {});
});

test('feedback badges: one circle per person who gave positive feedback; people with a customizer picture first, the rest get the default face', async () => {
  const h = await ownPage({
    feedback: [700, 701, 702],
    names: { 700: 'alpha', 701: 'bravo', 702: 'charlie' },
    before: async ({ env, danbooru }) => {
      danbooru.add(701, 'bravo', 35, 'Contributor');
      await seedProfile(env, danbooru, 701, { bio: 'x', pfp: original(35, 'jpg') });
    },
  });
  await until(() => h.doc.querySelectorAll('.dpc-fb-item').length === 3, 'feedback badges');
  const items = [...h.doc.querySelectorAll('.dpc-fb-item')];
  assert.deepEqual(items.map((a) => a.getAttribute('href')), ['/users/701', '/users/700', '/users/702']);
  assert.match(h.doc.querySelector('.dpc-bsec:nth-of-type(2) .dpc-bt').textContent, /Feedback badges \(3\)/);
  await until(() => items[0].querySelector('img').getAttribute('src'), 'picture');
  assert.ok(items[0].querySelector('img').getAttribute('src').includes(md5(35)), 'their own picture (a 360x360 version of it)');
  assert.match(items[1].querySelector('img').getAttribute('src'), /cdn\.donmai\.us/); // the default face
  assert.equal(items[1].querySelector('.dpc-tip strong').textContent, 'alpha');
  assert.match(items[1].querySelector('.dpc-tip').textContent, /gave positive feedback/);
});

test('a blacklisted feedback picture is covered like any other picture (the default face is not)', async () => {
  const h = await ownPage({
    feedback: [701],
    blacklist: 'pfp_tag',
    postData: { 35: { tags: 'pfp_tag', rating: 'g' } },
    before: async ({ env, danbooru }) => {
      danbooru.add(701, 'bravo', 35, 'Contributor');
      await seedProfile(env, danbooru, 701, { bio: 'x', pfp: original(35, 'jpg'), pfp_src: 'post:35' });
    },
  });
  const item = await until(() => h.doc.querySelector('.dpc-fb-item'), 'badge');
  await until(() => item.querySelector('.dpc-fb-pic.dpc-g-off'), 'covered');
  assert.ok(item.querySelector('.dpc-g-cover'));
  assert.ok(!item.querySelector('img').getAttribute('src'), 'the blacklisted picture is not loaded');
  assert.ok(item.querySelector(':scope > .dpc-tip'), 'the name box is outside of the covered picture');
});

test('more than 36 givers: the rest sits behind a "+N more" button', async () => {
  const ids = Array.from({ length: 40 }, (_, i) => 900 + i);
  const h = await ownPage({ feedback: ids });
  await until(() => h.doc.querySelectorAll('.dpc-fb-item').length === 36, 'badges');
  const more = h.doc.querySelector('.dpc-fb-more');
  assert.equal(more.textContent, '+4 more');
  more.click();
  assert.equal(h.doc.querySelectorAll('.dpc-fb-item').length, 40);
});

test('somebody else with their own data: shown from the server, a visitor collects and sends nothing', async () => {
  const h = await setup({
    userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member', profile: { bio: 'hi' },
    before: async ({ env, key }) => { await makeClient(env).call('POST', '/api/badges', { user_id: 600, passkey: key, stats: { uploads: 1000, joined: '2014-01-01' } }); },
  });
  await layout(h);
  await until(() => medals(h).length === 2, 'medals');
  assert.deepEqual(medalNames(h), ['Power uploader', 'Oldge']);
  assert.equal(posts(h, '/api/badges').length, 0);
  assert.equal(posts(h, '/api/scan').length, 0);
  assert.equal(byText(h.doc, '.dpc-badges button', 'Fetch'), undefined);
});

test('somebody who uses the script but never sent numbers: no medals yet, but the buttons to read them are there (2.1.0)', async () => {
  const h = await setup({ userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member', profile: { bio: 'hi' } });
  await layout(h);
  await tick(80);
  assert.ok(!h.doc.querySelector('.dpc-badges').hidden);
  assert.equal(medals(h).length, 0);
  assert.deepEqual([...h.doc.querySelectorAll('.dpc-badges button')].map((b) => b.textContent), ['Fetch medals', 'Scan tag badges']);
  assert.match(h.doc.querySelector('.dpc-badges').textContent, /No medals yet/);
  assert.equal(posts(h, '/api/scan').length, 0, 'no passkey saved: nothing is read by itself');
});

test('fresh numbers on the server: an own profile page shows them and does not collect or send again', async () => {
  const h = await page({
    profile: { bio: 'hi' }, rememberKey: true, statRows: ROWS, joined: '2014-01-01',
    before: async ({ env, key }) => { await makeClient(env).call('POST', '/api/badges', { user_id: 600, passkey: key, stats: { uploads: 1000 } }); },
  });
  await layout(h);
  await until(() => medals(h).length === 1, 'medals');
  assert.deepEqual(medalNames(h), ['Power uploader']);
  await tick(150);
  assert.equal(posts(h, '/api/badges').length, 0, 'the saved numbers are fresh (less than 12 hours old)');
  assert.equal(h.log.danbooru.filter((d) => /^\/users\/600$/.test(d.url)).length, 0, 'the profile page is not read again');
});

test('no saved passkey: the numbers cannot be sent, the page still works and the block stays out of the way', async () => {
  const h = await page({ profile: { bio: 'hi' }, statRows: ROWS, joined: '2014-01-01', counts: COUNTS }); // the passkey was not remembered
  await layout(h);
  await until(() => posts(h, '/api/badges').length === 1, 'a try');
  await tick(80);
  assert.ok(h.doc.querySelector('.dpc-badges').hidden);
  assert.equal(medals(h).length, 0);
  // the next page view does not hammer the server
  assert.ok(Number(h.store.get('badgeTry.600')) > 0);
});

test('a person who does not use the script: their medals are read from Danbooru by themselves and saved as a temporary profile (2.1.0)', async () => {
  let key;
  const h = await setup({
    userId: 500, name: 'plain_member', currentUserId: 600, currentUserName: 'big_contributor',
    statRows: { Uploads: '5,300', 'Post Changes': '1,200' }, joined: '2014-01-01', feedback: [700], names: { 700: 'alpha' },
    before: async ({ env, danbooru }) => { key = await seedProfile(env, danbooru, 600, { bio: 'viewer' }); },
  });
  h.store.set('passkey.600', key);
  await layout(h);
  assert.ok(!h.doc.querySelector('.dpc-badges').hidden);
  await until(() => medals(h).length >= 2, 'medals after the automatic scan');
  assert.deepEqual(medalNames(h), ['Power uploader', 'Gardener', 'Oldge']);
  assert.equal(medalOf(h, 'Power uploader').dataset.level, '2'); // 5,300 uploads
  assert.match(h.doc.querySelector('.dpc-bnote').textContent, /Temporary badges/);
  assert.equal(h.doc.querySelectorAll('.dpc-fb-item').length, 1);
  assert.equal(posts(h, '/api/scan').length, 1);
  const scan = posts(h, '/api/scan')[0].body;
  assert.equal(scan.target_id, 500);
  assert.equal(scan.stats.flags, null, 'the flag count of somebody else is never read');
  // the server keeps it as a TEMPORARY profile, not as the person's own data
  const view = (await serverProfile(h, 500)).badges;
  assert.equal(view.kind, 'temp');
  // everybody who opens that profile now sees the badges without a button
  const again = await makeClient(h.env).call('GET', '/api/profile/500');
  assert.equal(again.data.badges.stats.uploads, 5300);
});

test('"Fetch medals" without a passkey: a clear message, nothing saved', async () => {
  let key;
  const h = await setup({
    userId: 500, name: 'plain_member', currentUserId: 600, currentUserName: 'big_contributor', statRows: { Uploads: '5,300' },
    before: async ({ env, danbooru }) => { key = await seedProfile(env, danbooru, 600, { bio: 'viewer' }); },
  });
  void key;
  await layout(h);
  const button = await until(() => byText(h.doc, '.dpc-badges button', 'Fetch medals'), 'the button');
  button.click();
  await until(() => /passkey/.test(h.doc.querySelector('.dpc-badges').textContent), 'message');
  assert.equal(medals(h).length, 0);
  assert.equal((await serverProfile(h, 500)).badges, null);
});

test('a real profile keeps the temporary medals until its owner sends their own numbers (2.1.0); then the own ones win and the temporary row stays on the server', async () => {
  let key;
  const h = await setup({
    userId: 500, name: 'plain_member', currentUserId: 600, currentUserName: 'big_contributor', statRows: { Uploads: '5,300' },
    before: async ({ env, danbooru }) => { key = await seedProfile(env, danbooru, 600, { bio: 'viewer' }); },
  });
  h.store.set('passkey.600', key);
  await layout(h);
  await until(() => medals(h).length >= 1, 'medals after the automatic scan');
  // now that person starts using the script: a profile alone does not make the page empty
  const owner = await seedProfile(h.env, h.danbooru, 500, { bio: 'now I use it' });
  assert.equal((await serverProfile(h, 500)).badges.kind, 'temp');
  // ... their own numbers are what counts once they exist
  const sent = await makeClient(h.env).call('POST', '/api/badges', { user_id: 500, passkey: owner, stats: { uploads: 1000 } });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  const view = await serverProfile(h, 500);
  assert.equal(view.badges.kind, 'own');
  assert.equal(view.badges.stats.uploads, 1000);
  const rows = await h.env.PROFILES_DB.prepare("SELECT kind FROM badge_data WHERE user_id = 500 ORDER BY kind").all();
  assert.deepEqual(rows.results.map((r) => r.kind), ['own', 'temp']);
});

test('the setting "Show achievement medals and feedback badges" switches the block off; it is on by default', async () => {
  const on = await ownPage();
  await layout(on);
  assert.ok(on.doc.querySelector('.dpc-badges'));
  const off = await ownPage({ settings: { showBadges: false } });
  await layout(off);
  assert.equal(off.doc.querySelector('.dpc-badges'), null);
  assert.equal(posts(off, '/api/badges').length, 0, 'nothing is collected while it is off');
});

test('settings window: "Refresh my medals now" collects and sends again, and the block is redrawn', async () => {
  const h = await ownPage({ statRows: { ...ROWS, Uploads: '600' } });
  await until(() => medals(h).length >= 5, 'medals');
  assert.equal(posts(h, '/api/badges').length, 1);
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'settings window');
  const button = byText(modal, 'button', 'Refresh my medals now');
  assert.ok(button);
  button.click();
  await until(() => posts(h, '/api/badges').length === 2, 'second send');
  await until(() => /Done/.test(modal.textContent), 'status');
  assert.equal(h.doc.querySelector('[class*="dpc-status"]') !== null, true);
});

test('the block sits above the native statistics, inside the statistics panel', async () => {
  const h = await ownPage();
  await until(() => medals(h).length >= 5, 'medals');
  const panel = h.doc.querySelector('.dpc-stats');
  assert.ok(panel.querySelector(':scope > .dpc-badges'));
  assert.equal(panel.firstElementChild.className.includes('dpc-badges'), true);
  assert.equal(panel.children[1].className.includes('dpc-stats-inner'), true);
});

test('shine: the white band sweeps from the bottom right to the top left, about 0.4 s long, once in a 3 s cycle (2.1.0)', async () => {
  const h = await ownPage();
  await until(() => medals(h).length >= 5, 'medals');
  const css = h.doc.getElementById('dpc-style').textContent;
  assert.match(css, /\.dpc-shine::after[^}]*animation: dpc-shine 3s linear infinite/);
  const frames = /@keyframes dpc-shine \{([^@]*)\}\s*\n/.exec(css)[1];
  const sweeps = [...frames.matchAll(/(\d+(?:\.\d+)?)% \{ background-position: 85% 85%; \}/g)].map((m) => Number(m[1]));
  assert.deepEqual(sweeps, [13], 'one sweep per cycle: two sweeps with a small pause between them looked odd');
  assert.ok((13 / 100) * 3 > 0.35 && (13 / 100) * 3 < 0.45, 'a sweep lasts about 0.4 s');
});

test('an old Worker (no medals in its answers, no badge routes): the profile page still works, quietly', async () => {
  const h = await ownPage({ oldServer: true });
  const root = await layout(h);
  assert.ok(root);
  await until(() => posts(h, '/api/badges').length === 1, 'a try');
  await tick(80);
  assert.ok(h.doc.querySelector('.dpc-badges').hidden);
  assert.equal(medals(h).length, 0);
});

test('the hover box only takes space while it is shown (mouse or keyboard focus); a hidden one would make the page scroll sideways', async () => {
  const h = await ownPage({ feedback: [700], names: { 700: 'alpha' } });
  await until(() => medals(h).length >= 5 && h.doc.querySelector('.dpc-fb-item'), 'badges');
  assert.match(h.doc.getElementById('dpc-style').textContent, /\.dpc-tip \{ display: none;/);
  for (const node of [medals(h)[0], h.doc.querySelector('.dpc-fb-item')]) {
    assert.ok(!node.classList.contains('dpc-tip-open'));
    node.dispatchEvent(new h.w.MouseEvent('mouseenter'));
    assert.ok(node.classList.contains('dpc-tip-open'), 'shown on hover');
    node.dispatchEvent(new h.w.MouseEvent('mouseleave'));
    assert.ok(!node.classList.contains('dpc-tip-open'), 'gone when the mouse leaves');
    node.dispatchEvent(new h.w.FocusEvent('focus'));
    assert.ok(node.classList.contains('dpc-tip-open'), 'shown on keyboard focus / tap');
    node.dispatchEvent(new h.w.FocusEvent('blur'));
    assert.ok(!node.classList.contains('dpc-tip-open'));
  }
});
