// 2.7.0: the Discord layout's top banner, picture shapes, the effect colour, and starting from what others put on your profile.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { validateProfile } from '../src/validate.js';
import { MockDanbooru, SRC, URLS, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.install();
});

const linked = (key, url, src) => ({ [key]: url, [key + '_src']: src });
const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);

async function login(id, level = 20, level_string = 'Member') {
  if (!danbooru.users.has(id)) danbooru.add(id, 'user' + id, level, level_string);
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const passkey = danbooru.lastPasskey();
  return { id, call: (path, body = {}) => c.call('POST', path, { user_id: id, passkey, ...body }) };
}
const read = (id) => makeClient(env).call('GET', '/api/profile/' + id);
/** A profile the admin (or a vote) put on somebody who had not registered. */
async function temporary(id, data, disabled = 0) {
  await read(id); // makes the tables
  sql('INSERT INTO profiles (user_id, data, user_name, level, level_string, disabled, version, created_at, updated_at) VALUES (?, ?, ?, 20, ?, ?, 1, 1, 1)', id, JSON.stringify(data), 'user' + id, 'Member', disabled);
  sql('INSERT INTO profile_temp (user_id, created_at) VALUES (?, 1)', id);
}

test('the new layout fields are checked, and only what differs from the default is kept', () => {
  const m = { canMedia: false };
  const ok = validateProfile({ layout: 'discord', ...linked('banner_top', URLS.banner, SRC.banner), banner_top_ratio: '6:1', banner_top_y: 0, pfp_shape: 'square', pfp_effect_color: '#AABBCC' }, m);
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.profile.layout, 'discord');
  assert.equal(ok.profile.banner_top, URLS.banner);
  assert.equal(ok.profile.banner_top_src, SRC.banner);
  assert.equal(ok.profile.banner_top_ratio, '6:1');
  assert.equal(ok.profile.banner_top_y, 0);
  assert.equal(ok.profile.pfp_shape, 'square');
  assert.equal(ok.profile.pfp_effect_color, '#aabbcc');

  const plain = validateProfile({ banner_top: '', banner_top_ratio: '4:1', banner_top_y: 50, pfp_shape: 'circle', pfp_effect_color: '' }, m).profile;
  for (const f of ['banner_top', 'banner_top_src', 'banner_top_ratio', 'banner_top_y', 'pfp_shape', 'pfp_effect_color']) assert.equal(f in plain, false, f);
  const junk = validateProfile({ banner_top_ratio: '1:9', banner_top_y: 250, pfp_shape: 'star', pfp_effect_color: 'red;x' }, m).profile;
  for (const f of ['banner_top_ratio', 'banner_top_y', 'pfp_shape', 'pfp_effect_color']) assert.equal(f in junk, false, f);
});

test('the top banner follows the same picture rules as the other banners', () => {
  const m = { canMedia: false };
  assert.match(validateProfile({ banner_top: URLS.banner }, m).errors[0], /top banner must be linked as a post or an asset/);
  assert.match(validateProfile(linked('banner_top', URLS.gif, SRC.gif), m).errors[0], /GIF/);
  assert.match(validateProfile({ ...linked('banner_top', URLS.banner, SRC.banner), banner_top_animated: true }, m).errors[0], /top banner is animated/);
  assert.equal(validateProfile(linked('banner_top', URLS.gif, SRC.gif), { canMedia: true }).ok, true);
});

test("a picture's shape is sent along with the picture", async () => {
  const me = await login(500);
  assert.equal((await me.call('/api/profile', { profile: { ...linked('pfp', URLS.pfp, SRC.pfp), pfp_shape: 'rounded' } })).status, 200);
  const names = await makeClient(env).call('GET', '/api/names?ids=500&pfp=1');
  assert.equal(names.data.names[500].pfp_shape, 'rounded');
  const without = await makeClient(env).call('GET', '/api/names?ids=500');
  assert.equal(without.data.names[500], undefined, 'no pictures asked, nothing to say');
  assert.equal((await me.call('/api/profile', { profile: linked('pfp', URLS.pfp, SRC.pfp) })).status, 200);
  const circle = await makeClient(env).call('GET', '/api/names?ids=500&pfp=1');
  assert.equal('pfp_shape' in circle.data.names[500], false);
});

test('a person who registers is offered what others put on their profile, until their first save', async () => {
  // an old direct link (no post), as an admin can set
  await temporary(500, { bio: 'made for you', pfp: URLS.pfp, banner_left: '', highlights: [], layout: 'discord', hide_medals: true, birthday: '1990-01-01', birthday_public: true });
  const me = await login(500);
  const r = await me.call('/api/me');
  assert.equal(r.data.profile, null, 'their editor still starts empty by itself');
  assert.deepEqual(r.data.community_profile.profile, { bio: 'made for you', pfp: URLS.pfp, layout: 'discord' }, 'only the look, nothing personal');
  assert.equal(r.data.community_profile.community, false);
  assert.deepEqual(r.data.community_profile.left_out, []);
  // visitors still see it: registering changes nothing by itself
  assert.equal((await read(500)).data.temp, true);

  // starting from it: the old link is theirs now
  const saved = await me.call('/api/profile', { adopt: true, profile: { ...r.data.community_profile.profile, bio: 'made for you, and mine' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.profile.pfp, URLS.pfp);
  const after = await read(500);
  assert.equal(after.data.temp, undefined);
  assert.equal(after.data.profile.bio, 'made for you, and mine');
  assert.equal((await me.call('/api/me')).data.community_profile, null, 'offered no more');
});

test('starting from scratch does not lend the old links', async () => {
  await temporary(500, { bio: 'made for you', pfp: URLS.pfp });
  const me = await login(500);
  const refused = await me.call('/api/profile', { profile: { pfp: URLS.pfp } });
  assert.equal(refused.status, 422);
  const saved = await me.call('/api/profile', { profile: { bio: 'fresh' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.profile.pfp, '');
  assert.equal((await read(500)).data.temp, undefined);
});

test('what their level does not allow is left out of the offer, and said', async () => {
  await temporary(500, { ...linked('pfp', URLS.gif, SRC.gif), ...linked('banner_top', URLS.banner, SRC.banner), banner_top_animated: true, ...linked('bgm', URLS.mp4, 'post:9'), pfp_effect: 'glow', bio: 'x' });
  const me = await login(500);
  const offer = (await me.call('/api/me')).data.community_profile;
  assert.deepEqual(offer.profile, { bio: 'x' });
  assert.deepEqual(offer.left_out, ['animated profile picture', 'animated top banner', 'background music', 'picture effect']);
});

test('a switched-off temporary profile is not offered', async () => {
  await temporary(500, { bio: 'hidden' }, 1);
  const me = await login(500);
  assert.equal((await me.call('/api/me')).data.community_profile, null);
});
