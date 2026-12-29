// What version 2.2.0 added besides the rules and the birthday (see v220.test.mjs): comments with pictures (!post / !asset), the report button on a comment,
// the comment feed, the votes to take a tag out of the badges (and bring it back), the count on the Badge Requests button and the "Profile Customizer"
// group button in the navigation bar. Everything runs against the real Worker code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { seedProfile, setup, tick, until } from './harness.mjs';

const md5 = (n) => n.toString(16).padStart(2, '0').repeat(16);
const ICON_A = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
const ICON_B = 'https://cdn.donmai.us/original/cc/dd/ccddeeff001122334455667788990011.png';
const now = () => Math.floor(Date.now() / 1000);

const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const setValue = (input, value) => { input.value = value; input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true })); input.dispatchEvent(new input.ownerDocument.defaultView.Event('change', { bubbles: true })); };
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const posts = (h, path) => h.log.server.filter((r) => r.method === 'POST' && r.path === path);
const gets = (h, start) => h.log.server.filter((r) => r.method === 'GET' && r.path.startsWith(start));
const settle = async (cond, what, n = 120) => { for (let i = 0; i < n; i += 1) { if (await cond()) return; await tick(15); } throw new Error('timed out waiting for ' + what); };
const rows = async (h, sql, ...args) => (await h.env.PROFILES_DB.prepare(sql).bind(...args).all()).results;

// ================================================================== comments: pictures, report, feed

const COMMENTERS = async ({ env, danbooru, store }) => {
  danbooru.add(701, 'sabi_like', 35, 'Contributor');
  store.set('passkey.600', await seedProfile(env, danbooru, 600, { bio: 'hi' }));
};
const commentsPage = (opts = {}) => setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hello' }, before: COMMENTERS, ...opts });
const box = (h) => h.doc.querySelector('.dpc-comments');
const items = (h) => [...h.doc.querySelectorAll('.dpc-comments .dpc-cm')];
const addComment = (env, profile, author, name, body, ago = 30) => env.PROFILES_DB.prepare('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(profile, author, name, body, now() - ago).run();

test('comments: !post #123 and !asset #123 become pictures (two at most), the text around them stays, and the form says so', async () => {
  const h = await commentsPage();
  await layout(h);
  const section = await until(() => box(h) && !box(h).hidden && box(h), 'comment section');
  assert.match(section.textContent, /Add up to 2 pictures with !post #123 or !asset #123 \(an asset does not need tags; people who see an untagged one have to click to show it\)/);
  const text = section.querySelector('textarea');
  setValue(text, 'look !post #35 and !asset #7 nice');
  byText(section, 'button', 'Post comment').click();
  await until(() => items(h).length === 1, 'comment shown');
  assert.equal(posts(h, '/api/social/comment')[0].body.body, 'look !post #35 and !asset #7 nice');
  const slots = [...items(h)[0].querySelectorAll('.dpc-cm-embed')];
  assert.equal(slots.length, 2, 'both pictures have a place');
  await until(() => slots[0].querySelector('img'), 'the post picture');
  assert.ok(slots[0].querySelector('img').getAttribute('src').includes(md5(35)), 'drawn by Danbooru, from the post');
  await until(() => slots[1].childElementCount > 0, 'the asset picture (it is not tagged: nothing stops it from being embedded)');
  assert.match(items(h)[0].querySelector('.dpc-cm-body').textContent, /look .*and .*nice/);
});

test('comments: a third picture is refused before anything is sent; an old comment with three shows the third as text', async () => {
  const h = await commentsPage({ before: async (ctx) => { await COMMENTERS(ctx); await makeClient(ctx.env).call('GET', '/api/comments/500'); await addComment(ctx.env, 500, 701, 'sabi_like', '!post #35 !post #36 !post #37'); } });
  await layout(h);
  const section = await until(() => box(h) && !box(h).hidden && items(h).length === 1 && box(h), 'comment section');
  assert.equal(items(h)[0].querySelectorAll('.dpc-cm-embed').length, 2, 'two pictures at most');
  assert.match(items(h)[0].querySelector('.dpc-cm-body').textContent, /!post #37/, 'the third stays plain text');
  setValue(section.querySelector('textarea'), '!post #1 !post #2 !asset #3');
  byText(section, 'button', 'Post comment').click();
  await until(() => /at most 2 pictures/.test(section.querySelector('.dpc-status').textContent), 'refusal');
  assert.equal(posts(h, '/api/social/comment').length, 0);
});

test('comments: Report is on other people\'s comments only; the report goes to the server with the reason; a second one says it is waiting', async () => {
  const h = await commentsPage({ before: async (ctx) => { await COMMENTERS(ctx); await makeClient(ctx.env).call('GET', '/api/comments/500'); await addComment(ctx.env, 500, 701, 'sabi_like', 'something rude', 60); await addComment(ctx.env, 500, 600, 'big_contributor', 'my own words', 30); } });
  await layout(h);
  await until(() => box(h) && items(h).length === 2, 'two comments');
  const mine = items(h).find((n) => /my own words/.test(n.textContent));
  const theirs = items(h).find((n) => /something rude/.test(n.textContent));
  assert.ok(!mine.querySelector('.dpc-cm-report'), 'no report button on your own comment');
  theirs.querySelector('.dpc-cm-report').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'report window');
  assert.match(modal.querySelector('h2').textContent, /Report a comment/);
  assert.match(modal.querySelector('.dpc-cm-quote').textContent, /something rude/);
  assert.deepEqual([...modal.querySelectorAll('select option')].map((o) => o.value), ['rude', 'spam', 'picture', 'other']);
  modal.querySelector('select').value = 'picture';
  setValue(modal.querySelector('textarea'), 'the picture has no rating');
  byText(modal, 'button', 'Send report').click();
  await until(() => /Report sent, thank you/.test(modal.textContent), 'sent');
  const sent = posts(h, '/api/social/comment/report')[0].body;
  assert.deepEqual([sent.reason, sent.note], ['picture', 'the picture has no rating']);
  const stored = await rows(h, 'SELECT * FROM comment_reports');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].reporter_id, 600);
  // the same comment again
  byText(modal, 'button', 'Send report').disabled = false;
  byText(modal, 'button', 'Send report').click();
  await until(() => /already reported this comment/.test(modal.textContent), 'second report refused');
  assert.equal((await rows(h, 'SELECT * FROM comment_reports')).length, 1);
});

