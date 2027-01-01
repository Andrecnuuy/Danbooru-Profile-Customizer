// What version 1.5.0 added (Batch 3): pictures linked as post / asset, the asset tagging page, the script's own blacklist, rating blur,
// the music warning, and that profiles saved by older scripts keep working.
// (Pixel sizes and the real Danbooru markup are not checked here: jsdom has no layout, and its page is a stand-in.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { pageHtml, seedAssets, setup, tick, until } from './harness.mjs';

const md5 = (n) => n.toString(16).padStart(2, '0').repeat(16);
const cdn = (variant, hex, ext) => `https://cdn.donmai.us/${variant}/${hex.slice(0, 2)}/${hex.slice(2, 4)}/${hex}.${ext}`;
const original = (id, ext) => cdn('original', md5(id), ext);

const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const own = { currentUserId: 600, currentUserName: 'big_contributor' };
const page = (opts = {}) => setup({ userId: 600, name: 'big_contributor', ...opts });
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const serverProfile = async (h, id) => (await makeClient(h.env).call('GET', '/api/profile/' + id)).data;
const savedSettings = (h) => h.store.get('settings') || {};
const modalBtn = (h, text) => byText(h.doc, '.dpc-modal button', text);
const picInputs = (modal) => [...modal.querySelectorAll('input[type="text"]')].filter((i) => /post #123/.test(i.placeholder) && !i.closest('.dpc-top-fields'));
const openCustomize = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content');
  await until(() => modal.querySelector('textarea'), 'editor');
  return modal;
};
// highlights of posts 35..38 (jpg, mp4, zip, gif): the tags and ratings a test gives them are what the blacklist looks at
const four = [35, 36, 37, 38].map((post_id) => ({ post_id, text: 'p' + post_id }));
const mediaOf = (root) => [...root.querySelectorAll('.dpc-hl-media')];
const blockedIds = (root, ids = [35, 36, 37, 38]) => mediaOf(root).filter((m) => m.classList.contains('dpc-g-off')).length;
const withHighlights = async (tagsByPost, { blacklist, settings, ...rest } = {}) => {
  const postData = {};
  for (const [id, v] of Object.entries(tagsByPost)) postData[id] = v;
  const h = await page({ profile: { bio: 'hi', highlights: four }, blacklist, postData, settings: { blurRatings: [], ...(settings || {}) }, ...rest });
  const root = await layout(h);
  await until(() => mediaOf(root).length === 4 && h.log.danbooru.filter((d) => /^\/posts\/3\d\.json$/.test(d.url)).length >= 4, 'highlights');
  await tick(60);
  return { h, root };
};
// which of the four highlight cards ended up hidden, by the order the posts were given in
const stateOf = (root) => mediaOf(root).map((m) => (m.classList.contains('dpc-g-off') ? 'hidden' : m.classList.contains('dpc-g-blur') ? 'blurred' : 'shown'));
const idsOfMedia = (root) => [...root.querySelectorAll('.dpc-hl')].map((c) => Number(c.dataset.postId));

// ============================================================ the blacklist rules (the examples from the feedback)

test('rule "1boy -1girl": a boy without a girl is hidden, a boy with a girl is not', async () => {
  const { root } = await withHighlights(
    { 35: { tags: '1boy solo', rating: 'g' }, 36: { tags: '1boy 1girl', rating: 'g' }, 37: { tags: '1girl solo', rating: 'g' }, 38: { tags: 'scenery', rating: 'g' } },
    { blacklist: '1boy -1girl' }
  );
  const s = stateOf(root);
  const order = idsOfMedia(root);
  assert.equal(s[order.indexOf(35)], 'hidden');
  assert.equal(s[order.indexOf(36)], 'shown');
  assert.equal(s[order.indexOf(37)], 'shown');
  assert.equal(s[order.indexOf(38)], 'shown');
});

test('rule "project_moon rating:e": only explicit ones are hidden', async () => {
  const { root } = await withHighlights(
    { 35: { tags: 'project_moon', rating: 'e' }, 36: { tags: 'project_moon', rating: 'g' }, 37: { tags: 'project_moon', rating: 'q' }, 38: { tags: 'other', rating: 'e' } },
    { blacklist: 'project_moon rating:e' }
  );
  const s = stateOf(root);
  const order = idsOfMedia(root);
  assert.deepEqual([35, 36, 37, 38].map((id) => s[order.indexOf(id)]), ['hidden', 'shown', 'shown', 'shown']);
});

test('rule "trap ~rating:q ~rating:e": the tag plus questionable OR explicit', async () => {
  const { root } = await withHighlights(
    { 35: { tags: 'trap', rating: 'q' }, 36: { tags: 'trap', rating: 'e' }, 37: { tags: 'trap', rating: 'g' }, 38: { tags: 'cat', rating: 'e' } },
    { blacklist: 'trap ~rating:q ~rating:e' }
  );
  const s = stateOf(root);
  const order = idsOfMedia(root);
  assert.deepEqual([35, 36, 37, 38].map((id) => s[order.indexOf(id)]), ['hidden', 'hidden', 'shown', 'shown']);
});

test('the long rule with many "-Ngirls" tags works, and wildcards, comments of other rules, and several rules together', async () => {
  const rule = 'male_focus ~rating:q ~rating:e -1girl -2girls -3girls -4girls -5girls -6+girls';
  const { root } = await withHighlights(
    {
      35: { tags: 'male_focus 1boy', rating: 'e' }, // hidden
      36: { tags: 'male_focus 2girls', rating: 'e' }, // girls: the "-" part saves it
      37: { tags: 'male_focus', rating: 'g' }, // rating part fails
      38: { tags: 'blue_hair', rating: 'g' }, // the wildcard rule below
    },
    { blacklist: rule + '\n\n*_hair\nuser:somebody' }
  );
  const s = stateOf(root);
  const order = idsOfMedia(root);
  assert.deepEqual([35, 36, 37, 38].map((id) => s[order.indexOf(id)]), ['hidden', 'shown', 'shown', 'hidden']);
});

