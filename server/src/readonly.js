// Read-only mode (script 2.2.1): the admin's maintenance switch on the /database site.
//
// While it is on, nothing can be changed: every change from the script (profiles, badges, comments, claims, the editor ...) and every change from the
// /database site is refused with a clear message ("the server is in read-only mode, try again in a few minutes"), the scan bot and the census stop,
// the housekeeping jobs wait. Reading keeps working (profiles show, the pages open, the python tool can still download the backup), and the pieces the
// admin needs to finish the maintenance stay usable: logging in and out of /database, the switch itself, and sending the backup.
// Reads also do one tiny thing that is not a change of anybody's data: the deletion of expired rows.
//
// The switch is three settings in the keys database (read_only = '1', read_only_note, read_only_since). A request looks them up at most every 3 seconds
// per Worker instance, so the switch takes effect within seconds everywhere (at once on the instance the admin pressed the button on).

import { fail, now } from './util.js';

/** The script's calls that only read (they are POSTs because they carry a passkey): they keep working in read-only mode. */
export const READ_ONLY_POSTS = new Set(['/api/bur/list', '/api/social/friends', '/api/social/relation', '/api/tag-badge/mine', '/api/forum/list', '/api/forum/topic', '/api/forum/mentions', '/api/forum/mine', '/api/forum/unread', '/api/visit', '/api/social/visitors', '/api/social/settings-read', '/api/adv-badges/mine', '/api/adv-badges/preview', '/api/suggest/list', '/api/suggest/draft']);

/** What the admin's /database calls may still do (all other changes are refused): log in and out, the switch itself, send the backup. */
export const ADMIN_POSTS_ALLOWED = new Set(['login', 'request-passkey', 'logout', 'read-only', 'backup/send']);

const CACHE_MS = 3000;
const cache = new WeakMap(); // env -> { at, value }

export const NOTE_MAX = 200;

/** 'read' or 'write' when D1 refuses because the free plan's rows for today are used up, otherwise ''. */
export function dailyLimit(err) {
  const m = /daily[^.]*\b(read|write) limit/i.exec(`${err && err.message} ${err && err.cause && err.cause.message}`);
  return m ? m[1].toLowerCase() : '';
}

/** The answer while today's database quota is used up. D1 resets it at 00:00 UTC. */
export function overLimit(limit) {
  const t = now();
  const resetsAt = t - (t % 86400) + 86400;
  const what = limit === 'write' ? 'nothing can be saved' : 'nothing can be loaded or saved';
  const res = fail(503, 'daily_limit', `The profile server has used up its free database quota for today, so ${what}. This is not maintenance. It works again after 00:00 UTC.`, { daily_limit: true, limit, resets_at: resetsAt });
  res.headers.set('retry-after', String(resetsAt - t));
  return res;
}

/** { on, note, since } (a cached lookup). */
export async function readOnly(env) {
  const hit = cache.get(env);
  const t = Date.now();
  if (hit && t - hit.at < CACHE_MS) return hit.value;
  let value = { on: false, note: '', since: null };
  try {
    const r = await env.KEYS_DB.prepare("SELECT key, value FROM settings WHERE key IN ('read_only', 'read_only_note', 'read_only_since')").all();
    const m = {};
    for (const row of r.results || []) m[row.key] = row.value;
    value = { on: m.read_only === '1', note: m.read_only_note || '', since: Number(m.read_only_since) || null };
  } catch (e) {
    // the settings table cannot be read (a maintenance in progress): changes are refused, which is the safe answer
    value = { on: true, note: '', since: null, unknown: true, limit: dailyLimit(e) };
  }
  cache.set(env, { at: t, value });
  return value;
}

/** The answer for a refused change (503: the script shows `message`, older scripts show it too). */
export function refuseWrite(ro) {
  if (ro && ro.limit) return overLimit(ro.limit);
  if (ro && ro.unknown) {
    const res = fail(503, 'database_unavailable', 'The profile server cannot read its database right now, so nothing can be changed. Try again in a few minutes.');
    res.headers.set('retry-after', '120');
    return res;
  }
  const note = ro && ro.note ? ` The admin says: ${ro.note}` : '';
  const res = fail(503, 'read_only', `The server is in read-only mode while the admin does maintenance, so nothing can be changed right now. Try again in a few minutes.${note}`, { read_only: true });
  res.headers.set('retry-after', '120');
  return res;
}

/** Turns the switch on or off (admin). `value` = { on: boolean, note?: string }. */
export async function adminReadOnlyToggle(env, value) {
  const on = !!(value && value.on);
  const note = on ? String((value && value.note) || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, NOTE_MAX) : '';
  const t = now();
  const db = env.KEYS_DB;
  await db.batch([
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('read_only', ?)").bind(on ? '1' : '0'),
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('read_only_note', ?)").bind(note),
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('read_only_since', ?)").bind(on ? String(t) : ''),
  ]);
  cache.delete(env);
  return adminReadOnlyState(env);
}

export async function adminReadOnlyState(env) {
  const ro = await readOnly(env);
  return new Response(JSON.stringify({ ok: true, on: ro.on, note: ro.note, since: ro.since, unknown: !!ro.unknown }), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}
