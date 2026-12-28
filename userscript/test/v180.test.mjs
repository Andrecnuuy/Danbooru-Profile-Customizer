// What version 1.8.0 added (Batch 6/8): the hidden admin entrance (editor key typed into "Preview bio", "Edit this profile" in the menu bar,
// the same editor form saved through the admin endpoints) and the small "Temporary profile" label. Everything runs against the real Worker code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { setup, until, tick } from './harness.mjs';

const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const posts = (h, path) => h.log.server.filter((r) => r.method === 'POST' && r.path === path);
const setValue = (input, value) => { input.value = value; input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true })); input.dispatchEvent(new input.ownerDocument.defaultView.Event('change', { bubbles: true })); };
const serverProfile = async (h, id) => (await makeClient(h.env).call('GET', '/api/profile/' + id)).data;
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const WRONG_KEY = 'dpce-aaaaa-bbbbb-ccccc-ddddd-eeeee-fffff';

// The admin's own page: his own editor is where the key is typed.
const ownPage = (opts = {}) => setup({ userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hi' }, rememberKey: true, ...opts });
// Somebody else's profile, seen by the admin.
const otherPage = (opts = {}) => setup({ userId: 77, name: 'newcomer', level: 20, currentUserId: 600, currentUserName: 'big_contributor', ...opts });

const openOwnEditor = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content');
  await until(() => modal.querySelector('textarea'), 'editor');
  return modal;
};
const navEdit = (h) => h.doc.querySelector('.dpc-nav-edit');
const openAdminEditor = async (h) => {
  const btn = await until(navEdit.bind(null, h), 'Edit this profile button');
  btn.click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'editor window');
  await until(() => modal.querySelector('textarea'), 'admin editor');
  return modal;
};
const pressSave = async (h, modal) => {
  byText(modal, 'button', 'Save').click();
  await until(() => /Saved|Nothing changed|ended|bad|could not/i.test([...modal.querySelectorAll('.dpc-status.dpc-ok, .dpc-status.dpc-warn, .dpc-status.dpc-bad')].map((n) => n.textContent).join('\n')), 'save result'); // (1.9.0: the name-style notice is a warning box too)
};

// ------------------------------------------------------------------ typing the key into "Preview bio"

test('the key typed into the bio box is traded for a session token: only the key is sent, only the token is kept', async () => {
  const h = await ownPage({ editor: 'key' });
  const modal = await openOwnEditor(h);
  const bio = modal.querySelector('textarea');
  setValue(bio, `Some words before\n${h.editorKey}\nand after`);
  byText(modal, 'button', 'Preview bio').click();
  await until(() => /Editor mode is on/.test(modal.textContent), 'editor mode message');

  const sent = posts(h, '/api/editor/enter');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body, { key: h.editorKey }, 'nothing but the key-shaped text goes to the server');
  const token = h.store.get('editorToken');
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify([...h.store]).includes(h.editorKey), 'the key itself is never kept');
  assert.ok(!bio.value.includes('dpce-'), 'the key is taken out of the box again');
  assert.ok(bio.value.includes('Some words before') && bio.value.includes('and after'), 'the rest of the text stays');
  // the session is real on the server
  assert.equal((await makeClient(h.env).call('POST', '/api/editor/check', { token })).status, 200);
});

test('text that does not have the shape of the key never reaches the server, and previews as usual', async () => {
  const h = await ownPage({ editor: 'key' });
  const modal = await openOwnEditor(h);
  setValue(modal.querySelector('textarea'), 'just a bio, with dpce-short and dpce-aaaaa-bbbbb in it');
  byText(modal, 'button', 'Preview bio').click();
  await until(() => modal.querySelector('.dpc-preview, [class*="preview"]') && /just a bio/.test(modal.textContent), 'preview');
  await tick(60);
  assert.equal(posts(h, '/api/editor/enter').length, 0);
  assert.equal(h.store.get('editorToken'), undefined);
  assert.ok(!/Editor mode/.test(modal.textContent));
});

