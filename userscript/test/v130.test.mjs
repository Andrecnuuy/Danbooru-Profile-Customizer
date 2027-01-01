// What version 1.3.0 added: animated WebP/PNG, music in the navigation bar, API link, other Danbooru hosts, embed layouts,
// the flags "Reveal" button + shared flag count, the banner shape setting. (Real positions are checked in a browser by layout-check.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { setup, tick, until } from './harness.mjs';

const WEBP = 'https://cdn.donmai.us/original/cc/cc/' + 'cc'.repeat(16) + '.webp'; // Danbooru says: animated
const APNG = 'https://cdn.donmai.us/original/dd/dd/' + 'dd'.repeat(16) + '.png'; // animated
const PNG = 'https://cdn.donmai.us/original/ee/ee/' + 'ee'.repeat(16) + '.png'; // an ordinary png
const MP4 = 'https://cdn.donmai.us/original/11/22/112233445566778899aabbccddeeff00.mp4';

const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const page = (opts = {}) => setup({ userId: 600, name: 'big_contributor', ...opts });
const openCustomize = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content');
  await until(() => modal.querySelector('textarea'), 'editor');
  return modal;
};
const modalBtn = (h, text) => byText(h.doc, '.dpc-modal button', text);
const serverProfile = async (h, id) => (await makeClient(h.env).call('GET', '/api/profile/' + id)).data;
const own = { currentUserId: 600, currentUserName: 'big_contributor' };

// ============================================================ animated WebP / PNG

test('animated WebP/PNG: the owner\'s script marks them when saving, a plain PNG is not marked', async () => {
  const h = await page({ profile: { bio: 'x' }, ...own });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  const [pfp, left, right] = [...modal.querySelectorAll('input[type="text"]')].filter((i) => /post #123/.test(i.placeholder));
  pfp.value = 'post #204'; // since 1.5.0 pictures are linked as a post / asset; the script finds their files (the same WEBP / APNG / PNG)
  left.value = 'post #221';
  right.value = 'post #238';
  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  const stored = (await serverProfile(h, 600)).profile;
  assert.equal(stored.pfp_animated, true);
  assert.equal(stored.banner_left_animated, true);
  assert.equal(stored.banner_right_animated, undefined);
  assert.ok(h.log.danbooru.some((d) => d.url.includes('search%5Bmd5%5D=' + 'cc'.repeat(16))), 'it asked Danbooru about the file');
});

test('animated WebP/PNG: shown animated to everybody when the owner may share it', async () => {
  const h = await page({ profile: { bio: 'hi', pfp: WEBP, pfp_animated: true, banner_left: APNG, banner_left_animated: true, banner_right: PNG } });
  const root = await layout(h);
  assert.equal(root.querySelector('.dpc-pfp img').getAttribute('src'), WEBP);
  assert.equal(root.querySelector('.dpc-banner-left img').getAttribute('src'), APNG);
  assert.match(root.querySelector('.dpc-banner-right img').getAttribute('src'), /\.png$/);
});

test('animated WebP/PNG: a Member cannot have them (server), and an old profile without the mark still shows a still', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts' });
  const c = makeClient(h.env);
  await c.call('POST', '/api/passkey/request', { user_id: 500 });
  const key = h.danbooru.lastPasskey();
  const refused = await c.call('POST', '/api/profile', { user_id: 500, passkey: key, profile: { pfp: WEBP, pfp_animated: true } });
  assert.equal(refused.status, 422);
  assert.match(JSON.stringify(refused.data), /animated/i);

  // saved before 1.3.0 (no mark): the first picture shown is the still 360x360 version, as before
  const h2 = await page({ profile: { bio: 'hi', pfp: WEBP } });
  const root = await layout(h2);
  assert.equal(root.querySelector('.dpc-pfp img').getAttribute('src'), 'https://cdn.donmai.us/360x360/cc/cc/' + 'cc'.repeat(16) + '.jpg');
});

// ============================================================ navigation bar

test('music player sits in the navigation bar, next to the script buttons, and closes completely', async () => {
  const h = await page({ profile: { bio: 'hello', bgm: MP4 } });
  await layout(h);
  const box = await until(() => h.doc.querySelector('#dpc-bgm'), 'music box');
  assert.ok(box.closest('#main-menu'), 'inside the navigation bar');
  assert.ok(box.classList.contains('dpc-bgm-nav'));
  assert.equal(box.dataset.state, 'ask');
  assert.match(box.textContent, /Profile music/);
  // 2.2.0: our buttons sit in one group ("Profile Customizer") whose flyout holds them; the music box stays outside the group
  const label = (n) => (n.id === 'dpc-bgm' ? 'music' : n.classList.contains('dpc-nav-version') ? 'version' : n.classList.contains('dpc-nav-fly') ? `[${[...n.querySelectorAll('a')].map((a) => a.textContent.trim()).join('|')}]` : n.textContent.trim());
  const items = [...h.doc.querySelectorAll('#main-menu > *, #dpc-nav-row')].map(label);
  assert.deepEqual(items, ['Posts', 'Comments', 'Forum', 'API', 'More »', 'Profile Customizer', 'version', 'music', '[Customize Profile|Customizer setting|Badge Requests|Profile Update Requests|Comments|Forum|Emojis|Report]']);

  box.querySelector('.dpc-bgm-play').click();
  await until(() => box.dataset.state === 'playing', 'playing');
  box.querySelector('.dpc-bgm-close').click();
  assert.equal(h.doc.querySelector('#dpc-bgm'), null);
  assert.deepEqual([...h.doc.querySelectorAll('#main-menu > *, #dpc-nav-row')].map(label), ['Posts', 'Comments', 'Forum', 'API', 'More »', 'Profile Customizer', 'version', '[Customize Profile|Customizer setting|Badge Requests|Profile Update Requests|Comments|Forum|Emojis|Report]']);
});

