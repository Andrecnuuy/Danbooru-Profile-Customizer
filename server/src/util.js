// Small helpers shared by the Worker modules: responses, crypto, rate limiting.

export const now = () => Math.floor(Date.now() / 1000);

const enc = new TextEncoder();

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
  });
}

export function fail(status, error, message, extra = {}) {
  return json({ ok: false, error, message, ...extra }, status);
}

// The list sizes a newer script or page may ask for; anything else keeps the endpoint's own size.
export const PER_CHOICES = [20, 50, 100];
export const askedPer = (v, def) => (PER_CHOICES.includes(Number(v)) ? Number(v) : def);

// ---- CORS (public API only; the admin API is same-origin) ----
export const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400',
};

export function withCors(response) {
  const r = new Response(response.body, response);
  for (const [k, v] of Object.entries(CORS_HEADERS)) r.headers.set(k, v);
  return r;
}

// ---- Body parsing ----
export async function readJson(request, maxBytes = 65536) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > maxBytes) return { error: 'too_large' };
  let text;
  try {
    text = await request.text();
  } catch {
    return { error: 'bad_body' };
  }
  if (text.length > maxBytes) return { error: 'too_large' };
  try {
    const value = JSON.parse(text || '{}');
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return { error: 'bad_json' };
    return { value };
  } catch {
    return { error: 'bad_json' };
  }
}

export function toUserId(v) {
  const n = typeof v === 'string' && /^\d{1,12}$/.test(v.trim()) ? Number(v.trim()) : v;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// ---- Crypto ----
export function toHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

export async function sha256Hex(message) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(message)));
}

export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Alphabet without look-alike characters (no 0/o, 1/l/i).
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

/** 20 random characters (about 99 bits), shown as xxxxx-xxxxx-xxxxx-xxxxx. */
export function generatePasskey() {
  const bytes = new Uint8Array(20);
  // Rejection sampling keeps the distribution uniform.
  let out = '';
  while (out.length < 20) {
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (b < 248 && out.length < 20) out += ALPHABET[b % ALPHABET.length]; // 248 = 31 * 8
    }
  }
  return out.match(/.{5}/g).join('-');
}

/** Users may paste the passkey with spaces, different case or without dashes. */
export function normalizePasskey(input) {
  return String(input || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** What the admin's editor key looks like (script 1.8.0). Used to keep it out of saved text and to recognise it in the script. */
export const EDITOR_KEY_SHAPE = /dpce-[a-z2-9]{5}(?:-[a-z2-9]{5}){5}/i;

export function randomToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
}

// ---- Rate limiting (fixed window, stored in KEYS_DB) ----
/**
 * Counts one hit for `key`. Returns { ok, retryAfter }.
 * ok=false once more than `limit` hits happened inside `windowSec`.
 */
export async function rateLimit(db, key, limit, windowSec) {
  const t = now();
  await db
    .prepare(
      `INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN ? - window_start >= ? THEN 1 ELSE count + 1 END,
         window_start = CASE WHEN ? - window_start >= ? THEN ? ELSE window_start END`
    )
    .bind(key, t, t, windowSec, t, windowSec, t)
    .run();
  const row = await db.prepare('SELECT count, window_start FROM rate_limits WHERE key = ?').bind(key).first();
  const ok = row.count <= limit;
  return { ok, retryAfter: ok ? 0 : Math.max(1, row.window_start + windowSec - t) };
}

/** Looks at the counter without adding a hit. */
export async function rateLimitPeek(db, key, limit, windowSec) {
  const row = await db.prepare('SELECT count, window_start FROM rate_limits WHERE key = ?').bind(key).first();
  if (!row) return { ok: true, retryAfter: 0 };
  const t = now();
  if (t - row.window_start >= windowSec) return { ok: true, retryAfter: 0 };
  const ok = row.count < limit;
  return { ok, retryAfter: ok ? 0 : Math.max(1, row.window_start + windowSec - t) };
}

const memoryCounters = new WeakMap(); // env -> Map(key -> { count, start, windowSec }), oldest window first

/**
 * Like rateLimit, but counted in the Worker's memory: public reads must not use up D1's daily row writes.
 * The limit is approximate, because each Worker instance counts separately.
 */
export function rateLimitInMemory(env, key, limit, windowSec) {
  const t = now();
  if (!memoryCounters.has(env)) memoryCounters.set(env, new Map());
  const counters = memoryCounters.get(env);
  let entry = counters.get(key);
  if (!entry || t - entry.start >= windowSec) {
    counters.delete(key);
    // Drop the expired counters, and the oldest ones when there are too many.
    for (const [k, e] of counters) {
      if (t - e.start < e.windowSec && counters.size < 10000) break;
      counters.delete(k);
    }
    entry = { count: 0, start: t, windowSec };
    counters.set(key, entry);
  }
  entry.count += 1;
  const ok = entry.count <= limit;
  return { ok, retryAfter: ok ? 0 : Math.max(1, entry.start + windowSec - t) };
}

export function tooMany(retryAfter) {
  return json(
    { ok: false, error: 'rate_limited', message: `Too many requests. Try again in ${retryAfter} seconds.`, retry_after: retryAfter },
    429,
    { 'retry-after': String(retryAfter) }
  );
}

/** Opportunistic cleanup so the tables stay small without cron triggers. */
export async function maybeCleanup(db) {
  if (Math.random() > 0.02) return;
  const t = now();
  await db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(t - 86400).run();
  await db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').bind(t).run();
}
