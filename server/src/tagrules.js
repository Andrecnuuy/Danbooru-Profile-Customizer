// Which tags can become a badge, and how many uploads it takes (script 2.2.0).
//
// Every category has three numbers:
//   min        uploads of the tag a person needs for a normal badge (top 5% of the uploaders, or a place in the top 10 / 3 / 1)
//   pct        (0 = off) a second rule that grows with the tag: the person also needs this many PERCENT of all the posts of the tag.
//              Without `plus` the badge needs the bigger of the two numbers, so small tags keep the easy `min`, while a tag with millions of posts
//              (1girl, solo, white_shirt) needs so many uploads that it drops out by itself. With `plus` (script 2.3.0, general tags) the percentage
//              is added on top of `min`: `min` + pct% of the tag (200 + 0.1% of 500,000 posts = 700).
//   plus       true = `min` + pct% of the tag, false = the bigger of `min` and pct% of the tag (what rules saved before 2.3.0 mean).
//   honorary   uploads needed for an HONORARY badge: the person made more than a third (33%) of all the posts of the tag. That is for small
//              tags (a pet copyright with 600 posts, 250 of them by one person) that can never reach `min`. Honorary badges are shown in
//              front of all the others.
// The admin can change the numbers on the /database site (Tools -> Tag badge rules); they are kept in the settings table as JSON.
// Tags with "commentary" in the name (commentary, commentary_request, english_commentary ...) never become badges, and the people can
// vote tags in or out (see tagbadges.js: exclude / restore requests).

import { getSetting, setSetting } from './grants.js';
import { SITE_DEFAULTS, getSiteRules } from './siterules.js';

export const CATEGORIES = ['artist', 'copyright', 'character', 'general', 'meta'];

export const DEFAULT_RULES = {
  artist: { min: 100, honorary: 100, pct: 0, plus: false },
  copyright: { min: 1000, honorary: 500, pct: 0, plus: false },
  character: { min: 150, honorary: 75, pct: 0, plus: false },
  general: { min: 200, honorary: 250, pct: 0.1, plus: true },
  meta: { min: 500, honorary: 100, pct: 0, plus: false },
};

/** What the general rule was before 2.3.0 ("the bigger of 300 and 0.2% of the tag"): saved rules that still say exactly this move to the new numbers (see getRules). */
const OLD_GENERAL = { min: 300, honorary: 250, pct: 0.2 };

/** "More than this share (in percent) of the posts of the tag" = honorary. */
export const HONORARY_PERCENT = 33;

/** Tags that can never be a badge, whatever the votes say. */
export const BLOCKED_NAME_RE = /commentary/;
export const BLOCKED_NAME_TEXT = 'commentary';

const MAX_RULE = 1e7;

/** The rules with anything missing or silly replaced by the defaults. */
export function cleanRules(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const c of CATEGORIES) {
    const r = src[c] && typeof src[c] === 'object' ? src[c] : {};
    const ok = (n) => Number.isSafeInteger(n) && n >= 1 && n <= MAX_RULE;
    const pctOk = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 50;
    out[c] = {
      min: ok(r.min) ? r.min : DEFAULT_RULES[c].min,
      honorary: ok(r.honorary) ? r.honorary : DEFAULT_RULES[c].honorary,
      pct: pctOk(r.pct) ? Math.round(r.pct * 1000) / 1000 : DEFAULT_RULES[c].pct,
      // a category saved before 2.3.0 has no `plus`: it keeps meaning "the bigger of the two"
      plus: typeof r.plus === 'boolean' ? r.plus : (src[c] && typeof src[c] === 'object' ? false : DEFAULT_RULES[c].plus),
    };
  }
  return out;
}

/**
 * The category numbers carry the rank cutoffs of the "Rules" tab (2.7.0) as `rules.site`, so every place that judges a tag uses them without
 * being handed them separately. It is not enumerable: what is stored, sent or compared is still just the categories.
 */
const siteOf = (rules) => (rules && rules.site) || SITE_DEFAULTS;

export async function getRules(env) {
  const [rules, site] = await Promise.all([storedRules(env), getSiteRules(env)]);
  return Object.defineProperty(rules, 'site', { value: site, enumerable: false });
}

