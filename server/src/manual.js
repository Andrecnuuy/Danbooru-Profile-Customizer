// Manual verification: people ask for a passkey, the admin (or the admin's agent script) dmails it from the real account.
// The Worker itself never talks to Danbooru in this mode.

import { hashPasskey } from './auth.js';
import { autoEnabled } from './autostate.js';
import { DMAIL_TITLE } from './danbooru.js';
import { scriptOnline, verificationOn } from './grants.js';
import { notify } from './notify.js';
import { scanNewcomer } from './scanner.js';
import { fail, generatePasskey, json, now, rateLimit, sha256Hex, timingSafeEqual, tooMany } from './util.js';

const QUEUE_CAP = 200;

// ---------------------------------------------------------------- admin identity

export const adminName = (env) => String(env.ADMIN_NAME || 'The_Chaplain').trim() || 'The_Chaplain';
export const normName = (s) => String(s || '').trim().toLowerCase().replace(/[\s_]+/g, '_');
export const adminSecretConfigured = (env) => typeof env.ADMIN_SECRET === 'string' && env.ADMIN_SECRET.length >= 24;

/** Constant-time comparison of the given text with ADMIN_SECRET. */
export async function adminSecretOk(env, given) {
  if (!adminSecretConfigured(env) || typeof given !== 'string' || !given) return false;
  return timingSafeEqual(await sha256Hex('admin-secret:' + given), await sha256Hex('admin-secret:' + env.ADMIN_SECRET));
}

const contactName = (env) => String(env.CONTACT_NAME || 'andrecnuuy').replace(/^@/, '');

export function cleanName(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/_/g, ' ').trim().slice(0, 40);
  return s || null;
}

// ---------------------------------------------------------------- public status + wait-time message

export function contactLine(env) {
  const discord = String(env.CONTACT_DISCORD || '').trim();
  return `If you have not received your passkey after 3 days, dmail @${contactName(env)} on Danbooru${discord ? ' or message them on Discord (' + discord + ')' : ''}.`;
}

export async function statusInfo(env, origin) {
  const online = await scriptOnline(env);
  const auto = await autoEnabled(env); // the Worker itself sends the dmail (admin switch on /database)
  const eta = auto
    ? 'Passkeys are sent automatically. Your dmail arrives within a minute or two of asking.'
    : online
      ? 'Passkeys are being sent automatically right now. Expect your dmail in about 5-15 minutes.'
      : 'Passkeys are sent by hand when the admin is available. Expect your dmail within 1-3 business days.';
  const maxRow = await env.KEYS_DB.prepare('SELECT MAX(member_no) AS n FROM passkey_requests').first();
  return {
    ok: true,
    mode: env.VERIFY_MODE === 'bot' ? 'bot' : 'manual',
    verification: (await verificationOn(env)) ? 'on' : 'off',
    script_online: online,
    auto,
    eta,
    help: contactLine(env),
    message: `${eta} ${contactLine(env)}`,
    members: (maxRow && maxRow.n) || 0,
    database_url: origin ? origin + '/database' : null,
  };
}

// ---------------------------------------------------------------- the request queue

export const getRequest = (env, userId) => env.KEYS_DB.prepare('SELECT * FROM passkey_requests WHERE user_id = ?').bind(userId).first();
const hasPasskey = async (env, userId) => !!(await env.KEYS_DB.prepare('SELECT 1 AS x FROM passkeys WHERE user_id = ?').bind(userId).first());

/**
 * POST /api/passkey/request in manual mode.
 * `auto` (optional, { deliver, drain }) is the automatic sender: when the admin switched automatic passkeys on, the request is handled on the spot,
 * and when that does not work (or is switched off) the request waits in the queue for the admin or the agent script as before.
 */
