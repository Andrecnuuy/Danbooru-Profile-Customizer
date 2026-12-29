// Test helpers: a D1-compatible wrapper around node:sqlite, and a mocked Danbooru.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../src/index.js';

const dir = new URL('../', import.meta.url);

export function createD1(schemaFile) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL(schemaFile, dir), 'utf8'));
  const stmt = (sql, args = []) => ({
    sql,
    args,
    bind: (...a) => stmt(sql, a),
    async first() {
      const r = db.prepare(sql).get(...args);
      return r ? { ...r } : null;
    },
    async all() {
      return { success: true, results: db.prepare(sql).all(...args).map((r) => ({ ...r })) };
    },
    async run() {
      const r = db.prepare(sql).run(...args);
      return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    },
  });
  let batches = Promise.resolve();
  return {
    prepare: (sql) => stmt(sql),
    batch(list) {
      // D1 runs one batch at a time, so two that are sent together do not end up in one transaction here either.
      const run = batches.then(async () => {
        db.exec('BEGIN');
        try {
          const out = [];
          for (const s of list) out.push(await s.run());
          db.exec('COMMIT');
          return out;
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      });
      batches = run.catch(() => {});
      return run;
    },
    raw: db,
  };
}

/** A fake Danbooru: users, dmail sending, with switches for failure modes. */
export class MockDanbooru {
  constructor() {
    this.users = new Map();
    this.posts = new Map();
    this.dmails = [];
    this.failDmail = null; // e.g. 429
    this.down = false;
    this.challenge = null; // 'always' | 'unless-api-key-in-url': answer like Cloudflare's "Just a moment" page
    this.lookupStatus = null; // e.g. 429 or 500: every user lookup answers with this status
    this.dmailPermission = true; // false: the API key may not create dmails (403 in JSON)
    this.calls = [];
    this.add(1371593, 'andrecnuuy', 35, 'Contributor');
    this.add(1686207, 'Jesus_of_Nazareth', 20, 'Member');
    this.add(500, 'plain_member', 20, 'Member');
    this.add(600, 'big_contributor', 35, 'Contributor');
  }
  add(id, name, level, level_string) {
    this.users.set(id, { id, name, level, level_string, is_banned: false });
  }
  install() {
    const self = this;
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      self.calls.push({ url: url.toString(), method: init.method || 'GET', ua: (init.headers || {})['user-agent'] || '', auth: !!(init.headers || {}).authorization || url.searchParams.has('api_key'), body: String(init.body || '') });
      if (self.down) throw new TypeError('network down');
      if (self.challenge === 'always' || (self.challenge === 'unless-api-key-in-url' && !url.searchParams.get('api_key'))) {
        return new Response('<!DOCTYPE html><title>Just a moment...</title>', { status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } });
      }
      const j = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
      let m;
      if (self.lookupStatus && url.pathname.startsWith('/users')) return j({ success: false, message: 'status ' + self.lookupStatus }, self.lookupStatus);
      if ((m = /^\/users\/(\d+)\.json$/.exec(url.pathname))) {
        const u = self.users.get(Number(m[1]));
        return u ? j(u) : j({ success: false }, 404);
      }
      if ((m = /^\/posts\/(\d+)\.json$/.exec(url.pathname)) && self.posts.has(Number(m[1]))) return j(self.posts.get(Number(m[1])));
      if (url.pathname === '/posts.json' && /^id:[\d,]+/.test(url.searchParams.get('tags') || '')) {
        const ids = url.searchParams.get('tags').split(' ')[0].slice(3).split(',').map(Number);
        return j(ids.map((id) => self.posts.get(id)).filter(Boolean));
      }
      if (url.pathname === '/users.json') {
        const name = (url.searchParams.get('search[name_matches]') || '').toLowerCase();
        return j([...self.users.values()].filter((u) => u.name.toLowerCase() === name));
      }
      if (url.pathname === '/dmails.json' && init.method === 'POST') {
        const auth = init.headers.authorization || '';
        const expected = 'Basic ' + btoa('Jesus_of_Nazareth:secret-key');
        const viaUrl = url.searchParams.get('login') === 'Jesus_of_Nazareth' && url.searchParams.get('api_key') === 'secret-key';
        if (auth !== expected && !viaUrl) return j({ success: false, message: 'bad auth' }, 401);
        if (!self.dmailPermission) return j({ success: false, message: 'This API key is not allowed to do that' }, 403);
        if (self.failDmail) return j({ success: false, message: 'nope' }, self.failDmail);
        const form = new URLSearchParams(init.body);
        if (!self.users.has(Number(form.get('dmail[to_id]')))) return j({ success: false, errors: { to: ['must exist'] } }, 422);
        const dmail = { to_id: Number(form.get('dmail[to_id]')), title: form.get('dmail[title]'), body: form.get('dmail[body]') };
        self.dmails.push(dmail);
        return j({ id: self.dmails.length, ...dmail }, 201);
      }
      return j({ success: false }, 404);
    };
  }
  lastPasskey() {
    const d = this.dmails[this.dmails.length - 1];
    const m = /passkey ([a-z0-9]{5}(?:-[a-z0-9]{5}){3}),/.exec(d.body);
    return m && m[1];
  }
}

export function makeEnv(extra = {}) {
  return {
    KEYS_DB: createD1('schema-keys.sql'),
    PROFILES_DB: createD1('schema-profiles.sql'),
    VERIFY_MODE: 'bot', // the original tests cover the dmail-bot flow; manual mode has its own tests
    ADMIN_USER_ID: '1371593',
    BOT_USER_ID: '1686207',
    BOT_USERNAME: 'Jesus_of_Nazareth',
    BOT_API_KEY: 'secret-key',
    PASSKEY_PEPPER: 'test-pepper',
    DANBOORU_BASE: 'https://danbooru.test',
    MIN_MEDIA_LEVEL: '35',
    ...extra,
  };
}

let ipCounter = 0;
export function makeClient(env) {
  const ip = `10.0.0.${++ipCounter}`;
  const client = {
    ip,
    cookie: '',
    async call(method, path, body, headers = {}) {
      const h = { 'cf-connecting-ip': client.ip, ...headers };
      if (body !== undefined) h['content-type'] = 'application/json';
      if (client.cookie) h.cookie = client.cookie;
      const req = new Request('https://worker.test' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
      const res = await worker.fetch(req, env, { waitUntil() {} });
      const set = res.headers.get('set-cookie');
      if (set) client.cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
      let data = null;
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('json')) data = await res.clone().json();
      return { status: res.status, data, res };
    },
    admin(method, path, body) {
      return client.call(method, '/database/api/' + path, body, { 'x-dpc-admin': '1' });
    },
  };
  return client;
}

// Since script 1.5.0 every new picture needs the post it comes from next to its direct link.
export const SRC = { pfp: 'post:101', gif: 'post:102', banner: 'post:103', mp4: 'post:104' };

export const URLS = {
  pfp: 'https://cdn.donmai.us/original/ab/cd/abcdef0123456789abcdef0123456789.png',
  pfpPretty: 'https://cdn.donmai.us/original/ab/cd/__rem_re_zero_drawn_by_artist__abcdef0123456789abcdef0123456789.jpg',
  gif: 'https://cdn.donmai.us/original/12/34/1234567890abcdef1234567890abcdef.gif',
  banner: 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.jpg',
  mp4: 'https://cdn.donmai.us/original/11/22/112233445566778899aabbccddeeff00.mp4',
};
