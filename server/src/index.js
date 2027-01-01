// Danbooru Profile Customizer: Cloudflare Worker entry point (public API + admin).

import { handleAdmin } from './admin.js';
import { handleAgent } from './agent.js';
import { runBackup } from './backup.js';
import { probeDanbooru } from './danbooru.js';
import { canMediaFor, issuePasskey, levelFor, verifyPasskey } from './auth.js';
import { getGrant, isManual, isVerified, requestLevelRefresh, verificationOn } from './grants.js';
import { editorCheck, editorEnter, editorHousekeeping, editorProfile, editorSave } from './editor.js';
import { communityOffer, saveOwn } from './own.js';
import { suggestCancel, suggestCreate, suggestDraft, suggestList, suggestProfiles, suggestVoters, suggestVote, suggestionHousekeeping, suggestionInfo, resolveSuggestionsIfDue } from './suggest.js';
import { forumCall } from './forum.js';
import { likeProfile, ownVisitors, visitProfile } from './visits.js';
import { activeLimit, deleteComment, friendAction, ownFriends, postComment, postReport, publicCommentFeed, publicComments, publicFriends, publicNames, relationTo, reportComment, saveSettings, settingsOf } from './social.js';
import { cleanName, contactLine, queuePasskeyRequest, statusInfo } from './manual.js';
import { autoDrain, deliver as autoDeliver } from './autosend.js';
import { autoEnabled, savedOrigin } from './autostate.js';
import { ensureSchema } from './schema.js';
import { deleteProfile, getProfileRow, isTemp, publicView, saveProfile, updateLevel } from './store.js';
import { hasProgress, publicCandidates, publicTagProgress, scanTick } from './scanner.js';
import { publicCensus, publicCensusList, publicCensusTag, publicCensusWant } from './census.js';
import { checkAdv, createAdv, deleteAdv, mineAdv, previewAdv, publicAdvList } from './advbadges.js';
import { censusPageResponse } from './census_page.js';
import { deleteEmoji, publicEmojiRead, saveEmoji } from './emoji.js';
import { READ_ONLY_POSTS, dailyLimit, overLimit, readOnly, refuseWrite } from './readonly.js';
import { assetIdsOf } from './validate.js';
import { assetView, getAssets, publicAssets, publicHistory, publicSave } from './assets.js';
import { getBadges, listDefs, publicSaveBadges, publicScan } from './badges.js';
import { publicMedalHolders, publicMedals } from './medalboard.js';
import { authBurList, getTagBadges, publicBurCount, publicBurList, publicBurRequest, publicBurVote, publicBurVoters, publicClaim, publicMine, publicRelease, publicTagBadges, publicTagHolders, publicTagRules, publicVisibility, resolveIfDue, tagBadgeHousekeeping } from './tagbadges.js';
import { CORS_HEADERS, clientIp, fail, json, maybeCleanup, rateLimit, rateLimitInMemory, rateLimitPeek, readJson, toUserId, tooMany, withCors } from './util.js';