export async function queuePasskeyRequest(env, ctx, userId, nameHint, ip, origin, auto = null) {
  const limits = [
    [`pk:ip:${ip}`, 5, 3600],
    ['pk:global', 40, 3600],
    [`pk:uid:${userId}`, 3, 3600],
  ];
  for (const [key, limit, window] of limits) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }

  if (await hasPasskey(env, userId)) {
    return fail(
      409,
      'passkey_exists',
      `A passkey was already issued for this account. Look for the dmail titled "${DMAIL_TITLE}" in your Danbooru inbox. If it is lost, ask the admin to reset it. ${contactLine(env)}`
    );
  }

  let info = await statusInfo(env, origin);
  const sentReply = (r) =>
    json({
      ok: true,
      queued: false,
      sent: true,
      status: 'sent',
      user_name: r.name || null,
      auto: true,
      script_online: info.script_online,
      message: `A passkey was sent by dmail to ${r.name || 'your account'}. Check your Danbooru dmails (the title is "${DMAIL_TITLE}").`,
    });
  const refused = (r) => fail(r.status === 404 ? 404 : 422, r.status === 404 ? 'no_such_user' : 'cannot_send', r.message);

  const existing = await getRequest(env, userId);
  if (existing && ['pending', 'issued', 'failed'].includes(existing.status)) {
    // Somebody asking again while automatic passkeys are on gets another try (a request left over from a hiccup).
    if (existing.status === 'pending' && info.auto && auto) {
      const r = await auto.deliver(env, userId, origin);
      if (r.sent) return sentReply(r);
      if (r.permanent) return refused(r);
      info = await statusInfo(env, origin);
    }
    return json({ ok: true, queued: true, already: true, status: existing.status, eta: info.eta, help: info.help, message: `Your request is already in the queue. ${info.message}`, script_online: info.script_online, auto: info.auto });
  }

  const open = await env.KEYS_DB.prepare("SELECT COUNT(*) AS n FROM passkey_requests WHERE status IN ('pending','issued','failed')").first();
  if (open.n >= QUEUE_CAP) return fail(503, 'queue_full', 'Too many passkey requests are waiting right now. Please try again later.');

  const t = now();
  await env.KEYS_DB.prepare(
    `INSERT INTO passkey_requests (user_id, user_name, status, requested_at, attempts) VALUES (?, ?, 'pending', ?, 0)
     ON CONFLICT(user_id) DO UPDATE SET status = 'pending', user_name = COALESCE(excluded.user_name, user_name), requested_at = excluded.requested_at,
       issued_by = NULL, issued_at = NULL, sent_at = NULL, last_error = NULL, attempts = 0`
  )
    .bind(userId, nameHint, t)
    .run();

  if (info.auto && auto) {
    const r = await auto.deliver(env, userId, origin);
    if (r.sent) {
      // Anything else that is still waiting (a left-over from an earlier hiccup) gets its turn too, without making this person wait.
      if (ctx && ctx.waitUntil) ctx.waitUntil(auto.drain(env, origin).catch(() => {}));
      return sentReply(r);
    }
    if (r.permanent) return refused(r);
    info = await statusInfo(env, origin); // it may have switched itself back to manual just now
  }

  // The admin only needs a push when nothing is going to send it by itself (agent script offline and automatic passkeys off or failing).
  if (!info.script_online && !info.auto) {
    const p = notify(env, `New passkey request: user #${userId}${nameHint ? ' (' + nameHint + ')' : ''}. Open ${origin}/database to send it.`);
    if (ctx && ctx.waitUntil) ctx.waitUntil(p);
    else await p;
  }
  return json({ ok: true, queued: true, status: 'pending', eta: info.eta, help: info.help, message: `Your passkey request was received. ${info.message}`, script_online: info.script_online, auto: info.auto });
}

// ---------------------------------------------------------------- issue / sent / failed

export function dmailText(env, { passkey, memberNo, userId, origin }) {
  const url = `${origin}/database`;
  return {
    subject: DMAIL_TITLE,
    body:
      `Thank you for using Danbooru customized profile! You are our #${memberNo} user.\n` +
      `Browse everyone's customized profiles at "the profile database":[${url}] (log in with your user ID ${userId} and the passkey below).\n\n` +
      `Here are your user customization passkey ${passkey}, be sure to keep it in a safe place or you'll lose access to your profile customization\n\n` +
      `If you didn't request this, you can ignore this dmail`,
  };
}

/**
 * Creates (or, if it was never delivered, replaces) the passkey for a queued request and returns its plain text ONCE.
 * `by` is 'agent' or 'admin'. Returns { ok, ... } or { ok:false, status, error, message }.
 */
export async function issueFor(env, userId, by, origin) {
  if (!env.PASSKEY_PEPPER) return { ok: false, status: 500, error: 'not_configured', message: 'The server is missing its PASSKEY_PEPPER secret.' };
  const req = await getRequest(env, userId);
  if (!req) return { ok: false, status: 404, error: 'no_request', message: 'That user has no passkey request.' };
  if (req.status === 'sent') return { ok: false, status: 409, error: 'already_sent', message: 'A passkey was already sent to that user. Reset it first if they lost it.' };
  if (!['pending', 'issued'].includes(req.status)) return { ok: false, status: 409, error: 'bad_state', message: `That request is ${req.status}. Put it back in the queue first.` };
  if (by === 'agent' && req.status === 'issued' && req.issued_by === 'admin') {
    return { ok: false, status: 409, error: 'issued_by_admin', message: 'The admin already issued this passkey by hand.' };
  }
  if (by === 'agent' && req.status === 'issued' && req.issued_by === 'worker') {
    return { ok: false, status: 409, error: 'issued_by_worker', message: 'The server is sending this passkey itself (automatic passkeys).' };
  }

  const passkey = generatePasskey();
  const hash = await hashPasskey(env, passkey);
  const t = now();
  const next = await env.KEYS_DB.prepare('SELECT COALESCE(MAX(member_no), 0) + 1 AS n FROM passkey_requests').first();
  const memberNo = req.member_no || next.n;
  await env.KEYS_DB.batch([
    env.KEYS_DB.prepare('INSERT OR REPLACE INTO passkeys (user_id, passkey_hash, created_at, last_used_at) VALUES (?, ?, ?, NULL)').bind(userId, hash, t),
    env.KEYS_DB.prepare("UPDATE passkey_requests SET status = 'issued', issued_by = ?, issued_at = ?, member_no = ?, attempts = attempts + 1, last_error = NULL WHERE user_id = ?").bind(by, t, memberNo, userId),
  ]);
  const mail = dmailText(env, { passkey, memberNo, userId, origin });
  return { ok: true, user_id: userId, user_name: req.user_name, passkey, member_no: memberNo, subject: mail.subject, body: mail.body };
}

