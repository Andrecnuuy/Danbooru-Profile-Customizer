// Script 2.2.0: the birthday (profile field, public only, party hat data) and the "unc" medal with its own effect.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, restoreBackup } from '../src/backup.js';
import { parseBirthday } from '../src/validate.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

const SECRET = 'correct-horse-battery-staple-0123456789';
let env, danbooru;
beforeEach(() => {
  env = makeEnv({ ADMIN_SECRET: SECRET });
  danbooru = new MockDanbooru();
  danbooru.install();
  for (const id of [700, 800]) danbooru.add(id, 'member_' + id, 20, 'Member');
});

async function person(id, profile) {
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const key = danbooru.lastPasskey();
  const save = (p) => c.call('POST', '/api/profile', { user_id: id, passkey: key, profile: p });
  if (profile) assert.equal((await save(profile)).status, 200);
  return { c, id, key, save, call: (path, body = {}) => c.call('POST', '/api/social/' + path, { user_id: id, passkey: key, ...body }) };
}
async function admin() {
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return ad;
}
const reader = () => makeClient(env);
const stored = (id) => JSON.parse(env.PROFILES_DB.raw.prepare('SELECT data FROM profiles WHERE user_id = ?').get(id).data);

test('parseBirthday: day/month/year or year-month-day, real dates only, nothing in the future or before 1900', () => {
  assert.equal(parseBirthday('24/03/2001').iso, '2001-03-24');
  assert.equal(parseBirthday(' 4.3.2001 ').iso, '2001-03-04');
  assert.equal(parseBirthday('2001-03-24').iso, '2001-03-24');
  assert.equal(parseBirthday('29/02/2000').iso, '2000-02-29', 'a real leap day');
  for (const bad of ['', null, undefined, '31/02/2001', '29/02/2001', '00/01/2000', '12/13/2000', '1/1/99', '01/01/1899', 'tomorrow', '24-03', '2001/03/24', '24/03/2001 12:00']) {
    assert.equal(parseBirthday(bad), null, String(bad));
  }
  assert.equal(parseBirthday('01/01/2999'), null, 'the future');
  const today = new Date();
  assert.ok(parseBirthday(`${today.getUTCDate()}/${today.getUTCMonth() + 1}/${today.getUTCFullYear()}`), 'today is fine (a baby is possible)');
});

