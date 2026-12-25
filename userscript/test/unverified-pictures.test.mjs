// Pictures and music whose post / asset cannot be checked: they are blurred (or warned about) instead of being shown as if they were safe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageHtml, seedProfile, setup, tick, until } from './harness.mjs';

const md5 = (n) => n.toString(16).padStart(2, '0').repeat(16);
const cdn = (variant, hex, ext) => `https://cdn.donmai.us/${variant}/${hex.slice(0, 2)}/${hex.slice(2, 4)}/${hex}.${ext}`;
const original = (id, ext) => cdn('original', md5(id), ext);
const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));

const SAFE = { tags: 'cat', rating: 'g' };
const BLUR = { blurRatings: ['q', 'e'] };
const NO_BLUR = { blurRatings: [] };
const page = (opts) => setup({ userId: 600, name: 'big_contributor', settings: BLUR, ...opts });
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const postCalls = (h, id) => h.log.danbooru.filter((d) => d.url === `/posts/${id}.json`).length;

/** Changes how Danbooru answers for one post. answer(n, real) gets the number of the request (1, 2, ...) and a function that gives the normal answer. */
const answerPost = (id, answer) => (w) => {
  const fetch = w.fetch;
  let n = 0;
  w.fetch = (url, init) => (url === `/posts/${id}.json` ? answer(++n, () => fetch(url, init)) : fetch(url, init));
};
/** The long waits (6 seconds for an answer, 10 seconds or more before another try) take 1/100 of the time. */
const hurry = (w) => {
  const setTimeout = w.setTimeout.bind(w);
  w.setTimeout = (fn, ms, ...rest) => setTimeout(fn, ms >= 6000 && ms <= 30000 ? ms / 100 : ms, ...rest);
};
const both = (...preps) => (w) => preps.forEach((p) => p(w));
const down = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '' });
const withoutMd5 = async (n, real) => {
  const j = await (await real()).json();
  delete j.md5;
  delete j.media_asset.md5;
  return { ok: true, status: 200, json: async () => j };
};

const unverified = async (box) => {
  await until(() => box.classList.contains('dpc-g-blur'), 'blur');
  assert.match(box.querySelector('.dpc-g-veil').textContent, /could not be checked/i);
  assert.doesNotMatch(box.textContent, /does not match|not verified/i, 'that wording means something else');
};
const shown = (box) => !!box.querySelector('img').getAttribute('src') && !box.classList.contains('dpc-g-blur') && !box.classList.contains('dpc-g-off');

// ============================================================ pictures

const pfp35 = { bio: 'hi', pfp: original(35, 'jpg'), pfp_src: 'post:35' };

const cannotCheck = {
  'a post that does not exist': { profile: { ...pfp35, pfp_src: 'post:999' } },
  'an asset without a tag record': { profile: { bio: 'hi', pfp: original(8, 'jpg'), pfp_src: 'asset:8' } },
  'a post without an md5': { profile: pfp35, prep: answerPost(35, withoutMd5) },
  'a file address without a readable md5': { profile: { ...pfp35, pfp: original(36, 'jpg').replace(/([^/]+)$/, '__cat__$1') } },
  'a server error': { profile: pfp35, prep: answerPost(35, down) },
  'a network error': { profile: pfp35, prep: answerPost(35, () => Promise.reject(new TypeError('Failed to fetch'))) },
  'an answer that is not JSON': { profile: pfp35, prep: answerPost(35, async () => ({ ok: true, status: 200, json: async () => JSON.parse('<html>') })) },
};
for (const [what, opts] of Object.entries(cannotCheck)) {
  test(`${what}: the picture is blurred until it is clicked, with only the blacklist or only the rating blur on`, async () => {
    for (const viewer of [{ blacklist: 'nude', settings: NO_BLUR }, { settings: BLUR }]) {
      const h = await page({ postData: { 35: SAFE }, ...opts, ...viewer });
      const box = (await layout(h)).querySelector('.dpc-pfp');
      await unverified(box);
      box.querySelector('.dpc-g-veil').click();
      assert.ok(shown(box), 'shown after a click');
    }
  });
}

