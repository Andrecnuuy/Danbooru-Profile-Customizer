// Automatic passkeys, the sending part: the Worker plays the role of the agent script.
// It takes a waiting request, makes the passkey, dmails it from the sending account, marks it sent and reads the level.
// Every step that can fail puts the request back in the queue, so nothing is ever lost: the admin or the agent script just takes over.

import { checkDanbooru, getUserById, sendDmail, why } from './danbooru.js';
import { applyAgentLevel, pendingLevelChecks } from './grants.js';
import { getRequest, issueFor, markFailed, markSent } from './manual.js';
import { AUTO_SENDS_PER_HOUR, autoEnabled, recordFailure, recordSuccess, rememberOrigin, rememberTest, savedOrigin } from './autostate.js';
import { now, rateLimit } from './util.js';

/** Puts a request the Worker was working on back in the queue. The passkey was never delivered, so it is thrown away. */
async function release(env, userId, message) {
  await env.KEYS_DB.prepare("DELETE FROM passkeys WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM passkey_requests r WHERE r.user_id = ? AND r.status = 'sent')").bind(userId, userId).run();
  await env.KEYS_DB.prepare("UPDATE passkey_requests SET status = 'pending', issued_by = NULL, issued_at = NULL, last_error = ? WHERE user_id = ? AND status = 'issued' AND issued_by = 'worker'")
    .bind(message ? String(message).slice(0, 300) : null, userId)
    .run();
}

/**
 * Sends the passkey for one waiting request.
 * @returns {Promise<{ok: boolean, sent?: boolean, name?: string, permanent?: boolean, deferred?: boolean, tripped?: boolean, skipped?: boolean, message?: string, status?: number, reason?: string}>}
 */
export async function deliver(env, userId, origin) {
  try {
    return await deliverInner(env, userId, origin);
  } catch (e) {
    await release(env, userId, 'The server had a problem while sending: ' + String(e && e.message ? e.message : e)).catch(() => {});
    return { ok: false, deferred: true, reason: 'error', message: 'The server had a problem while sending.' };
  }
}

async function deliverInner(env, userId, origin) {
  const req = await getRequest(env, userId);
  if (!req || req.status !== 'pending') return { ok: false, skipped: true };
  await rememberOrigin(env, origin);
  origin = origin || (await savedOrigin(env));
  if (!origin) return { ok: false, deferred: true, reason: 'no_origin', message: 'The address of this server is not known yet.' };

  // Claim the request, so two things at once (two people pressing, the daily run) cannot both send a dmail.
  const claim = await env.KEYS_DB.prepare("UPDATE passkey_requests SET status = 'issued', issued_by = 'worker', issued_at = ? WHERE user_id = ? AND status = 'pending'").bind(now(), userId).run();
  if (!claim.meta || claim.meta.changes === 0) return { ok: false, skipped: true };

  const rl = await rateLimit(env.KEYS_DB, 'auto:send:global', AUTO_SENDS_PER_HOUR, 3600);
  if (!rl.ok) {
    await release(env, userId, null);
    return { ok: false, deferred: true, reason: 'rate', retryAfter: rl.retryAfter, message: 'The hourly limit of automatic dmails is reached.' };
  }

  const { user, error } = await getUserById(env, userId);
  if (error) {
    const msg = `Could not look the account up: ${why(error)}.`;
    await release(env, userId, msg);
    return { ok: false, deferred: true, tripped: await recordFailure(env, error, msg), reason: 'lookup', message: msg };
  }
  if (!user || user.is_banned) {
    const msg = user ? 'That account is banned.' : 'No Danbooru user has that ID.';
    await markFailed(env, userId, msg, true);
    return { ok: false, permanent: true, message: msg, status: user ? 403 : 404 };
  }

  const issued = await issueFor(env, userId, 'worker', origin);
  if (!issued.ok) {
    await release(env, userId, issued.message);
    return { ok: false, deferred: true, reason: 'issue', message: issued.message };
  }

  const sent = await sendDmail(env, userId, issued.subject, issued.body);
  if (!sent.ok) {
    const msg = sent.message || 'The dmail could not be sent.';
    // A refusal that is about this one person (HTTP 4xx other than the login / rate-limit ones) will not get better by trying again.
    const personal = sent.status >= 400 && sent.status < 500 && ![401, 403, 429].includes(sent.status);
    if (personal) {
      await release(env, userId, null);
      await markFailed(env, userId, msg, true);
      return { ok: false, permanent: true, message: msg, status: sent.status };
    }
    await release(env, userId, msg);
    return { ok: false, deferred: true, tripped: await recordFailure(env, sent.status, msg), reason: 'dmail', status: sent.status, message: msg };
  }

  await markSent(env, userId);
  await env.KEYS_DB.prepare("UPDATE passkey_requests SET user_name = ? WHERE user_id = ?").bind(String(user.name || '').replace(/_/g, ' ').slice(0, 64) || null, userId).run();
  await applyAgentLevel(env, userId, { name: user.name, level: user.level, level_string: user.level_string });
  await recordSuccess(env, { delivery: true });
  return { ok: true, sent: true, name: String(user.name || '').replace(/_/g, ' '), member_no: issued.member_no };
}

/**
 * Works through what is waiting: requests that were left over (oldest first), and "check my level" requests.
 * Called when the admin presses the button, by the daily run, and after a new request is handled.
 */
export async function autoDrain(env, origin, { max = 5 } = {}) {
  const out = { ok: true, sent: 0, failed: 0, deferred: 0, recovered: 0, levels: 0, tripped: false };
  if (!(await autoEnabled(env))) return { ok: false, off: true, ...out };

  // Something the Worker started but never finished (it was stopped half-way): back in the queue.
  const stuck = await env.KEYS_DB.prepare("SELECT user_id FROM passkey_requests WHERE status = 'issued' AND issued_by = 'worker' AND issued_at < ?").bind(now() - 600).all();
  for (const row of stuck.results) {
    await release(env, row.user_id, 'The earlier attempt did not finish.');
    out.recovered++;
  }

  const waiting = await env.KEYS_DB.prepare("SELECT user_id FROM passkey_requests WHERE status = 'pending' ORDER BY requested_at LIMIT ?").bind(max).all();
  for (const row of waiting.results) {
    if (!(await autoEnabled(env))) { out.tripped = true; break; }
    const r = await deliver(env, row.user_id, origin);
    if (r.sent) out.sent++;
    else if (r.permanent) out.failed++;
    else if (!r.skipped) {
      out.deferred++;
      if (r.reason === 'rate' || r.tripped) break;
    }
  }

  for (const uid of await pendingLevelChecks(env, 10)) {
    if (!(await autoEnabled(env))) { out.tripped = true; break; }
    const { user, error } = await getUserById(env, uid);
    if (error) {
      if (await recordFailure(env, error)) out.tripped = true;
      break;
    }
    // A missing account (user = null) clears the request, the same as the agent script does.
    await applyAgentLevel(env, uid, user ? { name: user.name, level: user.level, level_string: user.level_string } : {});
    out.levels++;
  }
  if (out.tripped || !(await autoEnabled(env))) out.tripped = true;
  return out;
}

/** The "test connection" button: runs the check and remembers the answer. */
export async function runCheck(env) {
  const check = await checkDanbooru(env);
  await rememberTest(env, check);
  return check;
}