async function storedRules(env) {
  const raw = await getSetting(env, 'tag_rules', '');
  if (!raw) return cleanRules(null);
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) { return cleanRules(null); }
  const rules = cleanRules(parsed);
  // 2.3.0: a general rule that still has the old default numbers (nobody changed them) moves to the new default (200 + 0.1% of the tag); a changed one is left alone
  const g = parsed && parsed.general;
  if (g && typeof g === 'object' && g.plus === undefined && g.min === OLD_GENERAL.min && g.honorary === OLD_GENERAL.honorary && g.pct === OLD_GENERAL.pct) {
    rules.general = { ...DEFAULT_RULES.general };
    try { await setSetting(env, 'tag_rules', JSON.stringify(rules)); } catch (e) { /* the next read does it again */ }
  }
  return rules;
}

export async function saveRules(env, input) {
  const rules = cleanRules(input);
  await setSetting(env, 'tag_rules', JSON.stringify(rules));
  return rules;
}

export const isBlockedName = (tag) => BLOCKED_NAME_RE.test(String(tag || ''));

/** More than 33% (a third, unless the owner changed it) of the posts of the tag. */
export const overHonoraryShare = (count, total, percent = HONORARY_PERCENT) => Number.isFinite(count) && Number.isFinite(total) && total > 0 && count * 100 > total * percent;

/** The fewest uploads that make an honorary badge of a tag: the category's honorary minimum, and more than the honorary share of the tag's posts (null = the tag's size is unknown). */
export function honoraryCount(rules, category, total) {
  const r = rules[category];
  if (!r || !Number.isFinite(total) || total <= 0) return null;
  return Math.max(r.honorary, Math.floor((total * siteOf(rules).honorary_pct) / 100) + 1);
}

/** Does the person reach the honorary badge of a category? (the numbers are the person's uploads of the tag and all posts of the tag) */
export function honoraryFor(rules, category, count, total) {
  const r = rules[category];
  return !!r && Number.isFinite(count) && count >= r.honorary && overHonoraryShare(count, total, siteOf(rules).honorary_pct);
}

/** The lowest number of uploads that can matter for a category: below it nothing more has to be read from Danbooru. */
export const lowestFor = (rules, category) => Math.min(rules[category].min, rules[category].honorary);

/**
 * How many uploads a normal badge of this tag needs: the bigger of `min` and `pct` percent of all the posts of the tag, or (`plus`) `min` plus that percentage.
 * Returns null when the category has a percentage and the total number of posts of the tag is not known (nothing can be decided then).
 */
export function needFor(rules, category, total) {
  const r = rules[category];
  if (!r.pct) return r.min;
  if (!Number.isFinite(total) || total <= 0) return null;
  const share = Math.ceil((total * r.pct) / 100);
  return r.plus ? r.min + share : Math.max(r.min, share);
}

/**
 * What the uploader report says about the number of uploaders of a tag. `counts` = the uploads of every uploader it listed (the top ones),
 * `total` = all posts of the tag (or null).
 *   min: the tag has at least this many uploaders (the ones that were listed).
 *   max: it has at most this many. A list shorter than 100 is the whole list; a longer one could be cut off, then every uploader that is
 *        not listed still made at least one post, so max = listed + (posts of the tag that the listed uploaders did not make). null = unknown.
 * Neither number can be too generous, which is what lets the decision below never give a badge by mistake (and never take one by mistake).
 */
export function uploaderBounds(counts, total) {
  const list = Array.isArray(counts) ? counts.filter((n) => Number.isFinite(n) && n >= 0) : [];
  const n = list.length;
  let max = null;
  if (n < 100) max = n;
  else if (Number.isFinite(total) && total > 0) max = n + Math.max(0, total - list.reduce((a, b) => a + b, 0));
  return { min: n, max };
}

/**
 * The tag census (census.js): the whole ranking of a tag, counted by the bot reading the tag's posts (every uploader with the number of posts they made).
 * It can stop early: the uploader report shows the top 100 places (and a logged-in Gold member's script reaches place 150), and place x 100 is at most
 * 15,000, so a tag with 15,000 different uploaders has every one of those places inside its top 1%. Counting further only matters for the place of
 * people below place 150. Such a tag is 'big': its ranks come from the report. The cap can be raised on the /database site; the bigger it is, the more the
 * bot has to hold in memory and in the database row (the free plan's 10 ms of processor time per minute is what limits it).
 */
