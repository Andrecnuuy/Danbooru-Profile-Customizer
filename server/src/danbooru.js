// Talks to Danbooru: look up users, send the passkey dmail.
//
// Danbooru's admins ask every program that runs on a hosting provider (such as a Cloudflare Worker) to say who runs it: the
// User-Agent has to contain "user #<id>" of the owner. Pretending to be a browser would get the whole address range banned,
// so this file only ever sends the honest user agent below.

export const SERVER_VERSION = '2.3.1'; // keep in step with the script version

const ownerId = (env) => Number(env.ADMIN_USER_ID) || 1371593;
export const userAgent = (env) => `DanbooruProfileCustomizer/${SERVER_VERSION}; user #${ownerId(env)}`;

export const DMAIL_TITLE = 'user customization passkey';

export function passkeyDmailBody(passkey) {
  return (
    `Here are your user customization passkey ${passkey}, be sure to keep it in a safe place or you'll lose access to your profile customization\n\n` +
    `If you didn't request this, you can ignore this dmail`
  );
}

function base(env) {
  return (env.DANBOORU_BASE || 'https://danbooru.donmai.us').replace(/\/+$/, '');
}

export const botLogin = (env) => String(env.BOT_USERNAME || '').trim().replace(/\s+/g, '_');

function botAuthHeader(env) {
  const login = botLogin(env);
  if (!login || !env.BOT_API_KEY) return null;
  return 'Basic ' + btoa(`${login}:${env.BOT_API_KEY}`);
}

/** True when the Danbooru account that sends the dmails (BOT_USERNAME + BOT_API_KEY secrets) is set up. */
export const botConfigured = (env) => !!botAuthHeader(env);

// Danbooru sits behind Cloudflare's bot protection, which may show a "Just a moment..." page instead of the API answer.
// Reading public pages (users) needs no login, so those requests start anonymous: that way the API key of the sending account
// can be limited to the one permission it needs (creating dmails). Only if the protection page answers an anonymous read, the
// same read is repeated with the key. The dmail itself always carries the key: once as a basic-auth header and, if that is
// refused by the protection page, once with the key in the URL (a challenge page is never processed by Danbooru, so repeating
// a POST is safe).
let preferred = 0;

function send(env, path, init, shape) {
  const headers = { 'user-agent': userAgent(env), accept: 'application/json', ...(init.headers || {}) };
  let url = base(env) + path;
  if (shape.auth) {
    if (shape.query) {
      const u = new URL(url);
      u.searchParams.set('login', botLogin(env));
      u.searchParams.set('api_key', env.BOT_API_KEY);
      url = u.toString();
    } else {
      headers.authorization = botAuthHeader(env);
    }
  }
  return fetch(url, { ...init, headers });
}

const isChallenge = (res) =>
  res.status === 403 && (res.headers.get('cf-mitigated') === 'challenge' || /text\/html/i.test(res.headers.get('content-type') || ''));

async function dbFetch(env, path, init = {}, { auth = false } = {}) {
  const withKey = [{ auth: true, query: false }, { auth: true, query: true }];
  const shapes = auth ? withKey : botConfigured(env) ? [{ auth: false }, ...withKey] : [{ auth: false }];
  let last;
  for (let i = 0; i < shapes.length; i++) {
    const idx = auth ? (preferred + i) % shapes.length : i;
    let res;
    try {
      res = await send(env, path, init, shapes[idx]);
    } catch (e) {
      if (i === shapes.length - 1 && !last) throw e;
      continue;
    }
    if (!isChallenge(res)) {
      if (auth) preferred = idx;
      return res;
    }
    try { await res.body?.cancel(); } catch { /* ignore */ }
    last = res;
  }
  return last;
}

/** One read of a public Danbooru page or JSON for the scan bot: no login, the honest user agent (a key is only used when Danbooru answers a challenge). */
export function danbooruGet(env, path, accept = 'application/json') {
  return dbFetch(env, path, { headers: { accept } });
}

/** Human-readable reason for an error code returned by the lookups above. */
export function why(error) {
  if (error === 'unreachable') return 'the server could not open a connection to Danbooru';
  if (error === 'bad_response') return 'Danbooru sent an answer the server could not read';
  const m = /^danbooru_(\d+)$/.exec(String(error || ''));
  if (m) return `Danbooru answered with HTTP ${m[1]}${m[1] === '403' ? ' (its bot protection is refusing requests from this server)' : ''}`;
  return String(error || 'unknown');
}

