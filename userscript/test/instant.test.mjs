// Instant load, phase 1 (2.3.0): the script starts at document start and paints the names it knows from its cache the moment their links appear.
// The page is made to look like document start: the script is evaluated while the document has no <head> and no <body>, then the page "arrives" piece by piece.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { seedProfile, setup, tick, until } from './harness.mjs';

const SCRIPT_TEXT = readFileSync(new URL('../danbooru-profile-customizer.user.js', import.meta.url), 'utf8');
const PINK = { base: { color: '#ff99cc' }, before: { content: '✧ ', color: '#68b1ff' }, after: { content: ' ♡' } };
const HOUR = 3600 * 1000;
const NATIVE = { nameDefault: 'native', nameDefaultChosen: true };
const nameCalls = (h) => h.log.server.filter((r) => r.method === 'GET' && r.path === '/api/names');
const microtasks = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const cache = (items) => ({ v: 1, items: Object.fromEntries(Object.entries(items).map(([id, [age, e, p]]) => [id, [Date.now() - age, e, p === false ? 0 : 1]])) });

/** The script has started and nothing of the page is there but the root element. */
const atStart = ({ items, settings = NATIVE, storage = {}, bare = true, ...rest } = {}) => setup({
  userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts',
  markup: '<!doctype html><html></html>', settings, storage: { ...(items ? { nameCache: cache(items) } : {}), ...storage },
  ...rest,
  before: async ({ env, danbooru }) => {
    danbooru.add(701, 'sabi_like', 35, 'Contributor');
    await seedProfile(env, danbooru, 701, { bio: 'x', name_style: 'custom', name_css: PINK });
  },
  prep: (w) => {
    // the document is still being read: that is what the script sees at document start
    w.__state = 'loading';
    Object.defineProperty(w.document, 'readyState', { configurable: true, get: () => w.__state });
    if (bare) w.document.documentElement.replaceChildren();
    if (rest.prep) rest.prep(w);
  },
});
const A = (id, level = 'member', text = 'someone') => `<a class="user user-${level}" data-user-id="${id}" href="/users/${id}">${text}</a>`;
/** The page has been read to its end: DOMContentLoaded, and init() runs. */
const finish = (h) => { h.w.__state = 'interactive'; h.doc.dispatchEvent(new h.w.Event('DOMContentLoaded')); };
/** The rest of the page arrives: <head>, then <body> with Danbooru's navigation bar and some content. */
const arrive = (h, html = '') => {
  const doc = h.doc;
  doc.documentElement.append(doc.createElement('head'));
  const body = doc.createElement('body');
  doc.documentElement.append(body);
  body.insertAdjacentHTML('beforeend', `<header><nav id="main-menu"><a href="/posts">Posts</a></nav></header><div id="page">${html}</div>`);
  return body;
};

