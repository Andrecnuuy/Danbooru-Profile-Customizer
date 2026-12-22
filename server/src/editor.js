// The hidden editor entrance (script 1.8.0).
//
//   * The admin makes an "editor key" on the /database site (only its hash is stored; refreshing it logs every editor session out).
//   * He types the key into the bio box of his own editor and presses "Preview bio". The script only sends text that has the shape of the key.
//   * If the server accepts it, the script gets a session token (the key itself is never kept). With a valid token the script shows an
//     "Edit this profile" button on other people's profiles, and the editor saves through the endpoints below.
//   * A profile made this way for somebody who has not registered is a temporary profile (table profile_temp): only the admin edits it,
//     and the person's own first save replaces it.
// All calls are POST with the token in the JSON body, like the other API calls of the script.

import { getSetting, setSetting } from './grants.js';
import { levelFor } from './auth.js';
import { cleanName } from './manual.js';
import { getProfileRow, isTemp, publicView, saveProfile } from './store.js';
import { validateProfile } from './validate.js';
import { EDITOR_KEY_SHAPE, fail, hmacHex, json, now, randomToken, rateLimit, rateLimitPeek, sha256Hex, timingSafeEqual, toUserId, tooMany } from './util.js';

export const EDITOR = { sessionSeconds: 30 * 24 * 3600, touchSeconds: 300 };

const KEY_EXACT = new RegExp('^' + EDITOR_KEY_SHAPE.source + '$', 'i');
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

/** dpce-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx: 30 random characters (about 148 bits) behind a fixed prefix the script recognises. */
export function generateEditorKey() {
  const bytes = new Uint8Array(40);
  let out = '';
  while (out.length < 30) {
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (b < 248 && out.length < 30) out += ALPHABET[b % ALPHABET.length]; // 248 = 31 * 8: no bias
    }
  }
  return 'dpce-' + out.match(/.{5}/g).join('-');
}

const normalizeKey = (key) => String(key || '').trim().toLowerCase();

async function keyHash(env, key) {
  return hmacHex(env.PASSKEY_PEPPER || '', 'editorkey:' + normalizeKey(key));
}

async function keyState(env) {
  return {
    hash: (await getSetting(env, 'editor_key_hash', '')) || '',
    gen: Number(await getSetting(env, 'editor_key_gen', '0')) || 0,
    at: Number(await getSetting(env, 'editor_key_at', '0')) || null,
  };
}

// ---------------------------------------------------------------- admin (called from admin.js, admin session already checked)

export async function adminKeyStatus(env) {
  const k = await keyState(env);
  const s = await env.KEYS_DB.prepare('SELECT COUNT(*) AS n, MAX(last_used_at) AS last FROM editor_sessions WHERE gen = ? AND expires_at > ?').bind(k.gen, now()).first();
  return json({ ok: true, exists: !!k.hash, generation: k.gen, created_at: k.hash ? k.at : null, sessions: s ? s.n : 0, last_used_at: s ? s.last || null : null });
}

/** action "refresh": a new key (the first one, or a replacement: every editor session ends). Action "off": the entrance is closed. */
export async function adminKeyChange(env, action) {
  const k = await keyState(env);
  const t = now();
  if (action === 'off') {
    await setSetting(env, 'editor_key_hash', '');
    await setSetting(env, 'editor_key_gen', k.gen + 1);
    await env.KEYS_DB.prepare('DELETE FROM editor_sessions').run();
    return json({ ok: true, exists: false, generation: k.gen + 1 });
  }
  if (!env.PASSKEY_PEPPER) return fail(500, 'not_configured', 'The server is missing its PASSKEY_PEPPER secret.');
  const key = generateEditorKey();
  await setSetting(env, 'editor_key_hash', await keyHash(env, key));
  await setSetting(env, 'editor_key_gen', k.gen + 1);
  await setSetting(env, 'editor_key_at', t);
  await env.KEYS_DB.prepare('DELETE FROM editor_sessions').run();
  // The key is shown once, here. Only its hash stays on the server.
  return json({ ok: true, exists: true, key, generation: k.gen + 1, created_at: t });
}

export async function editorHousekeeping(env) {
  await env.KEYS_DB.prepare('DELETE FROM editor_sessions WHERE expires_at < ?').bind(now()).run();
}

// ---------------------------------------------------------------- public: enter, check