/** For /api/health?deep=1: asks Danbooru for a few public pages (no login, honest user agent) and reports what came back. */
export async function probeDanbooru(env) {
  const show = async (res) => {
    if (res.ok) return res.status;
    const text = (await res.text()).slice(0, 60).replace(/\s+/g, ' ');
    return `${res.status} ${isChallenge(res) ? '(bot-protection page)' : text}`;
  };
  const guard = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      return 'network error: ' + String(e && e.message ? e.message : e);
    }
  };

  // The pages of both donmai.us addresses, to see whether a block covers everything or only part of the site.
  const pages = {};
  const hosts = [...new Set([base(env), 'https://safebooru.donmai.us'])];
  const headers = { 'user-agent': userAgent(env), accept: 'application/json' };
  for (const host of hosts) {
    const name = host.replace(/^https?:\/\//, '');
    pages[`GET ${name}/users/${ownerId(env)}.json`] = await guard(async () => show(await fetch(host + `/users/${ownerId(env)}.json`, { headers })));
    pages[`GET ${name}/posts.json?limit=1`] = await guard(async () => show(await fetch(host + '/posts.json?limit=1', { headers })));
    // No credentials: a normal answer is a refusal in JSON (401/403/422), a bot-protection page means the block covers dmails too. Nothing is sent.
    pages[`POST ${name}/dmails.json (no login)`] = await guard(async () =>
      show(await fetch(host + '/dmails.json', { method: 'POST', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: 'dmail[to_id]=0' }))
    );
  }
  return { user_agent: userAgent(env), pages };
}

const normName = (s) => String(s || '').trim().replace(/\s+/g, '_').toLowerCase();

function pickUser(u) {
  return {
    id: u.id,
    name: u.name,
    level: typeof u.level === 'number' ? u.level : null,
    level_string: u.level_string || null,
    is_banned: !!u.is_banned,
  };
}

/** @returns {Promise<{user: object|null, error?: string}>} user=null with no error means "does not exist" */
export async function getUserById(env, id) {
  let res;
  try {
    res = await dbFetch(env, `/users/${id}.json`);
  } catch {
    return { user: null, error: 'unreachable' };
  }
  if (res.status === 404) return { user: null };
  if (!res.ok) return { user: null, error: `danbooru_${res.status}` };
  try {
    const u = await res.json();
    if (!u || typeof u.id !== 'number') return { user: null, error: 'bad_response' };
    return { user: pickUser(u) };
  } catch {
    return { user: null, error: 'bad_response' };
  }
}

/** Exact (case-insensitive, underscore-insensitive) name lookup. */
export async function getUserByName(env, name) {
  const wanted = normName(name);
  if (!wanted || wanted.length > 100 || /[*,\s]/.test(wanted)) return { user: null };
  let res;
  try {
    res = await dbFetch(env, `/users.json?search%5Bname_matches%5D=${encodeURIComponent(wanted)}&limit=10`);
  } catch {
    return { user: null, error: 'unreachable' };
  }
  if (!res.ok) return { user: null, error: `danbooru_${res.status}` };
  try {
    const list = await res.json();
    const hit = Array.isArray(list) ? list.find((u) => normName(u.name) === wanted) : null;
    return { user: hit ? pickUser(hit) : null };
  } catch {
    return { user: null, error: 'bad_response' };
  }
}

/**
 * Sends a dmail from the bot account.
 * @returns {Promise<{ok: boolean, status?: number, message?: string}>}
 */
export async function sendDmail(env, toId, title, body) {
  const auth = botAuthHeader(env);
  if (!auth) return { ok: false, status: 500, message: 'Bot account is not configured (BOT_USERNAME / BOT_API_KEY).' };

  const form = new URLSearchParams();
  form.set('dmail[to_id]', String(toId));
  form.set('dmail[title]', title);
  form.set('dmail[body]', body);

  let res;
  try {
    res = await dbFetch(
      env,
      '/dmails.json',
      { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() },
      { auth: true }
    );
  } catch {
    return { ok: false, status: 502, message: 'Could not reach Danbooru.' };
  }

  if (res.ok) return { ok: true, status: res.status };

  let detail = '';
  try {
    const j = await res.json();
    detail = j.message || (j.errors ? JSON.stringify(j.errors) : '') || j.error || '';
  } catch {
    /* ignore */
  }
  if (res.status === 429) return { ok: false, status: 429, message: 'Danbooru is rate limiting the bot account. Try again in a few minutes.' };
  if (isChallenge(res)) return { ok: false, status: 403, message: 'Danbooru\'s bot protection refused the request (403). The server may not be allowed to send dmails right now.' };
  if (res.status === 401 || res.status === 403) return { ok: false, status: res.status, message: `Danbooru refused the bot account (${res.status}). Check BOT_USERNAME / BOT_API_KEY and that the key may create dmails. ${detail}`.trim() };
  return { ok: false, status: res.status, message: `Danbooru rejected the dmail (${res.status}). ${detail}`.trim() };
}

