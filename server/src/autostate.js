// Automatic passkeys: the switch, its bookkeeping, the fallback to manual mode, and the level lookups of the Worker.
//
// Default is OFF (manual: you or the agent script send the passkey dmails). The admin switches the Worker on from /database.
// While it is on, the Worker sends the passkey dmail the moment somebody asks, and reads Danbooru levels itself.
// When Danbooru answers 401 / 403 / 429 (bot protection, a wrong or too weak key, rate limit), or the connection fails three
// times in a row, the Worker switches itself back to manual, tells the admin (NOTIFY_URL) and the requests simply wait for you.

import { botConfigured, botLogin, getUserById, userAgent, why } from './danbooru.js';
import { applyAgentLevel, getGrant, getSetting, isManual, manualLevel, setSetting } from './grants.js';
import { notify } from './notify.js';
import { now, rateLimit } from './util.js';

export const AUTO_SENDS_PER_HOUR = 10; // passkey dmails the Worker sends per hour, in total (Danbooru limits new dmails)
const AUTO_LOOKUPS_PER_HOUR = 300; // level lookups per hour, in total
const FAILS_BEFORE_TRIP = 3; // connection / server errors in a row (401, 403 and 429 switch back at once)
const LEVEL_TTL = 24 * 3600; // a level is re-read on save when it is older than this

/** Automatic mode is on: allowed (manual verification mode), the account is set up, and the admin switched it on. */
export async function autoEnabled(env) {
  if (!isManual(env) || !botConfigured(env)) return false;
  return (await getSetting(env, 'auto_mode', 'off')) === 'on';
}

const num = async (env, key) => Number(await getSetting(env, key, '0')) || 0;

/** Everything the /database card shows. */
export async function autoState(env) {
  const trippedAt = await num(env, 'auto_tripped_at');
  const testedAt = await num(env, 'auto_tested_at');
  const waiting = await env.KEYS_DB.prepare("SELECT COUNT(*) AS n FROM passkey_requests WHERE status = 'pending'").first();
  return {
    ok: true,
    available: isManual(env),
    configured: botConfigured(env),
    sender: botConfigured(env) ? botLogin(env) : null,
    on: await autoEnabled(env),
    tripped: trippedAt ? { at: trippedAt, reason: await getSetting(env, 'auto_tripped_reason', '') } : null,
    last_ok_at: (await num(env, 'auto_last_ok_at')) || null,
    last_error: (await getSetting(env, 'auto_last_error', '')) || null,
    last_error_at: (await num(env, 'auto_last_error_at')) || null,
    fails: await num(env, 'auto_fail_count'),
    tested: testedAt ? { at: testedAt, ok: (await getSetting(env, 'auto_tested_ok', '0')) === '1', message: await getSetting(env, 'auto_tested_message', '') } : null,
    waiting: waiting.n,
    per_hour: AUTO_SENDS_PER_HOUR,
    user_agent: userAgent(env),
  };
}

export async function rememberTest(env, check) {
  await setSetting(env, 'auto_tested_at', now());
  await setSetting(env, 'auto_tested_ok', check.ok ? '1' : '0');
  const bad = check.steps.find((s) => !s.ok);
  await setSetting(env, 'auto_tested_message', (bad ? bad.name + ': ' + bad.detail : 'Everything works.').slice(0, 300));
}

/** Where the passkey dmail points ("the profile database" link). Remembered from the last request, so the daily run knows it too. */
export async function rememberOrigin(env, origin) {
  if (origin && (await getSetting(env, 'public_origin', '')) !== origin) await setSetting(env, 'public_origin', origin);
}
export const savedOrigin = (env) => getSetting(env, 'public_origin', '');

export async function recordSuccess(env, { delivery = false } = {}) {
  if (await num(env, 'auto_fail_count')) await setSetting(env, 'auto_fail_count', '0');
  if (delivery) await setSetting(env, 'auto_last_ok_at', now());
}

/** Switches back to manual and tells the admin. Does nothing when automatic mode is not on (two failures at once report once). */
export async function trip(env, reason) {
  if ((await getSetting(env, 'auto_mode', 'off')) !== 'on') return false;
  await setSetting(env, 'auto_mode', 'off');
  await setSetting(env, 'auto_tripped_at', now());
  await setSetting(env, 'auto_tripped_reason', String(reason).slice(0, 300));
  await notify(env, `Automatic passkeys switched back to MANUAL: ${reason} Passkey requests now wait for you or your agent script. Open /database (Tools tab) to test the connection and switch it on again.`);
  return true;
}

/**
 * Notes a failed call to Danbooru. `error` is an HTTP status (number) or a code from danbooru.js ('unreachable', 'danbooru_403', ...).
 * 401 / 403 / 429 switch back to manual at once, anything else after FAILS_BEFORE_TRIP in a row. Returns true when it switched.
 */
export async function recordFailure(env, error, detail) {
  const m = typeof error === 'number' ? [null, error] : /^danbooru_(\d+)$/.exec(String(error || ''));
  const status = m ? Number(m[1]) : 0;
  const text = String(detail || (status ? `Danbooru answered HTTP ${status}.` : why(error))).slice(0, 300);
  await setSetting(env, 'auto_last_error', text);
  await setSetting(env, 'auto_last_error_at', now());
  const count = (await num(env, 'auto_fail_count')) + 1;
  await setSetting(env, 'auto_fail_count', String(count));
  const hard = status === 401 || status === 403 || status === 429;
  if (hard || count >= FAILS_BEFORE_TRIP) {
    const why_ = hard ? text : `${count} failed attempts in a row (${text})`;
    return trip(env, why_);
  }
  return false;
}

export async function clearTrip(env) {
  for (const k of ['auto_tripped_at', 'auto_tripped_reason', 'auto_fail_count']) await setSetting(env, k, '0');
  await setSetting(env, 'auto_tripped_reason', '');
}

/**
 * Level info while automatic mode is on: the same shape as manualLevel(), but a stale (or forced) level is read from Danbooru first.
 * An admin decision about GIF/BGM is never overridden (applyAgentLevel keeps it). When Danbooru cannot answer, the last known level is used.
 */
export async function autoLevel(env, userId, cached, { force = false, nameHint = null } = {}) {
  const g = await getGrant(env, userId);
  const stale = !g || !g.checked_at || now() - g.checked_at > LEVEL_TTL || !!g.refresh_requested_at;
  if (!force && !stale) return manualLevel(env, userId, cached, nameHint);

  const rl = await rateLimit(env.KEYS_DB, 'auto:level:global', AUTO_LOOKUPS_PER_HOUR, 3600);
  if (!rl.ok) return { ...(await manualLevel(env, userId, cached, nameHint)), ...(force ? { error: 'busy' } : {}) };

  const { user, error } = await getUserById(env, userId);
  if (user && user.level !== null) {
    await applyAgentLevel(env, userId, { name: user.name, level: user.level, level_string: user.level_string });
    await recordSuccess(env);
    return manualLevel(env, userId, cached, nameHint);
  }
  if (error) await recordFailure(env, error);
  return { ...(await manualLevel(env, userId, cached, nameHint)), ...(force ? { error: error || 'unknown' } : {}) };
}
