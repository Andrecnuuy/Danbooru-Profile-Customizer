// Tag badges and the badge update requests, "BUR" (script 1.7.0).
//
//  * tag_badges:  one badge per Danbooru tag. The FIRST confirmed holder names it and picks its icon; after that the name and icon
//                 only change through a BUR vote (or the admin on the /database site).
//  * tag_holders: who holds which badge, with the numbers the script found (uploads of the tag, total posts of the tag, rank) and the
//                 tier that follows from them: share < top5pct < top1pct < top10 < top3 < top1. The script decides the tier; the server only
//                 checks that the numbers do not contradict it. A failed check on the script side never removes anything, only a full
//                 check that says "no longer qualifies" makes the script call release.
//  * bur_requests / bur_votes: people ask for a new name and icon; everybody votes up / meh / down for 3 days. Rules (see resolveDue):
//      - the first request of a badge opens a round that ends 3 days later; competing requests made while it is open join that round
//        and end with it (they cannot start their own, shorter or longer, round);
//      - a request changes only what was edited (name, icon, flavor text). Requests compete only when they change the same thing;
//      - when the round ends, among competing requests the highest score (ups minus downs) wins if it is above 0; the others, and
//        everything when nobody is above 0, stay as they were;
//      - a tie for first place goes to the admin (/database, Badges tab); with no pick one day later the tied requests expire and the
//        badge can be requested again.
//    Nothing needs a timer: the decision is taken the next time anybody looks (profile, BUR list, vote, request), and the daily cron
//    does it too.

import { readOnly } from './readonly.js';
import { IMAGE_RE, LIMITS, cleanText, isCount, isId } from './badges.js';
import { BLOCKED_NAME_TEXT, CATEGORIES, CENSUS, TOP_CHECK, censusBounds, cleanHist, getRules, honoraryFor, isBlockedName, judge, lowestFor, needFor, ownFromTop, rankFromHist, saveRules, uploadersOfHist, withinTop } from './tagrules.js';
import { SITE_DEFAULTS, days, getSiteRules, publicSiteRules } from './siterules.js';
import { danbooruGet } from './danbooru.js';
import { namesFor } from './census.js'; // (census.js imports from here too: both only use each other inside functions)
import { isAdvKey, noteAdvReleased, removeAdv } from './advbadges.js';
import { askedPer, fail, json, now, rateLimit, tooMany } from './util.js';

export { CATEGORIES };
export const TIERS = ['share', 'top5pct', 'top1pct', 'top10', 'top3', 'top1', 'honorary'];

// The scores and lengths of the votes are not here: the owner changes them on the /database site (siterules.js).
export const BUR = {
  keepDecidedDays: 90,
  historyPage: 50,
  showDecidedDays: 7,
  maxPerRound: 6,
  maxHoldings: 80,
  listLimit: 500,
};

/**
 * What bringing an excluded tag back takes: { need (score), seconds (how long the vote runs) }. `by` = who excluded it ('admin' | 'vote').
 * 2.3.0: a tag the ADMIN took out (by hand, or by saying no to the whitelist) is harder to bring back than one the people voted out.
 */
export const restoreRule = (by, site = SITE_DEFAULTS) => (by === 'admin'
  ? { need: site.restore_need, seconds: days(site.restore_days) }
  : { need: site.exclude_need, seconds: days(site.exclude_days) });

/**
 * "Request to be made a badge": a vote for a general / meta tag that is not a badge yet (and waits for the whitelist or is too big to be counted
 * without a yes). The score it needs for a tag with `total` posts: a huge tag needs more.
 */
export const badgeNeed = (total, site = SITE_DEFAULTS) => (total >= site.badge_high_from ? site.badge_high_need : site.badge_need);

const TAG_RE = /^[^\s,*\u0000-\u001F\u007F]{1,100}$/u;
const VOTES = { up: 1, meh: 0, down: -1 };

/** A tag as Danbooru writes it: lower case, no spaces. Returns null when it cannot be a tag. */
export function cleanTag(v) {
  const t = String(v == null ? '' : v).trim().toLowerCase();
  if (!TAG_RE.test(t) || /^[-~]/.test(t)) return null;
  return t;
}

function tagFromParam(raw) {
  let t = raw;
  try { t = decodeURIComponent(raw); } catch (e) { return null; }
  return cleanTag(t);
}

// ---------------------------------------------------------------- views

function badgeView(row, extra = {}) {
  return {
    tag: row.tag,
    category: row.category,
    name: row.name,
    icon: row.icon,
    flavor: row.flavor || '',
    named_by: row.named_by ?? null,
    named_by_name: row.named_by_name || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...extra,
  };
}

function holderView(row, badge) {
  return {
    tag: row.tag,
    category: badge.category,
    name: badge.name,
    icon: badge.icon,
    flavor: badge.flavor || '',
    tier: row.tier,
    honorary: !!row.honorary,
    count: row.count,
    total: row.total ?? null,
    rank: row.rank ?? null,
    uploaders: row.uploaders ?? null,
    updated_at: row.updated_at,
    // only the person's own views carry it: the public list leaves hidden badges out altogether
    ...(row.hidden === undefined ? {} : { hidden: !!row.hidden }),
    // an advanced badge: its tag is only a key, `query` is the search it stands for and `need` its minimum
    ...(row.query ? { query: row.query, need: row.need, honorary_need: row.hon_need } : {}),
  };
}

/**
 * The tag badges a person holds, for the profile (badge rows that were deleted by the admin simply drop out).
 * The public list leaves out the ones the owner chose to hide; `all` (the owner's own editor, the daily re-check) lists every one with its `hidden` flag.
 */
export async function getTagBadges(env, userId, { all = false } = {}) {
  const rows = await env.PROFILES_DB.prepare(
    `SELECT h.tag, h.count, h.total, h.rank, h.uploaders, h.tier, h.honorary, h.updated_at, b.category, b.name, b.icon, b.flavor, a.terms AS query, a.need, a.hon_need${all ? ', h.hidden' : ''}
     FROM tag_holders h JOIN tag_badges b ON b.tag = h.tag LEFT JOIN adv_badges a ON a.key = h.tag WHERE h.user_id = ?${all ? '' : ' AND h.hidden = 0'}
       AND NOT EXISTS (SELECT 1 FROM tag_exclusions e WHERE e.tag = h.tag)
     ORDER BY h.honorary DESC, CASE b.category WHEN 'artist' THEN 0 WHEN 'copyright' THEN 1 WHEN 'character' THEN 2 WHEN 'general' THEN 3 WHEN 'meta' THEN 4 ELSE 5 END, b.name COLLATE NOCASE`
  ).bind(userId).all();
  return rows.results.map((r) => holderView(r, r));
}

/** Every read of requests goes through this: the badge as it is now travels with the request (see `shownSides`). */
const REQUEST_SELECT = `SELECT r.*, COALESCE(b.category, r.category) AS category, b.name AS badge_name, b.icon AS badge_icon, b.flavor AS badge_flavor, a.terms AS query
  FROM bur_requests r LEFT JOIN tag_badges b ON b.tag = r.tag LEFT JOIN adv_badges a ON a.key = r.tag`;

const isRename = (r) => !r.kind || r.kind === 'rename';

/** What a rename request actually changes, against the badge as it was when somebody asked. A field that is not in here is never written by it. */
export function changesOf(r) {
  const out = {};
  if (r.new_name !== r.old_name) out.name = r.new_name;
  if (r.new_icon !== r.old_icon) out.icon = r.new_icon;
  if (r.new_flavor != null && r.new_flavor !== (r.old_flavor || '')) out.flavor = r.new_flavor;
  return out;
}

/** Two requests only compete when they change the same thing: an icon request and a flavor text request can both pass. */
const overlaps = (a, b) => {
  const other = changesOf(b);
  return Object.keys(changesOf(a)).some((key) => key in other);
};

/** The before and after a voter is shown. While the vote runs, "before" is the badge as it is now and "after" is that plus this request's changes. */
function shownSides(r) {
  const live = isRename(r) && (r.status === 'open' || r.status === 'tie') && r.badge_name != null;
  const flavor = live ? r.badge_flavor || '' : r.old_flavor || '';
  const old_name = live ? r.badge_name : r.old_name;
  const old_icon = live ? r.badge_icon : r.old_icon;
  const changed = isRename(r) ? changesOf(r) : {};
  return {
    old_name,
    old_icon,
    old_flavor: flavor,
    new_name: isRename(r) ? changed.name ?? old_name : r.new_name,
    new_icon: isRename(r) ? changed.icon ?? old_icon : r.new_icon,
    new_flavor: changed.flavor ?? flavor,
    ...(isRename(r) ? { changes: Object.keys(changed) } : {}),
  };
}

function requestView(r, counts, mine) {
  const c = counts || { ups: 0, meh: 0, downs: 0 };
  return {
    id: r.id,
    kind: r.kind || 'rename',
    reason: r.reason || '',
    ...(r.kind && r.kind !== 'rename' ? { min_score: r.need ?? SITE_DEFAULTS.exclude_need } : {}),
    ...(r.kind === 'badge' ? { total: r.total ?? null } : {}),
    tag: r.tag,
    category: r.category || null,
    ...(r.query ? { query: r.query } : {}),
    ...shownSides(r),
    requested_by: r.requested_by,
    requested_by_name: r.requested_by_name || null,
    created_at: r.created_at,
    ends_at: r.ends_at,
    status: r.status,
    decided_at: r.decided_at ?? null,
    ups: c.ups,
    meh: c.meh,
    downs: c.downs,
    score: c.ups - c.downs,
    ...(mine === undefined ? {} : { my_vote: mine }),
  };
}