test('a well-shaped but wrong key is refused quietly: no token, the box keeps its text, and it cannot be saved', async () => {
  const h = await ownPage({ editor: 'key' });
  const modal = await openOwnEditor(h);
  const bio = modal.querySelector('textarea');
  setValue(bio, WRONG_KEY);
  byText(modal, 'button', 'Preview bio').click();
  await until(() => /not accepted/.test(modal.textContent), 'refusal');
  assert.equal(h.store.get('editorToken'), undefined);
  assert.equal(bio.value, WRONG_KEY, 'the text stays so a typing error can be fixed');
  // the key shape never ends up in a saved profile, in the script or on the server
  byText(modal, 'button', 'Save').click();
  await until(() => /editor key/.test(modal.textContent), 'save refusal');
  assert.equal(posts(h, '/api/profile').length, 0);
  const direct = await makeClient(h.env).call('POST', '/api/profile', { user_id: 600, passkey: h.key, profile: { bio: WRONG_KEY } });
  assert.equal(direct.status, 422, JSON.stringify(direct.data));
  assert.match(direct.data.message, /editor key/);
});

test('after the admin made a new key the old one is refused', async () => {
  const h = await ownPage({ editor: 'key' });
  const { adminKeyChange } = await import('../../server/src/editor.js');
  await adminKeyChange(h.env, 'refresh');
  const modal = await openOwnEditor(h);
  setValue(modal.querySelector('textarea'), h.editorKey);
  byText(modal, 'button', 'Preview bio').click();
  await until(() => /not accepted/.test(modal.textContent), 'refusal');
  assert.equal(h.store.get('editorToken'), undefined);
});

test('guessing is rate limited: after 8 wrong keys the server stops answering the question', async () => {
  const h = await ownPage({ editor: 'key' });
  const modal = await openOwnEditor(h);
  const bio = modal.querySelector('textarea');
  for (let i = 0; i < 8; i++) {
    setValue(bio, WRONG_KEY);
    byText(modal, 'button', 'Preview bio').click();
    await until(() => posts(h, '/api/editor/enter').length === i + 1 && /not accepted/.test(modal.textContent), 'try ' + (i + 1));
    await tick(20);
  }
  setValue(bio, h.editorKey); // even the right key does not get through while the limit is on
  byText(modal, 'button', 'Preview bio').click();
  await until(() => /Too many tries/.test(modal.textContent), 'limit message');
  assert.equal(h.store.get('editorToken'), undefined);
});

// ------------------------------------------------------------------ the button in the menu bar

test('with a confirmed session, somebody else\'s profile has "Edit this profile" in the menu bar', async () => {
  const h = await otherPage({ editor: 'session' });
  const btn = await until(() => navEdit(h), 'button');
  assert.equal(btn.textContent, 'Edit this profile');
  assert.ok(h.doc.querySelector('#dpc-nav-row').contains(btn));
  assert.equal(posts(h, '/api/editor/check').length, 1, 'the server was asked first');
  assert.ok(btn.className.includes('py-1'), 'looks like the other links of the bar');
  assert.equal(h.doc.querySelectorAll('.dpc-nav-edit').length, 1);
});

test('nothing is shown, and nothing is asked, without a session or on pages that are not somebody else\'s profile', async () => {
  const a = await otherPage({ editor: 'key' }); // a key exists, this browser has no session
  await layout(a).catch(() => {});
  await tick(80);
  assert.equal(navEdit(a), null);
  assert.equal(posts(a, '/api/editor/check').length, 0);

  const b = await ownPage({ editor: 'session' }); // his own profile: the normal editor is there
  await layout(b);
  await tick(80);
  assert.equal(navEdit(b), null);
  assert.equal(posts(b, '/api/editor/check').length, 0);

  const c = await setup({ userId: 77, name: 'newcomer', level: 20, currentUserId: 600, currentUserName: 'big_contributor', path: '/posts', editor: 'session' });
  await tick(80);
  assert.equal(navEdit(c), null);
  assert.equal(posts(c, '/api/editor/check').length, 0, 'not a profile page');

  const d = await otherPage({ editor: 'key', storage: { editorToken: 'not-a-token' } }); // a stored value of the wrong shape is ignored without a request
  await tick(80);
  assert.equal(navEdit(d), null);
  assert.equal(posts(d, '/api/editor/check').length, 0);
});