const SCAN_CRON = '* * * * *';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      // The old address of the database page.
      if (path === '/admin' && request.method === 'GET') return Response.redirect(url.origin + '/database', 302);

      if (path === '/database' || path.startsWith('/database/')) {
        await ensureSchema(env);
        return await handleAdmin(request, env, url, path);
      }

      if (path.startsWith('/api/')) {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
        await ensureSchema(env);
        // Read-only mode (the admin's maintenance switch): every change is refused, reading keeps working.
        if (request.method !== 'GET' && request.method !== 'HEAD' && !READ_ONLY_POSTS.has(path)) {
          const ro = await readOnly(env);
          if (ro.on) return withCors(refuseWrite(ro));
        }
        ctx?.waitUntil?.(maybeCleanup(env.KEYS_DB).catch(() => {}));
        if (path.startsWith('/api/agent/')) return await handleAgent(request, env, path, url.origin);
        return withCors(await handleApi(request, env, path, ctx, url.origin));
      }

      // The uploader counts of the tags (2.2.1): a public page, no login.
      if (path === '/uploaders' && request.method === 'GET') return censusPageResponse(env);

      if (path === '/') {
        return new Response('Danbooru Profile Customizer server is running. Database: /database', {
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        });
      }
      return fail(404, 'not_found', 'Not found.');
    } catch (err) {
      console.error('unhandled', err && err.stack ? err.stack : err);
      if (dailyLimit(err)) return withCors(overLimit(dailyLimit(err)));
      return withCors(fail(500, 'server_error', 'Something went wrong on the server.'));
    }
  },

  // Cron trigger, daily. Manual mode: housekeeping only (the agent script downloads the backups).
  // Bot mode: weekly database copy by dmail (see backup.js).
  async scheduled(event, env, ctx) {
    await ensureSchema(env);
    const ro = await readOnly(env);
    // The scan bot's cron fires every minute and only does its small slice of work (the daily trigger below does the housekeeping).
    if (event && event.cron === SCAN_CRON) {
      ctx.waitUntil(scanTick(env).catch((err) => console.error('scan tick failed', err && err.stack ? err.stack : err)));
      return;
    }
    // Read-only mode: nothing is changed, only the backup (it is a copy, not a change) is still sent.
    if (ro.on) {
      if (!isManual(env)) ctx.waitUntil(runBackup(env).catch((err) => console.error('backup failed', err && err.stack ? err.stack : err)));
      return;
    }
    // Both modes: decide the badge votes that ended (a vote is also decided the next time somebody looks at it).
    ctx.waitUntil(tagBadgeHousekeeping(env).catch((err) => console.error('badge housekeeping failed', err && err.stack ? err.stack : err)));
    ctx.waitUntil(editorHousekeeping(env).catch((err) => console.error('editor housekeeping failed', err && err.stack ? err.stack : err)));
    ctx.waitUntil(suggestionHousekeeping(env).catch((err) => console.error('suggestion housekeeping failed', err && err.stack ? err.stack : err)));
    if (isManual(env)) {
      ctx.waitUntil(housekeeping(env).catch((err) => console.error('housekeeping failed', err && err.stack ? err.stack : err)));
      // Automatic passkeys (only when the admin switched them on): whatever is still waiting gets another try.
      ctx.waitUntil(
        savedOrigin(env)
          .then((origin) => autoDrain(env, origin || null, { max: 10 }))
          .catch((err) => console.error('automatic passkeys failed', err && err.stack ? err.stack : err))
      );
      return;
    }
    ctx.waitUntil(
      runBackup(env).catch((err) => {
        console.error('backup failed', err && err.stack ? err.stack : err);
      })
    );
  },
};

async function housekeeping(env) {
  const t = Math.floor(Date.now() / 1000);
  await env.KEYS_DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(t - 86400).run();
  await env.KEYS_DB.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').bind(t).run();
}