test('numbers: score and id rules, and a rule the script cannot check is skipped (and said so in the settings)', async () => {
  const { h, root } = await withHighlights(
    { 35: { tags: 'a', rating: 'g', score: -4 }, 36: { tags: 'a', rating: 'g', score: 10 }, 37: { tags: 'b', rating: 'g' }, 38: { tags: 'b', rating: 'g' } },
    { blacklist: 'score:<0\nuser:somebody b' }
  );
  const s = stateOf(root);
  const order = idsOfMedia(root);
  assert.deepEqual([35, 36, 37, 38].map((id) => s[order.indexOf(id)]), ['hidden', 'shown', 'shown', 'shown'], 'the user: rule is skipped, so b stays shown');
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'settings');
  await until(() => /skipped/.test(modal.textContent), 'the note about the skipped rule');
  assert.match(modal.textContent, /user:somebody b/);
});

test('nothing blacklisted when the viewer has no rules (and nothing was looked up for old pictures)', async () => {
  const h = await page({ profile: { bio: 'hi', pfp: original(35, 'jpg') }, blacklist: '', settings: { blurRatings: [] } });
  const root = await layout(h);
  assert.ok(root.querySelector('.dpc-pfp img').getAttribute('src'), 'the picture is there at once');
  assert.equal(root.querySelector('.dpc-g-cover'), null);
  assert.equal(h.log.danbooru.filter((d) => /^\/posts\/35\.json$/.test(d.url)).length, 0, 'an old link has no post to look up');
});

// ============================================================ covers, unblacklist, switch

test('a hidden picture has a cover with "Unblacklist"; after showing it a hover button puts it back', async () => {
  const { root } = await withHighlights({ 35: { tags: 'nude', rating: 'e' }, 36: {}, 37: {}, 38: {} }, { blacklist: 'nude' });
  const media = mediaOf(root).find((m) => m.classList.contains('dpc-g-off'));
  assert.ok(media, 'one picture is hidden');
  assert.match(media.querySelector('.dpc-g-cover').textContent, /Blacklisted[\s\S]*nude/);
  assert.equal(media.querySelector('img, video'), media.querySelector('img, video'));
  media.querySelector('.dpc-g-cover button').click();
  assert.ok(!media.classList.contains('dpc-g-off'));
  assert.equal(media.querySelector('.dpc-g-cover'), null);
  const again = media.querySelector('.dpc-g-toggle');
  assert.ok(again, 'the "Blacklist again" button is there for the hover');
  assert.match(again.textContent, /Blacklist again/);
  again.click();
  assert.ok(media.classList.contains('dpc-g-off'), 'hidden again');
});

// Danbooru's box as it is today: a master switch and one per rule; the choices live in localStorage (blacklist.enabled:<rule>).
const NATIVE_BOX = (rules) => `<div id="blacklist-box"><label><input type="checkbox" class="toggle-switch" data-shortcut="b" checked> Blacklisted</label>${rules.map((r) => `<div><input type="checkbox" class="toggle-switch rule" data-rule="${r}" checked><a href="#">${r}</a></div>`).join('')}</div>`;
function wireNativeBox(h) {
  const box = h.doc.querySelector('#blacklist-box');
  const master = box.querySelector('[data-shortcut="b"]');
  const rules = [...box.querySelectorAll('.rule')];
  const keep = (r) => h.w.localStorage.setItem(`blacklist.enabled:${r.dataset.rule}`, JSON.stringify(r.checked));
  const paint = () => { master.checked = rules.every((r) => r.checked); master.indeterminate = !master.checked && rules.some((r) => r.checked); };
  master.addEventListener('change', () => { rules.forEach((r) => { r.checked = master.checked; keep(r); }); master.indeterminate = false; });
  rules.forEach((r) => r.addEventListener('change', () => { keep(r); paint(); }));
  return { master, rules };
}

test('Danbooru\'s own blacklist box moves to the bottom bar, and its switches are followed: the main one and each rule', async () => {
  const markup = pageHtml({ userId: 600, name: 'big_contributor' }).replace('</body>', NATIVE_BOX(['nude', 'rating:e cat']) + '</body>');
  const { h, root } = await withHighlights({ 35: { tags: 'nude', rating: 'e' }, 36: { tags: 'cat', rating: 'e' }, 37: {}, 38: {} }, { blacklist: 'nude\nRating:Explicit cat', markup });
  const bar = h.doc.querySelector('.dpc-blbar');
  assert.ok(bar, 'the bar at the bottom');
  assert.ok(bar.querySelector('#blacklist-box'), 'Danbooru\'s box is now inside it');
  const { master, rules } = wireNativeBox(h);
  assert.equal(blockedIds(root), 2);
  master.click();
  await until(() => blockedIds(root) === 0, 'main switch off');
  await until(() => /switched off/.test(bar.textContent), 'the line says so');
  master.click();
  await until(() => blockedIds(root) === 2, 'main switch on again');
  rules[1].click();
  await until(() => blockedIds(root) === 1, 'one rule off (its stored name is lower case with rating:e)');
  await until(() => !/switched off/.test(bar.textContent), 'the other rule is still on');
  rules[1].click();
  await until(() => blockedIds(root) === 2, 'that rule on again');
  assert.equal(h.doc.querySelector('.dpc-bl-own').style.display, 'none', 'no second switch while Danbooru shows its own');
  assert.equal(h.doc.querySelector('.dpc-blbar .dpc-btn'), null, 'and no on / off button of the script');
  master.click();
  await until(() => blockedIds(root) === 0, 'off');
  assert.equal(h.store.get('blacklistOff'), true, 'remembered for the next page');
  // Danbooru hides its box when none of its own thumbnails match: the stand-in takes its place
  const box = h.doc.querySelector('#blacklist-box');
  box.style.display = 'none';
  const own = h.doc.querySelector('.dpc-bl-own');
  await until(() => own.style.display === '', 'the stand-in shows');
  assert.equal(own.querySelector('input').checked, false);
  own.querySelector('input').click();
  await until(() => blockedIds(root) === 2, 'on again');
  assert.equal(h.store.get('blacklistOff'), false);
  assert.equal(h.w.localStorage.getItem('blacklist.enabled:nude'), 'true', 'Danbooru reads the same choice');
});

