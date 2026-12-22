// What version 2.1.0 added (round-2 feedback): medals read by themselves, "Fetch medals" / "Scan tag badges" on every profile, the same in the
// editor mode, the owner's "do not show" options, gradient / custom name styles only, and the person's picture in Danbooru's hover card.
// Everything runs against the real Worker code. (The real Danbooru markup of the hover card is not available here: the card in these tests is
// built from Danbooru's own template, app/views/users/show.html+tooltip.erb.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { pageHtml, seedProfile, setup, tick, until } from './harness.mjs';

const ICON_A = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
const ICON_B = 'https://cdn.donmai.us/original/cc/dd/ccddeeff001122334455667788990011.png';
const md5 = (n) => n.toString(16).padStart(2, '0').repeat(16);
const cdn = (variant, hex, ext) => `https://cdn.donmai.us/${variant}/${hex.slice(0, 2)}/${hex.slice(2, 4)}/${hex}.${ext}`;
const now = () => Math.floor(Date.now() / 1000);

const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const setValue = (input, value) => { input.value = value; input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true })); input.dispatchEvent(new input.ownerDocument.defaultView.Event('change', { bubbles: true })); };
const posts = (h, path) => h.log.server.filter((r) => r.method === 'POST' && r.path === path);
const serverProfile = async (h, id) => (await makeClient(h.env).call('GET', '/api/profile/' + id)).data;
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const medals = (h) => [...h.doc.querySelectorAll('.dpc-badges .dpc-medal:not(.dpc-tbadge)')];
const tagBadges = (h) => [...h.doc.querySelectorAll('.dpc-badges .dpc-tbadge')];
const nameOf = (b) => b.querySelector('.dpc-tip strong').textContent;
const buttons = (h) => [...h.doc.querySelectorAll('.dpc-badges button')].map((b) => b.textContent);

// Danbooru's statistics table and counts for the people in the tests
const ROWS = { Uploads: '<a href="/posts?tags=user:big_contributor">600</a>' };
const COUNTS = {
  'user:big_contributor blue_archive': 1340, blue_archive: 100000,
  'user:big_contributor genshin_impact': 3000, genshin_impact: 400000,
  'user:big_contributor rare_series': 900, rare_series: 5000,
  'user:big_contributor hatsune_miku': 2500, hatsune_miku: 200000,
};
const rep = (id, name, mine, size = 21) => {
  // a whole report of `size` uploaders (Danbooru answers the first rows of it); the person sits at the place given
  const rows = Array.from({ length: size }, (_, i) => ({ id: 9000 + i, name: 'uploader_' + i, count: 6000 - (i + 1) * 10 }));
  rows[mine - 1] = { id, name, count: 6000 - mine * 10 };
  return rows;
};
const REPORTS = { blue_archive: rep(600, 'big_contributor', 15, 300), genshin_impact: rep(600, 'big_contributor', 2), hatsune_miku: rep(600, 'big_contributor', 1) }; // place 15 of 300 = top 5%
const CENSUS = { // the bot's finished rankings (2.2.1): the same places the reports above show
  blue_archive: { count: 1340, rank: 15, of: 300, total: 100000 },
  genshin_impact: { count: 3000, rank: 2, of: 21, total: 400000 },
  hatsune_miku: { count: 2500, rank: 1, of: 21, total: 200000 },
};
const RELATED = { copyright: ['blue_archive', 'genshin_impact', 'rare_series'], character: ['hatsune_miku'], artist: [], general: [], meta: [] };

/** Somebody who runs the script (viewer 500) looks at big_contributor's (600) profile. */
const visitorPage = (opts = {}) => setup({
  userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member', profile: { bio: 'hi' },
  statRows: ROWS, joined: '2014-01-01', counts: COUNTS, related: RELATED, reports: REPORTS, census: CENSUS, fastPace: true, feedback: [700], names: { 700: 'alpha' }, ...opts,
});
/** The viewer has a verified passkey on this browser. */
const withKey = (id) => async ({ env, danbooru, store }) => {
  const r = await makeClient(env).call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  store.set('passkey.' + id, danbooru.lastPasskey());
};
const recent = { badgeScans: { 600: now() } }; // the viewer's own guard: no automatic read of this person for 30 minutes

// ================================================================== medals are read by themselves