test('comments: Report without a saved passkey asks to unlock it first', async () => {
  const h = await commentsPage({ before: async (ctx) => { await COMMENTERS(ctx); ctx.store.delete ? ctx.store.delete('passkey.600') : ctx.store.set('passkey.600', ''); await makeClient(ctx.env).call('GET', '/api/comments/500'); await addComment(ctx.env, 500, 701, 'sabi_like', 'something rude'); } });
  await layout(h);
  await until(() => box(h) && items(h).length === 1, 'comment');
  items(h)[0].querySelector('.dpc-cm-report').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'window');
  assert.match(modal.textContent, /need your passkey/);
  assert.ok(byText(modal, 'button', 'Open Customize Profile'));
  assert.equal(posts(h, '/api/social/comment/report').length, 0);
});

test('comment feed: a "Comments" button in the group opens the newest comments of every profile, with filters for yours', async () => {
  const h = await commentsPage({
    path: '/posts',
    before: async (ctx) => {
      await COMMENTERS(ctx);
      await makeClient(ctx.env).call('GET', '/api/comments/500');
      await seedProfile(ctx.env, ctx.danbooru, 500, { bio: 'x' });
      await addComment(ctx.env, 500, 701, 'sabi_like', 'hello from 701 !post #35', 300);
      await addComment(ctx.env, 600, 701, 'sabi_like', 'to you', 200);
      await addComment(ctx.env, 500, 600, 'big_contributor', 'mine', 100);
    },
  });
  const btn = h.doc.querySelector('.dpc-nav-comments');
  assert.ok(btn, 'the button is in the group');
  assert.ok(btn.closest('.dpc-nav-fly'), 'inside the group strip');
  btn.click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'feed window');
  assert.match(modal.querySelector('h2').textContent, /Comments/);
  await until(() => modal.querySelectorAll('.dpc-cm').length === 3, 'three comments');
  const first = [...modal.querySelectorAll('.dpc-cm')];
  assert.match(first[0].textContent, /mine/, 'newest first');
  assert.match(first[2].textContent, /hello from 701/);
  assert.ok(first.every((c) => c.querySelector('.dpc-cm-to')), 'every comment says which profile it is on');
  assert.equal(first[0].querySelector('.dpc-cm-to').getAttribute('href'), '/users/500');
  assert.equal(first[1].querySelector('.dpc-cm-to').getAttribute('href'), '/users/600');
  await until(() => first[2].querySelector('.dpc-cm-embed img'), 'the picture inside a feed comment');
  assert.ok(!first[0].querySelector('.dpc-cm-report'), 'no report on your own comment');
  assert.ok(first[1].querySelector('.dpc-cm-report'), 'a report on somebody else\'s');

  byText(modal, 'button', 'On my profile').click();
  await until(() => modal.querySelectorAll('.dpc-cm').length === 1, 'only the comment on your profile');
  assert.match(modal.querySelector('.dpc-cm').textContent, /to you/);
  assert.ok(gets(h, '/api/comment-feed').some((r) => /profile=600/.test(r.search)));
  byText(modal, 'button', 'Written by me').click();
  await until(() => modal.querySelectorAll('.dpc-cm').length === 1 && /mine/.test(modal.querySelector('.dpc-cm').textContent), 'only your own');
  assert.ok(gets(h, '/api/comment-feed').some((r) => /author=600/.test(r.search)));
  byText(modal, 'button', 'Everybody').click();
  await until(() => modal.querySelectorAll('.dpc-cm').length === 3, 'everybody again');
});