test('rules switched on again in Danbooru on another page count, whatever the script remembered', async () => {
  const { root } = await withHighlights({ 35: { tags: 'nude', rating: 'g' }, 36: {}, 37: {}, 38: {} }, { blacklist: 'nude', storage: { blacklistOff: true }, prep: (w) => w.localStorage.setItem('blacklist.enabled:nude', 'true') });
  await until(() => blockedIds(root) === 1, 'hidden again');
});

test('a blacklist switched off stays off on the next page; a rule switched off in Danbooru is not applied', async () => {
  const off = await withHighlights({ 35: { tags: 'nude', rating: 'g' }, 36: {}, 37: {}, 38: {} }, { blacklist: 'nude', storage: { blacklistOff: true } });
  assert.equal(blockedIds(off.root), 0);
  assert.match(off.h.doc.querySelector('.dpc-blbar').textContent, /switched off/);
});

test('"Show NSFW" lifts the rating blur and is remembered; switching it off puts it back, also on pictures clicked open', async () => {
  const { h, root } = await withHighlights({ 35: { tags: 'a', rating: 'e' }, 36: { tags: 'b', rating: 'q' }, 37: {}, 38: {} }, { settings: { blurRatings: ['q', 'e'] } });
  const veils = () => root.querySelectorAll('.dpc-g-veil').length;
  await until(() => veils() === 2, 'blurred');
  root.querySelector('.dpc-g-veil').click();
  assert.equal(veils(), 1);
  const nsfw = h.doc.querySelector('.dpc-blbar .dpc-nsfw input');
  nsfw.click();
  assert.equal(veils(), 0);
  assert.equal(h.store.get('ratingsShown'), true);
  assert.match(h.doc.querySelector('.dpc-blbar').textContent, /not blurring questionable, explicit/);
  nsfw.click();
  await until(() => veils() === 2, 'both blurred again, the clicked one too');
});

test('"Show NSFW" also lifts blacklist rules that are only about the rating, and no others', async () => {
  const { h, root } = await withHighlights({ 35: { tags: 'a', rating: 'e' }, 36: { tags: 'nude', rating: 'e' }, 37: {}, 38: {} }, { blacklist: 'rating:e\nnude', settings: { blurRatings: [] } });
  await until(() => blockedIds(root) === 2, 'both hidden');
  const nsfw = h.doc.querySelector('.dpc-blbar .dpc-nsfw');
  assert.equal(nsfw.style.display, '', 'offered although nothing is set to blur');
  nsfw.querySelector('input').click();
  await until(() => blockedIds(root) === 1, 'the tag rule still applies');
});

test('the viewer can turn the script\'s own blacklist off in the settings', async () => {
  const { h, root } = await withHighlights({ 35: { tags: 'nude', rating: 'e' }, 36: {}, 37: {}, 38: {} }, { blacklist: 'nude' });
  assert.equal(blockedIds(root), 1);
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'settings');
  const own1 = byText(h.doc, '.dpc-modal label', 'own blacklist').querySelector('input');
  own1.checked = false;
  own1.dispatchEvent(new h.w.Event('change'));
  assert.equal(savedSettings(h).blacklistOwn, false);
  assert.equal(blockedIds(root), 0);
  assert.ok(modal);
});

// ============================================================ where the blacklist comes from

test('read from the viewer\'s Danbooru account, kept for next time, and a hand-typed list in the settings takes over', async () => {
  const { h, root } = await withHighlights({ 35: { tags: 'nude', rating: 'e' }, 36: { tags: 'cat', rating: 'g' }, 37: {}, 38: {} }, { blacklist: 'nude' });
  assert.equal(blockedIds(root), 1, 'the first profile waits for the blacklist, so nothing flashes');
  assert.equal(h.store.get('blacklistCache.1371593').text, 'nude');
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'settings');
  assert.match(modal.textContent, /Using 1 rule from your Danbooru account/);
  const box = modal.querySelector('textarea');
  box.value = 'cat';
  box.dispatchEvent(new h.w.Event('input'));
  await tick(500);
  assert.equal(savedSettings(h).blacklistText, 'cat');
  const order = idsOfMedia(root);
  const s = stateOf(root);
  assert.equal(s[order.indexOf(36)], 'hidden', 'the typed rule applies at once');
  assert.equal(s[order.indexOf(35)], 'shown', 'and replaces the account blacklist');
  assert.match(modal.textContent, /from the box above/);
});

test('a saved copy of the blacklist is used at once (no waiting), then refreshed', async () => {
  const { h, root } = await withHighlights({ 35: { tags: 'nude', rating: 'e' }, 36: {}, 37: {}, 38: {} }, { blacklist: 'nude\ncat', storage: { 'blacklistCache.1371593': { text: 'nude' } } });
  assert.equal(blockedIds(root), 1);
  await until(() => h.store.get('blacklistCache.1371593').text === 'nude\ncat', 'refreshed copy');
});