test('music player falls back to the floating box when the navigation bar is hidden (phone layout)', async () => {
  const h = await page({ profile: { bio: 'hello', bgm: MP4 } });
  // Danbooru hides the whole bar on phones: simulate it before the profile is built
  h.doc.querySelector('#main-menu').style.display = 'none';
  const root = await layout(h);
  assert.ok(root);
  const box = await until(() => h.doc.querySelector('#dpc-bgm'), 'music box');
  assert.equal(box.parentNode, h.doc.body, 'floating box');
  assert.ok(!box.classList.contains('dpc-bgm-nav'));
});

test('the API link can be switched off in the settings', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', path: '/posts', settings: { apiNav: false } });
  assert.equal([...h.doc.querySelectorAll('#main-menu a')].some((a) => a.textContent === 'API'), false);
  const out = await setup({ userId: 500, name: 'plain_member', path: '/posts', currentUserId: '', currentUserName: '' });
  assert.equal([...out.doc.querySelectorAll('#main-menu a')].some((a) => a.textContent === 'API'), false, 'not logged in: no API link');
});

// ============================================================ hosts

test('hosts: Danbooru, Safebooru and Betabooru work; the image server and the test site are left alone', async () => {
  for (const host of ['danbooru.donmai.us', 'safebooru.donmai.us', 'betabooru.donmai.us']) {
    const h = await setup({ userId: 500, name: 'plain_member', path: '/posts', host });
    assert.ok(h.doc.querySelector('.dpc-nav'), host + ' gets the buttons');
  }
  for (const host of ['testbooru.donmai.us', 'cdn.donmai.us']) {
    const h = await setup({ userId: 500, name: 'plain_member', path: '/posts', host });
    assert.equal(h.doc.querySelector('.dpc-nav'), null, host + ' is not touched');
    assert.equal(h.doc.querySelector('#dpc-style'), null);
  }
  // another page on donmai.us that is not Danbooru (no Danbooru navigation bar)
  const other = await setup({ userId: 500, name: 'plain_member', path: '/posts', host: 'docs.donmai.us', markup: '<!doctype html><html><body><h1>hello</h1></body></html>' });
  assert.equal(other.doc.querySelector('#dpc-style'), null);
  assert.equal(other.doc.querySelector('.dpc-nav'), null);
});

// ============================================================ bio embed layouts

test('bio embeds: the owner\'s layout choice is applied to each embed in order', async () => {
  const h = await page({ profile: { bio: '!post #35\n!post #36\n!post #37', bio_embeds: ['center', 'full', 'half'] }, settings: { videoAudioMode: 'never' } });
  const root = await layout(h);
  const bio = root.querySelector('.dpc-bio');
  await until(() => bio.querySelectorAll('.dpc-video').length === 2, 'embeds');
  assert.ok(bio.querySelector('article[data-id="35"]').classList.contains('dpc-emb-center'));
  assert.ok(bio.querySelector('article[data-id="36"]').classList.contains('dpc-emb-full'));
  assert.ok(bio.querySelector('article[data-id="37"]').classList.contains('dpc-emb-half'));
  // embeds still open the post and the real video is still swapped in
  assert.equal(bio.querySelector('article[data-id="36"] video').closest('a').getAttribute('href'), '/posts/36');
});

test('bio embeds: without a choice nothing is changed (Danbooru\'s own layout)', async () => {
  const h = await page({ profile: { bio: '!post #35' } });
  const root = await layout(h);
  const art = await until(() => root.querySelector('.dpc-bio article[data-id="35"]'), 'embed');
  assert.ok(![...art.classList].some((c) => c.startsWith('dpc-emb-')));
});

