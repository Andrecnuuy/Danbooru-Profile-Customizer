// Profile suggestions for people who do not use the script.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, restoreBackup } from '../src/backup.js';
import { MockDanbooru, SRC, URLS, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru;
const md5 = (url) => /([0-9a-f]{32})\./.exec(url)[1];
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.install();
  for (const [src, url] of [[SRC.pfp, URLS.pfp], [SRC.gif, URLS.gif], [SRC.banner, URLS.banner]]) {
    const id = Number(src.split(':')[1]);
    danbooru.posts.set(id, { id, rating: 'g', md5: md5(url), is_banned: false });
  }
  danbooru.posts.set(35, { id: 35, rating: 'e', md5: 'f'.repeat(32), is_banned: false });
});

const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);
const rows = (q, ...a) => env.PROFILES_DB.raw.prepare(q).all(...a).map((r) => ({ ...r }));
const read = (id) => makeClient(env).call('GET', '/api/profile/' + id);
const end = (id) => sql('UPDATE profile_suggestions SET ends_at = 1 WHERE id = ?', id);

async function login(id, name = 'user' + id) {
  if (!danbooru.users.has(id)) danbooru.add(id, name, 20, 'Member');
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const passkey = danbooru.lastPasskey();
  return { id, call: (path, body = {}) => c.call('POST', path, { user_id: id, user_name: name, passkey, ...body }) };
}

const suggest = (who, target, profile, reason = 'it suits them', extra = {}) =>
  who.call('/api/suggest/create', { target_id: target, target_name: 'plain member', profile, reason, ...extra });
const vote = (who, id, v = 'up') => who.call('/api/suggest/vote', { id, vote: v });
const voters = async (n) => {
  const out = [];
  for (let i = 0; i < n; i++) out.push(await login(2000 + i));
  return out;
};
const BIO = { bio: 'hey this is a bio' };
const PFP = { pfp: URLS.pfp, pfp_src: SRC.pfp };

test('a profile says whether suggestions can be made for it', async () => {
  let r = await read(500);
  assert.equal(r.data.suggest, true);
  assert.equal(r.data.suggestions, 0);
  assert.equal(r.data.profile, null);
  const author = await login(600);
  r = await read(600);
  assert.equal(r.data.suggest, false, 'somebody with a passkey changes their own profile');
  assert.equal((await author.call('/api/profile', { profile: { bio: 'mine' } })).status, 200);
  r = await read(600);
  assert.equal(r.data.suggest, undefined, 'a real profile carries nothing about suggestions');
});

test('a suggestion needs a passkey, a reason, a change and a person without the script', async () => {
  const author = await login(600);
  const other = await login(1686207);
  assert.equal((await makeClient(env).call('POST', '/api/suggest/create', { user_id: 600, target_id: 500, profile: BIO, reason: 'x' })).status, 401);
  assert.equal((await suggest(author, 500, BIO, '   ')).data.error, 'reason_required');
  assert.equal((await suggest(author, 500, {})).data.error, 'no_change');
  assert.equal((await suggest(author, 600, BIO)).data.error, 'not_allowed');
  assert.equal((await suggest(author, other.id, BIO)).data.error, 'not_allowed');

  const r = await suggest(author, 500, BIO);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const list = await makeClient(env).call('GET', '/api/suggest');
  assert.equal(list.data.open.length, 1);
  const s = list.data.open[0];
  assert.deepEqual(s.changes, { bio: 'hey this is a bio', bio_embeds: null }, 'only what changed is kept');
  assert.equal(s.before.bio, '');
  assert.equal(s.target_name, 'plain_member');
  assert.equal(s.reason, 'it suits them');
  assert.equal(s.need, 10);
  assert.equal(s.my_vote, undefined);
  assert.ok(s.ends_at - s.created_at === 7 * 86400);
  assert.equal((await read(500)).data.suggestions, 1);
  assert.equal((await read(500)).data.profile, null, 'nothing changes before the vote ends');
  assert.equal((await suggest(author, 500, PFP)).data.error, 'already_suggested');
});

test('the nav count says how many suggestions are waiting', async () => {
  const author = await login(600);
  const count = async () => (await makeClient(env).call('GET', '/api/bur/count')).data.suggestions;
  assert.equal(await count(), 0);
  const made = await suggest(author, 500, BIO);
  assert.equal(await count(), 1);
  end(made.data.id);
  assert.equal(await count(), 0, 'a finished vote is no longer waiting');
});

test('the personal fields are not something to suggest', async () => {
  const author = await login(600);
  const r = await suggest(author, 500, { hide_medals: true, birthday: '2000-01-01', birthday_public: true, flag_count: 5, share_flag_count: true });
  assert.equal(r.data.error, 'no_change');
});

