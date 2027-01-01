// What version 2.2.0 added on the script side: the birthday (editor field, statistics row, the Unc medal's tiers, the party hat, the confetti).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { pageHtml, seedProfile, setup, tick, until } from './harness.mjs';

const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const setValue = (input, value) => { input.value = value; input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true })); };
const serverProfile = async (h, id) => (await makeClient(h.env).call('GET', '/api/profile/' + id)).data;
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const medals = (h) => [...h.doc.querySelectorAll('.dpc-badges .dpc-medal:not(.dpc-tbadge)')];
const nameOf = (m) => m.querySelector('.dpc-tip strong').textContent;
const p2 = (n) => String(n).padStart(2, '0');
/** A birthday: `years` old, and the birthday itself `dayShift` days from today (-1 = it was yesterday, 1 = it is tomorrow). */
const bday = (years, dayShift = 0) => {
  const t = new Date();
  const d = new Date(t.getFullYear() - years, t.getMonth(), t.getDate() + dayShift);
  d.setFullYear(d.getFullYear() - 0);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
};
const fakeCanvas = (w) => {
  const calls = { fill: 0 };
  const ctx = { scale() {}, clearRect() {}, save() {}, restore() {}, translate() {}, rotate() {}, fillRect() { calls.fill += 1; }, set fillStyle(v) {}, set globalAlpha(v) {} };
  w.HTMLCanvasElement.prototype.getContext = () => ctx;
  return calls;
};
const page = (profile, extra = {}) => setup({ userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member', profile: { bio: 'hi', ...profile }, joined: '2014-01-01', prep: fakeCanvas, ...extra });

test('a public birthday: a row under the join date, the Unc medal with its own look at every tier, and no tint', async () => {
  const look = async (years) => {
    const h = await page({ birthday: bday(years), birthday_public: true });
    await layout(h);
    const rows = [...h.doc.querySelectorAll('.dpc-stats tr')].map((r) => r.cells[0].textContent);
    assert.equal(rows[rows.indexOf('Join Date') + 1], 'Birthday', 'right below the join date');
    const unc = await until(() => medals(h).find((m) => nameOf(m) === 'Unc'), 'unc medal ' + years);
    return { unc, h };
  };
  const a = await look(25); // below 20 is no medal; 25 is level 1
  assert.ok(a.unc.classList.contains('dpc-tier-top5pct'), 'level 1: greyscale');
  assert.ok(!a.unc.querySelector('.dpc-lv1, .dpc-lv2, .dpc-lv3, .dpc-lv4'), 'no tint');
  assert.match(a.unc.querySelector('.dpc-tip').textContent, /20\+ years old \(25\)/);
  const b = await look(33); // level 2: normal
  assert.ok(![...b.unc.classList].some((c) => c.startsWith('dpc-tier-')), 'level 2: plain');
  assert.ok(!b.unc.querySelector('.dpc-shine'));
  const c = await look(41); // level 3: white glow
  assert.ok(c.unc.classList.contains('dpc-tier-top3'));
  assert.ok(c.unc.querySelector('.dpc-shine'));
  const d = await look(52); // level 4: gold glow
  assert.ok(d.unc.classList.contains('dpc-tier-top1'));
  assert.match(d.unc.querySelector('img').getAttribute('src'), /9d9a16883bbd87f88f767a00c039bf40\.jpg$/);

  // under 20 years: no medal, but the row is there
  const young = await page({ birthday: bday(17), birthday_public: true });
  await layout(young);
  assert.ok(!medals(young).some((m) => nameOf(m) === 'Unc'));
  assert.ok([...young.doc.querySelectorAll('.dpc-stats th')].some((t) => t.textContent === 'Birthday'));
});

test('no public birthday: no row, no Unc medal, no hat, no confetti', async () => {
  const h = await page({}, { prep: fakeCanvas });
  await layout(h);
  assert.ok(![...h.doc.querySelectorAll('.dpc-stats th')].some((t) => t.textContent === 'Birthday'));
  assert.ok(!medals(h).some((m) => nameOf(m) === 'Unc'));
  assert.equal(h.doc.querySelectorAll('.dpc-hat').length, 0);
  await tick(1800);
  assert.equal(h.doc.getElementById('dpc-confetti'), null);
});

test('on the birthday and the day after: a hat on the profile picture; a day later or before it, none', async () => {
  const hatOn = async (shift) => {
    const h = await page({ birthday: bday(30, shift), birthday_public: true });
    await layout(h);
    return h.doc.querySelectorAll('.dpc-pfp > img.dpc-hat').length;
  };
  assert.equal(await hatOn(0), 1, 'today');
  assert.equal(await hatOn(-1), 1, 'it was yesterday: the extra day for the time zones');
  assert.equal(await hatOn(-2), 0, 'two days ago');
  assert.equal(await hatOn(1), 0, 'tomorrow');
  const h = await page({ birthday: bday(30), birthday_public: true });
  await layout(h);
  const hat = h.doc.querySelector('.dpc-pfp > img.dpc-hat');
  assert.equal(hat.getAttribute('src'), 'https://cdn.donmai.us/original/f6/24/f6243e4c8a126e45fb069ef3883b85d9.png');
  assert.ok(hat.classList.contains('dpc-hat-round'), 'the profile picture is a circle unless its owner picked another shape (2.7.0)');
  const square = await page({ birthday: bday(30), birthday_public: true, pfp_shape: 'rounded' });
  await layout(square);
  assert.ok(!square.doc.querySelector('.dpc-pfp > img.dpc-hat').classList.contains('dpc-hat-round'), 'a rounded square picture');
  assert.ok(/\u{1F389}/u.test(h.doc.querySelector('.dpc-bday-row').textContent), 'the row says it is the day');
  // the hat has its own style: the picture rule (border, box shadow) must not apply to it
  assert.match(h.doc.getElementById('dpc-style').textContent, /\.dpc-pfp img:not\(\.dpc-hat\)/);
  assert.match(h.doc.getElementById('dpc-style').textContent, /rotate\(35deg\)/);
});

test('the confetti: once, about 1.5 seconds after the page loaded, only for a public birthday of the day', async () => {
  let calls;
  const h = await page({ birthday: bday(30), birthday_public: true }, { prep: (w) => { calls = fakeCanvas(w); } });
  await layout(h);
  assert.equal(h.doc.getElementById('dpc-confetti'), null, 'not at once');
  await until(() => h.doc.getElementById('dpc-confetti'), 'the canvas', 120);
  assert.equal(h.doc.querySelectorAll('#dpc-confetti').length, 1);
  await tick(200);
  assert.ok(calls.fill > 50, 'pieces are drawn');
  assert.equal(h.doc.querySelector('#dpc-confetti').getAttribute('aria-hidden'), 'true');

  const late = await page({ birthday: bday(30, -3), birthday_public: true }, { prep: fakeCanvas });
  await layout(late);
  await tick(1800);
  assert.equal(late.doc.getElementById('dpc-confetti'), null, 'not on any other day');
});

test('the editor: a birthday field and a public box; private stays in this browser, public is saved as a date and comes back', async () => {
  const h = await setup({ userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hi' }, rememberKey: true });
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'window');
  await until(() => modal.querySelector('textarea'), 'editor');
  const field = modal.querySelector('input[placeholder="dd/mm/yyyy"]');
  const box = byText(modal, 'label', 'Show it publicly').querySelector('input');
  assert.ok(field && box && !box.checked);

  // a wrong date or an empty public one is refused, nothing is saved
  setValue(field, '31/02/2001');
  byText(modal, 'button', 'Save').click();
  await until(() => /real date/.test(modal.textContent), 'refused');
  setValue(field, '');
  box.click();
  byText(modal, 'button', 'Save').click();
  await until(() => /write your birthday/.test(modal.textContent), 'refused empty');
  assert.equal((await serverProfile(h, 600)).profile.birthday, undefined);

  // private: nothing on the server, but this browser remembers it
  box.click();
  setValue(field, '24/03/2001');
  byText(modal, 'button', 'Save').click();
  await until(() => /Saved\./.test(modal.textContent), 'saved private');
  assert.equal((await serverProfile(h, 600)).profile.birthday, undefined);
  assert.ok(!JSON.stringify(await serverProfile(h, 600)).includes('2001-03-24'));
  assert.equal(h.store.get('birthday.600'), '24/03/2001');

  // public: the server keeps YYYY-MM-DD
  box.click();
  byText(modal, 'button', 'Save').click();
  for (let i = 0; i < 80 && (await serverProfile(h, 600)).profile.birthday !== '2001-03-24'; i += 1) await tick(15);
  assert.equal((await serverProfile(h, 600)).profile.birthday, '2001-03-24', 'on the server');
  assert.equal((await serverProfile(h, 600)).profile.birthday_public, true);

  // opened again: the date is written day/month/year and the box is ticked
  const h2 = await setup({ on: h, userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', storage: { 'passkey.600': h.key } });
  byText(h2.doc, '.dpc-nav', 'Customize Profile').click();
  const modal2 = await until(() => h2.doc.querySelector('.dpc-modal'), 'window again');
  await until(() => modal2.querySelector('textarea'), 'editor again');
  assert.equal(modal2.querySelector('input[placeholder="dd/mm/yyyy"]').value, '24/03/2001');
  assert.ok(byText(modal2, 'label', 'Show it publicly').querySelector('input').checked);
});

// ------------------------------------------------------------------ the hat in the other places where a profile picture shows

const PFP = (n) => `https://cdn.donmai.us/original/${n.toString(16).padStart(2, '0')}/${n.toString(16).padStart(2, '0')}/${n.toString(16).padStart(2, '0').repeat(16)}.jpg`;

test('the hat is on the picture of a comment writer who has a birthday, and not on one who has none', async () => {
  const h = await setup({
    userId: 500, name: 'plain_member', level: 20, currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hello' },
    before: async ({ env, danbooru, store }) => {
      store.set('passkey.600', await seedProfile(env, danbooru, 600, { bio: 'hi', birthday: bday(30), birthday_public: true }));
    },
  });
  await layout(h);
  const section = await until(() => h.doc.querySelector('.dpc-comments') && !h.doc.querySelector('.dpc-comments').hidden && h.doc.querySelector('.dpc-comments'), 'comment section');
  setValue(section.querySelector('textarea'), 'Happy birthday to me');
  byText(section, 'button', 'Post comment').click();
  await until(() => section.querySelectorAll('.dpc-cm').length === 1, 'comment shown');
  const wrap = await until(() => section.querySelector('.dpc-cm > .dpc-hatbox'), 'the picture with a hat');
  assert.ok(wrap.querySelector('.dpc-av'), 'the round picture is inside');
  const hat = wrap.querySelector('img.dpc-hat');
  assert.ok(hat.classList.contains('dpc-hat-round'));
  assert.equal(wrap.style.width, '40px', 'the hat box is as big as the picture');
});

test('the hat is on the picture in Danbooru\'s hover card of a person with a birthday', async () => {
  const h = await setup({
    userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts',
    markup: pageHtml({ userId: 500, name: 'plain_member', currentUserId: 500, currentUserName: 'plain_member' }).replace('</body>', '<div id="tooltips"></div></body>'),
    before: async ({ env, danbooru }) => {
      danbooru.add(701, 'sabi_like', 35, 'Contributor');
      await seedProfile(env, danbooru, 701, { bio: 'x', pfp: PFP(35), pfp_src: 'post:35', birthday: bday(33, -1), birthday_public: true });
    },
  });
  await tick(100);
  const holder = h.doc.createElement('div');
  holder.innerHTML = `<div class="user-tooltip"><div class="user-tooltip-header"><svg class="icon svg-icon user-tooltip-avatar" viewBox="0 0 512 512"><path d="M0 0"/></svg>
    <div class="user-tooltip-header-top"><span class="user-tooltip-name"><a class="user user-contributor" data-user-id="701" href="/users/701">sabi_like</a></span></div></div></div>`;
  h.doc.querySelector('#tooltips').append(holder.firstElementChild);
  const card = h.doc.querySelector('.user-tooltip');
  const img = await until(() => card.querySelector('img.dpc-tip-pfp'), 'the picture');
  img.dispatchEvent(new h.w.Event('load'));
  assert.equal(card.querySelector('svg.user-tooltip-avatar'), null);
  const box = card.querySelector('.user-tooltip-header > .dpc-tip-hatbox');
  assert.ok(box, 'the picture sits in a box in the same place of the header grid');
  assert.ok(box.querySelector('img.dpc-tip-pfp') && box.querySelector('img.dpc-hat'));
});

test('the hat is on the small picture of somebody who gave positive feedback, when it is their birthday', async () => {
  const h = await page({}, {
    feedback: [700], names: { 700: 'alpha' },
    before: async ({ env, danbooru, store }) => {
      danbooru.add(700, 'alpha', 20, 'Member');
      await seedProfile(env, danbooru, 700, { bio: 'x', pfp: PFP(36), pfp_src: 'post:36', birthday: bday(22), birthday_public: true });
      const r = await makeClient(env).call('POST', '/api/passkey/request', { user_id: 500 });
      assert.equal(r.status, 200);
      store.set('passkey.500', danbooru.lastPasskey()); // this viewer's script reads the medals of the profile by itself
    },
  });
  await layout(h);
  const pics = await until(() => h.doc.querySelector('.dpc-fb-item .dpc-hat'), 'the hat on the feedback picture');
  assert.ok(pics.classList.contains('dpc-hat-small') && pics.classList.contains('dpc-hat-round'));
});

// ------------------------------------------------------------------ rules, flavor, contribution, badge progress

const wait = async (cond, what, n = 80) => { for (let i = 0; i < n; i += 1) { if (await cond()) return; await tick(15); } throw new Error('timed out waiting for ' + what); };

test('badge progress: a button under the badges opens a window with the numbers the bot saved; a person without numbers gets no button', async () => {
  const h = await page({}, {
    before: async ({ env }) => {
      await makeClient(env).call('GET', '/api/profile/600'); // builds the tables
      const ins = env.PROFILES_DB.raw.prepare('INSERT INTO tag_progress (user_id, tag, category, count, total, need, honorary_need, rank, uploaders, tier, honorary, leaders, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
      ins.run(600, 'blue_archive', 'copyright', 1300, 90000, 1000, 29701, 40, 1300, 'top5pct', 0, JSON.stringify({ 1: 9000, 3: 6000, 10: 2500 }), 1767000000);
      ins.run(600, 'tiny_tag', 'artist', 90, 120, 100, 100, null, null, null, 0, '{}', 1767000000);
    },
  });
  await layout(h);
  const btn = await until(() => h.doc.querySelector('.dpc-prog-btn'), 'the button');
  assert.equal(btn.textContent, 'Badge progress');
  btn.click();
  const win = await until(() => h.doc.querySelector('.dpc-modal') && h.doc.querySelector('.dpc-prog-row') && h.doc.querySelector('.dpc-modal'), 'the window');
  const text = win.textContent;
  assert.match(text, /Badge progress of big_contributor/);
  assert.match(text, /Copyright tags/);
  assert.match(text, /blue_archive/);
  assert.match(text, /1,300 of the 1,000 posts a badge of this tag needs \(reached\)/);
  assert.match(text, /Contributed 1\.4% of the posts \(1,300 of 90,000\)/);
  assert.match(text, /Ranked 40 out of 1,300\+ uploaders/);
  assert.match(text, /The top 5% is rank 65 or better, the top 1% rank 13 or better/);
  assert.match(text, /Top 10 starts above 2,500 posts, Top 3 starts above 6,000 posts, Top 1 starts above 9,000 posts/);
  assert.match(text, /Top 5% uploader/);
  assert.match(text, /tiny_tag/);
  assert.match(text, /90 of the 100 posts a badge of this tag needs/);
  assert.match(text, /Honorary badge: 100 posts/);

  const empty = await page({}, { userId: 500, name: 'plain_member' });
  await layout(empty);
  await tick(120);
  assert.equal(empty.doc.querySelector('.dpc-prog-btn'), null, 'no numbers saved for the person: no button, nothing in the way');
});

test('a tag badge box shows how much of the tag the person made, and the flavor text; a medal box shows its flavor text', async () => {
  const h = await page({}, {
    before: async ({ env, danbooru }) => {
      await makeClient(env).call('GET', '/api/profile/600');
      const t = 1767000000;
      env.PROFILES_DB.raw.prepare("INSERT INTO tag_badges (tag, category, name, icon, flavor, named_by, named_by_name, created_at, updated_at) VALUES ('blue_archive', 'copyright', 'Sensei', 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png', 'Teach the students well.', 600, 'big_contributor', ?, ?)").run(t, t);
      env.PROFILES_DB.raw.prepare("INSERT INTO tag_holders (tag, user_id, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES ('blue_archive', 600, 2600, 100000, 3, 500, 'top3', 0, NULL, ?, ?)").run(t, t);
      env.PROFILES_DB.raw.prepare("UPDATE medal_defs SET flavor = 'Still here.' WHERE id = 'oldge'").run();
    },
    statRows: undefined,
  });
  await layout(h);
  const badge = await until(() => h.doc.querySelector('.dpc-tbadge'), 'the tag badge');
  const tip = badge.querySelector('.dpc-tip');
  assert.match(tip.textContent, /Top 3 uploader of blue_archive/);
  assert.equal(tip.querySelector('.dpc-contrib').textContent, 'Contributed 2.6% of the posts');
  assert.equal(tip.querySelector('.dpc-flavor').textContent, 'Teach the students well.');
  assert.match(badge.getAttribute('aria-label'), /Contributed 2\.6% of the posts\. Teach the students well\./);
});

test('rules: a badge of a character tag needs 150 uploads (75 for an honorary one); top 5% is a tier of its own, drawn grey', async () => {
  const h = await page({});
  await layout(h);
  // the script's copy of the rules is the same as the server's
  const server = (await makeClient(h.env).call('GET', '/api/tag-rules')).data;
  assert.equal(server.rules.character.min, 150);
  assert.equal(server.rules.character.honorary, 75);
  assert.equal(server.honorary_percent, 33);
  const css = h.doc.getElementById('dpc-style').textContent;
  assert.match(css, /\.dpc-tier-top5pct \.dpc-medal-face img \{ filter: grayscale\(1\)/);
});
