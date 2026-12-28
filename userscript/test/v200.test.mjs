// What version 2.0.0 added (Batch 8/8): hide / show single tag badges, and the wording for automatic passkeys (the Worker sends them).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { setSetting } from '../../server/src/grants.js';
import { setup, tick, until } from './harness.mjs';

const ICON_A = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
const ICON_B = 'https://cdn.donmai.us/original/cc/dd/ccddeeff001122334455667788990011.png';
const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const own = { currentUserId: 600, currentUserName: 'big_contributor' };
const ROWS = { Uploads: '<a href="/posts?tags=user:big_contributor">600</a>' };
const COUNTS = { 'user:big_contributor blue_archive': 1340, blue_archive: 100000, 'user:big_contributor hatsune_miku': 2500, hatsune_miku: 200000 };
const rep = (id, name, mine, size = 21) => {
  // a whole report of `size` uploaders (Danbooru answers the first rows of it); the person sits at the place given
  const rows = Array.from({ length: size }, (_, i) => ({ id: 9000 + i, name: 'uploader_' + i, count: 6000 - (i + 1) * 10 }));
  rows[mine - 1] = { id, name, count: 6000 - mine * 10 };
  return rows;
};
const REPORTS = { blue_archive: rep(600, 'big_contributor', 15, 300), hatsune_miku: rep(600, 'big_contributor', 1) }; // place 15 of 300: top 5%
const MIKU = { tag: 'hatsune_miku', category: 'character', name: 'Miku', icon: ICON_A, count: 2500, total: 200000, rank: 1, tier: 'top1' };
const BLUE = { tag: 'blue_archive', category: 'copyright', name: 'Blue Archive', icon: ICON_B, count: 1340, total: 100000, rank: 15, uploaders: 300, tier: 'top5pct' };

const CENSUS = { blue_archive: { count: 1340, rank: 15, of: 300, total: 100000 } }; // the bot's finished ranking of the tag (2.2.1)
const page = (opts = {}) => setup({ userId: 600, name: 'big_contributor', ...own, profile: { bio: 'hi' }, rememberKey: true, statRows: ROWS, joined: '2014-01-01', counts: COUNTS, reports: REPORTS, census: CENSUS, fastPace: true, ...opts });
const seeded = (list, hidden = []) => ({
  before: async ({ env, key }) => {
    const c = makeClient(env);
    for (const b of list) {
      const r = await c.call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: key, ...b });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    }
    for (const tag of hidden) {
      const r = await c.call('POST', '/api/tag-badge/visibility', { user_id: 600, passkey: key, tag, hidden: true });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    }
  },
});
const posts = (h, path) => h.log.server.filter((r) => r.method === 'POST' && r.path === path);
const serverProfile = async (h, id) => (await makeClient(h.env).call('GET', '/api/profile/' + id)).data;
const tagBadges = (h) => [...h.doc.querySelectorAll('.dpc-badges .dpc-tbadge')];
const nameOf = (b) => b.querySelector('.dpc-tip strong').textContent;
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const openCustomize = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content');
  await until(() => modal.querySelector('textarea'), 'editor');
  return modal;
};
const rowOf = (modal, text) => byText(modal, '.dpc-tb-row', text);

// ------------------------------------------------------------------ hide / show a tag badge