// ================================================================== the group button in the navigation bar

test('navigation: one "Profile Customizer" button opens the script\'s buttons in a row under the bar; picking one closes it again', async () => {
  const h = await commentsPage({ path: '/posts' });
  const group = h.doc.querySelector('.dpc-nav-group');
  const fly = h.doc.querySelector('.dpc-nav-fly');
  assert.ok(group && fly);
  assert.equal(group.textContent.trim(), 'Profile Customizer');
  assert.equal(group.getAttribute('aria-expanded'), 'false');
  assert.ok(!fly.classList.contains('dpc-open'));
  assert.deepEqual([...fly.querySelectorAll('a')].map((a) => a.textContent.trim()), ['Customize Profile', 'Customizer setting', 'Badge Requests', 'Profile Update Requests', 'Comments', 'Forum', 'Emojis']);
  group.click();
  assert.equal(group.getAttribute('aria-expanded'), 'true');
  assert.ok(fly.classList.contains('dpc-open'));
  group.click();
  assert.ok(!fly.classList.contains('dpc-open'), 'the same button closes it');
  group.click();
  byText(fly, 'a', 'Customizer setting').click();
  assert.ok(!fly.classList.contains('dpc-open'), 'a button of the group closes it');
  await until(() => h.doc.querySelector('.dpc-modal'), 'the settings window');
  const css = h.doc.getElementById('dpc-style').textContent;
  assert.match(css, /\.dpc-nav-fly:not\(\.dpc-open\) \{ display: none/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.dpc-nav-fly/);
  assert.equal(fly.previousElementSibling.id, 'main-menu', 'the row is under Danbooru\'s bar');
  // the API link stays outside the group, and so does Danbooru's own menu
  assert.ok(!fly.querySelector('a[title="Your Danbooru API keys"]'));
});

// ================================================================== votes to take a tag out of the badges

const TOP1 = { tag: 'hatsune_miku', category: 'character', name: 'Miku', icon: ICON_A, count: 2500, total: 200000, rank: 1, tier: 'top1' };
const TOP3 = { tag: 'genshin_impact', category: 'copyright', name: 'Genshin', icon: ICON_B, count: 3000, total: 400000, rank: 2, tier: 'top3' };
const own = { currentUserId: 600, currentUserName: 'big_contributor' };
const burPage = (list = [], opts = {}) => setup({
  userId: 600, name: 'big_contributor', ...own, path: '/posts', profile: { bio: 'hi' }, rememberKey: true, fastPace: true, ...opts,
  before: async (ctx) => {
    const c = makeClient(ctx.env);
    for (const b of list) assert.equal((await c.call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: ctx.key, ...b })).status, 200);
    if (opts.before) await opts.before(ctx);
  },
});
const openBur = async (h) => {
  byText(h.doc, '.dpc-nav-fly a', 'Badge Requests').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'badge requests window');
  await until(() => !/Loading/.test(modal.querySelector('.dpc-bur-content').textContent), 'content');
  return modal;
};

