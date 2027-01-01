// Profile suggestions: somebody with a passkey proposes a customization for a person who does not use the script, and everybody with a passkey votes
// for a while (a week unless changed). With a good enough score (ups minus downs, 10 unless changed) the changes go on that person's profile as
// a temporary profile, so their own first save still replaces it. Nothing needs a timer: a finished vote is decided the next time anybody looks,
// and the daily cron does it too.

import { canMediaFor, levelFor } from './auth.js';
import { days, getSiteRules } from './siterules.js';
import { assetView, getAssets } from './assets.js';
import { cleanText, isId } from './badges.js';
import { danbooruGet } from './danbooru.js';
import { refusedNamePost } from './own.js';
import { readOnly } from './readonly.js';
import { activeLimit, limitedResponse } from './social.js';
import { getProfileRow, isTemp, publicView, saveProfile } from './store.js';
import { assetEmbedIds, assetIdsOf, parseCdnUrl, parseSource, parseStored, validateProfile, EMPTY_PROFILE } from './validate.js';
import { askedPer, fail, json, now, rateLimit, toUserId, tooMany } from './util.js';

// The score a suggestion needs, how long its vote runs and how many can be open are set on the /database site (siterules.js, "suggest_...").
export const SUGGEST = {
  reasonMax: 300,
  showDecidedDays: 7,
  keepClosedDays: 90,
  maxOpenListed: 200,
  profilesPage: 20,
};

// What a suggestion can change. The fields of one group only make sense together. Everything that is the person's own business (their birthday,
// flag count, what they hide, the order of their badges) is not here.
export const GROUPS = {
  bio: ['bio', 'bio_embeds'],
  pfp: ['pfp', 'pfp_src', 'pfp_animated'],
  banner_left: ['banner_left', 'banner_left_src', 'banner_left_animated'],
  banner_right: ['banner_right', 'banner_right_src', 'banner_right_animated'],
  banner_ratio: ['banner_ratio'],
  banner_top: ['banner_top', 'banner_top_src', 'banner_top_animated'],
  banner_top_look: ['banner_top_ratio', 'banner_top_y'],
  bgm: ['bgm', 'bgm_src'],
  highlights: ['highlights'],
  layout: ['layout', 'stats_side'],
  outline: ['pfp_outline', 'pfp_effect', 'pfp_effect_color'],
  pfp_shape: ['pfp_shape'],
  name: ['name_style', 'name_css'],
};
/** Every field that is part of how a profile looks (the person's own business, like their birthday, is not among them). */
export const FIELDS = Object.values(GROUPS).flat();
const VOTES = { up: 1, meh: 0, down: -1 };
const PICTURE_KEYS = ['pfp', 'banner_left', 'banner_right', 'banner_top', 'bgm'];
const POST_EMBED_RE = /(?:!post\b[^\n]{0,12}|\bthumb\s+)#(\d{1,12})/gi;

const verifiedOnly = (auth) => (auth.verified ? null : fail(403, 'verification_required', 'Suggesting and voting need a verified account (a passkey).'));

/** A stored or new profile in its normal form, so that two of them can be compared field by field. */
function normal(profile) {
  const r = validateProfile(profile, { canMedia: true, trustLinks: true });
  return r.ok ? r.profile : profile;
}

const changedGroups = (from, to) => Object.keys(GROUPS).filter((g) => GROUPS[g].some((f) => JSON.stringify(from[f] ?? null) !== JSON.stringify(to[f] ?? null)));

const fieldsOf = (groups, profile) => Object.fromEntries(groups.flatMap((g) => GROUPS[g]).map((f) => [f, profile[f] ?? null]));

function withFields(profile, fields) {
  const out = { ...profile };
  for (const [f, v] of Object.entries(fields)) {
    if (!FIELDS.includes(f)) continue;
    if (v === null) delete out[f];
    else out[f] = v;
  }
  return out;
}

// ---------------------------------------------------------------- who can get suggestions

