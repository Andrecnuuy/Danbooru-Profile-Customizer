// What version 2.2.1 added on the script side: the version button in the navigation bar (your version, the newest one, an Update link), the places of the tag
// census (a rank the bot counted) with "Refresh rank" for the report path (top 100, and 101 to 150 with the first 50 uploaders left out), and the read-only
// message. Everything runs against the real Worker code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeClient } from '../../server/test/helpers.mjs';
import { adminReadOnlyToggle } from '../../server/src/readonly.js';
import { setup, tick, until } from './harness.mjs';

const ICON_B = 'https://cdn.donmai.us/original/cc/dd/ccddeeff001122334455667788990011.png';
const UPDATE_URL = 'https://gist.githubusercontent.com/someone/abc123/raw/danbooru-profile-customizer.user.js';
const head = (v) => `// ==UserScript==\n// @name         Danbooru Profile Customizer\n// @namespace    dpc\n// @version      ${v}\n// @description  a script\n// ==/UserScript==\n(function () {})();`;
const now = () => Math.floor(Date.now() / 1000);

const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const sleepUntilCheck = (h) => until(() => h.log.update.length > 0, 'the version request');
const button = (h) => until(() => h.doc.querySelector('.dpc-nav-version'), 'the version button');
const pop = (h) => h.doc.querySelector('.dpc-ver-pop');

/** An ordinary page of Danbooru (no profile) with the script; `update.reply` answers the request for the newest script. */
const plain = (update, extra = {}) => setup({ userId: 500, name: 'plain_member', path: '/posts', update: update === null ? undefined : { url: UPDATE_URL, mine: '2.2.1', ...update }, ...extra });

// ------------------------------------------------------------------ the version button

test('the header @version and the version the script reports are the same number', () => {
  const src = readFileSync(new URL('../danbooru-profile-customizer.user.js', import.meta.url), 'utf8');
  const header = /\/\/\s*@version\s+(\S+)/.exec(src)[1];
  const inCode = /const VERSION = '([^']+)'/.exec(src)[1];
  assert.match(src, /const SCRIPT_VERSION = VERSION;/);
  assert.equal(inCode, header);
});

test('a newer version exists: the button turns orange and says both versions, the window has an Update link to the update address', async () => {
  const h = await plain({ reply: { status: 200, text: head('2.3.0') } });
  const btn = await button(h);
  await until(() => /→/.test(btn.textContent), 'the newer version');
  assert.equal(btn.textContent, 'v2.2.1 → 2.3.0');
  assert.ok(btn.classList.contains('dpc-ver-old'));
  assert.match(btn.getAttribute('title'), /newer version of the Profile Customizer is available \(2\.3\.0\)/);
  assert.equal(h.log.update.length, 1, 'one request');
  assert.equal(h.log.update[0].headers.Range, 'bytes=0-4095', 'only the top of the script is read');

  btn.click();
  const p = await until(() => pop(h), 'the window');
  assert.equal(p.querySelector('.dpc-ver-mine').textContent, '2.2.1');
  assert.equal(p.querySelector('.dpc-ver-new').textContent, '2.3.0');
  assert.match(p.textContent, /A newer version is available/);
  const update = p.querySelector('a.dpc-ver-update');
  assert.ok(update, 'an Update link');
  assert.equal(update.getAttribute('href'), UPDATE_URL, 'the plain update address: always the newest copy');
  assert.match(update.textContent, /Update/);
  assert.equal(h.log.update.length, 1, 'opening the window does not ask again while the answer is fresh');
  // a click outside closes it, and so does the button
  h.doc.body.dispatchEvent(new h.doc.defaultView.Event('pointerdown', { bubbles: true }));
  assert.equal(pop(h), null);
  btn.click();
  await until(() => pop(h), 'the window again');
  btn.click();
  assert.equal(pop(h), null, 'the button closes it');
  // what was found is remembered for hours
  assert.equal(h.store.get('latestVersion').v, '2.3.0');
});

