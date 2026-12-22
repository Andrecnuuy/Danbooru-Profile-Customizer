// A restore that fails partway: each database either gets the whole backup or stays exactly as it was.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, restoreBackup } from '../src/backup.js';
import { ensureSchema } from '../src/schema.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

const ADMIN = 1371593;
const HASH = { old: 'a'.repeat(64), backup: 'b'.repeat(64), admin: 'c'.repeat(64) };

let env;
beforeEach(async () => {
  env = makeEnv();
  await ensureSchema(env);
  env.PROFILES_DB.raw.exec(`
    INSERT INTO profiles (user_id, data, version, created_at, updated_at) VALUES (1, '{"bio":"old"}', 3, 1, 1), (9000, '{"bio":"only here"}', 1, 1, 1);
    INSERT INTO profile_temp VALUES (9000, 1);
    INSERT INTO friends VALUES (1, 9000, 'one', 'other', 1);
    INSERT INTO tag_badges (tag, category, name, icon, created_at, updated_at) VALUES ('old_tag', 'general', 'Old', 'x', 1, 1);
    INSERT INTO assets (asset_id, md5, rating, tags, created_at, updated_at) VALUES (5, '${'0'.repeat(32)}', 'g', 'old', 1, 1);
  `);
  env.KEYS_DB.raw.exec(`
    INSERT INTO passkeys VALUES (1, '${HASH.old}', 1, NULL), (9000, '${HASH.old}', 1, NULL), (${ADMIN}, '${HASH.admin}', 1, NULL);
    INSERT INTO grants (user_id, media, updated_at) VALUES (9000, 1, 1);
  `);
});

/** 100 people (so well over 40 statements), with a row in the last table of each database. */
function makeBackup() {
  const ids = Array.from({ length: 100 }, (_, i) => i + 1);
  return {
    format: 'dpc-backup',
    version: 1,
    created_at: 1,
    profiles: ids.map((id) => ({ user_id: id, data: JSON.stringify({ bio: 'backup ' + id }), version: 1, created_at: 1, updated_at: 1 })),
    passkeys: [...ids, ADMIN].map((id) => ({ user_id: id, passkey_hash: HASH.backup, created_at: 1, last_used_at: null })),
    grants: [{ user_id: 2, media: 1, source: 'admin', updated_at: 1 }],
    requests: [{ user_id: 3, status: 'pending', requested_at: 1 }],
    assets: [],
    medal_defs: [],
    tag_badges: [],
    friends: [{ a_id: 1, b_id: 2, created_at: 1 }],
    profile_limits: [{ user_id: 4, until: 99, created_at: 1 }],
  };
}