export const CENSUS = {
  capDefault: 15000, // 150 places x 100 = 15,000
  capMin: 15000,
  capMax: 100000, // (the working list has to fit in one database row: 8 bytes per uploader)
  page: 200, // posts per request (Danbooru's maximum)
  maxPages: 25, // pages one tick reads at most (keeps the processor time of one run small)
  maxPosts: 1000000, // a tag with more posts than this waits for the admin (hours of reading); Danbooru cannot make its uploader report either
  // The whitelist (2.3.0): a general or meta tag with many posts is not counted before the admin approves it (the huge, pointless tags like 1girl or
  // highres cost hours and make no useful badge). Tags that are already being counted or are counted stay as they are. How many posts that takes is
  // set on the /database site (siterules.js, "big_from").
  gated: ['general', 'meta'],
};

/** The uploader report: the top 100 places, and the script of a logged-in Gold member reaches place 150 by excluding the first 50 uploaders (the limit Danbooru allows). */
export const REPORT_ROWS = 100;
export const REPORT_EXCLUDE = 50;
export const REPORT_REACH = REPORT_ROWS + REPORT_EXCLUDE;

/** The ranking histogram [[posts, uploaders with exactly that many], ...] (biggest first) from JSON text or an array; null when it is not one. */
export function cleanHist(raw) {
  let h = raw;
  if (typeof h === 'string') { try { h = JSON.parse(h); } catch (e) { return null; } }
  if (!Array.isArray(h) || !h.length) return null;
  const out = [];
  let last = Infinity;
  for (const e of h) {
    if (!Array.isArray(e) || !Number.isSafeInteger(e[0]) || !Number.isSafeInteger(e[1]) || e[0] < 1 || e[1] < 1 || e[0] >= last) return null;
    last = e[0];
    out.push([e[0], e[1]]);
  }
  return out;
}

/** A place this good or better (by the census) is double-checked against Danbooru's own uploader report before a top 15 badge is given (2.3.0). */
export const TOP_CHECK = 15;

/** How many uploaders the histogram holds. */
export const uploadersOfHist = (hist) => hist.reduce((a, e) => a + e[1], 0);

/**
 * The place of somebody with `count` posts: 1 + the uploaders who made more (ties share the better place, 2.3.0: the same rule everywhere, the report, the
 * census and the python scan). `own` = what the census stored for this very person (see ownFromTop): when it is more than their count now (posts were
 * deleted since the census counted) that entry is themselves and not somebody ahead of them, so it is not counted.
 */
export function rankFromHist(hist, count, own = null) {
  let ahead = 0;
  for (const e of hist) {
    if (e[0] <= count) break;
    ahead += e[1];
  }
  if (Number.isSafeInteger(own) && own > count && ahead > 0) ahead -= 1;
  return ahead + 1;
}

/** What the census stored for one account in the top rows it keeps ([[id, name, posts], ...]), or null when the account is not among them. */
export function ownFromTop(top, id) {
  if (!Array.isArray(top) || !Number.isSafeInteger(id)) return null;
  for (const e of top) if (Array.isArray(e) && e[0] === id && Number.isSafeInteger(e[2])) return e[2];
  return null;
}

/**
 * The worst place that the share alone proves (2.3.0). Somebody with `count` of a tag's `total` posts has at most this place whatever the other uploaders
 * did: if j others each made more than `count`, then total >= count + j x (count + 1), so a place of 2 or worse needs the place to be below total / count.
 * So count x 2 >= total proves place 1, count x 4 >= total place 3 and count x 11 >= total place 10. null when there is nothing to prove with.
 */
export function provableRank(count, total) {
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(total) || count < 1 || count > total) return null;
  return Math.max(1, Math.ceil(total / count) - 1);
}

/** What the people at place 1, 3 and 10 made: { 1: n, 3: n, 10: n } (a place the list is too short for is left out). */
export function leadersFromHist(hist) {
  const out = {};
  let seen = 0;
  const want = [1, 3, 10];
  for (const e of hist) {
    seen += e[1];
    while (want.length && seen >= want[0]) out[want.shift()] = e[0];
    if (!want.length) break;
  }
  return out;
}

/**
 * What a census row ({ state, uploaders, scanned, snap_posts, hist }, see census.js; `hist` already parsed or null) says about the number of uploaders of a
 * tag: { min, max } like uploaderBounds(). `totalNow` = the posts the tag has now.
 *   a finished ranking (hist): exactly the uploaders it holds, and at most that many plus the posts made since it was counted (each new uploader made one)
 *   no ranking yet: what the bot has seen so far is a lower bound (state 'big': it stopped at the cap, the tag has at least that many, nothing is known about more)
 * No census (or nothing counted yet) gives { min: null, max: null }.
 */