/** Returns { row } (the temporary profile, or null) when the person can get suggestions, else { no: why }. */
async function targetState(env, targetId) {
  const db = env.PROFILES_DB;
  if (await db.prepare('SELECT 1 AS x FROM suggest_blocked WHERE user_id = ?').bind(targetId).first()) return { no: 'Suggestions are switched off for this profile.' };
  const row = await getProfileRow(env, targetId);
  const uses = 'That person uses the script, so only they can change their profile.';
  if (row && !(await isTemp(env, targetId))) return { no: uses };
  if (await env.KEYS_DB.prepare('SELECT 1 AS x FROM passkeys WHERE user_id = ?').bind(targetId).first()) return { no: uses };
  if (row && row.disabled) return { no: 'This profile was disabled by the site admin.' };
  return { row };
}

/** For GET /api/profile of somebody without a profile of their own: what the script needs to offer suggestions. */
export async function suggestionInfo(env, userId) {
  const state = await targetState(env, userId);
  const db = env.PROFILES_DB;
  const open = await db.prepare("SELECT COUNT(*) AS n FROM profile_suggestions WHERE target_id = ? AND status = 'open'").bind(userId).first();
  const applied = await db.prepare("SELECT 1 AS x FROM profile_suggestions WHERE target_id = ? AND status = 'applied' LIMIT 1").bind(userId).first();
  return { suggest: !state.no, suggestions: open.n, community: !!applied };
}

/** The person takes their profile over (their own first save): whatever is still being voted on stops. */
export async function cancelSuggestionsFor(env, targetId, note) {
  await env.PROFILES_DB.prepare("UPDATE profile_suggestions SET status = 'cancelled', note = ?, decided_at = ? WHERE target_id = ? AND status = 'open'")
    .bind(note, now(), targetId)
    .run();
}

// ---------------------------------------------------------------- creating one

/** The posts and assets that are new in `next`: { posts: Map post id -> md5 to match (or null), assets: Set of asset ids }. */
function newRefs(current, next) {
  const posts = new Map();
  const assets = new Set();
  for (const key of PICTURE_KEYS) {
    if (!next[key] || next[key] === current[key]) continue;
    const src = parseSource(next[key + '_src']);
    if (!src) continue;
    if (src.type === 'asset') assets.add(src.id);
    else posts.set(src.id, parseCdnUrl(next[key], 'any').md5);
  }
  const had = new Set((current.highlights || []).map((h) => h.post_id));
  for (const h of next.highlights || []) if (!had.has(h.post_id) && !posts.has(h.post_id)) posts.set(h.post_id, null);
  const embeds = (bio) => [...String(bio || '').matchAll(POST_EMBED_RE)].map((m) => Number(m[1]));
  const before = new Set(embeds(current.bio));
  for (const id of embeds(next.bio)) if (!before.has(id) && !posts.has(id)) posts.set(id, null);
  const oldAssets = new Set(assetEmbedIds(current.bio));
  for (const id of assetEmbedIds(next.bio)) if (!oldAssets.has(id)) assets.add(id);
  return { posts, assets };
}

/** Pictures put on somebody else's profile are general or sensitive only. Returns a Response that refuses, or null. */
async function refusedRating(env, current, next, records) {
  const { posts, assets } = newRefs(current, next);
  const no = (message) => fail(422, 'rating', message);
  for (const id of assets) {
    const a = records.get(id);
    if (!a) return no(`Asset #${id} has not been tagged and rated yet.`);
    if (a.rating !== 'g' && a.rating !== 's') return no(`Asset #${id} is not rated general or sensitive. Only those can be suggested for somebody else.`);
  }
  if (!posts.size) return null;
  let found;
  try {
    const res = await danbooruGet(env, `/posts.json?tags=id:${[...posts.keys()].join(',')}+status:any&only=id,rating,md5,is_banned&limit=100`);
    found = res.ok ? await res.json() : null;
  } catch {
    found = null;
  }
  if (!Array.isArray(found)) return fail(502, 'danbooru_unreachable', 'Danbooru did not answer, so the pictures could not be checked. Try again in a few minutes.');
  const byId = new Map(found.map((p) => [p.id, p]));
  for (const [id, md5] of posts) {
    const p = byId.get(id);
    if (!p || p.is_banned) return no(`Post #${id} cannot be checked (it does not exist or is not public), so it cannot be suggested.`);
    if (p.rating !== 'g' && p.rating !== 's') return no(`Post #${id} is not rated general or sensitive. Only those can be suggested for somebody else.`);
    if (md5 && p.md5 !== md5) return no(`The picture linked to post #${id} is not the file of that post.`);
  }
  return null;
}