test('the editor lists a Hide button per held badge; hiding keeps the badge but nobody sees it, Show brings it back', async () => {
  const h = await page(seeded([MIKU, BLUE]));
  const modal = await openCustomize(h);
  assert.equal([...modal.querySelectorAll('.dpc-tb-row')].length, 2);
  assert.ok(byText(rowOf(modal, 'Miku'), 'button', 'Hide'));
  assert.ok(byText(rowOf(modal, 'Blue Archive'), 'button', 'Hide'));
  assert.match(modal.querySelector('.dpc-tb').textContent, /"Hide" keeps a badge but stops it from showing on your profile/);

  byText(rowOf(modal, 'Miku'), 'button', 'Hide').click();
  await until(() => byText(rowOf(modal, 'Miku'), 'button', 'Show'), 'the button turned into Show');
  assert.match(rowOf(modal, 'Miku').textContent, /hidden/);
  assert.ok(rowOf(modal, 'Miku').classList.contains('dpc-tb-off'), 'the row is dimmed');
  assert.ok(!/hidden/.test(rowOf(modal, 'Blue Archive').textContent));
  assert.match(modal.querySelector('.dpc-tb .dpc-status').textContent, /"Miku" badge is hidden: nobody sees it on your profile/);
  assert.deepEqual(posts(h, '/api/tag-badge/visibility').map((r) => [r.body.tag, r.body.hidden]), [['hatsune_miku', true]]);
  assert.deepEqual((await serverProfile(h, 600)).tag_badges.map((b) => b.tag), ['blue_archive'], 'what others see');

  byText(rowOf(modal, 'Miku'), 'button', 'Show').click();
  await until(() => byText(rowOf(modal, 'Miku'), 'button', 'Hide'), 'back to Hide');
  assert.ok(!rowOf(modal, 'Miku').classList.contains('dpc-tb-off'));
  assert.match(modal.querySelector('.dpc-tb .dpc-status').textContent, /shown on your profile again/);
  assert.deepEqual((await serverProfile(h, 600)).tag_badges.map((b) => b.tag), ['blue_archive', 'hatsune_miku']);
});