/**
 * "Can the Worker reach Danbooru, and may its key send dmails?" Two steps, nothing is ever sent to a person:
 *   1. an anonymous read of the owner's public user page (reach + the honest user agent is accepted),
 *   2. an intentionally empty dmail (no recipient): Danbooru answers a validation error when the key is accepted and may create
 *      dmails, and 401 / 403 / 429 when it is not.
 * @returns {Promise<{ok: boolean, status: number|null, steps: {name: string, ok: boolean, detail: string}[], user_agent: string}>}
 */
export async function checkDanbooru(env) {
  const steps = [];
  let status = null;
  const reach = await getUserById(env, ownerId(env));
  if (reach.error) {
    const m = /^danbooru_(\d+)$/.exec(reach.error);
    status = m ? Number(m[1]) : 0;
    steps.push({ name: 'Reach Danbooru', ok: false, detail: `Failed: ${why(reach.error)}.` });
  } else {
    steps.push({ name: 'Reach Danbooru', ok: true, detail: reach.user ? `Danbooru answered. Found "${reach.user.name}" (${reach.user.level_string || 'level unknown'}).` : 'Danbooru answered (the owner id was not found, but the connection works).' });
  }

  if (!botConfigured(env)) {
    steps.push({ name: 'The API key may create dmails', ok: false, detail: 'The BOT_USERNAME and BOT_API_KEY secrets are not set on the Worker yet.' });
  } else if (!reach.error) {
    const form = new URLSearchParams({ 'dmail[to_id]': '0', 'dmail[title]': '', 'dmail[body]': '' });
    let res = null;
    try {
      res = await dbFetch(env, '/dmails.json', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() }, { auth: true });
    } catch {
      steps.push({ name: 'The API key may create dmails', ok: false, detail: 'Failed: the server could not open a connection to Danbooru.' });
    }
    if (res) {
      let detail = '';
      try { detail = String((await res.text()) || '').replace(/\s+/g, ' ').slice(0, 140); } catch { /* ignore */ }
      status = res.status;
      if (isChallenge(res)) steps.push({ name: 'The API key may create dmails', ok: false, detail: "Danbooru's bot protection refused the request (403). The server is not allowed to send dmails right now." });
      else if (res.status === 401) steps.push({ name: 'The API key may create dmails', ok: false, detail: 'Danbooru did not accept the login (401). Check BOT_USERNAME and BOT_API_KEY.' });
      else if (res.status === 403) steps.push({ name: 'The API key may create dmails', ok: false, detail: 'Danbooru refused (403): the key probably lacks the permission to create dmails. ' + detail });
      else if (res.status === 429) steps.push({ name: 'The API key may create dmails', ok: false, detail: 'Danbooru is rate limiting the server (429). Try again in a few minutes.' });
      else if (res.status >= 500) steps.push({ name: 'The API key may create dmails', ok: false, detail: `Danbooru had a problem (HTTP ${res.status}). Try again later.` });
      else if (res.ok) steps.push({ name: 'The API key may create dmails', ok: false, detail: 'Unexpected: Danbooru accepted the empty test dmail. Check the sent dmails of the sending account.' });
      else steps.push({ name: 'The API key may create dmails', ok: true, detail: `The login and the permission are accepted (Danbooru rejected the empty test dmail with HTTP ${res.status}, as expected; nothing was sent).` });
    }
  } else {
    steps.push({ name: 'The API key may create dmails', ok: false, detail: 'Not checked, because Danbooru could not be reached.' });
  }
  return { ok: steps.every((x) => x.ok), status, steps, user_agent: userAgent(env) };
}
