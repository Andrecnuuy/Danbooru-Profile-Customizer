// API for the admin's agent script (dpc_agent.py): it polls for passkey requests, dmails them from the real account,
// and downloads the daily backup. Authenticated with the ADMIN_SECRET as a bearer token.

import { buildBackup, encodeBackup, recordBackup } from './backup.js';
import { applyAgentLevel, healNames, pendingLevelChecks, setSetting, getSetting } from './grants.js';
import { adminSecretConfigured, adminSecretOk, issueFor, markFailed, markSent, pendingWork } from './manual.js';
import { agentScanDone, agentScanIngest, agentScanTargets } from './scanner.js';
import { clientIp, fail, json, now, rateLimit, rateLimitPeek, readJson, toUserId, tooMany } from './util.js';

async function authorize(request, env) {
  if (!adminSecretConfigured(env)) return fail(500, 'not_configured', 'ADMIN_SECRET is missing or shorter than 24 characters on the server.');
  const key = `agentfail:ip:${clientIp(request)}`;
  const peek = await rateLimitPeek(env.KEYS_DB, key, 10, 900);
  if (!peek.ok) return tooMany(peek.retryAfter);
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!(await adminSecretOk(env, token))) {
    await rateLimit(env.KEYS_DB, key, 10, 900);
    return fail(401, 'bad_agent_key', 'The agent key (ADMIN_SECRET) is wrong.');
  }
  return null;
}

export async function handleAgent(request, env, path, origin) {
  const denied = await authorize(request, env);
  if (denied) return denied;
  const method = request.method;

  if (path === '/api/agent/backup' && method === 'GET') return backupFile(env);
  if (method !== 'POST') return fail(405, 'method_not_allowed', 'Method not allowed.');

  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const body = parsed.value;
  const userId = toUserId(body.user_id);

  switch (path) {
    case '/api/agent/poll': {
      // Every poll is the "I am running" heartbeat the site shows to people waiting for a passkey ("check" is only a test).
      if (!body.check) await setSetting(env, 'script_seen_at', body.bye ? 0 : now());
      const work = await pendingWork(env);
      return json({
        ok: true,
        time: now(),
        pending: work.pending,
        issued: work.issued,
        level_checks: await pendingLevelChecks(env),
        verification: await getSetting(env, 'verification', 'on'),
        base_url: origin,
      });
    }
    case '/api/agent/users': {
      // Everybody the admin may want to tell about a new script version: people whose passkey was delivered, plus anyone with a saved profile.
      const verified = await env.KEYS_DB.prepare(
        `SELECT p.user_id AS user_id, r.user_name AS user_name, r.member_no AS member_no FROM passkeys p LEFT JOIN passkey_requests r ON r.user_id = p.user_id
          WHERE r.user_id IS NULL OR r.status = 'sent'`
      ).all();
      const byId = new Map(verified.results.map((r) => [r.user_id, { user_id: r.user_id, user_name: r.user_name || null, member_no: r.member_no || null, verified: true, has_profile: false }]));
      const profiles = await env.PROFILES_DB.prepare('SELECT user_id, user_name FROM profiles WHERE disabled = 0').all();
      for (const p of profiles.results) {
        const u = byId.get(p.user_id) || { user_id: p.user_id, user_name: null, member_no: null, verified: false, has_profile: true };
        u.has_profile = true;
        u.user_name = u.user_name || p.user_name || null;
        byId.set(p.user_id, u);
      }
      const users = [...byId.values()].sort((a, b) => (a.member_no || 1e9) - (b.member_no || 1e9) || a.user_id - b.user_id);
      await healNames(env, users.map((u) => ({ user_id: u.user_id, user_name: u.user_name })));
      return json({ ok: true, count: users.length, users });
    }
    case '/api/agent/issue': {
      if (!userId) return fail(400, 'bad_user_id', 'user_id is required.');
      const r = await issueFor(env, userId, 'agent', origin);
      if (!r.ok) return fail(r.status, r.error, r.message);
      return json(r);
    }
    case '/api/agent/sent': {
      if (!userId) return fail(400, 'bad_user_id', 'user_id is required.');
      const r = await markSent(env, userId);
      if (!r.ok) return fail(r.status, r.error, r.message);
      if (typeof body.level === 'number' || typeof body.name === 'string') await applyAgentLevel(env, userId, body);
      return json({ ok: true });
    }
    case '/api/agent/failed': {
      if (!userId) return fail(400, 'bad_user_id', 'user_id is required.');
      const r = await markFailed(env, userId, body.error, !!body.permanent);
      if (!r.ok) return fail(r.status, r.error, r.message);
      return json({ ok: true, status: r.status });
    }
    case '/api/agent/level': {
      if (!userId) return fail(400, 'bad_user_id', 'user_id is required.');
      const g = await applyAgentLevel(env, userId, body);
      return json({ ok: true, media: !!g.media });
    }
    // The python scan scripts (2.2.0): what to scan, the raw numbers they found, and "this scan is finished".
    case '/api/agent/scan/targets':
      return agentScanTargets(env, body);
    case '/api/agent/scan/ingest':
      return agentScanIngest(env, body);
    case '/api/agent/scan/done':
      return agentScanDone(env, body);
    default:
      return fail(404, 'not_found', 'Not found.');
  }
}

async function backupFile(env) {
  const backup = await buildBackup(env, { includeHistory: true });
  const text = `DPC1.1.1.${await encodeBackup(backup)}\n`;
  await recordBackup(env, 'agent', backup);
  return new Response(text, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-dpc-profiles': String(backup.profiles.length),
      'x-dpc-passkeys': String(backup.passkeys.length),
    },
  });
}
