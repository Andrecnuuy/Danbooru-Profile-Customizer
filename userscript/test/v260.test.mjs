// Name styles with animations, hover, pictures and ready-made presets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeClient } from '../../server/test/helpers.mjs';
import { validateNameCss } from '../../server/src/namestyle.js';
import { pageHtml, seedProfile, setup, until } from './harness.mjs';

const md5 = (n) => n.toString(16).padStart(2, '0').repeat(16);
const cdn = (variant, hex, ext) => `https://cdn.donmai.us/${variant}/${hex.slice(0, 2)}/${hex.slice(2, 4)}/${hex}.${ext}`;
const LOGO = '/packs/static/danbooru-logo-128x128-ea111b6658173e847734.png';

// the script's own reader of name styles and its presets, taken out of the file
const SCRIPT = readFileSync(new URL('../danbooru-profile-customizer.user.js', import.meta.url), 'utf8');
const block = (name) => {
  const from = SCRIPT.indexOf(`  const ${name} = (() => {`);
  assert.ok(from > 0, name);
  const to = SCRIPT.indexOf('\n  })();\n', from) + '\n  })();\n'.length;
  return new Function(`${SCRIPT.slice(from, to)}\nreturn ${name};`)();
};
const NameCss = block('NameCss');
const PRESETS = block('NAME_PRESETS');

const agree = (text, id = 600) => {
  const mine = NameCss.parse(text, id);
  assert.ok(mine.css, mine.error);
  const theirs = validateNameCss(mine.css);
  assert.ok(theirs.css, theirs.error);
  assert.deepEqual(theirs.css, mine.css);
  return mine.css;
};

test('every preset is accepted by the script and the server, and reads back the same from its CSS', () => {
  assert.ok(PRESETS.length >= 7, `${PRESETS.length} presets`);
  assert.equal(new Set(PRESETS.map(([n]) => n)).size, PRESETS.length, 'all named differently');
  for (const [name, preset] of PRESETS) {
    const checked = NameCss.validate(preset);
    assert.ok(checked.css, `${name}: ${checked.error}`);
    const server = validateNameCss(preset);
    assert.ok(server.css, `${name}: ${server.error}`);
    assert.deepEqual(server.css, checked.css, name);
    assert.deepEqual(agree(NameCss.toText(preset, 600)), checked.css, name);
    assert.ok(NameCss.rules('a.x', checked.css, { id: '1' }).includes('a.x{'), name);
  }
});

const FLASH = '@keyframes casino-flash {\n  0% { color: #ff0000; text-shadow: 0 0 5px #ff0000; }\n  25% { color: #ffd700; text-shadow: 0 0 5px #ffd700; }\n  50% { color: #00ff00; text-shadow: 0 0 5px #00ff00; }\n  75% { color: #00ffff; text-shadow: 0 0 5px #00ffff; }\n  100% { color: #ff0000; text-shadow: 0 0 5px #ff0000; }\n}\n';
const SHAKE = '@keyframes shake {\n  0% { transform: translate(1px, 1px) rotate(0deg); }\n  10% { transform: translate(-1px, -2px) rotate(-1deg); }\n  20% { transform: translate(-3px, 0px) rotate(1deg); }\n  30% { transform: translate(3px, 2px) rotate(0deg); }\n  100% { transform: translate(1px, -2px) rotate(-1deg); }\n}\n';

