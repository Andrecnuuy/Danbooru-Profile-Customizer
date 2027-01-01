// The /database site. Three kinds of login:
//   * the admin ("The_Chaplain" + ADMIN_SECRET): everything, including editing and the passkey queue
//   * members (Danbooru user id + their passkey): browse everyone's setup, and edit their OWN profile fields
//   * viewers (only while verification is off, accounts that have no verified passkey yet): browse only, no editing at all
// In bot mode (not used any more) the old Danbooru-username login for the admin id is kept.

import { issuePasskey, levelFor, verifyPasskey } from './auth.js';
import { botConfigured, getUserById, getUserByName, sendDmail, why } from './danbooru.js';
import { autoDrain, runCheck } from './autosend.js';
import { autoEnabled, autoState, clearTrip, rememberOrigin } from './autostate.js';
import { adminHtml } from './admin_page.js';
import { backupStatus, buildBackup, decodeBackupText, encodeBackup, PartialRestoreError, recordBackup, restoreBackup, runBackup } from './backup.js';
import { healNames, requestLevelRefresh, canMediaFor, getSetting, isManual, isVerified, scriptSeenAt, setMediaByAdmin, setSetting, verificationOn, verifiedAmong } from './grants.js';
import { adminName, adminSecretConfigured, adminSecretOk, cleanName, ensureRequest, getRequest, issueFor, listRequests, markSent, normName, setRequestStatus } from './manual.js';
import { adminDetail, adminList, adminLock, adminRevert } from './assets.js';
import { adminDeleteDef, adminListDefs, adminSaveDef, adminTempDelete, adminTempList } from './badges.js';
import { adminAddExclusion, adminBurApprove, adminBurList, adminBurPick, adminBurReject, adminDeleteTagBadge, adminExclusions, adminRemoveExclusion, adminRemoveHolder, adminSaveTagBadge, adminSaveTagRules, adminTagBadge, adminTagBadges, adminTagRules } from './tagbadges.js';
import { adminKeyChange, adminKeyStatus } from './editor.js';
import { adminRegrade, adminScanResume, adminScanStart, adminScanState, adminScanStop, adminScanTick, adminScanToggle, publicTagProgress } from './scanner.js';
import { ADMIN_POSTS_ALLOWED, adminReadOnlyState, adminReadOnlyToggle, readOnly, refuseWrite } from './readonly.js';
import { adminCensusAdd, adminCensusAgain, adminCensusApprove, adminCensusDelete, adminCensusDeny, adminCensusForce, adminCensusQueueFromScans, adminCensusRetry, adminCensusSettings, adminCensusState, adminCensusToggle, publicCensusList, publicCensusTag } from './census.js';
import { imageCheck, proxyImage } from './imgproxy.js';
import { saveOwn } from './own.js';
import { adminClearLimit, adminDecideCommentReport, adminDecideReport, adminDeleteComment, adminSocialOverview } from './social.js';
import { adminForumDeletePost, adminForumOverview, adminForumTopic } from './forum.js';
import { adminDeleteEmoji, adminEmojis, forgetEmojiList } from './emoji.js';
import { adminSaveSiteRules, adminSiteRules } from './siterules.js';
import { deleteProfile, getProfileRow, isTemp, saveProfile } from './store.js';
import { EMPTY_PROFILE, parseStored, validateProfile } from './validate.js';
import { clientIp, fail, json, now, randomToken, rateLimit, rateLimitPeek, readJson, sha256Hex, toUserId, tooMany } from './util.js';
import { adminSuggestBlock, adminSuggestionDelete, adminSuggestions } from './suggest.js';

const COOKIE = 'dpc_admin';
const SESSION_SECONDS = 12 * 3600;

const adminId = (env) => Number(env.ADMIN_USER_ID) || 1371593;

