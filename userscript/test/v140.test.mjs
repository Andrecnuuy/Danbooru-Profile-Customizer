// What version 1.4.0 added (Batch 2): the two layout presets, statistics side, the calendar at the very bottom, square corners,
// the empty layout on profiles of people who do not use the script, and the gap-filling structure.
// (Real positions and sizes are checked in a browser by layout-check.mjs: jsdom has no layout.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { setup, tick, until } from './harness.mjs';

const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const page = (opts = {}) => setup({ userId: 600, name: 'big_contributor', ...opts });
const own = { currentUserId: 600, currentUserName: 'big_contributor' };
const L = 'https://cdn.donmai.us/original/11/22/112233445566778899aabbccddeeff00.jpg';
const R = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.jpg';
const openCustomize = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content');
  await until(() => modal.querySelector('textarea'), 'editor');
  return modal;
};
const serverProfile = async (h, id) => (await makeClient(h.env).call('GET', '/api/profile/' + id)).data;
const savedSettings = (h) => h.store.get('settings') || {};

// ============================================================ presets and sides

test('steam preset (default): three slots, a missing banner is just an empty slot', async () => {
  const h = await page({ profile: { bio: 'hi', banner_right: R } });
  const root = await layout(h);
  assert.ok(root.classList.contains('dpc-steam') && !root.classList.contains('dpc-simple'));
  assert.ok(root.classList.contains('dpc-only-right'));
  const css = h.doc.querySelector('#dpc-style').textContent;
  assert.match(css, /\.dpc-stage \{ display: grid; grid-template-columns: minmax\(0, 1fr\) minmax\(0, 3fr\) minmax\(0, 1fr\);/, 'always three slots');
  assert.match(css, /\.dpc-stage > \.dpc-main \{ grid-column: 2;/, 'the profile stays in the middle slot');
  assert.equal(root.querySelector('.dpc-banner-left'), null);
});

test('simplistic preset: profile at the left, only the right banner, no highlights, no left banner, bio embeds are not rendered', async () => {
  const h = await page({ profile: { layout: 'simple', bio: 'hello\n!post #35', banner_left: L, banner_right: R, highlights: [{ post_id: 35, text: 'x' }] } });
  const root = await layout(h);
  await until(() => root.querySelector('.dpc-bio').textContent.includes('hello'), 'bio');
  assert.ok(root.classList.contains('dpc-simple') && !root.classList.contains('dpc-steam'));
  assert.equal(root.querySelector('.dpc-banner-left'), null, 'no left banner');
  assert.equal(root.querySelector('.dpc-banner-right img').getAttribute('src'), R);
  assert.equal(root.querySelector('.dpc-highlights'), null, 'no highlights');
  assert.equal(root.querySelector('.dpc-bio article.dtext-media-embed'), null, 'no embeds in the bio');
  const preview = h.log.danbooru.filter((d) => d.url === '/dtext_preview');
  assert.ok(preview.length >= 1);
  const css = h.doc.querySelector('#dpc-style').textContent;
  assert.match(css, /\.dpc-simple \.dpc-stage \{ grid-template-columns: minmax\(0, 3fr\) minmax\(0, 1fr\) minmax\(0, 1fr\); \}/);
  assert.match(css, /\.dpc-simple \.dpc-stage > \.dpc-main \{ grid-column: 1; \}/);
});

test('switching back to steam brings the kept left banner and highlights back', async () => {
  const profile = { bio: 'hi', banner_left: L, highlights: [{ post_id: 35, text: 'x' }] };
  const h = await page({ profile: { ...profile, layout: 'simple' } });
  assert.equal((await layout(h)).querySelector('.dpc-banner-left'), null);
  const h2 = await page({ profile });
  const root2 = await layout(h2);
  assert.ok(root2.querySelector('.dpc-banner-left'));
  await until(() => root2.querySelector('.dpc-highlights'), 'highlights');
});

test('statistics on the left: the class is set, the right side stays the default', async () => {
  const left = await page({ profile: { bio: 'hi', stats_side: 'left' } });
  assert.ok((await layout(left)).classList.contains('dpc-stats-left'));
  const right = await page({ profile: { bio: 'hi' } });
  assert.ok(!(await layout(right)).classList.contains('dpc-stats-left'));
  const css = left.doc.querySelector('#dpc-style').textContent;
  assert.match(css, /\.dpc-stats-left \.dpc-row > \.dpc-stats \{ order: -1; \}/);
  assert.match(css, /@media \(max-width: 800px\) \{ \.dpc-row, \.dpc-stats-left \.dpc-row \{ grid-template-columns: 1fr; \}/, 'one column on narrow windows');
});

test('the Insights calendar is the very last thing on the page, outside the layout', async () => {
  const h = await page({ profile: { bio: 'hi' } });
  const root = await layout(h);
  const tail = h.doc.querySelector('.dpc-tail');
  assert.ok(tail && !root.contains(tail));
  const after = [...tail.parentElement.children].slice([...tail.parentElement.children].indexOf(tail) + 1);
  assert.ok(after.every((n) => n.classList.contains('dpc-comments')), 'only the comment section (1.9.0) may follow the calendar');
  assert.ok(tail.querySelector('.dpc-calendar'));
});

// ============================================================ the gap under the bio (structure; sizes are in layout-check.mjs)

test('uploads and favorites stay where Danbooru put them when nothing can be filled (no layout in jsdom), and the markers are kept', async () => {
  const markup = `<!doctype html><html><head><meta name="csrf-token" content="t"></head><body data-current-user-id="1" data-current-user-name="v">
<header><nav id="main-menu"><a href="/posts">Posts</a><a href="#">More »</a></nav></header>
<div id="page"><div id="c-users"><div id="a-show"><div>
<h1><a class="user-contributor" href="/users/600">big_contributor</a></h1>
<div><h2>Statistics</h2><table class="user-statistics"><tbody><tr><th>User ID</th><td>600</td></tr><tr><th>Favorites</th><td>12</td></tr></tbody></table></div>
<div class="user-uploads recent-posts"><h2 class="recent-posts-header"><a href="/posts?tags=user:big">Posts</a></h2><div class="post-gallery"><div class="posts-container"><article class="post-preview"></article></div></div></div>
</div></div></div></div></body></html>`;
  const h = await setup({ userId: 600, name: 'big_contributor', markup, profile: { bio: 'hi' } });
  const root = await layout(h);
  await tick(150);
  const uploads = h.doc.querySelector('.user-uploads');
  assert.ok(uploads && !root.contains(uploads), 'uploads are still outside the layout');
  assert.equal(h.doc.querySelector('.dpc-fill'), null, 'no fill block was put on the page');
  assert.equal(root.dataset.dpcPlan, 'plain');
});

// ============================================================ editor

test('editor: layout and statistics position are saved; only non-default values are stored', async () => {
  const h = await page({ profile: { bio: 'x' }, ...own });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  const layoutSel = modal.querySelector('select[aria-label="Profile layout"]');
  const sideSel = modal.querySelector('select[aria-label="Statistics position"]');
  assert.equal(layoutSel.value, 'steam');
  assert.equal(sideSel.value, 'right');
  assert.match(modal.textContent, /Steam profile: banners on both sides/);
  layoutSel.value = 'simple';
  layoutSel.dispatchEvent(new h.w.Event('change'));
  assert.match(modal.textContent, /Simplistic: your profile fills the left part/);
  sideSel.value = 'left';
  byText(h.doc, '.dpc-modal button', 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  let stored = (await serverProfile(h, 600)).profile;
  assert.equal(stored.layout, 'simple');
  assert.equal(stored.stats_side, 'left');
  layoutSel.value = 'steam';
  sideSel.value = 'right';
  byText(h.doc, '.dpc-modal button', 'Save').click();
  await until(() => h.log.server.filter((r) => r.path === '/api/profile' && r.method === 'POST').length === 2, 'second save');
  await until(() => /Saved|Nothing changed/.test(modal.textContent) && !/Saving/.test(modal.textContent), 'second save done');
  stored = (await serverProfile(h, 600)).profile;
  assert.equal(stored.layout, undefined);
  assert.equal(stored.stats_side, undefined);
});

// ============================================================ settings: square corners, empty layout

test('square corners: the setting applies right away, is saved, and is applied on the next page', async () => {
  const h = await page({ profile: { bio: 'hi' } });
  await layout(h);
  assert.ok(!h.doc.body.classList.contains('dpc-square'), 'rounded by default');
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  await until(() => h.doc.querySelector('.dpc-modal'), 'settings');
  const rounded = [...h.doc.querySelectorAll('.dpc-modal input[type="checkbox"]')].find((b) => /Rounded corners/.test(b.parentElement.textContent));
  assert.ok(rounded.checked);
  rounded.checked = false;
  rounded.dispatchEvent(new h.w.Event('change'));
  assert.ok(h.doc.body.classList.contains('dpc-square'));
  assert.equal(savedSettings(h).rounded, false);
  rounded.checked = true;
  rounded.dispatchEvent(new h.w.Event('change'));
  assert.ok(!h.doc.body.classList.contains('dpc-square'));
  const css = h.doc.querySelector('#dpc-style').textContent;
  assert.match(css, /\.dpc-square #dpc-root, \.dpc-square #dpc-root \*[^{]*\{ border-radius: 0 !important; \}/);

  const sq = await page({ profile: { bio: 'hi' }, settings: { rounded: false } });
  await layout(sq);
  assert.ok(sq.doc.body.classList.contains('dpc-square'), 'square from the start when the setting is off');
});

test('empty layout: somebody who does not use the script gets the layout with nothing in it', async () => {
  const h = await setup({ userId: 500, name: 'plain_member' });
  const root = await layout(h);
  assert.ok(root.querySelector('.dpc-stats table.user-statistics'), 'their statistics are in the layout');
  assert.equal(root.querySelector('.dpc-name').textContent, 'plain_member');
  assert.match(root.querySelector('.dpc-bio').textContent, /No bio yet/);
  assert.ok(root.querySelector('.dpc-pfp-ph'), 'placeholder picture');
  assert.equal(root.querySelector('.dpc-banner'), null);
  assert.equal(root.querySelector('.dpc-highlights'), null);
  assert.equal(h.doc.querySelector('h1').style.display, 'none');
  assert.ok(root.classList.contains('dpc-no-banner'));
});

test('empty layout: the viewer can turn it off, and a profile the admin switched off stays native', async () => {
  const off = await setup({ userId: 500, name: 'plain_member', settings: { restyleOthers: false } });
  await until(() => off.log.server.length);
  await tick(100);
  assert.equal(off.doc.querySelector('#dpc-root'), null);

  const disabled = await setup({
    userId: 600, name: 'big_contributor', profile: { bio: 'hello' },
    before: async ({ env }) => { await env.PROFILES_DB.prepare('UPDATE profiles SET disabled = 1 WHERE user_id = ?').bind(600).run(); },
  });
  await until(() => disabled.log.server.length);
  await tick(150);
  assert.equal(disabled.doc.querySelector('#dpc-root'), null, 'a profile the admin switched off is not restyled either');
});

test('the server accepts and stores the new layout fields', async () => {
  const h = await page({ profile: { bio: 'x', layout: 'simple', stats_side: 'left' } });
  const stored = (await serverProfile(h, 600)).profile;
  assert.equal(stored.layout, 'simple');
  assert.equal(stored.stats_side, 'left');
});