test('the CSS as people write it for the custom CSS setting: keyframes, shaking on hover, a picture after the name', () => {
  const casino = agree(`/* Gambling Lights */\n${FLASH}a[href="/users/600"] {\n  font-weight: bold;\n  text-decoration: none;\n  display: inline-block;\n  animation: casino-flash 1s infinite linear;\n}\na[href="/users/600"]::after {\n  content: " 🎰 ";\n  font-size: 0.9em;\n}`);
  assert.equal(casino.after.content, ' 🎰 ');
  assert.equal(Object.keys(casino.keyframes['casino-flash']).length, 5);
  const shaking = agree(`${FLASH}${SHAKE}a[href="/users/600"] { animation: casino-flash 1s infinite linear; }\na[href="/users/600"]:hover {\n  /* Shakes when you hover over it like a jackpot hitting */\n  animation: casino-flash 0.5s infinite linear, shake 0.5s;\n}`);
  assert.match(shaking.hover.animation, /shake 0\.5s/);
  const rules = NameCss.rules('a.n', shaking, { id: '7' });
  assert.match(rules, /@keyframes dpc-kf-7-shake\{/);
  assert.match(rules, /a\.n:hover\{[^}]*animation:dpc-kf-7-casino-flash 0\.5s/);
  assert.match(rules, /prefers-reduced-motion/);
  const still = NameCss.rules('a.n', shaking, { id: '7', still: true });
  assert.ok(!still.includes('@keyframes') && still.includes('animation:none !important') && still.includes('color:#ff0000'), still);
  const picture = agree(`a[href="/users/600"]::after {\n  content: " ";\n  display: inline-block;\n  background: url("${LOGO}") center / contain no-repeat;\n  height: 50px;\n  width: 50px;\n}`);
  assert.equal(picture.after.image, LOGO);
  assert.match(NameCss.rules('a.n', picture), /width:min\(50px,2\.5em\)/);
});

test('what is refused: flashing too fast, somebody else\'s name, a picture from elsewhere, names that reach into the page', () => {
  assert.match(NameCss.parse(`${FLASH}a[href="/users/600"] { animation: casino-flash 0.4s infinite; }`, 600).error, /value of "animation"/);
  assert.match(NameCss.parse(`${FLASH}a[href="/users/600"]:hover { animation: casino-flash 0.5s steps(2) infinite; }`, 600).error, /too fast/);
  assert.match(NameCss.parse('a[href="/users/999"] { color: red; }', 600).error, /your own name/);
  assert.ok(NameCss.parse('a[href="/users/600"] { animation: constructor 1s; }', 600).error);
  assert.ok(NameCss.parse('a[href="/users/600"] { color: red; position: fixed; }', 600).error);
  assert.ok(NameCss.parse('a[href="/users/600"]::after { background: url(https://evil.example/x.png); }', 600, () => null).pending);
  assert.ok(validateNameCss({ after: { content: '', image: 'https://evil.example/x.png' } }).error);
});

// ================================================================== the editor

const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const setValue = (input, value) => { input.value = value; input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true })); input.dispatchEvent(new input.ownerDocument.defaultView.Event('change', { bubbles: true })); };
const choose = (select, value) => { select.value = value; select.dispatchEvent(new select.ownerDocument.defaultView.Event('change', { bubbles: true })); };
const ownPage = (opts = {}) => setup({
  userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hi' }, rememberKey: true,
  postData: { 39: { rating: 'g', tags: '1girl' }, 35: { rating: 'e', tags: 'nude' } },
  before: async ({ danbooru }) => { for (const [id, rating] of [[39, 'g'], [35, 'e']]) danbooru.posts.set(id, { id, rating, md5: md5(id), is_banned: false }); },
  ...opts,
});
const editor = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => modal.querySelector('textarea[aria-label="Your name style (CSS)"]'), 'editor');
  const q = (label) => modal.querySelector(`[aria-label="${label}"]`);
  choose(q('Name style'), 'custom');
  return { modal, q, css: q('Your name style (CSS)'), status: modal.querySelector('.dpc-name-sample').parentElement.nextElementSibling };
};
const save = async (h, modal) => {
  byText(modal, 'button', 'Save').click();
  await until(() => /Saved|Nothing changed|Name style|bad|could not/i.test([...modal.querySelectorAll('.dpc-status')].map((n) => n.textContent).join('\n')), 'save result');
  return (await makeClient(h.env).call('GET', '/api/profile/600')).data.profile;
};

test('editor: a preset fills the CSS box, is shown on the samples and is saved', async () => {
  const h = await ownPage();
  const { modal, css } = await editor(h);
  const buttons = [...modal.querySelectorAll('.dpc-preset')];
  assert.equal(buttons.length, PRESETS.length);
  byText(modal, '.dpc-preset', 'Jackpot Shake').click();
  assert.match(css.value, /@keyframes casino-flash/);
  assert.match(css.value, /a\[href="\/users\/600"\]:hover/);
  const [sample, big] = modal.querySelectorAll('.dpc-name-sample');
  assert.ok(sample.classList.contains('dpc-nm-sample-x') && big.classList.contains('dpc-nm-sample-x') && big.classList.contains('dpc-name-big'));
  assert.match(sample.nextElementSibling.textContent, /dpc-kf-sample-shake/);
  const saved = await save(h, modal);
  assert.equal(saved.name_style, 'custom');
  assert.equal(saved.name_css.after.content, ' 🎰');
  assert.ok(saved.name_css.keyframes.shake && saved.name_css.keyframes['casino-flash']);
});