async function levelOf(env, targetId, row, nameHint) {
  const level = await levelFor(env, targetId, row, { nameHint });
  return { ...level, name: level.name || nameHint || null };
}

/** What the script's editor needs to start a suggestion for somebody. */
export async function suggestDraft(env, auth, body, nameHint) {
  const no = verifiedOnly(auth);
  if (no) return no;
  const targetId = toUserId(body.target_id);
  if (!targetId) return fail(400, 'bad_user_id', 'A Danbooru user ID is required.');
  await resolveSuggestionsIfDue(env);
  const state = await targetState(env, targetId);
  if (state.no) return fail(409, 'not_allowed', state.no);
  const level = await levelOf(env, targetId, state.row, nameHint);
  const canMedia = canMediaFor(env, level.level);
  const mine = await env.PROFILES_DB.prepare("SELECT id FROM profile_suggestions WHERE target_id = ? AND author_id = ? AND status = 'open'").bind(targetId, auth.userId).first();
  const view = state.row ? publicView(env, state.row) : null;
  const records = view ? await getAssets(env, assetIdsOf(view.profile)) : new Map();
  const site = await getSiteRules(env);
  return json({
    ok: true,
    user_id: targetId,
    user_name: level.name,
    level: level.level,
    level_string: level.level_string,
    can_gif: canMedia,
    can_bgm: canMedia,
    profile: view ? view.profile : null,
    assets: Object.fromEntries([...records].map(([id, r]) => [id, assetView(r)])),
    open_by_you: mine ? mine.id : null,
    need: site.suggest_need,
    days: site.suggest_days,
  });
}