/** The key is checked here. Failures are counted per address and for the whole server, so guessing is hopeless. */
export async function editorEnter(env, ip, body) {
  const ipKey = `editorfail:ip:${ip}`;
  const peek = await rateLimitPeek(env.KEYS_DB, ipKey, 8, 900);
  const globalPeek = await rateLimitPeek(env.KEYS_DB, 'editorfail:global', 40, 3600);
  if (!peek.ok) return tooMany(peek.retryAfter);
  if (!globalPeek.ok) return tooMany(globalPeek.retryAfter);

  const key = normalizeKey(body.key);
  const k = await keyState(env);
  const given = await keyHash(env, KEY_EXACT.test(key) ? key : 'x');
  // A key that was never made, or text of the wrong shape, is compared with a dummy so the answer takes the same time.
  const ok = KEY_EXACT.test(key) && !!k.hash && timingSafeEqual(given, k.hash);
  if (!ok) {
    await rateLimit(env.KEYS_DB, ipKey, 8, 900);
    await rateLimit(env.KEYS_DB, 'editorfail:global', 40, 3600);
    return fail(403, 'bad_key', 'That key was not accepted.');
  }

  const token = randomToken();
  const t = now();
  await env.KEYS_DB.prepare('INSERT INTO editor_sessions (token_hash, gen, created_at, expires_at, last_used_at) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256Hex(token), k.gen, t, t + EDITOR.sessionSeconds, t)
    .run();
  return json({ ok: true, token, expires_at: t + EDITOR.sessionSeconds });
}

/** Returns { tokenHash, expires_at } for a live session of the current key generation, else null. */
async function sessionFor(env, token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
  const k = await keyState(env);
  if (!k.hash) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.KEYS_DB.prepare('SELECT gen, expires_at, last_used_at FROM editor_sessions WHERE token_hash = ?').bind(tokenHash).first();
  const t = now();
  if (!row || row.gen !== k.gen || row.expires_at < t) return null;
  if (!row.last_used_at || t - row.last_used_at > EDITOR.touchSeconds) {
    await env.KEYS_DB.prepare('UPDATE editor_sessions SET last_used_at = ? WHERE token_hash = ?').bind(t, tokenHash).run();
  }
  return { tokenHash, expires_at: row.expires_at };
}

/** Level info, with the name the script saw on the page as a fallback (Danbooru may not answer, and manual mode never asks it). */
async function namedLevel(env, userId, row, body) {
  const level = await levelFor(env, userId, row, { nameHint: cleanName(body.user_name) });
  return { ...level, name: level.name || cleanName(body.user_name) || null };
}

const BAD_TOKEN = () => fail(401, 'bad_token', 'The editor session is not valid any more.');

/** Wrong tokens are counted too: a token is 256 random bits, but nobody should be able to hammer the endpoint. */
async function checked(env, ip, body) {
  const peek = await rateLimitPeek(env.KEYS_DB, `editortoken:ip:${ip}`, 30, 900);
  if (!peek.ok) return { response: tooMany(peek.retryAfter) };
  const session = await sessionFor(env, body.token);
  if (!session) {
    await rateLimit(env.KEYS_DB, `editortoken:ip:${ip}`, 30, 900);
    return { response: BAD_TOKEN() };
  }
  return { session };
}

export async function editorCheck(env, ip, body) {
  const c = await checked(env, ip, body);
  if (c.response) return c.response;
  return json({ ok: true, expires_at: c.session.expires_at });
}

// ---------------------------------------------------------------- public: read and save any profile

/** Everything the editor needs about one person: like /api/me, but for somebody else, with GIF and BGM allowed. */
export async function editorProfile(env, ip, body) {
  const c = await checked(env, ip, body);
  if (c.response) return c.response;
  const userId = toUserId(body.user_id);
  if (!userId) return fail(400, 'bad_user_id', 'A Danbooru user ID is required.');
  const row = await getProfileRow(env, userId);
  const level = await namedLevel(env, userId, row, body);
  const view = row ? publicView(env, row) : null;
  return json({
    ok: true,
    editor: true,
    user_id: userId,
    user_name: level.name || (row && row.user_name) || null,
    level: level.level,
    level_string: level.level_string,
    can_gif: true,
    can_bgm: true,
    disabled: row ? !!row.disabled : false,
    temp: row ? await isTemp(env, userId) : false,
    exists: !!row,
    profile: view ? view.profile : null,
    version: row ? row.version : 0,
  });
}

export async function editorSave(env, ip, body) {
  const c = await checked(env, ip, body);
  if (c.response) return c.response;
  for (const [key, limit, window] of [[`editorwrite:${c.session.tokenHash.slice(0, 16)}`, 60, 600], [`editorwrite:ip:${ip}`, 120, 600]]) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }
  const userId = toUserId(body.user_id);
  if (!userId) return fail(400, 'bad_user_id', 'A Danbooru user ID is required.');

  const existing = await getProfileRow(env, userId);
  // The admin may use GIF/BGM for any user, and the pictures he links are trusted (like on the /database site).
  const result = validateProfile(body.profile, { canMedia: true, trustLinks: true });
  if (!result.ok) return json({ ok: false, error: 'invalid_profile', message: result.errors[0], errors: result.errors }, 422);
  const level = await namedLevel(env, userId, existing, body);
  const saved = await saveProfile(env, {
    userId,
    profile: result.profile,
    level,
    actor: 'admin',
    action: 'admin_edit',
    ip,
    existing,
    // Somebody who has no profile yet gets a temporary one. An existing profile keeps what it is (real or temporary).
    temp: existing ? undefined : true,
  });
  const row = await getProfileRow(env, userId);
  return json({ ok: true, changed: saved.changed, temp: await isTemp(env, userId), ...publicView(env, row) });
}