test('editor: text before and after the name can be set without writing CSS, one side at a time', async () => {
  const h = await ownPage();
  const { modal, q, css, status } = await editor(h);
  choose(q('Before the name: what'), 'text');
  assert.equal(css.value, '', 'nothing to write yet');
  setValue(q('Before the name: text or picture'), '✿ ');
  assert.match(css.value, /::before \{\n {2}content: "✿ ";/);
  choose(q('Before the name: size'), 'large');
  assert.match(css.value, /font-size: 1\.3em/);
  choose(q('After the name: what'), 'text');
  setValue(q('After the name: text or picture'), '♡');
  assert.match(css.value, /::before/);
  assert.match(css.value, /::after \{\n {2}content: "♡";/);
  setValue(q('After the name: text or picture'), '');
  assert.match(status.textContent, /needs some text/);
  choose(q('After the name: what'), 'none');
  assert.ok(!css.value.includes('::after'));
  setValue(css, 'a[href="/users/600"]::after { content: "!"; font-size: 0.7em; }');
  assert.deepEqual([q('After the name: what').value, q('After the name: text or picture').value, q('After the name: size').value, q('Before the name: what').value], ['text', '!', 'small', 'none'], 'the controls follow the box');
  const saved = await save(h, modal);
  assert.deepEqual(saved.name_css, { after: { content: '!', 'font-size': '0.7em' } });
});

test('editor: a picture next to the name is looked up; only general and sensitive pictures of Danbooru are accepted', async () => {
  const h = await ownPage();
  const { modal, q, css, status } = await editor(h);
  choose(q('After the name: what'), 'image');
  setValue(q('After the name: text or picture'), 'https://evil.example/x.png');
  await until(() => /only Danbooru pictures/.test(status.textContent), 'refused');
  setValue(q('After the name: text or picture'), 'post #35');
  await until(() => /general or sensitive/.test(status.textContent), 'explicit refused');
  setValue(q('After the name: text or picture'), 'post #39');
  await until(() => modal.querySelector('.dpc-name-sample').nextElementSibling.textContent.includes(cdn('360x360', md5(39), 'jpg')), 'shown on the sample');
  assert.match(css.value, /background: url\("post #39"\)/);
  const saved = await save(h, modal);
  assert.equal(saved.name_css.after.image, cdn('360x360', md5(39), 'jpg'));
  assert.equal(saved.name_css.after['image-src'], 'post:39');
});

// ================================================================== on the page

const LINKS = '<div id="names-here"><a class="user user-contributor" data-user-id="701" href="/users/701">sabi_like</a></div>';
const namesPage = (rating, opts = {}) => setup({
  userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts',
  markup: pageHtml({ userId: 500, name: 'plain_member', currentUserId: 500, currentUserName: 'plain_member' }).replace('</body>', LINKS + '</body>'),
  postData: { 39: { rating, tags: '1girl' } },
  before: async ({ env, danbooru }) => {
    danbooru.add(701, 'sabi_like', 35, 'Contributor');
    const name_css = { ...PRESETS.find(([n]) => n === 'Gambling Lights')[1], before: { content: '', image: cdn('360x360', md5(39), 'jpg'), 'image-src': 'post:39' } };
    await seedProfile(env, danbooru, 701, { bio: 'x', name_style: 'custom', name_css });
  },
  ...opts,
});
const rulesOf = (h) => h.doc.querySelector('#dpc-name-rules').textContent;

test('names: the picture is drawn once the viewer may see it, and animations can be switched off', async () => {
  const h = await namesPage('g', { settings: { blurRatings: ['q', 'e'] } });
  await until(() => rulesOf(h).includes('background-image:url('), 'picture drawn');
  assert.match(rulesOf(h), /@keyframes dpc-kf-701-casino-flash/);
  const off = await namesPage('g', { settings: { nameAnimations: false } });
  await until(() => rulesOf(off).includes('a.dpc-nm.dpc-nm-c-701'), 'drawn');
  assert.ok(!rulesOf(off).includes('@keyframes') && rulesOf(off).includes('animation:none !important'));
});

test('names: a picture the viewer\'s settings hide is left out, the rest of the style stays', async () => {
  const h = await namesPage('s', { settings: { blurRatings: ['s', 'q', 'e'] } });
  await until(() => rulesOf(h).includes('a.dpc-nm.dpc-nm-c-701'), 'drawn');
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.ok(!rulesOf(h).includes('background-image:url('), rulesOf(h));
  assert.match(rulesOf(h), /casino-flash/);
});