export async function suggestCreate(env, auth, body, targetName) {
  const no = verifiedOnly(auth);
  if (no) return no;
  for (const [key, limit, window] of [[`suggest:uid:${auth.userId}`, 30, 86400], [`suggest:ip:${auth.ip}`, 60, 86400]]) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }
  const paused = await activeLimit(env, auth.userId);
  if (paused) return limitedResponse(paused);

  const targetId = toUserId(body.target_id);
  if (!targetId) return fail(400, 'bad_user_id', 'A Danbooru user ID is required.');
  if (targetId === auth.userId) return fail(409, 'not_allowed', 'That is your own profile. Edit it with the Customize button.');
  const reason = cleanText(body.reason, SUGGEST.reasonMax);
  if (!reason) return fail(422, 'reason_required', 'Write a reason for the edit.');
  if (!body.profile || typeof body.profile !== 'object' || Array.isArray(body.profile)) return fail(422, 'invalid_profile', 'Profile data is missing.');

  await resolveSuggestionsIfDue(env);
  const state = await targetState(env, targetId);
  if (state.no) return fail(409, 'not_allowed', state.no);

  const db = env.PROFILES_DB;
  const open = await db.prepare(
    `SELECT COALESCE(SUM(author_id = ?1), 0) AS by_you, COALESCE(SUM(target_id = ?2), 0) AS on_target, COALESCE(SUM(author_id = ?1 AND target_id = ?2), 0) AS both
     FROM profile_suggestions WHERE status = 'open' AND (author_id = ?1 OR target_id = ?2)`
  ).bind(auth.userId, targetId).first();
  if (open.both) return fail(409, 'already_suggested', 'You already have a suggestion waiting on this profile. Cancel it first to make a new one.');
  const site = await getSiteRules(env);
  if (open.by_you >= site.suggest_per_author) return fail(409, 'too_many_yours', `You can have ${site.suggest_per_author} suggestions waiting at a time.`);
  if (open.on_target >= site.suggest_per_target) return fail(409, 'too_many_here', 'This profile already has as many suggestions as it can hold. Vote on those first.');

  const stored = state.row ? parseStored(state.row.data) : { ...EMPTY_PROFILE };
  const current = normal(stored);
  const input = { ...current };
  for (const f of FIELDS) {
    delete input[f];
    if (body.profile[f] !== undefined && body.profile[f] !== null) input[f] = body.profile[f];
  }
  const invalid = (errors) => json({ ok: false, error: 'invalid_profile', message: errors[0], errors }, 422);

  const records = await getAssets(env, [...assetIdsOf(input), ...assetIdsOf(current)]);
  const result = validateProfile(input, { canMedia: true, existing: current, assets: records });
  if (!result.ok) return invalid(result.errors);
  const next = result.profile;
  const groups = changedGroups(current, next);
  if (!groups.length) return fail(422, 'no_change', 'Nothing was changed, so there is nothing to suggest.');

  // GIFs, animations, music and effects follow the level of the person whose profile it is.
  const level = await levelOf(env, targetId, state.row, targetName);
  if (!canMediaFor(env, level.level)) {
    const onlyChanged = withFields({}, fieldsOf(groups, next));
    const limited = validateProfile(onlyChanged, { canMedia: false, existing: current, assets: records });
    if (!limited.ok) return invalid(limited.errors);
  }

  if (groups.includes('name')) {
    const refused = await refusedNamePost(env, next.name_css, current.name_css);
    if (refused) return invalid([refused]);
  }
  const rating = await refusedRating(env, current, next, records);
  if (rating) return rating;

  const t = now();
  const ins = await db.prepare(
    `INSERT INTO profile_suggestions (target_id, target_name, author_id, author_name, reason, changes, before, created_at, ends_at, status, score)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 0)`
  ).bind(targetId, level.name, auth.userId, cleanText(body.user_name, 64) || null, reason, JSON.stringify(fieldsOf(groups, next)), JSON.stringify(fieldsOf(groups, current)), t, t + days(site.suggest_days)).run();
  return json({ ok: true, id: ins.meta.last_row_id, ends_at: t + days(site.suggest_days), need: site.suggest_need, days: site.suggest_days });
}

// ---------------------------------------------------------------- voting

async function voteCounts(env, ids) {
  const out = new Map(ids.map((id) => [id, { up: 0, meh: 0, down: 0 }]));
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const rows = await env.PROFILES_DB.prepare(
      `SELECT suggestion_id, vote, COUNT(*) AS n FROM suggestion_votes WHERE suggestion_id IN (${chunk.map(() => '?').join(',')}) GROUP BY suggestion_id, vote`
    ).bind(...chunk).all();
    for (const r of rows.results) out.get(r.suggestion_id)[r.vote > 0 ? 'up' : r.vote < 0 ? 'down' : 'meh'] = r.n;
  }
  return out;
}