async function handleApi(request, env, path, ctx, origin) {
  const method = request.method;

  if (path === '/api/status' && method === 'GET') {
    const rl = rateLimitInMemory(env, `status:ip:${clientIp(request)}`, 120, 60);
    if (!rl.ok) return tooMany(rl.retryAfter);
    return json({ ...(await statusInfo(env, origin)), read_only: (await readOnly(env)).on });
  }

  if (path === '/api/health' && method === 'GET') {
    const ro = await readOnly(env);
    if (ro.limit) return overLimit(ro.limit);
    const out = { ok: true, name: 'danbooru-profile-customizer', time: Date.now(), read_only: ro.on };
    if (new URL(request.url).searchParams.get('deep')) {
      const rl = await rateLimit(env.KEYS_DB, `probe:ip:${clientIp(request)}`, 10, 3600);
      if (!rl.ok) return tooMany(rl.retryAfter);
      out.danbooru = await probeDanbooru(env);
    }
    return json(out);
  }

  const m = /^\/api\/profile\/(\d{1,12})$/.exec(path);
  if (m && method === 'GET') return getProfile(request, env, Number(m[1]));

  // Asset tagging (script 1.5.0): look up records, read the history of one.
  if (path === '/api/assets' && method === 'GET') return publicAssets(request, env, new URL(request.url), clientIp(request));
  const h = /^\/api\/asset\/(\d{1,12})\/history$/.exec(path);
  if (h && method === 'GET') return publicHistory(env, new URL(request.url), clientIp(request), Number(h[1]));

  // Emojis (2.4.0): the custom ones, the badges as emojis, and who holds which badge.
  if ((path === '/api/emojis' || path === '/api/emojis/held') && method === 'GET') return publicEmojiRead(env, path, new URL(request.url), clientIp(request));

  // Advanced badges (2.5.0): badges for a search of several terms.
  if (path === '/api/adv-badges' && method === 'GET') {
    const rl = rateLimitInMemory(env, `read:ip:${clientIp(request)}`, 600, 60);
    if (!rl.ok) return tooMany(rl.retryAfter);
    return publicAdvList(env);
  }

  // Tag badges and badge update requests (script 1.7.0), public reading.
  if ((path === '/api/tag-badges' || path === '/api/tag-badges/holders' || path === '/api/bur' || path === '/api/bur/count' || path === '/api/tag-rules') && method === 'GET') {
    const rl = rateLimitInMemory(env, `read:ip:${clientIp(request)}`, 600, 60);
    if (!rl.ok) return tooMany(rl.retryAfter);
    const withBadges = new URL(request.url).searchParams.get('badges') === '1'; // 2.3.0: the script that knows the "make it a badge" votes asks for them
    if (path === '/api/bur/count') return publicBurCount(env, withBadges);
    if (path === '/api/tag-rules') return publicTagRules(env);
    if (path === '/api/tag-badges/holders') return publicTagHolders(env, new URL(request.url));
    return path === '/api/bur' ? publicBurList(env, withBadges, new URL(request.url).searchParams.get('older'), new URL(request.url).searchParams.get('per')) : publicTagBadges(env, new URL(request.url));
  }

  // Who voted what on a badge request (2.3.0), public like the votes themselves.
  const burV = /^\/api\/bur\/(\d{1,12})\/voters$/.exec(path);
  if (burV && method === 'GET') {
    const rl = rateLimitInMemory(env, `read:ip:${clientIp(request)}`, 600, 60);
    if (!rl.ok) return tooMany(rl.retryAfter);
    return publicBurVoters(env, Number(burV[1]));
  }

  // The public medal board (2.3.0): the medals, how many people reached each level, and who they are. Only reading: nobody can ask for a change to a medal.
  const medalRoute = /^\/api\/medals(?:\/([^/]{1,64})\/holders)?$/.exec(path);
  if (medalRoute && method === 'GET') {
    const rl = rateLimitInMemory(env, `read:ip:${clientIp(request)}`, 600, 60);
    if (!rl.ok) return tooMany(rl.retryAfter);
    return medalRoute[1] ? publicMedalHolders(env, medalRoute[1], new URL(request.url)) : publicMedals(env);
  }

  // The tag census (2.2.1): how many different people uploaded a tag (public reading; the script asks the bot for the tags it needs with a passkey).
  if ((path === '/api/tag-census' || path === '/api/tag-census/list' || /^\/api\/tag-census\/[^/]+$/.test(path)) && method === 'GET') {
    const rl = rateLimitInMemory(env, `read:ip:${clientIp(request)}`, 600, 60);
    if (!rl.ok) return tooMany(rl.retryAfter);
    const u = new URL(request.url);
    if (path === '/api/tag-census') return publicCensus(env, u);
    if (path === '/api/tag-census/list') return publicCensusList(env, u);
    let tag = path.slice('/api/tag-census/'.length);
    try { tag = decodeURIComponent(tag); } catch (e) { tag = ''; }
    return publicCensusTag(env, tag, new URL(request.url));
  }

  // The badge progress of a person (2.2.0): public, read by the "Badge progress" window and the /database site.
  const prog = /^\/api\/tag-progress\/(\d{1,12})$/.exec(path);
  if (prog && method === 'GET') {
    const rl = rateLimitInMemory(env, `read:ip:${clientIp(request)}`, 600, 60);
    if (!rl.ok) return tooMany(rl.retryAfter);
    return publicTagProgress(env, Number(prog[1]));
  }

  // What the scan bot found for a person: tag badges they can take (2.2.0).
  const cand = /^\/api\/tag-candidates\/(\d{1,12})$/.exec(path);
  if (cand && method === 'GET') {
    const rl = rateLimitInMemory(env, `read:ip:${clientIp(request)}`, 600, 60);
    if (!rl.ok) return tooMany(rl.retryAfter);
    return publicCandidates(env, Number(cand[1]));
  }

  // Profile suggestions for people without the script, public reading.
  if ((path === '/api/suggest' || path === '/api/suggest/profiles' || /^\/api\/suggest\/\d{1,12}\/voters$/.test(path)) && method === 'GET') {
    const rl = rateLimitInMemory(env, `read:ip:${clientIp(request)}`, 600, 60);
    if (!rl.ok) return tooMany(rl.retryAfter);
    const u = new URL(request.url);
    if (path === '/api/suggest') return suggestList(env, toUserId(u.searchParams.get('target')));
    if (path === '/api/suggest/profiles') return suggestProfiles(env, u);
    return suggestVoters(env, Number(path.split('/')[3]));
  }

  // Names, friends and profile comments (script 1.9.0), public reading.
  if (path === '/api/names' && method === 'GET') return publicNames(env, new URL(request.url), clientIp(request));
  const f = /^\/api\/friends\/(\d{1,12})$/.exec(path);
  if (f && method === 'GET') return publicFriends(env, clientIp(request), Number(f[1]));
  const c = /^\/api\/comments\/(\d{1,12})$/.exec(path);
  if (c && method === 'GET') return publicComments(env, clientIp(request), Number(c[1]), new URL(request.url));
  if (path === '/api/comment-feed' && method === 'GET') return publicCommentFeed(env, clientIp(request), new URL(request.url));

  if (method !== 'POST') return fail(405, 'method_not_allowed', 'Method not allowed.');

  switch (path) {
    case '/api/passkey/request':
      return requestPasskey(request, env, ctx, origin);
    case '/api/me':
      return me(request, env);
    case '/api/profile':
      return saveOwnProfile(request, env);
    case '/api/profile/delete':
      return deleteOwnProfile(request, env);
    case '/api/asset':
      return saveAssetRecord(request, env);
    case '/api/badges':
      return saveOwnBadges(request, env);
    case '/api/scan':
      return scanBadges(request, env);
    case '/api/tag-census/want':
      return censusWantCall(request, env);
    case '/api/tag-badge/claim':
    case '/api/tag-badge/release':
    case '/api/tag-badge/mine':
    case '/api/tag-badge/visibility':
    case '/api/bur/list':
    case '/api/bur/request':
    case '/api/bur/vote':
      return tagBadgeCall(request, env, path);
    case '/api/editor/enter':
    case '/api/editor/check':
    case '/api/editor/profile':
    case '/api/editor/save':
      return editorCall(request, env, path);
    case '/api/social/friends':
    case '/api/social/relation':
    case '/api/social/friend':
    case '/api/social/settings':
    case '/api/social/comment':
    case '/api/social/comment/delete':
    case '/api/social/comment/report':
    case '/api/social/report':
    case '/api/social/settings-read':
    case '/api/social/like':
    case '/api/social/visitors':
      return socialCall(request, env, path);
    case '/api/visit':
      return visitCall(request, env);
    case '/api/forum/list':
    case '/api/forum/topic':
    case '/api/forum/mentions':
    case '/api/forum/mine':
    case '/api/forum/unread':
    case '/api/forum/create':
    case '/api/forum/reply':
    case '/api/forum/edit':
    case '/api/forum/delete': {
      const auth = await authenticate(request, env);
      if (auth.response) return auth.response;
      return forumCall(env, auth, path, cleanName(auth.body.user_name), (await readOnly(env)).on);
    }
    case '/api/adv-badges/preview':
    case '/api/adv-badges/create':
    case '/api/adv-badges/mine':
    case '/api/adv-badges/delete':
    case '/api/adv-badges/check': {
      const auth = await authenticate(request, env);
      if (auth.response) return auth.response;
      if (path === '/api/adv-badges/preview') return previewAdv(env, auth, auth.body);
      if (path === '/api/adv-badges/create') return createAdv(env, auth, auth.body, auth.body.user_name);
      if (path === '/api/adv-badges/mine') return mineAdv(env, auth);
      if (path === '/api/adv-badges/delete') return deleteAdv(env, auth, auth.body);
      return checkAdv(env, auth, auth.body);
    }
    case '/api/emoji/save':
    case '/api/emoji/delete': {
      const auth = await authenticate(request, env);
      if (auth.response) return auth.response;
      return path === '/api/emoji/save' ? saveEmoji(env, auth, auth.body) : deleteEmoji(env, auth, auth.body);
    }
    case '/api/suggest/list':
    case '/api/suggest/draft':
    case '/api/suggest/create':
    case '/api/suggest/vote':
    case '/api/suggest/cancel': {
      const auth = await authenticate(request, env);
      if (auth.response) return auth.response;
      if (path === '/api/suggest/list') return suggestList(env, toUserId(auth.body.target_id), auth.verified ? auth.userId : null);
      if (path === '/api/suggest/draft') return suggestDraft(env, auth, auth.body, cleanName(auth.body.target_name));
      if (path === '/api/suggest/create') return suggestCreate(env, auth, auth.body, cleanName(auth.body.target_name));
      return path === '/api/suggest/vote' ? suggestVote(env, auth, auth.body) : suggestCancel(env, auth, auth.body);
    }
    case '/api/level/refresh':
      return refreshLevel(request, env, origin);
    default:
      return fail(404, 'not_found', 'Not found.');
  }
}