export async function markSent(env, userId) {
  const req = await getRequest(env, userId);
  if (!req) return { ok: false, status: 404, error: 'no_request', message: 'That user has no passkey request.' };
  if (req.status === 'sent') return { ok: true, already: true };
  if (req.status !== 'issued') return { ok: false, status: 409, error: 'bad_state', message: `That request is ${req.status}, not issued.` };
  await env.KEYS_DB.prepare("UPDATE passkey_requests SET status = 'sent', sent_at = ?, last_error = NULL WHERE user_id = ?").bind(now(), userId).run();
  // 2.2.0: a new member is scanned by the bot right away (when the bot is on), they do not wait for the next 3-week round
  await scanNewcomer(env, userId, req.user_name || null);
  return { ok: true };
}

/** `permanent`: needs the admin (e.g. the account does not exist). Otherwise the agent just retries later. */
export async function markFailed(env, userId, error, permanent) {
  const req = await getRequest(env, userId);
  if (!req) return { ok: false, status: 404, error: 'no_request', message: 'That user has no passkey request.' };
  const msg = String(error || 'unknown error').slice(0, 300);
  const status = permanent && ['pending', 'issued'].includes(req.status) ? 'failed' : req.status;
  await env.KEYS_DB.prepare('UPDATE passkey_requests SET status = ?, last_error = ?, attempts = attempts + 1 WHERE user_id = ?').bind(status, msg, userId).run();
  return { ok: true, status };
}

export async function setRequestStatus(env, userId, status) {
  const req = await getRequest(env, userId);
  if (!req) return { ok: false, status: 404, error: 'no_request', message: 'That user has no passkey request.' };
  if (status === 'pending') {
    await env.KEYS_DB.prepare("UPDATE passkey_requests SET status = 'pending', issued_by = NULL, last_error = NULL, attempts = 0 WHERE user_id = ?").bind(userId).run();
  } else {
    await env.KEYS_DB.prepare('UPDATE passkey_requests SET status = ? WHERE user_id = ?').bind(status, userId).run();
  }
  return { ok: true };
}

/** Creates a request row when the admin issues a passkey for an id nobody asked for. */
export async function ensureRequest(env, userId, nameHint) {
  await env.KEYS_DB.prepare("INSERT OR IGNORE INTO passkey_requests (user_id, user_name, status, requested_at, attempts) VALUES (?, ?, 'pending', ?, 0)")
    .bind(userId, nameHint, now())
    .run();
}

export async function listRequests(env, { limit, offset }) {
  const rows = await env.KEYS_DB.prepare(
    `SELECT r.*, g.media AS media, g.source AS media_source, g.level_string AS real_level,
            (SELECT 1 FROM passkeys p WHERE p.user_id = r.user_id) AS has_passkey
       FROM passkey_requests r LEFT JOIN grants g ON g.user_id = r.user_id
      ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'failed' THEN 1 WHEN 'issued' THEN 2 ELSE 3 END, r.requested_at DESC
      LIMIT ? OFFSET ?`
  )
    .bind(limit, offset)
    .all();
  const total = (await env.KEYS_DB.prepare('SELECT COUNT(*) AS n FROM passkey_requests').first()).n;
  return { total, rows: rows.results.map((r) => ({ ...r, media: !!r.media, has_passkey: !!r.has_passkey })) };
}

export async function pendingWork(env) {
  const pending = await env.KEYS_DB.prepare("SELECT user_id, user_name, requested_at FROM passkey_requests WHERE status = 'pending' ORDER BY requested_at LIMIT 25").all();
  const issued = await env.KEYS_DB.prepare("SELECT user_id, user_name, member_no, issued_at FROM passkey_requests WHERE status = 'issued' AND issued_by = 'agent' ORDER BY issued_at LIMIT 25").all();
  return { pending: pending.results, issued: issued.results };
}