export async function handleAdmin(request, env, url, path) {
  // The page itself is public but contains no data: everyone who is not logged in only ever sees the login form.
  if (path === '/database' && request.method === 'GET') return page();
  if (!path.startsWith('/database/api/')) return fail(404, 'not_found', 'Not found.');

  const route = path.slice('/database/api/'.length);
  const method = request.method;

  // Same-origin only: a custom header can't be sent cross-site without a CORS preflight (which we never allow).
  if (method !== 'GET') {
    if (request.headers.get('x-dpc-admin') !== '1') return fail(403, 'csrf', 'Missing admin header.');
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return fail(403, 'csrf', 'Bad origin.');
  }

  if (route === 'login' && method === 'POST') return login(request, env);
  if (route === 'request-passkey' && method === 'POST') return requestAdminPasskey(request, env);

  const session = await getSession(request, env);
  if (!session) return fail(401, 'not_logged_in', 'Please log in.');

  if (route === 'me' && method === 'GET') {
    return json({ ok: true, role: session.role, user_id: Math.abs(session.user_id), name: session.role === 'admin' ? adminName(env) : null, expires_at: session.expires_at, mode: isManual(env) ? 'manual' : 'bot' });
  }
  if (route === 'logout' && method === 'POST') return logout(request, env);

  // Read-only mode (2.2.1): everybody who is logged in sees whether it is on; only the admin switches it. While it is on every other change is refused.
  if (route === 'read-only' && method === 'GET') return adminReadOnlyState(env);
  if (route === 'read-only' && method === 'POST') {
    if (session.role !== 'admin') return fail(403, 'forbidden', 'Only the admin can do that.');
    const body = await readJson(request);
    if (body.error) return fail(400, body.error, 'Bad request.');
    return adminReadOnlyToggle(env, body.value);
  }
  if (method !== 'GET' && method !== 'HEAD' && !ADMIN_POSTS_ALLOWED.has(route)) {
    const ro = await readOnly(env);
    if (ro.on) return refuseWrite(ro);
  }

  // Everyone who is logged in may browse; members may also edit their own profile fields.
  if (route === 'browse' && method === 'GET') return browseProfiles(env, url);
  // A picture the browser cannot show itself (2.1.0): the Worker fetches it from Danbooru's image server.
  if (route === 'img' && method === 'GET') return proxyImage(request, env, url);
  let m;
  if ((m = /^browse\/(\d{1,12})$/.exec(route)) && method === 'GET') return browseOne(env, Number(m[1]));
  // The uploader counts of the tags (2.2.1) are public: everybody who is logged in reads them here too.
  if (route === 'census/list' && method === 'GET') return publicCensusList(env, url);
  if ((m = /^census\/tag\/(.{1,300})$/.exec(route)) && method === 'GET') {
    let tag = m[1];
    try { tag = decodeURIComponent(tag); } catch (e) { tag = ''; }
    return publicCensusTag(env, tag);
  }
  if (route === 'mine') {
    if (session.role === 'viewer') return fail(403, 'read_only', 'Your account has no verified passkey yet, so you can only look around. Editing needs a passkey.');
    if (session.role !== 'member') return fail(403, 'denied', 'The admin edits profiles from the Profiles tab.');
    if (method === 'GET') return mineGet(env, session.user_id);
    if (method === 'PUT') return minePut(request, env, session.user_id);
  }
  if (session.role !== 'admin') return fail(403, 'denied', 'Only the admin can do that.');

  if (route === 'image-check' && method === 'POST') return imageCheck(env);
  if (route === 'stats' && method === 'GET') return stats(env);
  if (route === 'profiles' && method === 'GET') return listProfiles(env, url);
  if (route === 'history' && method === 'GET') return listHistory(env, url);
  if (route === 'passkeys' && method === 'GET') return listPasskeys(env, url);
  if (route === 'test-dmail' && method === 'POST') return testDmail(request, env);
  // Automatic passkeys (the Worker sends the dmails itself): status, the connection test, the switch, "send what is waiting now".
  if (route === 'auto' && method === 'GET') return json(await autoState(env));
  if (route === 'auto/test' && method === 'POST') return autoTest(env);
  if (route === 'auto/switch' && method === 'POST') return autoSwitch(request, env, url.origin);
  if (route === 'auto/run' && method === 'POST') return autoRun(env, url.origin);
  if (route === 'backup/status' && method === 'GET') return json({ ok: true, manual: isManual(env), ...(await backupStatus(env)) });
  if (route === 'backup/send' && method === 'POST') return sendBackupNow(env);
  if (route === 'backup/file' && method === 'GET') return backupFile(env);
  if (route === 'export' && method === 'GET') return exportAll(env);
  if (route === 'restore' && method === 'POST') return restore(request, env);

  if (route === 'settings' && method === 'GET') return getSettings(env);
  if (route === 'settings' && method === 'POST') return putSettings(request, env);
  if (route === 'requests' && method === 'GET') return requestsList(env, url);
  if (route === 'requests/issue' && method === 'POST') return requestsIssue(request, env, url.origin);

  if ((m = /^requests\/(\d{1,12})\/(sent|dismiss|requeue)$/.exec(route)) && method === 'POST') return requestsAction(env, Number(m[1]), m[2]);
  if ((m = /^grants\/(\d{1,12})$/.exec(route)) && method === 'POST') return setGrant(request, env, Number(m[1]));

  if ((m = /^profile\/(\d{1,12})$/.exec(route))) {
    const id = Number(m[1]);
    if (method === 'GET') return getProfile(env, id);
    if (method === 'PUT') return putProfile(request, env, id);
    if (method === 'DELETE') return removeProfile(request, env, id);
  }
  if ((m = /^profile\/(\d{1,12})\/disable$/.exec(route)) && method === 'POST') return setDisabled(request, env, Number(m[1]));
  if ((m = /^history\/(\d{1,12})\/revert$/.exec(route)) && method === 'POST') return revert(request, env, Number(m[1]));

  // Asset tag records (script 1.5.0): search, look at the history, lock, put an older version back.
  if (route === 'assets' && method === 'GET') return adminList(env, url);
  if ((m = /^assets\/(\d{1,12})$/.exec(route)) && method === 'GET') return adminDetail(env, Number(m[1]));
  if ((m = /^assets\/(\d{1,12})\/lock$/.exec(route)) && method === 'POST') {
    const body = await readJson(request);
    if (body.error) return fail(400, body.error, 'Bad request.');
    return adminLock(env, Number(m[1]), !!body.value.locked, clientIp(request));
  }
  if ((m = /^assets\/(\d{1,12})\/revert$/.exec(route)) && method === 'POST') {
    const body = await readJson(request);
    if (body.error) return fail(400, body.error, 'Bad request.');
    return adminRevert(env, Number(m[1]), Number(body.value.history_id), body.value.mode === 'restore' ? 'restore' : 'undo', clientIp(request));
  }
  // Medals (script 1.6.0): the list of medals, and the temporary profiles visitors made by scanning people who do not use the script.
  if (route === 'medals' && method === 'GET') return adminListDefs(env);
  if ((m = /^medals\/([a-z][a-z0-9_]{1,31})$/.exec(route))) {
    if (method === 'PUT') {
      const body = await readJson(request);
      if (body.error) return fail(400, body.error, 'Bad request.');
      return adminSaveDef(env, m[1], body.value);
    }
    if (method === 'DELETE') return adminDeleteDef(env, m[1]);
  }
  if (route === 'temp-profiles' && method === 'GET') return adminTempList(env, url);
  if ((m = /^temp-profiles\/(\d{1,12})$/.exec(route)) && method === 'DELETE') return adminTempDelete(env, Number(m[1]));
  // Tag badges and BUR (script 1.7.0).
  if (route === 'tag-badges' && method === 'GET') return adminTagBadges(env);
  if (route === 'tag-badges/regrade' && method === 'POST') { // 2.3.0: judge the held badges again from their stored numbers (a chunk at a time: body { after })
    const body = await readJson(request);
    if (body.error) return fail(400, body.error, 'Bad request.');
    return adminRegrade(env, body.value);
  }
  if ((m = /^tag-badges\/([^/]+)\/holders\/(\d{1,12})$/.exec(route)) && method === 'DELETE') return adminRemoveHolder(env, m[1], Number(m[2]));
  if ((m = /^tag-badges\/([^/]+)$/.exec(route))) {
    if (method === 'GET') return adminTagBadge(env, m[1]);
    if (method === 'PUT') {
      const body = await readJson(request);
      if (body.error) return fail(400, body.error, 'Bad request.');
      return adminSaveTagBadge(env, m[1], body.value);
    }
    if (method === 'DELETE') return adminDeleteTagBadge(env, m[1]);
  }
  // The hidden editor entrance (script 1.8.0): status, a new key (shown once), or close the entrance.
  if (route === 'editor-key' && method === 'GET') return adminKeyStatus(env);
  if (route === 'editor-key' && method === 'POST') {
    const body = await readJson(request);
    if (body.error) return fail(400, body.error, 'Bad request.');
    if (body.value.action !== 'refresh' && body.value.action !== 'off') return fail(400, 'bad_value', 'action must be "refresh" or "off".');
    return adminKeyChange(env, body.value.action);
  }
  // Profile suggestions for people without the script: list, delete one, switch them off for somebody.
  if (route === 'suggestions' && method === 'GET') return adminSuggestions(env);
  if ((m = /^suggestions\/(\d{1,12})$/.exec(route)) && method === 'DELETE') return adminSuggestionDelete(env, Number(m[1]));
  if ((m = /^suggestions\/block\/(\d{1,12})$/.exec(route)) && (method === 'POST' || method === 'DELETE')) return adminSuggestBlock(env, Number(m[1]), method === 'POST');
  // Reports, comments and edit pauses (script 1.9.0).
  if (route === 'social' && method === 'GET') return adminSocialOverview(env);
  if ((m = /^reports\/(\d{1,12})$/.exec(route)) && method === 'POST') {
    const body = await readJson(request);
    if (body.error) return fail(400, body.error, 'Bad request.');
    return adminDecideReport(env, Number(m[1]), body.value);
  }
  if ((m = /^comment-reports\/(\d{1,12})$/.exec(route)) && method === 'POST') {
    const body = await readJson(request);
    if (body.error) return fail(400, body.error, 'Bad request.');
    return adminDecideCommentReport(env, Number(m[1]), body.value);
  }
  if ((m = /^comments\/(\d{1,12})$/.exec(route)) && method === 'DELETE') return adminDeleteComment(env, Number(m[1]));
  if ((m = /^limits\/(\d{1,12})$/.exec(route)) && method === 'DELETE') return adminClearLimit(env, Number(m[1]));
  // Custom emojis (2.4.0): list and delete.
  if (route === 'emojis' && method === 'GET') return adminEmojis(env);
  if ((m = /^emojis\/([a-z0-9_]{3,32})$/.exec(route)) && method === 'DELETE') return adminDeleteEmoji(env, m[1]);

  // The members' forum (2.4.0): pin, lock and delete.
  if (route === 'forum' && method === 'GET') return adminForumOverview(env);
  if ((m = /^forum\/topics\/(\d{1,12})$/.exec(route)) && method === 'POST') {
    const body = await readJson(request);
    if (body.error) return fail(400, body.error, 'Bad request.');
    return adminForumTopic(env, Number(m[1]), body.value);
  }
  if ((m = /^forum\/posts\/(\d{1,12})$/.exec(route)) && method === 'DELETE') return adminForumDeletePost(env, Number(m[1]));
  // Tags voted out of the badges, and the numbers a tag needs (2.2.0).
  if (route === 'tag-exclusions' && method === 'GET') return adminExclusions(env);
  if ((m = /^tag-exclusions\/([^/]+)$/.exec(route))) {
    if (method === 'PUT') {
      const body = await readJson(request);
      if (body.error) return fail(400, body.error, 'Bad request.');
      return adminAddExclusion(env, m[1], body.value);
    }
    if (method === 'DELETE') return adminRemoveExclusion(env, m[1]);
  }
  // Rank cutoffs, vote scores and lengths and other numbers the admin can change (2.7.0).
  if (route === 'rules' && method === 'GET') return adminSiteRules(env);
  if (route === 'rules' && method === 'PUT') {
    const body = await readJson(request);
    if (body.error) return fail(400, body.error, 'Bad request.');
    forgetEmojiList(env); // the number of emoji slots travels with the list
    return adminSaveSiteRules(env, body.value);
  }
  if (route === 'tag-rules' && method === 'GET') return adminTagRules(env);
  if (route === 'tag-rules' && method === 'PUT') {
    const body = await readJson(request);
    if (body.error) return fail(400, body.error, 'Bad request.');
    return adminSaveTagRules(env, body.value);
  }
  // The scan bot (2.2.0): switch, start / stop a scan, run a step now.
  if (route === 'scan' && method === 'GET') return adminScanState(env);
  if ((m = /^tag-progress\/(\d{1,12})$/.exec(route)) && method === 'GET') return publicTagProgress(env, Number(m[1]));
  if ((m = /^scan\/(toggle|start|stop|tick|resume)$/.exec(route)) && method === 'POST') {
    if (m[1] === 'tick') return adminScanTick(env);
    if (m[1] === 'resume') return adminScanResume(env);
    const body = await readJson(request);
    if (body.error) return fail(400, body.error, 'Bad request.');
    const v = body.value && typeof body.value === 'object' ? body.value : {};
    return m[1] === 'toggle' ? adminScanToggle(env, v) : m[1] === 'start' ? adminScanStart(env, v) : adminScanStop(env, v);
  }
  // The tag census (2.2.1): the switch, the settings, which tags are counted.
  if (route === 'census' && method === 'GET') return adminCensusState(env, url);
  if ((m = /^census\/(toggle|settings|add|queue-scans|again|retry|force|delete|approve|deny)$/.exec(route)) && method === 'POST') {
    if (m[1] === 'queue-scans') return adminCensusQueueFromScans(env);
    const body = await readJson(request);
    if (body.error) return fail(400, body.error, 'Bad request.');
    const v = body.value && typeof body.value === 'object' ? body.value : {};
    return { toggle: adminCensusToggle, settings: adminCensusSettings, add: adminCensusAdd, again: adminCensusAgain, retry: adminCensusRetry, force: adminCensusForce, delete: adminCensusDelete, approve: adminCensusApprove, deny: adminCensusDeny }[m[1]](env, v);
  }
  if (route === 'bur' && method === 'GET') return adminBurList(env);
  if ((m = /^bur\/(\d{1,12})\/(pick|reject|approve)$/.exec(route)) && method === 'POST') return m[2] === 'pick' ? adminBurPick(env, Number(m[1])) : m[2] === 'approve' ? adminBurApprove(env, Number(m[1])) : adminBurReject(env, Number(m[1]));
  if ((m = /^passkey\/(\d{1,12})$/.exec(route)) && method === 'DELETE') return resetPasskey(env, Number(m[1]));

  return fail(404, 'not_found', 'Not found.');
}