test('banners are treated like the profile picture', async () => {
  const h = await page({ profile: { bio: 'hi', banner_left: original(39, 'png'), banner_left_src: 'post:999', banner_right: original(35, 'jpg'), banner_right_src: 'post:35' }, postData: { 35: SAFE } });
  const root = await layout(h);
  await unverified(root.querySelector('.dpc-banner-left'));
  await until(() => shown(root.querySelector('.dpc-banner-right')), 'the banner of a harmless post is plain');
});

test('a post without an md5 still counts for the blacklist and the rating blur', async () => {
  const prep = answerPost(35, withoutMd5);
  const listed = await page({ profile: pfp35, prep, postData: { 35: { tags: 'nude', rating: 'g' } }, blacklist: 'nude' });
  const box = (await layout(listed)).querySelector('.dpc-pfp');
  await until(() => box.classList.contains('dpc-g-off'), 'hidden');
  assert.match(box.querySelector('.dpc-g-cover').textContent, /Blacklisted[\s\S]*nude/);
  const rated = await page({ profile: pfp35, prep, postData: { 35: { tags: 'cat', rating: 'e' } } });
  const box2 = (await layout(rated)).querySelector('.dpc-pfp');
  await until(() => box2.querySelector('.dpc-g-veil'), 'blur');
  assert.match(box2.querySelector('.dpc-g-veil').textContent, /Explicit/);
});

test('viewers without a blacklist and rating blur see everything, and nothing is looked up', async () => {
  const profile = { bio: 'hi', pfp: original(35, 'jpg'), pfp_src: 'post:999', banner_left: original(8, 'jpg'), banner_left_src: 'asset:8', bgm: original(36, 'mp4'), bgm_src: 'post:999' };
  const h = await page({ profile, blacklist: 'nude', settings: { ...NO_BLUR, blacklistOwn: false, bgmMode: 'always' } });
  const root = await layout(h);
  await until(() => h.log.plays.length === 1, 'the music plays');
  assert.ok(shown(root.querySelector('.dpc-pfp')));
  assert.ok(shown(root.querySelector('.dpc-banner-left')));
  assert.equal(postCalls(h, 999), 0);
});

test('switching the blacklist off on the page shows the picture, switching it on blurs it again', async () => {
  const h = await page({ profile: { ...pfp35, pfp_src: 'post:999' }, blacklist: 'nude', settings: NO_BLUR });
  const box = (await layout(h)).querySelector('.dpc-pfp');
  await unverified(box);
  const own = () => h.doc.querySelector('.dpc-bl-own input');
  await until(() => own() && own().closest('label').style.display === '', 'the switch is offered');
  own().click();
  await until(() => shown(box), 'shown');
  own().click();
  await unverified(box);
});

// ============================================================ slow answers and new tries

test('no answer in time: blurred, and the answer that comes later decides after all', async () => {
  for (const [data, ends] of [[SAFE, shown], [{ tags: 'nude', rating: 'g' }, (box) => box.classList.contains('dpc-g-off')]]) {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const h = await page({ profile: pfp35, postData: { 35: data }, blacklist: 'nude', prep: both(hurry, answerPost(35, (n, real) => gate.then(real))) });
    const box = (await layout(h)).querySelector('.dpc-pfp');
    await unverified(box);
    release();
    await until(() => ends(box), 'the real answer');
    assert.equal(postCalls(h, 35), 1, 'the slow request was used, not repeated');
  }
});

test('a lookup that failed is tried again by itself, and the picture is then judged normally', async () => {
  for (const [data, ends] of [[SAFE, shown], [{ tags: 'nude', rating: 'g' }, (box) => box.classList.contains('dpc-g-off')]]) {
    const h = await page({ profile: pfp35, postData: { 35: data }, blacklist: 'nude', prep: both(hurry, answerPost(35, (n, real) => (n === 1 ? down() : real()))) });
    const box = (await layout(h)).querySelector('.dpc-pfp');
    await unverified(box);
    await until(() => ends(box), 'the second try');
  }
});