test('Badge Requests: "Vote to remove" asks for a vote to take the tag out; the open count shows on the button and the group', async () => {
  const h = await burPage([TOP1]);
  const modal = await openBur(h);
  const row = byText(modal, '.dpc-bur-item', 'Miku');
  byText(row, 'button', 'Vote to remove').click();
  const form = row.querySelectorAll('.dpc-bur-form')[1];
  assert.ok(form && !form.hidden, 'the small form opens');
  setValue(form.querySelector('input'), 'far too common');
  byText(form, 'button', 'Ask to take it out').click();
  await until(() => /Sent\. Everybody can vote for 3 days\. It needs a score of at least 2/.test(form.textContent), 'sent');
  const sent = posts(h, '/api/bur/request')[0].body;
  assert.deepEqual([sent.kind, sent.tag, sent.category, sent.reason], ['exclude', 'hatsune_miku', 'character', 'far too common']);
  // the open vote is counted on "Badge Requests (1)" and on the group button
  await settle(() => h.doc.querySelector('.dpc-nav-bur').textContent === 'Badge Requests (1)', 'the count on the button');
  assert.equal(h.doc.querySelector('.dpc-nav-count').textContent.trim(), '(1)');
  assert.equal(byText(modal, 'button', 'Update requests').textContent, 'Update requests (1)');
  assert.equal(byText(row, 'button', 'Vote to remove').disabled, true, 'one request at a time');

  // the vote itself: what is asked, why, and what it takes
  byText(modal, 'button', 'Update requests').click();
  const card = await until(() => modal.querySelector('.dpc-bur-card'), 'the request card');
  assert.match(card.textContent, /hatsune_miku/);
  assert.match(card.textContent, /Take the tag out of the badges/);
  assert.match(card.textContent, /Reason: far too common/);
  assert.match(card.textContent, /Needs a score of at least 2 \(upvotes minus downvotes\) and mostly upvotes/);
  card.querySelector('.dpc-bur-votes .dpc-vote-up').click();
  await until(() => card.querySelector('.dpc-bur-votes .dpc-vote-up').getAttribute('aria-pressed') === 'true', 'upvoted');
  assert.match(card.querySelector('.dpc-bur-votes .dpc-vote-up').textContent, /1/);
  const stored = await rows(h, 'SELECT kind, tag FROM bur_requests');
  assert.deepEqual(stored.map((r) => [r.kind, r.tag]), [['exclude', 'hatsune_miku']]);
  const votes = await rows(h, 'SELECT * FROM bur_votes WHERE voter_id = 600');
  assert.equal(votes.length, 1, 'the vote is saved');
});

test('Badge Requests: the count is remembered for five minutes and nothing is asked when the script is switched off', async () => {
  const h = await burPage([TOP1], {
    before: async ({ env, danbooru }) => {
      await seedProfile(env, danbooru, 700, { bio: 'x' });
      await makeClient(env).call('GET', '/api/profile/1');
      const t = now();
      env.PROFILES_DB.raw.prepare("INSERT INTO bur_requests (tag, kind, category, reason, new_name, new_icon, old_name, old_icon, requested_by, created_at, ends_at, status) VALUES ('hatsune_miku', 'exclude', 'character', 'x', 'Miku', ?, 'Miku', ?, 700, ?, ?, 'open')").run(ICON_A, ICON_A, t, t + 86400);
    },
  });
  await settle(() => h.doc.querySelector('.dpc-nav-bur').textContent === 'Badge Requests (1)', 'the count from the server');
  assert.equal(gets(h, '/api/bur/count').length, 1);
  assert.equal(h.store.get('burCount').n, 1);
  const off = await burPage([], { settings: { enabled: false } });
  await tick(150);
  assert.equal(gets(off, '/api/bur/count').length, 0, 'switched off: no contact with the server');
  assert.equal(off.doc.querySelector('.dpc-nav-bur').textContent, 'Badge Requests');
});

test('Badge Requests: Excluded tags lists the tags that are out, asks to bring one back, and takes any tag out (not a "commentary" one)', async () => {
  const h = await burPage([TOP3], {
    before: async ({ env }) => {
      await makeClient(env).call('GET', '/api/profile/1');
      env.PROFILES_DB.raw.prepare("INSERT INTO tag_exclusions (tag, category, name, icon, reason, excluded_by, created_at) VALUES ('genshin_impact', 'copyright', 'Genshin', ?, 'too big to mean anything', 'admin', 1)").run(ICON_B);
    },
  });
  const modal = await openBur(h);
  // an excluded badge is marked in the badge list
  assert.match(byText(modal, '.dpc-bur-item', 'Genshin').textContent, /voted out/);
  byText(modal, 'button', 'Excluded tags').click();
  await until(() => /Tags that are out \(1\)/.test(modal.textContent), 'the list');
  assert.match(modal.textContent, /Tags with "commentary" in the name are never badges/);
  const item = byText(modal, '.dpc-bur-item', 'genshin_impact');
  assert.match(item.textContent, /too big to mean anything/);
  byText(item, 'button', 'Vote to bring back').click();
  byText(item, 'button', 'Ask to bring it back').click();
  await until(() => /Sent\. Everybody can vote/.test(item.textContent), 'sent');
  assert.deepEqual([posts(h, '/api/bur/request')[0].body.kind, posts(h, '/api/bur/request')[0].body.tag], ['restore', 'genshin_impact']);

  // a tag with no badge: type it, choose the category, ask
  const tagInput = modal.querySelector('input[aria-label="Tag to take out"]');
  setValue(tagInput, 'Long Hair');
  byText(modal, 'button', 'Next').click();
  const form = await until(() => modal.querySelector('.dpc-field .dpc-bur-form'), 'the form');
  byText(form, 'button', 'Ask to take it out').click();
  await until(() => /Sent\./.test(form.textContent), 'sent');
  const body = posts(h, '/api/bur/request')[1].body;
  assert.deepEqual([body.kind, body.tag, body.category], ['exclude', 'long_hair', 'general']);

  // "commentary" tags need no vote: they can never be badges
  const h2 = await burPage([]);
  const m2 = await openBur(h2);
  byText(m2, 'button', 'Excluded tags').click();
  await until(() => m2.querySelector('input[aria-label="Tag to take out"]'), 'the form');
  setValue(m2.querySelector('input[aria-label="Tag to take out"]'), 'artist_commentary');
  byText(m2, 'button', 'Next').click();
  await until(() => /can never be badges, no vote is needed/.test(m2.textContent), 'told');
  assert.equal(posts(h2, '/api/bur/request').length, 0);
});

