// The scan bot (script 2.2.0).
//
// It goes through people ahead of time, so their medals and tag badges are ready when they (or a visitor) open a profile:
//   * "verified" job:  everybody who uses the script (passkey holders and people with a saved profile)
//   * "temporary" job: the top 1000 uploaders of Danbooru (10 pages of 100 from /users?search[order]=post_upload_count) who do NOT use the script.
// Both are separate jobs. The first run of each is started by the admin; the verified job then repeats itself every 3 weeks, the temporary
// one only when the admin orders it. The admin switches the whole bot on or off on the /database site.
//
// How it runs on a Worker: a cron trigger fires every minute and each time does a small slice of work ("tick"). Cloudflare's free plan lets one
// invocation make only 50 subrequests (web requests AND database queries), so a tick works on a budget (default 40, SCAN_TICK_REQUESTS raises it
// on a paid plan) and every person's scan is a little state machine that is saved between ticks. The scan reads Danbooru slowly (one request
// every 250 ms) with the honest user agent, takes the number of the 429 / protection page as "stop for 30 minutes" and tells the admin once.
//
// The fast tag scan (the idea of the people who use the script): Danbooru's related tags of user:NAME list each tag's FREQUENCY among the person's
// posts. frequency x uploads estimates how many posts of the tag the person made, so only the plausible tags get an exact count (and the
// uploader report) instead of every tag of the person. See tagrules.js pickCandidates.
//
// What the bot writes: the medal numbers as the "temp" data (scanned_by 0, never over a person's own data), tag badges as holders (scanned_by 0,
// never over a badge the person claimed themselves) for badges that exist, and "candidates" for tags nobody has a badge for yet: those are only
// kept, the person is told in Customize Profile that the badge is available.
//
// The python scripts (agent/dpc_scan.py) do the same reading from the admin's own computer and hand the raw numbers to ingestScan() through the agent API.

import { STAT_KEYS, STAT_KEYS_MORE, cleanBadgeInput, cleanText, isCount, isId, listDefs, upsertBadges } from './badges.js';
import { danbooruGet, why } from './danbooru.js';
import { getSetting, setSetting } from './grants.js';
import { notify } from './notify.js';
import { BUR, cleanTag, regradeBadges } from './tagbadges.js';
import { readOnly } from './readonly.js';
import { getSiteRules } from './siterules.js';
import { CATEGORIES, CATEGORY_IDS, CENSUS, REPORT_ROWS, RELATED_LIMIT, TOP_CHECK, censusBounds, cleanHist, getRules, honoraryCount, isBlockedName, judge, leadersFromHist, lowestFor, mergeBounds, needFor, ownFromTop, pickCandidates, rankFromHist, uploaderBounds, uploadersOfHist } from './tagrules.js';
import { ADV, settleAdv } from './advbadges.js';
import { CENSUS_KEYS, censusCap, censusShare, censusStep, dropWaiters, nameStep, namesPending, noteWaiters, pickCensus, readyWaiters, wantCensus, wantedBy } from './census.js';
import { fail, json, now } from './util.js';

export const SCAN = {
  tickRequests: 40, // web requests + database queries one cron tick may use (the free plan allows 50 per invocation)
  minTick: 30, // saving one person alone takes 12 queries, the start of a tick 7 and the end 2
  maxTick: 900,
  paceMs: 250, // between two requests to Danbooru
  reserve: 4, // queries kept back for saving the state at the end of a tick
  saveCost: 18, // database queries of saving one person (ingestScan)
  lockSeconds: 150,
  pauseSeconds: 30 * 60, // Danbooru's bot protection ("Just a moment" page, 403): a long rest
  blockMinutes: [2, 5, 10, 15], // a rate limit (429): the rest grows with every refusal in a row and starts over after a clean run
  settlePeople: 2, // waiting people checked again per tick (their tag's ranking is finished now)
  settleCost: 10, // database queries of checking one person again
  notifyEverySeconds: 6 * 3600,
  rescanSeconds: 21 * 86400, // verified people are scanned again every 3 weeks
  maxTries: 3,
  maxVerify: 60, // tags counted exactly per person
  maxVerifyProgress: 90, // ... for a verified person (their badge progress covers the near misses too, a slower scan is fine)
  progressSlack: 0.4, // a tag is looked at when the estimate is at least this part of what its badge needs (half for the temporary profiles)
  nearRatio: 0.4, // a tag counts as a near miss for the progress when the person has at least this part of what it needs
  progressRows: 120, // tags kept per person in the progress
  feedbackPages: 5,
  topUsers: 1000,
  topPage: 100,
  keepJobs: 12,
  keepNewJobs: 5,
};

const KINDS = ['verified', 'temporary'];
const SETTING_KEYS = ['scan_on', 'scan_pause_until', 'scan_lock', 'scan_done_verified', 'scan_done_temporary', 'scan_error', 'scan_error_at', 'scan_notified_at', 'scan_tick_at', 'scan_block_n', 'scan_tick_info', 'regrade_230', ...CENSUS_KEYS];

// ---------------------------------------------------------------- budget, errors and the reader

export class Out extends Error {} // the tick has no requests left
export class Blocked extends Error { // Danbooru refuses us (rate limit or its bot protection): stop for a while
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}
export class Gone extends Error {} // the page does not exist (the account was deleted)
export class Trouble extends Error {} // one read failed: try this person again later (`detail`: what Danbooru said, when it said something)