test('a hidden badge is not drawn on the profile, for the owner or for visitors, and the editor still lists it as hidden', async () => {
  const h = await page(seeded([MIKU, BLUE], ['hatsune_miku']));
  await layout(h);
  await until(() => tagBadges(h).length >= 1, 'badges drawn');
  assert.deepEqual(tagBadges(h).map(nameOf), ['Blue Archive']);
  const modal = await openCustomize(h);
  assert.match(rowOf(modal, 'Miku').textContent, /hidden/);
  assert.ok(byText(rowOf(modal, 'Miku'), 'button', 'Show'));

  const visitor = await setup({ userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member', profile: { bio: 'hi' }, statRows: ROWS, counts: COUNTS, reports: REPORTS, census: CENSUS, fastPace: true, ...seeded([MIKU, BLUE], ['hatsune_miku']) });
  await layout(visitor);
  await until(() => tagBadges(visitor).length >= 1, 'visitor badges');
  assert.deepEqual(tagBadges(visitor).map(nameOf), ['Blue Archive']);
});

test('hidden badges are still re-checked (a better tier is saved, they stay hidden and out of sight)', async () => {
  const h = await page(seeded([{ ...MIKU, tier: 'top10', rank: 8, count: 1100, total: 50000 }, BLUE], ['hatsune_miku']));
  await until(() => posts(h, '/api/tag-badge/claim').some((r) => r.body.tag === 'hatsune_miku'), 'the hidden badge was checked and updated');
  assert.ok(posts(h, '/api/tag-badge/mine').length >= 1, 'the full list (hidden ones too) was asked for');
  const mine = (await makeClient(h.env).call('POST', '/api/tag-badge/mine', { user_id: 600, passkey: h.key })).data.badges;
  const miku = mine.find((b) => b.tag === 'hatsune_miku');
  assert.equal(miku.tier, 'top1');
  assert.equal(miku.hidden, true, 'still hidden after the update');
  await tick(100);
  assert.ok(!tagBadges(h).some((b) => nameOf(b) === 'Miku'), 'not drawn');
});

test('every badge hidden: the page shows none, the owner\'s script still re-checks them (and releases one that no longer qualifies)', async () => {
  const h = await page({ counts: { ...COUNTS, 'user:big_contributor hatsune_miku': 60 }, ...seeded([MIKU], ['hatsune_miku']) });
  await layout(h);
  await until(() => posts(h, '/api/tag-badge/release').length === 1, 'released after the check');
  assert.equal(posts(h, '/api/tag-badge/release')[0].body.tag, 'hatsune_miku');
  assert.equal(tagBadges(h).length, 0);
  assert.deepEqual((await makeClient(h.env).call('POST', '/api/tag-badge/mine', { user_id: 600, passkey: h.key })).data.badges, []);
});

test('own page with no tag badges at all: nothing is read from Danbooru, and the empty check is remembered', async () => {
  const h = await page();
  await layout(h);
  await until(() => Number(h.store.get('tagCheck.600')) > 0, 'the empty check is remembered');
  assert.ok(!h.log.danbooru.some((d) => /reports\/posts|related_tag/.test(d.url)), 'no tag counting for nothing');
  const again = await page({ storage: { 'tagCheck.600': Math.floor(Date.now() / 1000) } });
  await layout(again);
  await tick(150);
  assert.equal(posts(again, '/api/tag-badge/mine').length, 0, 'a fresh check asks for nothing');
});

test('without a saved passkey the public list is all the script can re-check (hidden ones wait until it is unlocked)', async () => {
  const h = await page({ rememberKey: false, ...seeded([MIKU, BLUE], ['hatsune_miku']) });
  await layout(h);
  await tick(150);
  assert.equal(posts(h, '/api/tag-badge/mine').length, 0);
  assert.deepEqual(tagBadges(h).map(nameOf), ['Blue Archive']);
});

// ------------------------------------------------------------------ automatic passkeys

const autoOn = { mode: 'manual', userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts', before: async ({ env }) => { await setSetting(env, 'auto_mode', 'on'); } };

test('automatic passkeys: the window says the server sends it, a request is answered at once, and the passkey unlocks the editor', async () => {
  const h = await setup(autoOn);
  const modal = await openCustomize500(h);
  assert.match(modal.textContent, /Request a passkey and the server sends it to your Danbooru dmails right away/);
  assert.match(modal.textContent, /within a minute or two/);
  assert.ok(!/admin sends it/.test(modal.textContent));

  byText(modal, 'button', 'Request a passkey').click();
  await until(() => /A passkey was sent by dmail to plain member/.test(modal.textContent), 'sent message');
  assert.match(modal.textContent, /When the dmail arrives, copy the passkey from it and paste it below/);
  assert.equal(h.danbooru.dmails.length, 1);
  assert.equal(h.danbooru.dmails[0].to_id, 500);

  const key = h.danbooru.lastPasskey();
  const input = modal.querySelector('input[placeholder^="xxxxx"]');
  input.value = key;
  byText(modal, 'button', 'Unlock').click();
  await until(() => modal.querySelector('textarea'), 'the editor after unlocking');
});

test('automatic passkeys: "Test connection" says so; when it is off the old wording stays', async () => {
  const h = await setup(autoOn);
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  await until(() => h.doc.querySelector('.dpc-modal'), 'settings');
  byText(h.doc, '.dpc-modal button', 'Test connection').click();
  await until(() => /Passkey verification is on/.test(h.doc.querySelector('.dpc-modal').textContent), 'status line');
  assert.match(h.doc.querySelector('.dpc-modal').textContent, /Passkeys are sent automatically \(within a minute or two\)/);

  const off = await setup({ ...autoOn, before: undefined });
  byText(off.doc, '.dpc-nav', 'Customizer setting').click();
  await until(() => off.doc.querySelector('.dpc-modal'), 'settings');
  byText(off.doc, '.dpc-modal button', 'Test connection').click();
  await until(() => /Passkey verification is on/.test(off.doc.querySelector('.dpc-modal').textContent), 'status line');
  assert.match(off.doc.querySelector('.dpc-modal').textContent, /by hand \(1-3 business days\)/);
});

async function openCustomize500(h) {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content');
  return modal;
}