async function voteCounts(env, ids) {
  const out = new Map(ids.map((id) => [id, { ups: 0, meh: 0, downs: 0 }]));
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const rows = await env.PROFILES_DB.prepare(
      `SELECT request_id, vote, COUNT(*) AS n FROM bur_votes WHERE request_id IN (${chunk.map(() => '?').join(',')}) GROUP BY request_id, vote`
    ).bind(...chunk).all();
    for (const r of rows.results) {
      const c = out.get(r.request_id);
      if (!c) continue;
      if (r.vote > 0) c.ups = r.n;
      else if (r.vote < 0) c.downs = r.n;
      else c.meh = r.n;
    }
  }
  return out;
}

// ---------------------------------------------------------------- deciding the votes

/** Decides every round that has ended and lets ties that nobody settled expire. Safe to call as often as wanted. */
export async function resolveDue(env, t = now()) {
  const db = env.PROFILES_DB;
  const site = await getSiteRules(env);
  const due = await db.prepare("SELECT * FROM bur_requests WHERE status = 'open' AND ends_at <= ? ORDER BY tag, id").bind(t).all();
  const byTag = new Map();
  const others = [];
  for (const r of due.results) {
    if (r.kind && r.kind !== 'rename') { others.push(r); continue; } // exclude / restore votes are decided on their own, below
    if (!byTag.has(r.tag)) byTag.set(r.tag, []);
    byTag.get(r.tag).push(r);
  }
  for (const [tag, list] of byTag) {
    const counts = await voteCounts(env, list.map((r) => r.id));
    const scored = list.map((r) => {
      const c = counts.get(r.id);
      return { r, score: c.ups - c.downs };
    });
    for (const s of scored) await db.prepare('UPDATE bur_requests SET score = ? WHERE id = ?').bind(s.score, s.r.id).run();
    const badge = await db.prepare('SELECT tag FROM tag_badges WHERE tag = ?').bind(tag).first();
    const reject = async (s) => db.prepare("UPDATE bur_requests SET status = 'rejected', decided_at = ? WHERE id = ? AND status = 'open'").bind(t, s.r.id).run();
    // From the highest score down. A request is out when something with a higher score already took (or is tied for) what it changes.
    const taken = [];
    const scores = [...new Set(scored.map((s) => s.score))].sort((a, b) => b - a);
    for (const score of scores) {
      const level = scored.filter((s) => s.score === score);
      const free = badge && score >= site.rename_need ? level.filter((s) => !taken.some((r) => overlaps(s.r, r))) : [];
      for (const s of level) {
        if (!free.includes(s)) await reject(s);
        else if (free.some((o) => o !== s && overlaps(s.r, o.r))) await db.prepare("UPDATE bur_requests SET status = 'tie', decided_at = ? WHERE id = ? AND status = 'open'").bind(t, s.r.id).run();
        else if (!(await applyRequest(env, s.r, t, 'open'))) await reject(s);
      }
      taken.push(...free.map((s) => s.r));
    }
  }
  for (const r of others) await resolveExclusion(env, r, t);
  // Ties the admin did not settle in time (a day unless changed): nothing changes and the badge is open for requests again.
  await db.prepare("UPDATE bur_requests SET status = 'expired' WHERE status = 'tie' AND decided_at <= ?").bind(t - days(site.tie_days)).run();
}

/** Does the vote still make sense? exclude: the tag is not excluded yet; restore: it is; badge: it is neither excluded nor a badge already. */
async function requestFits(env, r) {
  const db = env.PROFILES_DB;
  const excluded = await db.prepare('SELECT tag FROM tag_exclusions WHERE tag = ?').bind(r.tag).first();
  if (r.kind === 'exclude') return !excluded;
  if (r.kind === 'restore') return !!excluded;
  const badge = await db.prepare('SELECT tag FROM tag_badges WHERE tag = ?').bind(r.tag).first();
  return !excluded && (!badge || (r.kind === 'badge' && await waitsForCount(db, r.tag)));
}

/** A tag the whitelist holds back, now or at its next turn: a vote can let the scan count it, even when somebody holds its badge through the uploader report. */
async function waitsForCount(db, tag) {
  return !!(await db.prepare("SELECT 1 AS x FROM tag_census WHERE tag = ? AND (approval = 'pending' OR (approval IS NULL AND state = 'queued' AND counts IS NULL AND scanned = 0 AND forced = 0))").bind(tag).first());
}

/** What a decided exclude / restore / badge vote does. */
async function applyExclusionKind(env, r, by, requestId) {
  if (r.kind === 'exclude') await excludeTag(env, r.tag, { category: r.category, reason: r.reason, by, requestId });
  else if (r.kind === 'restore') await removeExclusion(env, r.tag);
  else await approveForScan(env, r.tag, r.category);
}

/**
 * A "make it a badge" vote that won: the uploaders scan may count the tag (the whitelist's yes). A tag the scan does not know is queued as approved; one that
 * waits for approval (or was denied) is approved; one that is counted already is left alone.
 */
export async function approveForScan(env, tag, category) {
  const db = env.PROFILES_DB;
  const t = now();
  await db.prepare("INSERT OR IGNORE INTO tag_census (tag, category, state, requested_by, requested_at, updated_at, approval) VALUES (?, ?, 'queued', 0, ?, ?, 'approved')").bind(tag, category || null, t, t).run();
  await db.prepare("UPDATE tag_census SET approval = 'approved', next_at = 0, tries = 0, error = NULL, updated_at = ? WHERE tag = ? AND approval IN ('pending', 'denied')").bind(t, tag).run();
  await db.prepare("UPDATE tag_census SET approval = 'approved' WHERE tag = ? AND approval IS NULL AND state = 'queued' AND counts IS NULL AND scanned = 0").bind(tag).run();
}

/** An exclude / restore / badge vote that ended: it needs its score (stored with the request); otherwise nothing changes. */
async function resolveExclusion(env, r, t) {
  const db = env.PROFILES_DB;
  const c = (await voteCounts(env, [r.id])).get(r.id);
  const score = c.ups - c.downs;
  await db.prepare('UPDATE bur_requests SET score = ? WHERE id = ?').bind(score, r.id).run();
  const win = score >= (r.need ?? SITE_DEFAULTS.exclude_need) && (await requestFits(env, r));
  const done = await db.prepare("UPDATE bur_requests SET status = ?, decided_at = ? WHERE id = ? AND status = 'open'").bind(win ? 'applied' : 'rejected', t, r.id).run();
  if (!(done.meta && done.meta.changes) || !win) return;
  await applyExclusionKind(env, r, 'vote', r.id);
}