test('the header says document-start, and the script has a separate early() for it', () => {
  assert.match(SCRIPT_TEXT, /^\/\/ @run-at\s+document-start$/m);
  assert.match(SCRIPT_TEXT, /^  function early\(\) \{/m);
  assert.match(SCRIPT_TEXT, /^  early\(\);$/m, 'called once at the top level');
});

test('at document start: the styles are in, a known custom name is painted the moment its link appears, and nothing was asked of the server', async () => {
  const h = await atStart({ items: { 701: [10 * 60 * 1000, { style: 'custom', css: PINK }] } });
  assert.equal(h.doc.head, null, 'there is no <head> yet');
  assert.ok(h.doc.documentElement.querySelector('#dpc-style'), 'the style sheet is already there (in the root element)');
  const body = arrive(h);
  body.insertAdjacentHTML('beforeend', `<p>${A(701, 'contributor', 'sabi_like')}</p>`);
  await microtasks(); // the observer's callback: before the browser could draw anything
  const a = h.doc.querySelector('a[data-user-id="701"]');
  assert.ok(a.classList.contains('dpc-nm') && a.classList.contains('dpc-nm-c-701'), 'painted at once');
  assert.match(h.doc.querySelector('#dpc-name-rules').textContent, /#ff99cc/);
  assert.equal(h.log.server.length, 0, 'the cache was enough: no request so far');
  // the page is finished: init() runs, and a fresh cache entry is not asked for again
  finish(h);
  await tick(400);
  assert.equal(nameCalls(h).length, 0);
  assert.ok(a.classList.contains('dpc-nm-c-701'));
});

test('a link that is added later (a hover card, a loaded list) is painted without the 250 ms wait', async () => {
  const h = await atStart({ items: { 701: [60 * 1000, { style: 'custom', css: PINK }] } });
  arrive(h);
  finish(h);
  await tick(300);
  h.doc.querySelector('#page').insertAdjacentHTML('beforeend', `<div class="user-tooltip">${A(701, 'contributor', 'sabi_like')}</div>`);
  await microtasks();
  assert.ok(h.doc.querySelector('.user-tooltip a').classList.contains('dpc-nm-c-701'), 'in the very next microtask, not after a timer');
});

test('an old answer is still painted (and asked for again in the background); one older than 30 days is not used', async () => {
  const h = await atStart({ items: { 701: [5 * HOUR, { style: 'custom', css: PINK }, true], 702: [40 * 24 * HOUR, { style: 'gradient' }, true] }, settings: { nameDefault: 'native', nameDefaultChosen: true } });
  const body = arrive(h);
  body.insertAdjacentHTML('beforeend', `<p>${A(701, 'contributor', 'sabi_like')}${A(702, 'member', 'old_entry')}</p>`);
  await microtasks();
  const [a701, a702] = h.doc.querySelectorAll('p a.user');
  assert.ok(a701.classList.contains('dpc-nm-c-701'), '5 hours old: painted from the cache');
  assert.ok(!a702.classList.contains('dpc-nm'), '40 days old: not used');
  finish(h);
  await until(() => nameCalls(h).length >= 1, 'the background request');
  assert.equal(nameCalls(h)[0].search, '?ids=701,702&pfp=1', 'both asked for: the old one is refreshed, the very old one is new again; always with pictures');
  assert.equal(nameCalls(h).length, 1, 'one request for both');
});

test('an entry younger than the cache time (3 hours) is not asked for again', async () => {
  const h = await atStart({ items: { 701: [2 * HOUR, { style: 'custom', css: PINK }, true] } });
  const body = arrive(h);
  body.insertAdjacentHTML('beforeend', `<p>${A(701, 'contributor', 'sabi_like')}</p>`);
  finish(h);
  await tick(500);
  assert.equal(nameCalls(h).length, 0);
  assert.ok(h.doc.querySelector('p a').classList.contains('dpc-nm-c-701'));
});

test('the viewer\'s settings are respected at once: styles off, script off, and the gradient default', async () => {
  const items = { 701: [60 * 1000, { style: 'custom', css: PINK }], 702: [60 * 1000, { style: 'gradient' }] };
  const html = `<p>${A(701, 'contributor', 'sabi_like')}${A(702, 'member', 'rainbow')}${A(703, 'gold', 'plain')}</p>`;
  const painted = async (settings) => {
    const h = await atStart({ items, settings });
    arrive(h, html);
    await microtasks();
    return [...h.doc.querySelectorAll('p a.user')].map((a) => a.className.split(' ').filter((c) => c.startsWith('dpc-')).join(' '));
  };
  assert.deepEqual(await painted(NATIVE), ['dpc-nm dpc-nm-c-701', 'dpc-nm dpc-lv-member', '']);
  assert.deepEqual(await painted({ ...NATIVE, nameStyles: false }), ['', '', ''], 'name styles off: every name is Danbooru\'s own');
  assert.deepEqual(await painted({ ...NATIVE, enabled: false }), ['', '', ''], 'script off');
  assert.deepEqual(await painted({ nameDefault: 'gradient', nameDefaultChosen: true }), ['dpc-nm dpc-nm-c-701', 'dpc-nm dpc-lv-member', 'dpc-nm dpc-lv-gold'], 'the viewer chose the gradient for everybody');
});

test('a link with something inside it is not painted, and a painted one that gets an element inside is unpainted again', async () => {
  const h = await atStart({ items: { 701: [60 * 1000, { style: 'custom', css: PINK }] } });
  const body = arrive(h);
  body.insertAdjacentHTML('beforeend', `<p><a class="user user-contributor" data-user-id="701" href="/users/701"><img alt="" src="x.png"> sabi_like</a></p><p id="slow"><a class="user user-contributor" data-user-id="701" href="/users/701">sabi_like</a></p>`);
  await microtasks();
  assert.ok(!h.doc.querySelector('p a').classList.contains('dpc-nm'), 'a picture inside: not a plain name');
  const slow = h.doc.querySelector('#slow a');
  assert.ok(slow.classList.contains('dpc-nm-c-701'));
  slow.append(h.doc.createElement('span')); // the page is read piece by piece: the element arrives after the link
  await microtasks();
  assert.ok(!slow.classList.contains('dpc-nm') && !slow.hasAttribute('data-dpc-nm'), 'unpainted');
});

test('the colours of the ranks seen on an earlier page are in place from the start; anything that is not a plain colour is ignored', async () => {
  const colours = { member: 'rgb(0, 117, 248)', gold: '#e6b400', platinum: 'rgb(141, 150, 160)', builder: '#a259f0', contributor: '#8a3ffc', approver: '#2fbf71', moderator: '#1f9d55', admin: '#e02424', owner: '#c81414' };
  const good = await atStart({ storage: { rankColors: { v: 2, colours } } });
  const sheet = good.doc.getElementById('dpc-rank-colors');
  assert.ok(sheet && /--dpc-c-member:rgb\(0, 117, 248\)/.test(sheet.textContent) && /--dpc-c-owner:#c81414/.test(sheet.textContent));
  const bad = await atStart({ storage: { rankColors: { v: 2, colours: { ...colours, owner: 'red;}body{display:none}' } } } });
  assert.equal(bad.doc.getElementById('dpc-rank-colors'), null, 'one bad value and the set is not used');
  const old = await atStart({ storage: { rankColors: { v: 1, colours } } });
  assert.equal(old.doc.getElementById('dpc-rank-colors'), null, 'the old format (it read the wrong superadmin colour)');
});

test('a manager that starts before even the root element exists: the script waits for it and then does its early work', async () => {
  const h = await atStart({ items: { 701: [60 * 1000, { style: 'custom', css: PINK }] }, prep: (w) => w.document.documentElement.remove() });
  assert.equal(h.doc.documentElement, null);
  const html = h.doc.createElement('html');
  h.doc.append(html);
  await microtasks();
  assert.ok(html.querySelector('#dpc-style'), 'the style sheet arrived with the root element');
  const body = h.doc.createElement('body');
  html.append(body);
  body.insertAdjacentHTML('beforeend', A(701, 'contributor', 'sabi_like'));
  await microtasks();
  assert.ok(body.querySelector('a').classList.contains('dpc-nm-c-701'));
});

test('a page of donmai.us that is not Danbooru (no navigation bar) is left alone: what the early start added is taken away again', async () => {
  const h = await atStart({ items: { 701: [60 * 1000, { style: 'custom', css: PINK }] }, host: 'docs.donmai.us' });
  const doc = h.doc;
  doc.documentElement.append(doc.createElement('head'), doc.createElement('body'));
  doc.body.insertAdjacentHTML('beforeend', `<h1>hello</h1>${A(701, 'contributor', 'sabi_like')}`);
  await microtasks();
  finish(h);
  await tick(100);
  assert.equal(doc.getElementById('dpc-style'), null);
  assert.equal(doc.getElementById('dpc-name-rules'), null);
  doc.body.insertAdjacentHTML('beforeend', A(701, 'contributor', 'again'));
  await microtasks();
  assert.ok(![...doc.querySelectorAll('a.user')].some((a) => a.classList.contains('dpc-nm')), 'and no name is painted any more');
});

test('the image server and the test site are not touched even at document start', async () => {
  for (const host of ['cdn.donmai.us', 'testbooru.donmai.us']) {
    const h = await atStart({ items: { 701: [60 * 1000, { style: 'custom', css: PINK }] }, host });
    assert.equal(h.doc.getElementById('dpc-style'), null, host);
  }
});