test('the newest version is the one you run: a quiet button, no Update link; "Check again" asks at once and notices a new release', async () => {
  let newest = '2.2.1';
  const h = await plain({ reply: () => ({ status: 200, text: head(newest) }) });
  const btn = await button(h);
  await sleepUntilCheck(h);
  await until(() => h.store.get('latestVersion'), 'the answer is saved');
  assert.equal(btn.textContent, 'v2.2.1');
  assert.ok(!btn.classList.contains('dpc-ver-old'));
  btn.click();
  const p = await until(() => pop(h), 'the window');
  assert.match(p.textContent, /You have the newest version/);
  assert.equal(p.querySelector('.dpc-ver-new').textContent, '2.2.1');
  assert.ok(!p.querySelector('.dpc-ver-update'));

  newest = '2.2.2';
  byText(p, 'button', 'Check again').click();
  await until(() => h.log.update.length === 2, 'a second request');
  await until(() => /→/.test(btn.textContent), 'the button follows');
  assert.equal(btn.textContent, 'v2.2.1 → 2.2.2');
  await until(() => pop(h) && pop(h).querySelector('a.dpc-ver-update'), 'the Update link appears in the open window');
});

test('versions are compared as numbers (2.10.0 is newer than 2.9.0), and an older "newest" never counts as an update', async () => {
  const a = await plain({ mine: '2.9.0', reply: { status: 200, text: head('2.10.0') } });
  const btnA = await button(a);
  await until(() => /→/.test(btnA.textContent), 'numeric compare');
  assert.equal(btnA.textContent, 'v2.9.0 → 2.10.0');
  const b = await plain({ mine: '2.3.0', reply: { status: 200, text: head('2.2.1') } });
  const btnB = await button(b);
  await sleepUntilCheck(b);
  await until(() => b.store.get('latestVersion'), 'saved');
  assert.equal(btnB.textContent, 'v2.3.0');
  assert.ok(!btnB.classList.contains('dpc-ver-old'));
});

test('a fresh saved answer is used without asking (6 hours), an old one is asked again', async () => {
  const fresh = await plain({ reply: { status: 200, text: head('2.4.0') } }, { storage: { latestVersion: { at: now() - 3600, v: '2.3.5' } } });
  const btn = await button(fresh);
  await until(() => /→/.test(btn.textContent), 'the saved version');
  assert.equal(btn.textContent, 'v2.2.1 → 2.3.5');
  await tick(100);
  assert.equal(fresh.log.update.length, 0, 'no request');

  const stale = await plain({ reply: { status: 200, text: head('2.4.0') } }, { storage: { latestVersion: { at: now() - 7 * 3600, v: '2.3.5' } } });
  const btn2 = await button(stale);
  await until(() => btn2.textContent === 'v2.2.1 → 2.4.0', 'the new answer');
  assert.equal(stale.log.update.length, 1);
});

test('opening the window asks again once the saved answer is a few minutes old', async () => {
  const h = await plain({ reply: { status: 200, text: head('2.4.0') } }, { storage: { latestVersion: { at: now() - 3600, v: '2.2.1' } } });
  const btn = await button(h);
  await tick(100);
  assert.equal(h.log.update.length, 0, 'a page load uses the saved answer');
  btn.click();
  await until(() => btn.textContent === 'v2.2.1 → 2.4.0', 'the release made since then');
  assert.equal(h.log.update.length, 1);
});

test('no answer from the update address: the button stays quiet, the window says so and "Check again" works later', async () => {
  let up = false;
  const h = await plain({ reply: () => (up ? { status: 200, text: head('2.5.0') } : { status: 0 }) });
  const btn = await button(h);
  await sleepUntilCheck(h);
  await tick(60);
  assert.equal(btn.textContent, 'v2.2.1');
  btn.click(); // opening the window asks once more (the last answer failed)
  const p = await until(() => pop(h), 'the window');
  await until(() => p.querySelector('.dpc-ver-new').textContent === 'could not check', 'the failed check');
  assert.match(p.textContent, /could not be looked up right now/);
  assert.ok(!p.querySelector('.dpc-ver-update'));
  up = true;
  byText(p, 'button', 'Check again').click();
  await until(() => btn.textContent === 'v2.2.1 → 2.5.0', 'found it');

  // an answer that is not a script (an error page) is a failed check, too
  const junk = await plain({ reply: { status: 200, text: '<html>Not found</html>' } });
  const b2 = await button(junk);
  await sleepUntilCheck(junk);
  await tick(60);
  assert.equal(b2.textContent, 'v2.2.1');
  const bad = await plain({ reply: { status: 404, text: head('9.9.9') } });
  const b3 = await button(bad);
  await sleepUntilCheck(bad);
  await tick(60);
  assert.equal(b3.textContent, 'v2.2.1', 'a 404 is no version');
});

