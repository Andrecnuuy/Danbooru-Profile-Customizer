// 2.7.0 in the page: the Discord layout, picture shapes, colour codes, the offer of a community profile, medal level names,
// small medal pictures and the owner's numbers in the texts. (Sizes and positions are checked in a browser by layout-check.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensureSchema } from '../../server/src/schema.js';
import { setSetting } from '../../server/src/grants.js';
import { makeClient } from '../../server/test/helpers.mjs';
import { setup, until } from './harness.mjs';

const R = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.jpg';
const L = 'https://cdn.donmai.us/original/11/22/112233445566778899aabbccddeeff00.jpg';
const own = { currentUserId: 600, currentUserName: 'big_contributor' };
const page = (opts = {}) => setup({ userId: 600, name: 'big_contributor', ...own, ...opts });
const byText = (root, sel, text) => [...root.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const pfp = (h) => h.doc.querySelector('.dpc-root .dpc-pfp');
const serverProfile = async (h) => (await makeClient(h.env).call('GET', '/api/profile/600')).data.profile;
const openCustomize = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  await until(() => h.doc.querySelector('.dpc-modal .dpc-outline'), 'editor');
  return h.doc.querySelector('.dpc-modal');
};
const type = (h, input, value) => {
  input.value = value;
  input.dispatchEvent(new h.w.Event('input'));
};
const choose = (h, select, value) => {
  select.value = value;
  select.dispatchEvent(new h.w.Event('change'));
};

test('discord layout: one banner on top, no side banners, the chosen picture shape and effect colour', async () => {
  const h = await page({ profile: { layout: 'discord', bio: 'hi', banner_top: R, banner_left: L, pfp_shape: 'square', pfp_effect: 'sparkle', pfp_effect_color: '#00ff00' } });
  const root = await layout(h);
  await until(() => pfp(h), 'the picture');
  assert.ok(root.classList.contains('dpc-discord'));
  assert.match(root.querySelector('.dpc-topbanner img').getAttribute('src'), /aabbccddeeff00112233445566778899/);
  assert.equal(root.querySelector('.dpc-banner-left'), null);
  assert.ok(pfp(h).classList.contains('dpc-shape-square'));
  assert.equal(pfp(h).style.getPropertyValue('--dpc-fxc'), '#00ff00');
});

test('without a choice the picture is a circle and there is no top banner', async () => {
  const h = await page({ profile: { bio: 'hi' } });
  const root = await layout(h);
  await until(() => pfp(h), 'the picture');
  assert.ok(pfp(h).classList.contains('dpc-shape-circle'));
  assert.equal(root.querySelector('.dpc-topbanner'), null);
});

