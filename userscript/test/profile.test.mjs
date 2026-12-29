import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedProfile, setup, tick, until } from './harness.mjs';

const U = {
  pfp: 'https://cdn.donmai.us/original/ab/cd/abcdef0123456789abcdef0123456789.png',
  left: 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.jpg',
  right: 'https://cdn.donmai.us/original/12/34/1234567890abcdef1234567890abcdef.jpg',
  gif: 'https://cdn.donmai.us/original/12/34/1234567890abcdef1234567890abcdef.gif',
  mp4: 'https://cdn.donmai.us/original/11/22/112233445566778899aabbccddeeff00.mp4',
};

const FULL = {
  bio: 'Hello there\n!post #35: still caption\n!post #36\n!post #37',
  pfp: U.pfp,
  banner_left: U.left,
  banner_right: U.right,
  highlights: [
    { post_id: 36, text: 'a video' },
    { post_id: 35, text: 'a still' },
    { post_id: 999, text: 'gone' },
  ],
};

async function profilePage(opts = {}) {
  return setup({ userId: 600, name: 'big_contributor', ...opts, profile: opts.profile || FULL });
}

test('nav bar gets the two buttons next to the others', async () => {
  const { doc } = await setup({ userId: 500, name: 'plain_member', path: '/posts' });
  const links = [...doc.querySelectorAll('#main-menu a, #dpc-nav-row a')].map((a) => (/^v\d+\.\d+\.\d+$/.test(a.textContent) ? 'version' : a.textContent));
  // 2.2.0: the script's buttons live in one group button ("Profile Customizer") that opens a row under the bar
  // 2.2.1: the little version button ("v2.2.1") sits right after the group
  assert.deepEqual(links, ['Posts', 'Comments', 'Forum', 'API', 'More »', 'Profile Customizer', 'version', 'Customize Profile', 'Customizer setting', 'Badge Requests', 'Profile Update Requests', 'Comments', 'Forum', 'Emojis']);
  assert.equal(doc.querySelector('a[title="Your Danbooru API keys"]').getAttribute('href'), '/users/1371593/api_keys');
  const nav = doc.querySelector('.dpc-nav');
  assert.ok(!/current/.test(nav.className), 'does not copy the "current" highlight');
});