export async function suggestVote(env, auth, body) {
  const no = verifiedOnly(auth);
  if (no) return no;
  for (const [key, limit, window] of [[`suggestvote:uid:${auth.userId}`, 200, 3600], [`suggestvote:ip:${auth.ip}`, 400, 3600]]) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }
  const id = Number(body.id);
  const vote = Object.prototype.hasOwnProperty.call(VOTES, body.vote) ? VOTES[body.vote] : null;
  if (!isId(id) || vote === null) return fail(422, 'bad_vote', 'Vote up, meh or down on a suggestion.');
  await resolveSuggestionsIfDue(env);
  const db = env.PROFILES_DB;
  const s = await db.prepare('SELECT status, ends_at FROM profile_suggestions WHERE id = ?').bind(id).first();
  if (!s) return fail(404, 'no_suggestion', 'That suggestion does not exist.');
  const t = now();
  if (s.status !== 'open' || s.ends_at <= t) return fail(409, 'closed', 'Voting on this suggestion has ended.');
  await db.prepare(
    `INSERT INTO suggestion_votes (suggestion_id, voter_id, voter_name, vote, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (suggestion_id, voter_id) DO UPDATE SET vote = excluded.vote, voter_name = COALESCE(excluded.voter_name, voter_name), updated_at = excluded.updated_at`
  ).bind(id, auth.userId, cleanText(body.user_name, 64) || null, vote, t, t).run();
  const counts = (await voteCounts(env, [id])).get(id);
  return json({ ok: true, id, ...counts, score: counts.up - counts.down, my_vote: body.vote });
}

export async function suggestCancel(env, auth, body) {
  const no = verifiedOnly(auth);
  if (no) return no;
  const id = Number(body.id);
  if (!isId(id)) return fail(400, 'bad_request', 'Which suggestion?');
  const res = await env.PROFILES_DB.prepare("UPDATE profile_suggestions SET status = 'cancelled', note = 'Cancelled by the person who suggested it.', decided_at = ? WHERE id = ? AND author_id = ? AND status = 'open'")
    .bind(now(), id, auth.userId)
    .run();
  return res.meta.changes ? json({ ok: true }) : fail(404, 'no_suggestion', 'There is no open suggestion of yours with that number.');
}

// ---------------------------------------------------------------- deciding

/** Puts an accepted suggestion on the profile. Returns why it cannot be done any more, or null. */
async function applySuggestion(env, s) {
  const state = await targetState(env, s.target_id);
  if (state.no) return state.no;
  const current = state.row ? parseStored(state.row.data) : { ...EMPTY_PROFILE };
  const result = validateProfile(withFields(current, JSON.parse(s.changes)), { canMedia: true, trustLinks: true });
  if (!result.ok) return result.errors[0];
  const level = await levelOf(env, s.target_id, state.row, s.target_name);
  await saveProfile(env, { userId: s.target_id, profile: result.profile, level, actor: 'community', action: 'suggestion', ip: '', existing: state.row, temp: state.row ? undefined : true });
  return null;
}

export async function resolveSuggestions(env, t = now()) {
  const db = env.PROFILES_DB;
  const due = (await db.prepare("SELECT * FROM profile_suggestions WHERE status = 'open' AND ends_at <= ? ORDER BY ends_at, id LIMIT 10").bind(t).all()).results;
  if (!due.length) return;
  const counts = await voteCounts(env, due.map((s) => s.id));
  const need = (await getSiteRules(env)).suggest_need;
  for (const s of due) {
    const score = counts.get(s.id).up - counts.get(s.id).down;
    const passed = score >= need;
    // Claimed first, so that two requests arriving together cannot both apply it.
    const claim = await db.prepare("UPDATE profile_suggestions SET status = ?, score = ?, note = ?, decided_at = ? WHERE id = ? AND status = 'open'")
      .bind(passed ? 'applied' : 'rejected', score, passed ? null : `It needed a score of ${need}.`, t, s.id)
      .run();
    if (!passed || !claim.meta.changes) continue;
    try {
      const why = await applySuggestion(env, s);
      if (why) await db.prepare("UPDATE profile_suggestions SET status = 'cancelled', note = ? WHERE id = ?").bind(why, s.id).run();
    } catch (err) {
      await db.prepare("UPDATE profile_suggestions SET status = 'open', decided_at = NULL WHERE id = ?").bind(s.id).run();
      throw err;
    }
  }
}

