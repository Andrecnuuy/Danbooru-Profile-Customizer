// Suggesting an edit for somebody without the script: the menu buttons, the editor, the update requests and the preview.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { setup, tick, until } from './harness.mjs';

const ME = 1371593;
const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const type = (input, value) => { input.value = value; input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true })); };
const rows = (h, q) => h.env.PROFILES_DB.raw.prepare(q).all().map((r) => ({ ...r }));

/** A person with a passkey on the real worker. */
async function login(env, danbooru, id, name) {
  if (!danbooru.users.has(id)) danbooru.add(id, name, 20, 'Member');
  const c = makeClient(env);
  await c.call('POST', '/api/passkey/request', { user_id: id });
  const passkey = danbooru.lastPasskey();
  return { passkey, call: (path, body = {}) => c.call('POST', path, { user_id: id, user_name: name, passkey, ...body }) };
}

/** The profile of plain_member (no script), seen by somebody else. `made` = suggestions that are already waiting. */
async function visit({ remember = true, made = [], path, mine = false } = {}) {
  const out = { ids: [] };
  out.h = await setup({
    userId: 500, name: 'plain_member', level: 20, currentUserId: ME, path,
    before: async ({ env, danbooru, store }) => {
      const me = await login(env, danbooru, ME, 'andrecnuuy');
      if (remember) store.set('passkey.' + ME, me.passkey);
      out.passkey = me.passkey;
      let n = 3000;
      for (const profile of made) {
        const author = mine ? me : await login(env, danbooru, n, 'author' + n);
        n += 1;
        const r = await author.call('/api/suggest/create', { target_id: 500, target_name: 'plain_member', profile, reason: 'it suits them' });
        assert.equal(r.status, 200, JSON.stringify(r.data));
        out.ids.push(r.data.id);
      }
    },
  });
  return out;
}

const nav = (h, text) => byText(h.doc, '.dpc-nav', text);
const modal = (h) => h.doc.querySelector('.dpc-modal');

test('the buttons: "Suggest an edit" on a profile without the script, "Show diff" only when something waits', async () => {
  const { h } = await visit();
  await until(() => nav(h, 'Suggest an edit'), 'suggest button');
  assert.ok(nav(h, 'Profile Update Requests'), 'the requests button is in the menu');
  assert.equal(nav(h, 'Show diff'), undefined);

  const two = await visit({ made: [{ bio: 'one' }, { bio: 'two' }] });
  await until(() => nav(two.h, 'Show diff (2)'), 'diff button');
});

test('no suggestion button on your own profile', async () => {
  const h = await setup({ userId: ME, name: 'andrecnuuy', level: 35, currentUserId: ME });
  await until(() => h.doc.querySelector('#dpc-root'), 'profile drawn');
  assert.equal(nav(h, 'Suggest an edit'), undefined);
  assert.ok(nav(h, 'Profile Update Requests'));
});

test('suggesting: the editor asks for a reason at the bottom and sends a request, not a save', async () => {
  const { h } = await visit();
  (await until(() => nav(h, 'Suggest an edit'), 'button')).click();
  const reason = await until(() => h.doc.querySelector('textarea.dpc-sug-reason'), 'editor');
  const m = modal(h);
  assert.match(m.textContent, /Suggesting an edit for plain_member/);
  assert.equal(byText(m, '.dpc-label', 'Medals'), undefined);
  assert.equal(byText(m, 'button', 'Save'), undefined);
  const send = byText(m, 'button', 'Send the suggestion');

  const bio = m.querySelector('textarea:not(.dpc-sug-reason)');
  type(bio, 'hey this is a bio');
  send.click();
  await until(() => /reason/i.test([...m.querySelectorAll('.dpc-status')].map((n) => n.textContent).join(' ')), 'reason wanted');
  assert.equal(rows(h, 'SELECT * FROM profile_suggestions').length, 0);

  type(reason, 'they should have one');
  send.click();
  await until(() => /Everybody can vote on it/.test(m.textContent), 'sent');
  const [made] = rows(h, 'SELECT * FROM profile_suggestions');
  assert.equal(made.target_id, 500);
  assert.equal(made.author_id, ME);
  assert.equal(made.reason, 'they should have one');
  assert.match(made.changes, /hey this is a bio/);
  assert.equal(rows(h, 'SELECT * FROM profiles WHERE user_id = 500').length, 0, 'nothing is on the profile yet');
  assert.ok(!h.log.server.some((r) => r.path === '/api/profile' && r.method === 'POST'));

  byText(m, 'button', 'Open update requests').click();
  const card = await until(() => h.doc.querySelector('.dpc-sug-card'), 'card');
  assert.match(card.textContent, /Bio: none → hey this is a bio/);
  assert.equal(card.querySelector('a[href="/users/500"]').textContent, 'plain_member');
  assert.ok(byText(card, 'button', 'Cancel my suggestion'));
});

