// What version 2.5.0 added on the script side: custom emojis and badges as emojis.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedProfile, setup, until } from './harness.mjs';
import { makeClient, URLS } from '../../server/test/helpers.mjs';

const OWNER = 600;
const VIEWER = 1371593;
// the file of post #35 in the harness (a picture that is not the file of its post counts as unverified and is not shown)
const FILE = `https://cdn.donmai.us/original/23/23/${'23'.repeat(16)}.jpg`;

/** Profile of 600 with one comment by the viewer. The viewer holds the badge blue_archive and has the custom emoji :happy_cat:. */
const scene = (opts = {}) => setup({
  userId: OWNER, name: 'big_contributor', profile: { bio: 'x' }, postData: { 35: { rating: 'g', tags: 'cat' } }, blacklist: opts.blacklist,
  before: async ({ env, danbooru, store }) => {
    danbooru.add(VIEWER, 'andrecnuuy', 20, 'Member');
    const key = await seedProfile(env, danbooru, VIEWER, { bio: 'viewer' });
    store.set('passkey.' + VIEWER, key);
    const t = Math.floor(Date.now() / 1000);
    for (const tag of ['blue_archive', 'aris_(blue_archive)']) env.PROFILES_DB.raw.prepare('INSERT INTO tag_badges (tag, category, name, icon, named_by, created_at, updated_at) VALUES (?, ?, ?, ?, 500, ?, ?)').run(tag, 'copyright', tag, URLS.banner, t, t);
    env.PROFILES_DB.raw.prepare("INSERT INTO tag_holders (user_id, tag, count, tier, hidden, created_at, updated_at) VALUES (?, 'blue_archive', 1500, 'share', 0, ?, ?)").run(VIEWER, t, t);
    const c = makeClient(env);
    const made = await c.call('POST', '/api/emoji/save', { user_id: VIEWER, passkey: key, name: 'happy_cat', url: FILE, src: 'post:35' });
    assert.equal(made.status, 200, JSON.stringify(made.data));
    const said = await c.call('POST', '/api/social/comment', { user_id: VIEWER, passkey: key, profile_id: OWNER, body: 'hi :happy_cat: :blue_archive: :aris_(blue_archive): :unknown_one: 12:30' });
    assert.equal(said.status, 200, JSON.stringify(said.data));
  },
});

const body = (h) => until(() => h.doc.querySelector('.dpc-cm .dpc-cm-body'), 'the comment');
const emoji = (root, name) => root.querySelector(`img.dpc-emoji[alt=":${name}:"]`);

test('a comment shows custom and badge emojis; a badge the writer does not hold is grey', async () => {
  const h = await scene();
  const text = await body(h);
  await until(() => emoji(text, 'happy_cat') && emoji(text, 'blue_archive') && emoji(text, 'aris_(blue_archive)'), 'the pictures');
  assert.equal(emoji(text, 'happy_cat').getAttribute('src'), FILE);
  await until(() => !emoji(text, 'blue_archive').classList.contains('dpc-emoji-grey'), 'in colour: held');
  assert.ok(emoji(text, 'aris_(blue_archive)').classList.contains('dpc-emoji-grey'), 'grey: not held');
  assert.match(text.textContent, /:unknown_one: 12:30/, 'everything else stays as typed');
});

test('the viewer\'s blacklist applies to custom emojis: the code stays', async () => {
  const h = await scene({ blacklist: 'cat' });
  const text = await body(h);
  await until(() => emoji(text, 'blue_archive'), 'the badge');
  await until(() => /Hidden by your blacklist/.test(text.querySelector('.dpc-emoji-text')?.title || ''), 'the reason');
  assert.equal(emoji(text, 'happy_cat'), null);
  assert.match(text.textContent, /:happy_cat:/);
});

test('the Emojis button of the comment box: pick a badge, a custom one or one of Danbooru\'s', async () => {
  const h = await scene();
  h.store.set('nativeEmojis', { at: Math.floor(Date.now() / 1000), list: [['smile', '<span>:)</span>']] });
  const button = await until(() => h.doc.querySelector('.dpc-cm-form .dpc-emoji-btn'), 'the button');
  const box = h.doc.querySelector('.dpc-cm-form textarea');
  box.value = 'so ';
  box.selectionStart = box.selectionEnd = 3;
  button.click();
  const pop = await until(() => h.doc.querySelector('.dpc-popup .dpc-emo-badges .dpc-emo-pick') && h.doc.querySelector('.dpc-popup'), 'the picker');
  assert.deepEqual([...pop.querySelectorAll('.dpc-emo-native .dpc-emo-pick')].map((b) => b.dataset.name), ['smile']);
  assert.deepEqual([...pop.querySelectorAll('.dpc-emo-custom .dpc-emo-pick')].map((b) => b.dataset.name), ['happy_cat']);
  const badges = [...pop.querySelectorAll('.dpc-emo-badges .dpc-emo-pick')];
  assert.deepEqual(badges.map((b) => [b.dataset.name, b.querySelector('img').classList.contains('dpc-emoji-grey')]), [['blue_archive', false], ['aris_(blue_archive)', true]]);
  badges[0].click();
  assert.equal(box.value, 'so :blue_archive:');
  assert.equal(h.doc.querySelector('.dpc-popup'), null);
});