function page() {
  const nonce = randomToken().slice(0, 24);
  return new Response(adminHtml(nonce), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; img-src 'self' https://*.donmai.us data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });
}

// ---------------------------------------------------------------- sessions

function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** Returns { user_id, expires_at, role } or null. In manual mode user_id 0 is the admin persona and every other id is a member. */
async function getSession(request, env) {
  const token = readCookie(request, COOKIE);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await env.KEYS_DB.prepare('SELECT user_id, expires_at FROM admin_sessions WHERE token_hash = ?')
    .bind(await sha256Hex(token))
    .first();
  if (!row || row.expires_at < now()) return null;
  // user_id 0 = the admin persona, a negative id = a viewer (logged in without a passkey), any other = a member.
  if (isManual(env)) return { ...row, role: row.user_id === 0 ? 'admin' : row.user_id < 0 ? 'viewer' : 'member' };
  return row.user_id === adminId(env) ? { ...row, role: 'admin' } : null;
}

function cookieHeader(value, maxAge) {
  return `${COOKIE}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/database; Max-Age=${maxAge}`;
}

const DENIED = () => fail(403, 'denied', 'Access denied.');

async function startSession(env, userId, extra) {
  const token = randomToken();
  const t = now();
  await env.KEYS_DB.prepare('INSERT INTO admin_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256Hex(token), userId, t, t + SESSION_SECONDS)
    .run();
  const res = json({ ok: true, user_id: userId, ...extra });
  res.headers.append('set-cookie', cookieHeader(token, SESSION_SECONDS));
  return res;
}

async function login(request, env) {
  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const { username, passkey } = parsed.value;
  if (typeof username !== 'string' || typeof passkey !== 'string' || !username.trim()) {
    return fail(400, 'missing', isManual(env) ? 'Enter your user ID and passkey.' : 'Enter your Danbooru username and passkey.');
  }
  const noKey = !passkey.trim();
  if (noKey && !(isManual(env) && toUserId(username.trim()))) return fail(400, 'missing', 'Enter your passkey too.');

  const ip = clientIp(request);
  const failKey = `adminfail:ip:${ip}`;
  const peek = await rateLimitPeek(env.KEYS_DB, failKey, 8, 900);
  if (!peek.ok) return tooMany(peek.retryAfter);

  const failed = async () => {
    await rateLimit(env.KEYS_DB, failKey, 8, 900);
    return DENIED();
  };

  if (isManual(env)) {
    // The admin persona: its name plus the long secret.
    if (normName(username) === normName(adminName(env))) {
      if (!adminSecretConfigured(env)) return fail(500, 'not_configured', 'The server has no ADMIN_SECRET (24+ characters) yet.');
      if (!(await adminSecretOk(env, passkey.trim()))) return failed();
      return startSession(env, 0, { role: 'admin', name: adminName(env) });
    }
    // Everyone else is a member and logs in with the Danbooru user id.
    const id = toUserId(username.trim());
    if (!id) return fail(400, 'need_user_id', 'Members log in with their Danbooru user ID (the number from your profile address) and their passkey.');
    if (noKey) {
      // While verification is off, people who have no verified passkey yet may look around, read-only.
      if (await verificationOn(env)) return fail(400, 'missing', 'Enter your passkey too.');
      if (await isVerified(env, id)) return fail(403, 'passkey_required', 'This account already has a passkey, so it stays protected. Enter your passkey to log in.');
      return startSession(env, -id, { role: 'viewer' });
    }
    if (!(await verifyPasskey(env, id, passkey))) return failed();
    return startSession(env, id, { role: 'member' });
  }

  const { user, error } = await getUserByName(env, username);
  if (error) return fail(502, 'danbooru_unreachable', `Could not look up that username on Danbooru: ${why(error)}.`);

  // The user id is recognised from the username; anyone who is not the admin id is turned away here.
  let ok = false;
  if (user && user.id === adminId(env)) ok = await verifyPasskey(env, user.id, passkey);
  if (!ok) return failed();
  return startSession(env, user.id, { role: 'admin', name: user.name });
}

async function logout(request, env) {
  const token = readCookie(request, COOKIE);
  if (token) await env.KEYS_DB.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  const res = json({ ok: true });
  res.headers.append('set-cookie', cookieHeader('', 0));
  return res;
}

// Bot mode only: lets the admin get a first passkey (or a new one after a reset) from the login page.
async function requestAdminPasskey(request, env) {
  if (isManual(env)) return fail(404, 'not_found', 'Not found.');
  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const username = parsed.value.username;
  const generic = () => json({ ok: true, message: 'If that account is allowed to log in, a passkey was sent to it by dmail.' });
  if (typeof username !== 'string' || !username.trim()) return fail(400, 'missing', 'Enter your Danbooru username.');

  const ip = clientIp(request);
  const rl = await rateLimit(env.KEYS_DB, `adminpk:ip:${ip}`, 5, 3600);
  if (!rl.ok) return tooMany(rl.retryAfter);

  const { user, error } = await getUserByName(env, username);
  if (error) return fail(502, 'danbooru_unreachable', `Could not look up that account on Danbooru: ${why(error)}.`);
  if (!user || user.id !== adminId(env)) return generic();
  return issuePasskey(env, user.id, ip);
}

// ---------------------------------------------------------------- read

async function stats(env) {
  const count = async (db, sql) => (await db.prepare(sql).first()).n;
  const bk = await backupStatus(env);
  return json({
    ok: true,
    mode: isManual(env) ? 'manual' : 'bot',
    profiles: await count(env.PROFILES_DB, 'SELECT COUNT(*) AS n FROM profiles'),
    disabled: await count(env.PROFILES_DB, 'SELECT COUNT(*) AS n FROM profiles WHERE disabled = 1'),
    history: await count(env.PROFILES_DB, 'SELECT COUNT(*) AS n FROM history'),
    last_24h: await count(env.PROFILES_DB, `SELECT COUNT(*) AS n FROM history WHERE created_at > ${now() - 86400}`),
    passkeys: await count(env.KEYS_DB, 'SELECT COUNT(*) AS n FROM passkeys'),
    requests_waiting: await count(env.KEYS_DB, "SELECT COUNT(*) AS n FROM passkey_requests WHERE status IN ('pending','failed')"),
    verification: (await verificationOn(env)) ? 'on' : 'off',
    auto: await autoEnabled(env),
    script_seen_at: (await scriptSeenAt(env)) || null,
    script_online: now() - (await scriptSeenAt(env)) < 180,
    last_backup_at: bk.last_backup_at,
  });
}

function page_(url, def = 30, max = 100) {
  const limit = Math.min(max, Math.max(1, Number(url.searchParams.get('limit')) || def));
  const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
  return { limit, offset };
}

async function listProfiles(env, url) {
  const { limit, offset } = page_(url);
  const q = (url.searchParams.get('q') || '').trim();
  let where = '';
  const binds = [];
  if (q) {
    if (/^\d{1,12}$/.test(q)) {
      where = 'WHERE user_id = ? OR user_name LIKE ?';
      binds.push(Number(q), `%${q}%`);
    } else {
      where = "WHERE user_name LIKE ? ESCAPE '\\'";
      binds.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
    }
  }
  const rows = await env.PROFILES_DB.prepare(
    `SELECT user_id, user_name, level_string, disabled, version, updated_at, data, EXISTS (SELECT 1 FROM profile_temp t WHERE t.user_id = profiles.user_id) AS temp
       FROM profiles ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`
  )
    .bind(...binds, limit, offset)
    .all();
  const total = (await env.PROFILES_DB.prepare(`SELECT COUNT(*) AS n FROM profiles ${where}`).bind(...binds).first()).n;
  await healNames(env, rows.results);
  const verified = await verifiedAmong(env, rows.results.map((r) => r.user_id));
  return json({
    ok: true,
    total,
    rows: rows.results.map((r) => {
      const p = parseStored(r.data);
      return {
        user_id: r.user_id,
        user_name: r.user_name,
        level_string: r.level_string,
        disabled: !!r.disabled,
        temp: !!r.temp,
        version: r.version,
        updated_at: r.updated_at,
        bio_preview: p.bio.slice(0, 120),
        has_bgm: !!p.bgm,
      };
    }),
  });
}

async function getProfile(env, id) {
  const row = await getProfileRow(env, id);
  const key = await env.KEYS_DB.prepare('SELECT created_at, last_used_at FROM passkeys WHERE user_id = ?').bind(id).first();
  return json({
    ok: true,
    user_id: id,
    row: row ? { ...row, data: undefined, profile: parseStored(row.data), disabled: !!row.disabled, temp: await isTemp(env, id) } : null,
    passkey: key ? { created_at: key.created_at, last_used_at: key.last_used_at } : null,
    request: (await getRequest(env, id)) || null,
    grant: (await env.KEYS_DB.prepare('SELECT media, source, level, level_string, name, checked_at FROM grants WHERE user_id = ?').bind(id).first()) || null,
  });
}

function changedFields(before, after) {
  const b = before ? parseStored(before) : null;
  const a = after ? parseStored(after) : null;
  if (!b && !a) return [];
  if (!b) return ['(created)'];
  if (!a) return ['(deleted)'];
  return Object.keys({ ...b, ...a }).filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]));
}