test('a page with no medals: they are read from Danbooru by themselves, kept as a temporary set, and drawn', async () => {
  const h = await visitorPage({ before: withKey(500) });
  await layout(h);
  await until(() => medals(h).length >= 1, 'medals after the automatic read');
  assert.equal(posts(h, '/api/scan').length, 1);
  const sent = posts(h, '/api/scan')[0].body;
  assert.equal(sent.target_id, 600);
  assert.equal(sent.stats.uploads, 600);
  assert.equal(sent.stats.flags, null, 'the flag count of somebody else is never read');
  assert.equal(sent.feedback.length, 1);
  const note = h.doc.querySelector('.dpc-bnote').textContent;
  assert.match(note, /Temporary badges, read from Danbooru on/);
  assert.match(note, /replaced by big_contributor's own numbers once they open their own profile/);
  assert.ok(!/does not use the script/.test(note), 'this person has a profile: the wording is not "does not use the script"');
  assert.equal((await serverProfile(h, 600)).badges.kind, 'temp');
  assert.ok(Number(h.store.get('badgeScans')[600]) > 0, 'one try per person is remembered');
  assert.equal(h.doc.querySelectorAll('.dpc-fb-item').length, 1);
});

test('no automatic read without a saved passkey, inside the 30 minute guard, or on somebody\'s own page; the buttons are there anyway', async () => {
  const nokey = await visitorPage();
  await layout(nokey);
  await tick(150);
  assert.equal(posts(nokey, '/api/scan').length, 0, 'no passkey on this browser');
  assert.deepEqual(buttons(nokey), ['Fetch medals', 'Scan tag badges']);

  const guarded = await visitorPage({ before: withKey(500), storage: recent });
  await layout(guarded);
  await tick(150);
  assert.equal(posts(guarded, '/api/scan').length, 0, 'tried a moment ago');
  assert.deepEqual(buttons(guarded), ['Fetch medals', 'Scan tag badges']);

  const mine = await setup({ userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hi' }, rememberKey: true, statRows: ROWS, joined: '2014-01-01', counts: COUNTS });
  await layout(mine);
  await until(() => posts(mine, '/api/badges').length === 1, 'own numbers are sent');
  assert.equal(posts(mine, '/api/scan').length, 0);
  assert.ok(!buttons(mine).includes('Fetch medals') && !buttons(mine).includes('Scan tag badges'), 'no fetch buttons on your own page');
});

test('old temporary medals (a day) are read again by themselves, newer ones are left alone, a person\'s own numbers are never touched', async () => {
  const seedTemp = (age) => async (ctx) => {
    await withKey(500)(ctx);
    const r = await makeClient(ctx.env).call('POST', '/api/scan', { user_id: 500, passkey: ctx.store.get('passkey.500'), target_id: 600, target_name: 'big_contributor', stats: { uploads: 5 }, extra: {}, feedback: [] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await ctx.env.PROFILES_DB.prepare('UPDATE badge_data SET updated_at = ? WHERE user_id = 600').bind(now() - age).run();
  };
  const old = await visitorPage({ before: seedTemp(2 * 86400) });
  await layout(old);
  await until(() => posts(old, '/api/scan').length === 1, 'read again');
  await until(() => medals(old).length >= 1, 'drawn');
  assert.equal((await serverProfile(old, 600)).badges.stats.uploads, 600, 'the new numbers replaced the old ones');

  const young = await visitorPage({ before: seedTemp(3600) });
  await layout(young);
  await tick(200);
  assert.equal(posts(young, '/api/scan').length, 0, 'a set from the last day is not read again');
  assert.ok(byText(young.doc, '.dpc-bnote button', 'Fetch again'), 'but it can be, by hand');

  const owned = await visitorPage({
    before: async (ctx) => { await withKey(500)(ctx); await makeClient(ctx.env).call('POST', '/api/badges', { user_id: 600, passkey: ctx.key, stats: { uploads: 1000 } }); },
  });
  await layout(owned);
  await tick(200);
  assert.equal(posts(owned, '/api/scan').length, 0, 'their own numbers are shown as they are');
  assert.ok(!byText(owned.doc, '.dpc-badges button', 'Fetch medals') && !byText(owned.doc, '.dpc-badges button', 'Fetch again'));
  assert.ok(byText(owned.doc, '.dpc-badges button', 'Scan tag badges'), 'tag badges can still be read for them');
});

test('"Fetch medals" by hand: reads, saves and draws; a failed read says why and the button comes back', async () => {
  const h = await visitorPage({ before: withKey(500), storage: recent });
  await layout(h);
  byText(h.doc, '.dpc-badges button', 'Fetch medals').click();
  await until(() => medals(h).length >= 1, 'medals after the click');
  assert.equal(posts(h, '/api/scan').length, 1);
  assert.ok(byText(h.doc, '.dpc-bnote button', 'Fetch again'));
  // a second press right away: the server remembers somebody just read them (6 hours), those are simply shown
  byText(h.doc, '.dpc-bnote button', 'Fetch again').click();
  await until(() => posts(h, '/api/scan').length === 2, 'second request');
  await tick(100);
  assert.ok(medals(h).length >= 1);

  // no passkey: said before anything is read from Danbooru
  const nokey = await visitorPage();
  await layout(nokey);
  byText(nokey.doc, '.dpc-badges button', 'Fetch medals').click();
  await until(() => /unlock it with your passkey/.test(nokey.doc.querySelector('.dpc-badges').textContent), 'message');
  assert.ok(!nokey.log.danbooru.some((d) => /^\/users\/600$/.test(d.url)), 'nothing was read from Danbooru');
  assert.equal(posts(nokey, '/api/scan').length, 0);
  assert.equal((await serverProfile(nokey, 600)).badges, null);
});

// ================================================================== "Scan tag badges" on a profile

test('Scan tag badges: reads their uploads, a first badge is named by the visitor, it is saved for the person and drawn at once', async () => {
  const h = await visitorPage({ before: withKey(500), storage: recent });
  await layout(h);
  byText(h.doc, '.dpc-badges button', 'Scan tag badges').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'window');
  assert.match(modal.querySelector('h2').textContent, /Tag badges of big_contributor/);
  const scan = await until(() => byText(modal, 'button', 'Scan their uploads'), 'the scan button');
  assert.match(modal.textContent, /they can hide or remove any of them in "Customize Profile"/);
  scan.click();
  await until(() => /They qualify for 3 new tag badges/.test(modal.textContent), 'the scan result');
  assert.ok(!/Your tag badges|You qualify|your uploads/i.test(modal.textContent.replace(/Scan their uploads/, '')), 'the wording is about them');
  const row = byText(modal, '.dpc-tb-row', 'blue_archive');
  assert.match(row.textContent, /Nobody has a badge for blue_archive yet. You give it its name and icon/);
  const [nameInput, iconInput] = row.querySelectorAll('input');
  setValue(nameInput, 'Blue Archive');
  setValue(iconInput, ICON_A);
  await until(() => row.querySelector('.dpc-tb-preview img'), 'icon preview');
  byText(row, 'button', 'Create badge and add it').click();
  await until(() => /big_contributor now has the "Blue Archive" badge/.test(modal.textContent), 'added');

  const sent = posts(h, '/api/tag-badge/claim').at(-1).body;
  assert.equal(sent.user_id, 500);
  assert.equal(sent.target_id, 600);
  assert.equal(sent.tag, 'blue_archive');
  assert.equal(sent.name, 'Blue Archive');
  const saved = (await serverProfile(h, 600)).tag_badges;
  assert.deepEqual(saved.map((b) => b.tag), ['blue_archive']);
  assert.equal((await makeClient(h.env).call('POST', '/api/tag-badge/mine', { user_id: 500, passkey: h.store.get('passkey.500') })).data.badges.length, 0, 'the visitor got nothing for themselves');
  // the profile behind the window shows it without a reload
  await until(() => tagBadges(h).length === 1, 'drawn on the page');
  assert.equal(nameOf(tagBadges(h)[0]), 'Blue Archive');
  // the rows of the others are still waiting, and nothing offers Remove / Hide on somebody else's badge
  assert.ok(byText(modal, '.dpc-tb-row', 'genshin_impact'));
  assert.ok(!byText(modal, '.dpc-tb-row button', 'Remove') && !byText(modal, '.dpc-tb-row button', 'Hide'));
});

test('Scan tag badges: a badge that already exists is added with one click; what the person claimed themselves is never changed', async () => {
  const h = await visitorPage({
    before: async (ctx) => {
      await withKey(500)(ctx);
      const c = makeClient(ctx.env);
      // the owner claimed blue_archive (top 3) and genshin_impact (share) themselves; hatsune_miku exists thanks to somebody else
      for (const b of [{ tag: 'blue_archive', category: 'copyright', name: 'Blue Archive', icon: ICON_A, count: 2600, total: 100000, rank: 3, tier: 'top3' }]) {
        const r = await c.call('POST', '/api/tag-badge/claim', { user_id: 600, passkey: ctx.key, ...b });
        assert.equal(r.status, 200, JSON.stringify(r.data));
      }
      ctx.danbooru.add(800, 'other_uploader', 20, 'Member');
      const k = (await c.call('POST', '/api/passkey/request', { user_id: 800 })) && ctx.danbooru.lastPasskey();
      const r2 = await c.call('POST', '/api/tag-badge/claim', { user_id: 800, passkey: k, tag: 'hatsune_miku', category: 'character', count: 1500, total: 200000, rank: 8, tier: 'top10', name: 'Miku', icon: ICON_B });
      assert.equal(r2.status, 200, JSON.stringify(r2.data));
    },
    storage: recent,
  });
  await layout(h);
  await until(() => tagBadges(h).length === 1, 'the owner\'s own badge is shown');
  byText(h.doc, '.dpc-badges button', 'Scan tag badges').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'window');
  (await until(() => byText(modal, 'button', 'Scan their uploads'), 'scan button')).click();
  await until(() => /They qualify for \d+ new tag badge/.test(modal.textContent), 'result');
  // blue_archive is the owner's: it is not offered again, and a quiet update from the visitor did not change it
  const saved = (await serverProfile(h, 600)).tag_badges.find((b) => b.tag === 'blue_archive');
  assert.equal(saved.tier, 'top3');
  assert.equal(saved.count, 2600);
  const row = byText(modal, '.dpc-tb-row', 'hatsune_miku');
  assert.match(row.textContent, /Miku/);
  byText(row, 'button', 'Add this badge').click();
  await until(() => /big_contributor now has the "Miku" badge/.test(modal.textContent), 'added');
  assert.deepEqual((await serverProfile(h, 600)).tag_badges.map((b) => b.tag).sort(), ['blue_archive', 'hatsune_miku']);
  assert.equal(posts(h, '/api/tag-badge/claim').filter((r) => r.body.target_id === 600).every((r) => r.body.user_id === 500), true);
});

test('Scan tag badges without a passkey: the window says so and nothing is read from Danbooru', async () => {
  const h = await visitorPage({ storage: recent });
  await layout(h);
  byText(h.doc, '.dpc-badges button', 'Scan tag badges').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'window');
  await until(() => /unlock it with your passkey/.test(modal.textContent), 'message');
  assert.ok(!byText(modal, 'button', 'Scan their uploads'));
  assert.ok(!h.log.danbooru.some((d) => /related_tag|reports\/posts/.test(d.url)));
  assert.equal(posts(h, '/api/tag-badge/claim').length, 0);
});

// ================================================================== the owner's "do not show" options

test('the owner can keep medals and / or feedback badges off the profile: nothing is shown, nothing is read for it', async () => {
  const both = await visitorPage({ before: withKey(500), profile: { bio: 'hi', hide_medals: true, hide_feedback: true } });
  await layout(both);
  await tick(250);
  assert.equal(posts(both, '/api/scan').length, 0, 'nothing to show, nothing to read');
  assert.equal(medals(both).length, 0);
  assert.ok(!/Achievement medals|Feedback badges|Temporary/.test(both.doc.querySelector('.dpc-badges').textContent));
  assert.deepEqual(buttons(both), ['Scan tag badges'], 'only the tag badges can still be read');

  const seedOwn = async (ctx) => {
    await withKey(500)(ctx);
    const r = await makeClient(ctx.env).call('POST', '/api/badges', { user_id: 600, passkey: ctx.key, stats: { uploads: 1000, joined: '2014-01-01' }, feedback: [{ id: 700, name: 'alpha' }] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  };
  const noMedals = await visitorPage({ before: seedOwn, profile: { bio: 'hi', hide_medals: true } });
  await layout(noMedals);
  await until(() => noMedals.doc.querySelectorAll('.dpc-fb-item').length === 1, 'feedback shown');
  assert.equal(medals(noMedals).length, 0);
  assert.ok(!/Achievement medals/.test(noMedals.doc.querySelector('.dpc-badges').textContent));

  const noFeedback = await visitorPage({ before: seedOwn, profile: { bio: 'hi', hide_feedback: true } });
  await layout(noFeedback);
  await until(() => medals(noFeedback).length >= 1, 'medals shown');
  assert.equal(noFeedback.doc.querySelectorAll('.dpc-fb-item').length, 0);
  assert.ok(!/Feedback badges/.test(noFeedback.doc.querySelector('.dpc-badges').textContent));
});

test('editor: two tick boxes keep medals / feedback badges off; they are saved only when ticked and come back ticked', async () => {
  const h = await setup({ userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', profile: { bio: 'hi' }, rememberKey: true });
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'window');
  await until(() => modal.querySelector('textarea'), 'editor');
  const medalBox = byText(modal, 'label', 'Do not show my achievement medals on my profile').querySelector('input');
  const feedbackBox = byText(modal, 'label', 'Do not show my feedback badges on my profile').querySelector('input');
  assert.ok(!medalBox.checked && !feedbackBox.checked);
  byText(modal, 'button', 'Save').click();
  await until(() => /Saved|Nothing changed/.test(modal.textContent), 'saved');
  assert.equal((await serverProfile(h, 600)).profile.hide_medals, undefined, 'unticked: nothing is stored');

  medalBox.click();
  byText(modal, 'button', 'Save').click();
  await until(() => /Saved\./.test(modal.textContent), 'saved again');
  let saved = (await serverProfile(h, 600)).profile;
  assert.equal(saved.hide_medals, true);
  assert.equal(saved.hide_feedback, undefined);

  const h2 = await setup({ on: h, userId: 600, name: 'big_contributor', currentUserId: 600, currentUserName: 'big_contributor', storage: { 'passkey.600': h.key } });
  byText(h2.doc, '.dpc-nav', 'Customize Profile').click();
  const modal2 = await until(() => h2.doc.querySelector('.dpc-modal'), 'window');
  await until(() => modal2.querySelector('textarea'), 'editor');
  const again = byText(modal2, 'label', 'Do not show my achievement medals').querySelector('input');
  assert.ok(again.checked);
  again.click();
  byText(modal2, 'button', 'Save').click();
  await until(() => /Saved\./.test(modal2.textContent), 'saved without it');
  saved = (await serverProfile(h2, 600)).profile;
  assert.equal(saved.hide_medals, undefined);
});

// ================================================================== the editor mode (the "backdoor")

const justRead = { badgeScans: { 77: now() } }; // the page itself would read the medals of 77 by itself (the editing person has a passkey): not in these tests
const otherPage = (opts = {}) => setup({ userId: 77, name: 'newcomer', level: 20, currentUserId: 600, currentUserName: 'big_contributor', statRows: { Uploads: '5,300' }, joined: '2014-01-01', counts: { 'user:newcomer blue_archive': 1500, blue_archive: 100000 }, related: { copyright: ['blue_archive'], character: [], artist: [], general: [], meta: [] }, reports: { blue_archive: rep(77, 'newcomer', 8) }, census: { blue_archive: { count: 1500, rank: 8, of: 21, total: 100000 } }, fastPace: true, ...opts });
const openAdminEditor = async (h) => {
  const btn = await until(() => h.doc.querySelector('.dpc-nav-edit'), 'Edit this profile button');
  btn.click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'editor window');
  await until(() => modal.querySelector('textarea'), 'admin editor');
  return modal;
};
const pressSave = async (modal) => {
  byText(modal, 'button', 'Save').click();
  await until(() => /Saved|Nothing changed|ended|could not/i.test([...modal.querySelectorAll('.dpc-status')].map((n) => n.textContent).join('\n')), 'save result');
};
const adminKey = async ({ env, danbooru, store }) => {
  const r = await makeClient(env).call('POST', '/api/passkey/request', { user_id: 600 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  store.set('passkey.600', danbooru.lastPasskey());
};

test('editor mode: saving reads the person\'s medals from Danbooru by itself, and "Fetch medals" does it on request', async () => {
  const h = await otherPage({ editor: 'session', before: adminKey, storage: justRead });
  const modal = await openAdminEditor(h);
  assert.match(modal.textContent, /Medals and tag badges \(read from Danbooru\)/);
  assert.ok(byText(modal, 'button', 'Fetch medals'));
  assert.ok(byText(modal, 'button', 'Scan their uploads'));
  assert.ok(byText(modal, 'label', 'Do not show their achievement medals on the profile'), 'the same hide options');
  setValue(modal.querySelector('textarea'), 'Made by the admin');
  await pressSave(modal);
  await until(() => /Medals read from Danbooru just now/.test(modal.textContent), 'medals read after the save');
  const scan = posts(h, '/api/scan');
  assert.equal(scan.length, 1);
  assert.equal(scan[0].body.target_id, 77);
  assert.equal(scan[0].body.stats.uploads, 5300);
  const saved = await serverProfile(h, 77);
  assert.equal(saved.temp, true);
  assert.equal(saved.badges.kind, 'temp');
  assert.equal(saved.badges.stats.uploads, 5300);

  // by hand: the server says somebody read them a moment ago, which is fine
  byText(modal, 'button', 'Fetch medals').click();
  await until(() => /read a short while ago/.test(modal.textContent) || posts(h, '/api/scan').length === 2, 'second read');
});

test('editor mode without a passkey for the editing person: the save works, the medals say why they were not read', async () => {
  const h = await otherPage({ editor: 'session' });
  const modal = await openAdminEditor(h);
  setValue(modal.querySelector('textarea'), 'Made by the admin');
  await pressSave(modal);
  await until(() => /unlock it with your passkey/.test(modal.textContent), 'the reason');
  assert.equal(posts(h, '/api/scan').length, 0);
  assert.ok(!h.log.danbooru.some((d) => d.url === '/users/77'), 'nothing was read from Danbooru');
  assert.equal((await serverProfile(h, 77)).profile.bio, 'Made by the admin');
});

test('editor mode: the tag badge scan works inside the form (no Remove / Hide), and an editor who hid medals and feedback gets none read', async () => {
  const h = await otherPage({ editor: 'session', before: adminKey, storage: justRead });
  const modal = await openAdminEditor(h);
  (await until(() => byText(modal, 'button', 'Scan their uploads'), 'scan button')).click();
  await until(() => /They qualify for 1 new tag badge/.test(modal.textContent), 'scan result');
  const row = byText(modal, '.dpc-tb-row', 'blue_archive');
  const [nameInput, iconInput] = row.querySelectorAll('input');
  setValue(nameInput, 'Blue Archive');
  setValue(iconInput, ICON_A);
  await until(() => row.querySelector('.dpc-tb-preview img'), 'icon preview');
  byText(row, 'button', 'Create badge and add it').click();
  await until(() => /newcomer now has the "Blue Archive" badge/.test(modal.textContent), 'added');
  assert.deepEqual((await serverProfile(h, 77)).tag_badges.map((b) => b.tag), ['blue_archive']);
  assert.equal(posts(h, '/api/tag-badge/claim').at(-1).body.target_id, 77);

  byText(modal, 'label', 'Do not show their achievement medals on the profile').querySelector('input').click();
  byText(modal, 'label', 'Do not show their feedback badges on the profile').querySelector('input').click();
  setValue(modal.querySelector('textarea'), 'x');
  await pressSave(modal);
  await tick(200);
  assert.equal(posts(h, '/api/scan').length, 0, 'the person does not want them: none are read');
  assert.equal((await serverProfile(h, 77)).profile.hide_medals, true);
});

// ================================================================== names

test('the page of somebody else, opened by the editing person, reads their medals by itself like any other page', async () => {
  const h = await otherPage({ editor: 'session', before: adminKey });
  await layout(h);
  await until(() => posts(h, '/api/scan').length === 1, 'the automatic read');
  assert.equal(posts(h, '/api/scan')[0].body.target_id, 77);
});

test('names without a look of their own keep Danbooru\'s own colours on a fresh install (2.3.0), the gradient only for somebody who chose it', async () => {
  const h = await setup({ userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member', profile: { bio: 'hi' } });
  const root = await layout(h);
  assert.ok(!root.querySelector('.dpc-name').classList.contains('dpc-nm'), 'no style chosen: no gradient class');
  assert.equal(Object.keys((h.store.get('settings') || {})).includes('nameDefault'), false, 'nothing was stored for it');
  const g = await setup({ userId: 600, name: 'big_contributor', currentUserId: 500, currentUserName: 'plain_member', profile: { bio: 'hi' }, settings: { nameDefault: 'gradient', nameDefaultChosen: true } });
  const rootG = await layout(g);
  assert.ok(rootG.querySelector('.dpc-name').classList.contains('dpc-lv-contributor'), 'chosen: the gradient of the level, in the profile header too');
});

// ================================================================== the hover card

const CARD = (id, name, level = 'member') => `<div class="tippy-box" data-theme="user-tooltip"><div class="tippy-content"><div class="user-tooltip">
  <div class="user-tooltip-header">
    <svg class="icon svg-icon user-tooltip-avatar" viewBox="0 0 512 512"><path d="M0 0"/></svg>
    <div class="user-tooltip-header-top"><span class="user-tooltip-name"><a class="user user-${level} with-style" data-user-id="${id}" href="/users/${id}">${name}</a></span></div>
  </div></div></div></div>`;
const hoverPage = (opts = {}) => setup({
  userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts',
  markup: pageHtml({ userId: 500, name: 'plain_member', currentUserId: 500, currentUserName: 'plain_member' }).replace('</body>', '<div id="tooltips"></div></body>'),
  before: async ({ env, danbooru }) => {
    danbooru.add(701, 'sabi_like', 35, 'Contributor');
    danbooru.add(703, 'plain_guy', 20, 'Member');
    await seedProfile(env, danbooru, 701, { bio: 'x', pfp: cdn('original', md5(35), 'jpg'), pfp_src: 'post:35' });
  },
  ...opts,
});
const show = (h, id, name, level) => { const box = h.doc.createElement('div'); box.innerHTML = CARD(id, name, level); h.doc.querySelector('#tooltips').append(box.firstElementChild); return h.doc.querySelector('#tooltips').lastElementChild; };

test('hover card: the grey placeholder is replaced by the person\'s picture once it has loaded; people without one keep the placeholder', async () => {
  const h = await hoverPage();
  await tick(100);
  const card = show(h, 701, 'sabi_like', 'contributor');
  const img = await until(() => card.querySelector('img.dpc-tip-pfp'), 'the picture');
  assert.ok(card.querySelector('svg.user-tooltip-avatar'), 'the placeholder stays until the picture is there');
  assert.equal(img.style.display, 'none');
  assert.match(img.getAttribute('src'), /^https:\/\/cdn\.donmai\.us\/360x360\/23\/23\/2323.*\.jpg$/);
  assert.ok(img.classList.contains('user-tooltip-avatar'));
  img.dispatchEvent(new h.w.Event('load'));
  assert.equal(card.querySelector('svg.user-tooltip-avatar'), null, 'the placeholder is gone');
  assert.equal(img.style.display, '');
  assert.ok(card.querySelector('.user-tooltip-header > img.dpc-tip-pfp'), 'in the same place of the header grid');
  assert.ok(nameCalls(h).some((r) => /ids=701/.test(r.search) && /pfp=1/.test(r.search)), 'the picture was asked for');

  const none = show(h, 703, 'plain_guy', 'member');
  await tick(200);
  assert.equal(none.querySelector('img.dpc-tip-pfp'), null);
  assert.ok(none.querySelector('svg.user-tooltip-avatar'), 'no picture here: Danbooru\'s placeholder stays');
});

test('hover card: a picture that does not load leaves the placeholder; the master switch and a second showing change nothing', async () => {
  const h = await hoverPage();
  await tick(100);
  const card = show(h, 701, 'sabi_like', 'contributor');
  const img = await until(() => card.querySelector('img.dpc-tip-pfp'), 'the picture');
  img.dispatchEvent(new h.w.Event('error')); // the small version fails, the original is tried
  img.dispatchEvent(new h.w.Event('error')); // and that fails too
  await until(() => !card.querySelector('img.dpc-tip-pfp'), 'the failed picture is removed');
  assert.ok(card.querySelector('svg.user-tooltip-avatar'));

  const off = await hoverPage({ settings: { enabled: false } });
  await tick(100);
  const c2 = show(off, 701, 'sabi_like', 'contributor');
  await tick(250);
  assert.equal(c2.querySelector('img.dpc-tip-pfp'), null, 'the script is switched off');
});

const nameCalls = (h) => h.log.server.filter((r) => r.method === 'GET' && r.path === '/api/names');