// A scan where a voted-out tag is skipped, and a row of the scan can ask for its own tag to be voted out.
const COUNTS = {
  'user:big_contributor': 20000,
  'user:big_contributor genshin_impact': 3000, genshin_impact: 400000,
  'user:big_contributor hatsune_miku': 2500, hatsune_miku: 200000,
};
const rep = (id, name, mine) => Array.from({ length: 21 }, (_, i) => ({ id: i + 1 === mine ? id : 9000 + i, name: i + 1 === mine ? name : 'uploader_' + i, count: 6000 - (i + 1) * 10 }));
const scanPage = (opts = {}) => burPage([], { counts: COUNTS, related: { copyright: ['genshin_impact'], character: ['hatsune_miku'], artist: [], general: [], meta: [] }, reports: { genshin_impact: rep(600, 'big_contributor', 2), hatsune_miku: rep(600, 'big_contributor', 1) }, statRows: { Uploads: '600' }, ...opts });
const openCustomize = async (h) => {
  byText(h.doc, '.dpc-nav-fly a', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent) && modal.querySelector('textarea'), 'editor');
  return modal;
};

test('scan: a tag that was voted out is skipped, and a found tag offers "Vote to exclude this tag" with its own category', async () => {
  const h = await scanPage({
    before: async ({ env }) => {
      await makeClient(env).call('GET', '/api/profile/1');
      env.PROFILES_DB.raw.prepare("INSERT INTO tag_exclusions (tag, category, excluded_by, created_at) VALUES ('genshin_impact', 'copyright', 'admin', 1)").run();
    },
  });
  const modal = await openCustomize(h);
  byText(modal, 'button', 'Scan my uploads').click();
  await until(() => /qualify|No new tag badges/.test(modal.querySelector('.dpc-tb .dpc-status').textContent), 'scan result');
  assert.match(modal.querySelector('.dpc-tb .dpc-status').textContent, /You qualify for 1 new tag badge\./);
  assert.ok(byText(modal, '.dpc-tb-row', 'hatsune_miku'));
  assert.ok(!modal.textContent.includes('genshin_impact'), 'the voted-out tag is not offered');
  const row = byText(modal, '.dpc-tb-row', 'hatsune_miku');
  byText(row, 'button', 'Not a good badge? Vote to exclude this tag').click();
  const form = await until(() => row.querySelector('.dpc-bur-form'), 'the form');
  byText(form, 'button', 'Ask to take it out').click();
  await until(() => /Sent\./.test(form.textContent), 'sent');
  const sent = posts(h, '/api/bur/request')[0].body;
  assert.deepEqual([sent.kind, sent.tag, sent.category], ['exclude', 'hatsune_miku', 'character']);
});

test('manual tag: a tag that was voted out says so, and where to bring it back', async () => {
  const h = await scanPage({
    tagInfo: { genshin_impact: { category: 3, posts: 400000 } },
    before: async ({ env }) => {
      await makeClient(env).call('GET', '/api/profile/1');
      env.PROFILES_DB.raw.prepare("INSERT INTO tag_exclusions (tag, category, excluded_by, created_at) VALUES ('genshin_impact', 'copyright', 'admin', 1)").run();
    },
  });
  const modal = await openCustomize(h);
  setValue(modal.querySelector('.dpc-tb-manual input'), 'genshin_impact');
  byText(modal, 'button', 'Check this tag').click();
  await until(() => /voted out of the badges\. A "restore" vote in Badge Requests can bring it back/.test(modal.textContent), 'the reason');
  assert.equal(posts(h, '/api/tag-badge/claim').length, 0);
});