export async function resolveSuggestionsIfDue(env) {
  const due = await env.PROFILES_DB.prepare("SELECT 1 AS due FROM profile_suggestions WHERE status = 'open' AND ends_at <= ? LIMIT 1").bind(now()).first();
  if (!due || (await readOnly(env)).on) return;
  await resolveSuggestions(env);
}

/** Daily cron: decide, and forget what was turned down or cancelled a while ago. Applied ones stay: they say where a community profile came from. */
export async function suggestionHousekeeping(env) {
  if ((await readOnly(env)).on) return;
  await resolveSuggestions(env);
  const old = now() - SUGGEST.keepClosedDays * 86400;
  await env.PROFILES_DB.prepare("DELETE FROM suggestion_votes WHERE suggestion_id IN (SELECT id FROM profile_suggestions WHERE status IN ('rejected','cancelled') AND decided_at < ?)").bind(old).run();
  await env.PROFILES_DB.prepare("DELETE FROM profile_suggestions WHERE status IN ('rejected','cancelled') AND decided_at < ?").bind(old).run();
}

// ---------------------------------------------------------------- reading

function view(row, need, counts, myVote, viewer) {
  const parse = (text) => { try { return JSON.parse(text); } catch { return {}; } };
  return {
    id: row.id,
    target_id: row.target_id,
    target_name: row.target_name,
    author_id: row.author_id,
    author_name: row.author_name,
    reason: row.reason,
    changes: parse(row.changes),
    before: parse(row.before),
    created_at: row.created_at,
    ends_at: row.ends_at,
    status: row.status,
    note: row.note,
    ...counts,
    score: counts.up - counts.down,
    need,
    ...(viewer ? { mine: row.author_id === viewer, my_vote: myVote ?? null } : {}),
  };
}

/** Open suggestions (soonest to end first) and those decided in the last days, for everybody or for one profile. `viewer` adds their own votes. */
export async function suggestList(env, targetId, viewer = null) {
  await resolveSuggestionsIfDue(env);
  const db = env.PROFILES_DB;
  const where = targetId ? 'target_id = ? AND ' : '';
  const bind = targetId ? [targetId] : [];
  const open = (await db.prepare(`SELECT * FROM profile_suggestions WHERE ${where}status = 'open' ORDER BY ends_at, id LIMIT ${SUGGEST.maxOpenListed}`).bind(...bind).all()).results;
  const decided = (await db.prepare(`SELECT * FROM profile_suggestions WHERE ${where}status IN ('applied','rejected') AND decided_at >= ? ORDER BY decided_at DESC, id DESC LIMIT 50`)
    .bind(...bind, now() - SUGGEST.showDecidedDays * 86400).all()).results;
  const all = [...open, ...decided];
  const counts = await voteCounts(env, all.map((r) => r.id));
  const mine = new Map();
  if (viewer && all.length) {
    const rows = await db.prepare('SELECT suggestion_id, vote FROM suggestion_votes WHERE voter_id = ? AND suggestion_id IN (SELECT value FROM json_each(?))')
      .bind(viewer, JSON.stringify(all.map((r) => r.id))).all();
    for (const r of rows.results) mine.set(r.suggestion_id, r.vote > 0 ? 'up' : r.vote < 0 ? 'down' : 'meh');
  }
  const site = await getSiteRules(env);
  const show = (r) => view(r, site.suggest_need, counts.get(r.id), mine.get(r.id), viewer);
  const open_views = open.map(show);
  // The tag records of the assets the suggestions use, for the viewer's own blacklist and rating settings.
  const ids = [...new Set(open_views.flatMap((s) => [...assetIdsOf(s.changes), ...assetIdsOf(s.before)]))];
  const records = new Map();
  for (let i = 0; i < ids.length && i < 600; i += 60) for (const [id, r] of await getAssets(env, ids.slice(i, i + 60))) records.set(id, r);
  return json({
    ok: true,
    need: site.suggest_need,
    days: site.suggest_days,
    open: open_views,
    decided: decided.map(show),
    assets: Object.fromEntries([...records].map(([id, r]) => [id, assetView(r)])),
  });
}