test('a public birthday is stored as YYYY-MM-DD and shown on the profile; a private one is not stored at all', async () => {
  const a = await person(500);
  const ok = await a.save({ bio: 'hi', birthday: '24/03/2001', birthday_public: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(stored(500).birthday, '2001-03-24');
  assert.equal(stored(500).birthday_public, true);
  const pub = (await reader().call('GET', '/api/profile/500')).data;
  assert.equal(pub.profile.birthday, '2001-03-24');

  // switching it off removes it from the server
  const off = await a.save({ bio: 'hi', birthday: '24/03/2001', birthday_public: false });
  assert.equal(off.status, 200);
  assert.equal(stored(500).birthday, undefined);
  assert.equal(stored(500).birthday_public, undefined);
  assert.ok(!JSON.stringify((await reader().call('GET', '/api/profile/500')).data).includes('2001-03-24'));

  // a birthday sent without the public flag is dropped too
  assert.equal((await a.save({ bio: 'hi', birthday: '24/03/2001' })).status, 200);
  assert.equal(stored(500).birthday, undefined);
});

test('a public birthday that is not a real date is refused with a clear message', async () => {
  const a = await person(500, { bio: 'hi' });
  for (const bad of ['31/02/2001', 'soon', '01/01/2999', '1/1/1800']) {
    const r = await a.save({ bio: 'hi', birthday: bad, birthday_public: true });
    assert.equal(r.status, 422, bad + ' ' + JSON.stringify(r.data));
    assert.match(JSON.stringify(r.data), /real date/);
  }
  assert.equal(stored(500).birthday, undefined);
  // an empty field with the flag on is simply "no birthday"
  assert.equal((await a.save({ bio: 'hi', birthday: '', birthday_public: true })).status, 200);
  assert.equal(stored(500).birthday, undefined);
});

test('the public birthday travels with the name / picture lookups (for the party hat); a private one never does', async () => {
  const a = await person(500, { bio: 'a', birthday: '24/03/2001', birthday_public: true });
  const b = await person(600, { bio: 'b', birthday: '01/01/1990', birthday_public: false });
  const names = (await reader().call('GET', '/api/names?ids=500,600&pfp=1')).data.names;
  assert.equal(names['500'].bday, '2001-03-24');
  assert.equal(names['600'], undefined, 'nothing to say about a private birthday');
  // without pfp=1 the answer stays small
  const small = (await reader().call('GET', '/api/names?ids=500')).data.names;
  assert.equal(small['500'], undefined);

  // comments and friends
  await b.call('comment', { profile_id: 500, body: 'hello' });
  await a.call('comment', { profile_id: 600, body: 'hi too' });
  const onA = (await reader().call('GET', '/api/comments/500')).data.comments;
  assert.equal(onA[0].bday ?? null, null, 'the private birthday of the author is not sent');
  const onB = (await reader().call('GET', '/api/comments/600')).data.comments;
  assert.equal(onB[0].bday, '2001-03-24', 'the public birthday of the author is');
});

test('the unc medal exists by default (also in an old database), shows its own effect, and is not scanned by the bot', async () => {
  await person(500, { bio: 'a' });
  const defs = (await reader().call('GET', '/api/profile/500')).data.medal_defs;
  const unc = defs.find((d) => d.id === 'unc');
  assert.ok(unc, 'unc is a default medal');
  assert.equal(unc.name, 'Unc');
  assert.deepEqual(unc.levels, [20, 30, 40, 50]);
  assert.equal(unc.source, 'stat');
  assert.equal(unc.req, 'age_years');
  assert.equal(unc.effect, 'tiers');
  assert.equal(unc.icons.length, 1);
  assert.match(unc.icons[0], /9d9a16883bbd87f88f767a00c039bf40\.jpg$/);
  // an older medal keeps the tint
  assert.equal(defs.find((d) => d.id === 'oldge').effect, 'tint');

  // an old database (a medal table from before this version, without the new columns) is brought up to date by the first request
  const env2 = makeEnv({ ADMIN_SECRET: SECRET });
  env2.PROFILES_DB.raw.exec(`CREATE TABLE medal_defs (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, req TEXT NOT NULL,
    levels TEXT NOT NULL, icons TEXT NOT NULL, unit TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 100, built_in INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  env2.PROFILES_DB.raw.prepare("INSERT INTO medal_defs VALUES ('mine', 'Mine', 'once', 'search', 'user:x', '[1]', '[\"https://cdn.donmai.us/a.png\"]', '', '', 1, 5, 0, 1, 1)").run();
  const again = (await makeClient(env2).call('GET', '/api/profile/500')).data;
  const defs2 = again.medal_defs || [];
  assert.equal(defs2.find((d) => d.id === 'unc')?.effect, 'tiers', JSON.stringify(again).slice(0, 200));
  assert.equal(defs2.find((d) => d.id === 'mine')?.effect, 'tint', 'an older medal keeps the tint');
});

test('the admin can pick the look of a medal; it survives a backup', async () => {
  const ad = await admin();
  const list = (await ad.admin('GET', 'medals')).data.medals;
  const unc = list.find((m) => m.id === 'unc');
  assert.equal(unc.effect, 'tiers');
  const save = await ad.admin('PUT', 'medals/unc', { ...unc, effect: 'tint' });
  assert.equal(save.status, 200, JSON.stringify(save.data));
  assert.equal((await ad.admin('GET', 'medals')).data.medals.find((m) => m.id === 'unc').effect, 'tint');
  // a field that is not sent keeps the old value; junk becomes the default
  const { effect, ...rest } = unc;
  await ad.admin('PUT', 'medals/unc', { ...rest, id: 'unc' });
  assert.equal((await ad.admin('GET', 'medals')).data.medals.find((m) => m.id === 'unc').effect, 'tint');
  await ad.admin('PUT', 'medals/unc', { ...unc, effect: 'tiers' });
  const made = await ad.admin('PUT', 'medals/custom1', { id: 'custom1', name: 'Custom', kind: 'progress', source: 'stat', req: 'uploads', levels: [1, 2, 3, 4], icons: unc.icons, effect: 'sparkly' });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal((await ad.admin('GET', 'medals')).data.medals.find((m) => m.id === 'custom1').effect, 'tint');

  const backup = await buildBackup(env);
  const text = JSON.stringify(backup);
  assert.match(text, /"effect":"tiers"/);
  env.PROFILES_DB.raw.prepare("UPDATE medal_defs SET effect = 'tint' WHERE id = 'unc'").run();
  const res = await restoreBackup(env, JSON.parse(text), {});
  assert.ok(res && !res.error, JSON.stringify(res));
  assert.equal(env.PROFILES_DB.raw.prepare("SELECT effect FROM medal_defs WHERE id = 'unc'").get().effect, 'tiers');
});
