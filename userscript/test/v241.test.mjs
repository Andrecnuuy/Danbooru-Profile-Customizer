// What version 2.4.1 added on the script side: the saved copy of a profile when the server is away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, tick, until } from './harness.mjs';

const page = (opts = {}) => setup({ userId: 600, name: 'big_contributor', ...opts });
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');

const away = (status, body) => (w) => {
  const real = w.GM_xmlhttpRequest;
  w.GM_xmlhttpRequest = (opts) => (/\/api\/profile\/\d+$/.test(opts.url)
    ? Promise.resolve().then(() => (status === 0 ? opts.onerror() : opts.onload({ status, responseText: JSON.stringify(body || { ok: false, error: 'server_error' }) })))
    : real(opts));
};

test('a profile seen before is shown from this device when the server fails, and says when it was last updated', async () => {
  const first = await page({ profile: { bio: 'the words from last time' } });
  await layout(first);
  const storage = Object.fromEntries(first.store);
  assert.ok(storage.profileCache[600], 'the answer is kept');
  for (const status of [500, 0]) {
    const h = await page({ on: first, storage, prep: away(status) });
    await layout(h);
    assert.match(h.doc.querySelector('#dpc-root').textContent, /the words from last time/);
    const note = await until(() => h.doc.querySelector('.dpc-limit-note'), 'the note');
    assert.match(note.textContent, /cannot be reached/);
    assert.match(note.textContent, /last updated /);
  }
});

test('nothing saved: nothing is made up', async () => {
  const h = await page({ profile: { bio: 'x' }, prep: away(500) });
  await tick(300);
  assert.equal(h.doc.querySelector('#dpc-root'), null);
  assert.equal(h.doc.querySelector('.dpc-limit-note'), null);
});

const OWN_COLOUR = { style: 'custom', css: { base: { color: '#cec9ff' }, before: { content: 'x ' } } };

test('a custom name colour is kept in the script\'s windows too, whatever gradient would be drawn over it', async () => {
  const h = await page({ profile: { bio: 'x', name_style: 'custom', name_css: OWN_COLOUR.css } });
  await layout(h);
  const rules = await until(() => { const t = h.doc.getElementById('dpc-name-rules'); return t && /dpc-nm-c-600/.test(t.textContent) && t.textContent; }, 'the rule');
  assert.match(rules, /dpc-nm-c-600\{color:#cec9ff !important;-webkit-text-fill-color:#cec9ff !important;background-image:none !important\}/);
});

test('a profile without a picture, and the version window, do not print the word "null"', async () => {
  const h = await page({ profile: { bio: 'x' } });
  await layout(h);
  assert.equal(h.doc.querySelector('.dpc-pfp').textContent, 'B');
  const v = await page({ path: '/posts', update: { url: 'https://example.test/dpc.user.js', mine: '9.9.9', reply: { status: 200, text: '// @version 9.9.9' } } });
  (await until(() => v.doc.querySelector('.dpc-nav-version'), 'the version button')).click();
  const pop = await until(() => v.doc.querySelector('.dpc-ver-pop'), 'the window');
  await tick(100);
  assert.doesNotMatch(pop.textContent, /null/);
});