// ---------------------------------------------------------------- public: read

async function getProfile(request, env, userId) {
  const ip = clientIp(request);
  const rl = rateLimitInMemory(env, `read:ip:${ip}`, 600, 60);
  if (!rl.ok) return tooMany(rl.retryAfter);

  await resolveSuggestionsIfDue(env);
  const row = await getProfileRow(env, userId);
  if (row && row.disabled) return json({ ok: true, user_id: userId, profile: null, disabled: true });
  // A temporary profile (made by the admin for somebody who has not registered, 1.8.0) is shown like any profile; the viewer's script is told.
  const temp = row ? await isTemp(env, userId) : false;
  // Somebody without a profile of their own can get suggestions from others.
  const suggestions = !row || temp ? await suggestionInfo(env, userId) : null;
  // Medals and badges (script 1.6.0) also exist for people without a profile: their own data, or the temporary profile a visitor made.
  // Own data wins; otherwise the numbers a visitor read for them are shown (2.1.0: also for people who have a profile but never sent their own).
  const badges = await getBadges(env, userId);
  const medal_defs = await listDefs(env);
  // Tag badges (1.7.0): a finished BUR vote is decided first, so the name and icon shown are the current ones.
  await resolveIfDue(env);
  const tag_badges = await getTagBadges(env, userId);
  // 2.2.0: the "Badge progress" window only has something to show when the bot has numbers for the person
  const has_progress = await hasProgress(env, userId);
  if (!row) return json({ ok: true, user_id: userId, profile: null, badges, medal_defs, tag_badges, has_progress, ...suggestions });
  const view = publicView(env, row);
  // The tag records of the assets this profile uses come along, so the viewer needs no second request for them.
  const records = await getAssets(env, assetIdsOf(view.profile));
  const assets = {};
  for (const [id, r] of records) assets[id] = assetView(r);
  return json({ ok: true, ...view, assets, badges, medal_defs, tag_badges, has_progress, ...(temp ? { temp: true } : {}), ...suggestions });
}