test('editor: shape, typed colour codes, a colour from the palette and the discord layout are saved', async () => {
  const h = await page({ profile: { bio: 'hi' }, rememberKey: true });
  await layout(h);
  const modal = await openCustomize(h);
  const top = modal.querySelector('.dpc-top-fields');
  const layoutSel = modal.querySelector('select[aria-label="Profile layout"]');
  assert.equal(top.style.display, 'none');
  choose(h, layoutSel, 'discord');
  assert.equal(top.style.display, '');
  choose(h, modal.querySelector('select[aria-label="Picture shape"]'), 'rounded');
  choose(h, modal.querySelector('select[aria-label="Outline effect"]'), 'sparkle');
  type(h, modal.querySelector('input[aria-label="Outline colour: colour code"]'), 'rgb(255, 0, 0)');
  modal.querySelector('button[aria-label="Effect colour: open the palette"]').click();
  const swatches = [...modal.querySelectorAll('.dpc-palette button[data-colour]')];
  assert.ok(swatches.length >= 150, 'a full palette');
  swatches[3].click();
  byText(modal, 'button.dpc-primary', 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  const stored = await serverProfile(h);
  assert.equal(stored.layout, 'discord');
  assert.equal(stored.pfp_shape, 'rounded');
  assert.equal(stored.pfp_outline, '#ff0000');
  assert.equal(stored.pfp_effect, 'sparkle');
  assert.equal(stored.pfp_effect_color, swatches[3].dataset.colour);
});

/** A passkey for user 600, and a profile somebody else put on them before they used the script. */
const offered = (data) => async ({ env, danbooru, store }) => {
  await ensureSchema(env);
  const db = env.PROFILES_DB.raw;
  db.prepare('INSERT INTO profiles (user_id, data, user_name, level, level_string, disabled, version, created_at, updated_at) VALUES (600, ?, ?, 35, ?, 0, 1, 1, 1)').run(JSON.stringify(data), 'big_contributor', 'Contributor');
  db.prepare('INSERT INTO profile_temp (user_id, created_at) VALUES (600, 1)').run();
  await makeClient(env).call('POST', '/api/passkey/request', { user_id: 600 });
  store.set('passkey.600', danbooru.lastPasskey());
};

test('a profile others made is offered, and can be taken over', async () => {
  const h = await page({ before: offered({ bio: 'made for you', layout: 'discord' }) });
  await layout(h);
  const modal = await openCustomize(h);
  assert.match(modal.querySelector('.dpc-offer').textContent, /People already made a profile for you/);
  assert.equal(modal.querySelector('textarea').value, '', 'nothing is filled in before the choice');
  byText(modal, '.dpc-offer button', 'Start from it').click();
  await until(() => modal.querySelector('textarea').value === 'made for you', 'filled in');
  assert.equal(modal.querySelector('select[aria-label="Profile layout"]').value, 'discord');
  byText(modal, 'button.dpc-primary', 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  assert.equal(modal.querySelector('.dpc-offer'), null);
  assert.equal((await serverProfile(h)).bio, 'made for you');
});

test('... or left aside, to start from scratch', async () => {
  const h = await page({ before: offered({ bio: 'made for you' }) });
  await layout(h);
  const modal = await openCustomize(h);
  byText(modal, '.dpc-offer button', 'Start from scratch').click();
  await until(() => /Starting from scratch/.test(modal.querySelector('.dpc-offer').textContent), 'chosen');
  type(h, modal.querySelector('textarea'), 'my own');
  byText(modal, 'button.dpc-primary', 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  assert.equal((await serverProfile(h)).bio, 'my own');
});

test('medals: a level can have its own name, and the pictures are the small copies', async () => {
  const h = await page({
    profile: { bio: 'hi' },
    rememberKey: true,
    statRows: { Approvals: '<a href="/post_approvals">2,500</a>', 'Post Changes': '<a href="/post_versions">30,000</a>' },
    before: async ({ env }) => {
      await ensureSchema(env);
      env.PROFILES_DB.raw.prepare("UPDATE medal_defs SET level_names = ? WHERE id = 'approvals'").run(JSON.stringify(['Doorman', 'Gatekeeper {n}', '', '']));
    },
  });
  await layout(h);
  const names = () => [...h.doc.querySelectorAll('.dpc-badges .dpc-medal .dpc-tip strong')].map((n) => n.textContent);
  await until(() => names().includes('Gatekeeper 2000'), 'the level name');
  assert.ok(!names().includes('Approver'));
  assert.ok(names().includes('Gardener'), 'a medal without level names keeps its name');
  const sources = [...h.doc.querySelectorAll('.dpc-badges .dpc-medal img')].map((i) => i.getAttribute('src'));
  await until(() => [...h.doc.querySelectorAll('.dpc-badges .dpc-medal img')].every((i) => i.getAttribute('src')), 'pictures');
  for (const img of h.doc.querySelectorAll('.dpc-badges .dpc-medal img')) assert.match(img.getAttribute('src'), /\/180x180\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{32}\.jpg$/, `not a small copy (${sources.length} pictures)`);
});

test("the badge requests window says the owner's numbers", async () => {
  const h = await page({
    profile: { bio: 'hi' },
    rememberKey: true,
    before: async ({ env }) => {
      await ensureSchema(env);
      await setSetting(env, 'site_rules', JSON.stringify({ rename_days: 5 }));
    },
  });
  await layout(h);
  const link = await until(() => h.doc.querySelector('a.dpc-nav-bur'), 'the link');
  link.click();
  await until(() => /everybody votes for 5 days/.test(h.doc.querySelector('.dpc-modal')?.textContent || ''), 'the number of days');
});