async function listHistory(env, url) {
  const { limit, offset } = page_(url, 30, 100);
  const uid = toUserId(url.searchParams.get('user_id'));
  const where = uid ? 'WHERE h.user_id = ?' : '';
  const binds = uid ? [uid] : [];
  const rows = await env.PROFILES_DB.prepare(
    `SELECT h.id, h.user_id, h.action, h.actor, h.before_data, h.after_data, h.ip_hash, h.created_at, p.user_name
       FROM history h LEFT JOIN profiles p ON p.user_id = h.user_id ${where} ORDER BY h.id DESC LIMIT ? OFFSET ?`
  )
    .bind(...binds, limit, offset)
    .all();
  const total = (await env.PROFILES_DB.prepare(`SELECT COUNT(*) AS n FROM history h ${where}`).bind(...binds).first()).n;
  return json({
    ok: true,
    total,
    rows: rows.results.map((r) => ({
      id: r.id,
      user_id: r.user_id,
      user_name: r.user_name,
      action: r.action,
      actor: r.actor,
      ip_hash: r.ip_hash,
      created_at: r.created_at,
      fields: changedFields(r.before_data, r.after_data),
      before: r.before_data ? parseStored(r.before_data) : null,
      after: r.after_data ? parseStored(r.after_data) : null,
    })),
  });
}