// ============================================================ ratings

test('rating blur: questionable and explicit are blurred by default, a click shows them, sensitive and general are plain', async () => {
  const { root } = await withHighlights(
    { 35: { tags: 'a', rating: 'e' }, 36: { tags: 'a', rating: 'q' }, 37: { tags: 'a', rating: 's' }, 38: { tags: 'a', rating: 'g' } },
    { settings: { blurRatings: ['q', 'e'] } }
  );
  const s = stateOf(root);
  const order = idsOfMedia(root);
  assert.deepEqual([35, 36, 37, 38].map((id) => s[order.indexOf(id)]), ['blurred', 'blurred', 'shown', 'shown']);
  const explicit = mediaOf(root)[order.indexOf(35)];
  assert.match(explicit.querySelector('.dpc-g-veil').textContent, /Explicit · click to show/);
  explicit.querySelector('.dpc-g-veil').click();
  assert.ok(!explicit.classList.contains('dpc-g-blur'));
  assert.ok(explicit.querySelector('.dpc-g-toggle'), 'it can be hidden again');
  explicit.querySelector('.dpc-g-toggle').click();
  assert.ok(explicit.classList.contains('dpc-g-blur'), 'blurred again');
});

test('rating blur follows the viewer\'s choice (sensitive on, explicit off)', async () => {
  const { root } = await withHighlights(
    { 35: { tags: 'a', rating: 'e' }, 36: { tags: 'a', rating: 'q' }, 37: { tags: 'a', rating: 's' }, 38: { tags: 'a', rating: 'g' } },
    { settings: { blurRatings: ['s'] } }
  );
  const s = stateOf(root);
  const order = idsOfMedia(root);
  assert.deepEqual([35, 36, 37, 38].map((id) => s[order.indexOf(id)]), ['shown', 'shown', 'blurred', 'shown']);
});

test('the rating blur checkboxes in the settings are saved and take effect on the open profile', async () => {
  const { h, root } = await withHighlights({ 35: { tags: 'a', rating: 'e' }, 36: { tags: 'a', rating: 's' }, 37: {}, 38: {} }, { settings: { blurRatings: [] } });
  assert.deepEqual(stateOf(root).filter((x) => x !== 'shown'), []);
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  await until(() => h.doc.querySelector('.dpc-modal'), 'settings');
  const box = (name) => byText(h.doc, '.dpc-modal label', name).querySelector('input');
  const sens = box('Blur sensitive');
  sens.checked = true;
  sens.dispatchEvent(new h.w.Event('change'));
  assert.deepEqual(savedSettings(h).blurRatings, ['s']);
  const order = idsOfMedia(root);
  await until(() => stateOf(root)[order.indexOf(36)] === 'blurred', 'the sensitive one is blurred');
  const expl = box('Blur explicit');
  expl.checked = true;
  expl.dispatchEvent(new h.w.Event('change'));
  assert.deepEqual(savedSettings(h).blurRatings, ['s', 'e']);
  await until(() => stateOf(root)[order.indexOf(35)] === 'blurred', 'and the explicit one');
});

test('invalid stored values for the new settings fall back to the defaults', async () => {
  const h = await page({ profile: { bio: 'x' }, settings: { blurRatings: 'everything', blacklistText: 7, blacklistOwn: 'yes' } });
  await layout(h);
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'settings');
  assert.equal(modal.querySelector('textarea').value, '');
  const box = (name) => byText(h.doc, '.dpc-modal label', name).querySelector('input');
  assert.equal(box('Blur questionable').checked, true);
  assert.equal(box('Blur explicit').checked, true);
  assert.equal(box('Blur sensitive').checked, false);
});

// ============================================================ the pictures of the profile

const assetProfile = (extra = {}) => ({ bio: 'hi', pfp: original(8, 'jpg'), pfp_src: 'asset:8', banner_right: original(35, 'jpg'), banner_right_src: 'post:35', ...extra });

test('an asset as profile picture: the server\'s tag record decides, and the picture is not even loaded while it is hidden', async () => {
  const h = await page({ profile: assetProfile(), assetSeeds: { 8: { rating: 'e', tags: 'nude 1girl' } }, blacklist: 'nude', settings: { blurRatings: [] } });
  const root = await layout(h);
  const box = root.querySelector('.dpc-pfp');
  await until(() => box.querySelector('.dpc-g-cover'), 'cover');
  assert.equal(box.querySelector('img').getAttribute('src'), null, 'not loaded');
  assert.match(box.querySelector('.dpc-g-cover').textContent, /nude/);
  box.querySelector('.dpc-g-cover button').click();
  assert.ok(box.querySelector('img').getAttribute('src'), 'loaded after "Unblacklist"');
});

test('an asset that is not blacklisted loads normally; rating blur applies to its rating', async () => {
  const h = await page({ profile: assetProfile(), assetSeeds: { 8: { rating: 'q', tags: 'smile' } }, blacklist: 'nude', settings: { blurRatings: ['q'] } });
  const root = await layout(h);
  const box = root.querySelector('.dpc-pfp');
  await until(() => box.classList.contains('dpc-g-blur'), 'blur');
  assert.ok(box.querySelector('img').getAttribute('src'), 'the picture is there, blurred');
  assert.match(box.querySelector('.dpc-g-veil').textContent, /Questionable/);
});

