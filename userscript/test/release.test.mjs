// The release checklist, as tests: the header and the version number must be in order before a version goes into the gist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../danbooru-profile-customizer.user.js', import.meta.url), 'utf8');
const header = src.slice(src.indexOf('// ==UserScript=='), src.indexOf('// ==/UserScript=='));
const tag = (name) => (header.match(new RegExp('^// @' + name + '\\s+(.+)$', 'm')) || [])[1];

test('release: @version in the header equals VERSION in the code', () => {
  assert.match(tag('version'), /^\d+\.\d+\.\d+$/);
  assert.equal((src.match(/const VERSION = '([^']+)'/) || [])[1], tag('version'));
});

test('release: auto-update lines are present and use the raw gist address (no commit code)', () => {
  const up = tag('updateURL');
  const down = tag('downloadURL');
  assert.ok(up && down, '@updateURL and @downloadURL must exist');
  assert.equal(up, down);
  assert.match(up, /^https:\/\/gist\.githubusercontent\.com\/[^/\s]+\/[^/\s]+\/raw\/[^/\s]+\.user\.js$/);
});

test('release: name and namespace never change (Tampermonkey would install a second copy instead of updating)', () => {
  assert.equal(tag('name'), 'Danbooru Profile Customizer');
  assert.equal(tag('namespace'), 'https://danbooru.donmai.us/users/1371593');
});

test('release: runs on every Danbooru host (danbooru, safebooru, betabooru...) but not on the image server or the test site', () => {
  const matches = [...header.matchAll(/^\/\/ @match\s+(.+)$/gm)].map((m) => m[1]);
  const excludes = [...header.matchAll(/^\/\/ @exclude\s+(.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(matches, ['https://*.donmai.us/*']);
  assert.ok(excludes.includes('https://cdn.donmai.us/*'));
  assert.ok(excludes.includes('https://testbooru.donmai.us/*'), 'testbooru has its own database');
});

test('release (2.2.1): the version button may read the update address (GitHub hosts are allowed to connect) and the update address is the same plain link the manager uses', () => {
  const connects = [...header.matchAll(/^\/\/ @connect\s+(.+)$/gm)].map((m) => m[1]);
  assert.ok(connects.includes('workers.dev'));
  assert.ok(connects.includes('github.com'), 'github.com');
  assert.ok(connects.includes('githubusercontent.com'), 'gist.githubusercontent.com');
  // the placeholder is filled by stamp-release.py, together with @updateURL and @downloadURL
  assert.match(src, /UPDATE_URL: 'https:\/\/gist\.githubusercontent\.com\/YOUR-GITHUB-NAME\/YOUR-GIST-ID\/raw\/danbooru-profile-customizer\.user\.js'/);
  assert.match(src, /const SCRIPT_VERSION = VERSION;/);
});