const rows = (db, sql) => db.raw.prepare(sql).all().map((r) => ({ ...r }));
const dump = (db) =>
  Object.fromEntries(rows(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map(({ name }) => [name, rows(db, `SELECT * FROM "${name}"`)]));

/** Every insert into the table fails until the returned function is called. */
function breakTable(db, table) {
  db.raw.exec(`CREATE TRIGGER broken BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'disk on fire'); END`);
  return () => db.raw.exec('DROP TRIGGER broken');
}

function assertRestored(mode) {
  const profiles = rows(env.PROFILES_DB, 'SELECT user_id, data FROM profiles ORDER BY user_id');
  assert.equal(profiles.length, mode === 'replace' ? 100 : 101);
  assert.equal(profiles[0].data, '{"bio":"backup 1"}');
  assert.equal(profiles.some((p) => p.user_id === 9000), mode === 'merge');
  assert.equal(rows(env.PROFILES_DB, 'SELECT * FROM profile_limits').length, 1);
  assert.ok(rows(env.PROFILES_DB, 'SELECT * FROM medal_defs WHERE built_in = 1').length > 0);
  const keys = new Map(rows(env.KEYS_DB, 'SELECT user_id, passkey_hash FROM passkeys').map((k) => [k.user_id, k.passkey_hash]));
  assert.equal(keys.size, mode === 'replace' ? 101 : 102);
  assert.equal(keys.get(1), HASH.backup);
  assert.equal(keys.get(ADMIN), HASH.admin);
  assert.equal(rows(env.KEYS_DB, 'SELECT * FROM passkey_requests').length, 1);
}

for (const mode of ['replace', 'merge']) {
  // profiles is the first table that is filled, profile_limits the last one.
  for (const table of ['profiles', 'profile_limits']) {
    test(`${mode}: a failure in ${table} leaves both databases as they were, and a retry works`, async () => {
      const before = [dump(env.PROFILES_DB), dump(env.KEYS_DB)];
      const repair = breakTable(env.PROFILES_DB, table);
      await assert.rejects(restoreBackup(env, makeBackup(), mode), /disk on fire/);
      assert.deepEqual([dump(env.PROFILES_DB), dump(env.KEYS_DB)], before);

      repair();
      await restoreBackup(env, makeBackup(), mode);
      assertRestored(mode);
      assert.equal(rows(env.PROFILES_DB, "SELECT * FROM history WHERE action = 'restore'").length, 100);
    });
  }

  test(`${mode}: a failure in the passkey database leaves it as it was, says what is missing, and a retry works`, async () => {
    const before = dump(env.KEYS_DB);
    const repair = breakTable(env.KEYS_DB, 'passkey_requests');
    await assert.rejects(restoreBackup(env, makeBackup(), mode), /^PartialRestoreError: Only part of the backup was restored.*not restored: passkeys.*disk on fire/i);
    assert.deepEqual(dump(env.KEYS_DB), before);
    assert.equal(rows(env.PROFILES_DB, 'SELECT * FROM profile_limits').length, 1, 'the profile database is complete');

    repair();
    const profilesAfterFirst = rows(env.PROFILES_DB, 'SELECT * FROM profiles');
    await restoreBackup(env, makeBackup(), mode);
    assertRestored(mode);
    assert.deepEqual(rows(env.PROFILES_DB, 'SELECT * FROM profiles'), profilesAfterFirst);
    const first = rows(env.PROFILES_DB, "SELECT before_data FROM history WHERE user_id = 1 AND action = 'restore' ORDER BY id")[0];
    assert.equal(first.before_data, '{"bio":"old"}', 'the profile from before the restore is still in the history');
  });
}

test('an old backup without the newer tables leaves them alone', async () => {
  const { format, version, created_at, profiles, passkeys } = makeBackup();
  await restoreBackup(env, { format, version, created_at, profiles, passkeys }, 'replace');
  assert.equal(rows(env.PROFILES_DB, 'SELECT * FROM friends').length, 1);
  assert.equal(rows(env.PROFILES_DB, 'SELECT * FROM tag_badges').length, 1);
  assert.equal(rows(env.PROFILES_DB, 'SELECT * FROM assets').length, 1);
  assert.equal(rows(env.KEYS_DB, 'SELECT * FROM grants').length, 1);
});

test('merging a backup with nothing in it changes nothing (D1 refuses an empty batch)', async () => {
  for (const db of [env.PROFILES_DB, env.KEYS_DB]) {
    const batch = db.batch;
    db.batch = async (list) => {
      if (!list.length) throw new Error('D1_ERROR: No SQL statements detected.');
      return batch(list);
    };
  }
  env.KEYS_DB.raw.exec('DELETE FROM passkeys');
  const before = [dump(env.PROFILES_DB), dump(env.KEYS_DB)];
  await restoreBackup(env, { format: 'dpc-backup', version: 1, created_at: 1, profiles: [], passkeys: [] }, 'merge');
  assert.deepEqual([dump(env.PROFILES_DB), dump(env.KEYS_DB)], before);
});

test('restoring a full backup of the live data gives the same data back', async () => {
  const before = await buildBackup(env);
  await restoreBackup(env, JSON.parse(JSON.stringify(before)), 'replace');
  const after = await buildBackup(env);
  // A restore stamps the temporary marks with its own time.
  const comparable = (b) => ({ ...b, created_at: 0, profile_temp: b.profile_temp.map((r) => r.user_id) });
  assert.deepEqual(comparable(after), comparable(before));
});

async function admin() {
  const danbooru = new MockDanbooru();
  danbooru.install();
  env.KEYS_DB.raw.exec(`DELETE FROM passkeys WHERE user_id = ${ADMIN}`); // a passkey is only sent to somebody who has none
  const c = makeClient(env);
  await c.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await c.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return c;
}

test('the admin page is told what was and was not restored', async () => {
  const c = await admin();
  const restore = () => c.admin('POST', 'restore', { text: JSON.stringify(makeBackup()), mode: 'replace' });

  const repairProfiles = breakTable(env.PROFILES_DB, 'friends');
  const nothing = await restore();
  repairProfiles();
  assert.equal(nothing.status, 500);
  assert.equal(nothing.data.error, 'restore_failed');
  assert.match(nothing.data.message, /^Nothing was restored.*disk on fire/);

  const repairKeys = breakTable(env.KEYS_DB, 'grants');
  const partial = await restore();
  repairKeys();
  assert.equal(partial.status, 500);
  assert.equal(partial.data.error, 'restore_failed');
  assert.match(partial.data.message, /^Only part of the backup was restored.*not restored: passkeys.*run the same restore again.*disk on fire/i);

  const done = await restore();
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.profiles, 100);
});

test('a failed read stops the restore before anything changes, and says so', async () => {
  const c = await admin();
  const before = [dump(env.PROFILES_DB), dump(env.KEYS_DB)];
  const { prepare } = env.PROFILES_DB;
  env.PROFILES_DB.prepare = (sql) => {
    if (sql === 'SELECT user_id, data FROM profiles') throw new Error('read timed out');
    return prepare(sql);
  };
  const r = await c.admin('POST', 'restore', { text: JSON.stringify(makeBackup()), mode: 'replace' });
  assert.equal(r.status, 500);
  assert.match(r.data.message, /^Nothing was restored.*read timed out/);
  assert.deepEqual([dump(env.PROFILES_DB), dump(env.KEYS_DB)], before);
});
