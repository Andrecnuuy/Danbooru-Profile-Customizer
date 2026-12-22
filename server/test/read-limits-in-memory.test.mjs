// The limits on public reading are counted in the Worker's memory, so that reading never writes to the database. All other limits stay in D1.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rateLimitInMemory } from '../src/util.js';
import { MockDanbooru, makeClient, makeEnv } from './helpers.mjs';

// Routes in the same group share one counter per address.
const GROUPS = {
  read: {
    limit: 600,
    cheapest: '/api/tag-census',
    paths: [
      '/api/profile/500', '/api/tag-badges', '/api/tag-rules', '/api/bur', '/api/bur/count', '/api/bur/1/voters', '/api/medals', '/api/medals/uploads/holders',
      '/api/tag-census', '/api/tag-census/list', '/api/tag-census/solo', '/api/tag-progress/500', '/api/tag-candidates/500',
      '/api/friends/500', '/api/comments/500', '/api/comment-feed',
    ],
  },
  status: { limit: 120, cheapest: '/api/status', paths: ['/api/status'] },
  names: { limit: 240, cheapest: '/api/names', paths: ['/api/names?ids=500'] },
  assetread: { limit: 600, cheapest: '/api/assets', paths: ['/api/assets?ids=77', '/api/asset/77/history'] },
};

let env, danbooru;
beforeEach(() => {
  env = makeEnv();
  danbooru = new MockDanbooru();
  danbooru.install();
});

const limitKeys = () => env.KEYS_DB.raw.prepare('SELECT key FROM rate_limits ORDER BY key').all().map((r) => r.key);

async function useUp(client, { limit, cheapest }) {
  for (let i = 0; i < limit; i += 1) assert.notEqual((await client.call('GET', cheapest)).status, 429, `request ${i + 1} of ${limit}`);
}

for (const [name, group] of Object.entries(GROUPS)) {
  for (const path of group.paths) {
    test(`reading ${path} again and again adds no rows to rate_limits`, async () => {
      const c = makeClient(env);
      for (let i = 0; i < 3; i += 1) assert.ok([200, 404].includes((await c.call('GET', path)).status));
      assert.deepEqual(limitKeys(), []);
    });
  }

  test(`${name}: an address gets a 429 past ${group.limit} a minute, another address does not, and the limit resets after the minute`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
    const busy = makeClient(env);
    const other = makeClient(env);
    await useUp(busy, group);
    t.mock.timers.tick(59_000);
    for (const path of group.paths) {
      const r = await busy.call('GET', path);
      assert.equal(r.status, 429, path);
      assert.equal(r.res.headers.get('retry-after'), '1', path);
      assert.deepEqual(r.data, { ok: false, error: 'rate_limited', message: 'Too many requests. Try again in 1 seconds.', retry_after: 1 }, path);
      assert.notEqual((await other.call('GET', path)).status, 429, path);
    }
    t.mock.timers.tick(1000);
    await useUp(busy, group);
    assert.equal((await busy.call('GET', group.cheapest)).status, 429, 'the new minute has the same limit');
  });
}

test('two environments count separately, also for the same address', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const c = makeClient(env);
  await useUp(c, GROUPS.status);
  assert.equal((await c.call('GET', '/api/status')).status, 429);
  const elsewhere = makeClient(makeEnv());
  elsewhere.ip = c.ip;
  assert.equal((await elsewhere.call('GET', '/api/status')).status, 200);
});

test('a flood of addresses pushes out the oldest counters instead of growing without limit', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const hit = (ip) => rateLimitInMemory(env, `read:ip:${ip}`, 1, 60).ok;
  assert.equal(hit('oldest'), true);
  assert.equal(hit('oldest'), false);
  for (let i = 0; i < 20_000; i += 1) hit(`flood-${i}`);
  assert.equal(hit('flood-19999'), false, 'recent addresses are still counted');
  assert.equal(hit('oldest'), true, 'the oldest counter was dropped');
});

test('passkey requests, asset saves and the deep health probe still count in D1, also across Worker instances', async () => {
  const c = makeClient(env);
  assert.equal((await c.call('POST', '/api/passkey/request', { user_id: 500 })).status, 200);
  const saved = await c.call('POST', '/api/asset', { user_id: 500, passkey: danbooru.lastPasskey(), asset_id: 77, md5: 'abcdef0123456789abcdef0123456789', rating: 'g', tags: 'solo' });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  for (let i = 0; i < 10; i += 1) assert.equal((await c.call('GET', '/api/health?deep=1')).status, 200);
  assert.deepEqual(limitKeys(), [`assetwrite:ip:${c.ip}`, 'assetwrite:uid:500', 'pk:global', `pk:ip:${c.ip}`, 'pk:uid:500', `probe:ip:${c.ip}`]);

  const otherInstance = makeClient({ ...env });
  otherInstance.ip = c.ip;
  assert.equal((await otherInstance.call('GET', '/api/health?deep=1')).status, 429);
});

test('failed logins and the image proxy of the /database site still count in D1', async () => {
  const secret = 'correct-horse-battery-staple-0123456789';
  env = makeEnv({ VERIFY_MODE: 'manual', ADMIN_SECRET: secret });
  const c = makeClient(env);
  assert.notEqual((await c.admin('POST', 'login', { username: 'The_Chaplain', passkey: 'wrong' })).status, 200);
  assert.equal((await c.admin('POST', 'login', { username: 'The_Chaplain', passkey: secret })).status, 200);
  assert.equal((await c.admin('GET', 'img?u=junk')).status, 400);
  assert.deepEqual(limitKeys(), [`adminfail:ip:${c.ip}`, `imgproxy:ip:${c.ip}`]);
});