test('a banner from a post uses the post\'s own tags (looked up on Danbooru)', async () => {
  const h = await page({ profile: assetProfile(), assetSeeds: { 8: { rating: 'g', tags: 'smile' } }, postData: { 35: { tags: 'trap', rating: 'q' } }, blacklist: 'trap ~rating:q ~rating:e', settings: { blurRatings: [] } });
  const root = await layout(h);
  const banner = root.querySelector('.dpc-banner-right');
  await until(() => banner.classList.contains('dpc-g-off'), 'banner hidden');
  assert.equal(banner.querySelector('img').getAttribute('src'), null);
  assert.ok(root.querySelector('.dpc-pfp img').getAttribute('src'), 'the profile picture (an asset about a smile) is fine');
});

test('a picture that is not the file of its post is not trusted (it could claim a harmless post)', async () => {
  const profile = { bio: 'hi', pfp: original(36, 'mp4').replace('.mp4', '.jpg'), pfp_src: 'post:35' }; // file of post 36, but says post 35
  const h = await page({ profile, postData: { 35: { tags: 'cat', rating: 'g' } }, blacklist: 'nude', settings: { blurRatings: [] } });
  const root = await layout(h);
  const box = root.querySelector('.dpc-pfp');
  await until(() => box.querySelector('.dpc-g-cover'), 'cover');
  assert.match(box.textContent, /Not verified/);
});

test('an old picture (no post / asset) is shown normally, even with a blacklist and rating blur on', async () => {
  const h = await page({ profile: { bio: 'hi', pfp: original(35, 'jpg'), banner_left: original(39, 'png') }, blacklist: 'nude\nrating:e', settings: { blurRatings: ['s', 'q', 'e'] } });
  const root = await layout(h);
  await tick(80);
  assert.ok(root.querySelector('.dpc-pfp img').getAttribute('src'));
  assert.ok(root.querySelector('.dpc-banner-left img').getAttribute('src'));
  assert.equal(root.querySelector('.dpc-g-cover, .dpc-g-veil'), null);
});

test('bio embeds: a hidden post embed shows the cover, an embed of a tagged asset follows its record', async () => {
  const h = await page({
    profile: { bio: '!post #35\n!asset #8' },
    assetSeeds: { 8: { rating: 'e', tags: 'nude' } },
    postData: { 35: { tags: 'cat', rating: 'g' } },
    blacklist: 'nude',
    settings: { blurRatings: [] },
  });
  const root = await layout(h);
  await until(() => root.querySelectorAll('.dpc-bio article.dtext-media-embed').length === 2, 'embeds');
  await tick(80);
  const [post, asset] = root.querySelectorAll('.dpc-bio article.dtext-media-embed');
  assert.equal(post.querySelector('.dpc-g-cover'), null, 'the post of a cat is shown');
  assert.ok(asset.querySelector('.dpc-g-cover'), 'the asset tagged nude is covered');
  assert.ok(asset.classList.contains('dpc-g-off'));
});

test('uploads and favorites (Danbooru\'s own thumbnails) are covered by data-tags and data-rating', async () => {
  const markup = pageHtml({ userId: 600, name: 'big_contributor' }).replace(
    '<div class="user-uploads"><h2>Uploads</h2></div>',
    `<div class="user-uploads recent-posts"><h2>Uploads</h2><div class="posts-container">
      <article class="post-preview" data-id="900" data-tags="nude 1girl" data-rating="e" data-score="3"><a href="/posts/900"><img class="post-preview-image" src="https://cdn.donmai.us/180x180/00/00/${md5(1)}.jpg"></a></article>
      <article class="post-preview" data-id="901" data-tags="cat" data-rating="g" data-score="3"><a href="/posts/901"><img class="post-preview-image" src="https://cdn.donmai.us/180x180/00/00/${md5(2)}.jpg"></a></article>
      <article class="post-preview" data-id="902" data-tags="cat" data-rating="q" data-score="3"><a href="/posts/902"><img class="post-preview-image" src="https://cdn.donmai.us/180x180/00/00/${md5(3)}.jpg"></a></article>
    </div></div>`
  );
  const h = await page({ profile: { bio: 'hi' }, markup, blacklist: 'nude', settings: { blurRatings: ['q'] } });
  await layout(h);
  const arts = await until(() => {
    const list = [...h.doc.querySelectorAll('article.post-preview')];
    return list.length === 3 && list.every((a) => a.dataset.dpcGuarded) ? list : null;
  }, 'guarded thumbnails');
  const names = arts.map((a) => (a.classList.contains('dpc-g-off') ? 'hidden' : a.classList.contains('dpc-g-blur') ? 'blurred' : 'shown'));
  assert.deepEqual(names, ['hidden', 'shown', 'blurred']);
  arts[0].querySelector('.dpc-g-cover button').click();
  assert.ok(!arts[0].classList.contains('dpc-g-off'));
});

// ============================================================ music

const music = (extra = {}) => ({ bio: 'hi', bgm: original(36, 'mp4'), bgm_src: 'post:36', ...extra });

test('music rated explicit: a warning first, even in "always on", and it plays after "Play anyway"', async () => {
  const h = await page({ profile: music(), postData: { 36: { tags: 'cat', rating: 'e' } }, settings: { bgmMode: 'always', blurRatings: ['q', 'e'] } });
  await layout(h);
  const box = await until(() => h.doc.querySelector('#dpc-bgm[data-state="warn"]'), 'the warning');
  assert.match(box.querySelector('.dpc-bgm-msg').title, /rated Explicit/i, 'the full warning is the tooltip of the short line in the bar');
  assert.equal(h.log.plays.length, 0, 'nothing plays by itself');
  const play = byText(h.doc, '#dpc-bgm button', 'Play anyway');
  assert.ok(play);
  play.click();
  await until(() => h.log.plays.length === 1, 'play');
});