// ---------------------------------------------------------------- public: passkey

async function requestPasskey(request, env, ctx, origin) {
  const body = await readJson(request);
  if (body.error) return fail(400, body.error, 'Bad request.');
  const userId = toUserId(body.value.user_id);
  if (!userId) return fail(400, 'bad_user_id', 'A Danbooru user ID is required.');
  if (isManual(env)) return queuePasskeyRequest(env, ctx, userId, cleanName(body.value.user_name), clientIp(request), origin, { deliver: autoDeliver, drain: (e, o) => autoDrain(e, o, { max: 3 }) });
  return issuePasskey(env, userId, clientIp(request));
}

/** Shared by every endpoint that needs the passkey. Returns { userId, body } or { response }. */
async function authenticate(request, env) {
  const parsed = await readJson(request);
  if (parsed.error) return { response: fail(400, parsed.error, 'Bad request.') };
  const body = parsed.value;
  const userId = toUserId(body.user_id);
  if (!userId) return { response: fail(400, 'bad_user_id', 'A Danbooru user ID is required.') };
  const ip = clientIp(request);

  // Verification switched off by the admin: new people need no passkey, but accounts that already got theirs (verified) still do.
  if (!(await verificationOn(env)) && !(await isVerified(env, userId))) return { userId, body, ip, verified: false };

  if (typeof body.passkey !== 'string' || !body.passkey.trim()) {
    return { response: fail(401, 'passkey_required', 'Enter your passkey first.') };
  }

  const ipKey = `authfail:ip:${ip}`;
  const peek = await rateLimitPeek(env.KEYS_DB, ipKey, 20, 900);
  if (!peek.ok) return { response: tooMany(peek.retryAfter) };

  if (!(await verifyPasskey(env, userId, body.passkey))) {
    await rateLimit(env.KEYS_DB, ipKey, 20, 900);
    return { response: fail(403, 'bad_passkey', 'That passkey is not valid for this account.') };
  }
  return { userId, body, ip, verified: true };
}