test('a session the server no longer knows is thrown away, and the button never appears', async () => {
  const h = await otherPage({ editor: 'session' });
  await until(() => navEdit(h), 'button first');
  // the admin makes a new key: every session ends. The next page this browser opens still holds the old token.
  const { adminKeyChange } = await import('../../server/src/editor.js');
  await adminKeyChange(h.env, 'refresh');
  const h2 = await otherPage({ on: h, storage: { editorToken: h.editorToken } });
  await until(() => posts(h2, '/api/editor/check').length === 1, 'the check');
  await until(() => h2.store.get('editorToken') === undefined, 'the dead token to be removed');
  assert.equal(navEdit(h2), null);
});

// ------------------------------------------------------------------ editing somebody else's profile

test('the editor opens for the person on the page and saves a temporary profile through the admin endpoint', async () => {
  const h = await otherPage({ editor: 'session' });
  const modal = await openAdminEditor(h);
  const text = modal.textContent;
  assert.match(text, /Editor mode/);
  assert.match(text, /newcomer/);
  assert.match(text, /user #77/);
  assert.match(text, /no profile yet/);
  // what only belongs to the owner is not there
  assert.ok(!/Show my flag count/.test(text), 'no flag count box');
  assert.ok(!byText(modal, '.dpc-tb-row button', 'Remove'), 'no Remove / Hide on badges of somebody else');
  assert.match(text, /Medals and tag badges \(read from Danbooru\)/, '2.1.0: the editor can read their medals and tag badges');
  assert.ok(byText(modal, 'button', 'Fetch medals') && byText(modal, 'button', 'Scan their uploads'));
  assert.ok(!byText(modal, 'button', 'Remove my customization'), 'no remove button');
  assert.ok(!byText(modal, 'button', 'Forget passkey'), 'no passkey button');
  assert.ok(!byText(modal, 'button', 'Unlock'), 'no unlock form');

  setValue(modal.querySelector('textarea'), 'Made by the admin');
  await pressSave(h, modal);
  assert.match(modal.textContent, /Saved/);

  const sent = posts(h, '/api/editor/save');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.token, h.editorToken);
  assert.equal(sent[0].body.user_id, 77);
  assert.equal(sent[0].body.passkey, undefined, 'no passkey is involved');
  assert.equal(sent[0].body.profile.bio, 'Made by the admin');
  assert.equal(posts(h, '/api/profile').length, 0, 'the normal save path is not used');
  assert.ok(!h.log.danbooru.some((r) => r.url === '/users/77'), 'the flag count of somebody else is not read');

  const saved = await serverProfile(h, 77);
  assert.equal(saved.profile.bio, 'Made by the admin');
  assert.equal(saved.temp, true, 'a person without a profile gets a temporary one');
});

test('a second save of the same person stays temporary, and a second window shows what is saved', async () => {
  const h = await otherPage({ editor: 'session' });
  let modal = await openAdminEditor(h);
  setValue(modal.querySelector('textarea'), 'first');
  await pressSave(h, modal);
  h.doc.querySelector('.dpc-modal-head button').click();
  await tick(40);
  modal = await openAdminEditor(h);
  assert.equal(modal.querySelector('textarea').value, 'first');
  assert.match(modal.textContent, /temporary profile/i);
  setValue(modal.querySelector('textarea'), 'second');
  await pressSave(h, modal);
  const saved = await serverProfile(h, 77);
  assert.equal(saved.profile.bio, 'second');
  assert.equal(saved.temp, true);
});

test('editing a profile that belongs to its owner changes it and does not make it temporary', async () => {
  const h = await otherPage({ editor: 'session', profile: { bio: 'written by the owner' } });
  const modal = await openAdminEditor(h);
  assert.match(modal.textContent, /profile of their own/);
  assert.equal(modal.querySelector('textarea').value, 'written by the owner');
  setValue(modal.querySelector('textarea'), 'tidied by the admin');
  await pressSave(h, modal);
  const saved = await serverProfile(h, 77);
  assert.equal(saved.profile.bio, 'tidied by the admin');
  assert.ok(!saved.temp, 'still a real profile');
});