test('a picture opened by hand stays open when a later try finds it harmless, without a leftover "Blacklist again"', async () => {
  const h = await page({ profile: pfp35, postData: { 35: SAFE }, prep: both(hurry, answerPost(35, (n, real) => (n === 1 ? down() : real()))) });
  const box = (await layout(h)).querySelector('.dpc-pfp');
  await unverified(box);
  box.querySelector('.dpc-g-veil').click();
  assert.ok(box.querySelector('.dpc-g-toggle'), 'it can be hidden again while nobody knows what it is');
  await until(() => !box.querySelector('.dpc-g-toggle'), 'the second try');
  assert.ok(shown(box));
});

test('a post that stays missing is not asked for without end', async () => {
  const asked = [];
  const h = await page({ profile: { ...pfp35, pfp_src: 'post:999' }, prep: both(hurry, answerPost(999, (n) => { asked.push(n); return down(); })) });
  const box = (await layout(h)).querySelector('.dpc-pfp');
  await until(() => asked.length === 4, 'three more tries', 200);
  await tick(700);
  assert.equal(asked.length, 4);
  await unverified(box);
});

// ============================================================ embeds in bios and comments

const embeds = (h, sel, n) => until(() => { const list = [...h.doc.querySelectorAll(`${sel} article.dtext-media-embed`)]; return list.length === n && list; }, 'embeds');

test('bio embeds: a post or asset that cannot be checked is blurred until it is clicked', async () => {
  const h = await page({ profile: { bio: '!post #999\n!asset #8\n!post #35' }, postData: { 35: SAFE }, blacklist: 'nude', settings: NO_BLUR });
  await layout(h);
  const [post, asset, fine] = await embeds(h, '.dpc-bio', 3);
  await unverified(post);
  await unverified(asset);
  await tick(80);
  assert.ok(shown(fine));
  post.querySelector('.dpc-g-veil').click();
  assert.ok(!post.classList.contains('dpc-g-blur'));
});

test('bio embeds: the second try decides when the first one failed', async () => {
  const h = await page({ profile: { bio: '!post #35' }, postData: { 35: { tags: 'nude', rating: 'e' } }, blacklist: 'nude', settings: NO_BLUR, prep: both(hurry, answerPost(35, (n, real) => (n === 1 ? down() : real()))) });
  await layout(h);
  const [post] = await embeds(h, '.dpc-bio', 1);
  await until(() => post.classList.contains('dpc-g-off'), 'hidden by the blacklist');
});

test('bio embeds: viewers without a blacklist and rating blur see everything', async () => {
  const h = await page({ profile: { bio: '!post #999\n!asset #8' }, settings: NO_BLUR });
  await layout(h);
  const list = await embeds(h, '.dpc-bio', 2);
  await tick(80);
  assert.ok(list.every(shown));
});

test('comments: a post embed that cannot be checked is blurred, an untagged asset still says "Not rated yet"', async () => {
  const before = async ({ env }) => {
    await env.PROFILES_DB.prepare('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (600, 701, ?, ?, ?)').bind('sabi_like', '!post #999 !asset #8', Math.floor(Date.now() / 1000) - 30).run();
  };
  const h = await page({ profile: { bio: 'hi' }, before, blacklist: 'nude', settings: NO_BLUR });
  await layout(h);
  const [post, asset] = await embeds(h, '.dpc-comments', 2);
  await unverified(post);
  await until(() => asset.querySelector('.dpc-g-veil'), 'asset veil');
  assert.match(asset.textContent, /Not rated yet/);
});

// ============================================================ music

const music = { bio: 'hi', bgm: original(36, 'mp4'), bgm_src: 'post:36' };
const always = { ...BLUR, bgmMode: 'always' };
const warned = async (h) => {
  const box = await until(() => h.doc.querySelector('#dpc-bgm[data-state="warn"]'), 'the warning');
  assert.match(box.querySelector('.dpc-bgm-msg').title, /could not be checked/i);
  assert.equal(h.log.plays.length, 0, 'nothing plays by itself');
  return byText(box, 'button', 'Play anyway');
};