// Verifies a passkey and returns the user's own profile and level info (used by the editor).
async function me(request, env) {
  const auth = await authenticate(request, env);
  if (auth.response) return auth.response;
  const row = await getProfileRow(env, auth.userId);
  const level = await levelFor(env, auth.userId, row, { nameHint: cleanName(auth.body.user_name) });
  if (row && level.refreshed) await updateLevel(env, auth.userId, level);
  const canMedia = canMediaFor(env, level.level);
  // A temporary profile the admin made for this person is not theirs: their editor starts empty and their first save replaces it.
  const temp = row ? await isTemp(env, auth.userId) : false;
  const mine = row && !temp ? row : null;
  const limit = await activeLimit(env, auth.userId);
  const limitUntil = limit ? limit.until : null;
  return json({
    ok: true,
    verified: auth.verified,
    user_id: auth.userId,
    user_name: level.name,
    level: level.level,
    level_string: level.level_string,
    can_gif: canMedia,
    can_bgm: canMedia,
    disabled: mine ? !!mine.disabled : false,
    profile: mine ? publicView(env, mine).profile : null,
    version: mine ? mine.version : 0,
    // What others put on their profile before they used the script: the editor offers to start from it.
    community_profile: temp ? await communityOffer(env, auth.userId, row, canMedia) : null,
    tag_badges: await getTagBadges(env, auth.userId, { all: true }), // the editor lists them, hidden ones too (1.7.0 / 2.0.0)
    limited_until: limitUntil, // an edit pause after a report (1.9.0), or null
    limit_reason: limit ? limit.reason : null,
    social: await settingsOf(env, auth.userId), // friend list public? comments on?
  });
}

// ---------------------------------------------------------------- public: write