test('customization window: embed layout rows follow the bio, and the choices and banner shape are saved', async () => {
  const h = await page({ profile: { bio: 'no embeds yet' }, ...own });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  const rows = () => [...modal.querySelectorAll('.dpc-embed-row')].filter((r) => r.style.display !== 'none');
  assert.equal(rows().length, 0);
  assert.match(modal.textContent, /no image embeds yet/);

  const bio = modal.querySelector('textarea');
  bio.value = '!post #35\n!post #36';
  bio.dispatchEvent(new h.w.Event('input'));
  assert.equal(rows().length, 2);
  const [first, second] = rows().map((r) => r.querySelector('select'));
  assert.deepEqual([...first.options].map((o) => o.value), ['left', 'center', 'right', 'full', 'half']);
  first.value = 'full';
  second.value = 'half';
  const shape = modal.querySelector('select[aria-label="Banner shape"]');
  assert.equal(shape.value, '1:2', 'default shape');
  shape.value = '1:3';

  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  const stored = (await serverProfile(h, 600)).profile;
  assert.deepEqual(stored.bio_embeds, ['full', 'half']);
  assert.equal(stored.banner_ratio, '1:3');

  // all back to default: nothing is stored
  first.value = 'left';
  second.value = 'left';
  modalBtn(h, 'Save').click();
  await until(() => h.log.server.filter((s) => s.path === '/api/profile' && s.method === 'POST').length >= 2, 'second save');
  await tick(80);
  assert.equal((await serverProfile(h, 600)).profile.bio_embeds, undefined);
});

// ============================================================ statistics

test('statistics: API Key row is gone, Flags is behind a Reveal button (people who may see it)', async () => {
  const h = await page({ profile: { bio: 'x' }, nativeFlags: 17, apiRow: true });
  const root = await layout(h);
  const stats = root.querySelector('.dpc-stats');
  assert.ok(stats.querySelector('.dpc-stats-inner table.user-statistics'));
  assert.ok(!/API Key/.test(stats.textContent));
  const row = [...stats.querySelectorAll('tr')].find((r) => r.cells[0].textContent === 'Flags');
  const btn = row.querySelector('.dpc-reveal');
  assert.ok(btn);
  assert.equal(getComputedStyleDisplay(row.querySelector('.dpc-flags-real')), 'none');
  assert.ok(!/17/.test(visibleText(row.cells[1])), 'the number is not visible yet');
  btn.click();
  assert.equal(row.querySelector('.dpc-reveal'), null);
  assert.ok(/17/.test(visibleText(row.cells[1])));
  assert.equal(row.cells[1].querySelector('a').getAttribute('href'), '/post_flags', 'the real link is back');
});

function getComputedStyleDisplay(node) { return node.style.display; }
function visibleText(td) { return [...td.childNodes].filter((n) => !(n.style && n.style.display === 'none')).map((n) => n.textContent).join(''); }

test('statistics: people who cannot see the flags see "hidden", or the number the owner shared (no link)', async () => {
  const hidden = await page({ profile: { bio: 'x' } });
  let row = [...(await layout(hidden)).querySelectorAll('.dpc-stats tr')].find((r) => r.cells[0].textContent === 'Flags');
  assert.equal(row.cells[1].textContent, 'hidden');
  assert.deepEqual([...row.parentNode.children].map((r) => r.cells[0].textContent).filter((t) => t !== 'Profile visits').slice(-2), ['Flags', 'Feedback'], 'sits before Feedback like on Danbooru');

  const shared = await page({ profile: { bio: 'x', share_flag_count: true, flag_count: 123 } });
  row = [...(await layout(shared)).querySelectorAll('.dpc-stats tr')].find((r) => r.cells[0].textContent === 'Flags');
  assert.equal(row.cells[1].textContent, '123');
  assert.equal(row.querySelector('a'), null, 'a plain number, no link');
});

test('customization window: "Show my flag count" reads the count from your profile and saves it; unticking removes it', async () => {
  const h = await page({ profile: { bio: 'x' }, ...own, ownFlags: 58 });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  const box = byText(h.doc, '.dpc-modal label', 'Show my flag count').querySelector('input');
  box.checked = true;
  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  let stored = (await serverProfile(h, 600)).profile;
  assert.equal(stored.flag_count, 58);
  assert.equal(stored.share_flag_count, true);

  box.checked = false;
  modalBtn(h, 'Save').click();
  await until(() => h.log.server.filter((s) => s.path === '/api/profile' && s.method === 'POST').length >= 2, 'second save');
  await tick(80);
  stored = (await serverProfile(h, 600)).profile;
  assert.equal(stored.flag_count, undefined);
  assert.equal(stored.share_flag_count, undefined);
});

test('customization window: when the flag count cannot be read nothing is saved and it says why', async () => {
  const h = await page({ profile: { bio: 'x' }, ...own }); // the fake profile page has no Flags row
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  byText(h.doc, '.dpc-modal label', 'Show my flag count').querySelector('input').checked = true;
  modal.querySelector('textarea').value = 'changed';
  modalBtn(h, 'Save').click();
  await until(() => /Could not read your flag count/.test(modal.textContent), 'message');
  assert.equal((await serverProfile(h, 600)).profile.bio, 'x', 'nothing was saved');
});