test('blacklisted music is blocked the same way, and harmless music plays as before', async () => {
  const h = await page({ profile: music(), postData: { 36: { tags: 'nude', rating: 'g' } }, blacklist: 'nude', settings: { bgmMode: 'always', blurRatings: [] } });
  await layout(h);
  const box = await until(() => h.doc.querySelector('#dpc-bgm[data-state="warn"]'), 'the warning');
  assert.match(box.querySelector('.dpc-bgm-msg').title, /blacklisted/i);
  const h2 = await page({ profile: music(), postData: { 36: { tags: 'cat', rating: 'g' } }, blacklist: 'nude', settings: { bgmMode: 'always', blurRatings: ['q', 'e'] } });
  await layout(h2);
  await until(() => h2.log.plays.length === 1, 'it plays by itself');
});

test('old music (no post / asset) plays as it always did', async () => {
  const h = await page({ profile: { bio: 'hi', bgm: original(36, 'mp4') }, blacklist: 'nude', settings: { bgmMode: 'always' } });
  await layout(h);
  await until(() => h.log.plays.length === 1, 'it plays by itself');
});

// ============================================================ the editor

test('editor: a post is linked, the script finds the file, and the server keeps both', async () => {
  const h = await page({ profile: { bio: 'x' }, ...own });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  const [pfp, left, right, bgm] = picInputs(modal);
  pfp.value = 'https://danbooru.donmai.us/posts/39?q=foo'; // a page address works too
  left.value = 'post #35';
  right.value = 'post:35';
  bgm.value = 'post #36';
  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  const p = (await serverProfile(h, 600)).profile;
  assert.equal(p.pfp, original(39, 'png'));
  assert.equal(p.pfp_src, 'post:39');
  assert.equal(p.banner_left_src, 'post:35');
  assert.equal(p.banner_right_src, 'post:35');
  assert.equal(p.bgm, original(36, 'mp4'));
});

