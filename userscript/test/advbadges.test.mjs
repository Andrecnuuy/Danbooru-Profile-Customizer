// The "Advanced badges" tab (2.5.0): check a search of several terms, name the badge and its emoji, and send it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, until } from './harness.mjs';

const byText = (root, sel, text) => [...root.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const ICON = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
const TAGS = { blue_archive: { category: 3, post_count: 1750 }, project_moon: { category: 3, post_count: 1350 } };

/** What the server asks Danbooru about a search: the tags, and how many posts they have together. */
function serverDanbooru() {
  const base = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const j = (data) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/tags.json') return j(url.searchParams.get('search[name_comma]').split(',').filter((t) => TAGS[t]).map((name) => ({ name, ...TAGS[name] })));
    if (url.pathname === '/counts/posts.json') return j({ counts: { posts: 1350 } });
    return base(input, init);
  };
}

test('a search is checked, named and sent; it then shows as yours with its emoji', async () => {
  const h = await setup({
    userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', rememberKey: true, profile: { bio: 'hi' }, path: '/posts',
    counts: { 'user:big_contributor blue_archive project_moon': 700 }, before: serverDanbooru,
  });
  byText(h.doc, '.dpc-nav', 'Badge Requests').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'the window');
  byText(modal, '.dpc-tabs button', 'Advanced badges').click();
  const terms = await until(() => modal.querySelector('input[aria-label="Search terms"]'), 'the tab', 200).catch((e) => { console.log(modal.textContent.slice(0, 600)); throw e; });
  const type = (label, value) => { modal.querySelector(`input[aria-label="${label}"]`).value = value; };
  terms.value = 'project_moon blue_archive';
  byText(modal, 'button', 'Check eligibility').click();
  await until(() => /enough to ask for it/.test(modal.textContent) || /dpc-warn/.test(modal.innerHTML), 'the answer');
  assert.match(modal.textContent, /You have 700 matching uploads/);
  assert.equal(modal.querySelector('.dpc-adv-naming').hidden, false);
  byText(modal, 'button', 'Create badge').click();
  await until(() => /Give the badge a name/.test(modal.textContent), 'the name is asked for');
  type('Badge name', 'Library of Kivotos');
  byText(modal, 'button', 'Create badge').click();
  await until(() => /Give its emoji a name/.test(modal.textContent), 'the emoji name is asked for');
  type('Emoji name', ':Kivotos_Library:');
  type('Badge icon', ICON);
  byText(modal, 'button', 'Create badge').click();
  const mine = await until(() => modal.querySelector('.dpc-adv-mine'), 'your badge');
  assert.match(mine.textContent, /Library of Kivotos/);
  assert.match(mine.textContent, /:kivotos_library:/);
});
