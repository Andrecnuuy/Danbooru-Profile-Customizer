// The picture outline (2.5.0): its colour and effects, on the profile and in the editor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { setup, tick, until } from './harness.mjs';

const byText = (root, sel, text) => [...root.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const page = (profile, opts = {}) => setup({ userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', rememberKey: true, profile: { bio: 'hi', ...profile }, ...opts });
const serverProfile = async (h) => (await makeClient(h.env).call('GET', '/api/profile/600')).data.profile;
const box = (h) => h.doc.querySelector('.dpc-root .dpc-pfp');

test('the outline has the chosen colour and effect', async () => {
  const h = await page({ pfp_outline: '#ff77cc', pfp_effect: 'sparkle' });
  await until(() => box(h), 'the picture');
  assert.equal(box(h).style.getPropertyValue('--dpc-ol'), '#ff77cc');
  assert.ok(box(h).classList.contains('dpc-fx-sparkle'));
  assert.equal(box(h).querySelectorAll('.dpc-spark').length, 6);
});

test('without a choice there is no effect and no colour of its own', async () => {
  const h = await page({});
  await until(() => box(h), 'the picture');
  assert.equal(box(h).style.getPropertyValue('--dpc-ol'), '');
  assert.equal(box(h).querySelectorAll('.dpc-fx').length, 0);
});

test('the editor saves the colour and the effect, and "Usual colour" takes the colour away', async () => {
  const h = await page({});
  await until(() => box(h), 'the picture');
  const open = async () => {
    byText(h.doc, '.dpc-nav', 'Customize Profile').click();
    return until(() => h.doc.querySelector('.dpc-modal .dpc-outline'), 'the outline fields');
  };
  const field = await open();
  const code = field.querySelector('input[aria-label="Outline colour: colour code"]');
  const usual = field.querySelector('.dpc-colour-usual');
  const effect = field.querySelector('select[aria-label="Outline effect"]');
  assert.equal(effect.disabled, false);
  assert.equal(usual.disabled, true);
  code.value = '3ca';
  code.dispatchEvent(new h.w.Event('input'));
  assert.equal(usual.disabled, false);
  effect.value = 'ring';
  effect.dispatchEvent(new h.w.Event('change'));
  assert.ok(field.querySelector('.dpc-pfp-demo.dpc-fx-ring .dpc-fx-spin'), 'the preview follows');
  const save = () => byText(h.doc.querySelector('.dpc-modal'), 'button.dpc-primary', 'Save').click();
  save();
  await until(() => /Saved|Nothing changed/.test(h.doc.querySelector('.dpc-modal').textContent), 'saved');
  let stored = await serverProfile(h);
  assert.equal(stored.pfp_outline, '#33ccaa');
  assert.equal(stored.pfp_effect, 'ring');
  usual.click();
  effect.value = '';
  save();
  for (let i = 0; i < 100 && (stored = await serverProfile(h)).pfp_effect; i += 1) await tick(50);
  assert.equal(stored.pfp_effect, undefined);
  assert.equal(stored.pfp_outline, undefined);
});

test('a Member can pick the colour and the shape but not an effect', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', currentUserId: 500, currentUserName: 'plain_member', rememberKey: true, profile: { bio: 'hi' }, level: 20 });
  await until(() => h.doc.querySelector('.dpc-root'), 'the profile');
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const field = await until(() => h.doc.querySelector('.dpc-modal .dpc-outline'), 'the outline fields');
  assert.equal(field.querySelector('select[aria-label="Outline effect"]').disabled, true);
  assert.equal(field.querySelector('select[aria-label="Picture shape"]').disabled, false);
  assert.equal(field.querySelector('input[aria-label="Outline colour: colour code"]').disabled, false);
});