async function saveOwnProfile(request, env) {
  const auth = await authenticate(request, env);
  if (auth.response) return auth.response;
  const { userId, body, ip } = auth;
  return saveOwn(env, { userId, ip, profile: body.profile, nameHint: cleanName(body.user_name), actor: auth.verified ? 'user' : 'unverified', adopt: body.adopt === true });
}

async function saveAssetRecord(request, env) {
  const auth = await authenticate(request, env);
  if (auth.response) return auth.response;
  return publicSave(env, auth, auth.body, cleanName(auth.body.user_name));
}

async function saveOwnBadges(request, env) {
  const auth = await authenticate(request, env);
  if (auth.response) return auth.response;
  return publicSaveBadges(env, auth, auth.body, cleanName(auth.body.user_name));
}

async function scanBadges(request, env) {
  const auth = await authenticate(request, env);
  if (auth.response) return auth.response;
  return publicScan(env, auth, auth.body, cleanName(auth.body.user_name));
}

// The script asks the bot to count the uploaders of tags it needs (2.2.1): needs the passkey like every write.
async function censusWantCall(request, env) {
  const auth = await authenticate(request, env);
  if (auth.response) return auth.response;
  return publicCensusWant(env, auth, auth.body);
}

// Tag badges and BUR (script 1.7.0): every write needs the passkey, like the other own-data calls.
async function tagBadgeCall(request, env, path) {
  const auth = await authenticate(request, env);
  if (auth.response) return auth.response;
  const nameHint = cleanName(auth.body.user_name);
  switch (path) {
    case '/api/tag-badge/claim':
      return publicClaim(env, auth, auth.body, nameHint);
    case '/api/tag-badge/release':
      return publicRelease(env, auth, auth.body);
    case '/api/tag-badge/mine':
      return publicMine(env, auth);
    case '/api/tag-badge/visibility':
      return publicVisibility(env, auth, auth.body);
    case '/api/bur/list':
      return authBurList(env, auth, auth.body && auth.body.badges === true, auth.body && auth.body.older, auth.body && auth.body.per);
    case '/api/bur/request':
      return publicBurRequest(env, auth, auth.body, nameHint);
    default:
      return publicBurVote(env, auth, auth.body);
  }
}

// Somebody opened a profile (2.5.0). No passkey is needed to be counted; a right one is what puts a name to the visit.
async function visitCall(request, env) {
  const parsed = await readJson(request.clone());
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const profileId = toUserId(parsed.value.profile_id);
  if (!profileId) return fail(400, 'bad_user_id', 'A Danbooru user ID is required.');
  const viewer = { id: toUserId(parsed.value.user_id), name: cleanName(parsed.value.user_name), verified: false };
  if (viewer.id && typeof parsed.value.passkey === 'string' && parsed.value.passkey.trim()) {
    const auth = await authenticate(request, env); // the same limits on wrong passkeys as everywhere else
    viewer.verified = !auth.response && auth.verified !== false;
    // an old passkey left on a device would be tried on every profile and use up the allowance for wrong ones: tell the script to forget it
    viewer.badPasskey = !!auth.response && auth.response.status === 403;
  }
  return visitProfile(env, clientIp(request), profileId, viewer, (await readOnly(env)).on);
}

// Friends, profile comments and reports (script 1.9.0): every write needs the passkey, like the other own-data calls.
async function socialCall(request, env, path) {
  const auth = await authenticate(request, env);
  if (auth.response) return auth.response;
  const nameHint = cleanName(auth.body.user_name);
  switch (path) {
    case '/api/social/friends':
      return ownFriends(env, auth);
    case '/api/social/relation': {
      const other = toUserId(auth.body.other);
      return other ? relationTo(env, auth, other) : fail(422, 'bad_user', 'Choose another user.');
    }
    case '/api/social/friend':
      return friendAction(env, auth, auth.body, nameHint);
    case '/api/social/settings':
      return saveSettings(env, auth, auth.body);
    case '/api/social/settings-read':
      return saveSettings(env, auth, {});
    case '/api/social/like':
      return likeProfile(env, auth, toUserId(auth.body.other), auth.body.on !== false);
    case '/api/social/visitors':
      return ownVisitors(env, auth);
    case '/api/social/comment':
      return postComment(env, auth, auth.body, nameHint);
    case '/api/social/comment/delete':
      return deleteComment(env, auth, auth.body);
    case '/api/social/comment/report':
      return reportComment(env, auth, auth.body, nameHint);
    default:
      return postReport(env, auth, auth.body, nameHint);
  }
}

