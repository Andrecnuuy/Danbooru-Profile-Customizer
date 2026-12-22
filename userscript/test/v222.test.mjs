// What version 2.2.2 added on the script side: the order of the badges (shown to everybody, and the editor to change it) and the new numbers of the
// statistics table for medals. Everything runs against the real Worker code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { seedProfile, setup, until } from './harness.mjs';

const md5 = (n) => n.toString(16).padStart(2, '0').repeat(16);
const original = (id, ext) => `https://cdn.donmai.us/original/${md5(id).slice(0, 2)}/${md5(id).slice(2, 4)}/${md5(id)}.${ext}`;
const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const own = { currentUserId: 600, currentUserName: 'big_contributor' };
const page = (opts = {}) => setup({ userId: 600, name: 'big_contributor', ...own, ...opts });
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const serverProfile = async (h, id) => (await makeClient(h.env).call('GET', '/api/profile/' + id)).data;
const medals = (h) => [...h.doc.querySelectorAll('.dpc-badges .dpc-medal:not(.dpc-tbadge)')];
const medalNames = (h) => medals(h).map((m) => m.querySelector('.dpc-tip strong').textContent);
const posts = (h, path) => h.log.server.filter((r) => r.method === 'POST' && r.path === path);

const ROWS = {
  Uploads: '<a href="/posts?tags=user:big_contributor">600</a>', Approvals: '<a href="/post_approvals">2,500</a>', 'Post Changes': '<a href="/post_versions">30,000</a>',
  'Note Changes': '<a href="/note_versions">80</a> in <a href="/posts">60</a> posts',
};
const COUNTS = { 'approver:big_contributor ai-generated': 7 };
const ownPage = (opts = {}) => page({ profile: { bio: 'hi' }, rememberKey: true, statRows: ROWS, joined: '2014-01-01', counts: COUNTS, ...opts });

const openCustomize = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customize Profile').click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content');
  await until(() => modal.querySelector('textarea'), 'editor');
  return modal;
};

test('the usual order without a saved order: medals in the order of their definitions', async () => {
  const h = await ownPage();
  await layout(h);
  await until(() => medals(h).length >= 5, 'medals');
  assert.deepEqual(medalNames(h), ['Power uploader', 'Approver', 'Gardener', 'Translator', 'Fell for it again', 'Oldge']);
});

test('a saved order puts the listed medals first, in that order; the rest follow in the usual order', async () => {
  const h = await ownPage({ profile: { bio: 'hi', badge_order: { medals: ['oldge', 'translator'] } } });
  await layout(h);
  await until(() => medals(h).length >= 5, 'medals');
  assert.deepEqual(medalNames(h), ['Oldge', 'Translator', 'Power uploader', 'Approver', 'Gardener', 'Fell for it again']);
});

test('feedback badges follow the saved order too (people with a picture are first only when nothing is ordered)', async () => {
  const h = await ownPage({
    profile: { bio: 'hi', badge_order: { feedback: [702, 700] } },
    feedback: [700, 701, 702],
    names: { 700: 'alpha', 701: 'bravo', 702: 'charlie' },
    before: async ({ env, danbooru }) => {
      danbooru.add(701, 'bravo', 35, 'Contributor');
      await seedProfile(env, danbooru, 701, { bio: 'x', pfp: original(35, 'jpg') });
    },
  });
  await until(() => h.doc.querySelectorAll('.dpc-fb-item').length === 3, 'feedback badges');
  assert.deepEqual([...h.doc.querySelectorAll('.dpc-fb-item')].map((a) => a.getAttribute('href')), ['/users/702', '/users/700', '/users/701']);
});

test('the editor has an "Order of the badges" part: arrows move a badge inside its group, the order is saved with the profile', async () => {
  const h = await ownPage();
  await layout(h);
  await until(() => medals(h).length >= 5, 'medals');
  const modal = await openCustomize(h);
  const section = await until(() => modal.querySelector('.dpc-ord .dpc-ord-row') && modal.querySelector('.dpc-ord'), 'the list of badges');
  const rows = () => [...section.querySelectorAll('.dpc-ord-row')].map((r) => r.querySelector('strong').textContent);
  assert.deepEqual(rows(), ['Power uploader', 'Approver', 'Gardener', 'Translator', 'Fell for it again', 'Oldge']);
  const first = section.querySelector('.dpc-ord-row');
  assert.ok(first.querySelector('button[aria-label^="Move Power uploader up"]').disabled, 'the first one cannot go up');
  // Oldge moves up twice, Translator down once
  const arrow = (name, dir) => section.querySelector(`button[aria-label="Move ${name} ${dir}"]`);
  arrow('Oldge', 'up').click();
  arrow('Oldge', 'up').click();
  arrow('Translator', 'down').click();
  assert.deepEqual(rows(), ['Power uploader', 'Approver', 'Gardener', 'Oldge', 'Fell for it again', 'Translator']);
  byText(modal, 'button', 'Save').click();
  await until(() => posts(h, '/api/profile').length > 0, 'saved');
  // (the request leaves before the server has stored it: wait until the stored profile has the order)
  let stored = await serverProfile(h, 600);
  for (let i = 0; i < 80 && !stored.profile.badge_order; i++) { await new Promise((r) => setTimeout(r, 25)); stored = await serverProfile(h, 600); }
  const order = stored.profile.badge_order;
  assert.deepEqual(order.medals, ['uploads', 'approvals', 'gardener', 'oldge', 'fell_again', 'translator']);
  assert.ok(!order.tags && !order.feedback, 'the kinds that were not touched are not listed');
});