/** Puts a tag on the exclusion list. The badge (and who holds it) stays in the database, it just is not shown or given until the tag is restored. */
export async function excludeTag(env, tag, { category, reason, by, requestId }) {
  const db = env.PROFILES_DB;
  const badge = await db.prepare('SELECT category, name, icon FROM tag_badges WHERE tag = ?').bind(tag).first();
  await db.prepare(
    `INSERT OR REPLACE INTO tag_exclusions (tag, category, name, icon, reason, excluded_by, request_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(tag, badge ? badge.category : category || null, badge ? badge.name : null, badge ? badge.icon : null, reason || null, by, requestId ?? null, now()).run();
}

/**
 * Takes a tag off the exclusion list (a vote brought it back, or the admin did). A tag the whitelist had denied is approved again, so the uploaders scan counts
 * it. Resolves to true when the tag was excluded.
 */
export async function removeExclusion(env, tag) {
  const db = env.PROFILES_DB;
  const r = await db.prepare('DELETE FROM tag_exclusions WHERE tag = ?').bind(tag).run();
  await db.prepare("UPDATE tag_census SET approval = 'approved', next_at = 0, tries = 0, error = NULL WHERE tag = ? AND approval = 'denied'").bind(tag).run();
  return !!(r.meta && r.meta.changes);
}

/** Puts what a request changes on the badge, and nothing else. `from` is the status it must still have ('open' or 'tie'). */
async function applyRequest(env, r, t, from) {
  const db = env.PROFILES_DB;
  const done = await db.prepare("UPDATE bur_requests SET status = 'applied', decided_at = ? WHERE id = ? AND status = ?").bind(t, r.id, from).run();
  if (!(done.meta && done.meta.changes)) return false;
  const { name = null, icon = null, flavor = null } = changesOf(r);
  await db.prepare('UPDATE tag_badges SET name = COALESCE(?, name), icon = COALESCE(?, icon), flavor = COALESCE(?, flavor), updated_at = ? WHERE tag = ?').bind(name, icon, flavor, t, r.tag).run();
  return true;
}

/** Throws out the other running requests that wanted to change the same thing as `req` (`statuses` is a fixed SQL list). */
async function rejectRivals(env, req, t, statuses) {
  const db = env.PROFILES_DB;
  const rows = await db.prepare(`SELECT * FROM bur_requests WHERE tag = ? AND (kind IS NULL OR kind = 'rename') AND status IN (${statuses}) AND id <> ?`).bind(req.tag, req.id).all();
  for (const r of rows.results) {
    if (overlaps(req, r)) await db.prepare("UPDATE bur_requests SET status = 'rejected', decided_at = ? WHERE id = ?").bind(t, r.id).run();
  }
}

/** Cheap guard for hot paths (the profile read): only does work when a round really ended. */
export async function resolveIfDue(env) {
  if ((await readOnly(env)).on) return; // maintenance: even a finished vote waits
  const t = now();
  const row = await env.PROFILES_DB.prepare(
    "SELECT 1 AS due FROM bur_requests WHERE (status = 'open' AND ends_at <= ?) OR (status = 'tie' AND decided_at <= ?) LIMIT 1"
  ).bind(t, t - days((await getSiteRules(env)).tie_days)).first();
  if (row) await resolveDue(env, t);
}

/** Daily cron: decide, and forget decided requests after a while. */
export async function tagBadgeHousekeeping(env) {
  if ((await readOnly(env)).on) return;
  const t = now();
  await resolveDue(env, t);
  const old = t - BUR.keepDecidedDays * 86400;
  await env.PROFILES_DB.prepare("DELETE FROM bur_votes WHERE request_id IN (SELECT id FROM bur_requests WHERE status NOT IN ('open','tie') AND decided_at < ?)").bind(old).run();
  await env.PROFILES_DB.prepare("DELETE FROM bur_requests WHERE status NOT IN ('open','tie') AND decided_at < ?").bind(old).run();
}

// ---------------------------------------------------------------- public: read

/** All badges (alphabetical), or just the ones for `?tags=a,b,c`. Each carries how many people hold it and whether a request is open. */
export async function publicTagBadges(env, url) {
  await resolveIfDue(env);
  const asked = (url.searchParams.get('tags') || '').split(',').map(cleanTag).filter(Boolean).slice(0, 100);
  const wantsList = url.searchParams.has('tags');
  if (wantsList && !asked.length) return json({ ok: true, badges: [] });
  // the full list is tag badges only; advanced badges have their own (/api/adv-badges)
  const where = wantsList ? `WHERE b.tag IN (${asked.map(() => '?').join(',')})` : "WHERE b.category != 'advanced'";
  const rows = await env.PROFILES_DB.prepare(
    `SELECT b.*, (SELECT COUNT(*) FROM tag_holders h WHERE h.tag = b.tag) AS holders,
            EXISTS (SELECT 1 FROM bur_requests r WHERE r.tag = b.tag AND r.status IN ('open','tie')) AS pending,
            EXISTS (SELECT 1 FROM tag_exclusions e WHERE e.tag = b.tag) AS excluded
     FROM tag_badges b ${where} ORDER BY b.name COLLATE NOCASE, b.tag LIMIT ${BUR.listLimit}`
  ).bind(...asked).all();
  return json({ ok: true, badges: rows.results.map((r) => badgeView(r, { holders: r.holders, pending: !!r.pending, excluded: !!r.excluded })) });
}

const HOLDER_PAGE = 50;

/**
 * GET /api/tag-badges/holders?tag=&offset= : who holds a badge, the best first. Like the medal board, only people with a switched-on profile are named, and
 * nobody who hid this badge; `all` is how many hold it altogether.
 */
export async function publicTagHolders(env, url) {
  const tag = cleanTag(url.searchParams.get('tag'));
  const db = env.PROFILES_DB;
  const badge = tag && (await db.prepare('SELECT tag FROM tag_badges WHERE tag = ?').bind(tag).first());
  if (!badge || (await db.prepare('SELECT 1 AS x FROM tag_exclusions WHERE tag = ?').bind(tag).first())) return fail(404, 'no_badge', 'There is no badge for that tag.');
  const offset = Math.min(5000, Math.max(0, Math.floor(Number(url.searchParams.get('offset'))) || 0));
  const per = askedPer(url.searchParams.get('per'), HOLDER_PAGE);
  const from = 'FROM tag_holders h JOIN profiles p ON p.user_id = h.user_id AND p.disabled = 0 WHERE h.tag = ? AND h.hidden = 0';
  const total = (await db.prepare(`SELECT COUNT(*) AS n ${from}`).bind(tag).first()).n;
  const all = (await db.prepare('SELECT COUNT(*) AS n FROM tag_holders WHERE tag = ?').bind(tag).first()).n;
  const rows = await db.prepare(
    `SELECT h.user_id AS id, p.user_name AS name, h.count, h.tier, h.honorary ${from}
     ORDER BY CASE h.tier WHEN 'top1' THEN 0 WHEN 'top3' THEN 1 WHEN 'top10' THEN 2 WHEN 'top1pct' THEN 3 WHEN 'top5pct' THEN 4 ELSE 5 END, h.count DESC, h.user_id LIMIT ? OFFSET ?`
  ).bind(tag, per, offset).all();
  const holders = rows.results.map((r) => ({ id: r.id, name: r.name || '', count: r.count, tier: r.tier, honorary: !!r.honorary }));
  return json({ ok: true, tag, total, all, offset, limit: per, holders });
}

/** What can become a badge (2.2.0): the numbers per category, the share for an honorary badge, the blocked words and the voted-out tags. */
export async function publicTagRules(env) {
  const [rules, ex] = await Promise.all([getRules(env), env.PROFILES_DB.prepare('SELECT tag, category, name, icon, reason, excluded_by, created_at FROM tag_exclusions ORDER BY tag LIMIT 2000').all()]);
  const site = rules.site;
  // 2.3.0: what bringing each tag back takes (an admin-excluded tag needs more) and what the "request to be made a badge" vote takes (older scripts ignore these)
  const excluded = ex.results.map((e) => { const rule = restoreRule(e.excluded_by, site); return { ...e, restore_need: rule.need, restore_days: rule.seconds / 86400 }; });
  const badge_rules = { free_below: site.big_from, mid: site.badge_need, high: site.badge_high_need, high_from: site.badge_high_from, days: site.badge_days, categories: CENSUS.gated };
  return json({ ok: true, rules, honorary_percent: site.honorary_pct, blocked: [BLOCKED_NAME_TEXT], min_score: site.exclude_need, admin_restore: { need: site.restore_need, days: site.restore_days }, badge_rules, ...publicSiteRules(site), excluded });
}

/** The number in "Badge requests (N)": the votes that are open right now. */
export async function publicBurCount(env, withBadges = false) {
  await resolveIfDue(env);
  const row = await env.PROFILES_DB.prepare("SELECT COUNT(*) AS n FROM bur_requests WHERE status = 'open' AND (? = 1 OR COALESCE(kind, 'rename') != 'badge')").bind(withBadges ? 1 : 0).first();
  const sug = await env.PROFILES_DB.prepare("SELECT COUNT(*) AS n FROM profile_suggestions WHERE status = 'open' AND ends_at > ?").bind(now()).first();
  return json({ ok: true, open: row.n, suggestions: sug.n });
}

/** `withBadges`: the "make it a badge" votes are only listed for scripts that know them (2.3.0; an older script would show them as something else). */
/**
 * The running requests plus the ones decided in the last days, and `older`: how many decided before that are still kept.
 * With `from` (a number) it is one page of those older ones instead, newest first, and `more` says whether another page follows.
 */
async function listRequests(env, voterId, withBadges = false, from = null, asked = null) {
  const size = askedPer(asked, BUR.historyPage);
  await resolveIfDue(env);
  const db = env.PROFILES_DB;
  const since = now() - BUR.showDecidedDays * 86400;
  const kinds = withBadges ? 1 : 0;
  const old = `r.status NOT IN ('open','tie') AND r.decided_at < ? AND (? = 1 OR COALESCE(r.kind, 'rename') != 'badge')`;
  let list;
  let extra;
  if (from === null) {
    list = (await db.prepare(
      `${REQUEST_SELECT}
       WHERE (r.status IN ('open','tie') OR r.decided_at >= ?) AND (? = 1 OR COALESCE(r.kind, 'rename') != 'badge')
       ORDER BY CASE WHEN r.status IN ('open','tie') THEN 0 ELSE 1 END, r.ends_at, r.id DESC LIMIT 200`
    ).bind(since, kinds).all()).results;
    const row = await db.prepare(`SELECT COUNT(*) AS n FROM bur_requests r WHERE ${old}`).bind(since, kinds).first();
    extra = { older: row ? row.n : 0 };
  } else {
    const rows = (await db.prepare(`${REQUEST_SELECT} WHERE ${old} ORDER BY r.decided_at DESC, r.id DESC LIMIT ? OFFSET ?`)
      .bind(since, kinds, size + 1, from).all()).results;
    list = rows.slice(0, size);
    extra = { more: rows.length > list.length };
  }
  const ids = list.map((r) => r.id);
  const counts = await voteCounts(env, ids);
  const mine = new Map();
  for (let i = 0; voterId && i < ids.length; i += 80) { // D1 takes at most 100 values in one query
    const chunk = ids.slice(i, i + 80);
    const votes = await db.prepare(`SELECT request_id, vote FROM bur_votes WHERE voter_id = ? AND request_id IN (${chunk.map(() => '?').join(',')})`).bind(voterId, ...chunk).all();
    for (const v of votes.results) mine.set(v.request_id, v.vote > 0 ? 'up' : v.vote < 0 ? 'down' : 'meh');
  }
  return { requests: list.map((r) => requestView(r, counts.get(r.id), voterId ? mine.get(r.id) || null : undefined)), ...extra };
}

/** The page of older requests somebody asked for: a whole number from 0, or null for the normal list. */
const historyFrom = (value) => (value === undefined || value === null || value === '' ? null : Math.min(100000, Math.max(0, Math.floor(Number(value)) || 0)));

export async function publicBurList(env, withBadges = false, older = null, per = null) {
  return json({ ok: true, ...(await listRequests(env, null, withBadges, historyFrom(older), per)) });
}

export async function authBurList(env, auth, withBadges = false, older = null, per = null) {
  return json({ ok: true, ...(await listRequests(env, auth.userId, withBadges, historyFrom(older), per)) });
}

// ---------------------------------------------------------------- public: claiming a badge

/**
 * Checks what a script (or the scan bot) sends for a claim. The numbers must not contradict the tier, and they must reach the minimum of the
 * category (`rules`, see tagrules.js). Returns { claim } or { error }.
 */
export function cleanClaim(body, rules) {
  const src = body && typeof body === 'object' ? body : {};
  const tag = cleanTag(src.tag);
  if (!tag) return { error: 'That is not a usable tag name.' };
  if (isAdvKey(tag)) return { error: 'Advanced badges are counted by the uploaders scan, a script cannot claim them.', code: 'advanced' };
  const category = CATEGORIES.includes(src.category) ? src.category : null;
  if (!category) return { error: `The tag category must be one of: ${CATEGORIES.join(', ')}.` };
  if (isBlockedName(tag)) return { error: `Tags with "${BLOCKED_NAME_TEXT}" in the name cannot be badges.`, code: 'blocked' };
  const r = rules[category];
  const count = src.count;
  if (!isCount(count) || count < lowestFor(rules, category)) return { error: `A ${category} badge needs at least ${lowestFor(rules, category)} uploads of the tag.` };
  const total = src.total == null ? null : src.total;
  if (total !== null && (!isCount(total) || total < count)) return { error: 'The total number of posts cannot be smaller than your uploads.' };
  const rank = src.rank == null ? null : src.rank;
  if (rank !== null && !(Number.isSafeInteger(rank) && rank >= 1 && rank <= 1e7)) return { error: 'The rank must be a whole number from 1.' };
  let tier = TIERS.includes(src.tier) ? src.tier : null;
  if (!tier) return { error: `The tier must be one of: ${TIERS.join(', ')}.` };
  // 2.2.0: the "at least 1% of the posts" shortcut is retired (badges that already have it stay until their owner's script checks them again)
  if (tier === 'share') return { error: 'The 1%-of-the-posts rule is retired. Update the script (2.2.0 or newer): it checks the real place among the uploaders.', code: 'retired_tier' };
  const uploaders = src.uploaders == null ? null : src.uploaders;
  if (uploaders !== null && !(isCount(uploaders) && uploaders >= 1)) return { error: 'The number of uploaders must be a whole number from 1.' };
  const honorary = src.honorary === true;
  const site = rules.site || SITE_DEFAULTS;
  // A script older than 2.7.0 does not know that the owner widened the 4th rank: what it calls 5th rank may be a 4th by now.
  if (tier === 'top5pct' && site.rank4_pct > SITE_DEFAULTS.rank4_pct && rank !== null && uploaders !== null && withinTop(rank, uploaders, site.rank4_pct)) tier = 'top1pct';
  if (honorary && !honoraryFor(rules, category, count, total)) return { error: `An honorary ${category} badge needs at least ${r.honorary} uploads and more than ${site.honorary_pct}% of the posts of the tag.` };
  if (tier === 'honorary' && !honorary) return { error: 'The honorary tier needs the honorary mark.' };
  if (tier !== 'honorary') {
    const need = needFor(rules, category, total);
    if (need === null) return { error: `A ${category} badge needs the total number of posts of the tag (the number of uploads it needs depends on it).` };
    if (count < need) return { error: `The ${tier} tier of a ${category} badge needs at least ${need} uploads of this tag.` };
  }
  const limits = { top1: 1, top3: 3, top10: 10 };
  if (limits[tier] && (rank === null || rank > limits[tier])) return { error: `The rank does not match the ${tier} tier.` };
  for (const [key, pct] of [['top1pct', site.rank4_pct], ['top5pct', site.rank5_pct]]) {
    if (tier === key && (rank === null || uploaders === null || !withinTop(rank, uploaders, pct))) return { error: `The top ${pct}% tier needs a rank that is within ${pct}% of the number of uploaders.` };
  }
  return { claim: { tag, category, count, total, rank, uploaders, tier, honorary } };
}

/** The first holder names the badge: a name and an image link (a Danbooru image). Returns { name, icon } or { error }. */
function cleanNaming(body) {
  const name = cleanText(body.name, LIMITS.maxName);
  const icon = String(body.icon == null ? '' : body.icon).trim();
  if (!name) return { error: 'Give the badge a name.' };
  if (!IMAGE_RE.test(icon)) return { error: 'The icon must be an https image link on donmai.us (like https://cdn.donmai.us/original/ab/cd/abcd....png).' };
  // flavor text is optional; undefined means "the sender did not say" (an older script), an empty string means "none"
  const flavor = body.flavor === undefined ? undefined : cleanText(body.flavor, LIMITS.maxFlavor);
  return { name, icon, flavor };
}

/** A script says "I qualify for this tag". If the badge does not exist yet the call must carry the name and icon. */
export async function publicClaim(env, auth, body, nameHint) {
  for (const [key, limit, window] of [[`tbclaim:uid:${auth.userId}`, 150, 3600], [`tbclaim:ip:${auth.ip}`, 300, 3600]]) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }
  await resolveIfDue(env); // a vote that just ended may have taken the tag out
  const rules = await getRules(env);
  const c = cleanClaim(body, rules);
  if (c.error) return fail(422, c.code || 'bad_claim', c.error);
  const { claim } = c;
  const db = env.PROFILES_DB;
  // a tag the people voted out (or the admin blocked) cannot be claimed until a vote brings it back
  if (await db.prepare('SELECT 1 AS x FROM tag_exclusions WHERE tag = ?').bind(claim.tag).first()) {
    return fail(409, 'excluded', 'This tag was voted out of the badges. A "restore" vote in Badge requests can bring it back.', { tag: claim.tag });
  }

  // 2.1.0: a visitor can read somebody else's tag badges (the numbers come from Danbooru's own pages, like the medals). Those badges are
  // marked with the visitor, never replace what the person claimed themselves, and the person can hide or remove them like their own.
  let holder = auth.userId;
  let scannedBy = null;
  if (body.target_id !== undefined && Number(body.target_id) !== auth.userId) {
    const target = Number(body.target_id);
    if (!Number.isSafeInteger(target) || target <= 0 || target >= 1e12) return fail(400, 'bad_target', 'Which Danbooru user is this badge for? A user ID is needed.');
    const lim = await rateLimit(env.KEYS_DB, `tbother:target:${target}`, 120, 6 * 3600);
    if (!lim.ok) return tooMany(lim.retryAfter);
    holder = target;
    scannedBy = auth.userId;
  }

  const held = (await db.prepare('SELECT COUNT(*) AS n FROM tag_holders WHERE user_id = ?').bind(holder).first()).n;
  const mine = await db.prepare('SELECT scanned_by FROM tag_holders WHERE user_id = ? AND tag = ?').bind(holder, claim.tag).first();
  if (!mine && held >= BUR.maxHoldings) return fail(422, 'too_many', `One person can hold at most ${BUR.maxHoldings} tag badges.`);

  let badge = await db.prepare('SELECT * FROM tag_badges WHERE tag = ?').bind(claim.tag).first();
  let created = false;
  if (!badge) {
    if (body.name === undefined && body.icon === undefined) {
      return fail(409, 'needs_name', 'Nobody has a badge for this tag yet. Choose its name and icon.', { tag: claim.tag });
    }
    const n = cleanNaming(body);
    if (n.error) return fail(422, 'bad_naming', n.error);
    const t = now();
    const ins = await db.prepare(
      'INSERT OR IGNORE INTO tag_badges (tag, category, name, icon, flavor, named_by, named_by_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(claim.tag, claim.category, n.name, n.icon, n.flavor || '', auth.userId, nameHint || null, t, t).run();
    created = !!(ins.meta && ins.meta.changes);
    badge = await db.prepare('SELECT * FROM tag_badges WHERE tag = ?').bind(claim.tag).first();
  }
  // a visitor never overwrites a badge the person claimed themselves (the person's own script keeps it up to date)
  if (scannedBy !== null && mine && mine.scanned_by === null) {
    const row = await db.prepare('SELECT * FROM tag_holders WHERE user_id = ? AND tag = ?').bind(holder, claim.tag).first();
    return json({ ok: true, created, kept: true, badge: badgeView(badge), holder: holderView(row, badge) });
  }
  const t = now();
  await db.prepare(
    `INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, tag) DO UPDATE SET count = excluded.count, total = excluded.total, rank = excluded.rank, uploaders = excluded.uploaders, tier = excluded.tier, honorary = excluded.honorary, scanned_by = excluded.scanned_by, updated_at = excluded.updated_at`
  ).bind(holder, claim.tag, claim.count, claim.total, claim.rank, claim.uploaders, claim.tier, claim.honorary ? 1 : 0, scannedBy, t, t).run();
  const row = await db.prepare('SELECT * FROM tag_holders WHERE user_id = ? AND tag = ?').bind(holder, claim.tag).first();
  return json({ ok: true, created, badge: badgeView(badge), holder: holderView(row, badge) });
}

/** Does the person hold this badge only because the owner widened the 5th rank beyond the built-in 5%? (By the numbers saved with it.) */
async function heldOnlyByWiderRanks(env, userId, tag) {
  const site = await getSiteRules(env);
  if (site.rank5_pct <= SITE_DEFAULTS.rank5_pct) return false;
  const h = await env.PROFILES_DB.prepare("SELECT rank, uploaders FROM tag_holders WHERE user_id = ? AND tag = ? AND tier IN ('top1pct', 'top5pct')").bind(userId, tag).first();
  return !!h && h.rank != null && h.uploaders != null && !withinTop(h.rank, h.uploaders, SITE_DEFAULTS.rank5_pct) && withinTop(h.rank, h.uploaders, site.rank5_pct);
}

export async function publicRelease(env, auth, body) {
  const r = await rateLimit(env.KEYS_DB, `tbrelease:uid:${auth.userId}`, 150, 3600);
  if (!r.ok) return tooMany(r.retryAfter);
  const tag = cleanTag(body.tag);
  if (!tag) return fail(422, 'bad_claim', 'That is not a usable tag name.');
  // A script older than 2.7.0 only knows the top 5% cutoff: it would give up a badge that the rules in force still grant. Kept, the next scan
  // decides with live numbers.
  if (body.rules !== 2 && (await heldOnlyByWiderRanks(env, auth.userId, tag))) return json({ ok: true, released: false, kept: true });
  const res = await env.PROFILES_DB.prepare('DELETE FROM tag_holders WHERE user_id = ? AND tag = ?').bind(auth.userId, tag).run();
  if (isAdvKey(tag) && res.meta && res.meta.changes) await noteAdvReleased(env, auth.userId, tag); // the next count does not give it back
  return json({ ok: true, released: !!(res.meta && res.meta.changes) });
}

/** The person's own badges (and the data the script re-checks them with). */
export async function publicMine(env, auth) {
  const badges = await getTagBadges(env, auth.userId, { all: true });
  // advanced badges only for a script that says it knows them: an older one would try to check them like a tag and stop halfway
  return json({ ok: true, badges: auth.body && auth.body.adv === true ? badges : badges.filter((b) => b.category !== 'advanced') });
}

/** "Show / hide this badge on my profile" (2.0.0). A hidden badge is kept (and re-checked by the owner's script) but nobody else sees it. */
export async function publicVisibility(env, auth, body) {
  const r = await rateLimit(env.KEYS_DB, `tbvis:uid:${auth.userId}`, 300, 3600);
  if (!r.ok) return tooMany(r.retryAfter);
  const tag = cleanTag(body.tag);
  if (!tag) return fail(422, 'bad_claim', 'That is not a usable tag name.');
  if (typeof body.hidden !== 'boolean') return fail(422, 'bad_value', 'hidden must be true or false.');
  const res = await env.PROFILES_DB.prepare('UPDATE tag_holders SET hidden = ? WHERE user_id = ? AND tag = ?').bind(body.hidden ? 1 : 0, auth.userId, tag).run();
  // "no change" also happens when the value was already set, so the badge itself is looked up
  const held = await env.PROFILES_DB.prepare('SELECT hidden FROM tag_holders WHERE user_id = ? AND tag = ?').bind(auth.userId, tag).first();
  if (!held) return fail(404, 'not_held', 'You do not hold a badge for that tag.');
  return json({ ok: true, tag, hidden: !!held.hidden });
}

// ---------------------------------------------------------------- public: BUR

export async function publicBurRequest(env, auth, body, nameHint) {
  for (const [key, limit, window] of [[`burreq:uid:${auth.userId}`, 6, 86400], [`burreq:ip:${auth.ip}`, 20, 86400]]) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }
  if (body.kind === 'badge') return burBadgeRequest(env, auth, body, nameHint);
  if (body.kind === 'exclude' || body.kind === 'restore') return burExclusionRequest(env, auth, body, nameHint);
  const tag = cleanTag(body.tag);
  if (!tag) return fail(422, 'bad_tag', 'That is not a usable tag name.');
  const n = cleanNaming(body);
  if (n.error) return fail(422, 'bad_naming', n.error);

  await resolveDue(env);
  const db = env.PROFILES_DB;
  const badge = await db.prepare('SELECT * FROM tag_badges WHERE tag = ?').bind(tag).first();
  if (!badge) return fail(404, 'no_badge', 'There is no badge for that tag.');
  const oldFlavor = badge.flavor || '';
  const newFlavor = n.flavor === undefined ? null : n.flavor; // null = the request leaves the flavor text alone
  if (n.name === badge.name && n.icon === badge.icon && (newFlavor === null || newFlavor === oldFlavor)) return fail(422, 'no_change', 'That is the name, icon and flavor text the badge already has.');

  const live = (await db.prepare("SELECT * FROM bur_requests WHERE tag = ? AND status IN ('open','tie') AND kind = 'rename' ORDER BY ends_at, id").bind(tag).all()).results;
  if (live.some((r) => r.status === 'tie')) return fail(409, 'tie_pending', 'The last vote on this badge ended in a tie. The admin picks the winner; if nobody does, this badge opens for requests again a day later.');
  if (live.some((r) => r.requested_by === auth.userId)) return fail(409, 'already_requested', 'You already have an open request for this badge.');
  const wanted = JSON.stringify(changesOf({ new_name: n.name, new_icon: n.icon, new_flavor: newFlavor, old_name: badge.name, old_icon: badge.icon, old_flavor: oldFlavor }));
  if (live.some((r) => JSON.stringify(changesOf(r)) === wanted)) return fail(409, 'duplicate', 'Somebody already asked for exactly this. Go vote for it.');
  if (live.length >= BUR.maxPerRound) return fail(409, 'round_full', 'This badge already has the most competing requests it can have. Vote on those, or ask again after the round.');

  const t = now();
  // A first request opens a round of 3 days; a competing one joins the round that is already open and ends with it.
  const ends = live.length ? live[0].ends_at : t + days((await getSiteRules(env)).rename_days);
  const ins = await db.prepare(
    `INSERT INTO bur_requests (tag, new_name, new_icon, old_name, old_icon, requested_by, requested_by_name, created_at, ends_at, status, score, old_flavor, new_flavor)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 0, ?, ?)`
  ).bind(tag, n.name, n.icon, badge.name, badge.icon, auth.userId, nameHint || null, t, ends, oldFlavor, newFlavor).run();
  const row = await db.prepare(`${REQUEST_SELECT} WHERE r.id = ?`).bind(ins.meta.last_row_id).first();
  return json({ ok: true, request: requestView(row, { ups: 0, meh: 0, downs: 0 }, null), joined_round: live.length > 0 });
}

/** "Take this tag out of the badges" / "bring it back" (2.2.0). One open vote per tag; it runs 3 days like the others. */
async function burExclusionRequest(env, auth, body, nameHint) {
  const kind = body.kind;
  const tag = cleanTag(body.tag);
  if (!tag) return fail(422, 'bad_tag', 'That is not a usable tag name.');
  const reason = cleanText(body.reason, 200);
  await resolveDue(env);
  const db = env.PROFILES_DB;
  const badge = await db.prepare('SELECT * FROM tag_badges WHERE tag = ?').bind(tag).first();
  const excluded = await db.prepare('SELECT * FROM tag_exclusions WHERE tag = ?').bind(tag).first();
  let category;
  if (kind === 'exclude') {
    if (isBlockedName(tag)) return fail(422, 'blocked', `Tags with "${BLOCKED_NAME_TEXT}" in the name can never be badges, no vote is needed.`);
    if (excluded) return fail(409, 'already_excluded', 'This tag is already out of the badges.');
    category = badge ? badge.category : CATEGORIES.includes(body.category) ? body.category : null;
    if (!category) return fail(422, 'bad_category', `Which category is this tag? It must be one of: ${CATEGORIES.join(', ')}.`);
  } else {
    if (!excluded) return fail(404, 'not_excluded', 'This tag is not excluded.');
    category = excluded.category || (badge ? badge.category : null);
  }
  const open = await db.prepare("SELECT 1 AS x FROM bur_requests WHERE tag = ? AND kind IN ('exclude','restore','badge') AND status = 'open'").bind(tag).first();
  if (open) return fail(409, 'already_open', 'There is already an open vote about taking this tag out or bringing it back. Go vote on that one.');
  const t = now();
  const oldName = (badge && badge.name) || (excluded && excluded.name) || '';
  const oldIcon = (badge && badge.icon) || (excluded && excluded.icon) || '';
  // 2.3.0: what the vote takes is stored with it (a tag the admin took out needs 10 within 7 days, one the people voted out 2 within 3 days)
  const rule = restoreRule(kind === 'restore' ? excluded.excluded_by : 'vote', await getSiteRules(env));
  const ins = await db.prepare(
    `INSERT INTO bur_requests (tag, new_name, new_icon, old_name, old_icon, requested_by, requested_by_name, created_at, ends_at, status, score, kind, reason, category, need)
     VALUES (?, '', '', ?, ?, ?, ?, ?, ?, 'open', 0, ?, ?, ?, ?)`
  ).bind(tag, oldName, oldIcon, auth.userId, nameHint || null, t, t + rule.seconds, kind, reason || null, category, rule.need).run();
  const row = await db.prepare(`${REQUEST_SELECT} WHERE r.id = ?`).bind(ins.meta.last_row_id).first();
  return json({ ok: true, request: requestView(row, { ups: 0, meh: 0, downs: 0 }, null), joined_round: false });
}

/** The live number of posts of a tag from Danbooru (one request), or null when it cannot be read. */
async function liveTotal(env, tag) {
  try {
    const res = await danbooruGet(env, `/counts/posts.json?tags=${encodeURIComponent(tag)}`);
    if (!res.ok) { try { await res.body?.cancel(); } catch { /* ignore */ } return null; }
    const j = await res.json();
    const n = j && j.counts ? j.counts.posts : j && j.posts;
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  } catch (e) {
    return null;
  }
}

/**
 * "Request to be made a badge" (2.3.0): a vote to let the uploaders scan count a general / meta tag that is not a badge yet, because somebody qualifies by their
 * number of posts but the place among the uploaders cannot be known until the tag is counted. A tag of 20,000 to 99,999 posts needs a score of 3, a tag of
 * 100,000 posts or more a score of 10; the vote runs 7 days. The size of the tag is the census' number, else Danbooru's live count, else what the script says.
 */
async function burBadgeRequest(env, auth, body, nameHint) {
  const tag = cleanTag(body.tag);
  if (!tag) return fail(422, 'bad_tag', 'That is not a usable tag name.');
  if (isBlockedName(tag)) return fail(422, 'blocked', `Tags with "${BLOCKED_NAME_TEXT}" in the name can never be badges.`);
  const category = CENSUS.gated.includes(body.category) ? body.category : null;
  if (!category) return fail(422, 'bad_category', `Only ${CENSUS.gated.join(' and ')} tags need this vote. The category must be one of: ${CENSUS.gated.join(', ')}.`);
  await resolveDue(env);
  const db = env.PROFILES_DB;
  if (await db.prepare('SELECT 1 AS x FROM tag_badges WHERE tag = ?').bind(tag).first() && !(await waitsForCount(db, tag))) return fail(409, 'already_badge', 'This tag already is a badge.');
  if (await db.prepare('SELECT 1 AS x FROM tag_exclusions WHERE tag = ?').bind(tag).first()) return fail(409, 'excluded', 'This tag is out of the badges. Use the vote to bring it back instead.');
  if (await db.prepare("SELECT 1 AS x FROM bur_requests WHERE tag = ? AND kind IN ('exclude','restore','badge') AND status = 'open'").bind(tag).first()) return fail(409, 'already_open', 'There is already an open vote about this tag. Go vote on that one.');
  const cen = await db.prepare('SELECT total, approval, state FROM tag_census WHERE tag = ?').bind(tag).first();
  if (cen && cen.approval === 'approved' && cen.state !== 'done') return fail(409, 'already_approved', 'This tag is already approved: the uploaders scan counts it, nothing to vote on.');
  let total = cen && Number.isSafeInteger(cen.total) && cen.total > 0 ? cen.total : null;
  if (total === null) total = await liveTotal(env, tag);
  if (total === null && Number.isSafeInteger(body.total) && body.total > 0 && body.total < 1e10) total = body.total;
  if (total === null) return fail(503, 'cannot_check', 'The size of this tag could not be checked right now. Try again in a little while.');
  const site = await getSiteRules(env);
  if (total < site.big_from) return fail(422, 'too_small', `Tags with fewer than ${site.big_from.toLocaleString('en-US')} posts do not need a vote: the uploaders scan counts them by itself.`);
  const t = now();
  const need = badgeNeed(total, site);
  const ins = await db.prepare(
    `INSERT INTO bur_requests (tag, new_name, new_icon, old_name, old_icon, requested_by, requested_by_name, created_at, ends_at, status, score, kind, reason, category, need, total)
     VALUES (?, '', '', '', '', ?, ?, ?, ?, 'open', 0, 'badge', ?, ?, ?, ?)`
  ).bind(tag, auth.userId, nameHint || null, t, t + days(site.badge_days), cleanText(body.reason, 200) || null, category, need, total).run();
  const row = await db.prepare(`${REQUEST_SELECT} WHERE r.id = ?`).bind(ins.meta.last_row_id).first();
  return json({ ok: true, request: requestView(row, { ups: 0, meh: 0, downs: 0 }, null), joined_round: false });
}

export async function publicBurVote(env, auth, body) {
  for (const [key, limit, window] of [[`burvote:uid:${auth.userId}`, 200, 3600], [`burvote:ip:${auth.ip}`, 400, 3600]]) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }
  const id = Number(body.request_id);
  const vote = Object.prototype.hasOwnProperty.call(VOTES, body.vote) ? VOTES[body.vote] : null;
  if (!Number.isSafeInteger(id) || id < 1 || vote === null) return fail(422, 'bad_vote', 'Vote up, meh or down on a request.');

  await resolveDue(env);
  const db = env.PROFILES_DB;
  const req = await db.prepare(`${REQUEST_SELECT} WHERE r.id = ?`).bind(id).first();
  if (!req) return fail(404, 'no_request', 'That request does not exist.');
  if (req.status !== 'open' || req.ends_at <= now()) return fail(409, 'closed', 'Voting on this request has ended.');
  const t = now();
  await db.prepare(
    `INSERT INTO bur_votes (request_id, voter_id, vote, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (request_id, voter_id) DO UPDATE SET vote = excluded.vote, updated_at = excluded.updated_at`
  ).bind(id, auth.userId, vote, t, t).run();
  const counts = await voteCounts(env, [id]);
  return json({ ok: true, request: requestView(req, counts.get(id), body.vote) });
}

// ---------------------------------------------------------------- admin (the /database site)

export async function adminTagBadges(env) {
  await resolveDue(env);
  const rows = await env.PROFILES_DB.prepare(
    `SELECT b.*, (SELECT terms FROM adv_badges a WHERE a.key = b.tag) AS query, (SELECT COUNT(*) FROM tag_holders h WHERE h.tag = b.tag) AS holders,
            EXISTS (SELECT 1 FROM bur_requests r WHERE r.tag = b.tag AND r.status IN ('open','tie')) AS pending,
            EXISTS (SELECT 1 FROM tag_exclusions e WHERE e.tag = b.tag) AS excluded
     FROM tag_badges b ORDER BY b.category, b.name COLLATE NOCASE LIMIT 1000`
  ).all();
  return json({ ok: true, badges: rows.results.map((r) => badgeView(r, { holders: r.holders, pending: !!r.pending, excluded: !!r.excluded, ...(r.query ? { query: r.query } : {}) })) });
}

export async function adminExclusions(env) {
  await resolveDue(env);
  const rows = await env.PROFILES_DB.prepare('SELECT * FROM tag_exclusions ORDER BY created_at DESC LIMIT 1000').all();
  return json({ ok: true, exclusions: rows.results, blocked: [BLOCKED_NAME_TEXT] });
}

/** The admin takes a tag out of the badges by hand ("category" is needed for a tag that has no badge yet). */
export async function adminAddExclusion(env, rawTag, input) {
  const tag = tagFromParam(rawTag);
  if (!tag) return fail(422, 'bad_tag', 'That is not a usable tag name.');
  const src = input && typeof input === 'object' ? input : {};
  const badge = await env.PROFILES_DB.prepare('SELECT category FROM tag_badges WHERE tag = ?').bind(tag).first();
  const category = badge ? badge.category : CATEGORIES.includes(src.category) ? src.category : null;
  if (!category) return fail(422, 'bad_category', `Choose the category of the tag: ${CATEGORIES.join(', ')}.`);
  await excludeTag(env, tag, { category, reason: cleanText(src.reason, 200), by: 'admin' });
  return json({ ok: true });
}

export async function adminRemoveExclusion(env, rawTag) {
  const tag = tagFromParam(rawTag);
  if (!tag) return fail(404, 'not_excluded', 'This tag is not excluded.');
  if (!(await removeExclusion(env, tag))) return fail(404, 'not_excluded', 'This tag is not excluded.');
  return json({ ok: true });
}

/**
 * Re-grade (script 2.3.0, the admin's button and a one-time pass of the bot): tag badges somebody holds are judged again, without reading anything from Danbooru
 * and without scanning anybody. Two steps for every badge:
 *  1. from the numbers stored with it (count, total, place, number of uploaders) against today's rules: fixes the tier and the honorary mark of badges made under
 *     older rules (for example "honorary" for somebody who also has the normal requirement). A badge is never taken away here.
 *  2. from the tag census (the bot's finished ranking of the tag), only for badges that were last written before the place rules were fixed (`fixAt`, see
 *     rankFixAt): the place is worked out again from the ranking with the same rule as the bot's scan. A badge that is not in the top 15 is corrected on the
 *     spot; a place in the top 15 is not trusted to a ranking that can be weeks old (the bot looks those up in Danbooru's own report), and a badge the ranking
 *     no longer supports (or one from the retired "1% of the posts" rule that cannot be judged here) is not removed here either: those people are returned in
 *     `people` and the caller puts them into a priority scan, whose live numbers decide. A person's own claim is never changed by the census step (as in the
 *     bot's scans): their own script re-checks it about twice a day; such badges are only counted (`owner`).
 * `after` = [user id, tag] of the last badge of the previous chunk; one chunk is `limit` badges.
 * Resolves to { checked, changed, kept, moves: { "from -> to": n }, census: { fixed, live, owner, undecided, none }, people: [user ids], next: [user id, tag] | null }.
 */
export async function regradeBadges(env, { after = null, limit = 300, fixAt = null } = {}) {
  const rules = await getRules(env);
  const from = Array.isArray(after) && Number.isSafeInteger(after[0]) && typeof after[1] === 'string' ? after : [0, ''];
  const cut = Number.isSafeInteger(fixAt) ? fixAt : await rankFixAt(env);
  const rows = await env.PROFILES_DB.prepare(
    `SELECT h.user_id, h.tag, h.count, h.total, h.rank, h.uploaders, h.tier, h.honorary, h.scanned_by, h.updated_at, b.category
     FROM tag_holders h JOIN tag_badges b ON b.tag = h.tag WHERE (h.user_id, h.tag) > (?, ?) ORDER BY h.user_id, h.tag LIMIT ?`
  ).bind(from[0], from[1], limit).all();
  // the finished rankings of the tags that need one (a badge written after the fix does not)
  const wanted = [...new Set(rows.results.filter((r) => rules[r.category] && (r.updated_at || 0) < cut).map((r) => r.tag))];
  const census = new Map();
  if (wanted.length) {
    const found = await env.PROFILES_DB.prepare(
      'SELECT tag, state, uploaders, scanned, total, snap_posts, hist, top FROM tag_census WHERE tag IN (SELECT value FROM json_each(?)) AND hist IS NOT NULL'
    ).bind(JSON.stringify(wanted)).all();
    for (const c of found.results) {
      const hist = cleanHist(c.hist);
      if (!hist) continue;
      let top = null;
      try { top = c.top ? JSON.parse(c.top) : null; } catch (e) { top = null; }
      census.set(c.tag, { ...c, hist, top });
    }
  }
  const t = now();
  const changes = [];
  let kept = 0;
  const moves = {};
  const stat = { fixed: 0, live: 0, owner: 0, undecided: 0, none: 0 };
  const people = new Set();
  for (const r of rows.results) {
    if (!rules[r.category]) continue;
    // the stored place and uploaders only say "at least this many uploaders": that is exactly what judge() accepts as the lower bound
    const j = judge(rules, r.category, { count: r.count, total: r.total, rank: r.rank, uploaders: r.uploaders, uploadersMax: null, outside: false });
    let next = null; // what the badge becomes: { tier, honorary, rank, uploaders }
    if (j.tier) next = { tier: j.tier, honorary: j.honorary ? 1 : 0, rank: r.rank ?? null, uploaders: r.uploaders ?? null };
    // step 2: the census (only for badges older than the fix)
    const bot = r.scanned_by !== null || r.tier === 'share'; // the bot corrects this row on a scan (a person's own claim is left to their own script, except one from the retired 1% rule)
    const needLive = () => { stat.live += 1; people.add(r.user_id); };
    if ((r.updated_at || 0) < cut) {
      const cen = census.get(r.tag);
      if (!cen) {
        if (r.tier === 'share' && !j.tier) { stat.none += 1; needLive(); } // the retired rule: only a real check can give it a real tier
      } else {
        const n = uploadersOfHist(cen.hist);
        const rank = rankFromHist(cen.hist, r.count, ownFromTop(cen.top, r.user_id));
        const j2 = judge(rules, r.category, { count: r.count, total: r.total, rank, uploaders: n, uploadersMax: censusBounds(cen, r.total).max, outside: false });
        const pct = j2.tier === 'top1pct' || j2.tier === 'top5pct';
        const same = !!j2.tier && j2.tier === r.tier && (j2.honorary ? 1 : 0) === (r.honorary ? 1 : 0) && rank === (r.rank ?? null) && (pct ? n : null) === (r.uploaders ?? null);
        if (same) { /* the ranking agrees with the badge */ }
        else if (!bot) stat.owner += 1; // somebody's own claim: their script re-checks it about twice a day and sends the right numbers; the bot never overwrites it
        else if (!j2.tier) {
          if (j2.exact) needLive(); // the ranking says "no longer qualifies": the live numbers decide, nothing is taken away here
          else stat.undecided += 1; // cannot be proven either way
        } else if (rank <= TOP_CHECK) {
          needLive(); // a place in the top 15 is looked up in Danbooru's own report (the ranking can be weeks old)
        } else {
          next = { tier: j2.tier, honorary: j2.honorary ? 1 : 0, rank, uploaders: pct ? n : null };
          stat.fixed += 1;
        }
      }
    }
    if (!next) { if (!j.tier) kept += 1; continue; }
    const honorary = next.honorary;
    if (next.tier === r.tier && honorary === (r.honorary ? 1 : 0) && next.rank === (r.rank ?? null) && next.uploaders === (r.uploaders ?? null)) continue;
    changes.push({ user_id: r.user_id, tag: r.tag, tier: next.tier, honorary, rank: next.rank, uploaders: next.uploaders });
    const key = `${r.tier}${r.honorary ? '+honorary' : ''} -> ${next.tier}${honorary ? '+honorary' : ''}`;
    if (next.tier !== r.tier || honorary !== (r.honorary ? 1 : 0)) moves[key] = (moves[key] || 0) + 1;
    else moves['place or uploaders corrected'] = (moves['place or uploaders corrected'] || 0) + 1;
  }
  for (let i = 0; i < changes.length; i += 50) {
    const part = changes.slice(i, i + 50);
    await env.PROFILES_DB.prepare(
      `UPDATE tag_holders SET tier = (SELECT json_extract(value, '$.tier') FROM json_each(?1) WHERE json_extract(value, '$.user_id') = tag_holders.user_id AND json_extract(value, '$.tag') = tag_holders.tag),
         honorary = (SELECT json_extract(value, '$.honorary') FROM json_each(?1) WHERE json_extract(value, '$.user_id') = tag_holders.user_id AND json_extract(value, '$.tag') = tag_holders.tag),
         rank = (SELECT json_extract(value, '$.rank') FROM json_each(?1) WHERE json_extract(value, '$.user_id') = tag_holders.user_id AND json_extract(value, '$.tag') = tag_holders.tag),
         uploaders = (SELECT json_extract(value, '$.uploaders') FROM json_each(?1) WHERE json_extract(value, '$.user_id') = tag_holders.user_id AND json_extract(value, '$.tag') = tag_holders.tag),
         updated_at = ?2
       WHERE EXISTS (SELECT 1 FROM json_each(?1) WHERE json_extract(value, '$.user_id') = tag_holders.user_id AND json_extract(value, '$.tag') = tag_holders.tag)`
    ).bind(JSON.stringify(part), t).run();
  }
  const last = rows.results[rows.results.length - 1];
  return { checked: rows.results.length, changed: changes.length, kept, moves, census: stat, people: [...people], next: rows.results.length >= limit && last ? [last.user_id, last.tag] : null, writes: Math.ceil(changes.length / 50) };
}

/**
 * The moment the place rules were fixed (2.3.0), as far as the stored badges are concerned: the first time any Re-grade runs on the new Worker. A badge written
 * later (by a scan, a claim or a Re-grade) has the right place; the older ones are what the census step of regradeBadges looks at.
 */
export async function rankFixAt(env) {
  const key = 'rank_fix_230';
  const row = await env.KEYS_DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  const have = row ? Number(row.value) : 0;
  if (Number.isSafeInteger(have) && have > 0) return have;
  const t = now();
  await env.KEYS_DB.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').bind(key, String(t)).run();
  const again = await env.KEYS_DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return again && Number(again.value) > 0 ? Number(again.value) : t;
}

export async function adminTagRules(env) {
  const rules = await getRules(env);
  return json({ ok: true, rules, honorary_percent: rules.site.honorary_pct, ...publicSiteRules(rules.site), blocked: [BLOCKED_NAME_TEXT] });
}

export async function adminSaveTagRules(env, input) {
  const rules = input && typeof input === 'object' && input.rules ? input.rules : input;
  const bad = CATEGORIES.find((c) => !rules || !rules[c] || !Number.isSafeInteger(rules[c].min) || rules[c].min < 1 || !Number.isSafeInteger(rules[c].honorary) || rules[c].honorary < 1
    || (rules[c].pct !== undefined && !(typeof rules[c].pct === 'number' && rules[c].pct >= 0 && rules[c].pct <= 50))
    || (rules[c].plus !== undefined && typeof rules[c].plus !== 'boolean'));
  if (bad) return fail(422, 'bad_rules', `Every category needs two whole numbers (at least 1) and a percentage from 0 to 50: "${bad}" is missing or wrong.`);
  return json({ ok: true, rules: await saveRules(env, rules) });
}

export async function adminTagBadge(env, rawTag) {
  const tag = tagFromParam(rawTag);
  if (!tag) return fail(404, 'no_badge', 'There is no badge for that tag.');
  const badge = await env.PROFILES_DB.prepare('SELECT * FROM tag_badges WHERE tag = ?').bind(tag).first();
  if (!badge) return fail(404, 'no_badge', 'There is no badge for that tag.');
  const holders = await env.PROFILES_DB.prepare(
    `SELECT h.*, p.user_name FROM tag_holders h LEFT JOIN profiles p ON p.user_id = h.user_id WHERE h.tag = ? ORDER BY h.count DESC LIMIT 300`
  ).bind(tag).all();
  return json({
    ok: true,
    badge: badgeView(badge),
    holders: holders.results.map((h) => ({ user_id: h.user_id, user_name: h.user_name || null, count: h.count, total: h.total ?? null, rank: h.rank ?? null, tier: h.tier, updated_at: h.updated_at })),
  });
}

/** The admin writes a badge by hand: renames it, changes its icon or category, or creates one. */
export async function adminSaveTagBadge(env, rawTag, input) {
  const tag = tagFromParam(rawTag);
  if (!tag) return fail(422, 'bad_tag', 'That is not a usable tag name.');
  const src = input && typeof input === 'object' ? input : {};
  const existing = await env.PROFILES_DB.prepare('SELECT * FROM tag_badges WHERE tag = ?').bind(tag).first();
  const n = cleanNaming({ name: src.name !== undefined ? src.name : existing && existing.name, icon: src.icon !== undefined ? src.icon : existing && existing.icon, flavor: src.flavor !== undefined ? src.flavor : existing ? existing.flavor || '' : '' });
  if (n.error) return fail(422, 'bad_badge', n.error);
  // an advanced badge keeps its category whatever is sent
  const category = existing && isAdvKey(tag) ? existing.category : src.category === undefined ? (existing ? existing.category : null) : src.category;
  if (!CATEGORIES.includes(category) && !(existing && isAdvKey(tag))) return fail(422, 'bad_badge', `The category must be one of: ${CATEGORIES.join(', ')}.`);
  const t = now();
  if (existing) {
    await env.PROFILES_DB.prepare('UPDATE tag_badges SET category = ?, name = ?, icon = ?, flavor = ?, updated_at = ? WHERE tag = ?').bind(category, n.name, n.icon, n.flavor || '', t, tag).run();
  } else {
    await env.PROFILES_DB.prepare('INSERT INTO tag_badges (tag, category, name, icon, flavor, named_by, named_by_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)').bind(tag, category, n.name, n.icon, n.flavor || '', 'admin', t, t).run();
  }
  const row = await env.PROFILES_DB.prepare('SELECT * FROM tag_badges WHERE tag = ?').bind(tag).first();
  return json({ ok: true, badge: badgeView(row), created: !existing });
}

export async function adminDeleteTagBadge(env, rawTag) {
  const tag = tagFromParam(rawTag);
  if (!tag) return fail(404, 'no_badge', 'There is no badge for that tag.');
  const row = await env.PROFILES_DB.prepare('SELECT tag FROM tag_badges WHERE tag = ?').bind(tag).first();
  if (!row) return fail(404, 'no_badge', 'There is no badge for that tag.');
  const db = env.PROFILES_DB;
  if (isAdvKey(tag)) { await removeAdv(env, tag); return json({ ok: true }); }
  await db.prepare("DELETE FROM bur_votes WHERE request_id IN (SELECT id FROM bur_requests WHERE tag = ?)").bind(tag).run();
  await db.prepare('DELETE FROM bur_requests WHERE tag = ?').bind(tag).run();
  await db.prepare('DELETE FROM tag_holders WHERE tag = ?').bind(tag).run();
  await db.prepare('DELETE FROM tag_badges WHERE tag = ?').bind(tag).run();
  return json({ ok: true });
}

export async function adminRemoveHolder(env, rawTag, userId) {
  const tag = tagFromParam(rawTag);
  if (!tag) return fail(404, 'no_badge', 'There is no badge for that tag.');
  const r = await env.PROFILES_DB.prepare('DELETE FROM tag_holders WHERE user_id = ? AND tag = ?').bind(userId, tag).run();
  return json({ ok: true, removed: !!(r.meta && r.meta.changes) });
}

export async function adminBurList(env) {
  await resolveDue(env);
  const rows = await env.PROFILES_DB.prepare(
    `${REQUEST_SELECT}
     ORDER BY CASE r.status WHEN 'tie' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, r.id DESC LIMIT 200`
  ).all();
  const counts = await voteCounts(env, rows.results.map((r) => r.id));
  return json({ ok: true, requests: rows.results.map((r) => requestView(r, counts.get(r.id))), tie_seconds: days((await getSiteRules(env)).tie_days) });
}

/**
 * Who voted what on one request (2.3.0), for the window behind the "Who voted" button: { up: [{ id, name }], meh: [...], down: [...] }, the newest vote first.
 * The names come from where the Worker already knows them (passkey holders, people who asked for a request, profiles, the names of the uploaders scan); a voter
 * nobody knows yet is put on the bot's name list (a few minutes) and comes back with name null, which the script writes as "user #id". `names_pending` says so.
 */
export async function publicBurVoters(env, id) {
  const db = env.PROFILES_DB;
  const req = await db.prepare('SELECT id FROM bur_requests WHERE id = ?').bind(id).first();
  if (!req) return fail(404, 'no_request', 'There is no such request.');
  const rows = (await db.prepare('SELECT voter_id, vote FROM bur_votes WHERE request_id = ? ORDER BY updated_at DESC, voter_id LIMIT 1000').bind(id).all()).results;
  const ids = [...new Set(rows.map((r) => r.voter_id))];
  const have = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const j = JSON.stringify(ids.slice(i, i + 80));
    const sources = [
      [env.KEYS_DB, 'SELECT user_id AS id, user_name AS name FROM passkey_requests WHERE user_id IN (SELECT value FROM json_each(?))'],
      [db, 'SELECT user_id AS id, user_name AS name FROM badge_data WHERE user_id IN (SELECT value FROM json_each(?))'],
      [db, 'SELECT requested_by AS id, requested_by_name AS name FROM bur_requests WHERE requested_by IN (SELECT value FROM json_each(?)) AND requested_by_name IS NOT NULL'],
    ];
    for (const [conn, sql] of sources) {
      try {
        for (const r of (await conn.prepare(sql).bind(j).all()).results) if (r.name && !have.has(r.id)) have.set(r.id, String(r.name));
      } catch (e) { /* a name that cannot be found is shown as user #id */ }
    }
  }
  const found = await namesFor(env, ids, have);
  const out = { up: [], meh: [], down: [] };
  for (const r of rows) out[r.vote > 0 ? 'up' : r.vote < 0 ? 'down' : 'meh'].push({ id: r.voter_id, name: found.names.get(r.voter_id) || null });
  return json({ ok: true, request_id: id, ...out, names_pending: found.unknown > 0 });
}

/** The admin settles a tie by picking one of the tied requests. */
export async function adminBurPick(env, id) {
  await resolveDue(env);
  const db = env.PROFILES_DB;
  const req = await db.prepare('SELECT * FROM bur_requests WHERE id = ?').bind(id).first();
  if (!req) return fail(404, 'no_request', 'That request does not exist.');
  if (req.status !== 'tie') return fail(409, 'not_tied', 'Only a request from a tied vote can be picked.');
  const badge = await db.prepare('SELECT tag FROM tag_badges WHERE tag = ?').bind(req.tag).first();
  if (!badge) return fail(409, 'no_badge', 'The badge no longer exists.');
  const t = now();
  await applyRequest(env, req, t, 'tie');
  await rejectRivals(env, req, t, "'tie'");
  return json({ ok: true });
}

/**
 * "Approve now" (2.2.0): the admin decides an open (or tied) request without waiting for the round to end, for example when the votes already
 * make the wish clear. A rename goes onto the badge and the requests competing for the same thing are thrown out; an exclude / restore takes effect at once.
 */
export async function adminBurApprove(env, id) {
  await resolveDue(env);
  const db = env.PROFILES_DB;
  const req = await db.prepare('SELECT * FROM bur_requests WHERE id = ?').bind(id).first();
  if (!req) return fail(404, 'no_request', 'That request does not exist.');
  if (req.status !== 'open' && req.status !== 'tie') return fail(409, 'not_open', 'That request is not open.');
  const t = now();
  const c = (await voteCounts(env, [id])).get(id);
  await db.prepare('UPDATE bur_requests SET score = ? WHERE id = ?').bind(c.ups - c.downs, id).run();
  if (!req.kind || req.kind === 'rename') {
    const badge = await db.prepare('SELECT tag FROM tag_badges WHERE tag = ?').bind(req.tag).first();
    if (!badge) return fail(409, 'no_badge', 'The badge no longer exists.');
    if (!(await applyRequest(env, req, t, req.status))) return fail(409, 'not_open', 'That request is not open.');
    await rejectRivals(env, req, t, "'open','tie'");
    return json({ ok: true, applied: 'rename' });
  }
  if (!(await requestFits(env, req))) return fail(409, 'no_longer_fits', req.kind === 'exclude' ? 'This tag is already out of the badges.' : req.kind === 'restore' ? 'This tag is not excluded any more.' : 'This tag is excluded or already a badge.');
  const done = await db.prepare("UPDATE bur_requests SET status = 'applied', decided_at = ? WHERE id = ? AND status IN ('open','tie')").bind(t, id).run();
  if (!(done.meta && done.meta.changes)) return fail(409, 'not_open', 'That request is not open.');
  await applyExclusionKind(env, req, 'admin', id);
  return json({ ok: true, applied: req.kind });
}

/** The admin throws out a request (spam, a bad image). Open and tied requests only. */
export async function adminBurReject(env, id) {
  const r = await env.PROFILES_DB.prepare("UPDATE bur_requests SET status = 'rejected', decided_at = ? WHERE id = ? AND status IN ('open','tie')").bind(now(), id).run();
  if (!(r.meta && r.meta.changes)) return fail(409, 'not_open', 'That request is not open.');
  return json({ ok: true });
}