/** The short reason in a Danbooru error answer ({ success: false, error: 'ActiveRecord::QueryCanceled', message: 'PG::QueryCanceled: ERROR: canceling statement due to statement timeout' }), or ''. */
export function errorDetail(text) {
  const body = String(text || '').slice(0, 100000);
  let msg = '';
  try {
    const j = JSON.parse(body);
    msg = String((j && (j.message || j.error)) || '');
  } catch (e) {
    // cut off or not quite JSON: the message is still found by its name; an HTML error page says nothing useful
    const m = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(body.slice(0, 6000));
    msg = m ? m[1].replace(/\\n/g, ' ') : '';
  }
  return msg.replace(/^PG::\w+:\s*ERROR:\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

class Meter {
  constructor(limit) { this.limit = limit; this.used = 0; }
  take(n = 1, final = false) {
    if (this.used + n > this.limit - (final ? 0 : SCAN.reserve)) throw new Out('budget');
    this.used += n;
  }
  get left() { return this.limit - SCAN.reserve - this.used; }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Reader {
  constructor(env, meter, pace) { this.env = env; this.meter = meter; this.pace = pace; this.last = 0; this.requests = 0; this.took = 0; }

  async get(path, accept) {
    this.meter.take();
    if (this.pace > 0 && this.last) {
      const wait = this.last + this.pace - Date.now();
      if (wait > 0) await sleep(wait);
    }
    let res;
    const began = Date.now();
    try {
      res = await danbooruGet(this.env, path, accept);
    } catch (e) {
      this.last = Date.now();
      this.took = this.last - began;
      throw new Trouble('unreachable');
    }
    this.last = Date.now();
    this.took = this.last - began; // how long Danbooru needed (the census slices its searches by it)
    this.requests += 1;
    if (res.ok) return res;
    // what Danbooru says about a search it gave up on ("canceling statement due to statement timeout") is kept with the error: it is the only way to see WHY a tag fails
    let detail = '';
    if (res.status >= 500) {
      try { detail = errorDetail(await res.text()); } catch { /* no detail */ }
    } else {
      try { await res.body?.cancel(); } catch { /* ignore */ }
    }
    const type = res.headers.get('content-type') || '';
    if (res.status === 429) throw new Blocked('danbooru_429', 429);
    // Cloudflare's "Just a moment" page (or any HTML refusal): the whole server is held back. A JSON 403 is only Danbooru refusing one search.
    if (res.status === 403 && (res.headers.get('cf-mitigated') === 'challenge' || /text\/html/i.test(type))) throw new Blocked('danbooru_403', 403);
    if (res.status === 404) throw new Gone('not_found');
    const trouble = new Trouble('danbooru_' + res.status);
    trouble.detail = detail;
    throw trouble;
  }

  async json(path) {
    const res = await this.get(path, 'application/json');
    try { return await res.json(); } catch (e) { throw new Trouble('bad_response'); }
  }

  async text(path) {
    const res = await this.get(path, 'text/html');
    try { return await res.text(); } catch (e) { throw new Trouble('bad_response'); }
  }
}

/** The error classes that must travel up to the tick; everything else of one optional read is swallowed. */
const mustTravel = (e) => e instanceof Out || e instanceof Blocked;

// ---------------------------------------------------------------- reading Danbooru's answers (exported for the tests and the python parity checks)

const numbersIn = (text) => (String(text || '').match(/\d[\d,]*/g) || []).map((n) => Number(n.replace(/,/g, '')));
export const nameForSearch = (name) => String(name || '').trim().replace(/ /g, '_');
const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&');
const plain = (s) => decode(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** The statistics table of a Danbooru profile page: { 'post changes': '1234', ... } (lower-case labels), or null when the page has none. */
export function parseStatsHtml(html) {
  const table = /<table[^>]*class\s*=\s*["'][^"']*\buser-statistics\b[^"']*["'][^>]*>([\s\S]*?)<\/table>/i.exec(String(html || ''));
  if (!table) return null;
  const rows = {};
  for (const tr of table[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...tr[1].matchAll(/<t([hd])[^>]*>([\s\S]*?)<\/t\1>/gi)];
    if (cells.length >= 2) {
      const label = plain(cells[0][2]).toLowerCase();
      rows[label] = plain(cells[1][2]);
      // the earlier names are links: how many of them is the count (see statsFrom)
      if (PAST_NAMES_LABEL.test(label)) rows[`${label} [links]`] = String((cells[1][2].match(/<a\b/gi) || []).length);
    }
  }
  return Object.keys(rows).length ? rows : null;
}

export const LEVEL_ORDER = ['member', 'gold', 'platinum', 'builder', 'contributor', 'approver', 'moderator', 'admin', 'owner'];
/** What Danbooru might call the row with a person's earlier names (nobody who could look it up had one at hand: several names are accepted). */
export const PAST_NAMES_LABEL = /^(previous|past|old|former) (user ?)?names?$|^name (history|changes)$/;

/** The numbers the script's BadgeData.collect takes from those rows (flags are never read by the bot: only a person can share them). */
export function statsFrom(rows) {
  const first = (...labels) => {
    for (const label of labels) {
      const n = numbersIn(rows[label])[0];
      if (Number.isFinite(n)) return n;
    }
    return null;
  };
  const note = numbersIn(rows['note changes']);
  const inPosts = /\bin\s+(\d[\d,]*)\s+posts?\b/i.exec(rows['note changes'] || '');
  const joined = /(\d{4}-\d{2}-\d{2})/.exec(rows['join date'] || '');
  const stats = {
    uploads: first('uploads', 'post uploads', 'posts'),
    approvals: first('approvals'),
    post_changes: first('post changes'),
    note_changes: note.length ? note[0] : null,
    translated_posts: inPosts ? Number(inPosts[1].replace(/,/g, '')) : null,
    flags: null,
  };
  if (joined) stats.joined = joined[1];
  // the other numbers of the table (script 2.2.2): only the ones that could be read are added
  const addNum = (key, n) => { if (Number.isFinite(n)) stats[key] = n; };
  const part = (re, text) => { const m = re.exec(text || ''); return m ? Number(m[1].replace(/,/g, '')) : null; };
  addNum('deleted_posts', first('deleted posts'));
  addNum('favorites', first('favorites'));
  addNum('votes_posts', part(/(\d[\d,]*)\s+posts?\b/i, rows.votes));
  addNum('votes_comments', part(/(\d[\d,]*)\s+comments?\b/i, rows.votes));
  addNum('votes_forum_posts', part(/(\d[\d,]*)\s+forum\s+posts?\b/i, rows.votes));
  addNum('favorite_groups', first('favorite groups'));
  addNum('wiki_changes', first('wiki page changes', 'wiki changes'));
  addNum('artist_changes', first('artist changes'));
  addNum('commentary_changes', first('commentary changes', 'artist commentary changes'));
  addNum('pool_changes', first('pool changes'));
  addNum('forum_posts', first('forum posts'));
  addNum('comments', first('comments'));
  addNum('commented_posts', part(/\bin\s+(\d[\d,]*)\s+posts?\b/i, rows.comments));
  addNum('appeals', first('appeals', 'post appeals'));
  addNum('feedback_positive', part(/positive:\s*(\d[\d,]*)/i, rows.feedback));
  addNum('feedback_neutral', part(/neutral:\s*(\d[\d,]*)/i, rows.feedback));
  addNum('feedback_negative', part(/negative:\s*(\d[\d,]*)/i, rows.feedback));
  const level = LEVEL_ORDER.indexOf(String(rows.level || '').trim().toLowerCase());
  if (level >= 0) stats.level_rank = level + 1;
  const pastLabel = Object.keys(rows).find((k) => PAST_NAMES_LABEL.test(k));
  if (pastLabel) {
    const links = Number(rows[`${pastLabel} [links]`]);
    const text = String(rows[pastLabel] || '').trim();
    stats.past_names = links > 0 ? links : !text || /^(none|n\/a|-+)$/i.test(text) ? 0 : text.split(/\s*,\s*/).filter(Boolean).length;
  }
  return stats;
}

/** Danbooru's related-tag answer as [{ tag, total, frequency }] (frequency 0..1 or null; a value over 1 is read as a percentage). */
export function relatedItems(j) {
  const list = Array.isArray(j) ? j : (j && (j.related_tags || j.tags)) || [];
  const out = [];
  for (const it of Array.isArray(list) ? list : []) {
    let tag;
    let total = null;
    let frequency = null;
    if (Array.isArray(it)) {
      tag = String(it[0] || '');
    } else if (it && typeof it === 'object') {
      const t = it.tag && typeof it.tag === 'object' ? it.tag : it;
      tag = String(t.name || '');
      const posts = Number(t.post_count);
      if (Number.isFinite(posts) && posts > 0) total = posts;
      const f = Number(it.frequency);
      if (it.frequency !== null && it.frequency !== undefined && it.frequency !== '' && Number.isFinite(f) && f >= 0) frequency = f > 1 ? f / 100 : f;
    }
    tag = tag.trim().toLowerCase().replace(/\s+/g, '_');
    if (tag) out.push({ tag, total, frequency });
  }
  return out;
}

/** One row of the uploader report, whatever it is called: { id, name, count } or null. */
export function reportRow(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const u = r.uploader && typeof r.uploader === 'object' ? r.uploader : null;
  const name = String(u ? u.name || '' : typeof r.uploader === 'string' ? r.uploader : r.name || r.uploader_name || r.user || '').trim().replace(/ /g, '_').toLowerCase();
  const id = Number(u ? u.id : r.uploader_id !== undefined ? r.uploader_id : r.user_id) || null;
  let count = [r.posts, r.count, r.post_count, r.value].map(Number).find((n) => Number.isFinite(n));
  if (count === undefined) {
    count = Object.entries(r).filter(([k, v]) => !/id$/i.test(k) && typeof v !== 'object' && v !== '' && v !== null && Number.isFinite(Number(v))).map(([, v]) => Number(v))[0];
  }
  return (name || id) && Number.isFinite(count) ? { id, name, count } : null;
}

export function parseReportJson(j) {
  const list = Array.isArray(j) ? j : j && Array.isArray(j.rows) ? j.rows : j && Array.isArray(j.report) ? j.report : null;
  if (!list) return null;
  const rows = list.map(reportRow).filter(Boolean);
  return rows.length || !list.length ? rows : null;
}

export function parseReportHtml(html) {
  const body = /<tbody[^>]*>([\s\S]*?)<\/tbody>/i.exec(String(html || ''));
  const rows = [];
  for (const tr of (body ? body[1] : String(html || '')).matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (!cells.length) continue;
    const link = /<a[^>]*href\s*=\s*["'][^"']*\/users\/(\d+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(tr[1]);
    const id = link ? Number(link[1]) || null : null;
    const name = (link ? plain(link[2]) : plain(cells[0])).replace(/ /g, '_').toLowerCase();
    const nums = cells.slice(1).map((c) => numbersIn(plain(c))[0]).filter((n) => Number.isFinite(n));
    if ((name || id) && nums.length) rows.push({ id, name, count: nums[0] });
  }
  return rows.length ? rows : null;
}

const isoToday = () => new Date().toISOString().slice(0, 10);

export async function countOf(reader, tags) {
  try {
    const j = await reader.json(`/counts/posts.json?tags=${encodeURIComponent(tags)}`);
    const n = j && j.counts ? j.counts.posts : j && j.posts;
    return Number.isFinite(n) ? n : null;
  } catch (e) {
    if (mustTravel(e)) throw e;
    return null;
  }
}

/** The uploader report of a tag: the top `asked` uploaders, [{ id, name, count }] sorted. null when Danbooru's answer cannot be read. */
export async function reportOf(reader, tag, asked) {
  const q = `search%5Bgroup%5D=uploader&search%5Bgroup_limit%5D=${asked}&search%5Btags%5D=${encodeURIComponent(tag)}&search%5Bfrom%5D=2005-05-24&search%5Bto%5D=${isoToday()}`;
  let rows = null;
  try { rows = parseReportJson(await reader.json(`/reports/posts.json?${q}`)); } catch (e) {
    if (mustTravel(e)) throw e;
    if (e && e.message === 'danbooru_500') return null; // the query ran out of time; the HTML page runs the same one
  }
  if (!rows) {
    try { rows = parseReportHtml(await reader.text(`/reports/posts?commit=Search&id=posts&${q}`)); } catch (e) { if (mustTravel(e)) throw e; }
  }
  if (!rows) return null;
  rows.sort((a, b) => b.count - a.count);
  return rows;
}

/** Where the person stands in a list of uploaders: their place (1 = most uploads), or null; `outside` = they made fewer posts than every listed uploader. */
export function placeIn(rows, user, nm, count) {
  const mine = nm.toLowerCase();
  const at = rows.findIndex((r) => (r.id && r.id === user.user_id) || (r.name && r.name === mine));
  // ties share the better place (2.3.0): 1 + the OTHER uploaders who made more, not the row number (a row below two people with the same count is still the same place)
  if (at >= 0) return { rank: 1 + rows.reduce((n, r, i) => n + (i !== at && r.count > rows[at].count ? 1 : 0), 0), outside: false };
  return { rank: null, outside: rows.length > 0 && count < rows[rows.length - 1].count };
}

/**
 * Checks one tag for one person with exact numbers. Resolves to { tag, category, ok, count, total, rank, uploaders, uploaders_max, outside }
 * (the raw numbers: judge() decides what they earn); ok false = Danbooru did not give the count itself.
 *
 * The place among the uploaders comes from the tag census (census.js) when the bot has counted the tag: the finished ranking gives the exact place and the
 * exact number of uploaders (as of the day it was counted, up to 3 weeks ago). Without a ranking the place comes from the uploader report's top 100 (one
 * request Danbooru is known to answer; the bot is logged out, so it cannot ask for more rows); a person who is not in those rows is `outside` and has no
 * top 1% / 5% (see regularVerdict). The number of uploaders then comes from the report when it lists fewer than 100 (that is the whole list) and otherwise
 * from what the census has seen so far ('big' = at least the cap). The numbers only ever say "at least" / "at most", so nobody gets a badge by mistake and
 * nobody loses one because a count is still missing.
 */
async function evaluateTag(reader, rules, user, nm, c, { progress = false, censusOf = null, reports = null } = {}) {
  const { tag, category } = c;
  const count = await countOf(reader, `user:${nm} ${tag}`);
  if (count === null) return { tag, category, ok: false };
  const lowest = lowestFor(rules, category);
  // a verified person's progress also wants the tags that are close (but below the lowest number): their total and need are read too
  if (count < lowest && !(progress && count >= Math.ceil(lowest * SCAN.nearRatio))) return { tag, category, ok: true, count, total: c.total ?? null, rank: null, uploaders: null, uploaders_max: null, outside: false };
  let total = c.total ?? null;
  if (total === null) total = await countOf(reader, tag);
  if (total === null) return { tag, category, ok: false };
  const need = needFor(rules, category, total);
  const out = { tag, category, ok: true, count, total, rank: null, uploaders: null, uploaders_max: null, outside: false };
  if (need === null) return out;
  // near miss (progress only): the place among the uploaders is read too; it also tells what the leaders have
  const near = progress && count < need && count >= Math.ceil(need * SCAN.nearRatio);
  if (count < need && !near) return out;
  const cen = censusOf ? await censusOf(tag) : null;
  if (cen && cen.hist) {
    const n = uploadersOfHist(cen.hist);
    const b = censusBounds(cen, total);
    let rank = rankFromHist(cen.hist, count, ownFromTop(cen.top, user.user_id));
    // 2.3.0: a place in the top 15 is looked up again in Danbooru's own uploader report (live numbers, the census may be up to 3 weeks old) and the report's
    // place wins when the person is in its rows. A report the bot cannot read changes nothing (the census place stays).
    if (rank <= TOP_CHECK && total <= CENSUS.maxPosts && !(reports && reports.fails >= 2)) {
      const rows = await reportOf(reader, tag, REPORT_ROWS);
      if (rows) {
        const place = placeIn(rows, user, nm, count);
        if (place.rank !== null) rank = place.rank;
      } else if (reports) reports.fails += 1;
    }
    return { ...out, rank, uploaders: n, uploaders_max: b.max, leaders: leadersFromHist(cen.hist) };
  }
  // No finished ranking. The person qualifies by post count, so the tag's ranking is wanted: `want` queues the tag in the census and puts the person on its
  // waiting list (census.js); they are checked again the moment the census has counted the tag. A tag the census gave up on (state 'big') cannot be helped by it.
  const want = count >= need && !(cen && cen.state === 'big');
  // (the bot is logged out and Danbooru may refuse the report to it: after two refusals in one tick the report is not asked again, it costs requests)
  const huge = total > CENSUS.maxPosts; // Danbooru cannot make the report of a tag this big in time
  const rows = huge || (reports && reports.fails >= 2) ? null : await reportOf(reader, tag, REPORT_ROWS);
  if (!rows) {
    if (reports && !huge) reports.fails += 1;
    return want ? { ...out, want: true } : out;
  }
  const place = placeIn(rows, user, nm, count);
  let bounds = uploaderBounds(rows.map((r) => r.count), total);
  if (cen) bounds = mergeBounds(bounds, censusBounds(cen, total));
  // a report shorter than 100 rows is every uploader of the tag: nothing to wait for
  return { ...out, rank: place.rank, outside: place.outside, uploaders: bounds.min, uploaders_max: bounds.max, leaders: leadersOf(rows), ...(want && rows.length >= REPORT_ROWS ? { want: true } : {}) };
}

/** What the people at place 1, 3 and 10 of an uploader list have made: { 1: n, 3: n, 10: n } (a place the list is too short for is left out). */
export function leadersOf(rows) {
  const out = {};
  for (const place of [1, 3, 10]) if (rows[place - 1] && Number.isSafeInteger(rows[place - 1].count)) out[place] = rows[place - 1].count;
  return out;
}

function cleanLeaders(v) {
  const out = {};
  if (v && typeof v === 'object') for (const place of [1, 3, 10]) if (Number.isSafeInteger(v[place]) && v[place] >= 0) out[place] = v[place];
  return out;
}

// ---------------------------------------------------------------- saving what was found (the bot and the python scripts both end here)

/** The progress rows of one verified person: every checked tag with its numbers, the ones with a badge tier or closest to one first. */
export function progressRows(rules, results, excluded = new Set()) {
  const rows = [];
  for (const r of results) {
    if (!r.ok || isBlockedName(r.tag) || excluded.has(r.tag) || !(r.count > 0)) continue;
    const need = needFor(rules, r.category, r.total);
    const j = judge(rules, r.category, { ...r, uploadersMax: r.uploaders_max });
    if (need === null && !j.tier) continue;
    rows.push({
      tag: r.tag, category: r.category, count: r.count, total: r.total, need, honorary_need: honoraryCount(rules, r.category, r.total),
      rank: r.rank, uploaders: r.uploaders, tier: j.tier || null, honorary: j.honorary ? 1 : 0,
      leaders: r.leaders && Object.keys(r.leaders).length ? JSON.stringify(r.leaders) : null,
      ratio: need ? Math.min(1, r.count / need) : 0,
    });
  }
  rows.sort((a, b) => (b.tier ? 1 : 0) - (a.tier ? 1 : 0) || b.ratio - a.ratio || b.count - a.count);
  return rows.slice(0, SCAN.progressRows).map(({ ratio, ...row }) => row);
}

const chunks = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };

export async function excludedSet(env) {
  const rows = await env.PROFILES_DB.prepare('SELECT tag FROM tag_exclusions').all();
  return new Set(rows.results.map((r) => r.tag));
}

/** The tag results of a scan, checked: [{ tag, category, ok, count, total, rank, uploaders }]. Anything odd is dropped. */
export function cleanTagResults(list) {
  const out = [];
  const seen = new Set();
  for (const r of Array.isArray(list) ? list.slice(0, 400) : []) {
    if (!r || typeof r !== 'object') continue;
    const tag = cleanTag(r.tag);
    if (!tag || seen.has(tag) || !CATEGORIES.includes(r.category)) continue;
    seen.add(tag);
    if (r.ok === false || !isCount(r.count)) { out.push({ tag, category: r.category, ok: false }); continue; }
    out.push({
      tag,
      category: r.category,
      ok: true,
      count: r.count,
      total: isCount(r.total) && r.total > 0 ? r.total : null,
      rank: Number.isSafeInteger(r.rank) && r.rank >= 1 ? r.rank : null,
      uploaders: Number.isSafeInteger(r.uploaders) && r.uploaders >= 1 ? r.uploaders : null,
      uploaders_max: Number.isSafeInteger(r.uploaders_max) && r.uploaders_max >= 1 ? r.uploaders_max : null,
      outside: r.outside === true,
      leaders: cleanLeaders(r.leaders),
      want: r.want === true,
    });
  }
  return out;
}

/**
 * Saves one person's scan. `input` = { userId, name, data: { stats, extra, feedback } | null, tags: [raw results], hints? }.
 * - medals: stored as the "temp" numbers with scanned_by 0 (a person's own numbers always win and are never touched)
 * - a qualifying tag whose badge exists: a holder with scanned_by 0, unless the person claimed it themselves (kept as it is) or released it
 *   after the bot gave it (then it is not given again); a tag nobody has a badge for yet: only a candidate (added 0)
 * - a tag that was fully checked (a final answer, see judge().exact) and no longer qualifies: the bot's / a visitor's holder and the candidate are removed (never the person's own claim)
 * `shared` = { rules, defs, excluded } loaded once by the tick.
 */
export async function ingestScan(env, input, shared = {}) {
  const db = env.PROFILES_DB;
  const rules = shared.rules || (await getRules(env));
  const defs = shared.defs || (await listDefs(env, { all: true }));
  const excluded = shared.excluded || (await excludedSet(env));
  const userId = input.userId;
  const t = now();
  const summary = { medals: false, holders: 0, candidates: 0, removed: 0, undecided: 0 };

  if (input.data) {
    const c = cleanBadgeInput(input.data, defs);
    if (!c.error) {
      await upsertBadges(env, { userId, kind: 'temp', name: input.name || null, data: c.data, scannedBy: 0, scannedByName: 'scan bot' });
      summary.medals = true;
    }
  }

  const results = cleanTagResults(input.tags);
  // tags where somebody qualified and the report is full: the census (census.js) counts their uploaders, so the next check can take the place from the ranking
  const wanted = wantedBy(results);
  if (wanted.length) summary.census = await wantCensus(env, wanted, 0);
  const waiting = results.filter((r) => r.ok && r.want === true);
  if (waiting.length) summary.waiting = await noteWaiters(env, userId, input.name || null, waiting);
  // a verified person's scan also saves the badge progress (every checked tag, near misses included); it replaces what was saved before
  if (input.progress === true && results.some((r) => r.ok)) {
    const rows = progressRows(rules, results, excluded);
    const stmts = [db.prepare('DELETE FROM tag_progress WHERE user_id = ?').bind(userId)];
    if (rows.length) {
      stmts.push(db.prepare(
        `INSERT INTO tag_progress (user_id, tag, category, count, total, need, honorary_need, rank, uploaders, tier, honorary, leaders, updated_at)
         SELECT ?, json_extract(value, '$.tag'), json_extract(value, '$.category'), json_extract(value, '$.count'), json_extract(value, '$.total'), json_extract(value, '$.need'),
                json_extract(value, '$.honorary_need'), json_extract(value, '$.rank'), json_extract(value, '$.uploaders'), json_extract(value, '$.tier'), json_extract(value, '$.honorary'),
                json_extract(value, '$.leaders'), ? FROM json_each(?) WHERE true`
      ).bind(userId, t, JSON.stringify(rows)));
    }
    await db.batch(stmts);
    summary.progress = rows.length;
  }
  if (!results.length) return summary;

  const qualifying = [];
  const stale = [];
  for (const r of results) {
    if (!r.ok) { summary.undecided += 1; continue; }
    if (isBlockedName(r.tag)) continue;
    const j = judge(rules, r.category, { ...r, uploadersMax: r.uploaders_max });
    if (j.tier) {
      if (excluded.has(r.tag)) continue; // voted out: nothing is written or removed (the vote is undone by a restore)
      qualifying.push({ ...r, tier: j.tier, honorary: j.honorary ? 1 : 0 });
    } else if (!j.exact) {
      summary.undecided += 1; // the place among the uploaders could not be proven either way: nothing is given and nothing is taken away
    } else if (!excluded.has(r.tag)) {
      stale.push(r.tag);
    }
  }

  const tagsJson = JSON.stringify(qualifying.map((q) => q.tag));
  const badges = new Map((await db.prepare('SELECT tag FROM tag_badges WHERE tag IN (SELECT value FROM json_each(?))').bind(tagsJson).all()).results.map((r) => [r.tag, true]));
  const holders = new Map((await db.prepare('SELECT tag, scanned_by, tier FROM tag_holders WHERE user_id = ?').bind(userId).all()).results.map((r) => [r.tag, r]));
  const cands = new Map((await db.prepare('SELECT tag, added FROM scan_candidates WHERE user_id = ?').bind(userId).all()).results.map((r) => [r.tag, r]));

  const holderRows = [];
  const legacyRows = []; // the person's own claims made under the retired 1%-of-the-posts rule: the bot corrects those
  const candidateRows = [];
  let room = BUR.maxHoldings - holders.size;
  // the strongest badges first, so a person at the limit keeps the best ones
  const order = (q) => ['top1', 'top3', 'top10', 'top1pct', 'top5pct', 'honorary', 'share'].indexOf(q.tier);
  for (const q of [...qualifying].sort((a, b) => order(a) - order(b) || b.count - a.count)) {
    const row = { tag: q.tag, category: q.category, count: q.count, total: q.total, rank: q.rank, uploaders: q.tier === 'top1pct' || q.tier === 'top5pct' ? q.uploaders : null, tier: q.tier, honorary: q.honorary };
    const mine = holders.get(q.tag);
    let added = 0;
    if (badges.has(q.tag)) {
      if (mine) {
        added = 1;
        if (mine.scanned_by !== null) holderRows.push(row); // the person's own claim (scanned_by null) is left alone ...
        else if (mine.tier === 'share') legacyRows.push(row); // ... except one from the retired rule: it gets the real tier (or goes, see `stale`)
      } else if (cands.get(q.tag) && cands.get(q.tag).added === 1) {
        added = 1; // the person released it after the bot gave it: respected
      } else if (room > 0) {
        added = 1;
        room -= 1;
        holderRows.push(row);
      }
    }
    candidateRows.push({ ...row, added });
  }

  if (holderRows.length) {
    await db.prepare(
      `INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at)
       SELECT ?, json_extract(value, '$.tag'), json_extract(value, '$.count'), json_extract(value, '$.total'), json_extract(value, '$.rank'),
              json_extract(value, '$.uploaders'), json_extract(value, '$.tier'), json_extract(value, '$.honorary'), 0, ?, ? FROM json_each(?) WHERE true
       ON CONFLICT (user_id, tag) DO UPDATE SET count = excluded.count, total = excluded.total, rank = excluded.rank, uploaders = excluded.uploaders, tier = excluded.tier,
         honorary = excluded.honorary, scanned_by = 0, updated_at = excluded.updated_at WHERE tag_holders.scanned_by IS NOT NULL`
    ).bind(userId, t, t, JSON.stringify(holderRows)).run();
    summary.holders = holderRows.length;
  }
  if (legacyRows.length) {
    await db.prepare(
      `UPDATE tag_holders SET count = j.count, total = j.total, rank = j.rank, uploaders = j.uploaders, tier = j.tier, honorary = j.honorary, updated_at = ?
       FROM (SELECT json_extract(value, '$.tag') AS tag, json_extract(value, '$.count') AS count, json_extract(value, '$.total') AS total, json_extract(value, '$.rank') AS rank,
                    json_extract(value, '$.uploaders') AS uploaders, json_extract(value, '$.tier') AS tier, json_extract(value, '$.honorary') AS honorary FROM json_each(?)) AS j
       WHERE tag_holders.user_id = ? AND tag_holders.tag = j.tag AND tag_holders.scanned_by IS NULL AND tag_holders.tier = 'share'`
    ).bind(t, JSON.stringify(legacyRows), userId).run();
    summary.holders += legacyRows.length;
  }
  if (candidateRows.length) {
    await db.prepare(
      `INSERT INTO scan_candidates (user_id, tag, category, count, total, rank, uploaders, tier, honorary, added, scanned_at)
       SELECT ?, json_extract(value, '$.tag'), json_extract(value, '$.category'), json_extract(value, '$.count'), json_extract(value, '$.total'),
              json_extract(value, '$.rank'), json_extract(value, '$.uploaders'), json_extract(value, '$.tier'), json_extract(value, '$.honorary'), json_extract(value, '$.added'), ? FROM json_each(?) WHERE true
       ON CONFLICT (user_id, tag) DO UPDATE SET category = excluded.category, count = excluded.count, total = excluded.total, rank = excluded.rank,
         uploaders = excluded.uploaders, tier = excluded.tier, honorary = excluded.honorary, added = excluded.added, scanned_at = excluded.scanned_at`
    ).bind(userId, t, JSON.stringify(candidateRows)).run();
    summary.candidates = candidateRows.filter((c) => !c.added).length;
  }
  if (stale.length) {
    const sj = JSON.stringify(stale);
    const del = await db.prepare("DELETE FROM tag_holders WHERE user_id = ? AND (scanned_by IS NOT NULL OR tier = 'share') AND tag IN (SELECT value FROM json_each(?))").bind(userId, sj).run();
    await db.prepare('DELETE FROM scan_candidates WHERE user_id = ? AND tag IN (SELECT value FROM json_each(?))').bind(userId, sj).run();
    summary.removed = (del.meta && del.meta.changes) || 0;
  }
  return summary;
}

// ---------------------------------------------------------------- one person: a small state machine that survives ticks

const freshProgress = (row) => ({
  step: row.user_name ? 'stats' : 'name',
  stats: null, extra: {}, ei: 0, fb: [], fp: 1, ni: 0, rc: null, cand: [], ri: 0, relFail: 0, ci: 0, ev: [],
});

/** Moves one person forward until they are finished (resolves 'done') or the budget / Danbooru stops it (throws Out / Blocked / Gone / Trouble). */
async function advance(ctx, row, p) {
  const { reader, meter, rules, defs, excluded } = ctx;
  for (;;) {
    const nm = nameForSearch(row.user_name);
    switch (p.step) {
      case 'name': {
        const rows = await reader.json(`/users.json?search%5Bid%5D=${row.user_id}&only=id,name&limit=1`);
        const u = Array.isArray(rows) ? rows.find((r) => Number(r.id) === row.user_id) : null;
        if (!u || !u.name) throw new Gone('no_user');
        row.user_name = String(u.name);
        row.renamed = true;
        p.step = 'stats';
        break;
      }
      case 'stats': {
        const rows = parseStatsHtml(await reader.text(`/users/${row.user_id}`));
        if (!rows) throw new Trouble('no_stats');
        p.stats = statsFrom(rows);
        p.step = p.stats.translated_posts === null ? 'noter' : 'extra';
        break;
      }
      case 'noter': {
        const n = await countOf(reader, `noter:${nm}`);
        if (n !== null) p.stats.translated_posts = n;
        p.step = 'extra';
        break;
      }
      case 'extra': {
        const list = defs.filter((d) => d.source !== 'stat');
        while (p.ei < list.length) {
          const d = list[p.ei];
          const search = d.source === 'tag' ? `user:${nm} ${d.req}` : String(d.req || '').replace(/\{name\}/g, nm);
          const n = await countOf(reader, search);
          if (n !== null) p.extra[d.id] = n;
          p.ei += 1;
        }
        p.step = 'feedback';
        break;
      }
      case 'feedback': {
        while (p.fp <= SCAN.feedbackPages) {
          let rows;
          try {
            rows = await reader.json(`/user_feedbacks.json?search%5Buser_id%5D=${row.user_id}&search%5Bcategory%5D=positive&only=creator_id&limit=200&page=${p.fp}`);
          } catch (e) {
            if (mustTravel(e)) throw e;
            p.fp = 99; // like the script: whatever was read is enough
            break;
          }
          if (!Array.isArray(rows) || !rows.length) { p.fp = 99; break; }
          for (const f of rows) {
            const id = Number(f && f.creator_id);
            if (id > 0 && !p.fb.some((x) => x.id === id)) p.fb.push({ id, name: '' });
          }
          p.fp = rows.length < 200 ? 99 : p.fp + 1;
        }
        p.fb = p.fb.slice(0, 300);
        p.step = 'names';
        break;
      }
      case 'names': {
        while (p.ni < p.fb.length) {
          const part = p.fb.slice(p.ni, p.ni + 100);
          try {
            const users = await reader.json(`/users.json?search%5Bid%5D=${part.map((f) => f.id).join(',')}&only=id,name&limit=100`);
            const byId = new Map((Array.isArray(users) ? users : []).map((u) => [Number(u.id), String(u.name || '').replace(/_/g, ' ')]));
            part.forEach((f) => { f.name = byId.get(f.id) || ''; });
          } catch (e) {
            if (mustTravel(e)) throw e;
            p.ni = p.fb.length; // names are a nice extra: the ids are kept
            break;
          }
          p.ni += 100;
        }
        p.step = 'related';
        break;
      }
      case 'related': {
        if (p.rc === null) {
          meter.take();
          const held = await ctx.env.PROFILES_DB.prepare(
            `SELECT h.tag AS tag, b.category AS category FROM tag_holders h JOIN tag_badges b ON b.tag = h.tag WHERE h.user_id = ? AND (h.scanned_by = 0 OR h.tier = 'share')
             UNION SELECT tag, category FROM scan_candidates WHERE user_id = ? AND added = 0`
          ).bind(row.user_id, row.user_id).all();
          p.rc = held.results.filter((h) => CATEGORIES.includes(h.category) && !excluded.has(h.tag)).map((h) => ({ tag: h.tag, category: h.category }));
        }
        const uploads = p.stats.uploads;
        while (uploads > 0 && p.ri < CATEGORIES.length) {
          const cat = CATEGORIES[p.ri];
          let items = null;
          try {
            const j = await reader.json(`/related_tag.json?search%5Bquery%5D=${encodeURIComponent('user:' + nm)}&search%5Bcategory%5D=${CATEGORY_IDS[cat]}&search%5Border%5D=Frequency&limit=${RELATED_LIMIT[cat]}`);
            items = relatedItems(j);
          } catch (e) {
            if (mustTravel(e)) throw e;
            p.relFail += 1;
          }
          if (items) p.cand.push(...pickCandidates(rules, cat, items, uploads, ctx.progress ? { slack: SCAN.progressSlack } : {}).filter((c) => !excluded.has(c.tag)));
          p.ri += 1;
        }
        if (uploads > 0 && p.relFail >= CATEGORIES.length) throw new Trouble('related_failed');
        const seen = new Set(p.rc.map((h) => h.tag));
        p.cand = p.rc.map((h) => ({ tag: h.tag, category: h.category, total: null, estimate: null })).concat(p.cand.filter((c) => !seen.has(c.tag))).slice(0, ctx.progress ? SCAN.maxVerifyProgress : SCAN.maxVerify);
        p.step = 'verify';
        break;
      }
      case 'verify': {
        while (p.ci < p.cand.length) {
          p.ev.push(await evaluateTag(reader, rules, row, nm, p.cand[p.ci], { progress: !!ctx.progress, censusOf: ctx.censusOf, reports: ctx.reports }));
          p.ci += 1;
        }
        p.step = 'save';
        break;
      }
      case 'save': {
        meter.take(SCAN.saveCost);
        await ingestScan(ctx.env, { userId: row.user_id, name: row.user_name, data: { stats: p.stats, extra: p.extra, feedback: p.fb }, tags: p.ev, progress: !!ctx.progress }, { rules, defs, excluded });
        p.step = 'done';
        return 'done';
      }
      default:
        return 'done';
    }
  }
}

// ---------------------------------------------------------------- jobs

async function settings(env) {
  const rows = await env.KEYS_DB.prepare(`SELECT key, value FROM settings WHERE key IN (${SETTING_KEYS.map(() => '?').join(',')})`).bind(...SETTING_KEYS).all();
  const out = {};
  for (const r of rows.results) out[r.key] = r.value;
  return out;
}

async function verifiedPeople(env) {
  const keys = await env.KEYS_DB.prepare(
    `SELECT p.user_id AS user_id, r.user_name AS user_name FROM passkeys p LEFT JOIN passkey_requests r ON r.user_id = p.user_id WHERE r.user_id IS NULL OR r.status = 'sent'`
  ).all();
  const byId = new Map(keys.results.map((r) => [r.user_id, { user_id: r.user_id, user_name: r.user_name || null }]));
  const profiles = await env.PROFILES_DB.prepare('SELECT user_id, user_name FROM profiles WHERE disabled = 0').all();
  for (const p of profiles.results) {
    const u = byId.get(p.user_id) || { user_id: p.user_id, user_name: null };
    u.user_name = u.user_name || p.user_name || null;
    byId.set(p.user_id, u);
  }
  return [...byId.values()].sort((a, b) => a.user_id - b.user_id);
}

/** The ids of everybody the temporary job must leave out: people of the script, and people whose own numbers exist. */
async function scriptPeopleAmong(env, ids) {
  const json = JSON.stringify(ids);
  const out = new Set();
  const a = await env.KEYS_DB.prepare('SELECT user_id FROM passkeys WHERE user_id IN (SELECT value FROM json_each(?))').bind(json).all();
  a.results.forEach((r) => out.add(r.user_id));
  const b = await env.PROFILES_DB.prepare('SELECT user_id FROM profiles WHERE disabled = 0 AND user_id IN (SELECT value FROM json_each(?))').bind(json).all();
  b.results.forEach((r) => out.add(r.user_id));
  const c = await env.PROFILES_DB.prepare("SELECT user_id FROM badge_data WHERE kind = 'own' AND user_id IN (SELECT value FROM json_each(?))").bind(json).all();
  c.results.forEach((r) => out.add(r.user_id));
  return out;
}

async function addToQueue(env, jobId, people, t) {
  if (!people.length) return;
  await env.PROFILES_DB.prepare(
    `INSERT OR IGNORE INTO scan_queue (job_id, user_id, user_name, state, updated_at)
     SELECT ?, json_extract(value, '$.user_id'), json_extract(value, '$.user_name'), 'todo', ? FROM json_each(?) WHERE true`
  ).bind(jobId, t, JSON.stringify(people)).run();
}

export function jobView(j) {
  if (!j) return null;
  let progress = null;
  try { progress = j.progress ? JSON.parse(j.progress) : null; } catch (e) { /* none */ }
  return {
    id: j.id, kind: j.kind, trigger: j.trigger, status: j.status, total: j.total, done: j.done, failed: j.failed,
    phase: progress && progress.phase ? progress.phase : null, note: j.note || null, started_at: j.started_at, finished_at: j.finished_at ?? null,
  };
}

/** Makes a job. The verified job's list is made right here; the temporary job lists the top uploaders itself, a page per step. */
async function createJob(env, kind, trigger) {
  const db = env.PROFILES_DB;
  const t = now();
  const busy = await db.prepare("SELECT id FROM scan_jobs WHERE kind = ? AND status IN ('queued', 'running')").bind(kind).first();
  if (busy) return { error: 'already_running', id: busy.id };
  const other = await db.prepare("SELECT id FROM scan_jobs WHERE status = 'running'").first();
  const status = other ? 'queued' : 'running';
  const progress = kind === 'temporary' ? JSON.stringify({ phase: 'list', page: 1, seen: 0 }) : JSON.stringify({ phase: 'scan' });
  const ins = await db.prepare('INSERT INTO scan_jobs (kind, trigger, status, total, done, failed, progress, started_at) VALUES (?, ?, ?, 0, 0, 0, ?, ?)').bind(kind, trigger, status, progress, t).run();
  const id = ins.meta.last_row_id;
  if (kind === 'verified') {
    const people = await verifiedPeople(env);
    await addToQueue(env, id, people, t);
    await db.prepare('UPDATE scan_jobs SET total = ? WHERE id = ?').bind(people.length, id).run();
  }
  await trimJobs(env);
  return { id, status };
}

/** Old finished jobs go away: the last SCAN.keepJobs big ones are kept, and the last few of the small "new member" jobs. */
async function trimJobs(env) {
  const db = env.PROFILES_DB;
  await db.prepare("DELETE FROM scan_queue WHERE job_id IN (SELECT id FROM scan_jobs WHERE finished_at IS NOT NULL AND kind <> 'new' ORDER BY id DESC LIMIT -1 OFFSET ?)").bind(SCAN.keepJobs).run();
  await db.prepare("DELETE FROM scan_jobs WHERE finished_at IS NOT NULL AND kind <> 'new' AND id NOT IN (SELECT id FROM scan_jobs WHERE kind <> 'new' ORDER BY id DESC LIMIT ?)").bind(SCAN.keepJobs).run();
  await db.prepare("DELETE FROM scan_queue WHERE job_id IN (SELECT id FROM scan_jobs WHERE finished_at IS NOT NULL AND kind = 'new' ORDER BY id DESC LIMIT -1 OFFSET ?)").bind(SCAN.keepNewJobs).run();
  await db.prepare("DELETE FROM scan_jobs WHERE finished_at IS NOT NULL AND kind = 'new' AND id NOT IN (SELECT id FROM scan_jobs WHERE kind = 'new' ORDER BY id DESC LIMIT ?)").bind(SCAN.keepNewJobs).run();
}

/**
 * A person just became verified (their passkey was sent): when the bot is on they are scanned at once, ahead of everything else, so they do not
 * wait for the next 3-week round. They go into a small job of their own (kind "new") that the tick works on before any big job; the big job
 * simply continues afterwards (every person is a small state machine that survives ticks). Never throws: registering must not depend on this.
 */
export async function scanNewcomer(env, userId, name) {
  try {
    if (!isId(userId) || (await getSetting(env, 'scan_on', '0')) !== '1') return { queued: false };
    const db = env.PROFILES_DB;
    const t = now();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let job = await db.prepare("SELECT id FROM scan_jobs WHERE kind = 'new' AND trigger = 'register' AND status = 'running' ORDER BY id DESC LIMIT 1").first();
      if (!job) {
        const made = await db.prepare("INSERT INTO scan_jobs (kind, trigger, status, total, done, failed, progress, started_at) VALUES ('new', 'register', 'running', 0, 0, 0, ?, ?)").bind(JSON.stringify({ phase: 'scan' }), t).run();
        job = { id: made.meta.last_row_id };
        await trimJobs(env);
      }
      // (only into a job that is still running: the tick may have just finished it)
      const r = await db.prepare(
        `INSERT INTO scan_queue (job_id, user_id, user_name, state, updated_at)
         SELECT ?1, ?2, ?3, 'todo', ?4 WHERE EXISTS (SELECT 1 FROM scan_jobs WHERE id = ?1 AND status = 'running')
         ON CONFLICT (job_id, user_id) DO UPDATE SET state = 'todo', progress = NULL, tries = 0, error = NULL, updated_at = excluded.updated_at WHERE scan_queue.state <> 'todo' AND scan_queue.state <> 'busy'`
      ).bind(job.id, userId, name || null, t).run();
      if (r.meta && r.meta.changes) {
        await db.prepare('UPDATE scan_jobs SET total = total + 1 WHERE id = ?').bind(job.id).run();
        return { queued: true, job: job.id };
      }
      const there = await db.prepare("SELECT 1 AS x FROM scan_queue WHERE job_id = ? AND user_id = ? AND state IN ('todo', 'busy')").bind(job.id, userId).first();
      if (there) return { queued: true, job: job.id };
    }
    return { queued: false };
  } catch (e) {
    console.error('scanNewcomer failed', e && e.message ? e.message : e);
    return { queued: false };
  }
}

/**
 * People who need live numbers now (the census step of Re-grade, 2.3.0): they go into a small job of their own (kind "new", trigger "regrade") that the tick works
 * on right after newly registered people and before the big rounds, so they do not wait for the next 3-week round. Only the script's people (verified) are scanned
 * this way; the rest are counted in `others` (the temporary scan or their own script corrects those). Needs the bot to be on. Never throws.
 * Resolves to { queued, others, bot_on }.
 */
export async function scanPriority(env, ids) {
  const out = { queued: 0, others: 0, bot_on: false };
  try {
    const want = [...new Set((Array.isArray(ids) ? ids : []).filter(isId))];
    if (!want.length) return { ...out, bot_on: (await getSetting(env, 'scan_on', '0')) === '1' };
    out.bot_on = (await getSetting(env, 'scan_on', '0')) === '1';
    if (!out.bot_on) { out.others = 0; out.waiting = want.length; return out; }
    const known = new Map((await verifiedPeople(env)).map((u) => [u.user_id, u]));
    const people = want.filter((id) => known.has(id)).map((id) => known.get(id));
    out.others = want.length - people.length;
    if (!people.length) return out;
    const db = env.PROFILES_DB;
    const t = now();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let job = await db.prepare("SELECT id FROM scan_jobs WHERE kind = 'new' AND trigger = 'regrade' AND status = 'running' ORDER BY id DESC LIMIT 1").first();
      if (!job) {
        const made = await db.prepare("INSERT INTO scan_jobs (kind, trigger, status, total, done, failed, progress, started_at) VALUES ('new', 'regrade', 'running', 0, 0, 0, ?, ?)").bind(JSON.stringify({ phase: 'scan' }), t).run();
        job = { id: made.meta.last_row_id };
        await trimJobs(env);
      }
      // (only into a job that is still running: the tick may have just finished it)
      const r = await db.prepare(
        `INSERT INTO scan_queue (job_id, user_id, user_name, state, updated_at)
         SELECT ?1, json_extract(value, '$.user_id'), json_extract(value, '$.user_name'), 'todo', ?2 FROM json_each(?3) WHERE EXISTS (SELECT 1 FROM scan_jobs WHERE id = ?1 AND status = 'running')
         ON CONFLICT (job_id, user_id) DO UPDATE SET state = 'todo', progress = NULL, tries = 0, error = NULL, updated_at = excluded.updated_at WHERE scan_queue.state <> 'todo' AND scan_queue.state <> 'busy'`
      ).bind(job.id, t, JSON.stringify(people)).run();
      const changed = (r.meta && r.meta.changes) || 0;
      const pending = (await db.prepare("SELECT COUNT(*) AS n FROM scan_queue WHERE job_id = ? AND state IN ('todo', 'busy')").bind(job.id).first()).n;
      if (changed || pending) {
        await db.prepare('UPDATE scan_jobs SET total = (SELECT COUNT(*) FROM scan_queue WHERE job_id = ?1) WHERE id = ?1').bind(job.id).run();
        out.queued = people.length;
        out.job = job.id;
        return out;
      }
    }
    return out;
  } catch (e) {
    console.error('scanPriority failed', e && e.message ? e.message : e);
    return out;
  }
}

/** The admin's Re-grade button: one chunk of regradeBadges, and the people it found who need live numbers go into a priority scan. */
export async function adminRegrade(env, body) {
  const v = body && typeof body === 'object' ? body : {};
  const r = await regradeBadges(env, { after: v.after });
  const q = await scanPriority(env, r.people);
  const { people, ...rest } = r;
  return json({ ok: true, ...rest, wanted_scan: people.length, scan: q });
}

async function finishJob(env, job, status, note) {
  const t = now();
  // (a person who registered a moment ago may have been added to a "new" job that looked empty: then it simply goes on)
  const r = await env.PROFILES_DB.prepare(
    "UPDATE scan_jobs SET status = ?1, finished_at = ?2, note = COALESCE(?3, note) WHERE id = ?4 AND (?1 <> 'done' OR NOT EXISTS (SELECT 1 FROM scan_queue WHERE job_id = ?4 AND state IN ('todo', 'busy')))"
  ).bind(status, t, note || null, job.id).run();
  if (status === 'done' && job.kind !== 'new' && r.meta && r.meta.changes) await setSetting(env, `scan_done_${job.kind}`, t);
  return !!(r.meta && r.meta.changes);
}

// ---------------------------------------------------------------- the tick (cron, every minute)

const clampTick = (n) => Math.min(SCAN.maxTick, Math.max(SCAN.minTick, Math.floor(Number(n)) || SCAN.tickRequests));

async function takeLock(env, until, t) {
  const r = await env.KEYS_DB.prepare(
    `INSERT INTO settings (key, value) VALUES ('scan_lock', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE CAST(settings.value AS INTEGER) < ?`
  ).bind(String(until), t).run();
  return !!(r.meta && r.meta.changes);
}

/** How long to rest after Danbooru refused us: its bot protection ("Just a moment", 403) a long time, a rate limit (429) 2, 5, 10, then 15 minutes (`n` = refusals in a row). */
export function restSeconds(code, n) {
  if (code === 'danbooru_403') return SCAN.pauseSeconds;
  return SCAN.blockMinutes[Math.min(Math.max(0, n), SCAN.blockMinutes.length - 1)] * 60;
}

/**
 * Danbooru refused one of the two jobs. `which` 'people' stops the whole bot (the badge scan; nothing works while Danbooru is angry), 'census' only the
 * uploader scan (script 2.2.2: the badge scan went on, instead of both being frozen for half an hour every time the census read too fast).
 */
async function pauseBot(env, s, error, { code = 'danbooru_429', which = 'people' } = {}) {
  const t = now();
  const nKey = which === 'census' ? 'census_block_n' : 'scan_block_n';
  const n = Number(s[nKey]) || 0;
  const rest = restSeconds(code, n);
  await setSetting(env, which === 'census' ? 'census_pause_until' : 'scan_pause_until', t + rest);
  await setSetting(env, nKey, n + 1);
  s[nKey] = String(n + 1);
  if (which === 'census') {
    await setSetting(env, 'census_error', error);
  } else {
    await setSetting(env, 'scan_error', error);
    await setSetting(env, 'scan_error_at', t);
  }
  if (t - (Number(s.scan_notified_at) || 0) >= SCAN.notifyEverySeconds) {
    await setSetting(env, 'scan_notified_at', t);
    await notify(env, `The ${which === 'census' ? 'uploader scan' : 'scan bot'} stopped for ${Math.round(rest / 60)} minutes: ${error}. It goes on by itself afterwards.`);
  }
}

/**
 * One slice of work. Returns { ran, skipped?, processed, requests, ... }. `limit` overrides the budget (tests, the admin's "run a step now").
 * Never throws for Danbooru's sake: a refusal pauses the bot.
 * Two jobs share the slice: the scan of people (switch `scan_on`) and the tag census (switch `census_on`, census.js). The people come first; while
 * both have work the census keeps `census_share` percent of the budget, otherwise it gets everything that is left.
 */
export async function scanTick(env, { limit } = {}) {
  const meter = new Meter(clampTick(limit ?? env.SCAN_TICK_REQUESTS));
  const out = { ran: false, processed: 0, failed: 0, requests: 0, used: 0 };
  let locked = false;
  let s = null;
  try {
    meter.take();
    s = await settings(env);
    const peopleOn = s.scan_on === '1';
    const censusOn = s.census_on === '1';
    if (!peopleOn && !censusOn) return { ...out, skipped: 'off' };
    if ((await readOnly(env)).on) return { ...out, skipped: 'read_only' }; // the admin's maintenance switch: the bots change nothing
    const t = now();
    if (Number(s.scan_pause_until) > t) return { ...out, skipped: 'paused', until: Number(s.scan_pause_until) };
    const censusRests = Number(s.census_pause_until) > t; // the uploader scan has its own, shorter rest (see pauseBot)
    if (!peopleOn && censusRests) return { ...out, skipped: 'paused', until: Number(s.census_pause_until) };
    meter.take();
    if (!(await takeLock(env, t + SCAN.lockSeconds, t))) return { ...out, skipped: 'busy' };
    locked = true;
    out.ran = true;
    let work = null;
    // Every 4th minute belongs to the names of the leaderboards when some are missing (script 2.3.0): a tag to count is always there, so the names never had their turn
    // before. `CENSUS_NAMES_EVERY` (a number of minutes, 0 = never) is for the tests.
    const every = env.CENSUS_NAMES_EVERY !== undefined ? Math.max(0, Math.floor(Number(env.CENSUS_NAMES_EVERY)) || 0) : 4;
    let namesTurn = false;
    if (censusOn && !censusRests) {
      if (every > 0 && Math.floor(t / 60) % every === every - 1) { meter.take(); namesTurn = await namesPending(env); }
      if (!namesTurn) { meter.take(); work = await pickCensus(env, t); }
    }
    out.names_turn = namesTurn;
    // an advanced badge whose count is finished is given out first (one a tick)
    if (censusOn && meter.left >= ADV.settleCost + 8) {
      meter.take();
      try {
        const key = await settleAdv(env);
        if (key) { meter.take(ADV.settleCost - 1); out.advanced = key; }
      } catch (e) {
        if (!(e instanceof Out)) { console.error('advanced badge failed', e && e.stack ? e.stack : e); out.error = String(e && e.message ? e.message : e); }
      }
    }
    // The two jobs take turns (script 2.2.2): a whole tick belongs to one of them, because every tick has a fixed cost (starting, saving) and a small budget.
    // While both have work the uploader scan gets `census_share` percent of the minutes, spread evenly (50% = every other minute); a job without work gives its
    // minute to the other one.
    const share = censusShare(s);
    const censusTurn = !!work && (!peopleOn || (Math.floor(t / 60) * share) % 100 < share);
    out.turn = censusTurn ? 'census' : 'people';
    if (peopleOn && !censusTurn) {
      try {
        await runTick(env, meter, s, out);
      } catch (e) {
        if (!(e instanceof Out)) throw e;
      }
    }
    // people whose tag has been counted since they were scanned are checked again (the badge scan and the uploader scan feed each other)
    if (!out.blocked && meter.left >= SCAN.settleCost + 4) {
      try { await settleWaiters(env, meter, out); } catch (e) { if (!(e instanceof Out)) { console.error('settle failed', e && e.stack ? e.stack : e); out.error = String(e && e.message ? e.message : e); } }
    }
    // 2.3.0: once, after the update (and once the bot is on, because the people it finds are queued for a live check), every held badge is judged again (the admin's Re-grade button does the same by hand), a chunk per tick
    if (peopleOn && !out.blocked && s.regrade_230 !== 'done' && meter.left >= 10) {
      try {
        meter.take(3);
        let after = null;
        try { after = s.regrade_230 ? JSON.parse(s.regrade_230) : null; } catch (e) { after = null; }
        const r = await regradeBadges(env, { after, limit: 300 });
        meter.take(r.writes);
        if (r.people.length) { meter.take(4); await scanPriority(env, r.people); }
        await setSetting(env, 'regrade_230', r.next ? JSON.stringify(r.next) : 'done');
        out.regrade = { checked: r.checked, changed: r.changed, live: r.people.length, done: !r.next };
      } catch (e) { if (!(e instanceof Out)) { console.error('regrade failed', e && e.stack ? e.stack : e); out.error = String(e && e.message ? e.message : e); } }
    }
    if (work && !out.blocked && meter.left >= 8) await runCensus(env, meter, s, out, work);
    else if (!work && censusOn && !censusRests && !out.blocked && meter.left >= 8) await runNames(env, meter, s, out); // nothing to count: leaderboards still waiting for their names
    // a clean run ends a series of refusals: the next one starts with the short rest again
    if (!out.blocked && out.requests > 2) {
      if (peopleOn && !censusTurn && Number(s.scan_block_n)) await setSetting(env, 'scan_block_n', 0);
      if (censusTurn && !out.census_blocked && Number(s.census_block_n)) await setSetting(env, 'census_block_n', 0);
    }
  } catch (e) {
    if (!(e instanceof Out)) {
      console.error('scan tick failed', e && e.stack ? e.stack : e);
      out.error = String(e && e.message ? e.message : e);
    }
  } finally {
    out.used = meter.used;
    if (locked) {
      try { await env.KEYS_DB.prepare("UPDATE settings SET value = '0' WHERE key = 'scan_lock'").run(); } catch { /* the lock runs out by itself */ }
      try {
        // what the last tick did, for the Badge scan tab ("is it alive?")
        await setSetting(env, 'scan_tick_info', JSON.stringify({ at: now(), turn: out.turn || null, requests: out.requests || 0, processed: out.processed || 0, census: out.census || null, blocked: out.blocked || out.census_blocked || null, settled: out.settled || 0, error: out.error || null }));
      } catch { /* a note only */ }
    }
  }
  return out;
}

/** The census' part of a tick: one tag, as far as the budget goes (see census.js), then the names of a finished leaderboard when budget is left. */
async function runCensus(env, meter, s, out, work) {
  const pace = env.SCAN_PACE_MS !== undefined ? Number(env.SCAN_PACE_MS) || 0 : SCAN.paceMs;
  const reader = new Reader(env, meter, pace);
  const h = { reader, meter, reportOf, countOf, Out, Blocked, Trouble };
  try {
    await censusStep(env, h, work, { cap: censusCap(s) });
    out.census = work.tag;
    if (meter.left >= 6) await nameStep(env, h);
  } catch (e) {
    if (e instanceof Blocked) {
      // only the uploader scan rests: the badge scan goes on with the next tick
      await pauseBot(env, s, why(e.code), { code: e.code, which: 'census' });
      out.census_blocked = e.code;
    } else if (!(e instanceof Out)) {
      console.error('census step failed', e && e.stack ? e.stack : e);
      out.error = String(e && e.message ? e.message : e);
    }
  } finally {
    out.requests = (out.requests || 0) + reader.requests;
  }
}

/** The names of a finished leaderboard, in a tick where no tag had to be counted (see nameStep in census.js). */
async function runNames(env, meter, s, out) {
  const pace = env.SCAN_PACE_MS !== undefined ? Number(env.SCAN_PACE_MS) || 0 : SCAN.paceMs;
  const reader = new Reader(env, meter, pace);
  try {
    await nameStep(env, { reader, meter, Blocked, Out });
  } catch (e) {
    if (e instanceof Blocked) {
      await pauseBot(env, s, why(e.code), { code: e.code, which: 'census' });
      out.census_blocked = e.code;
    } else if (!(e instanceof Out)) {
      console.error('name step failed', e && e.stack ? e.stack : e);
      out.error = String(e && e.message ? e.message : e);
    }
  } finally {
    out.requests = (out.requests || 0) + reader.requests;
  }
}

/**
 * People who qualified by post count on a tag that had no finished ranking (their tag was queued in the census, see evaluateTag): when the tag is counted they are
 * checked again with the real place, so a badge is given (or refused) within minutes instead of at the next 3-week round. One person at a time, all their ready
 * tags together; a few per tick. Their progress row (the "how close am I" list) is updated too.
 */
async function settleWaiters(env, meter, out) {
  meter.take();
  const people = await readyWaiters(env, SCAN.settlePeople);
  if (!people.length) return;
  meter.take(3);
  const shared = { rules: await getRules(env), defs: await listDefs(env, { all: true }), excluded: await excludedSet(env) };
  for (const person of people) {
    if (meter.left < SCAN.settleCost) break;
    meter.take(SCAN.settleCost);
    const results = [];
    for (const w of person.tags) {
      if (!w.hist) continue;
      const n = uploadersOfHist(w.hist);
      const b = censusBounds({ hist: w.hist, snap_posts: w.snap_posts }, w.total);
      results.push({ tag: w.tag, category: w.category, ok: true, count: w.count, total: w.total, rank: rankFromHist(w.hist, w.count, ownFromTop(w.top, person.user_id)), uploaders: n, uploaders_max: b.max, outside: false, leaders: leadersFromHist(w.hist) });
    }
    if (results.length) {
      await ingestScan(env, { userId: person.user_id, name: person.user_name, data: null, tags: results, progress: false }, shared);
      for (const r of cleanTagResults(results)) {
        const j = judge(shared.rules, r.category, { ...r, uploadersMax: r.uploaders_max });
        await env.PROFILES_DB.prepare('UPDATE tag_progress SET rank = ?, uploaders = ?, tier = ?, honorary = ?, leaders = ?, updated_at = ? WHERE user_id = ? AND tag = ?')
          .bind(r.rank, r.uploaders, j.tier || null, j.honorary ? 1 : 0, Object.keys(r.leaders).length ? JSON.stringify(r.leaders) : null, now(), person.user_id, r.tag).run();
      }
    }
    await dropWaiters(env, person.user_id, person.tags.map((w) => w.tag));
    out.settled = (out.settled || 0) + 1;
  }
}

async function runTick(env, meter, s, out) {
  const db = env.PROFILES_DB;
  const t = now();
  meter.take();
  // people who just registered come first; a big job that was running simply continues afterwards
  let job = await db.prepare("SELECT * FROM scan_jobs WHERE status IN ('queued', 'running') ORDER BY CASE WHEN kind = 'new' AND trigger <> 'regrade' THEN 0 WHEN kind = 'new' THEN 1 ELSE 2 END, CASE status WHEN 'running' THEN 0 ELSE 1 END, id LIMIT 1").first();
  if (!job) {
    // no job: the verified people are scanned again 3 weeks after the last finished run (only once a first run has been made)
    const done = Number(s.scan_done_verified) || 0;
    if (done && now() - done >= SCAN.rescanSeconds) {
      meter.take(8);
      const made = await createJob(env, 'verified', 'auto');
      if (!made.error) out.autoStarted = made.id;
    }
    return;
  }
  if (job.status === 'queued') {
    meter.take();
    await db.prepare("UPDATE scan_jobs SET status = 'running' WHERE id = ?").bind(job.id).run();
    job.status = 'running';
  }
  const pace = env.SCAN_PACE_MS !== undefined ? Number(env.SCAN_PACE_MS) || 0 : SCAN.paceMs;
  const reader = new Reader(env, meter, pace);
  const rules = await getRules(env); meter.take();
  const defs = await listDefs(env, { all: true }); meter.take();
  const excluded = await excludedSet(env); meter.take();
  // only the scans of verified people (and of newly registered ones) work out the badge progress; the temporary profiles of the top uploaders do not
  const ctx = { env, reader, meter, rules, defs, excluded, progress: job.kind !== 'temporary', reports: { fails: 0 } };
  // what the census knows about a tag (one query per tag, remembered for this tick)
  const censusCache = new Map();
  ctx.censusOf = async (tag) => {
    if (censusCache.has(tag)) return censusCache.get(tag);
    meter.take();
    const r = (await db.prepare('SELECT tag, state, uploaders, scanned, total, snap_posts, hist, top FROM tag_census WHERE tag = ?').bind(tag).first()) || null;
    if (r) {
      r.hist = cleanHist(r.hist); // the finished ranking, or null
      try { r.top = r.top ? JSON.parse(r.top) : null; } catch (e) { r.top = null; } // the top rows with their stored counts (a person's own entry, see ownFromTop)
    }
    censusCache.set(tag, r);
    return r;
  };
  let progress = {};
  try { progress = job.progress ? JSON.parse(job.progress) : {}; } catch (e) { progress = {}; }

  try {
    // the temporary job first lists the top uploaders, a page of the user list per request
    if (job.kind === 'temporary' && progress.phase === 'list') {
      while (progress.phase === 'list') {
        meter.take(5);
        const rows = await reader.json(`/users.json?search%5Border%5D=post_upload_count&only=id,name&limit=${SCAN.topPage}&page=${progress.page}`);
        const people = (Array.isArray(rows) ? rows : []).map((u) => ({ user_id: Number(u.id), user_name: u.name ? String(u.name) : null })).filter((u) => isId(u.user_id));
        const skip = people.length ? await scriptPeopleAmong(env, people.map((u) => u.user_id)) : new Set();
        const take = people.filter((u) => !skip.has(u.user_id)).slice(0, Math.max(0, SCAN.topUsers - progress.seen));
        await addToQueue(env, job.id, take, now());
        progress.seen += Math.min(people.length, Math.max(0, SCAN.topUsers - progress.seen));
        progress.page += 1;
        job.total += take.length;
        if (!people.length || progress.seen >= SCAN.topUsers || progress.page > Math.ceil(SCAN.topUsers / SCAN.topPage) + 2) progress.phase = 'scan';
        await db.prepare('UPDATE scan_jobs SET total = ?, progress = ? WHERE id = ?').bind(job.total, JSON.stringify(progress), job.id).run();
      }
    }

    for (let guard = 0; guard < 50; guard += 1) {
      meter.take();
      const rows = await db.prepare(
        "SELECT * FROM scan_queue WHERE job_id = ? AND state IN ('busy', 'todo') ORDER BY CASE state WHEN 'busy' THEN 0 ELSE 1 END, rowid LIMIT 12"
      ).bind(job.id).all();
      if (!rows.results.length) {
        meter.take(3, true);
        if (!(await finishJob(env, job, 'done'))) return; // somebody was added a moment ago: the next tick takes them
        await setSetting(env, 'scan_error', '');
        if (job.kind !== 'new') await notify(env, `The ${job.kind} scan is finished: ${job.done} people scanned${job.failed ? `, ${job.failed} could not be read` : ''}.`);
        out.finished = job.id;
        return;
      }
      let troubles = 0;
      for (const row of rows.results) {
        let p;
        try { p = row.progress ? JSON.parse(row.progress) : freshProgress(row); } catch (e) { p = freshProgress(row); }
        row.renamed = false;
        let state = 'busy';
        let error = null;
        let counted = null;
        try {
          await advance(ctx, row, p);
          state = 'done';
          counted = 'done';
        } catch (e) {
          if (e instanceof Gone) {
            state = 'gone';
            counted = 'done';
          } else if (e instanceof Trouble) {
            troubles += 1;
            error = e.message;
            if (row.tries + 1 >= SCAN.maxTries) { state = 'failed'; counted = 'failed'; }
          } else if (e instanceof Out || e instanceof Blocked) {
            meter.take(2, true);
            await db.prepare("UPDATE scan_queue SET state = 'busy', progress = ?, user_name = COALESCE(?, user_name), updated_at = ? WHERE job_id = ? AND user_id = ?")
              .bind(JSON.stringify(p), row.renamed ? row.user_name : null, now(), job.id, row.user_id).run();
            if (e instanceof Blocked) {
              await pauseBot(env, s, why(e.code), { code: e.code });
              out.blocked = e.code;
            }
            return;
          } else {
            throw e;
          }
        }
        meter.take(2, true);
        const finished = state === 'done' || state === 'gone' || state === 'failed';
        await db.batch([
          db.prepare('UPDATE scan_queue SET state = ?, progress = ?, user_name = COALESCE(?, user_name), tries = tries + ?, error = ?, updated_at = ? WHERE job_id = ? AND user_id = ?')
            .bind(state, finished ? null : JSON.stringify(p), row.renamed ? row.user_name : null, error ? 1 : 0, error, now(), job.id, row.user_id),
          db.prepare('UPDATE scan_jobs SET done = done + ?, failed = failed + ? WHERE id = ?').bind(counted === 'done' ? 1 : 0, counted === 'failed' ? 1 : 0, job.id),
        ]);
        if (counted === 'done') { job.done += 1; out.processed += 1; }
        if (counted === 'failed') { job.failed += 1; out.failed += 1; }
        out.requests = reader.requests;
        if (troubles >= 4) return; // Danbooru is having a bad moment: the next tick tries again
      }
    }
  } catch (e) {
    if (e instanceof Out) return;
    if (e instanceof Blocked) {
      await pauseBot(env, s, why(e.code), { code: e.code });
      out.blocked = e.code;
      return;
    }
    if (e instanceof Trouble || e instanceof Gone) {
      // the user list could not be read: the job simply continues next tick
      out.error = e.message;
      return;
    }
    throw e;
  } finally {
    out.requests = reader.requests;
  }
}

// ---------------------------------------------------------------- public: what the bot found for a person

export async function publicCandidates(env, userId) {
  const rows = await env.PROFILES_DB.prepare(
    `SELECT c.*, b.name AS badge_name, b.icon AS badge_icon FROM scan_candidates c LEFT JOIN tag_badges b ON b.tag = c.tag
      WHERE c.user_id = ? AND c.added = 0
        AND NOT EXISTS (SELECT 1 FROM tag_holders h WHERE h.user_id = c.user_id AND h.tag = c.tag)
        AND NOT EXISTS (SELECT 1 FROM tag_exclusions e WHERE e.tag = c.tag)
      ORDER BY c.honorary DESC, c.count DESC LIMIT 100`
  ).bind(userId).all();
  return json({
    ok: true,
    candidates: rows.results.map((r) => ({
      tag: r.tag, category: r.category, tier: r.tier, honorary: !!r.honorary, count: r.count, total: r.total ?? null, rank: r.rank ?? null, uploaders: r.uploaders ?? null,
      exists: !!r.badge_name, name: r.badge_name || null, icon: r.badge_icon || null, scanned_at: r.scanned_at,
    })),
  });
}

/** Does the bot have progress numbers for this person? (the profile answer says so, so the script shows the "Badge progress" button only when there is something to show) */
export async function hasProgress(env, userId) {
  if (!isId(userId)) return false;
  try {
    return !!(await env.PROFILES_DB.prepare('SELECT 1 AS x FROM tag_progress WHERE user_id = ? LIMIT 1').bind(userId).first());
  } catch (e) { return false; }
}

/**
 * The badge progress of a person (public): every tag the bot looked at during their last verified scan with the numbers that show how close
 * they are: the count against what the badge needs, the share of the tag, the place among the uploaders, and what the leaders have made.
 * Tags that were voted out are left out. An empty list means "not scanned (yet)".
 */
export async function publicTagProgress(env, userId) {
  if (!isId(userId)) return fail(400, 'bad_user_id', 'A user id is needed.');
  const rows = await env.PROFILES_DB.prepare(
    `SELECT g.*, b.name AS badge_name, b.icon AS badge_icon, b.flavor AS badge_flavor,
            EXISTS (SELECT 1 FROM tag_holders h WHERE h.user_id = g.user_id AND h.tag = g.tag) AS held
       FROM tag_progress g LEFT JOIN tag_badges b ON b.tag = g.tag
      WHERE g.user_id = ? AND NOT EXISTS (SELECT 1 FROM tag_exclusions e WHERE e.tag = g.tag)
      ORDER BY g.category, g.count DESC LIMIT 300`
  ).bind(userId).all();
  let scanned = null;
  const list = rows.results.map((r) => {
    let leaders = {};
    try { leaders = r.leaders ? JSON.parse(r.leaders) : {}; } catch (e) { leaders = {}; }
    if (scanned === null || r.updated_at > scanned) scanned = r.updated_at;
    return {
      tag: r.tag, category: r.category, count: r.count, total: r.total ?? null, need: r.need ?? null, honorary_need: r.honorary_need ?? null,
      rank: r.rank ?? null, uploaders: r.uploaders ?? null, tier: r.tier || null, honorary: !!r.honorary, leaders,
      held: !!r.held, name: r.badge_name || null, icon: r.badge_icon || null, flavor: r.badge_flavor || '',
    };
  });
  const site = await getSiteRules(env);
  return json({ ok: true, user_id: userId, scanned_at: scanned, honorary_percent: site.honorary_pct, ranks: { pct4: site.rank4_pct, pct5: site.rank5_pct }, rows: list });
}

// ---------------------------------------------------------------- admin (the /database site)

export async function adminScanState(env) {
  const db = env.PROFILES_DB;
  const s = await settings(env);
  const t = now();
  const jobs = await db.prepare('SELECT * FROM scan_jobs ORDER BY id DESC LIMIT 8').all();
  const current = jobs.results.find((j) => j.status === 'running') || jobs.results.find((j) => j.status === 'queued') || null;
  const count = async (sql) => (await db.prepare(sql).first()).n;
  const doneVerified = Number(s.scan_done_verified) || 0;
  const running = jobs.results.some((j) => j.kind === 'verified' && (j.status === 'running' || j.status === 'queued'));
  // what the bot is doing right now (2.2.2: the tab had nothing between "running" and "0 of 46")
  let working = null;
  let problems = [];
  if (current) {
    const row = await db.prepare("SELECT user_id, user_name, progress, tries, error FROM scan_queue WHERE job_id = ? AND state = 'busy' ORDER BY updated_at DESC LIMIT 1").bind(current.id).first();
    if (row) {
      let p = null;
      try { p = row.progress ? JSON.parse(row.progress) : null; } catch (e) { p = null; }
      working = { user_id: row.user_id, user_name: row.user_name || null, step: p && p.step ? p.step : 'name', checked: p && Array.isArray(p.ev) ? p.ev.length : 0, of: p && Array.isArray(p.cand) && p.step !== 'stats' ? p.cand.length : null, tries: row.tries || 0, error: row.error || null };
    }
    problems = (await db.prepare("SELECT user_id, user_name, error, tries, state FROM scan_queue WHERE job_id = ? AND error IS NOT NULL ORDER BY updated_at DESC LIMIT 3").bind(current.id).all()).results;
  }
  let tick = null;
  try { tick = s.scan_tick_info ? JSON.parse(s.scan_tick_info) : null; } catch (e) { tick = null; }
  const waiters = await db.prepare('SELECT COUNT(*) AS rows, COUNT(DISTINCT user_id) AS people, COUNT(DISTINCT tag) AS tags FROM census_waiters').first();
  const ready = await db.prepare('SELECT COUNT(DISTINCT w.user_id) AS people FROM census_waiters w JOIN tag_census c ON c.tag = w.tag WHERE c.hist IS NOT NULL').first();
  return json({
    ok: true,
    on: s.scan_on === '1',
    working_on: working,
    problems,
    last_tick: tick,
    waiting: { people: waiters ? waiters.people : 0, tags: waiters ? waiters.tags : 0, ready: ready ? ready.people : 0 },
    census_paused_until: Number(s.census_pause_until) > t ? Number(s.census_pause_until) : null,
    paused_until: Number(s.scan_pause_until) > t ? Number(s.scan_pause_until) : null,
    last_error: s.scan_error || null,
    last_error_at: Number(s.scan_error_at) || null,
    done_verified_at: doneVerified || null,
    done_temporary_at: Number(s.scan_done_temporary) || null,
    next_auto_at: doneVerified && !running ? doneVerified + SCAN.rescanSeconds : null,
    rescan_days: SCAN.rescanSeconds / 86400,
    current: jobView(current),
    jobs: jobs.results.map(jobView),
    totals: {
      medals: await count("SELECT COUNT(*) AS n FROM badge_data WHERE kind = 'temp' AND scanned_by = 0"),
      holders: await count('SELECT COUNT(*) AS n FROM tag_holders WHERE scanned_by = 0'),
      candidates: await count('SELECT COUNT(*) AS n FROM scan_candidates WHERE added = 0'),
      people_with_candidates: await count('SELECT COUNT(DISTINCT user_id) AS n FROM scan_candidates WHERE added = 0'),
    },
    limits: { tick_requests: clampTick(env.SCAN_TICK_REQUESTS), pace_ms: env.SCAN_PACE_MS !== undefined ? Number(env.SCAN_PACE_MS) || 0 : SCAN.paceMs },
  });
}

export async function adminScanToggle(env, body) {
  const on = body && body.on === true;
  await setSetting(env, 'scan_on', on ? '1' : '0');
  if (on) { await setSetting(env, 'scan_pause_until', 0); await setSetting(env, 'scan_block_n', 0); }
  return json({ ok: true, on });
}

export async function adminScanStart(env, body) {
  const kind = body && body.kind;
  if (!KINDS.includes(kind)) return fail(400, 'bad_kind', 'Which scan? "verified" or "temporary".');
  if ((await getSetting(env, 'scan_on', '0')) !== '1') return fail(409, 'bot_off', 'Switch the scan bot on first.');
  const made = await createJob(env, kind, 'manual');
  if (made.error) return fail(409, made.error, `A ${kind} scan is already waiting or running.`);
  return json({ ok: true, id: made.id, status: made.status });
}

export async function adminScanStop(env, body) {
  const kind = body && KINDS.includes(body.kind) ? body.kind : null;
  const r = await env.PROFILES_DB.prepare("UPDATE scan_jobs SET status = 'stopped', finished_at = ? WHERE status IN ('queued', 'running') AND (? IS NULL OR kind = ?)").bind(now(), kind, kind).run();
  return json({ ok: true, stopped: (r.meta && r.meta.changes) || 0 });
}

export async function adminScanResume(env) {
  await setSetting(env, 'scan_pause_until', 0);
  await setSetting(env, 'census_pause_until', 0);
  await setSetting(env, 'scan_block_n', 0);
  await setSetting(env, 'census_block_n', 0);
  return json({ ok: true });
}

/** "Run a step now": one tick with the request's own budget. */
export async function adminScanTick(env) {
  const r = await scanTick(env);
  return json({ ok: true, tick: r });
}

// ---------------------------------------------------------------- agent API (the python scan scripts, authenticated with ADMIN_SECRET)

export async function agentScanTargets(env, body) {
  const kind = body && body.kind;
  if (!KINDS.includes(kind)) return fail(400, 'bad_kind', 'Which scan? "verified" or "temporary".');
  const rules = await getRules(env);
  const defs = await listDefs(env, { all: true });
  const excluded = [...(await excludedSet(env))];
  const out = {
    ok: true,
    kind,
    rules,
    defs: defs.map((d) => ({ id: d.id, source: d.source, req: d.req })),
    excluded,
    category_ids: CATEGORY_IDS,
    related_limit: RELATED_LIMIT,
    honorary_percent: rules.site.honorary_pct,
    top_users: SCAN.topUsers,
    stat_keys: STAT_KEYS,
    stat_keys_more: STAT_KEYS_MORE,
  };
  if (kind === 'verified') {
    out.users = await verifiedPeople(env);
  } else {
    // the people the temporary scan leaves out: they use the script (or have their own numbers). The script asks for the ids it listed.
    const ids = Array.isArray(body.ids) ? body.ids.filter(isId).slice(0, 2000) : [];
    out.skip = ids.length ? [...(await scriptPeopleAmong(env, ids))] : [];
  }
  return json(out);
}

export async function agentScanIngest(env, body) {
  const userId = Number(body.user_id);
  if (!isId(userId)) return fail(400, 'bad_user_id', 'user_id is required.');
  const name = cleanText(body.user_name, 64) || null;
  const data = body.stats || body.extra || body.feedback ? { stats: body.stats, extra: body.extra, feedback: body.feedback } : null;
  const summary = await ingestScan(env, { userId, name, data, tags: body.tags, progress: body.progress === true });
  return json({ ok: true, ...summary });
}

export async function agentScanDone(env, body) {
  const kind = body && body.kind;
  if (!KINDS.includes(kind)) return fail(400, 'bad_kind', 'Which scan? "verified" or "temporary".');
  await setSetting(env, `scan_done_${kind}`, now());
  return json({ ok: true });
}