async function listPasskeys(env, url) {
  const { limit, offset } = page_(url, 50, 200);
  const rows = await env.KEYS_DB.prepare('SELECT user_id, created_at, last_used_at FROM passkeys ORDER BY created_at DESC LIMIT ? OFFSET ?')
    .bind(limit, offset)
    .all();
  const total = (await env.KEYS_DB.prepare('SELECT COUNT(*) AS n FROM passkeys').first()).n;
  return json({ ok: true, total, rows: rows.results });
}

// ---------------------------------------------------------------- write

async function putProfile(request, env, id) {
  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const existing = await getProfileRow(env, id);
  // The admin may use GIF/BGM for any user: the level gate is for the users themselves.
  const result = validateProfile(parsed.value.profile, { canMedia: true, trustLinks: true });
  if (!result.ok) return json({ ok: false, error: 'invalid_profile', message: result.errors[0], errors: result.errors }, 422);
  const level = await levelFor(env, id, existing);
  const saved = await saveProfile(env, {
    userId: id,
    profile: result.profile,
    level,
    actor: 'admin',
    action: 'admin_edit',
    ip: clientIp(request),
    existing,
    disabled: typeof parsed.value.disabled === 'boolean' ? parsed.value.disabled : undefined,
  });
  return json({ ok: true, changed: saved.changed, version: saved.version });
}