test('music that cannot be checked shows the warning, and plays after "Play anyway"', async () => {
  const cases = [
    { profile: { ...music, bgm_src: 'post:999' } },
    { profile: { bio: 'hi', bgm: original(7, 'webm'), bgm_src: 'asset:7' } },
    { profile: music, prep: answerPost(36, withoutMd5) },
    { profile: music, prep: answerPost(36, down) },
  ];
  for (const c of cases) {
    const h = await page({ postData: { 36: SAFE }, settings: always, ...c });
    await layout(h);
    (await warned(h)).click();
    await until(() => h.log.plays.length === 1, 'play');
  }
});

test('music: a slow answer or a second try that says it is harmless ends the warning', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const slow = await page({ profile: music, postData: { 36: SAFE }, settings: always, prep: both(hurry, answerPost(36, (n, real) => gate.then(real))) });
  await layout(slow);
  await warned(slow);
  release();
  await until(() => slow.log.plays.length === 1, 'it plays by itself');

  const again = await page({ profile: music, postData: { 36: SAFE }, settings: always, prep: both(hurry, answerPost(36, (n, real) => (n === 1 ? down() : real()))) });
  await layout(again);
  await warned(again);
  await until(() => again.log.plays.length === 1, 'it plays by itself');
});

test('music that was started with "Play anyway" is left alone by a later answer', async () => {
  const h = await page({ profile: music, postData: { 36: { tags: 'cat', rating: 'e' } }, settings: always, prep: both(hurry, answerPost(36, (n, real) => (n === 1 ? down() : real()))) });
  await layout(h);
  (await warned(h)).click();
  await until(() => postCalls(h, 36) === 1, 'the second try'); // the first one never reached the harness
  await tick(60);
  assert.equal(h.doc.querySelector('#dpc-bgm').dataset.state, 'playing');
});

// ============================================================ small pictures beside names

const FORUM = '<article class="forum-post" id="forum_post_9"><div class="author-info"><a class="user user-contributor" data-user-id="701" href="/users/701">bravo</a></div><div class="body">hello</div></article>';
const forum = (src, opts) =>
  setup({
    userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/forum_topics/1',
    markup: pageHtml({ userId: 500, name: 'plain_member', currentUserId: 500, currentUserName: 'plain_member' }).replace('</body>', FORUM + '</body>'),
    before: async ({ env, danbooru }) => {
      danbooru.add(701, 'bravo', 35, 'Contributor');
      await seedProfile(env, danbooru, 701, { ...pfp35, pfp_src: src });
    },
    settings: BLUR,
    ...opts,
  });

test('small pictures beside names: one that cannot be checked stays a letter, unless the viewer hides nothing', async () => {
  for (const src of ['post:999', 'asset:8']) {
    const h = await forum(src);
    const box = await until(() => h.doc.querySelector('.dpc-fpfp'), 'the place of the picture');
    await tick(80);
    assert.equal(box.querySelector('img'), null);
    assert.equal(box.textContent, 'B');
    const open = await forum(src, { settings: NO_BLUR });
    await until(() => open.doc.querySelector('.dpc-fpfp img'), 'picture');
  }
});

test('small pictures beside names: the picture appears when a second try works', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const asked = [];
  const h = await forum('post:35', { postData: { 35: SAFE }, prep: both(hurry, answerPost(35, (n, real) => { asked.push(n); return n === 1 ? down() : gate.then(real); })) });
  const box = await until(() => h.doc.querySelector('.dpc-fpfp'), 'the place of the picture');
  await until(() => asked.length === 2, 'the second try');
  assert.equal(box.querySelector('img'), null, 'a letter until then');
  release();
  await until(() => box.querySelector('img'), 'picture');
});

test('feedback pictures follow the same rule', async () => {
  const h = await page({
    profile: { bio: 'hi' },
    currentUserId: 600, currentUserName: 'big_contributor', rememberKey: true, // feedback is read on your own page
    feedback: [701],
    before: async ({ env, danbooru }) => {
      danbooru.add(701, 'bravo', 35, 'Contributor');
      await seedProfile(env, danbooru, 701, { ...pfp35, pfp_src: 'post:999' });
    },
  });
  const pic = await until(() => h.doc.querySelector('.dpc-fb-pic'), 'feedback picture');
  await unverified(pic);
});