export function censusBounds(c, totalNow) {
  if (!c) return { min: null, max: null };
  if (Array.isArray(c.hist) && c.hist.length) {
    const n = uploadersOfHist(c.hist);
    const grown = Number.isFinite(totalNow) && Number.isFinite(c.snap_posts) ? Math.max(0, totalNow - c.snap_posts) : null;
    return { min: n, max: grown === null ? null : n + grown };
  }
  if (!Number.isFinite(c.uploaders) || c.uploaders < 1) return { min: null, max: null };
  const min = c.uploaders;
  if (c.state === 'big' || !Number.isFinite(c.scanned) || !Number.isFinite(totalNow)) return { min, max: null };
  return { min, max: min + Math.max(0, totalNow - c.scanned) };
}

/** Two answers about the same number: the bigger lower bound and the smaller upper bound. When they contradict each other (stale data) only `a` counts. */
export function mergeBounds(a, b) {
  const lows = [a && a.min, b && b.min].filter(Number.isFinite);
  const highs = [a && a.max, b && b.max].filter(Number.isFinite);
  const min = lows.length ? Math.max(...lows) : 0;
  const max = highs.length ? Math.min(...highs) : null;
  if (max !== null && min > max) return { min: a && Number.isFinite(a.min) ? a.min : 0, max: a && Number.isFinite(a.max) ? a.max : null };
  return { min, max };
}

/**
 * The regular tier (top1 / top3 / top10 / top1pct / top5pct) that the numbers give, and whether the answer "none" is final: { tier, exact }.
 *   rank       the person's place in the uploader report, null when they are not in the listed rows
 *   uploaders  at least this many uploaders listed (uploaderBounds().min), uploadersMax at most this many (null = unknown)
 *   outside    the person is not in the listed rows because they made fewer posts than every listed uploader (so their rank is below the list)
 * The place and the number of uploaders come from the tag census (census.js) when the bot has counted the tag; otherwise the place comes from the uploader
 * report (a list shorter than 100 rows is the whole list) and the number of uploaders from the report and the census' partial numbers, merged with
 * mergeBounds(). The report only gives the place up to its rows: somebody who is not in them has no top 1% / 5% badge.
 * The 4th rank (tier key 'top1pct') means rank x 100 <= the number of uploaders x its percentage, the 5th ('top5pct', the weaker tier, shown greyscale)
 * the same with its percentage; the defaults are 1% and 5%, the owner can change both (siterules.js). The keys keep their old names. With only
 * a lower bound of the uploaders that is certain when it holds, impossible when even the upper bound is too small, and otherwise unknown (exact
 * false): the script then says it could not be verified instead of guessing. A cut-off list can prove top 5% where it cannot prove top 1%; the
 * badge is then top 5% until a later check proves more.
 * The old "at least 1% of the posts" shortcut is gone (it said nothing about the percentage of uploaders).
 * 2.3.0: the share alone can prove a place (provableRank): count x 2 >= total is place 1, x 4 place 3, x 11 place 10, whatever the lists say.
 */
export function regularVerdict(rules, category, { count, total, rank, uploaders, uploadersMax, outside }) {
  const r = rules[category];
  if (!r || !Number.isFinite(count)) return { tier: null, exact: false };
  if (count < r.min) return { tier: null, exact: true }; // below the base number: a final answer, whatever the total of the tag is
  const need = needFor(rules, category, total);
  if (need === null) return { tier: null, exact: false };
  if (count < need) return { tier: null, exact: true };
  // The share can prove a place without any list (2.3.0). A listed or counted place worse than that is out of date: the proof wins. A place that only the
  // share gives is an upper bound ("at best this place or better"), so a failed percentage test with it says nothing final.
  let bound = false;
  const proven = outside ? null : provableRank(count, total);
  if (proven !== null && (rank == null || proven < rank)) { rank = proven; bound = true; }
  if (rank === 1) return { tier: 'top1', exact: true };
  if (rank != null && rank <= 3) return { tier: 'top3', exact: true };
  if (rank != null && rank <= 10) return { tier: 'top10', exact: true };
  const most = Number.isFinite(uploadersMax) ? uploadersMax : null;
  const { rank4_pct: pct4, rank5_pct: pct5 } = siteOf(rules);
  if (rank != null) {
    if (Number.isFinite(uploaders) && withinTop(rank, uploaders, pct4)) return { tier: 'top1pct', exact: true };
    if (Number.isFinite(uploaders) && withinTop(rank, uploaders, pct5)) return { tier: 'top5pct', exact: true };
    return { tier: null, exact: !bound && most !== null && !withinTop(rank, most, pct5) };
  }
  // Not among the listed rows because the person made fewer posts than the last listed uploader: their place is beyond the report (100 rows, 150 with the
  // exclusion request). The rule (2.2.1): the top 1% / 5% is inside those places for most tags, so beyond them there is none, and that answer is final.
  // (A finished census ranking has no such limit: its place is exact, see evaluateTag.)
  // With a 5th rank wider than 5% that is no longer a fair assumption, so then nothing is concluded (and nothing taken away).
  if (outside && Number.isFinite(uploaders) && uploaders >= 100) return { tier: null, exact: pct5 <= SITE_DEFAULTS.rank5_pct };
  return { tier: null, exact: false };
}

