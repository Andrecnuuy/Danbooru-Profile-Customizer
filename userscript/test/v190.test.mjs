// What version 1.9.0 added (Batch 7/8): name styles (level gradient / custom CSS, a viewer default, pictures beside forum names), the report
// button, friends, and the comment section at the bottom of a profile. Everything runs against the real Worker code.
// (Pixel layout is checked by layout-check.mjs; the real Danbooru markup of user links and forum posts is not available here.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { ensureSchema } from '../../server/src/schema.js';
import { pageHtml, seedProfile, setup, tick, until } from './harness.mjs';

const md5 = (n) => n.toString(16).padStart(2, '0').repeat(16);
const cdn = (variant, hex, ext) => `https://cdn.donmai.us/${variant}/${hex.slice(0, 2)}/${hex.slice(2, 4)}/${hex}.${ext}`;
const original = (id, ext) => cdn('original', md5(id), ext);

const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const setValue = (input, value) => { input.value = value; input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true })); input.dispatchEvent(new input.ownerDocument.defaultView.Event('change', { bubbles: true })); };
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const nameCalls = (h) => h.log.server.filter((r) => r.method === 'GET' && r.path === '/api/names');
const socialCalls = (h, path) => h.log.server.filter((r) => r.method === 'POST' && r.path === '/api/social/' + path);
const serverProfile = async (h, id) => (await makeClient(h.env).call('GET', '/api/profile/' + id)).data;
const rowsOf = async (h, text, ...args) => (await h.env.PROFILES_DB.prepare(text).bind(...args).all()).results;
const now = () => Math.floor(Date.now() / 1000);

// ------------------------------------------------------------------ people with name styles

const PINK = { base: { color: '#ff99cc' }, before: { content: '✧ ', color: '#68b1ff' }, after: { content: ' ♡' } };
// 701 custom (+ a profile picture), 702 level gradient, 704 a profile without a name style. 703 and 705 have no profile at all.
const people = async ({ env, danbooru }) => {
  danbooru.add(701, 'sabi_like', 35, 'Contributor');
  danbooru.add(702, 'rainbow_girl', 20, 'Member');
  danbooru.add(703, 'plain_guy', 20, 'Member');
  danbooru.add(704, 'quiet_one', 20, 'Member');
  danbooru.add(705, 'no_data_attr', 20, 'Member');
  await seedProfile(env, danbooru, 701, { bio: 'x', name_style: 'custom', name_css: PINK, pfp: original(35, 'jpg'), pfp_src: 'post:35' });
  await seedProfile(env, danbooru, 702, { bio: 'x', name_style: 'gradient' });
  await seedProfile(env, danbooru, 704, { bio: 'x' });
};

const LINKS = `<div id="names-here">
<a class="user user-contributor" data-user-id="701" href="/users/701">sabi_like</a>
<a class="user user-member" data-user-id="702" href="/users/702">rainbow_girl</a>
<a class="user user-gold" data-user-id="703" href="/users/703">plain_guy</a>
<a class="user user-member" data-user-id="704" href="/users/704">quiet_one</a>
<a class="user user-builder" href="/users/705">no_data_attr</a>
</div>`;
const FORUM = `<article class="forum-post" id="forum_post_9"><div class="author-info"><a class="user user-contributor" data-user-id="701" href="/users/701">sabi_like</a></div><div class="body">hello</div></article>
<article class="forum-post" id="forum_post_10"><div class="author-info"><a class="user user-member" data-user-id="704" href="/users/704">quiet_one</a></div><div class="body">hi</div></article>`;
const withMarkup = (html) => pageHtml({ userId: 500, name: 'plain_member', currentUserId: 500, currentUserName: 'plain_member' }).replace('</body>', html + '</body>');
// 2.1.0: the level gradient is what a name gets when nothing is chosen. Most of these tests are about "no look of its own", so they run with
// Danbooru's own colours chosen on purpose; `fresh: true` leaves the settings as a new install has them.
const NATIVE = { nameDefault: 'native', nameDefaultChosen: true };
const namesPage = ({ fresh, settings, ...opts } = {}) => setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts', markup: withMarkup(LINKS), before: people, ...opts, settings: fresh ? settings : { ...NATIVE, ...(settings || {}) } });
const link = (h, id) => h.doc.querySelector(`#names-here a.user[href="/users/${id}"]`);
const painted = (a) => a.classList.contains('dpc-nm');

// ================================================================== name styles on the page