test('suggesting without a remembered passkey: unlock first, then the editor', async () => {
  const out = await visit({ remember: false });
  const { h } = out;
  (await until(() => nav(h, 'Suggest an edit'), 'button')).click();
  const input = await until(() => h.doc.querySelector('.dpc-modal input[type="text"]'), 'unlock');
  assert.match(modal(h).textContent, /suggest an edit/);
  input.value = out.passkey;
  byText(modal(h), 'button', 'Unlock').click();
  await until(() => h.doc.querySelector('textarea.dpc-sug-reason'), 'editor');
});

test('update requests: the changes, voting, who voted, cancelling your own', async () => {
  const { h, ids } = await visit({ made: [{ bio: 'first\nsecond line' }] });
  (await until(() => nav(h, 'Profile Update Requests'), 'button')).click();
  const card = await until(() => h.doc.querySelector('.dpc-sug-card'), 'card');
  assert.equal(card.dataset.suggestion, String(ids[0]));
  assert.ok(card.querySelector('details.dpc-sug-text'), 'a long text can be opened');
  assert.match(card.textContent, /Reason: it suits them/);
  assert.match(card.textContent, /needs 10/);
  assert.equal(byText(card, 'button', 'Cancel my suggestion'), undefined);
  card.querySelector('.dpc-vote-up').click();
  await until(() => card.querySelector('.dpc-vote-up').getAttribute('aria-pressed') === 'true', 'vote kept');
  assert.equal(card.querySelector('.dpc-vote-up').textContent, '1');
  assert.match(card.textContent, /Score 1;/);
  byText(card, 'button', 'Who voted').click();
  await until(() => /andrecnuuy/.test(h.doc.body.textContent) && /Who voted on the edit for plain_member/.test(h.doc.body.textContent), 'voters');

  const own = await visit({ made: [{ bio: 'mine' }], mine: true });
  (await until(() => nav(own.h, 'Profile Update Requests'), 'button')).click();
  (await until(() => byText(own.h.doc, '.dpc-sug-card button', 'Cancel my suggestion'), 'cancel')).click();
  await until(() => /No update request is waiting/.test(modal(own.h).textContent), 'gone');
  assert.equal(rows(own.h, 'SELECT status FROM profile_suggestions')[0].status, 'cancelled');
});

test('the preview: the profile with the suggested edit on it, and a way back', async () => {
  const { h } = await visit({ made: [{ bio: 'hey this is a bio' }], path: '/users/500?dpc_suggestion=1' });
  const bar = await until(() => h.doc.querySelector('.dpc-sug-preview'), 'preview bar');
  assert.match(bar.textContent, /Preview of a suggested edit/);
  assert.match(bar.textContent, /Reason: it suits them/);
  assert.equal(byText(bar, 'a', 'Stop preview').getAttribute('href'), '/users/500');
  await until(() => h.doc.querySelector('#dpc-root')?.textContent.includes('hey this is a bio'), 'bio on the profile');
  byText(bar, 'button', 'Vote').click();
  await until(() => h.doc.querySelector('.dpc-sug-card.dpc-focus'), 'that request is shown');

  const gone = await visit({ path: '/users/500?dpc_suggestion=99' });
  await until(() => /not open any more/.test(gone.h.doc.querySelector('.dpc-limit-note')?.textContent || ''), 'told');
  assert.equal(gone.h.doc.querySelector('.dpc-sug-preview'), null);
});

test('show diff: several suggestions are listed to choose from', async () => {
  const { h, ids } = await visit({ made: [{ bio: 'one' }, { bio: 'two' }] });
  (await until(() => nav(h, 'Show diff (2)'), 'button')).click();
  await until(() => h.doc.querySelectorAll('.dpc-sug-card').length === 2, 'both');
  const links = [...h.doc.querySelectorAll('.dpc-sug-card a')].filter((a) => a.textContent === 'Preview on the profile').map((a) => a.getAttribute('href'));
  assert.deepEqual(links.sort(), ids.map((id) => `/users/500?dpc_suggestion=${id}`).sort());
});

test('customized profiles: the people without the script whose profile was changed', async () => {
  const { h, ids } = await visit({ made: [{ bio: 'made by everybody' }] });
  const voters = [];
  for (let i = 0; i < 10; i++) voters.push(await login(h.env, h.danbooru, 4000 + i, 'voter' + i));
  for (const v of voters) assert.equal((await v.call('/api/suggest/vote', { id: ids[0], vote: 'up' })).status, 200);
  h.env.PROFILES_DB.raw.prepare('UPDATE profile_suggestions SET ends_at = 1').run();
  await makeClient(h.env).call('GET', '/api/profile/500');
  await tick();
  (await until(() => nav(h, 'Profile Update Requests'), 'button')).click();
  (await until(() => byText(h.doc, '.dpc-modal button', 'Customized profiles'), 'tab')).click();
  await until(() => /plain_member/.test(modal(h).textContent) && /Community profile/.test(modal(h).textContent), 'listed');
  byText(h.doc, '.dpc-modal button', 'Update requests').click();
  await until(() => /Accepted: it is on the profile/.test(modal(h).textContent), 'decided');
});