test('"Usual order" puts a kind back; with nothing ordered nothing is saved', async () => {
  const h = await ownPage({ profile: { bio: 'hi', badge_order: { medals: ['oldge'] } } });
  await layout(h);
  const modal = await openCustomize(h);
  const section = await until(() => modal.querySelector('.dpc-ord .dpc-ord-row') && modal.querySelector('.dpc-ord'), 'the list of badges');
  assert.equal(section.querySelector('.dpc-ord-row strong').textContent, 'Oldge');
  byText(section, 'button', 'Usual order').click();
  assert.equal(section.querySelector('.dpc-ord-row strong').textContent, 'Power uploader');
  byText(modal, 'button', 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved'); // (the request being sent is not enough: the server may still be saving)
  assert.equal('badge_order' in (await serverProfile(h, 600)).profile, false);
});

// ------------------------------------------------------------------ the numbers of the statistics table (for the medals the admin makes)

const MORE_ROWS = {
  ...ROWS,
  Level: 'Contributor', 'Deleted Posts': '<a href="/posts">25</a> (0.79% of all uploads)', Favorites: '<a href="/favorites">65928</a>',
  Votes: '<a>65961</a> posts, <a>75</a> comments, <a>38</a> forum posts', 'Favorite Groups': '<a>13</a>', 'Wiki Page Changes': '57', 'Artist Changes': '554',
  'Commentary Changes': '2963', 'Pool Changes': '45', 'Forum Posts': '44', Comments: '<a>198</a> in <a>176</a> posts', Appeals: '309',
  Feedback: '<a>positive:1</a> <a>neutral:1</a> <a>negative:0</a>',
};

test('the script reads every number of the statistics table and sends it', async () => {
  const h = await ownPage({ statRows: MORE_ROWS });
  await layout(h);
  await until(() => posts(h, '/api/badges').length > 0, 'numbers sent');
  const stats = posts(h, '/api/badges')[0].body.stats;
  assert.deepEqual(
    Object.fromEntries(Object.entries(stats).filter(([k]) => !['uploads', 'approvals', 'post_changes', 'translated_posts', 'note_changes', 'flags', 'joined'].includes(k))),
    { deleted_posts: 25, favorites: 65928, votes_posts: 65961, votes_comments: 75, votes_forum_posts: 38, favorite_groups: 13, wiki_changes: 57, artist_changes: 554, commentary_changes: 2963, pool_changes: 45, forum_posts: 44, comments: 198, commented_posts: 176, appeals: 309, feedback_positive: 1, feedback_neutral: 1, feedback_negative: 0, level_rank: 5 },
  );
  let saved = null;
  for (let i = 0; i < 40 && !saved; i += 1) {
    const b = (await serverProfile(h, 600)).badges;
    if (b) saved = b.stats;
    else await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(saved.favorites, 65928);
  assert.equal(saved.level_rank, 5);
});

test('earlier names: counted from the links of the row; or, without the row, from the name change requests (only this person\'s approved ones)', async () => {
  const withRow = await ownPage({ statRows: { ...ROWS, 'Previous Names': '<a href="/user_name_change_requests/1">old_one</a>, <a href="/user_name_change_requests/2">older</a>' } });
  await layout(withRow);
  await until(() => posts(withRow, '/api/badges').length > 0, 'numbers sent');
  assert.equal(posts(withRow, '/api/badges')[0].body.stats.past_names, 2);

  const viaApi = await ownPage({ nameChanges: [{ user_id: 600, status: 'approved' }, { user_id: 600, status: 'rejected' }, { user_id: 999, status: 'approved' }, { user_id: 600, status: 'approved' }] });
  await layout(viaApi);
  await until(() => posts(viaApi, '/api/badges').length > 0, 'numbers sent');
  assert.equal(posts(viaApi, '/api/badges')[0].body.stats.past_names, 2, 'two approved changes of this person, nothing of the others');

  const unknown = await ownPage();
  await layout(unknown);
  await until(() => posts(unknown, '/api/badges').length > 0, 'numbers sent');
  assert.equal('past_names' in posts(unknown, '/api/badges')[0].body.stats, false, 'cannot be read: left out, not guessed');
});