test('an update address with a twice-encoded space (%2520) that is not found is tried once more with %20', async () => {
  const twice = 'https://gist.github.com/someone/abc123/raw/Danbooru%2520Profile%2520Customizer.user.js';
  const once = twice.replace(/%25/g, '%');
  const h = await plain({ url: twice, reply: { status: 404, text: 'Not found' }, alt: { url: once, reply: { status: 200, text: head('2.6.0') } } });
  const btn = await button(h);
  await until(() => btn.textContent === 'v2.2.1 → 2.6.0', 'the version found through the decoded address');
  assert.deepEqual(h.log.update.map((x) => x.url), [twice, once]);
  // the Update link stays the address of the script itself (the manager knows what it is doing with it)
  btn.click();
  const p = await until(() => pop(h), 'the window');
  assert.equal(p.querySelector('a.dpc-ver-update').getAttribute('href'), twice);
});

test('a copy of the script without an update address says so, and nothing is requested', async () => {
  const h = await plain(null);
  const btn = await button(h);
  btn.click();
  const p = await until(() => pop(h), 'the window');
  assert.match(p.textContent, /no update address/);
  assert.ok(!byText(p, 'button', 'Check again'));
  assert.equal(h.log.update.length, 0);
});

test('with the script switched off nobody is contacted (no version request either)', async () => {
  const h = await plain({ reply: { status: 200, text: head('2.3.0') } }, { settings: { enabled: false } });
  await until(() => h.doc.querySelector('.dpc-nav-version'), 'the button');
  await tick(150);
  assert.equal(h.log.update.length, 0);
});

// ------------------------------------------------------------------ the census rank and "Refresh rank"

// the numbers have to fit together like on Danbooru: the listed uploaders cannot have made more posts than the tag has (1,000,000), and every listed place has more than the next
const rep = (id, name, mine, size) => {
  const rows = Array.from({ length: size }, (_, i) => ({ id: 9000 + i, name: 'uploader_' + i, count: 4000 - (i + 1) * 5 }));
  rows[mine - 1] = { id, name, count: 4000 - mine * 5 };
  return rows;
};
const COUNTS = { 'user:big_contributor blue_archive': 3400, blue_archive: 1000000 };
const WHOLE = rep(600, 'big_contributor', 120, 300); // the person is place 120 on Danbooru's report today
/** Danbooru's report of blue_archive; a search with "-user:" parts leaves those uploaders out (like Danbooru), unless `refuse` (a logged-in Gold member is needed). */
const reportOf = (refuse) => (tag) => {
  const [base, ...rest] = tag.split(' ');
  if (base !== 'blue_archive') return null;
  if (rest.length && refuse) return null;
  const gone = new Set(rest.map((x) => x.replace(/^-user:/, '')));
  return WHOLE.filter((r) => !gone.has(r.name));
};
const STALE = { tag: 'blue_archive', category: 'copyright', name: 'Blue Archive', icon: ICON_B, count: 3400, total: 1000000, rank: 130, uploaders: 3000, tier: 'top5pct' };
const editorPage = (opts = {}) => setup({
  userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hi' }, rememberKey: true,
  statRows: { Uploads: '<a href="/posts?tags=user:big_contributor">600</a>' }, joined: '2014-01-01', counts: COUNTS, fastPace: true,
  census: { blue_archive: { count: 3400, rank: 130, of: 3000, total: 1000000 } }, reports: reportOf(false),
  before: async ({ env, key }) => {
    const r = await makeClient(env).call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: key, ...STALE });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  },
  ...opts,
});
const openCustomize = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content');
  await until(() => modal.querySelector('textarea'), 'editor');
  return modal;
};
const rowOf = (modal, text) => byText(modal, '.dpc-tb-row', text);
const status = (modal) => modal.querySelector('.dpc-tb .dpc-status').textContent;
const reportAsks = (h) => h.log.danbooru.filter((d) => /reports\/posts\.json/.test(d.url)).map((d) => decodeURIComponent(d.url));
const serverBadge = async (h) => ((await makeClient(h.env).call('GET', '/api/profile/600')).data.tag_badges || []).find((b) => b.tag === 'blue_archive');