test('"My emojis" from the navigation bar: add, rename and delete', async () => {
  const h = await scene();
  (await until(() => h.doc.querySelector('.dpc-nav-emojis'), 'the navigation button')).click();
  const modal = () => h.doc.querySelector('.dpc-modal');
  await until(() => /Yours \(1\/5\)/.test(modal()?.textContent || ''), 'the window');
  const rows = () => [...h.doc.querySelectorAll('.dpc-emo-row')];
  const set = (row, name, src) => { row.querySelector('.dpc-emo-name').value = name; row.querySelector('.dpc-emo-src').value = src; };
  const press = (row, text) => [...row.querySelectorAll('button')].find((b) => b.textContent === text).click();
  set(rows()[1], 'second', 'post #35');
  press(rows()[1], 'Add');
  await until(() => /Yours \(2\/5\)/.test(modal().textContent), 'added');
  set(rows()[1], 'renamed', 'post #35');
  press(rows()[1], 'Save');
  await until(() => rows().some((r) => r.querySelector('.dpc-emo-name').value === 'renamed') && !rows().some((r) => r.querySelector('.dpc-emo-name').value === 'second'), 'renamed');
  press(rows().find((r) => r.querySelector('.dpc-emo-name').value === 'renamed'), 'Delete');
  await until(() => /Yours \(1\/5\)/.test(modal().textContent), 'deleted');
});

test('Danbooru\'s own comment pages: the codes of a comment are drawn too', async () => {
  const first = await scene();
  await body(first);
  const markup = `<!doctype html><html><head><meta name="csrf-token" content="t"></head><body data-current-user-id="${VIEWER}" data-current-user-name="andrecnuuy"><nav id="main-menu"><a href="/posts">Posts</a></nav>
    <div id="page"><article class="comment" data-creator-id="${VIEWER}"><div class="content"><div class="body prose"><p>nice :happy_cat: :blue_archive:</p></div></div></article></div></body></html>`;
  const h = await setup({ on: first, userId: OWNER, name: 'big_contributor', path: '/comments', markup, postData: { 35: { rating: 'g', tags: 'cat' } } });
  const text = await until(() => h.doc.querySelector('article.comment .body'), 'the comment');
  await until(() => emoji(text, 'happy_cat') && emoji(text, 'blue_archive'), 'the pictures');
});

// ---------------------------------------------------------------- tags too big for Danbooru's uploader report

const bigScan = async (opts, tag) => {
  const h = await setup({ userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hi' }, rememberKey: true, statRows: { Uploads: '<a href="/posts?tags=user:big_contributor">600</a>' }, joined: '2014-01-01', fastPace: true, related: { artist: [], copyright: [], character: [], general: [], meta: [] }, ...opts });
  const button = (root, text) => [...root.querySelectorAll('button, a')].find((n) => n.textContent.includes(text));
  (await until(() => [...h.doc.querySelectorAll('.dpc-nav')].find((n) => n.textContent.includes('Customize Profile')), 'the button')).click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  const input = await until(() => modal.querySelector('.dpc-tb-manual input'), 'editor');
  input.value = tag;
  button(modal, 'Check this tag').click();
  const status = modal.querySelector('.dpc-tb .dpc-status');
  await until(() => status.textContent && !/Looking up|Counting/.test(status.textContent), 'result');
  return { h, modal, text: status.textContent, asked: h.log.danbooru.map((d) => d.url).filter((u) => u.includes('/reports/posts')) };
};
const huge = (posts) => ({ counts: { 'user:big_contributor': 20000, 'user:big_contributor blush': 6000, blush: posts }, tagInfo: { blush: { category: 0, posts } }, census: {} });

test('a tag with more than a million posts: the uploader report is not asked, and the request to be made a badge is offered', async () => {
  const { modal, text, asked } = await bigScan(huge(4000000), 'blush');
  assert.deepEqual(asked, []);
  assert.match(text, /6,000 uploads of 4,000,000 posts/);
  assert.match(modal.querySelector('.dpc-tb-request').textContent, /Request to be made a badge/);
});

test('a report that runs out of time (500) is asked once: the page runs the same query and is left alone', async () => {
  const { asked } = await bigScan({ ...huge(900000), reportMode: 'timeout' }, 'blush');
  assert.equal(asked.length, 1);
  assert.match(asked[0], /posts\.json/);
});
