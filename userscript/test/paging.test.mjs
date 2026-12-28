// 20 / 50 / 100 per page (2.5.0): the long lists of the script come one page at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensureSchema } from '../../server/src/schema.js';
import { setup, until } from './harness.mjs';

const byText = (root, sel, text) => [...root.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const now = () => Math.floor(Date.now() / 1000);
const page = (opts = {}) => setup({ userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', rememberKey: true, profile: { bio: 'hi' }, ...opts });
const choose = (h, select, n) => { select.value = String(n); select.dispatchEvent(new h.w.Event('change')); };
const buttons = (root) => [...root.querySelectorAll('.dpc-pager button')].map((b) => b.textContent);

/** `n` tag badges; the person holds them all. */
async function seedBadges(env, n) {
  await ensureSchema(env);
  for (let i = 1; i <= n; i += 1) {
    const tag = 'series_' + String(i).padStart(2, '0');
    await env.PROFILES_DB.prepare("INSERT INTO tag_badges (tag, category, name, icon, created_at, updated_at) VALUES (?, 'copyright', ?, 'https://cdn.donmai.us/original/aa/bb/x.png', 1, 1)").bind(tag, 'Badge ' + String(i).padStart(2, '0')).run();
    await env.PROFILES_DB.prepare("INSERT INTO tag_holders (user_id, tag, count, total, tier, created_at, updated_at) VALUES (600, ?, ?, 100000, 'share', 1, 1)").bind(tag, 1000 + i).run();
    await env.PROFILES_DB.prepare("INSERT INTO tag_progress (user_id, tag, category, count, total, need, updated_at) VALUES (600, ?, 'copyright', ?, 100000, 500, ?)").bind(tag, 1000 + i, now()).run();
  }
}

const openWindow = async (h, label) => {
  byText(h.doc, '.dpc-nav', label).click();
  return until(() => h.doc.querySelector('.dpc-modal'), label);
};

test('View tab: 20 badges a page, the size can be changed and is remembered, what was opened stays open', async () => {
  const h = await page({ path: '/posts', before: async ({ env }) => seedBadges(env, 45) });
  const modal = await openWindow(h, 'Badge Requests');
  const names = () => [...modal.querySelectorAll('.dpc-bur-content > .dpc-bur-list .dpc-bur-item strong')].map((n) => n.textContent);
  await until(() => names().length === 20, 'first page');
  assert.equal(names()[0], 'Badge 01');
  const bar = () => [...modal.querySelectorAll('.dpc-bur-content > .dpc-paging')].pop();
  assert.deepEqual(buttons(bar()), ['‹', '1', '2', '3', '›']);
  byText(modal.querySelector('.dpc-bur-content > .dpc-bur-list'), 'button', 'Request change').click();
  byText(bar(), '.dpc-pager button', '3').click();
  assert.equal(names().length, 5);
  assert.equal(names()[4], 'Badge 45');
  byText(bar(), '.dpc-pager button', '1').click();
  assert.equal(modal.querySelector('.dpc-bur-content > .dpc-bur-list .dpc-bur-form').hidden, false, 'the opened form is still there');
  choose(h, bar().querySelector('select'), 50);
  assert.equal(names().length, 45);
  assert.deepEqual(buttons(bar()), []);
  assert.equal(h.store.get('perPage'), 50);
  const search = modal.querySelector('.dpc-bur-search');
  search.value = 'badge 4';
  search.dispatchEvent(new h.w.Event('input'));
  assert.equal(names().length, 6);
  assert.equal(bar().hidden, true, 'a short list needs no pager');
});

test('Badge progress: one page at a time under its category heading', async () => {
  const h = await page({ before: async ({ env }) => seedBadges(env, 25) });
  const open = await until(() => h.doc.querySelector('.dpc-prog-btn'), 'progress button');
  open.click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'progress window');
  await until(() => modal.querySelectorAll('.dpc-prog-row').length === 20, 'first page');
  assert.equal(modal.querySelectorAll('.dpc-prog-list h3').length, 1);
  byText(modal, '.dpc-pager button', '2').click();
  assert.equal(modal.querySelectorAll('.dpc-prog-row').length, 5);
  assert.equal(modal.querySelectorAll('.dpc-prog-list h3').length, 1, 'the heading is repeated on the next page');
});

test('the profile editor: held badges and the badge order come in pages, and a moved badge is followed to its page', async () => {
  const h = await page({ before: async ({ env }) => seedBadges(env, 25) });
  const modal = await openWindow(h, 'Customize Profile');
  await until(() => modal.querySelectorAll('.dpc-tb-row').length === 20, 'held badges');
  await until(() => modal.querySelectorAll('.dpc-ord-row').length === 20, 'order list');
  const ord = modal.querySelector('.dpc-ord');
  const names = () => [...ord.querySelectorAll('.dpc-ord-row strong')].map((n) => n.textContent);
  const moved = names()[19];
  ord.querySelectorAll('.dpc-ord-row')[19].querySelector('button[title="Move down"]').click();
  assert.equal(names().length, 5, 'the second page');
  assert.equal(names()[0], moved);
});

test('comments stay 10 a page until another size is picked; the forum gives the choice too', async () => {
  const h = await page({
    before: async ({ env }) => {
      await ensureSchema(env);
      for (let i = 1; i <= 25; i += 1) {
        await env.PROFILES_DB.prepare('INSERT INTO profile_comments (profile_id, author_id, author_name, body, created_at) VALUES (600, 600, ?, ?, ?)').bind('big_contributor', 'comment ' + i, now()).run();
        await env.PROFILES_DB.prepare('INSERT INTO forum_topics (title, author_id, author_name, posts, created_at, updated_at) VALUES (?, 600, ?, 1, ?, ?)').bind('topic ' + i, 'big_contributor', i, i).run();
      }
    },
  });
  const box = await until(() => h.doc.querySelector('.dpc-comments'), 'comments');
  await until(() => box.querySelectorAll('.dpc-cm').length === 10, 'ten comments');
  choose(h, box.querySelector('.dpc-paging select'), 50);
  await until(() => box.querySelectorAll('.dpc-cm').length === 25, 'all comments');
  assert.equal(h.store.get('commentsPerPage'), 50);
  const modal = await openWindow(h, 'Forum');
  await until(() => modal.querySelectorAll('.dpc-forum-row').length === 20, 'topics');
  choose(h, modal.querySelector('.dpc-paging select'), 100);
  await until(() => modal.querySelectorAll('.dpc-forum-row').length === 25, 'all topics');
});