/** Profiles of people without the script that were customized (by a suggestion or by the admin), newest first. */
export async function suggestProfiles(env, url) {
  await resolveSuggestionsIfDue(env);
  const db = env.PROFILES_DB;
  const per = askedPer(url.searchParams.get('per'), SUGGEST.profilesPage);
  const offset = Math.min(100000, Math.max(0, Math.floor(Number(url.searchParams.get('offset'))) || 0));
  const from = 'FROM profile_temp t JOIN profiles p ON p.user_id = t.user_id AND p.disabled = 0';
  const total = (await db.prepare(`SELECT COUNT(*) AS n ${from}`).first()).n;
  const rows = (await db.prepare(
    `SELECT p.user_id, p.user_name, p.updated_at,
            EXISTS (SELECT 1 FROM profile_suggestions s WHERE s.target_id = p.user_id AND s.status = 'applied') AS community,
            (SELECT COUNT(*) FROM profile_suggestions s WHERE s.target_id = p.user_id AND s.status = 'open') AS open
     ${from} ORDER BY p.updated_at DESC, p.user_id LIMIT ? OFFSET ?`
  ).bind(per, offset).all()).results;
  return json({ ok: true, total, offset, profiles: rows.map((r) => ({ user_id: r.user_id, user_name: r.user_name, updated_at: r.updated_at, community: !!r.community, open: r.open })) });
}

export async function suggestVoters(env, id) {
  const rows = (await env.PROFILES_DB.prepare('SELECT voter_id, voter_name, vote FROM suggestion_votes WHERE suggestion_id = ? ORDER BY updated_at DESC, voter_id LIMIT 1000').bind(id).all()).results;
  const out = { up: [], meh: [], down: [] };
  for (const r of rows) out[r.vote > 0 ? 'up' : r.vote < 0 ? 'down' : 'meh'].push({ id: r.voter_id, name: r.voter_name });
  return json({ ok: true, id, ...out });
}

// ---------------------------------------------------------------- admin (the /database site)

export async function adminSuggestions(env) {
  await resolveSuggestionsIfDue(env);
  const db = env.PROFILES_DB;
  const rows = (await db.prepare("SELECT * FROM profile_suggestions ORDER BY status = 'open' DESC, id DESC LIMIT 200").all()).results;
  const counts = await voteCounts(env, rows.map((r) => r.id));
  const blocked = (await db.prepare('SELECT user_id, created_at FROM suggest_blocked ORDER BY created_at DESC LIMIT 500').all()).results;
  const site = await getSiteRules(env);
  return json({ ok: true, need: site.suggest_need, days: site.suggest_days, suggestions: rows.map((r) => view(r, site.suggest_need, counts.get(r.id))), blocked });
}

/** Removes a suggestion and its votes. A profile it already changed stays as it is (the History tab can put an older version back). */
export async function adminSuggestionDelete(env, id) {
  const db = env.PROFILES_DB;
  const res = await db.prepare('DELETE FROM profile_suggestions WHERE id = ?').bind(id).run();
  await db.prepare('DELETE FROM suggestion_votes WHERE suggestion_id = ?').bind(id).run();
  return res.meta.changes ? json({ ok: true }) : fail(404, 'no_suggestion', 'That suggestion does not exist.');
}

export async function adminSuggestBlock(env, userId, on) {
  const db = env.PROFILES_DB;
  if (on) {
    await db.prepare('INSERT OR IGNORE INTO suggest_blocked (user_id, created_at) VALUES (?, ?)').bind(userId, now()).run();
    await cancelSuggestionsFor(env, userId, 'Suggestions were switched off for this profile.');
  } else {
    await db.prepare('DELETE FROM suggest_blocked WHERE user_id = ?').bind(userId).run();
  }
  return json({ ok: true, blocked: on });
}
