// 2.7.0: the numbers the owner can change on the /database site ("Rules"): rank cutoffs, vote scores and lengths, limits.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackup, restoreBackup } from '../src/backup.js';
import { getRules, judge } from '../src/tagrules.js';
import { SITE_DEFAULTS, getSiteRules } from '../src/siterules.js';
import { MockDanbooru, SRC, URLS, makeClient, makeEnv } from './helpers.mjs';

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.install();
});

const sql = (q, ...a) => env.PROFILES_DB.raw.prepare(q).run(...a);
const rows = (q, ...a) => env.PROFILES_DB.raw.prepare(q).all(...a).map((r) => ({ ...r }));
const ICON = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';

async function admin() {
  const ad = makeClient(env);
  await ad.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
  const r = await ad.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return ad;
}
const save = (ad, values) => ad.admin('PUT', 'rules', { values });

async function login(id, name = 'user' + id) {
  if (!danbooru.users.has(id)) danbooru.add(id, name, 20, 'Member');
  const c = makeClient(env);
  const r = await c.call('POST', '/api/passkey/request', { user_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const passkey = danbooru.lastPasskey();
  return { id, call: (path, body = {}) => c.call('POST', path, { user_id: id, user_name: name, passkey, ...body }) };
}
const claim = (u, body = {}) => u.call('/api/tag-badge/claim', { tag: 'blue_archive', category: 'copyright', count: 1340, total: 100000, rank: 8, uploaders: 100, tier: 'top10', name: 'Blue Archive', icon: ICON, ...body });

test('the admin reads the numbers, saves only what differs, and nonsense is refused', async () => {
  const ad = await admin();
  let r = await ad.admin('GET', 'rules');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.values, { ...SITE_DEFAULTS });
  assert.equal(SITE_DEFAULTS.rank4_pct, 1);
  assert.equal(SITE_DEFAULTS.rank5_pct, 5);
  assert.equal(SITE_DEFAULTS.suggest_need, 10);
  assert.equal(SITE_DEFAULTS.suggest_days, 7);
  assert.ok(r.data.groups.every((g) => g.title && g.rules.every((x) => x.label && x.def >= x.min && x.def <= x.max)));

  r = await save(ad, { ...SITE_DEFAULTS, rank4_pct: 3, rank5_pct: 10, suggest_need: 4 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const stored = env.KEYS_DB.raw.prepare("SELECT value FROM settings WHERE key = 'site_rules'").get().value;
  assert.deepEqual(JSON.parse(stored), { rank4_pct: 3, rank5_pct: 10, suggest_need: 4 });

  for (const bad of [{ suggest_need: 0 }, { suggest_days: 1.5 }, { rank4_pct: 2.25 }, { rank5_pct: 3 }, { emoji_per_person: null }, { bur_days: 'x', tie_days: -1 }]) {
    r = await save(ad, bad);
    assert.equal(r.status, 422, JSON.stringify(bad));
  }
  assert.equal((await getSiteRules(env)).suggest_need, 4, 'a refused save changes nothing');
  assert.equal((await save(ad, { rank4_pct: 2.5 })).status, 200);

  const nobody = await makeClient(env).admin('GET', 'rules');
  assert.equal(nobody.status, 401);
});

test('the 4th and 5th rank follow the cutoffs, for the judge and for a claim', async () => {
  const before = await getRules(env);
  assert.equal(judge(before, 'copyright', { count: 1340, total: 10_000_000, rank: 8, uploaders: 1000 }).tier, 'top10');
  assert.equal(judge(before, 'copyright', { count: 1340, total: 10_000_000, rank: 25, uploaders: 1000 }).tier, 'top5pct');
  assert.equal(judge(before, 'copyright', { count: 1340, total: 10_000_000, rank: 80, uploaders: 1000, uploadersMax: 1000 }).tier, null);

  const a = await login(500);
  let r = await claim(a, { rank: 80, uploaders: 1000, tier: 'top5pct' });
  assert.equal(r.status, 422);

  const ad = await admin();
  assert.equal((await save(ad, { rank4_pct: 3, rank5_pct: 10 })).status, 200);
  const rules = await getRules(env);
  assert.equal(judge(rules, 'copyright', { count: 1340, total: 10_000_000, rank: 25, uploaders: 1000 }).tier, 'top1pct', 'place 25 of 1000 is inside the top 3%');
  assert.equal(judge(rules, 'copyright', { count: 1340, total: 10_000_000, rank: 80, uploaders: 1000 }).tier, 'top5pct', 'place 80 is inside the top 10%');
  assert.equal(judge(rules, 'copyright', { count: 1340, total: 10_000_000, rank: 101, uploaders: 1000, uploadersMax: 1000 }).tier, null);
  assert.equal(judge(rules, 'copyright', { count: 1340, total: 10_000_000, outside: true, uploaders: 100 }).exact, false, 'with a wider 5th rank, not being in the report proves nothing');

  r = await claim(a, { rank: 80, uploaders: 1000, tier: 'top5pct' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.holder.tier, 'top5pct');
  // an older script still calls place 25 of 1000 the 5th rank
  r = await claim(a, { rank: 25, uploaders: 1000, tier: 'top5pct' });
  assert.equal(r.data.holder.tier, 'top1pct');

  const tr = (await makeClient(env).call('GET', '/api/tag-rules')).data;
  assert.deepEqual(tr.ranks, { pct4: 3, pct5: 10 });
});

test('an older script cannot drop a badge that only the wider 5th rank grants', async () => {
  const ad = await admin();
  assert.equal((await save(ad, { rank5_pct: 10 })).status, 200);
  const a = await login(500);
  assert.equal((await claim(a, { rank: 80, uploaders: 1000, tier: 'top5pct' })).status, 200);
  let r = await a.call('/api/tag-badge/release', { tag: 'blue_archive' });
  assert.deepEqual([r.data.ok, r.data.released, r.data.kept], [true, false, true]);
  assert.equal(rows('SELECT COUNT(*) AS n FROM tag_holders')[0].n, 1);
  r = await a.call('/api/tag-badge/release', { tag: 'blue_archive', rules: 2 });
  assert.equal(r.data.released, true, 'a script that knows the rules is believed');
});

test('the honorary share, the badge vote numbers and the emoji slots can be changed', async () => {
  const ad = await admin();
  assert.equal((await save(ad, { honorary_pct: 20, exclude_need: 4, exclude_days: 2, restore_need: 6, restore_days: 5, badge_need: 7, badge_high_need: 8, badge_high_from: 50000, badge_days: 9, big_from: 30000, emoji_per_person: 2 })).status, 200);
  const rules = await getRules(env);
  assert.equal(judge(rules, 'character', { count: 90, total: 400 }).honorary, true, '90 of 400 is more than 20%');

  const tr = (await makeClient(env).call('GET', '/api/tag-rules')).data;
  assert.equal(tr.honorary_percent, 20);
  assert.equal(tr.min_score, 4);
  assert.deepEqual(tr.admin_restore, { need: 6, days: 5 });
  assert.deepEqual([tr.badge_rules.mid, tr.badge_rules.high, tr.badge_rules.high_from, tr.badge_rules.days, tr.badge_rules.free_below], [7, 8, 50000, 9, 30000]);
  assert.equal((await makeClient(env).call('GET', '/api/emojis')).data.max, 2);

  const a = await login(500);
  assert.equal((await claim(a)).status, 200);
  const r = await a.call('/api/bur/request', { kind: 'exclude', tag: 'blue_archive' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const q = rows('SELECT created_at, ends_at, need FROM bur_requests WHERE id = ?', r.data.request.id)[0];
  assert.deepEqual([q.ends_at - q.created_at, q.need], [2 * 86400, 4]);
});

test('profile update requests use the score and length in force', async () => {
  const ad = await admin();
  assert.equal((await save(ad, { suggest_need: 2, suggest_days: 1, suggest_per_author: 1 })).status, 200);
  const author = await login(600);
  const suggest = (target) => author.call('/api/suggest/create', { target_id: target, target_name: 'plain member', profile: { bio: 'hey' }, reason: 'why not' });
  danbooru.add(700, 'quiet', 20, 'Member');
  let r = await suggest(500);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.need, 2);
  const s = rows('SELECT created_at, ends_at FROM profile_suggestions WHERE id = ?', r.data.id)[0];
  assert.equal(s.ends_at - s.created_at, 86400);
  assert.equal((await suggest(700)).data.error, 'too_many_yours');

  for (const id of [2000, 2001]) assert.equal((await (await login(id)).call('/api/suggest/vote', { id: r.data.id, vote: 'up' })).status, 200);
  const list = (await makeClient(env).call('GET', '/api/suggest?target=500')).data;
  assert.equal(list.need, 2);
  assert.equal(list.days, 1);
  sql('UPDATE profile_suggestions SET ends_at = 1 WHERE id = ?', r.data.id);
  await makeClient(env).call('GET', '/api/suggest');
  assert.equal(rows('SELECT status FROM profile_suggestions WHERE id = ?', r.data.id)[0].status, 'applied', 'a score of 2 is enough now');
});

test('a backup carries the changed numbers, and one without them leaves them alone', async () => {
  const plain = await buildBackup(env);
  assert.equal('rule_settings' in plain, false);
  const ad = await admin();
  assert.equal((await save(ad, { suggest_need: 3 })).status, 200);
  const full = await buildBackup(env);
  assert.deepEqual(Object.keys(full.rule_settings), ['site_rules']);
  assert.equal((await save(ad, { suggest_need: 8 })).status, 200);
  await restoreBackup(env, plain, { replace: false });
  assert.equal((await getSiteRules(env)).suggest_need, 8);
  await restoreBackup(env, full, { replace: false });
  assert.equal((await getSiteRules(env)).suggest_need, 3);
});