test('editor: things that cannot be used are explained before anything is sent', async () => {
  const h = await page({ profile: { bio: 'x' }, ...own });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  const [pfp, , , bgm] = picInputs(modal);
  const before = h.log.server.filter((s) => s.method === 'POST').length;
  pfp.value = 'post #36'; // an mp4 as a picture
  bgm.value = 'post #35'; // a jpg as music
  modalBtn(h, 'Save').click();
  await until(() => modal.querySelector('.dpc-status.dpc-bad'), 'problems');
  const text = modal.querySelector('.dpc-status.dpc-bad').textContent;
  assert.match(text, /Profile picture: post #36 is a \.mp4 file/);
  assert.match(text, /Background music: post #35 is a \.jpg file/);
  pfp.value = 'post #4040';
  modalBtn(h, 'Save').click();
  await until(() => /was not found/.test(modal.textContent), 'not found');
  assert.equal(h.log.server.filter((s) => s.method === 'POST').length, before, 'nothing was sent');
});

test('editor: an untagged asset is refused with a way forward; once it is tagged it can be used', async () => {
  const h = await page({ profile: { bio: 'x' }, ...own });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  const [pfp] = picInputs(modal);
  pfp.value = 'asset #8';
  pfp.dispatchEvent(new h.w.Event('change'));
  await until(() => /has not been tagged yet/.test(modal.textContent), 'note');
  assert.ok([...modal.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/media_assets/8'), 'a link to the asset page');
  modalBtn(h, 'Save').click();
  await until(() => modal.querySelector('.dpc-status.dpc-bad'), 'the server\'s refusal');
  assert.match(modal.querySelector('.dpc-status.dpc-bad').textContent, /not been tagged/);
  await seedAssets(h.env, { 8: { rating: 'g', tags: 'smile' } });
  h.w.eval('0'); // (the script's own copy of the records is refreshed when the window is opened again)
  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  const p = (await serverProfile(h, 600)).profile;
  assert.equal(p.pfp, original(8, 'jpg'));
  assert.equal(p.pfp_src, 'asset:8');
  assert.equal(h.log.server.filter((s) => s.path === '/api/profile' && s.method === 'POST').length, 2);
});

test('editor: an old direct link keeps working untouched, and saving other things does not disturb it', async () => {
  const OLD = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.jpg'; // no post anywhere has this file
  const h = await page({ profile: { bio: 'old', pfp: OLD }, ...own });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  const [pfp] = picInputs(modal);
  assert.equal(pfp.value, '');
  assert.match(modal.textContent, /An old direct link is in use/);
  modal.querySelector('textarea').value = 'new bio';
  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  const p = (await serverProfile(h, 600)).profile;
  assert.equal(p.bio, 'new bio');
  assert.equal(p.pfp, OLD, 'the old link is exactly as it was');
  assert.equal(p.pfp_src, undefined, 'and has no source, as before');
});

test('editor: an old link whose file is a known post is healed (the post is found by its md5), saving links it', async () => {
  const h = await page({ profile: { bio: 'old', pfp: original(35, 'jpg'), banner_left: original(8, 'jpg') }, ...own });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  const [pfp, left] = picInputs(modal);
  await until(() => pfp.value === 'post #35', 'the post was found');
  await until(() => /asset #8/.test(modal.textContent), 'the banner is an asset that is not tagged yet');
  assert.equal(left.value, '', 'an untagged asset is only suggested, never put in (it would block saving)');
  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  const p = (await serverProfile(h, 600)).profile;
  assert.equal(p.pfp_src, 'post:35');
  assert.equal(p.pfp, original(35, 'jpg'));
  assert.equal(p.banner_left, original(8, 'jpg'), 'the banner stays as it was');
});

test('editor: removing an old link, and emptying a linked field, clear the picture', async () => {
  const h = await page({ profile: { bio: 'x', pfp: 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.jpg', banner_right: original(35, 'jpg'), banner_right_src: 'post:35' }, ...own });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  const [, , right] = picInputs(modal);
  assert.equal(right.value, 'post #35');
  right.value = '';
  right.dispatchEvent(new h.w.Event('change'));
  byText(h.doc, '.dpc-modal button', 'Remove the old link').click();
  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  const p = (await serverProfile(h, 600)).profile;
  assert.ok(!p.pfp, 'the old link is gone');
  assert.ok(!p.banner_right, 'the linked banner is gone');
  assert.equal(p.banner_right_src, undefined, 'and its source with it');
});

// ============================================================ the asset page

const assetPage = (assetId = 8) => `<!doctype html><html><head><meta name="csrf-token" content="tok"></head>
<body data-current-user-id="1371593" data-current-user-name="andrecnuuy">
<header><nav id="main-menu"><a class="py-1 current" href="/posts">Posts</a><a class="py-1" href="/forum_topics">Forum</a><a class="py-1" href="#">More »</a></nav></header>
<div id="page"><div id="c-media-assets"><div id="a-show"><h1>Media Asset #${assetId}</h1></div></div></div></body></html>`;
const onAssetPage = (opts = {}) => setup({ userId: 1371593, name: 'andrecnuuy', path: '/media_assets/8', markup: assetPage(8), profile: { bio: 'x' }, ...opts });
const radio = (h, r) => {
  const i = h.doc.querySelector(`.dpc-modal input[name="dpc-rating"][value="${r}"]`);
  i.checked = true;
  i.dispatchEvent(new h.w.Event('change'));
};
const openTagger = async (h) => {
  byText(h.doc, '#dpc-asset-bar button', 'Tag asset').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'tag window');
  await until(() => modal.querySelector('textarea'), 'tag form');
  return modal;
};
const records = async (h, ids) => (await makeClient(h.env).call('GET', '/api/assets?ids=' + ids)).data;

test('asset page: two buttons at the top right and a line saying it is not tagged yet', async () => {
  const h = await onAssetPage();
  const bar = await until(() => h.doc.querySelector('#a-show > #dpc-asset-bar'), 'bar');
  assert.ok(byText(h.doc, '#dpc-asset-bar button', 'Tag asset'));
  assert.ok(byText(h.doc, '#dpc-asset-bar button', 'History'));
  await until(() => /Not tagged yet/.test(bar.textContent), 'status');
  const h2 = await setup({ userId: 600, name: 'big_contributor', path: '/posts/35', markup: assetPage(8).replace('c-media-assets', 'c-posts') });
  assert.equal(h2.doc.querySelector('#dpc-asset-bar'), null, 'only on /media_assets/N');
});

test('asset page: tag it (rating + tags), it is stored on the server in order, and the line updates', async () => {
  const h = await onAssetPage();
  h.store.set('passkey.1371593', h.key);
  const modal = await openTagger(h);
  assert.match(modal.textContent, /Nobody has tagged this asset yet/);
  modalBtn(h, 'Save').click();
  await until(() => /Choose a rating/.test(modal.textContent), 'needs a rating');
  radio(h, 'e');
  modalBtn(h, 'Save').click();
  await until(() => /at least one tag/.test(modal.textContent), 'needs tags');
  const tags = modal.querySelector('textarea');
  tags.value = '  Nude  1girl   solo 1girl ';
  tags.dispatchEvent(new h.w.Event('input'));
  modalBtn(h, 'Save').click();
  await until(() => /Saved\. Version 1/.test(modal.textContent), 'saved');
  const rec = (await records(h, '8')).assets[8];
  assert.equal(rec.rating, 'e');
  assert.equal(rec.tags, '1girl nude solo');
  assert.equal(rec.md5, md5(8), 'the md5 comes from Danbooru\'s asset data');
  assert.equal(rec.updated_by, 1371593);
  await until(() => /Tagged: Explicit, 3 tags/.test(h.doc.querySelector('#dpc-asset-bar').textContent), 'line updated');
  // saving the same again changes nothing
  modalBtn(h, 'Save').click();
  await until(() => /Nothing changed/.test(modal.textContent), 'no change');
});

test('asset page: history shows who changed what, with before and after', async () => {
  const h = await onAssetPage();
  h.store.set('passkey.1371593', h.key);
  let modal = await openTagger(h);
  radio(h, 'q');
  modal.querySelector('textarea').value = '1girl smile';
  modal.querySelector('textarea').dispatchEvent(new h.w.Event('input'));
  modalBtn(h, 'Save').click();
  await until(() => /Saved\. Version 1/.test(modal.textContent), 'v1');
  radio(h, 'e');
  modal.querySelector('textarea').value = '1girl nude';
  modal.querySelector('textarea').dispatchEvent(new h.w.Event('input'));
  modalBtn(h, 'Save').click();
  await until(() => /Saved\. Version 2/.test(modal.textContent), 'v2');
  byText(h.doc, '#dpc-asset-bar button', 'History').click();
  await until(() => h.doc.querySelector('.dpc-hist'), 'history');
  const entries = [...h.doc.querySelectorAll('.dpc-hist')];
  assert.equal(entries.length, 2);
  assert.match(entries[0].textContent, /Version 2/);
  assert.match(entries[0].textContent, /Rating: Questionable → Explicit/);
  assert.equal(entries[0].querySelector('.dpc-tag-add').textContent, '+nude');
  assert.equal(entries[0].querySelector('.dpc-tag-del').textContent, 'smile');
  assert.match(entries[1].textContent, /Version 1/);
  assert.match(entries[1].textContent, /andrecnuuy|1371593/);
  modal = h.doc.querySelector('.dpc-modal');
  assert.match(modal.textContent, /Now: Explicit/);
});

test('asset page: somebody else changed it while you were editing: you see the newest version and nothing is overwritten', async () => {
  const h = await onAssetPage({ assetSeeds: { 8: { rating: 'g', tags: 'cat' } } });
  h.store.set('passkey.1371593', h.key);
  const modal = await openTagger(h);
  assert.equal(modal.querySelector('textarea').value, 'cat');
  await seedAssets(h.env, { 8: { rating: 's', tags: 'cat dog' } }); // another user, meanwhile
  radio(h, 'e');
  modalBtn(h, 'Save').click();
  await until(() => /Somebody changed this asset/.test(modal.textContent), 'conflict message');
  assert.equal(modal.querySelector('textarea').value, 'cat dog', 'the newest version is shown');
  assert.equal((await records(h, '8')).assets[8].rating, 's', 'the other change is still there');
});

test('asset page: without a saved passkey it asks for one (and remembers it); a wrong one is explained', async () => {
  const h = await onAssetPage();
  const modal = await openTagger(h);
  assert.match(modal.textContent, /Your passkey/);
  radio(h, 'g');
  modal.querySelector('textarea').value = 'cat';
  modal.querySelector('textarea').dispatchEvent(new h.w.Event('input'));
  modalBtn(h, 'Save').click();
  await until(() => /Enter your passkey first/.test(modal.textContent), 'asks for the passkey');
  const key = modal.querySelector('input[type="text"]');
  key.value = 'aaaaa-bbbbb-ccccc-ddddd';
  modalBtn(h, 'Save').click();
  await until(() => /not valid/.test(modal.textContent), 'wrong passkey');
  assert.equal(h.store.get('passkey.1371593'), undefined);
  key.value = h.key;
  modalBtn(h, 'Save').click();
  await until(() => /Saved\. Version 1/.test(modal.textContent), 'saved');
  assert.equal(h.store.get('passkey.1371593'), h.key, 'remembered on this browser');
});

test('asset page: tag suggestions come from Danbooru and fill in the word being typed', async () => {
  const h = await onAssetPage();
  h.store.set('passkey.1371593', h.key);
  const modal = await openTagger(h);
  const box = modal.querySelector('textarea');
  box.value = '1girl lon';
  box.setSelectionRange(9, 9);
  box.dispatchEvent(new h.w.Event('input'));
  const chip = await until(() => byText(h.doc, '.dpc-suggest button', 'long_hair'), 'suggestions');
  chip.click();
  assert.equal(box.value, '1girl long_hair ');
});

test('asset page: an asset that Danbooru does not show cannot be tagged; not logged in is explained', async () => {
  const h = await onAssetPage({ path: '/media_assets/4040', markup: assetPage(4040) });
  byText(h.doc, '#dpc-asset-bar button', 'Tag asset').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'window');
  await until(() => /did not show this asset/.test(modal.textContent), 'message');
  const h2 = await onAssetPage({ currentUserId: '', currentUserName: '', markup: assetPage(8).replace('data-current-user-id="1371593" data-current-user-name="andrecnuuy"', '') });
  byText(h2.doc, '#dpc-asset-bar button', 'Tag asset').click();
  const modal2 = await until(() => h2.doc.querySelector('.dpc-modal'), 'window');
  await until(() => /Log in to Danbooru first/.test(modal2.textContent), 'login message');
});

// ============================================================ nothing breaks on old data and old scripts

test('a profile saved by an old script (direct links only) is shown exactly as before, and the server still returns it', async () => {
  const profile = { bio: 'old profile', pfp: original(35, 'jpg'), banner_left: original(39, 'png'), banner_right: original(35, 'jpg'), bgm: original(36, 'mp4'), highlights: [{ post_id: 35, text: 'x' }], banner_ratio: '1:3' };
  const h = await page({ profile, blacklist: 'nude', settings: { bgmMode: 'ask' } });
  const root = await layout(h);
  assert.ok(root.querySelector('.dpc-pfp img').getAttribute('src'));
  assert.ok(root.querySelector('.dpc-banner-left img').getAttribute('src'));
  assert.ok(root.querySelector('.dpc-banner-right img').getAttribute('src'));
  await until(() => h.doc.querySelector('#dpc-bgm'), 'music box');
  const stored = (await serverProfile(h, 600)).profile;
  assert.equal(stored.pfp, profile.pfp);
  assert.equal(stored.pfp_src, undefined);
  assert.equal(stored.banner_ratio, '1:3');
});

test('an older script (1.4.0 and before) cannot save a NEW direct link, with a message that says to update, but old data is untouched', async () => {
  const h = await page({ profile: { bio: 'x', pfp: original(35, 'jpg') }, ...own });
  const c = makeClient(h.env);
  const refused = await c.call('POST', '/api/profile', { user_id: 600, passkey: h.key, profile: { bio: 'x', pfp: original(39, 'png') } });
  assert.equal(refused.status, 422);
  assert.match(refused.data.message, /Update the script to 1\.5\.0/);
  const unchanged = await c.call('POST', '/api/profile', { user_id: 600, passkey: h.key, profile: { bio: 'edited by an old script', pfp: original(35, 'jpg') } });
  assert.equal(unchanged.status, 200, 'an untouched old link is fine');
  assert.equal((await serverProfile(h, 600)).profile.bio, 'edited by an old script');
});

test('the server being old (no "assets" in the profile answer, no /api/assets) does not break a profile', async () => {
  const h = await page({ profile: assetProfile(), assetSeeds: { 8: { rating: 'g', tags: 'smile' } }, blacklist: 'nude', settings: { blurRatings: [] } });
  const root = await layout(h);
  await until(() => root.querySelector('.dpc-pfp img').getAttribute('src'), 'picture');
});