// The hidden editor entrance (script 1.8.0): the key is exchanged for a session token, the token reads and saves any profile.
async function editorCall(request, env, path) {
  const parsed = await readJson(request);
  if (parsed.error) return fail(400, parsed.error, 'Bad request.');
  const ip = clientIp(request);
  switch (path) {
    case '/api/editor/enter':
      return editorEnter(env, ip, parsed.value);
    case '/api/editor/check':
      return editorCheck(env, ip, parsed.value);
    case '/api/editor/profile':
      return editorProfile(env, ip, parsed.value);
    default:
      return editorSave(env, ip, parsed.value);
  }
}

async function deleteOwnProfile(request, env) {
  const auth = await authenticate(request, env);
  if (auth.response) return auth.response;
  const existing = await getProfileRow(env, auth.userId);
  if (existing && (await isTemp(env, auth.userId))) return json({ ok: true, deleted: false }); // a temporary profile is the admin's, not theirs
  if (existing && existing.disabled) return fail(403, 'profile_disabled', 'This profile was disabled by the site admin.');
  const r = await deleteProfile(env, { userId: auth.userId, actor: auth.verified ? 'user' : 'unverified', ip: auth.ip, existing });
  return json({ ok: true, deleted: r.deleted });
}

// "Level refresh": re-checks the Danbooru level so a newly promoted user can unlock GIFs and BGM.
async function refreshLevel(request, env, origin) {
  const auth = await authenticate(request, env);
  if (auth.response) return auth.response;

  const rl = await rateLimit(env.KEYS_DB, `levelrefresh:uid:${auth.userId}`, 6, 600);
  if (!rl.ok) return tooMany(rl.retryAfter);

  const row = await getProfileRow(env, auth.userId);
  // Automatic passkeys on: the Worker reads the level right now. If Danbooru does not answer, the request is queued like in manual mode.
  if (isManual(env) && (await autoEnabled(env))) {
    const level = await levelFor(env, auth.userId, row, { force: true });
    if (!level.error) {
      const canMedia = canMediaFor(env, level.level);
      return json({ ok: true, level: level.level, level_string: level.level_string, can_gif: canMedia, can_bgm: canMedia });
    }
  }
  if (isManual(env)) {
    // The agent script re-checks the level on Danbooru on its next poll; the admin can also decide by hand.
    await requestLevelRefresh(env, auth.userId);
    const g = await getGrant(env, auth.userId);
    const canMedia = !!(g && g.media);
    const info = await statusInfo(env, origin);
    return json({
      ok: true,
      queued: true,
      level: g ? g.level : null,
      level_string: g && g.level_string ? g.level_string : null,
      can_gif: canMedia,
      can_bgm: canMedia,
      message: canMedia
        ? 'GIF and BGM are allowed for your account.'
        : `Your level will be checked soon. ${info.script_online ? 'Expect it within a few minutes.' : 'The admin checks by hand, so it can take 1-3 business days.'} ${contactLine(env)}`,
    });
  }
  const level = await levelFor(env, auth.userId, row, { force: true });
  if (level.error && !level.refreshed) {
    return fail(502, 'danbooru_unreachable', 'Could not reach Danbooru to check your level. Try again later.');
  }
  if (row) await updateLevel(env, auth.userId, level);
  const canMedia = canMediaFor(env, level.level);
  return json({ ok: true, level: level.level, level_string: level.level_string, can_gif: canMedia, can_bgm: canMedia });
}
