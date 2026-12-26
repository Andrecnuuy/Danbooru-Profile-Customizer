// What version 2.5.0 added on the script side: thumbs up, the profile visit counter and browsing anonymously.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedProfile, setup, tick, until } from './harness.mjs';

const OWNER = 600;
const VIEWER = 1371593;
const commands = {};
const menu = (w) => { w.GM_registerMenuCommand = (name, fn) => { commands[name] = fn; }; };

/** The viewer (verified, passkey remembered unless asked not to) opens the owner's profile. */
const viewerPage = (opts = {}) => setup({
  userId: OWNER, name: 'big_contributor', profile: { bio: 'x' }, prep: menu,
  before: async ({ env, danbooru, store }) => {
    danbooru.add(VIEWER, 'andrecnuuy', 20, 'Member');
    const key = await seedProfile(env, danbooru, VIEWER, { bio: 'viewer' });
    if (opts.passkey !== false) store.set('passkey.' + VIEWER, key);
    opts.keys = key;
  },
});
const again = (first, storage = Object.fromEntries(first.store)) => setup({ userId: OWNER, name: 'big_contributor', on: first, storage, prep: menu });
const ownerPage = (first) => setup({ userId: OWNER, name: 'big_contributor', on: first, currentUserId: OWNER, currentUserName: 'big_contributor', storage: { ['passkey.' + OWNER]: first.key }, prep: menu });

const row = (h) => until(() => h.doc.querySelector('.dpc-visits-row'), 'the visits row');
const likeText = (h, text) => until(() => { const b = h.doc.querySelector('.dpc-like'); return b && !b.hidden && b.textContent === text && b; }, 'like button ' + text);

test('visits are counted at the bottom of the statistics, and a thumbs up can be given and taken back', async () => {
  const h = await viewerPage();
  const r = await row(h);
  assert.equal(r.textContent, 'Profile visits1');
  assert.equal(r.parentElement.lastElementChild, r, 'the last row of the table');
  assert.equal(r.querySelector('a'), null, 'only the owner can open who came');
  const like = await likeText(h, '👍 0');
  assert.match(like.previousElementSibling.textContent, /friend/i, 'right beside the friend button');
  like.click();
  await likeText(h, '👍 1');
  assert.ok(like.classList.contains('dpc-on'));
  const h2 = await again(h);
  assert.equal((await row(h2)).textContent, 'Profile visits2', 'every opening counts');
  const mine = await likeText(h2, '👍 1');
  assert.ok(mine.classList.contains('dpc-on'), 'remembered');
  mine.click();
  await likeText(h2, '👍 0');
});

test('the owner sees the count, cannot like themselves, and can open who visited', async () => {
  const first = await viewerPage();
  await row(first);
  const h = await ownerPage(first);
  const r = await row(h);
  assert.equal(r.textContent, 'Profile visits1', 'the owner looking does not count');
  const like = await likeText(h, '👍 0');
  assert.equal(like.disabled, true);
  r.querySelector('a').click();
  const list = await until(() => { const m = h.doc.querySelector('.dpc-modal-body'); return m && /in total/.test(m.textContent) && m; }, 'the list');
  assert.match(list.textContent, /1 visit in total/);
  assert.match(list.textContent, /andrecnuuy/);
  assert.match(list.textContent, /#1 · 1 visit/);
});

test('browsing anonymously: the switch in the settings is saved on the server and the visit is not named', async () => {
  const first = await viewerPage({ passkey: true });
  await row(first);
  commands['Profile Script settings']();
  const box = await until(() => { const b = first.doc.querySelector('.dpc-anon-box'); return b && !b.disabled && b; }, 'the switch');
  assert.equal(box.checked, false, 'off unless chosen');
  box.click();
  await until(() => /Saved/.test(first.doc.querySelector('.dpc-modal').textContent), 'saved');
  const h = await again(first);
  assert.equal((await row(h)).textContent, 'Profile visits2');
  const o = await ownerPage(first);
  (await row(o)).querySelector('a').click();
  const list = await until(() => { const m = o.doc.querySelector('.dpc-modal-body'); return m && /in total/.test(m.textContent) && m; }, 'the list');
  assert.match(list.textContent, /2 visits in total/);
  assert.match(list.textContent, /Anonymous1 visit/);
  assert.match(list.textContent, /#1 · 1 visit/, 'the visit from before the switch keeps its name');
});

test('without a passkey the visit counts, nothing is named, and a thumbs up asks to unlock', async () => {
  const h = await viewerPage({ passkey: false });
  assert.equal((await row(h)).textContent, 'Profile visits1');
  (await likeText(h, '👍 0')).click();
  await until(() => /Unlock your passkey/.test(h.doc.querySelector('.dpc-social').textContent), 'the hint');
  await tick(50);
  await likeText(h, '👍 0');
});