/** Is place `rank` of `uploaders` inside the top `pct` percent? Counted in tenths of a percent, so no rounding can creep in. */
export const withinTop = (rank, uploaders, pct) => rank * 1000 <= uploaders * Math.round(pct * 10);

export const regularTier = (rules, category, nums) => regularVerdict(rules, category, nums).tier;

/**
 * What the numbers earn: { tier, honorary, exact }. `honorary` is a flag of its own (more than 33% of the tag); a person with a regular tier
 * keeps it, and one who only reaches the honorary minimum gets the tier 'honorary'. tier null = nothing; `exact` says whether "nothing" is a
 * final answer (a person's badge is only taken away on a final answer, never because something could not be read).
 */
export function judge(rules, category, nums) {
  const honorary = honoraryFor(rules, category, nums.count, nums.total);
  const v = regularVerdict(rules, category, nums);
  const tier = v.tier || (honorary ? 'honorary' : null);
  return { tier, honorary, exact: !!tier || v.exact };
}

/**
 * The fast scan: from the related tags of user:NAME (Danbooru gives each tag's FREQUENCY among the person's posts and the tag's total post
 * count) pick the tags that could earn a badge, so only those need an exact count. `items` = [{ tag, total, frequency }] of one category,
 * `uploads` = how many posts the person uploaded. The estimate is frequency x uploads; it comes from a sample of the person's posts, so a
 * tag stays in when the estimate is at least `slack` (default half) of what it needs. Without a frequency the tag is kept, but only the
 * first `maxUnknown` of those. Returns [{ tag, category, total, estimate }], most likely first.
 */
export function pickCandidates(rules, category, items, uploads, { max = 30, slack = 0.5, maxUnknown = 40 } = {}) {
  const r = rules[category];
  const known = [];
  const unknown = [];
  const seen = new Set();
  for (const it of Array.isArray(items) ? items : []) {
    const tag = it && typeof it.tag === 'string' ? it.tag : '';
    if (!tag || seen.has(tag) || isBlockedName(tag)) continue;
    seen.add(tag);
    const total = Number.isFinite(it.total) && it.total > 0 ? it.total : null;
    if (total !== null && total < lowestFor(rules, category)) continue; // the whole tag is smaller than any badge needs
    if (Number.isFinite(it.frequency) && Number.isFinite(uploads) && uploads > 0) {
      const estimate = Math.round(it.frequency * uploads);
      const need = needFor(rules, category, total);
      const regular = estimate >= (need === null ? r.min : need) * slack;
      // an honorary badge needs more than a third of a small tag: only possible when the estimate is close to the tag's size
      const honorary = estimate >= r.honorary * slack && (total === null || estimate >= (total * siteOf(rules).honorary_pct * slack) / 100);
      if (regular || honorary) known.push({ tag, category, total, estimate });
    } else {
      unknown.push({ tag, category, total, estimate: null });
    }
  }
  known.sort((a, b) => b.estimate - a.estimate);
  return known.slice(0, max).concat(unknown.slice(0, maxUnknown));
}

/** How many related tags to ask Danbooru for, per category (the general list is long: the most frequent ones are the very common tags). */
export const RELATED_LIMIT = { artist: 100, copyright: 100, character: 100, general: 200, meta: 100 };
/** Danbooru's numbers for the tag categories. */
export const CATEGORY_IDS = { artist: 1, copyright: 3, character: 4, general: 0, meta: 5 };