test('names: a custom look and the level gradient are drawn on every name link, unknown people stay as they are, one request asks for all', async () => {
  const h = await namesPage();
  await until(() => painted(link(h, 701)) && painted(link(h, 702)), 'names painted');
  assert.ok(link(h, 701).classList.contains('dpc-nm-c-701'));
  assert.ok(link(h, 702).classList.contains('dpc-lv-member'), 'gradient of the level class on the link (user-member)');
  for (const id of [703, 704, 705]) assert.ok(!painted(link(h, id)), `${id} keeps Danbooru's look`);

  const rules = h.doc.querySelector('#dpc-name-rules').textContent;
  assert.match(rules, /a\.dpc-nm\.dpc-nm-c-701/);
  assert.match(rules, /#ff99cc/);
  assert.match(rules, /::before/);
  assert.match(rules, /✧/);
  assert.match(rules, /♡/);
  assert.ok(!/dpc-nm-c-702/.test(rules), 'no custom rule for somebody with the gradient');

  const calls = nameCalls(h);
  assert.equal(calls.length, 1, 'one request for the whole page');
  assert.equal(calls[0].search, '?ids=701,702,703,704,705&pfp=1', 'in page order, always with pictures (2.3.0: one answer serves the names, the forum and the hover cards)');
});

test('names: the viewer can choose that names without a look of their own get the level gradient (also for people who do not use the script)', async () => {
  const h = await namesPage({ settings: { nameDefault: 'gradient' } });
  assert.ok(link(h, 701).classList.contains('dpc-lv-contributor'), 'the default is drawn at once, before the server has answered');
  await until(() => link(h, 701).classList.contains('dpc-nm-c-701'), 'the owner\'s own look arrives');
  assert.ok(!link(h, 701).classList.contains('dpc-lv-contributor'), 'a look the owner chose wins over the default');
  assert.ok(link(h, 703).classList.contains('dpc-lv-gold'), 'no profile: the viewer\'s default');
  assert.ok(link(h, 704).classList.contains('dpc-lv-member'), 'a profile without a name style: the viewer\'s default');
  assert.ok(link(h, 705).classList.contains('dpc-lv-builder'), 'a link without data-user-id is found by its address');
  assert.ok(link(h, 702).classList.contains('dpc-lv-member'));
});

test('names: a look that leaves the colour of the name alone (only text around it, or a font) keeps the rank gradient of a viewer who asked for gradients', async () => {
  const before = async (ctx) => {
    await people(ctx);
    await seedProfile(ctx.env, ctx.danbooru, 703, { bio: 'x', name_style: 'custom', name_css: { before: { content: '✧ ', color: '#68b1ff' } } });
  };
  const h = await namesPage({ before, settings: { nameDefault: 'gradient' } });
  await until(() => link(h, 703).classList.contains('dpc-nm-c-703') && link(h, 701).classList.contains('dpc-nm-c-701'), 'the chosen looks');
  assert.ok(link(h, 703).classList.contains('dpc-lv-gold'), 'the text around the name, and the gradient of the level on it');
  assert.ok(!link(h, 701).classList.contains('dpc-lv-contributor'), 'a look with a colour of its own stays as its owner made it');

  const own = await namesPage({ before });
  await until(() => link(own, 703).classList.contains('dpc-nm-c-703'), 'the chosen look');
  assert.ok(!link(own, 703).classList.contains('dpc-lv-gold'), 'a viewer with Danbooru\'s colours gets no gradient');
});

test('names: "show the name styles people chose" off ignores the owners\' looks (no request at all); the master switch does the same', async () => {
  const h = await namesPage({ settings: { nameStyles: false } });
  await tick(300);
  for (const id of [701, 702, 703]) assert.ok(!painted(link(h, id)));
  assert.equal(nameCalls(h).length, 0, 'nothing to ask the server');

  const h2 = await namesPage({ settings: { nameStyles: false, nameDefault: 'gradient' } });
  await tick(150);
  assert.ok(link(h2, 703).classList.contains('dpc-lv-gold'), 'the viewer\'s own default still applies');
  assert.ok(!link(h2, 701).classList.contains('dpc-nm-c-701'));

  const h3 = await namesPage({ settings: { enabled: false } });
  await tick(300);
  for (const id of [701, 702]) assert.ok(!painted(link(h3, id)));
  assert.equal(nameCalls(h3).length, 0);
});

test('names: answers are remembered for a while, so the next page shows the looks at once without asking again', async () => {
  const h1 = await namesPage();
  await until(() => painted(link(h1, 701)), 'first page painted');
  const cache = h1.store.get('nameCache');
  assert.equal(cache.v, 1);
  assert.deepEqual(Object.keys(cache.items).sort(), ['701', '702', '703', '704', '705']);

  const h2 = await setup({ on: h1, userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts', markup: withMarkup(LINKS), storage: { nameCache: cache } });
  assert.ok(painted(link(h2, 701)) && painted(link(h2, 702)), 'drawn straight away');
  await tick(150);
  assert.equal(nameCalls(h2).length, 0, 'nothing asked: the answers are fresh');

  const old = { v: 1, items: Object.fromEntries(Object.entries(cache.items).map(([id, v]) => [id, [v[0] - 3 * 60 * 60 * 1000, v[1], v[2]]])) };
  const h3 = await setup({ on: h1, userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts', markup: withMarkup(LINKS), storage: { nameCache: old } });
  await until(() => nameCalls(h3).length === 1, 'asked again after the time is up');
});

test('names: names that appear later on the page (a loaded list) are drawn too, and only the new ones are asked for', async () => {
  const h = await namesPage();
  await until(() => painted(link(h, 701)), 'first names');
  h.doc.querySelector('#names-here').insertAdjacentHTML('beforeend', '<a class="user user-member" data-user-id="702" href="/users/702" id="late">rainbow_girl</a><a class="user user-gold" data-user-id="706" href="/users/706" id="late2">nobody</a>');
  await until(() => painted(h.doc.querySelector('#late')), 'late name drawn');
  assert.ok(h.doc.querySelector('#late').classList.contains('dpc-lv-member'));
  // (2.3.0) a name that is known is painted at once; the server is asked about the unknown one a moment later
  await until(() => nameCalls(h).length === 2, 'the unknown name is asked for');
  assert.equal(nameCalls(h).length, 2);
  assert.equal(nameCalls(h)[1].search, '?ids=706&pfp=1', 'only the unknown one');
  assert.ok(!painted(h.doc.querySelector('#late2')));
});

test('names: the script\'s own name links (the profile header, friend rows) are not repainted twice', async () => {
  const h = await namesPage();
  await until(() => painted(link(h, 701)), 'names painted');
  const before = link(h, 701).getAttribute('class');
  await tick(400);
  assert.equal(link(h, 701).getAttribute('class'), before, 'stable');
  assert.equal(h.doc.querySelectorAll('#dpc-name-rules').length, 1);
});

// ================================================================== forum: the picture left of the name

test('forum: the profile picture of a script user sits left of the name, and the request asks for pictures', async () => {
  const h = await namesPage({ path: '/forum_topics/1', markup: withMarkup(FORUM), postData: { 35: { tags: 'cat', rating: 'g' } }, blacklist: 'nude', settings: { blurRatings: [] } });
  const post = h.doc.querySelector('#forum_post_9');
  await until(() => post.querySelector('.dpc-fpfp img'), 'picture beside the name');
  assert.ok(post.querySelector('.dpc-fpfp img').getAttribute('src').includes(md5(35)));
  assert.equal(post.querySelector('.dpc-fpfp').nextElementSibling, post.querySelector('a.user'), 'left of the name');
  assert.equal(h.doc.querySelector('#forum_post_10 .dpc-fpfp'), null, 'no picture saved: nothing added');
  assert.match(nameCalls(h)[0].search, /pfp=1/);
  assert.ok(painted(post.querySelector('a.user')), 'and the name still has its look');
});

test('forum: a picture the viewer blacklists is not shown beside the name (only the first letter)', async () => {
  const h = await namesPage({ path: '/forum_topics/1', markup: withMarkup(FORUM), postData: { 35: { tags: 'nude', rating: 'e' } }, blacklist: 'nude', settings: { blurRatings: [] } });
  const post = h.doc.querySelector('#forum_post_9');
  await until(() => post.querySelector('.dpc-fpfp'), 'picture slot');
  await until(() => h.log.danbooru.some((d) => /^\/posts\/35\.json/.test(d.url)), 'the post is looked up');
  await tick(150);
  assert.equal(post.querySelector('.dpc-fpfp img'), null, 'blocked by the blacklist');
  assert.equal(post.querySelector('.dpc-fpfp').textContent, 'S');
});

// ================================================================== settings window

test('settings: the "Names" group has the two defaults (Danbooru\'s own colours are the default, the rank gradient is opt-in), the on/off box and the warning about Danbooru\'s own username CSS', async () => {
  const h = await namesPage({ fresh: true });
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'settings');
  assert.match(modal.textContent, /Names that have no look of their own/);
  assert.match(modal.textContent, /remove that username CSS from your Danbooru settings/);
  const native = modal.querySelector('input[name="dpc-nmd"][value="native"]');
  const grad = modal.querySelector('input[name="dpc-nmd"][value="gradient"]');
  assert.ok(native.checked && !grad.checked, 'Danbooru\'s own colours are the default (2.3.0)');
  assert.match(modal.textContent, /Danbooru's own colours, the default/);
  assert.match(modal.textContent, /two-colour gradient of its rank/);
  assert.ok(!painted(link(h, 703)), 'a fresh install leaves the names as Danbooru draws them');

  grad.click();
  assert.equal((h.store.get('settings') || {}).nameDefault, 'gradient');
  assert.equal((h.store.get('settings') || {}).nameDefaultChosen, true, 'a choice made on purpose is remembered as one');
  await until(() => link(h, 703).classList.contains('dpc-lv-gold'), 'the page follows at once');
  native.click();
  assert.equal((h.store.get('settings') || {}).nameDefault, 'native');
  await until(() => !painted(link(h, 703)), 'Danbooru\'s own colours');
  grad.click();
  await until(() => link(h, 703).classList.contains('dpc-lv-gold'), 'and the gradient again');

  const box = byText(modal, 'label', 'Show the custom name styles people chose').querySelector('input');
  assert.ok(box.checked);
  box.click();
  assert.equal((h.store.get('settings') || {}).nameStyles, false);
  await until(() => !painted(link(h, 701)) || !link(h, 701).classList.contains('dpc-nm-c-701'), 'owners\' looks switched off');
  assert.ok(!link(h, 702).classList.contains('dpc-nm-c-702'));
});

test('settings: a "gradient" that version 2.1.0 / 2.2.x saved along with other settings is not a choice (Danbooru\'s colours now), a chosen one is kept', async () => {
  const old = await namesPage({ fresh: true, settings: { rounded: true, nameDefault: 'gradient' } });
  await tick(150);
  assert.ok(!painted(link(old, 703)), 'saved by accident (it was the default then): the new default applies');
  const chosen = await namesPage({ fresh: true, settings: { nameDefault: 'gradient', nameDefaultChosen: true } });
  assert.ok(link(chosen, 703).classList.contains('dpc-lv-gold'), 'chosen on purpose: the gradient stays');
  const native = await namesPage({ fresh: true, settings: { nameDefault: 'native', nameDefaultChosen: true } });
  await tick(150);
  assert.ok(!painted(link(native, 703)), 'chosen on purpose: Danbooru\'s own colours');
});

// ================================================================== the editor: name style

const ownPage = (opts = {}) => setup({ userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hi' }, rememberKey: true, ...opts });
const openCustomize = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content');
  await until(() => modal.querySelector('textarea'), 'editor');
  return modal;
};
const styleSelect = (modal) => modal.querySelector('select[aria-label="Name style"]');
const styleCss = (modal) => modal.querySelector('textarea[aria-label="Your name style (CSS)"]');
const pressSave = async (h, modal) => {
  byText(modal, 'button', 'Save').click();
  await until(() => /Saved|Nothing changed|Name style|bad|could not/i.test([...modal.querySelectorAll('.dpc-status')].map((n) => n.textContent).join('\n')), 'save result');
};

test('editor: Default (Danbooru\'s colours) / Gradient / Custom, Default is how it starts, and the warning about Danbooru\'s own username CSS', async () => {
  const h = await ownPage();
  const modal = await openCustomize(h);
  const sel = styleSelect(modal);
  assert.deepEqual([...sel.options].map((o) => o.value + ':' + o.textContent), ['default:Default (Danbooru\'s colours)', 'gradient:Gradient', 'custom:Custom']);
  assert.equal(sel.value, 'default');
  const sample = modal.querySelector('.dpc-name-sample');
  assert.ok(sample.classList.contains('user-contributor') && !sample.classList.contains('dpc-nm'), 'the sample shows the colour Danbooru gives the level');
  setValue(sel, 'gradient');
  assert.ok(sample.classList.contains('dpc-lv-contributor'), 'the sample shows the gradient of the level');
  setValue(sel, 'default');
  assert.equal(styleCss(modal).parentElement.style.display, 'none', 'the CSS box only shows for Custom CSS');
  assert.match(modal.textContent, /remove that username CSS from your Danbooru settings/);
  assert.ok(!/\bnull\b|undefined|\[object/.test(modal.textContent), 'no stray words from missing parts');
  setValue(sel, 'custom');
  assert.notEqual(styleCss(modal).parentElement.style.display, 'none');
});

test('editor: the how-to guide opens, shows the person\'s own link and an example that can be used, and the sample follows what is typed', async () => {
  const h = await ownPage();
  const modal = await openCustomize(h);
  setValue(styleSelect(modal), 'custom');
  const guide = modal.querySelector('.dpc-guide');
  assert.ok(guide.hidden, 'closed at first');
  byText(modal, 'button', 'How do I write this?').click();
  assert.ok(!guide.hidden);
  assert.match(guide.textContent, /a\[href="\/users\/600"\]/, 'the person\'s own id in the guide');
  assert.match(guide.textContent, /::before/);
  assert.match(guide.textContent, /up to 16 characters/);
  byText(guide, 'button', 'Use this example').click();
  assert.match(styleCss(modal).value, /a\[href="\/users\/600"\]::before/);
  const sample = modal.querySelector('.dpc-name-sample');
  assert.ok(sample.classList.contains('dpc-nm-sample-x'), 'the sample uses the typed style');
  assert.match(sample.nextElementSibling.textContent, /#ff99cc/);
  byText(modal, 'button', 'How do I write this?').click();
  assert.ok(guide.hidden, 'and closes again');
});

test('editor: sabi-style CSS (own link, ::before / ::after, content, font, colour; "!important" dropped) is saved as a checked structure and shown again as CSS', async () => {
  const h = await ownPage();
  const modal = await openCustomize(h);
  setValue(styleSelect(modal), 'custom');
  setValue(styleCss(modal), 'a[href="/users/600"] {\n  color: #ff99cc !important;\n  font-family: "Comic Sans MS", sans-serif;\n}\na[href="/users/600"]::before {\n  content: "♥ ";\n  color: #68b1ff;\n}\na[href="/users/600"]::after {\n  content: " ~";\n}');
  await pressSave(h, modal);
  assert.match(modal.textContent, /Saved/);
  const body = socialless(h);
  assert.equal(body.length, 1);
  const saved = (await serverProfile(h, 600)).profile;
  assert.equal(saved.name_style, 'custom');
  assert.equal(saved.name_css.base.color, '#ff99cc');
  assert.equal(saved.name_css.before.content, '♥ ');
  assert.equal(saved.name_css.before.color, '#68b1ff');
  assert.equal(saved.name_css.after.content, ' ~');
  assert.ok(!JSON.stringify(saved.name_css).includes('!'), 'no "!important" anywhere');

  // a fresh page shows it again as CSS, and the person's own name is drawn with it
  const h2 = await setup({ on: h, userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', storage: { 'passkey.600': h.key } });
  const root = await layout(h2);
  assert.ok(root.querySelector('.dpc-name').classList.contains('dpc-nm-c-600'));
  const modal2 = await openCustomize(h2);
  assert.equal(styleSelect(modal2).value, 'custom');
  assert.match(styleCss(modal2).value, /a\[href="\/users\/600"\]/);
  assert.match(styleCss(modal2).value, /#ff99cc/);
  assert.match(styleCss(modal2).value, /::before/);
});
const socialless = (h) => h.log.server.filter((r) => r.method === 'POST' && r.path === '/api/profile');

test('editor: CSS for somebody else\'s link, or something that is not allowed, is refused before anything is sent', async () => {
  const h = await ownPage();
  const modal = await openCustomize(h);
  setValue(styleSelect(modal), 'custom');
  setValue(styleCss(modal), 'a[href="/users/999"] { color: red; }');
  assert.match(modal.querySelector('.dpc-name-sample').parentElement.nextElementSibling.textContent, /own|600/i, 'the sample area says what is wrong');
  await pressSave(h, modal);
  assert.match(modal.textContent, /Name style:/);
  assert.equal(socialless(h).length, 0, 'nothing was sent');

  setValue(styleCss(modal), 'a[href="/users/600"] { background: url(https://evil.example/x.png); position: fixed; }');
  await pressSave(h, modal);
  assert.match(modal.textContent, /Name style:/);
  assert.equal(socialless(h).length, 0);

  setValue(styleCss(modal), 'a[href="/users/600"]::before { content: "this is much too long for a name"; }');
  await pressSave(h, modal);
  assert.match(modal.textContent, /Name style:/);
  assert.equal(socialless(h).length, 0);
});

test('editor: Default is what a name gets without a stored style (nothing is saved for it), Gradient and Custom are saved, and switching back to Default removes them', async () => {
  const h = await ownPage();
  let modal = await openCustomize(h);
  assert.equal(styleSelect(modal).value, 'default');
  await pressSave(h, modal);
  let saved = (await serverProfile(h, 600)).profile;
  assert.equal(saved.name_style, undefined, 'the default is not stored');
  assert.equal(saved.name_css, undefined);

  const h2 = await setup({ on: h, userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', storage: { 'passkey.600': h.key } });
  const root = await layout(h2);
  assert.ok(!root.querySelector('.dpc-name').classList.contains('dpc-nm'), 'no style chosen: the profile name is not painted by the script');
  modal = await openCustomize(h2);
  setValue(styleSelect(modal), 'gradient');
  await pressSave(h2, modal);
  saved = (await serverProfile(h2, 600)).profile;
  assert.equal(saved.name_style, 'gradient', 'a gradient the owner chose is stored, so everybody sees it');
  assert.equal(saved.name_css, undefined);

  const h2b = await setup({ on: h, userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', storage: { 'passkey.600': h.key } });
  const rootB = await layout(h2b);
  assert.ok(rootB.querySelector('.dpc-name').classList.contains('dpc-lv-contributor'), 'the profile name has the gradient class of its level');
  modal = await openCustomize(h2b);
  assert.equal(styleSelect(modal).value, 'gradient');
  setValue(styleSelect(modal), 'custom');
  setValue(styleCss(modal), 'a[href="/users/600"] { color: #ff99cc; }');
  await pressSave(h2b, modal);
  saved = (await serverProfile(h2b, 600)).profile;
  assert.equal(saved.name_style, 'custom');

  const h3 = await setup({ on: h, userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', storage: { 'passkey.600': h.key } });
  await layout(h3);
  modal = await openCustomize(h3);
  assert.equal(styleSelect(modal).value, 'custom');
  setValue(styleSelect(modal), 'default');
  await pressSave(h3, modal);
  saved = (await serverProfile(h3, 600)).profile;
  assert.equal(saved.name_style, undefined);
  assert.equal(saved.name_css, undefined);
});

// ================================================================== friends, between two browsers

const withViewer = (viewerId, profile = { bio: 'hi' }) => async ({ env, danbooru, store }) => {
  const key = await seedProfile(env, danbooru, viewerId, profile);
  store.set('passkey.' + viewerId, key);
};
const nameRow = (h) => h.doc.querySelector('.dpc-name-row');
const socialButtons = (h) => [...h.doc.querySelectorAll('.dpc-name-row .dpc-social button')];
const friendsButton = (h) => socialButtons(h)[0]; // "Friends" / "Friends 3" / "Friends (1 request)"
const addButton = (h) => socialButtons(h).filter((b) => !b.classList.contains('dpc-like'))[1]; // "Add friend" ... (not on your own profile)
const modalOf = async (h, text) => until(() => [...h.doc.querySelectorAll('.dpc-modal')].find((m) => m.textContent.includes(text)), `window with "${text}"`);

test('friends: request from one browser, accept in the other, privacy switch, and the list shows to others only when public', async () => {
  // A = big_contributor (600) looks at plain_member's (500) profile
  const a1 = await setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hello' }, before: withViewer(600) });
  const keyOf500 = a1.key;
  await layout(a1);
  const add = await until(() => addButton(a1), 'Add friend button beside the name');
  await until(() => add.textContent === 'Add friend', 'state loaded');
  assert.ok(nameRow(a1).contains(add));
  assert.match(friendsButton(a1).textContent, /^Friends/);
  add.click();
  await until(() => /Request sent/.test(add.textContent), 'request sent');
  assert.equal(socialCalls(a1, 'friend')[0].body.action, 'request');
  assert.equal(socialCalls(a1, 'friend')[0].body.other, 500);

  // B = plain_member looks at his own profile: the button says that one request is waiting
  const b1 = await setup({ on: a1, userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', storage: { 'passkey.500': keyOf500 } });
  await layout(b1);
  const mine = await until(() => friendsButton(b1) && /1 request/.test(friendsButton(b1).textContent) && friendsButton(b1), 'request count on the button');
  assert.equal(addButton(b1), undefined, 'no "Add friend" on your own profile');
  assert.equal(b1.doc.querySelector('.dpc-nav-report'), null, 'no Report on your own profile');
  mine.click();
  const modal = await modalOf(b1, 'Friend requests for you');
  assert.match(modal.textContent, /Friend requests for you \(1\)/);
  assert.ok(!/null|undefined|\[object/.test(modal.textContent), 'no stray words from missing parts');
  assert.match(modal.textContent, /big_contributor/);
  assert.ok(modal.querySelector('a.user[href="/users/600"]'), 'the name links to the profile');
  assert.match(modal.textContent, /Everybody can see my friend list/);
  const publicBox = byText(modal, 'label', 'Everybody can see my friend list').querySelector('input');
  assert.ok(!publicBox.checked, 'private by default');
  byText(modal, 'button', 'Accept').click();
  await until(() => /Your friends \(1\)/.test(modal.textContent), 'accepted');
  assert.ok(!/Friend requests for you/.test(modal.textContent));

  // A looks again: they are friends, the number is public, the list is not
  const a2 = await setup({ on: a1, userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', storage: { 'passkey.600': (await a1.store.get('passkey.600')) } });
  await layout(a2);
  const friendBtn = await until(() => addButton(a2) && /Friends ✓/.test(addButton(a2).textContent) && addButton(a2), 'friends state');
  const count = await until(() => friendsButton(a2) && /^Friends 1$/.test(friendsButton(a2).textContent) && friendsButton(a2), 'public number of friends');
  count.click();
  const privateList = await modalOf(a2, 'keeps the list private');
  assert.ok(!/null|undefined|\[object/.test(privateList.textContent));
  assert.match(privateList.textContent, /keeps the list private/);
  assert.ok(!privateList.querySelector('a.user'));

  // B opens the list to everybody (the window was drawn again after the accept: take the new box)
  byText(modal, 'label', 'Everybody can see my friend list').querySelector('input').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  assert.equal(socialCalls(b1, 'settings')[0].body.friends_public, true);

  const a3 = await setup({ on: a1, userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', storage: { 'passkey.600': a1.store.get('passkey.600') } });
  await layout(a3);
  (await until(() => friendsButton(a3) && /^Friends 1$/.test(friendsButton(a3).textContent) && friendsButton(a3), 'number')).click();
  const publicList = await modalOf(a3, 'Friends (1)');
  assert.ok(!/null|undefined|\[object/.test(publicList.textContent));
  assert.ok(publicList.querySelector('a.user[href="/users/600"]'), 'the friend list: ' + publicList.innerHTML);

  // and A can remove the friend again from the button (the confirmation is answered with yes)
  friendBtn.click();
  await until(() => addButton(a2).textContent === 'Add friend', 'removed');
  assert.equal(socialCalls(a2, 'friend')[0].body.action, 'remove');
});

test('friends: requests can be cancelled and declined, a mutual request makes friends at once', async () => {
  const a = await setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hello' }, before: withViewer(600) });
  await layout(a);
  const add = await until(() => addButton(a), 'button');
  await until(() => add.textContent === 'Add friend', 'loaded');
  add.click();
  await until(() => /Request sent/.test(add.textContent), 'sent');
  add.click();
  await until(() => add.textContent === 'Add friend', 'cancelled');
  assert.equal(socialCalls(a, 'friend')[1].body.action, 'cancel');
  add.click();
  await until(() => /Request sent/.test(add.textContent), 'sent again');

  // the other person declines it
  const b = await setup({ on: a, userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', storage: { 'passkey.500': a.key } });
  await layout(b);
  (await until(() => friendsButton(b) && /1 request/.test(friendsButton(b).textContent) && friendsButton(b), 'waiting request')).click();
  const modal = await modalOf(b, 'Friend requests for you');
  byText(modal, 'button', 'Decline').click();
  await until(() => !/Friend requests for you/.test(modal.textContent), 'declined');
  assert.match(modal.textContent, /Your friends \(0\)/);
});

test('friends: without a passkey the buttons ask to unlock it, and nothing is sent', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hello' } });
  await layout(h);
  const add = await until(() => addButton(h), 'button');
  add.click();
  await until(() => /Unlock your passkey/.test(h.doc.querySelector('.dpc-social .dpc-status').textContent), 'the note');
  assert.equal(socialCalls(h, 'friend').length, 0);
});

test('friends: logged-out visitors see the number but no buttons to add', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: '', currentUserName: '', profile: { bio: 'hello' } });
  await layout(h);
  await tick(150);
  assert.equal(h.doc.querySelector('.dpc-name-row .dpc-social'), null);
  assert.equal(h.doc.querySelector('.dpc-nav-report'), null);
});

// ================================================================== report

const reportProfile = { bio: 'hello !post #35', pfp: original(35, 'jpg'), pfp_src: 'post:35', banner_left: original(39, 'png'), banner_left_src: 'post:39', highlights: [{ post_id: 36, text: 'clip' }] };

test('report: the button is in the menu bar of somebody else\'s profile, lists their pictures, and sends it with the post attached', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', profile: reportProfile, before: withViewer(600) });
  await layout(h);
  const nav = await until(() => h.doc.querySelector('#dpc-nav-row .dpc-nav-report'), 'Report in the menu bar');
  assert.equal(nav.textContent, 'Report');
  nav.click();
  const modal = await modalOf(h, 'Report a picture of plain_member');
  assert.match(modal.textContent, /Report those to Danbooru's staff/, 'rule-breaking pictures go to Danbooru, not here');
  assert.ok(!/null|undefined|\[object/.test(modal.textContent));
  const what = modal.querySelector('select[aria-label="What do you want to report"]');
  const options = [...what.options].map((o) => o.textContent);
  assert.ok(options.some((t) => /Profile picture \(post #35\)/.test(t)));
  assert.ok(options.some((t) => /Left banner \(post #39\)/.test(t)));
  assert.ok(options.some((t) => /Highlighted post 1 \(post #36\)/.test(t)));
  assert.ok(options.some((t) => /Picture in the bio \(post #35\)/.test(t)));
  assert.ok(options[options.length - 1] === 'Something else');

  setValue(what, String([...what.options].findIndex((o) => /Left banner/.test(o.textContent))));
  setValue(modal.querySelector('select[aria-label="What is wrong"]'), 'both');
  setValue(modal.querySelector('textarea'), 'no tags at all');
  byText(modal, 'button', 'Send report').click();
  await until(() => /Report sent/.test(modal.textContent), 'sent');
  assert.match(modal.textContent, /fix its rating and tags yourself/);
  assert.ok(modal.querySelector('a[href="/posts/39"]'), 'a link to the post to fix');

  const sent = socialCalls(h, 'report')[0].body;
  assert.equal(sent.target, 500);
  assert.equal(sent.element, 'banner_left');
  assert.equal(sent.problem, 'both');
  assert.equal(sent.src, 'post:39');
  const rows = await rowsOf(h, 'SELECT reporter_id, target_id, element, src, problem, note, status FROM profile_reports');
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0] }, { reporter_id: 600, target_id: 500, element: 'banner_left', src: 'post:39', problem: 'both', note: 'no tags at all', status: 'open' });
});

test('report: the same report twice is not stored twice, "Something else" takes a post or asset, and a wrong one is caught before sending', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', profile: reportProfile, before: withViewer(600) });
  await layout(h);
  h.doc.querySelector('.dpc-nav-report').click();
  let modal = await modalOf(h, 'Report a picture');
  byText(modal, 'button', 'Send report').click();
  await until(() => /Report sent/.test(modal.textContent), 'first');

  h.doc.querySelector('.dpc-nav-report').click(); // a new window replaces the old one
  modal = await until(() => [...h.doc.querySelectorAll('.dpc-modal')].find((m) => m.textContent.includes('Report a picture') && !/Report sent/.test(m.textContent)), 'fresh window');
  byText(modal, 'button', 'Send report').click();
  await until(() => /already reported this/.test(modal.textContent), 'second');
  assert.equal((await rowsOf(h, 'SELECT id FROM profile_reports')).length, 1, 'stored once');

  const what = modal.querySelector('select[aria-label="What do you want to report"]');
  setValue(what, String(what.options.length - 1));
  const src = modal.querySelector('input[placeholder^="post #123"]');
  assert.notEqual(src.parentElement.style.display, 'none', 'the post field shows for "Something else"');
  setValue(src, 'not a post');
  byText(modal, 'button', 'Send report').click();
  await until(() => /Write it as post #123/.test(modal.textContent), 'caught');
  assert.equal(socialCalls(h, 'report').length, 2, 'nothing more was sent for the wrong post');
});

test('report: without a passkey the window asks to unlock it; nobody gets a Report button on a profile that has no pictures to report... only on script profiles', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', profile: reportProfile });
  await layout(h);
  h.doc.querySelector('.dpc-nav-report').click();
  const modal = await modalOf(h, 'Report a picture');
  assert.match(modal.textContent, /need your passkey/);
  assert.ok(byText(modal, 'button', 'Open Customize Profile'));
  assert.equal(socialCalls(h, 'report').length, 0);

  // a person without a profile is not drawn by the script: no Report button there
  const h2 = await setup({ userId: 501, name: 'no_profile', level: 20, currentUserId: 600, currentUserName: 'big_contributor' });
  await tick(200);
  assert.equal(h2.doc.querySelector('.dpc-nav-report'), null);
});

// ================================================================== the edit pause

test('pause: while the admin has paused a profile, the owner sees why, until when, and cannot save', async () => {
  const h = await ownPage({
    before: async ({ env }) => {
      await ensureSchema(env);
      await env.PROFILES_DB.prepare('INSERT INTO profile_limits (user_id, until, reason, created_at) VALUES (?, ?, ?, ?)').bind(600, now() + 3 * 3600, 'rating missing on a banner', now()).run();
    },
  });
  const modal = await openCustomize(h);
  assert.match(modal.textContent, /Your profile editing is paused until/);
  assert.match(modal.textContent, /rating missing on a banner/);
  assert.match(modal.textContent, /Fix the rating and tags of that post or asset/);
  const save = byText(modal, 'button', 'Save');
  assert.ok(save.disabled, 'Save is off');
  save.click();
  await tick(100);
  assert.equal(socialless(h).length, 0);
});

test('pause: an expired pause is gone', async () => {
  const h = await ownPage({
    before: async ({ env }) => {
      await ensureSchema(env);
      await env.PROFILES_DB.prepare('INSERT INTO profile_limits (user_id, until, reason, created_at) VALUES (?, ?, ?, ?)').bind(600, now() - 60, 'old', now() - 7200).run();
    },
  });
  const modal = await openCustomize(h);
  assert.ok(!/editing is paused/.test(modal.textContent));
  assert.ok(!byText(modal, 'button', 'Save').disabled);
});

// ================================================================== comments

const COMMENTERS = async ({ env, danbooru, store }) => {
  const key = await seedProfile(env, danbooru, 600, { bio: 'hi' });
  store.set('passkey.600', key);
};
const commentsPage = (opts = {}) => setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hello' }, before: COMMENTERS, ...opts });
const box = (h) => h.doc.querySelector('.dpc-comments');
const items = (h) => [...h.doc.querySelectorAll('.dpc-comments .dpc-cm')];

test('comments: the section is the last thing on the profile, empty at first; a comment is written, shown with name and picture slot, and deleted again', async () => {
  const h = await commentsPage();
  const root = await layout(h);
  const section = await until(() => box(h) && !box(h).hidden && box(h), 'comment section');
  assert.equal(section.previousElementSibling, h.doc.querySelector('.dpc-tail'), 'right after the calendar, below everything else');
  assert.equal(section.parentElement.lastElementChild, section);
  assert.ok(!root.contains(section));
  assert.match(section.textContent, /No comments yet/);
  const text = section.querySelector('textarea');
  assert.match(text.placeholder, /Write something to plain_member/);

  setValue(text, 'Hello there!\nNice profile.');
  byText(section, 'button', 'Post comment').click();
  await until(() => items(h).length === 1, 'comment shown');
  assert.equal(socialCalls(h, 'comment')[0].body.profile_id, 500);
  assert.match(items(h)[0].textContent, /Hello there!/);
  const who = items(h)[0].querySelector('a.user');
  assert.equal(who.getAttribute('href'), '/users/600');
  assert.equal(who.textContent, 'big_contributor');
  assert.ok(items(h)[0].querySelector('.dpc-av'), 'a picture slot (the first letter until a picture is known)');
  assert.match(section.querySelector('h2').textContent, /Comments \(1\)/);
  assert.equal(text.value, '', 'the box is emptied');

  items(h)[0].querySelector('.dpc-cm-del').click();
  await until(() => items(h).length === 0, 'deleted');
  assert.equal(socialCalls(h, 'comment/delete').length, 1);
});

test('comments: ten to a page with numbered buttons, newest first', async () => {
  const h = await commentsPage({
    before: async (ctx) => {
      await COMMENTERS(ctx);
      await ensureSchema(ctx.env);
      for (let i = 1; i <= 23; i++) await ctx.env.PROFILES_DB.prepare('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(500, 700 + (i % 3), 'friend_' + (i % 3), 'comment number ' + i, now() - (24 - i) * 60).run();
    },
  });
  await layout(h);
  await until(() => items(h).length === 10, 'first page');
  assert.match(items(h)[0].textContent, /comment number 23/, 'newest first');
  assert.match(items(h)[9].textContent, /comment number 14/);
  const pager = h.doc.querySelector('.dpc-comments .dpc-pager');
  assert.deepEqual([...pager.querySelectorAll('button')].map((b) => b.textContent), ['‹', '1', '2', '3', '›']);
  assert.ok(pager.querySelector('button.dpc-on').textContent === '1');
  assert.match(box(h).querySelector('h2').textContent, /Comments \(23\)/);
  byText(pager, 'button', '3').click();
  await until(() => items(h).length === 3, 'last page');
  assert.match(items(h)[2].textContent, /comment number 1\b/);
  byText(h.doc.querySelector('.dpc-comments .dpc-pager'), 'button', '2').click();
  await until(() => items(h).length === 10 && /comment number 13/.test(items(h)[0].textContent), 'page two');
  // only the author or the profile owner may delete: 600 wrote none of these and does not own the profile
  assert.equal(h.doc.querySelectorAll('.dpc-comments .dpc-cm-del').length, 0);
});

test('comments: the owner can delete anybody\'s comment on their own profile and can write even when comments are off', async () => {
  const h = await commentsPage({
    userId: 600, name: 'big_contributor', level: 35, currentUserId: 600, currentUserName: 'big_contributor', rememberKey: true, profile: { bio: 'hello' }, before: async ({ env }) => {
      await ensureSchema(env);
      await env.PROFILES_DB.prepare('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(600, 701, 'sabi_like', 'rude words', now() - 30).run();
      await env.PROFILES_DB.prepare('INSERT INTO social_settings (user_id, friends_public, comments_on, updated_at) VALUES (?, 0, 0, ?)').bind(600, now()).run();
    },
  });
  await layout(h);
  await until(() => items(h).length === 1, 'the comment');
  assert.ok(box(h).querySelector('textarea'), 'the owner can still write');
  items(h)[0].querySelector('.dpc-cm-del').click();
  await until(() => items(h).length === 0, 'deleted by the owner');
});

test('comments: switched off and empty = the section is not there for visitors; switched off with old comments = they stay readable but nobody can add', async () => {
  const off = await commentsPage({
    before: async (ctx) => {
      await COMMENTERS(ctx);
      await ensureSchema(ctx.env);
      await ctx.env.PROFILES_DB.prepare('INSERT INTO social_settings (user_id, friends_public, comments_on, updated_at) VALUES (?, 0, 0, ?)').bind(500, now()).run();
    },
  });
  await layout(off);
  await until(() => off.log.server.some((r) => r.path === '/api/comments/500'), 'the section asked');
  await tick(100);
  assert.ok(box(off).hidden, 'hidden: nothing to read, nothing to write');

  const old = await commentsPage({
    before: async (ctx) => {
      await COMMENTERS(ctx);
      await ensureSchema(ctx.env);
      await ctx.env.PROFILES_DB.prepare('INSERT INTO social_settings (user_id, friends_public, comments_on, updated_at) VALUES (?, 0, 0, ?)').bind(500, now()).run();
      await ctx.env.PROFILES_DB.prepare('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(500, 701, 'sabi_like', 'an old comment', now() - 90).run();
    },
  });
  await layout(old);
  await until(() => items(old).length === 1, 'the old comment');
  assert.ok(!box(old).hidden);
  assert.match(box(old).textContent, /Comments are switched off on this profile/);
  assert.equal(box(old).querySelector('textarea'), null);
});

test('comments: without a passkey the list can be read, and the form asks for the passkey instead', async () => {
  const h = await setup({
    userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hello' }, before: async ({ env }) => {
      await ensureSchema(env);
      await env.PROFILES_DB.prepare('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(500, 701, 'sabi_like', 'readable', now() - 30).run();
    },
  });
  await layout(h);
  await until(() => items(h).length === 1, 'the comment');
  assert.equal(box(h).querySelector('textarea'), null);
  assert.match(box(h).textContent, /Writing comments needs your passkey/);
  assert.ok(byText(box(h), 'button', 'Open Customize Profile'));
});

test('comments: too long or too many lines are caught before sending; names in comments get their look too', async () => {
  const h = await commentsPage({
    before: async (ctx) => {
      await people(ctx);
      await COMMENTERS(ctx);
      await ensureSchema(ctx.env);
      await ctx.env.PROFILES_DB.prepare('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(500, 701, 'sabi_like', 'pink please', now() - 30).run();
    },
  });
  await layout(h);
  await until(() => items(h).length === 1, 'the comment');
  const a = items(h)[0].querySelector('a.user');
  await until(() => a.classList.contains('dpc-nm-c-701'), 'the commenter\'s own look is drawn on the name in the list');

  const text = box(h).querySelector('textarea');
  setValue(text, 'x'.repeat(501));
  byText(box(h), 'button', 'Post comment').click();
  await until(() => /at most 500 characters/.test(box(h).textContent), 'long');
  setValue(text, Array.from({ length: 9 }, (_, i) => 'line ' + i).join('\n'));
  byText(box(h), 'button', 'Post comment').click();
  await until(() => /at most 8 lines/.test(box(h).textContent), 'lines');
  assert.equal(socialCalls(h, 'comment').length, 0);
});

// ================================================================== an older Worker

test('an older Worker (no names, friends or comments): nothing breaks and nothing extra is drawn', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hello' }, oldServer: true, settings: NATIVE, before: withViewer(600), markup: pageHtml({ userId: 500, name: 'plain_member', currentUserId: 600, currentUserName: 'big_contributor' }).replace('</body>', LINKS + '</body>') });
  const root = await layout(h);
  await tick(300);
  assert.ok(root.querySelector('.dpc-name'));
  assert.ok(box(h) === null || box(h).hidden, 'no comment section');
  assert.ok(!painted(link(h, 701)), 'names stay as Danbooru draws them');
  const friends = await until(() => friendsButton(h), 'the friends button is still there');
  assert.ok(friends);
});