async function removeProfile(request, env, id) {
  const existing = await getProfileRow(env, id);
  const r = await deleteProfile(env, { userId: id, actor: 'admin', action: 'admin_delete', ip: clientIp(request), existing });
  return json({ ok: true, deleted: r.deleted });
}

async function setDisabled(request, env, id) {
  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const existing = await getProfileRow(env, id);
  if (!existing) return fail(404, 'no_profile', 'That user has no profile.');
  const disabled = !!parsed.value.disabled;
  const t = now();
  await env.PROFILES_DB.batch([
    env.PROFILES_DB.prepare('UPDATE profiles SET disabled = ?, updated_at = ? WHERE user_id = ?').bind(disabled ? 1 : 0, t, id),
    env.PROFILES_DB.prepare(
      'INSERT INTO history (user_id, action, actor, before_data, after_data, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)'
    ).bind(id, disabled ? 'disable' : 'enable', 'admin', existing.data, existing.data, t),
  ]);
  return json({ ok: true, disabled });
}

/**
 * mode "undo":    put the profile back to how it was BEFORE this history entry.
 * mode "restore": put the profile to how it was AFTER this history entry.
 */
async function revert(request, env, historyId) {
  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const mode = parsed.value.mode === 'restore' ? 'restore' : 'undo';
  const h = await env.PROFILES_DB.prepare('SELECT * FROM history WHERE id = ?').bind(historyId).first();
  if (!h) return fail(404, 'no_history', 'That history entry does not exist.');

  const target = mode === 'undo' ? h.before_data : h.after_data;
  const existing = await getProfileRow(env, h.user_id);
  const ip = clientIp(request);

  if (target === null) {
    const r = await deleteProfile(env, { userId: h.user_id, actor: 'admin', action: 'revert', ip, existing });
    return json({ ok: true, deleted: r.deleted });
  }

  const result = validateProfile(parseStored(target), { canMedia: true, trustLinks: true });
  if (!result.ok) return json({ ok: false, error: 'invalid_profile', message: result.errors[0], errors: result.errors }, 422);
  const level = await levelFor(env, h.user_id, existing);
  const saved = await saveProfile(env, { userId: h.user_id, profile: result.profile, level, actor: 'admin', action: 'revert', ip, existing });
  return json({ ok: true, changed: saved.changed, version: saved.version });
}

async function sendBackupNow(env) {
  if (isManual(env)) return fail(404, 'not_available', 'Backups are downloaded by the agent script (or with the download button) in manual mode.');
  const r = await runBackup(env, { force: true });
  if (!r.ok) return fail(502, 'backup_failed', r.detail || 'The backup could not be sent.', { status: r.status });
  return json({ ok: true, status: r.status, detail: r.detail });
}