test('when the session ended while the window was open, saving says so and editor mode switches off', async () => {
  const h = await otherPage({ editor: 'session' });
  const modal = await openAdminEditor(h);
  const { adminKeyChange } = await import('../../server/src/editor.js');
  await adminKeyChange(h.env, 'refresh'); // everybody is logged out
  setValue(modal.querySelector('textarea'), 'too late');
  await pressSave(h, modal);
  assert.match(modal.textContent, /session has ended/);
  assert.equal(h.store.get('editorToken'), undefined);
  assert.equal(navEdit(h), null, 'the button goes away');
  assert.ok(!(await serverProfile(h, 77)).profile, 'nothing was saved');
});

test('the person\'s level does not limit the admin: GIFs and music are open in the form', async () => {
  const h = await otherPage({ editor: 'session' }); // level 20: a Member
  const modal = await openAdminEditor(h);
  assert.ok(!/Locked until you reach Contributor/.test(modal.textContent));
});

// ------------------------------------------------------------------ the label

test('a temporary profile shows a small plain "Temporary profile" label in the top left corner, and nothing else', async () => {
  const h = await otherPage({ editor: 'session' });
  const modal = await openAdminEditor(h);
  setValue(modal.querySelector('textarea'), 'for a visitor');
  await pressSave(h, modal);

  // a visitor opens the page now: no editor session, no explanation
  const visitor = await otherPageFrom(h);
  await layout(visitor);
  const mark = visitor.doc.querySelector('#dpc-root > .dpc-temp-mark');
  assert.ok(mark, 'the label is in the profile');
  assert.equal(mark.textContent, 'Temporary profile');
  assert.equal(mark, visitor.doc.querySelector('#dpc-root').firstElementChild, 'first thing in the profile = top left');
  assert.ok(!/temporary/i.test(visitor.doc.querySelector('#dpc-root').textContent.replace('Temporary profile', '')), 'no explanation anywhere');
  assert.equal(navEdit(visitor), null);
  assert.equal(posts(visitor, '/api/editor/check').length, 0);
});

test('a profile its owner made has no label', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', profile: { bio: 'mine' } });
  await layout(h);
  assert.equal(h.doc.querySelector('.dpc-temp-mark'), null);
});

test('a temporary profile still offers "Fetch medals": its person does not use the script', async () => {
  const h = await otherPage({
    editor: 'session',
    counts: { 'user:newcomer': 10 },
  });
  const modal = await openAdminEditor(h);
  setValue(modal.querySelector('textarea'), 'temp');
  await pressSave(h, modal);
  const v = await otherPageFrom(h);
  await layout(v);
  await until(() => v.doc.querySelector('.dpc-badges'), 'badge area');
  assert.ok(byText(v.doc, '.dpc-badges button', 'Fetch medals'), 'the scan can still be asked for');
});

// ------------------------------------------------------------------ settings

test('settings show "Editor mode" only while there is a session, and can turn it off', async () => {
  const none = await otherPage({ editor: 'key' });
  byText(none.doc, '.dpc-nav', 'Customizer setting').click();
  const m1 = await until(() => none.doc.querySelector('.dpc-modal'), 'settings');
  assert.ok(!/Editor mode/.test(m1.textContent));

  const h = await otherPage({ editor: 'session' });
  await until(() => navEdit(h), 'button');
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  const m2 = await until(() => h.doc.querySelector('.dpc-modal'), 'settings');
  assert.match(m2.textContent, /Editor mode/);
  byText(m2, 'button', 'Turn off editor mode').click();
  await until(() => /is off/.test(m2.textContent), 'off message');
  assert.equal(h.store.get('editorToken'), undefined);
  assert.equal(navEdit(h), null);
});

/** A second page load on the same Worker and database: what a visitor (the plain member) sees of person 77. */
function otherPageFrom(h) {
  return setup({ userId: 77, name: 'newcomer', level: 20, currentUserId: 500, currentUserName: 'plain_member', on: h });
}
