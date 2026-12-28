// The userscript against a server in manual-verification mode: request a passkey, wait-time message, remember me,
// open mode (verification switched off), level refresh queue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { SECRET, agentCall, setup, until } from './harness.mjs';

const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const openCustomize = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content');
  return modal;
};
const modalBtn = (h, text) => byText(h.doc, '.dpc-modal button', text);
const me = { userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts', mode: 'manual' };
const adminCall = async (h, path, body) => {
  const c = makeClient(h.env);
  await c.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  return c.admin('POST', path, body);
};

test('manual: request a passkey, see the wait time, then unlock with the passkey from the dmail', async () => {
  const h = await setup(me);
  const modal = await openCustomize(h);
  assert.match(modal.textContent, /Request a passkey/);
  assert.match(modal.textContent, /admin sends it to your Danbooru dmails/);
  assert.match(modal.textContent, /1-3 business days/, 'the agent script is not running');
  assert.match(modal.textContent, /after 3 days, dmail @andrecnuuy/);
  assert.ok(byText(h.doc, '.dpc-modal a', 'Browse the profile database').href.endsWith('/database'));

  modalBtn(h, 'Request a passkey').click();
  await until(() => /request was received/.test(modal.textContent), 'request accepted');
  const sent = h.log.server.find((s) => s.path === '/api/passkey/request');
  assert.deepEqual(sent.body, { user_id: 500, user_name: 'plain_member' });

  // The admin's agent picks it up and dmails the passkey; the user pastes it.
  const issued = (await agentCall(h.env, 'issue', { user_id: 500 })).data;
  await agentCall(h.env, 'sent', { user_id: 500 });
  modal.querySelector('input[type="text"]').value = issued.passkey;
  modalBtn(h, 'Unlock').click();
  await until(() => modal.querySelector('textarea'), 'editor');
  assert.match(modal.textContent, /Profile database/);
  assert.equal(h.store.get('passkey.500'), issued.passkey, 'remember me is on by default');
});

test('manual: the wait time says 5-15 minutes while the agent script is running', async () => {
  const h = await setup(me);
  await agentCall(h.env, 'poll', {});
  const modal = await openCustomize(h);
  assert.match(modal.textContent, /5-15 minutes/);
  assert.doesNotMatch(modal.textContent, /business days/);
});

test('remember me: off = the passkey is used for this window only; on = filled in next time', async () => {
  const h = await setup({ ...me, profile: { bio: 'hello' } });
  let modal = await openCustomize(h);
  const box = modal.querySelector('input[type="checkbox"]');
  assert.equal(box.checked, true);
  box.checked = false;
  modal.querySelector('input[type="text"]').value = h.key;
  modalBtn(h, 'Unlock').click();
  await until(() => modal.querySelector('textarea'), 'editor');
  assert.equal(h.store.get('passkey.500'), undefined, 'not stored');
  assert.equal(h.store.get('rememberMe'), false);
  assert.equal(byText(h.doc, '.dpc-modal button', 'Forget passkey'), undefined, 'nothing to forget');

  // Saving still works with the passkey that is only held in memory.
  modal.querySelector('textarea').value = 'changed without remembering';
  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  assert.equal((await makeClient(h.env).call('GET', '/api/profile/500')).data.profile.bio, 'changed without remembering');

  // Next time: asked again, and the choice is remembered.
  h.doc.querySelector('.dpc-modal-head button').click();
  modal = await openCustomize(h);
  assert.equal(modal.querySelector('input[type="checkbox"]').checked, false, 'the checkbox keeps the last choice');
  modal.querySelector('input[type="checkbox"]').checked = true;
  modal.querySelector('input[type="text"]').value = h.key;
  modalBtn(h, 'Unlock').click();
  await until(() => modal.querySelector('textarea'), 'editor');
  assert.equal(h.store.get('passkey.500'), h.key);

  // And now it goes straight to the editor.
  h.doc.querySelector('.dpc-modal-head button').click();
  modal = await openCustomize(h);
  assert.ok(modal.querySelector('textarea'), 'no passkey prompt');
  assert.equal(modal.querySelector('textarea').value, 'changed without remembering');
});

test('open mode: with verification off the window opens without a passkey and saving works', async () => {
  const h = await setup(me);
  assert.equal((await adminCall(h, 'settings', { verification: 'off' })).data.verification, 'off');
  const modal = await openCustomize(h);
  assert.ok(modal.querySelector('textarea'), 'straight to the editor');
  assert.match(modal.textContent, /verification is switched off/);
  assert.equal([...modal.querySelectorAll('input[type="checkbox"]')].some((b) => /remember/i.test(b.parentNode.textContent)), false, 'no remember-me box needed');
  modal.querySelector('textarea').value = 'written without a passkey';
  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  const save = h.log.server.find((s) => s.path === '/api/profile');
  assert.equal('passkey' in save.body, false, 'no passkey was sent');
  assert.equal((await makeClient(h.env).call('GET', '/api/profile/500')).data.profile.bio, 'written without a passkey');
  assert.equal(h.store.get('passkey.500'), undefined);

  // Turned on again: the same window now asks for a passkey.
  await adminCall(h, 'settings', { verification: 'on' });
  h.doc.querySelector('.dpc-modal-head button').click();
  const again = await openCustomize(h);
  assert.match(again.textContent, /Request a passkey/);
});

test('open mode: a profile that already owns a passkey stays protected and asks for it', async () => {
  const h = await setup({ ...me, profile: { bio: 'owned' } });
  await adminCall(h, 'settings', { verification: 'off' });
  const modal = await openCustomize(h);
  assert.ok(modal.querySelector('textarea') === null);
  assert.match(modal.textContent, /already has a passkey/);
  modal.querySelector('input[type="text"]').value = h.key;
  modalBtn(h, 'Unlock').click();
  await until(() => modal.querySelector('textarea'), 'editor');
});

test('a stale remembered passkey (admin reset it) sends the user back to the request screen', async () => {
  const h = await setup({ ...me, profile: { bio: 'x' }, storage: {} });
  h.store.set('passkey.500', h.key);
  await adminCall(h, 'passkey/500'.replace('passkey', 'requests') + '/dismiss', {}); // dismiss the sent request
  const c = makeClient(h.env);
  await c.admin('POST', 'login', { username: 'The_Chaplain', passkey: SECRET });
  await c.admin('DELETE', 'passkey/500');
  const modal = await openCustomize(h);
  assert.match(modal.textContent, /no longer valid/);
  assert.equal(h.store.get('passkey.500'), undefined);
  assert.match(modal.textContent, /Request a passkey/);
});

test('level refresh in manual mode is queued for the agent and answered later', async () => {
  const h = await setup({ ...me, profile: { bio: 'hi' } });
  h.store.set('passkey.500', h.key);
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  await until(() => h.doc.querySelector('.dpc-modal'), 'settings');
  byText(h.doc, '.dpc-modal button', 'Refresh my level').click();
  await until(() => /checked soon/.test(h.doc.querySelector('.dpc-modal').textContent), 'queued message');
  assert.match(h.doc.querySelector('.dpc-modal').textContent, /1-3 business days/);

  const poll = (await agentCall(h.env, 'poll', {})).data;
  assert.deepEqual(poll.level_checks, [500]);
  await agentCall(h.env, 'level', { user_id: 500, name: 'plain_member', level: 35, level_string: 'Contributor' });
  byText(h.doc, '.dpc-modal button', 'Refresh my level').click();
  await until(() => /GIFs and background music are allowed/.test(h.doc.querySelector('.dpc-modal').textContent) || /allowed for your account/i.test(h.doc.querySelector('.dpc-modal').textContent), 'allowed message');
});

test('settings: test connection also tells the visitor how passkeys are handled right now', async () => {
  const h = await setup({ ...me });
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  await until(() => h.doc.querySelector('.dpc-modal'), 'settings');
  byText(h.doc, '.dpc-modal button', 'Test connection').click();
  await until(() => /Passkey verification is on/.test(h.doc.querySelector('.dpc-modal').textContent), 'status line');
  assert.match(h.doc.querySelector('.dpc-modal').textContent, /by hand \(1-3 business days\)/);
});