test('Refresh rank: reads the report again, finds the person in places 101 to 150 and saves the new place', async () => {
  const h = await editorPage();
  const modal = await openCustomize(h);
  const row = rowOf(modal, 'Blue Archive');
  assert.match(row.textContent, /130/, 'the old place from the bot count');
  assert.equal(reportAsks(h).length, 0, 'the editor itself asked for no report');
  byText(row, 'button', 'Refresh rank').click();
  await until(() => /up to date/.test(status(modal)), 'the new place');
  const asks = reportAsks(h);
  assert.equal(asks.length, 2, 'the top 100, then the report without the first 50 uploaders');
  assert.ok(/search\[group_limit\]=100/.test(asks[0]) && /search\[tags\]=blue_archive&/.test(asks[0] + '&'), asks[0]);
  assert.equal((asks[1].match(/-user:/g) || []).length, 50, 'the first 50 uploaders are left out');
  const saved = await serverBadge(h);
  assert.equal(saved.rank, 120, 'the new place is saved');
  assert.equal(saved.tier, 'top5pct');
  assert.ok(saved.uploaders >= 3000, 'the number of uploaders comes from the bot count');
  assert.match(rowOf(modal, 'Blue Archive').textContent, /120/);
  assert.ok(byText(rowOf(modal, 'Blue Archive'), 'button', 'Refresh rank'), 'the button is back');
});

test('Refresh rank when Danbooru refuses places 101 to 150: the bot place stays, nothing is lost, and the second request is not repeated for a day', async () => {
  const h = await editorPage({ reports: reportOf(true) });
  const modal = await openCustomize(h);
  byText(rowOf(modal, 'Blue Archive'), 'button', 'Refresh rank').click();
  await until(() => /Nothing changed/.test(status(modal)), 'nothing changed');
  const first = reportAsks(h).length;
  assert.equal(first, 2, 'the top 100 and the refused request');
  assert.ok(Number(h.store.get('reportReachFail')) > 0, 'the refusal is remembered');
  assert.equal((await serverBadge(h)).rank, 130, 'still the bot place');
  byText(rowOf(modal, 'Blue Archive'), 'button', 'Refresh rank').click();
  await until(() => reportAsks(h).length > first, 'the second refresh');
  await until(() => /Nothing changed/.test(status(modal)) && !byText(modal, 'button[disabled]', 'Refresh rank'), 'done');
  assert.equal(reportAsks(h).length, first + 1, 'only the top 100 is asked again: the refused request waits a day');
});

test('Refresh rank only offered on your own held badges, and the editor of somebody else has none', async () => {
  const h = await setup({
    userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member', profile: { bio: 'hi' },
    statRows: { Uploads: '<a href="/posts?tags=user:big_contributor">600</a>' }, joined: '2014-01-01', counts: COUNTS, fastPace: true,
    census: { blue_archive: { count: 3400, rank: 130, of: 3000, total: 1000000 } },
    before: async ({ env, key }) => {
      const r = await makeClient(env).call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: key, ...STALE }).catch(() => null);
      void r;
    },
  });
  await until(() => h.doc.querySelector('#dpc-root'), 'layout');
  assert.ok(!byText(h.doc, 'button', 'Refresh rank'), 'a visitor has no editor at all');
});

// ------------------------------------------------------------------ read-only mode

test('while the server is read-only a change shows the server message (with the admin note) and nothing is saved', async () => {
  const h = await editorPage();
  const modal = await openCustomize(h);
  await adminReadOnlyToggle(h.env, { on: true, note: 'Moving the database, back soon' });
  byText(rowOf(modal, 'Blue Archive'), 'button', 'Hide').click();
  await until(() => /read-only mode/.test(status(modal)), 'the message');
  assert.match(status(modal), /Try again in a few minutes/);
  assert.match(status(modal), /Moving the database, back soon/);
  assert.ok(byText(rowOf(modal, 'Blue Archive'), 'button', 'Hide'), 'the button stays Hide: nothing changed');
  const saved = await serverBadge(h);
  assert.ok(saved && !saved.hidden, 'still shown');
  // maintenance over: the same click works
  await adminReadOnlyToggle(h.env, { on: false });
  byText(rowOf(modal, 'Blue Archive'), 'button', 'Hide').click();
  await until(() => byText(rowOf(modal, 'Blue Archive'), 'button', 'Show'), 'hidden now');
});
