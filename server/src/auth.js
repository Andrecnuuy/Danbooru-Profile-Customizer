// Passkeys: issue (by dmail), verify, and the level cache used for GIF/BGM gating.

import { DMAIL_TITLE, getUserById, passkeyDmailBody, sendDmail, why } from './danbooru.js';
import { autoEnabled, autoLevel } from './autostate.js';
import { canMediaFor, isManual, manualLevel, minMediaLevel } from './grants.js';
import { scanNewcomer } from './scanner.js';
import { fail, generatePasskey, hmacHex, json, normalizePasskey, now, rateLimit, timingSafeEqual, tooMany } from './util.js';

const LEVEL_TTL = 24 * 3600; // re-check a user's level on save when the cached value is older than this

export { canMediaFor, minMediaLevel };

function pepper(env) {
  return env.PASSKEY_PEPPER || '';
}

export async function hashPasskey(env, passkey) {
  return hmacHex(pepper(env), 'passkey:' + normalizePasskey(passkey));
}

/** True when the passkey matches. Updates last_used_at on success. */
export async function verifyPasskey(env, userId, passkey) {
  const clean = normalizePasskey(passkey);
  if (clean.length < 16 || clean.length > 64) return false;
  const row = await env.KEYS_DB.prepare('SELECT passkey_hash FROM passkeys WHERE user_id = ?').bind(userId).first();
  const given = await hashPasskey(env, clean);
  // Compare against a dummy when the user has no key, so timing doesn't reveal which ids have one.
  const ok = timingSafeEqual(given, row ? row.passkey_hash : '0'.repeat(given.length));
  if (ok && row) {
    await env.KEYS_DB.prepare('UPDATE passkeys SET last_used_at = ? WHERE user_id = ?').bind(now(), userId).run();
    return true;
  }
  return false;
}

/**
 * Creates a passkey for `userId` and dmails it. Used by the public flow and by the admin login page.
 * Returns a Response (success or error).
 */
export async function issuePasskey(env, userId, ip) {
  if (!env.PASSKEY_PEPPER) return fail(500, 'not_configured', 'The server is missing its PASSKEY_PEPPER secret.');

  const limits = [
    [`pk:ip:${ip}`, 5, 3600],
    ['pk:global', 20, 3600],
    [`pk:uid:${userId}`, 3, 3600],
  ];
  for (const [key, limit, window] of limits) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }

  const existing = await env.KEYS_DB.prepare('SELECT 1 AS x FROM passkeys WHERE user_id = ?').bind(userId).first();
  if (existing) {
    return fail(
      409,
      'passkey_exists',
      'A passkey was already sent to this account by dmail. It cannot be sent again. If it was lost, ask the site admin to reset it.'
    );
  }

  const { user, error } = await getUserById(env, userId);
  if (error) return fail(502, 'danbooru_unreachable', `Could not check that account on Danbooru: ${why(error)}.`);
  if (!user) return fail(404, 'no_such_user', 'No Danbooru user has that ID.');

  const passkey = generatePasskey();
  const hash = await hashPasskey(env, passkey);

  // INSERT OR IGNORE so two simultaneous requests cannot both send a dmail.
  const ins = await env.KEYS_DB.prepare('INSERT OR IGNORE INTO passkeys (user_id, passkey_hash, created_at) VALUES (?, ?, ?)')
    .bind(userId, hash, now())
    .run();
  if (!ins.meta || ins.meta.changes === 0) {
    return fail(409, 'passkey_exists', 'A passkey was already sent to this account by dmail.');
  }

  const sent = await sendDmail(env, userId, DMAIL_TITLE, passkeyDmailBody(passkey));
  if (!sent.ok) {
    // Roll back so the user can try again.
    await env.KEYS_DB.prepare('DELETE FROM passkeys WHERE user_id = ?').bind(userId).run();
    return fail(sent.status === 429 ? 503 : 502, 'dmail_failed', sent.message || 'The dmail could not be sent.');
  }

  // 2.2.0: a new member is scanned by the bot right away (when it is on)
  await scanNewcomer(env, userId, String(user.name || '').replace(/_/g, ' ') || null);
  return json({ ok: true, user_name: user.name, message: `A passkey was sent by dmail to ${user.name}. Check your Danbooru dmails.` });
}

/**
 * Level info for a user, refreshing from Danbooru when the cache is stale or `force` is set.
 * Returns { level, level_string, name, checkedAt, refreshed, error? }.
 */
export async function levelFor(env, userId, cached, { force = false, nameHint = null } = {}) {
  // Manual mode: the agent script (or the admin) reports levels. With automatic passkeys switched on, the Worker reads them itself.
  if (isManual(env)) return (await autoEnabled(env)) ? autoLevel(env, userId, cached, { force, nameHint }) : manualLevel(env, userId, cached, nameHint);
  const fresh = cached && cached.level_checked_at && now() - cached.level_checked_at < LEVEL_TTL;
  if (fresh && !force) {
    return { level: cached.level, level_string: cached.level_string, name: cached.user_name, checkedAt: cached.level_checked_at, refreshed: false };
  }
  const { user, error } = await getUserById(env, userId);
  if (user && user.level !== null) {
    return { level: user.level, level_string: user.level_string, name: user.name, checkedAt: now(), refreshed: true };
  }
  // Danbooru unreachable: fall back to whatever we had.
  return {
    level: cached ? cached.level : null,
    level_string: cached ? cached.level_string : null,
    name: cached ? cached.user_name : null,
    checkedAt: cached ? cached.level_checked_at : null,
    refreshed: false,
    error: error || 'unknown',
  };
}