test('pictures for somebody else are general or sensitive, and the file of their post', async () => {
  const author = await login(600);
  let r = await suggest(author, 500, { highlights: [{ post_id: 35, text: 'no' }] });
  assert.equal(r.data.error, 'rating');
  r = await suggest(author, 500, { bio: '!post #35' });
  assert.equal(r.data.error, 'rating');
  r = await suggest(author, 500, { highlights: [{ post_id: 999, text: '' }] });
  assert.equal(r.data.error, 'rating', 'a post that cannot be looked up is refused');
  r = await suggest(author, 500, { pfp: URLS.pfp, pfp_src: SRC.banner });
  assert.equal(r.data.error, 'rating', 'the link and the post have to be the same file');
  r = await suggest(author, 500, { pfp: URLS.pfp });
  assert.equal(r.data.error, 'invalid_profile', 'a picture still needs its post or asset');
  danbooru.posts.get(101).rating = 's';
  r = await suggest(author, 500, PFP);
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

test('when Danbooru does not answer, pictures are not let through unchecked', async () => {
  const author = await login(600);
  const install = globalThis.fetch;
  globalThis.fetch = async (input, init) => (String(input).includes('/posts.json') ? new Response('no', { status: 500 }) : install(input, init));
  assert.equal((await suggest(author, 500, PFP)).data.error, 'danbooru_unreachable');
  assert.equal((await suggest(author, 500, BIO)).status, 200, 'text needs no look at Danbooru');
});

test('GIFs follow the level of the person whose profile it is', async () => {
  const author = await login(600);
  const gif = { pfp: URLS.gif, pfp_src: SRC.gif };
  let r = await suggest(author, 500, gif);
  assert.equal(r.data.error, 'invalid_profile');
  assert.match(r.data.message, /GIF/);
  danbooru.add(501, 'builder_person', 35, 'Contributor');
  r = await suggest(author, 501, gif);
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

test('ten points after a week put it on the profile', async () => {
  const author = await login(600);
  const id = (await suggest(author, 500, { ...BIO, ...PFP })).data.id;
  const crowd = await voters(10);
  for (const v of crowd) assert.equal((await vote(v, id)).status, 200);
  assert.equal((await read(500)).data.profile, null, 'not before the week is over');
  end(id);
  const r = await read(500);
  assert.equal(r.data.profile.bio, 'hey this is a bio');
  assert.equal(r.data.profile.pfp, URLS.pfp);
  assert.equal(r.data.temp, true);
  assert.equal(r.data.community, true);
  assert.equal(r.data.suggest, true, 'more can be suggested on top');
  assert.equal(r.data.suggestions, 0);
  assert.deepEqual(rows('SELECT actor, action FROM history WHERE user_id = 500'), [{ actor: 'community', action: 'suggestion' }]);
  assert.equal(rows('SELECT status, score FROM profile_suggestions')[0].score, 10);
  assert.equal((await vote(crowd[0], id, 'down')).data.error, 'closed');

  // The next one keeps what is there and changes only its own part.
  const next = await suggest(crowd[0], 500, { ...BIO, ...PFP, layout: 'simple' });
  assert.equal(next.status, 200, JSON.stringify(next.data));
  const open = (await makeClient(env).call('GET', '/api/suggest?target=500')).data;
  assert.deepEqual(open.open[0].changes, { layout: 'simple', stats_side: null });
  assert.equal(open.decided[0].status, 'applied');
  const profiles = await makeClient(env).call('GET', '/api/suggest/profiles');
  assert.deepEqual(profiles.data.profiles.map((p) => [p.user_id, p.community, p.open]), [[500, true, 1]]);
});

test('nine points are not enough, and meh counts for nothing', async () => {
  const author = await login(600);
  const id = (await suggest(author, 500, BIO)).data.id;
  const crowd = await voters(11);
  for (const v of crowd.slice(0, 10)) await vote(v, id);
  await vote(crowd[10], id, 'meh');
  await vote(crowd[0], id, 'meh'); // a vote can be changed
  end(id);
  const list = (await makeClient(env).call('GET', '/api/suggest')).data;
  assert.equal(list.open.length, 0);
  assert.deepEqual([list.decided[0].status, list.decided[0].score], ['rejected', 9]);
  assert.equal((await read(500)).data.profile, null);
});

test('own votes come back only to their owner, and the voters are public', async () => {
  const author = await login(600);
  const id = (await suggest(author, 500, BIO)).data.id;
  const [a, b] = await voters(2);
  await vote(a, id, 'up');
  await vote(b, id, 'down');
  const mine = (await a.call('/api/suggest/list')).data.open[0];
  assert.deepEqual([mine.my_vote, mine.mine, mine.up, mine.down, mine.score], ['up', false, 1, 1, 0]);
  assert.equal((await author.call('/api/suggest/list')).data.open[0].mine, true);
  const who = (await makeClient(env).call('GET', `/api/suggest/${id}/voters`)).data;
  assert.deepEqual([who.up.map((x) => x.id), who.down.map((x) => x.name)], [[2000], ['user2001']]);
});

test('only the person who suggested it can cancel it', async () => {
  const author = await login(600);
  const id = (await suggest(author, 500, BIO)).data.id;
  const [a] = await voters(1);
  assert.equal((await a.call('/api/suggest/cancel', { id })).status, 404);
  assert.equal((await author.call('/api/suggest/cancel', { id })).status, 200);
  assert.equal((await read(500)).data.suggestions, 0);
  assert.equal((await suggest(author, 500, BIO)).status, 200, 'and then suggest again');
});

test('the person taking their profile over ends the suggestions', async () => {
  const author = await login(600);
  const id = (await suggest(author, 500, BIO)).data.id;
  const owner = await login(500);
  assert.equal((await read(500)).data.suggest, false);
  assert.equal((await owner.call('/api/profile', { profile: { bio: 'my own words' } })).status, 200);
  assert.equal(rows('SELECT status FROM profile_suggestions WHERE id = ?', id)[0].status, 'cancelled');
  end(id);
  assert.equal((await read(500)).data.profile.bio, 'my own words');
});

test('a passkey alone already keeps a finished vote off the profile', async () => {
  const author = await login(600);
  const id = (await suggest(author, 500, BIO)).data.id;
  for (const v of await voters(10)) await vote(v, id);
  await login(500);
  end(id);
  assert.equal((await read(500)).data.profile, null);
  assert.equal(rows('SELECT status FROM profile_suggestions')[0].status, 'cancelled');
});

test('the draft tells the editor what the person can have', async () => {
  const author = await login(600);
  let r = await author.call('/api/suggest/draft', { target_id: 500, target_name: 'plain member' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.can_gif, r.data.profile, r.data.open_by_you], [false, null, null]);
  const id = (await suggest(author, 500, BIO)).data.id;
  r = await author.call('/api/suggest/draft', { target_id: 500 });
  assert.equal(r.data.open_by_you, id);
});

test('the admin can delete a suggestion and switch them off for a person', async () => {
  const author = await login(600);
  const id = (await suggest(author, 500, BIO)).data.id;
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  assert.equal((await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() })).status, 200);
  assert.equal((await makeClient(env).admin('GET', 'suggestions')).status, 401);

  let list = (await ad.admin('GET', 'suggestions')).data;
  assert.equal(list.suggestions.length, 1);
  assert.equal((await ad.admin('DELETE', 'suggestions/' + id)).status, 200);
  assert.equal((await ad.admin('GET', 'suggestions')).data.suggestions.length, 0);

  await suggest(author, 500, BIO);
  assert.equal((await ad.admin('POST', 'suggestions/block/500')).status, 200);
  assert.equal((await read(500)).data.suggest, false);
  assert.equal((await read(500)).data.suggestions, 0);
  assert.equal((await suggest(author, 500, BIO)).data.error, 'not_allowed');
  list = (await ad.admin('GET', 'suggestions')).data;
  assert.deepEqual(list.blocked.map((b) => b.user_id), [500]);
  assert.equal((await ad.admin('DELETE', 'suggestions/block/500')).status, 200);
  assert.equal((await suggest(author, 500, BIO)).status, 200);
});

test('a backup carries the suggestions, the votes and the switched off people', async () => {
  const author = await login(600);
  const id = (await suggest(author, 500, BIO)).data.id;
  const [a] = await voters(1);
  await vote(a, id);
  sql('INSERT INTO suggest_blocked (user_id, created_at) VALUES (77, 1)');
  const backup = await buildBackup(env);
  const old = env;
  env = makeEnv();
  await read(1); // makes the tables
  await restoreBackup(env, backup, { mode: 'replace' });
  assert.equal(rows('SELECT changes FROM profile_suggestions')[0].changes, old.PROFILES_DB.raw.prepare('SELECT changes FROM profile_suggestions').get().changes);
  assert.equal(rows('SELECT vote FROM suggestion_votes')[0].vote, 1);
  assert.equal(rows('SELECT user_id FROM suggest_blocked')[0].user_id, 77);
});