test('opening a profile always asks the server for that profile', async () => {
  const h = await setup({ userId: 500, name: 'plain_member' });
  // (the navigation bar also asks for the number of open votes, so look for the profile request itself)
  const asked = (hh) => hh.log.server.find((r) => /^\/api\/profile\/\d+$/.test(r.path));
  await until(() => asked(h), 'server request');
  assert.deepEqual(asked(h), { method: 'GET', path: '/api/profile/500', body: null });
  // A different user's page asks for that user, not for the viewer.
  const h2 = await setup({ userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member' });
  await until(() => asked(h2), 'server request');
  assert.equal(asked(h2).path, '/api/profile/600');
  // /profile (your own page) uses your own id.
  const h3 = await setup({ userId: 1371593, name: 'andrecnuuy', path: '/profile' });
  await until(() => asked(h3), 'server request');
  assert.equal(asked(h3).path, '/api/profile/1371593');
});

test('a user without customization keeps the normal Danbooru page (when the viewer turned the empty layout off)', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', settings: { restyleOthers: false } });
  await until(() => h.log.server.length);
  await tick(100);
  assert.equal(h.doc.querySelector('#dpc-root'), null);
  assert.notEqual(h.doc.querySelector('h1').style.display, 'none');
});

test('customized profile: layout, pictures, banners, statistics', async () => {
  const h = await profilePage();
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  const { doc, cdn, md5 } = h;

  // picture: small 360x360 version first, original as the fallback
  const pfp = root.querySelector('.dpc-pfp img');
  assert.equal(pfp.getAttribute('src'), 'https://cdn.donmai.us/360x360/ab/cd/abcdef0123456789abcdef0123456789.jpg');
  pfp.dispatchEvent(new h.w.Event('error'));
  assert.equal(pfp.getAttribute('src'), U.pfp);

  // banners stay full quality, left and right of the content
  // (the banners are as tall as the stage: they live in the stage grid with the content, the highlights strip comes after it;
  //  the calendar is not part of the layout any more: it sits at the very bottom of the page, after the recent uploads / favorites)
  assert.deepEqual([...root.children].map((c) => c.className.split(' ')[0]), ['dpc-stage', 'dpc-hl-below']);
  const kids = [...root.querySelector('.dpc-stage').children].map((c) => c.className.split(' ').slice(0, 2).join(' '));
  assert.deepEqual(kids, ['dpc-banner dpc-banner-left', 'dpc-main', 'dpc-banner dpc-banner-right']);
  assert.ok(root.classList.contains('dpc-both'));
  assert.equal(root.querySelector('.dpc-banner-left img').getAttribute('src'), U.left);
  assert.equal(root.querySelector('.dpc-banner-right img').getAttribute('src'), U.right);

  // name and the original heading
  assert.equal(root.querySelector('.dpc-name').textContent, 'big_contributor');
  assert.equal(doc.querySelector('h1').style.display, 'none');

  // native statistics table sits next to the bio, inside the stats panel
  const stats = root.querySelector('.dpc-stats');
  assert.ok(stats.querySelector('table.user-statistics'));
  assert.ok(stats.textContent.includes('User ID'));
  const row = root.querySelector('.dpc-row');
  assert.deepEqual([...row.children].map((c) => c.className.split(' ')[0] === 'dpc-bio-col' ? 'dpc-bio-col' : c.className.split(' ')[1]), ['dpc-bio-col', 'dpc-stats']);
  assert.ok(row.querySelector('.dpc-bio-col > .dpc-bio'));

  // calendar slot exists and is where Insights will put its calendar
  assert.ok(doc.querySelector('.dpc-tail .dpc-calendar #danbooru-grass-wrapper'));
  const container = doc.querySelector('.dpc-tail').parentElement;
  const tailNode = doc.querySelector('.dpc-tail');
  assert.deepEqual([...container.children].slice([...container.children].indexOf(tailNode) + 1).map((n) => n.className), ['dpc-comments'], 'only the comment section (1.9.0) comes after the calendar');
  assert.ok(!root.contains(doc.querySelector('.dpc-tail')));
});

test('a GIF banner/picture is shown as a still for a user who is not Contributor', async () => {
  const { makeClient } = await import('../../server/test/helpers.mjs');
  const h = await setup({
    userId: 500,
    name: 'plain_member',
    level: 20,
    profile: { bio: 'hi', banner_left: U.left },
    // The admin gives this member a GIF (the admin is not bound by the level gate); the user's level stays Member.
    before: async ({ env, danbooru }) => {
      const a = makeClient(env);
      await a.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
      await a.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
      const r = await a.admin('PUT', 'profile/500', { profile: { bio: 'hi', banner_left: U.gif, pfp: U.gif } });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    },
  });
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  assert.equal(root.querySelector('.dpc-banner-left img').getAttribute('src'), 'https://cdn.donmai.us/720x720/12/34/1234567890abcdef1234567890abcdef.webp');
  assert.equal(root.querySelector('.dpc-pfp img').getAttribute('src'), 'https://cdn.donmai.us/360x360/12/34/1234567890abcdef1234567890abcdef.jpg');
});

test('a GIF banner/picture stays animated for a Contributor', async () => {
  const h = await profilePage({ profile: { bio: 'hi', banner_left: U.gif, pfp: U.gif } });
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  assert.equal(root.querySelector('.dpc-banner-left img').getAttribute('src'), U.gif);
  assert.equal(root.querySelector('.dpc-pfp img').getAttribute('src'), U.gif);
});

test('bio embeds: open in a new tab, videos/ugoira/GIFs swap to real media', async () => {
  const h = await profilePage({ settings: { videoAudioMode: 'never' } });
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  const bio = root.querySelector('.dpc-bio');
  await until(() => bio.querySelectorAll('.dpc-video').length === 2, 'embeds');

  // still image (post 35): Danbooru's own thumbnail stays, its link opens a new tab
  const still = bio.querySelector('article[data-id="35"] a');
  assert.equal(still.getAttribute('href'), '/posts/35');
  assert.equal(still.getAttribute('target'), '_blank');
  assert.ok(still.getAttribute('rel').includes('noopener'));
  assert.ok(bio.querySelector('article[data-id="35"] .caption').textContent.includes('still caption'));

  // video (36): a real video element with the mp4, wrapped in a link to the post
  const v36 = bio.querySelector('article[data-id="36"] video');
  assert.equal(v36.getAttribute('src'), 'https://cdn.donmai.us/original/24/24/24242424242424242424242424242424.mp4');
  assert.equal(v36.closest('a').getAttribute('href'), '/posts/36');
  assert.equal(v36.closest('a').getAttribute('target'), '_blank');
  // ugoira (37): the converted webm
  const v37 = bio.querySelector('article[data-id="37"] video');
  assert.match(v37.getAttribute('src'), /sample-25252525252525252525252525252525\.webm$/);
});

test('a GIF embedded in a bio is swapped to the animated original', async () => {
  const h = await profilePage({ profile: { bio: '!post #38' }, settings: { videoAudioMode: 'never' } });
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  const g = await until(() => root.querySelector('.dpc-bio article[data-id="38"] .dpc-media img'), 'gif embed');
  assert.equal(g.getAttribute('src'), 'https://cdn.donmai.us/original/26/26/26262626262626262626262626262626.gif');
  assert.equal(g.closest('a').getAttribute('href'), '/posts/38');
  assert.equal(g.closest('a').getAttribute('target'), '_blank');
});

test('an asset embed (!asset) opens the asset page and plays webm', async () => {
  const h = await profilePage({ profile: { bio: '!asset #7\n!asset #8' }, settings: { videoAudioMode: 'never' } });
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  const v = await until(() => root.querySelector('.dpc-bio article[data-id="7"] video'), 'asset video');
  assert.equal(v.closest('a').getAttribute('href'), '/media_assets/7');
  assert.equal(v.closest('a').getAttribute('target'), '_blank');
  await until(() => root.querySelector('.dpc-bio article[data-id="8"] a[target="_blank"]'), 'asset link');
  assert.equal(root.querySelector('.dpc-bio article[data-id="8"] a').getAttribute('href'), '/media_assets/8');
});

test('highlights: three cards in order with media and description, unavailable posts handled', async () => {
  const h = await profilePage();
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  await until(() => root.querySelectorAll('.dpc-hl').length === 3 && root.querySelectorAll('.dpc-hl-text').length === 3 && root.querySelector('.dpc-hl video'), 'highlights');
  const cards = [...root.querySelectorAll('.dpc-hl')];
  assert.deepEqual(cards.map((c) => c.dataset.postId), ['36', '35', '999']);
  assert.ok(cards[0].querySelector('video'));
  assert.equal(cards[0].querySelector('.dpc-hl-text').textContent, 'a video');
  assert.equal(cards[1].querySelector('.dpc-media a').getAttribute('href'), '/posts/35');
  assert.ok(cards[1].querySelector('img').getAttribute('src').includes('/720x720/'));
  assert.ok(cards[2].textContent.includes('post #999 is not available'));
  // descriptions are rendered without image embeds
  const call = h.log.danbooru.filter((c) => c.url === '/dtext_preview');
  assert.ok(call.length >= 4);
});

test('Insights: its buttons move next to the name (scaled), its calendar goes into the calendar slot', async () => {
  const h = await profilePage();
  // Insights adds its things a bit later than our layout is built
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  const h1 = h.doc.querySelector('h1');
  const span = h.doc.createElement('span');
  span.setAttribute('style', 'display:inline-flex');
  span.innerHTML = '<a class="di-analytics-entry-btn">📊</a><span>Synced: 2,747 / 3,175</span>';
  h1.append(span);
  await until(() => root.querySelector('.dpc-insights span[style*="inline-flex"]'), 'insights span moved');
  assert.match(span.style.transform, /scale\(1\.7\)/);
  // calendar added by Insights to its wrapper lands inside our slot
  const wrapper = h.doc.getElementById('danbooru-grass-wrapper');
  assert.ok(h.doc.querySelector('.dpc-calendar').contains(wrapper));
  const cal = h.doc.createElement('div');
  cal.id = 'danbooru-grass-container';
  cal.textContent = '2,486 contributions in 2026';
  wrapper.append(cal);
  assert.ok(h.doc.querySelector('.dpc-calendar').textContent.includes('2,486 contributions'));
});

test('Insights already ran before the layout: its wrapper is taken apart correctly', async () => {
  const { JSDOM } = await import('jsdom');
  const h = await setup({ userId: 500, name: 'plain_member', settings: { restyleOthers: false } }); // builds nothing: no profile
  await until(() => h.log.server.length);
  // Simulate: Insights wrapped the stats block and added a calendar, THEN a profile appears and the page is rebuilt.
  const stats = h.doc.querySelector('table.user-statistics').parentElement;
  const wrapper = h.doc.createElement('div');
  wrapper.id = 'danbooru-grass-wrapper';
  stats.before(wrapper);
  wrapper.append(stats);
  const cal = h.doc.createElement('div');
  cal.id = 'danbooru-grass-container';
  cal.textContent = 'CALENDAR';
  wrapper.append(cal);
  await seedProfile(h.env, h.danbooru, 500, { bio: 'hi' });
  h.doc.dispatchEvent(new h.w.Event('turbo:load'));
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  assert.ok(root.querySelector('.dpc-stats table.user-statistics'), 'statistics are next to the bio');
  assert.ok(!root.querySelector('.dpc-stats #danbooru-grass-wrapper'), 'wrapper is not inside the stats panel');
  assert.ok(h.doc.querySelector('.dpc-calendar #danbooru-grass-container'), 'calendar moved to the calendar slot');
  void JSDOM;
});

test('the calendar setting hides the calendar slot', async () => {
  const h = await profilePage({ settings: { showCalendar: false } });
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  assert.ok(root.classList.contains('dpc-hide-calendar'));
  const h2 = await profilePage({ settings: { showCalendar: true } });
  const root2 = await until(() => h2.doc.querySelector('#dpc-root'), 'layout');
  assert.ok(!root2.classList.contains('dpc-hide-calendar'));
});

test('master switch off: other people\'s customizations are not shown', async () => {
  const h = await profilePage({ settings: { enabled: false } });
  await tick(150);
  assert.equal(h.doc.querySelector('#dpc-root'), null);
  assert.equal(h.log.server.length, 0);
});

test('a plain-text bio when Danbooru cannot render DText; empty bio message', async () => {
  const h = await profilePage({ profile: { bio: '' } });
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  assert.ok(root.querySelector('.dpc-bio').textContent.includes('No bio yet.'));
});

test('banner layout classes: both, only one side, none', async () => {
  const both = await profilePage({ profile: { banner_left: U.left, banner_right: U.right } });
  assert.ok((await until(() => both.doc.querySelector('#dpc-root'), 'layout')).classList.contains('dpc-both'));
  const l = await profilePage({ profile: { banner_left: U.left } });
  const rl = await until(() => l.doc.querySelector('#dpc-root'), 'layout');
  assert.ok(rl.classList.contains('dpc-only-left'));
  assert.equal(rl.querySelector('.dpc-banner-right'), null);
  const r = await profilePage({ profile: { banner_right: U.right } });
  assert.ok((await until(() => r.doc.querySelector('#dpc-root'), 'layout')).classList.contains('dpc-only-right'));
  const none = await profilePage({ profile: { bio: 'x' } });
  assert.ok((await until(() => none.doc.querySelector('#dpc-root'), 'layout')).classList.contains('dpc-no-banner'));
});

test('the stylesheet divides the width 1/5 banner, 2/5 bio, 1/5 statistics, 1/5 banner', async () => {
  const h = await profilePage();
  await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  const css = h.doc.querySelector('#dpc-style').textContent;
  assert.match(css, /\.dpc-stage \{ display: grid; grid-template-columns: minmax\(0, 1fr\) minmax\(0, 3fr\) minmax\(0, 1fr\);/);
  assert.match(css, /\.dpc-simple \.dpc-stage \{ grid-template-columns: minmax\(0, 3fr\) minmax\(0, 1fr\) minmax\(0, 1fr\); \}/);
  assert.match(css, /\.dpc-row \{ display: grid; grid-template-columns: minmax\(0, 2fr\) minmax\(0, 1fr\);/);
});


test('layout 1.2: up to 4 highlights, banners as tall as the stage, 6-per-row galleries (the real placement is checked in a browser by test/layout-check.mjs)', async () => {
  const h = await profilePage({
    profile: { bio: 'hi', banner_left: U.left, highlights: [35, 36, 37, 38].map((id) => ({ post_id: id, text: 'c' + id })) },
  });
  const root = await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  await until(() => root.querySelectorAll('.dpc-hl').length === 4, 'four highlight cards');
  assert.equal(root.querySelectorAll('.dpc-hl').length, 4);
  // no layout engine in jsdom: the highlights strip below the stage is the safe default
  assert.ok(root.querySelector('.dpc-hl-below > .dpc-highlights.dpc-hl-out'));
  assert.equal(root.querySelector('.dpc-highlights').style.getPropertyValue('--hl-c'), '4');
  assert.ok(h.doc.body.classList.contains('dpc-customized'));
  const css = h.doc.querySelector('#dpc-style').textContent;
  assert.doesNotMatch(css, /\.dpc-banner \{[^}]*(min|max)-height/);
  assert.match(css, /\.dpc-customized \.recent-posts \.posts-container \{ grid-template-columns: repeat\(6, minmax\(0, 1fr\)\) !important; \}/);
  assert.match(css, /\.dpc-customized \.recent-posts \.post-preview-container \{ place-items: center !important;/);
});
