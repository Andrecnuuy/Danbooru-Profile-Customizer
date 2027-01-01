// Profile likes ("thumbs up") and profile visits (2.5.0).
//
//  * A like: one per verified person per profile, taken back by pressing again. Never your own.
//  * A visit: every opening of somebody else's profile by somebody who runs the script counts, so ten openings are ten visits.
//    profile_counts holds the total; profile_visits holds, per visitor, how often they came.
//  * visitor_id 0 is "anonymous". A visit is stored that way when the visitor or the owner browses privately at that moment, or when
//    the visitor has no verified account. Nothing that could tell who it was is kept then, so switching the option off later shows nothing.

import { fail, json, now, rateLimit, rateLimitInMemory, tooMany } from './util.js';
import { peopleInfo, settingsOf, shapeField } from './social.js';

const LIST_MAX = 100;

async function likeCount(env, profileId) {
  const r = await env.PROFILES_DB.prepare('SELECT COUNT(*) AS n FROM profile_likes WHERE profile_id = ?').bind(profileId).first();
  return r ? r.n : 0;
}

async function visitCount(env, profileId) {
  const r = await env.PROFILES_DB.prepare('SELECT visits FROM profile_counts WHERE user_id = ?').bind(profileId).first();
  return r ? r.visits : 0;
}

/** The numbers this site counts itself. Medals can be made of them. */
export async function siteStats(env, userId) {
  const r = await env.PROFILES_DB.prepare(
    `SELECT (SELECT COUNT(*) FROM friends WHERE a_id = ?) + (SELECT COUNT(*) FROM friends WHERE b_id = ?) AS friend_count,
            (SELECT COUNT(*) FROM profile_likes WHERE profile_id = ?) AS like_count,
            COALESCE((SELECT visits FROM profile_counts WHERE user_id = ?), 0) AS visit_count`
  ).bind(userId, userId, userId, userId).first();
  return r ? { friend_count: r.friend_count, like_count: r.like_count, visit_count: r.visit_count } : {};
}

/**
 * Somebody opened a profile. `viewer` = { id, name, verified }: id is null for a visitor who is not logged in, and verified means the
 * passkey was right. Counts the visit (not your own, not in read-only mode) and answers with what the profile shows.
 */
export async function visitProfile(env, ip, profileId, viewer, readOnlyOn) {
  const rl = rateLimitInMemory(env, `read:ip:${ip}`, 600, 60);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const own = !!viewer.id && viewer.id === profileId;
  // the second limit only stops a loop from filling the counter: real visits stay far below it
  if (!own && !readOnlyOn && rateLimitInMemory(env, `visit:${ip}:${profileId}`, 30, 600).ok && rateLimitInMemory(env, `visit:${ip}`, 120, 60).ok) {
    let visitor = 0;
    if (viewer.verified) {
      const [mine, theirs] = [await settingsOf(env, viewer.id), await settingsOf(env, profileId)];
      if (!mine.visit_private && !theirs.visit_private) visitor = viewer.id;
    }
    const t = now();
    await env.PROFILES_DB.batch([
      env.PROFILES_DB.prepare(
        `INSERT INTO profile_visits (profile_id, visitor_id, visitor_name, visits, last_at) VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(profile_id, visitor_id) DO UPDATE SET visits = visits + 1, visitor_name = COALESCE(excluded.visitor_name, visitor_name), last_at = excluded.last_at`
      ).bind(profileId, visitor, visitor ? viewer.name || null : null, t),
      env.PROFILES_DB.prepare('INSERT INTO profile_counts (user_id, visits) VALUES (?, 1) ON CONFLICT(user_id) DO UPDATE SET visits = visits + 1').bind(profileId),
    ]);
  }
  const out = { ok: true, user_id: profileId, visits: await visitCount(env, profileId), likes: await likeCount(env, profileId) };
  if (viewer.badPasskey) out.bad_passkey = true;
  if (viewer.verified && !own) out.liked = !!(await env.PROFILES_DB.prepare('SELECT 1 AS x FROM profile_likes WHERE profile_id = ? AND liker_id = ?').bind(profileId, viewer.id).first());
  return json(out);
}

/** Gives (on) or takes back a thumbs up on `body.other`. */
export async function likeProfile(env, auth, other, on) {
  if (!auth.verified) return fail(403, 'verification_required', 'This needs a verified account (a passkey).');
  if (!other || other === auth.userId) return fail(422, 'bad_user', 'Choose another user.');
  const limit = await rateLimit(env.KEYS_DB, `like:uid:${auth.userId}`, 60, 3600);
  if (!limit.ok) return tooMany(limit.retryAfter);
  if (on) await env.PROFILES_DB.prepare('INSERT OR IGNORE INTO profile_likes (profile_id, liker_id, created_at) VALUES (?, ?, ?)').bind(other, auth.userId, now()).run();
  else await env.PROFILES_DB.prepare('DELETE FROM profile_likes WHERE profile_id = ? AND liker_id = ?').bind(other, auth.userId).run();
  return json({ ok: true, liked: !!on, likes: await likeCount(env, other) });
}

/** Who visited your own profile: the most frequent first, everybody who was not to be named together as one number. */
export async function ownVisitors(env, auth) {
  if (!auth.verified) return fail(403, 'verification_required', 'This needs a verified account (a passkey).');
  const me = auth.userId;
  const rows = (await env.PROFILES_DB.prepare(
    'SELECT visitor_id AS id, visitor_name AS name, visits, last_at FROM profile_visits WHERE profile_id = ? AND visitor_id > 0 ORDER BY visits DESC, last_at DESC LIMIT ?'
  ).bind(me, LIST_MAX).all()).results || [];
  const anon = await env.PROFILES_DB.prepare('SELECT visits FROM profile_visits WHERE profile_id = ? AND visitor_id = 0').bind(me).first();
  const info = await peopleInfo(env, rows.map((r) => r.id));
  return json({
    ok: true,
    total: await visitCount(env, me),
    anonymous: anon ? anon.visits : 0,
    visitors: rows.map((r) => {
      const p = info.get(r.id) || {};
      return { id: r.id, name: p.name || r.name || null, pfp: p.pfp || null, pfp_src: p.pfp_src || null, bday: p.bday || null, ...shapeField(p.pfp_shape), visits: r.visits, last_at: r.last_at };
    }),
  });
}
