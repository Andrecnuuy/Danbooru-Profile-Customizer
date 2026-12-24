// The members' forum (2.4.0), in the page, against the real Worker code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { setup, until } from './harness.mjs';

const byText = (root, sel, text) => [...root.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const modalOf = (h) => h.doc.querySelector('.dpc-modal');

const page = (opts = {}) => setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts', profile: { bio: 'hi' }, rememberKey: true, ...opts });

/** Another member, talking to the Worker directly. */
async function other(h, id = 600, name = 'big_contributor') {
  const c = makeClient(h.env);
  await c.call('POST', '/api/passkey/request', { user_id: id });
  const key = h.danbooru.lastPasskey();
  h.danbooru.install();
  return (path, body = {}) => c.call('POST', '/api/forum/' + path, { user_id: id, user_name: name, passkey: key, ...body });
}

const openForum = async (h) => {
  byText(h.doc, '.dpc-nav-forum', 'Forum').click();
  const modal = await until(() => modalOf(h), 'forum window');
  await until(() => !/Loading/.test(modal.textContent), 'topic list');
  return modal;
};

const type = (h, node, value) => {
  node.value = value;
  node.dispatchEvent(new h.w.Event('input', { bubbles: true }));
};

test('forum: without a passkey the window asks for it and nothing is sent to the forum', async () => {
  const h = await page({ profile: undefined, rememberKey: false });
  byText(h.doc, '.dpc-nav-forum', 'Forum').click();
  const modal = await until(() => modalOf(h), 'forum window');
  assert.match(modal.textContent, /for verified members/);
  assert.equal(h.log.server.filter((r) => r.path.startsWith('/api/forum/')).length, 0);
});

test('forum: a new topic is written, shown with DText, and listed', async () => {
  const h = await page();
  const modal = await openForum(h);
  assert.match(modal.textContent, /No topics here yet/);
  byText(modal, 'button', 'New topic').click();
  type(h, modal.querySelector('input[aria-label="Title"]'), 'News from the script');
  type(h, modal.querySelector('textarea'), 'This is [b]bold[/b].');
  byText(modal, 'button', 'Create topic').click();
  await until(() => modal.querySelector('.dpc-forum-post strong'), 'the post, drawn by Danbooru');
  assert.equal(modal.querySelector('.dpc-forum-head').textContent, 'News from the script');
  assert.equal(h.store.get('forumDraft:500:new'), undefined, 'the draft is gone once sent');
  assert.equal(h.store.get('forumDraft:500:title'), undefined);
  byText(modal, 'a', 'All topics').click();
  await until(() => byText(modal, '.dpc-forum-row', 'News from the script'), 'in the list');
  assert.match(byText(modal, '.dpc-forum-row', 'News from the script').textContent, /General · 0 replies/);
});

test('forum: what was typed comes back after the window was closed', async () => {
  const h = await page();
  let modal = await openForum(h);
  byText(modal, 'button', 'New topic').click();
  type(h, modal.querySelector('input[aria-label="Title"]'), 'half');
  type(h, modal.querySelector('textarea'), 'half a post');
  h.doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  modal = await openForum(h);
  byText(modal, 'button', 'New topic').click();
  assert.equal(modal.querySelector('input[aria-label="Title"]').value, 'half');
  assert.equal(modal.querySelector('textarea').value, 'half a post');
});

test('forum: a mention is counted on the button, listed, and a click jumps to the post', async () => {
  const h = await page();
  const b = await other(h);
  const topic = (await b('create', { title: 'A long talk', body: 'start' })).data;
  for (let i = 1; i <= 22; i++) await b('reply', { topic_id: topic.topic_id, body: 'filler ' + i });
  const target = (await b('reply', { topic_id: topic.topic_id, body: 'ping @plain_member' })).data.post_id;
  h.store.delete('forumUnread');
  const modal = await openForum(h);
  assert.equal(h.doc.querySelector('.dpc-nav-forum').textContent, 'Forum (1)');
  assert.ok(h.doc.querySelector('.dpc-nav-group').classList.contains('dpc-nav-dot'));
  byText(modal, 'button', 'Mentions').click();
  await until(() => byText(modal, '.dpc-forum-row', 'A long talk'), 'the mention');
  assert.match(byText(modal, '.dpc-forum-row', 'A long talk').textContent, /New[\s\S]*big[ _]contributor mentioned you/);
  assert.equal(h.doc.querySelector('.dpc-nav-forum').textContent, 'Forum', 'looked at');
  modal.querySelector('.dpc-forum-row .dpc-forum-title').click();
  const post = await until(() => modal.querySelector(`.dpc-forum-post[data-post="${target}"]`), 'the post on page 2');
  assert.ok(post.classList.contains('dpc-forum-target'));
  assert.equal(modal.querySelectorAll('.dpc-forum-post').length, 4, 'the second page');
});

test('forum: quoting leaves older quotes out; editing and deleting your own post', async () => {
  const h = await page();
  const b = await other(h);
  const topic = (await b('create', { title: 'quotes', body: '[quote]\nsomeone said:\n\nolder words\n[/quote]\n\nnewer words' })).data;
  const modal = await openForum(h);
  modal.querySelector('.dpc-forum-title').click();
  await until(() => modal.querySelector('.dpc-forum-quote'), 'topic');
  assert.equal(modal.querySelector('.dpc-forum-edit'), null, 'not your post');
  modal.querySelector('.dpc-forum-quote').click();
  const area = modal.querySelector('textarea');
  assert.equal(area.value, '[quote]\nbig contributor said:\n\nnewer words\n[/quote]\n\n');
  type(h, area, area.value + 'I agree');
  byText(modal, 'button', 'Post reply').click();
  await until(() => modal.querySelectorAll('.dpc-forum-post').length === 2, 'the reply');
  assert.equal((await b('mentions')).data.items[0].kind, 'quote');

  modal.querySelector('.dpc-forum-edit').click();
  const edit = modal.querySelector('.dpc-forum-post textarea');
  type(h, edit, 'changed my mind');
  byText(modal, '.dpc-forum-post button', 'Save').click();
  await until(() => /changed my mind/.test(modal.textContent) && /edited/.test(modal.textContent), 'edited');

  modal.querySelector('.dpc-forum-delete').click();
  await until(() => modal.querySelectorAll('.dpc-forum-post').length === 1, 'deleted');
  assert.equal(topic.topic_id > 0, true);
});

test('forum: a server without the forum says so', async () => {
  const h = await page({ prep: (w) => {
    const real = w.GM_xmlhttpRequest;
    w.GM_xmlhttpRequest = (o) => (o.url.includes('/api/forum/') ? o.onload({ status: 404, responseText: JSON.stringify({ ok: false, error: 'not_found', message: 'Not found.' }) }) : real(o));
  } });
  const modal = await openForum(h);
  assert.match(modal.textContent, /does not have the forum yet/);
});