async function exportAll(env) {
  const backup = await buildBackup(env, { includeHistory: true });
  await recordBackup(env, 'the admin (export)', backup);
  const day = new Date().toISOString().slice(0, 10);
  return new Response(JSON.stringify(backup), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="profile-customizer-export-${day}.json"`,
      'cache-control': 'no-store',
    },
  });
}

async function restore(request, env) {
  const parsed = await readJson(request, 8 * 1024 * 1024);
  if (parsed.error) return fail(400, parsed.error, parsed.error === 'too_large' ? 'That backup is too large.' : 'Bad request.');
  const mode = parsed.value.mode === 'replace' ? 'replace' : 'merge';
  const decoded = await decodeBackupText(parsed.value.text);
  if (decoded.error) return fail(422, 'bad_backup', decoded.error);
  try {
    const result = await restoreBackup(env, decoded.backup, mode);
    return json({ ok: true, mode, ...result });
  } catch (err) {
    console.error('restore failed', err && err.stack ? err.stack : err);
    if (err instanceof PartialRestoreError) return fail(500, 'restore_failed', err.message);
    return fail(500, 'restore_failed', `Nothing was restored: all data is still as it was before. You can safely run the same restore again. Reason: ${err.message}`);
  }
}

async function resetPasskey(env, id) {
  const r = await env.KEYS_DB.prepare('DELETE FROM passkeys WHERE user_id = ?').bind(id).run();
  return json({ ok: true, deleted: (r.meta && r.meta.changes) || 0 });
}

// ---------------------------------------------------------------- automatic passkeys

async function autoTest(env) {
  if (!isManual(env)) return fail(404, 'not_available', 'Automatic passkeys belong to the manual verification mode.');
  const check = await runCheck(env);
  return json({ ok: true, ...check, passed: check.ok });
}

async function autoSwitch(request, env, origin) {
  if (!isManual(env)) return fail(404, 'not_available', 'Automatic passkeys belong to the manual verification mode.');
  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  if (typeof parsed.value.on !== 'boolean') return fail(400, 'bad_value', 'on must be true or false.');
  if (parsed.value.on) {
    if (!botConfigured(env)) return fail(409, 'not_configured', 'Set the BOT_USERNAME and BOT_API_KEY secrets of the Worker first (the setup guide shows how).');
    // It only switches on when the connection test passes right now, so "on" always means "it worked a moment ago".
    const check = await runCheck(env);
    if (!check.ok) {
      const bad = check.steps.find((x) => !x.ok);
      return fail(502, 'check_failed', `Not switched on. ${bad.name}: ${bad.detail}`, { steps: check.steps });
    }
    await rememberOrigin(env, origin);
    await clearTrip(env);
    await setSetting(env, 'auto_mode', 'on');
  } else {
    await setSetting(env, 'auto_mode', 'off');
    await clearTrip(env);
  }
  return json(await autoState(env));
}

async function autoRun(env, origin) {
  if (!isManual(env)) return fail(404, 'not_available', 'Automatic passkeys belong to the manual verification mode.');
  if (!(await autoEnabled(env))) return fail(409, 'auto_off', 'Automatic passkeys are off. Switch them on first.');
  const r = await autoDrain(env, origin, { max: 10 });
  return json({ ...r, state: await autoState(env) });
}

async function testDmail(request, env) {
  // Manual mode may send a test dmail as soon as the sending account is set up (it is what the automatic passkeys use).
  if (isManual(env) && !botConfigured(env)) return fail(404, 'not_available', 'Test dmails need the BOT_USERNAME and BOT_API_KEY secrets.');
  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const v = parsed.value;
  let toId = toUserId(v.to_id) || adminId(env);
  let toName = null;
  if (typeof v.to_name === 'string' && v.to_name.trim()) {
    const { user, error } = await getUserByName(env, v.to_name);
    if (error) return fail(502, 'danbooru_unreachable', `Could not look up that name on Danbooru: ${why(error)}.`);
    if (!user) return fail(404, 'no_such_user', 'No Danbooru user has that name.');
    toId = user.id;
    toName = user.name;
  } else {
    const { user } = await getUserById(env, toId);
    toName = user ? user.name : null;
  }
  const sent = await sendDmail(
    env,
    toId,
    'test dmail from the profile customizer server',
    'This is a test dmail from the Danbooru Profile Customizer server. If you can read this, the bot account works.\n\nNo passkey was created.'
  );
  if (!sent.ok) return fail(sent.status === 429 ? 503 : 502, 'dmail_failed', sent.message || 'The dmail could not be sent.');
  return json({ ok: true, to_id: toId, to_name: toName });
}


async function backupFile(env) {
  const backup = await buildBackup(env, { includeHistory: true });
  await recordBackup(env, 'the admin (backup file)', backup);
  const day = new Date().toISOString().slice(0, 10);
  return new Response(`DPC1.1.1.${await encodeBackup(backup)}\n`, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="dpc-backup-${day}.txt"`,
      'cache-control': 'no-store',
    },
  });
}

// ---------------------------------------------------------------- members: read-only browsing

async function browseProfiles(env, url) {
  const { limit, offset } = page_(url, 24, 100);
  const q = (url.searchParams.get('q') || '').trim();
  let where = 'WHERE disabled = 0';
  const binds = [];
  if (q) {
    if (/^\d{1,12}$/.test(q)) {
      where += ' AND (user_id = ? OR user_name LIKE ?)';
      binds.push(Number(q), `%${q}%`);
    } else {
      where += " AND user_name LIKE ? ESCAPE '\\'";
      binds.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
    }
  }
  const rows = await env.PROFILES_DB.prepare(`SELECT user_id, user_name, version, updated_at, data FROM profiles ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
    .bind(...binds, limit, offset)
    .all();
  const total = (await env.PROFILES_DB.prepare(`SELECT COUNT(*) AS n FROM profiles ${where}`).bind(...binds).first()).n;
  await healNames(env, rows.results);
  const verified = await verifiedAmong(env, rows.results.map((r) => r.user_id));
  return json({
    ok: true,
    total,
    rows: rows.results.map((r) => {
      const p = parseStored(r.data);
      return { user_id: r.user_id, user_name: r.user_name, version: r.version, updated_at: r.updated_at, bio_preview: p.bio.slice(0, 140), pfp: p.pfp || '', has_bgm: !!p.bgm, verified: verified.has(r.user_id) };
    }),
  });
}

async function browseOne(env, id) {
  const row = await getProfileRow(env, id);
  if (!row || row.disabled) return fail(404, 'no_profile', 'That user has no public profile.');
  return json({ ok: true, user_id: id, user_name: row.user_name, version: row.version, updated_at: row.updated_at, verified: await isVerified(env, id), profile: parseStored(row.data) });
}

// ---------------------------------------------------------------- members: edit your own profile fields

const FORM_FIELDS = ['bio', 'pfp', 'banner_left', 'banner_right', 'banner_top', 'highlights', 'bgm', 'pfp_src', 'banner_left_src', 'banner_right_src', 'banner_top_src', 'bgm_src'];

async function mineGet(env, userId) {
  let row = await getProfileRow(env, userId);
  if (row && (await isTemp(env, userId))) row = null; // a temporary profile made by the admin is not the member's: the form starts empty
  const level = await levelFor(env, userId, row);
  const canMedia = canMediaFor(env, level.level);
  return json({
    ok: true,
    user_id: userId,
    user_name: level.name,
    version: row ? row.version : 0,
    disabled: !!(row && row.disabled),
    profile: row ? parseStored(row.data) : { ...EMPTY_PROFILE, highlights: [] },
    can_gif: canMedia,
    can_bgm: canMedia,
  });
}

// Only the known fields can be set from the site; everything else stored in the profile (newer script fields) is kept as it is.
async function minePut(request, env, userId) {
  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const input = parsed.value.profile;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'bad_profile', 'profile must be an object.');
  const found = await getProfileRow(env, userId);
  const row = found && !(await isTemp(env, userId)) ? found : null; // nothing of a temporary profile is carried over
  const next = row ? parseStored(row.data) : { ...EMPTY_PROFILE, highlights: [] };
  for (const k of FORM_FIELDS) if (input[k] !== undefined) next[k] = input[k];
  return saveOwn(env, { userId, ip: clientIp(request), profile: next, nameHint: null, actor: 'user' });
}

// ---------------------------------------------------------------- passkey requests, grants, switches

async function getSettings(env) {
  return json({ ok: true, verification: (await verificationOn(env)) ? 'on' : 'off' });
}

async function putSettings(request, env) {
  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const v = parsed.value;
  if (v.verification !== undefined) {
    if (v.verification !== 'on' && v.verification !== 'off') return fail(400, 'bad_value', 'verification must be "on" or "off".');
    await setSetting(env, 'verification', v.verification);
  }
  return getSettings(env);
}

async function requestsList(env, url) {
  const { limit, offset } = page_(url, 50, 200);
  const r = await listRequests(env, { limit, offset });
  return json({ ok: true, ...r });
}

function composeUrl(env, userId, mail) {
  const base = String(env.DANBOORU_BASE || 'https://danbooru.donmai.us').replace(/\/+$/, '');
  const q = (k, v) => `dmail%5B${k}%5D=${encodeURIComponent(v)}`;
  return `${base}/dmails/new?${q('to_id', String(userId))}&${q('title', mail.subject)}&${q('body', mail.body)}`;
}

// The admin issues a passkey by hand (when the agent script is not running). The passkey is returned once.
async function requestsIssue(request, env, origin) {
  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const uid = toUserId(parsed.value.user_id);
  if (!uid) return fail(400, 'bad_user_id', 'A Danbooru user ID is required.');
  const req = await getRequest(env, uid);
  if (!req) await ensureRequest(env, uid, cleanName(parsed.value.user_name));
  else if (req.status === 'sent') {
    const has = await env.KEYS_DB.prepare('SELECT 1 AS x FROM passkeys WHERE user_id = ?').bind(uid).first();
    if (has) return fail(409, 'already_sent', 'A passkey was already sent to that user. Reset it first if they lost it.');
    await setRequestStatus(env, uid, 'pending');
  } else if (req.status === 'dismissed' || req.status === 'failed') await setRequestStatus(env, uid, 'pending');
  const r = await issueFor(env, uid, 'admin', origin);
  if (!r.ok) return fail(r.status, r.error, r.message);
  // A hand-issued passkey knows nothing about the person yet: give their profile the typed name now, and ask the agent script
  // (the only part that can reach Danbooru) to read the real name and level the next time it runs.
  await healNames(env, [{ user_id: uid, user_name: null }]);
  await requestLevelRefresh(env, uid);
  return json({ ...r, compose_url: composeUrl(env, uid, { subject: r.subject, body: r.body }) });
}

async function requestsAction(env, id, action) {
  const req = await getRequest(env, id);
  if (!req) return fail(404, 'no_request', 'That user has no passkey request.');
  if (action === 'sent') {
    const r = await markSent(env, id);
    return r.ok ? json({ ok: true }) : fail(r.status, r.error, r.message);
  }
  // A passkey that was issued but never delivered is useless: remove it so the user can ask again.
  if (req.status === 'issued' || req.status === 'failed') await env.KEYS_DB.prepare('DELETE FROM passkeys WHERE user_id = ?').bind(id).run();
  const r = await setRequestStatus(env, id, action === 'dismiss' ? 'dismissed' : 'pending');
  return r.ok ? json({ ok: true }) : fail(r.status, r.error, r.message);
}

async function setGrant(request, env, id) {
  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const g = await setMediaByAdmin(env, id, !!parsed.value.media);
  return json({ ok: true, media: !!g.media, source: g.source });
}
