// The tag census (script 2.2.1): the whole ranking of a tag (every uploader and how many posts they made), counted by the bot.
//
// Why: Danbooru's uploader report only lists the top 100 uploaders of a tag (150 with a trick only a logged-in Gold member can use), so it gives the place of
// the biggest uploaders but not how many uploaders a tag has, and without that nobody can tell whether place 30 is inside the top 1% or the top 5%. Asking
// the report for more rows does not work for big tags. So the bot reads the tag's POSTS instead, oldest to newest, 200 at a time (`TAG order:id id:>LAST`,
// only the post id and the uploader id), and counts the posts of every uploader. It remembers the last post id it read, so the next round only reads the
// posts made since. When it reaches the newest post the counts become the ranking: a histogram [[posts, uploaders with exactly that many], ...] that
// answers "which place does somebody with N posts have" and "how many uploaders does the tag have" without anything else.
//
// The count can stop early: place x 100 of the report's 150 places is at most 15,000, so a tag with 15,000 different uploaders has all of them inside its top
// 1% and the bot stops there ("big", the cap is a setting). Its ranks come from the report. A tag with more than a million posts waits for the admin, whatever its
// type; once allowed it is counted to the end, because Danbooru cannot make the report of a tag that big in time.
// The working list is ONE row per tag, 8 bytes per uploader (a person per row would cost a database write per uploader, far more than the free plan's
// 100,000 writes a day), written in a compact binary form because the free plan only gives a Worker 10 ms of processor time per run.
//
// The census is its own job: its own switch on the /database site (Uploaders tab), its own queue of tags, and it shares the one-minute trigger, the one
// lock and Danbooru's pause with the scan bot (the scan bot's people first, the census gets `census_share` percent of a tick while both have work, and all
// of it otherwise). Tags are queued by the scans (every tag where somebody qualified by count and the report is full), by the script (it asks for a tag it
// needs) and by the admin. A finished tag is continued after 3 weeks (only the new posts are read), the same rhythm as the verified scan.
//
// Everything saved here is public: /api/tag-census (counts and places), /api/tag-census/list, /api/tag-census/TAG (with the top 100 uploaders and the
// ranking), the page /uploaders and the Uploaders tab of /database.

import { ADV, advRow, isAdvKey, postFilter, removeAdv } from './advbadges.js'; // advanced badges (2.5.0) are counted like a tag, under their key
import { getSetting, setSetting } from './grants.js';
import { cleanTag, removeExclusion } from './tagbadges.js';
import { CATEGORY_IDS, CENSUS, REPORT_ROWS, censusBounds, cleanHist, isBlockedName, leadersFromHist, ownFromTop, rankFromHist, uploadersOfHist } from './tagrules.js';
import { askedPer, fail, json, now, rateLimit, tooMany } from './util.js';
import { getSiteRules } from './siterules.js';

export const CENSUS_KEYS = ['census_on', 'census_cap', 'census_share', 'census_pause_until', 'census_block_n', 'census_error'];

export const LIMITS = {
  maxQueue: 800, // tags waiting or running at the same time
  refreshSeconds: 21 * 86400, // a finished tag is read again (only the new posts) after 3 weeks
  retryBase: 60, // seconds; a tag that cannot be read waits 1, 2, 4, 8, 16, 32 minutes and then an hour between tries, for ever (2.2.2: it never gives up)
  retryMax: 3600,
  maxWaiters: 20, // tags one person can be waiting for
  keepWaitersDays: 45,
  maxWant: 40, // tags one script call may ask for
  topRows: REPORT_ROWS,
  listPage: 50,
  shareMin: 10,
  shareMax: 100,
  shareDefault: 50,
  askTags: 60, // tags one public lookup may ask about
  askRanks: 20, // ... of which this many with a count (their ranking is read)
};

const clampInt = (v, lo, hi, def) => {
  if (v === undefined || v === null || v === '') return def; // not set: the default (Number('') is 0, which would be clamped to the minimum)
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};
export const censusCap = (s) => clampInt(s && s.census_cap, CENSUS.capMin, CENSUS.capMax, CENSUS.capDefault);
export const censusShare = (s) => clampInt(s && s.census_share, LIMITS.shareMin, LIMITS.shareMax, LIMITS.shareDefault);

// ---------------------------------------------------------------- queueing tags

/**
 * Tags the scans (the bot and the python tool) read the report of with a FULL list (100 rows): somebody reached the base number of uploads there, so the tag's
 * ranking is worth having (a shorter report is the whole list: nothing to count, the census takes it from the report itself).
 */
export function wantedBy(results) {
  const out = [];
  for (const r of Array.isArray(results) ? results : []) {
    if (!r || r.ok === false || typeof r.tag !== 'string') continue;
    // `want`: the person qualified by their post count and no finished ranking exists (the report was too short to read or could not be read at all)
    if (r.want !== true && !(Number.isFinite(r.uploaders) && r.uploaders >= REPORT_ROWS)) continue;
    out.push({ tag: r.tag, category: r.category || null });
  }
  return out;
}

/**
 * Puts tags in the census queue (tags that are already there are left alone). One statement; nothing is added while the queue is full.
 * `tags` = [{ tag, category? }] or plain tag names. Returns how many rows were added.
 */
export async function wantCensus(env, tags, by = null) {
  const seen = new Set();
  const list = [];
  for (const item of Array.isArray(tags) ? tags : []) {
    const tag = cleanTag(item && typeof item === 'object' ? item.tag : item);
    if (!tag || seen.has(tag) || isBlockedName(tag) || isAdvKey(tag)) continue; // an advanced badge queues its own count
    seen.add(tag);
    const category = item && typeof item === 'object' && typeof item.category === 'string' ? item.category.slice(0, 16) : null;
    list.push({ tag, category });
    if (list.length >= 400) break;
  }
  if (!list.length) return 0;
  const t = now();
  const r = await env.PROFILES_DB.prepare(
    `INSERT OR IGNORE INTO tag_census (tag, category, state, requested_by, requested_at, updated_at)
     SELECT json_extract(value, '$.tag'), json_extract(value, '$.category'), 'queued', ?, ?, ? FROM json_each(?)
     WHERE (SELECT COUNT(*) FROM tag_census WHERE state IN ('queued', 'running') AND COALESCE(approval, '') NOT IN ('pending', 'denied')) < ?
       AND NOT EXISTS (SELECT 1 FROM tag_exclusions e WHERE e.tag = json_extract(value, '$.tag'))`
  ).bind(by, t, t, JSON.stringify(list), LIMITS.maxQueue).run();
  return (r.meta && r.meta.changes) || 0;
}

// ---------------------------------------------------------------- counting uploaders (small and fast: the free plan gives a Worker 10 ms of processor time)

/** A Uint32Array [uploader id, posts, uploader id, posts, ...] (sorted by id) as text. */
export function encodeCounts(a) {
  const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return btoa(s);
}

/** The list back from its text: an empty list for nothing, null when the text is not a list. */
export function decodeCounts(text) {
  if (!text) return new Uint32Array(0);
  try {
    const s = atob(text);
    if (s.length % 8 !== 0) return null;
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    return new Uint32Array(bytes.buffer);
  } catch (e) {
    return null;
  }
}

/** Posts counted per uploader on top of a saved list; merged into a new sorted list at the end. */
export class Tally {
  constructor(base) {
    this.base = base || new Uint32Array(0);
    this.n = this.base.length / 2; // uploaders in the saved list
    this.delta = new Map(); // uploader id -> posts added in this run
    this.fresh = 0; // uploaders of this run that were not in the saved list
  }

  get distinct() { return this.n + this.fresh; }

  has(id) {
    const b = this.base;
    let lo = 0;
    let hi = this.n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const v = b[2 * mid];
      if (v === id) return true;
      if (v < id) lo = mid + 1; else hi = mid - 1;
    }
    return false;
  }

  add(id) {
    const c = this.delta.get(id);
    if (c === undefined) {
      this.delta.set(id, 1);
      if (!this.has(id)) this.fresh += 1;
    } else {
      this.delta.set(id, c + 1);
    }
  }

  /** The saved list and this run's posts together: a new sorted Uint32Array. */
  merged() {
    const b = this.base;
    const keys = Uint32Array.from(this.delta.keys()).sort();
    const out = new Uint32Array(2 * this.distinct);
    let i = 0;
    let j = 0;
    let o = 0;
    while (i < this.n || j < keys.length) {
      const a = i < this.n ? b[2 * i] : Infinity;
      const k = j < keys.length ? keys[j] : Infinity;
      if (a < k) { out[o++] = a; out[o++] = b[2 * i + 1]; i++; }
      else if (k < a) { out[o++] = k; out[o++] = this.delta.get(k); j++; }
      else { out[o++] = a; out[o++] = b[2 * i + 1] + this.delta.get(k); i++; j++; }
    }
    return out;
  }
}

/** The ranking histogram [[posts, uploaders with exactly that many], ...] (biggest first) of a counts list. */
export function histOf(a) {
  const byPosts = new Map();
  for (let i = 1; i < a.length; i += 2) byPosts.set(a[i], (byPosts.get(a[i]) || 0) + 1);
  return [...byPosts].sort((x, y) => y[0] - x[0]);
}

/** The histogram of a report's rows (a list shorter than 100 rows is every uploader of the tag). */
export const histOfRows = (rows) => {
  const byPosts = new Map();
  for (const r of rows) byPosts.set(r.count, (byPosts.get(r.count) || 0) + 1);
  return [...byPosts].filter((e) => e[0] >= 1).sort((x, y) => y[0] - x[0]);
};

// ---------------------------------------------------------------- the bot's work

/**
 * The tag the bot works on next (or null). ONE tag at a time, and it stays with it until it is done (2.2.2): first a tag somebody is waiting for (the badge scan
 * found a person who qualifies by post count there), then the tag that is already running, then the queue in the order it was asked, then the finished
 * ones that are due again. A tag that is waiting out a problem (next_at in the future) is skipped for now, so one stuck tag never holds the others back.
 */
export async function pickCensus(env, t) {
  const r = await env.PROFILES_DB.prepare(PICK_SQL).bind(t).first();
  if (r) delete r.pri;
  return r;
}

const PICK_OK = "COALESCE(c.approval, '') NOT IN ('pending', 'denied') AND NOT EXISTS (SELECT 1 FROM tag_exclusions e WHERE e.tag = c.tag)";
const PICK_AGE = 'COALESCE(c.started_at, c.requested_at), c.tag';
// One indexed look per kind of tag, best kind first. A single ORDER BY over the table read every tag once a minute, also with nothing to do.
// D1 allows 5 parts in a compound SELECT.
const PICK_SQL = `SELECT * FROM (SELECT 0 AS pri, c.* FROM census_waiters w CROSS JOIN tag_census c ON c.tag = w.tag
    WHERE c.state IN ('queued', 'running') AND c.next_at <= ?1 AND ${PICK_OK} ORDER BY CASE c.state WHEN 'running' THEN 0 ELSE 1 END, ${PICK_AGE} LIMIT 1)
  UNION ALL SELECT * FROM (SELECT 1 AS pri, c.* FROM tag_census c WHERE c.state = 'running' AND c.next_at <= ?1 AND ${PICK_OK} ORDER BY ${PICK_AGE} LIMIT 1)
  UNION ALL SELECT * FROM (SELECT 2 AS pri, c.* FROM tag_census c WHERE c.state = 'queued' AND +c.next_at <= ?1 AND ${PICK_OK} ORDER BY ${PICK_AGE} LIMIT 1)
  UNION ALL SELECT * FROM (SELECT 3 AS pri, c.* FROM tag_census c WHERE c.state IN ('done', 'big') AND c.next_at <= ?1 AND ${PICK_OK} ORDER BY c.updated_at, c.tag LIMIT 1)
  ORDER BY pri LIMIT 1`;

/**
 * The path of one page of posts, oldest first, after the last one that was read. `win` (2.3.0): when it is more than 0 only the post ids lastId+1 ... lastId+win
 * are searched. Danbooru answers a search like "umamusume order:id id:>0" by walking its posts from the very first one and keeping those with the tag; for a tag
 * whose posts start late (or are rare for a long stretch) that walk takes longer than the database allows and Danbooru answers 500. A slice of the ids can not.
 */
export const postsPath = (tag, lastId, win = 0) => `/posts.json?tags=${encodeURIComponent(win > 0 ? `${tag} order:id id:${lastId + 1}..${lastId + win}` : `${tag} order:id id:>${lastId}`)}&limit=${CENSUS.page}&only=id,uploader_id`;

/** The newest post (its id is how far a sliced read has to go): the default order of Danbooru is newest first, so this is cheap. */
export const NEWEST_PATH = '/posts.json?limit=1&only=id';

/** The same page for an advanced badge. Its search already uses both tags a logged-out reader may ask for, so it walks with page=a<id> instead of order:id. */
export const advPath = (adv, lastId, win = 0) => `/posts.json?tags=${encodeURIComponent(win > 0 ? `${adv.search} id:${lastId + 1}..${lastId + win}` : adv.search)}&page=a${lastId}&limit=${CENSUS.page}&only=id,uploader_id${postFilter(adv) ? ',tag_string' : ''}`;

/**
 * How the slices of post ids work (2.3.0). A read that Danbooru cancels (a 5xx) is tried again at once over a slice of `start` ids, halved on every further failure
 * down to `min`; `shrinksPerTick` failures at most per run, the slice is kept in the tag's row (`win`) for the next run. A slice that came back quickly (under
 * `fastMs`) and was not full is doubled (up to `max`): the stretches without a post of the tag are crossed in a few requests. One that took longer than `slowMs`
 * is halved before Danbooru has to cancel it.
 */
export const WINDOW = { start: 262144, min: 2048, max: 4194304, shrinksPerTick: 5, fastMs: 1000, slowMs: 2500 };

/** Adds one page of posts ([{ id, uploader_id }]) to a Tally; `keep` leaves out posts that do not match. Returns the highest post id of the page (or the old one) and how many posts were read. */
export function addPage(tally, rows, lastId, keep = null) {
  let last = lastId;
  let n = 0;
  for (const p of rows) {
    const id = Number(p && p.id);
    const up = Number(p && p.uploader_id);
    if (Number.isSafeInteger(id) && id > last) last = id;
    if (Number.isSafeInteger(up) && up > 0 && up < 4294967296 && (!keep || keep(p))) tally.add(up);
    n += 1;
  }
  return { last, n };
}

const topJson = (rows) => JSON.stringify(rows.slice(0, LIMITS.topRows).map((r) => [Number.isSafeInteger(r.id) ? r.id : null, String(r.name || '').slice(0, 64), r.count]));

/** The top uploaders of a finished list: [[uploader id, posts], ...] with the most posts first (the older account wins a tie), from the list and its histogram. */
export function topFromCounts(list, hist, n = LIMITS.topRows) {
  let seen = 0;
  let floor = 1;
  for (const e of hist) {
    seen += e[1];
    floor = e[0];
    if (seen >= n) break;
  }
  const rows = [];
  for (let i = 0; i < list.length; i += 2) if (list[i + 1] >= floor) rows.push([list[i], list[i + 1]]);
  rows.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  return rows.slice(0, n);
}

/** The leaderboard as saved: [[id, name, posts], ...]. A name of '' is not looked up yet, null = Danbooru does not know the account. */
const topFromPairs = (pairs, names) => JSON.stringify(pairs.map(([id, n]) => [id, names && names.has(id) ? names.get(id) : '', n]));

/** The category of a tag from Danbooru (one request), or null when Danbooru does not know the tag. Throws what the reader throws when the answer cannot be read. */
async function categoryOf(reader, tag) {
  const j = await reader.json(`/tags.json?search%5Bname%5D=${encodeURIComponent(tag)}&only=name,category`);
  const t = Array.isArray(j) ? j.find((x) => x && x.name === tag) : null;
  return t ? Object.keys(CATEGORY_IDS).find((k) => CATEGORY_IDS[k] === Number(t.category)) || null : null;
}

/**
 * Works on one tag of the queue until the tick's budget is used up, Danbooru stops answering or the tag is finished, and saves where it got to.
 * `h` = { reader, meter, reportOf, countOf, Out, Blocked, Trouble } (the scan bot's reader, passed in so this file does not depend on scanner.js).
 * Throws the Blocked error after saving, so the caller can pause the bot. Resolves to the columns that were saved.
 */
export async function censusStep(env, h, row, cfg) {
  const { reader, reportOf, countOf, Out, Blocked, Trouble } = h;
  const t = now();
  const tag = row.tag;
  const patch = {}; // only what this run changed is written
  let tally = null;
  let scanned = row.scanned || 0;
  let lastId = row.last_id || 0;
  let stop = null;
  let trouble = null;
  let finished = false;
  let big = false;
  let scanning = false;
  let pagesRead = 0;
  let win = Number.isSafeInteger(row.win) && row.win > 0 ? row.win : 0; // the slice of post ids this tag is read with (0 = the whole range)

  // an advanced badge: the posts of its search are read, the other terms are checked here, and every new pass counts from the first post again
  // (a post can gain or lose tags later)
  let adv = null;
  if (isAdvKey(tag)) {
    h.meter.take();
    adv = await advRow(env, tag);
    if (!adv || adv.state === 'rejected') {
      await env.PROFILES_DB.prepare('DELETE FROM tag_census WHERE tag = ?').bind(tag).run();
      return {};
    }
  }
  const keep = adv ? postFilter(adv) : null;

  let knownTotal = null; // the size of the tag when the whitelist already asked for it (one request less)
  try {
    // 0. the whitelist (2.3.0): a general or meta tag that has not been started yet waits for the admin when it has 20,000 posts or more. Tags that are running or
    // counted are never held back (they stay as they are), and neither are tags the admin approved or forced.
    if (!adv && row.state === 'queued' && !row.forced && row.approval !== 'approved' && !row.counts && !(row.scanned > 0)) {
      let category = row.category;
      if (!category) {
        category = await categoryOf(reader, tag);
        if (category) patch.category = category;
      }
      if (CENSUS.gated.includes(category)) {
        const n = await countOf(reader, tag);
        if (n === null) throw new Trouble('no_count');
        if (n >= (await getSiteRules(env)).big_from) {
          Object.assign(patch, { approval: 'pending', total: n, next_at: t + LIMITS.refreshSeconds, tries: 0, error: null });
          return await save(env, h.meter, tag, patch);
        }
        knownTotal = n;
      }
    }
    // 1. at the start of a pass: the leaderboard (the report's top 100); a list shorter than 100 rows is every uploader and settles the tag
    if (adv && row.state !== 'running') {
      Object.assign(patch, { state: 'running', started_at: t, next_at: 0 });
    } else if (row.state !== 'running') {
      const rep = (row.total || 0) > CENSUS.maxPosts ? null : await reportOf(reader, tag, LIMITS.topRows);
      if (rep) {
        patch.top = topJson(rep);
        patch.top_at = t;
        if (rep.length < LIMITS.topRows) {
          const posts = rep.reduce((a, r) => a + r.count, 0);
          const hist = histOfRows(rep);
          Object.assign(patch, { state: 'done', total: posts, scanned: posts, last_id: 0, uploaders: rep.length, counts: null, hist: JSON.stringify(hist), snap_posts: posts, finished_at: t, next_at: t + LIMITS.refreshSeconds, tries: 0, error: null });
          return await save(env, h.meter, tag, patch);
        }
      }
      if (row.state === 'big') {
        Object.assign(patch, { next_at: t + LIMITS.refreshSeconds, tries: 0, error: null }); // too big to count: only the leaderboard is refreshed
        return await save(env, h.meter, tag, patch);
      }
      Object.assign(patch, { state: 'running', started_at: t, next_at: 0 });
    }
    scanning = true;
    // 2. how many posts the tag has now (a very large tag is not read before the admin allows it)
    const total = knownTotal !== null ? knownTotal : await countOf(reader, adv ? adv.search : tag);
    if (total === null) throw new Trouble('no_count');
    patch.total = total;
    if (total > CENSUS.maxPosts && !row.forced && row.approval !== 'approved' && !row.counts) {
      const held = adv ? { state: 'big', finished_at: t, error: 'too_many_posts' } : { state: 'queued', approval: 'pending', started_at: null, error: null };
      Object.assign(patch, { counts: null, hist: null, snap_posts: null, scanned: 0, last_id: 0, uploaders: 0, next_at: t + LIMITS.refreshSeconds, tries: 0, ...held });
      return await save(env, h.meter, tag, patch);
    }
    // 3. the working list: a pass that is going on (or the finished list of the last pass, which only needs the newer posts)
    if (row.counts && !(adv && row.state !== 'running')) {
      const a = decodeCounts(row.counts);
      if (a) tally = new Tally(a);
    }
    if (!tally) {
      // nothing usable saved: this tag starts at its first post. One exception (2.3.0): a pass that is going on and has not found a single post yet (a tag whose posts
      // start late, read in slices) has an empty list by nature; its cursor is real progress and must not be thrown away
      tally = new Tally(null);
      if (!(row.state === 'running' && !(row.scanned > 0) && lastId > 0)) {
        scanned = 0;
        lastId = 0;
        if (adv) win = 0;
      }
    }
    // 4. the posts after the last one that was read, 200 per request. Over the whole range, or (2.3.0) over a slice of the post ids when Danbooru cannot do that.
    let shrinks = 0;
    let bad = Infinity; // the smallest slice that Danbooru cancelled in this run: the slice is not doubled up to it again
    let newest = null; // the newest post id (only needed for a sliced read: it tells when the end was reached)
    const maxPages = keep ? ADV.filterPages : CENSUS.maxPages;
    const cap = !adv && total > CENSUS.maxPosts ? CENSUS.capMax : cfg.cap; // no report to fall back on: the uploader limit of the settings does not stop it
    for (let pages = 0; pages < maxPages; pages++) {
      let rows;
      try {
        if (win > 0 && newest === null) { // asked first, so a failure here cannot leave a page half counted (and says nothing about the size of the slice)
          try {
            const top = await reader.json(NEWEST_PATH);
            newest = Number(top && top[0] && top[0].id);
            if (!Number.isSafeInteger(newest) || newest < 1) { newest = null; throw new Trouble('bad_response'); }
          } catch (e) { e.notSlice = true; throw e; }
        }
        rows = await reader.json(adv ? advPath(adv, lastId, win) : postsPath(tag, lastId, win));
      } catch (e) {
        if (e instanceof Out) break;
        if (e instanceof Blocked) { stop = e; break; }
        if (e instanceof Trouble) {
          // Danbooru gave up on the search (500, 502, 503, 504 ...): the same search over a smaller slice of the post ids is tried at once
          if (!e.notSlice && /^danbooru_5\d\d$/.test(e.message) && shrinks < WINDOW.shrinksPerTick && (win === 0 || win > WINDOW.min)) {
            if (win > 0) bad = Math.min(bad, win);
            win = win === 0 ? WINDOW.start : Math.max(WINDOW.min, Math.floor(win / 2));
            shrinks += 1;
            trouble = e; // kept in case every slice fails as well (a read that works afterwards clears it)
            continue;
          }
          trouble = e;
          break;
        }
        throw e;
      }
      trouble = null;
      if (!Array.isArray(rows)) { trouble = new Trouble('bad_response'); break; }
      if (win === 0) {
        if (!rows.length) { finished = true; break; }
        const page = addPage(tally, rows, lastId, keep);
        if (page.last <= lastId) { trouble = new Trouble('stuck'); break; } // the same page again: Danbooru did not apply the search
        lastId = page.last;
        scanned += page.n;
        pagesRead += 1;
      } else {
        // a sliced read: a short page holds EVERY post of the slice, so the cursor jumps to the end of the slice (and the end of Danbooru's posts finishes the tag)
        const full = rows.length >= CENSUS.page;
        const took = reader.took || 0;
        const end = lastId + win;
        const page = addPage(tally, rows, lastId, keep);
        if (rows.length && page.last <= lastId) { trouble = new Trouble('stuck'); break; }
        scanned += page.n;
        pagesRead += 1;
        if (full) lastId = page.last;
        else if (end >= newest) { lastId = Math.max(page.last, Math.min(end, newest)); finished = true; break; } // every post up to the newest one was looked at
        else lastId = end;
        // the size of the slice follows how long Danbooru needed: quick answers from a sparse stretch double it (never up to a size that was cancelled in this run), slow ones halve it
        if (took > WINDOW.slowMs && win > WINDOW.min) win = Math.max(WINDOW.min, Math.floor(win / 2));
        else if (!full && took < WINDOW.fastMs && win < WINDOW.max && win * 2 < bad) win = Math.min(WINDOW.max, win * 2);
      }
      if (tally.distinct >= cap) { big = true; break; }
    }
  } catch (e) {
    if (e instanceof Blocked) stop = e;
    else if (e instanceof Trouble) trouble = e;
    else if (!(e instanceof Out)) throw e;
  }

  if (scanning && tally) {
    Object.assign(patch, { scanned, last_id: lastId, uploaders: tally.distinct, win });
    if (!trouble) Object.assign(patch, { tries: 0, error: null });
    if (big) {
      // as many uploaders as the cap: every place of the report is inside the top 1%, nothing more has to be counted (the list is dropped)
      Object.assign(patch, { state: 'big', counts: null, hist: null, snap_posts: null, finished_at: t, next_at: t + LIMITS.refreshSeconds, tries: 0, error: null });
    } else {
      const list = tally.merged();
      patch.counts = encodeCounts(list);
      if (finished) {
        const hist = histOf(list);
        Object.assign(patch, { state: 'done', hist: JSON.stringify(hist), snap_posts: scanned, finished_at: t, next_at: t + LIMITS.refreshSeconds, tries: 0, error: null });
        // the leaderboard comes from our own counts (the report is only a bonus the bot may not be allowed to read); the names are looked up by nameStep()
        const known = new Map();
        try { for (const x of row.top ? JSON.parse(row.top) : []) if (x && x[0] && x[1]) known.set(x[0], x[1]); } catch (e) { /* no names kept */ }
        patch.top = topFromPairs(topFromCounts(list, hist), known);
        patch.top_at = t;
        if (adv) {
          // the "posts of the tag" of an advanced badge are the posts that matched; its leaderboard needs no names
          let matched = 0;
          for (let i = 1; i < list.length; i += 2) matched += list[i];
          Object.assign(patch, { total: matched, snap_posts: matched, top: '[]' });
        }
      }
    }
  }
  // a read that failed: the tag waits (1, 2, 4 ... minutes, an hour at most) and is tried again; what was counted stays, the next try continues there.
  // It never gives up, and a try that made progress starts the waiting over.
  if (trouble && !finished && !big) {
    const tries = pagesRead > 0 ? 1 : (row.tries || 0) + 1;
    // the note says what Danbooru answered ("danbooru_500: canceling statement due to statement timeout") and how small a slice of the posts it was asked for
    const why = `${trouble.message}${trouble.detail ? ': ' + trouble.detail : ''}${win > 0 ? ` (slice of ${win} post ids)` : ''}`;
    Object.assign(patch, { tries, error: why, next_at: t + retryDelay(tries) });
  }
  const saved = await save(env, h.meter, tag, patch, stop);
  if (adv && saved.state === 'done') {
    h.meter.take(1, true);
    await env.PROFILES_DB.prepare("UPDATE adv_badges SET state = 'counted', updated_at = ? WHERE key = ?").bind(t, tag).run(); // settleAdv gives it out
  } else if (adv && saved.state === 'big' && adv.state === 'counting') {
    h.meter.take(10, true);
    await removeAdv(env, tag); // too many uploaders to count: a search this wide is not a badge
  }
  return saved;
}

/** Seconds a tag waits after its `tries`-th failed read: 1, 2, 4, 8, 16, 32 minutes, then an hour. */
export const retryDelay = (tries) => Math.min(LIMITS.retryMax, LIMITS.retryBase * 2 ** Math.max(0, Math.min(10, tries - 1)));

export const BOARD_PAGE = LIMITS.topRows; // places per page of the leaderboard (script 2.3.0)

/**
 * One page of a finished tag's leaderboard (script 2.3.0): [[uploader id, posts], ...] for the places (page-1)*per+1 ... page*per, most posts first, the older
 * account first among equal counts. `list` = the stored counts ([id, posts, id, posts, ...]), `hist` = its histogram. The list is not sorted: the histogram says
 * between which post counts the page lies, and only those entries are sorted.
 */
export function boardRows(list, hist, page, per = BOARD_PAGE) {
  const from = (page - 1) * per + 1;
  const to = page * per;
  let seen = 0;
  let before = 0;
  let hi = null;
  let lo = null;
  for (const e of hist) {
    if (hi === null && seen + e[1] >= from) { hi = e[0]; before = seen; }
    if (hi !== null && seen + e[1] >= to) { lo = e[0]; break; }
    seen += e[1];
  }
  if (hi === null) return [];
  if (lo === null) lo = hist[hist.length - 1][0];
  const rows = [];
  for (let i = 0; i < list.length; i += 2) if (list[i + 1] <= hi && list[i + 1] >= lo) rows.push([list[i], list[i + 1]]);
  rows.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  return rows.slice(from - before - 1, to - before);
}

/** Writes names found for account ids: [[id, name | null], ...] (null = Danbooru does not know the account). One statement; the names are kept for every leaderboard. */
export async function saveNames(env, pairs) {
  const list = pairs.filter((p) => Number.isSafeInteger(p[0]) && p[0] > 0).slice(0, 100);
  if (!list.length) return 0;
  const t = now();
  await env.PROFILES_DB.prepare(
    `INSERT INTO census_names (user_id, name, wanted_at, found_at, tries) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), ?, ?, 0 FROM json_each(?) WHERE true
     ON CONFLICT (user_id) DO UPDATE SET name = excluded.name, found_at = excluded.found_at, tries = 0`
  ).bind(t, t, JSON.stringify(list)).run();
  return list.length;
}

/**
 * The names we already know for account ids: Map id -> name. They come from the names the bot looked up before, from people with a profile here and from the names a
 * first page already has. Ids nobody knows are put on the bot's list (census_names), so a later look finds them; `unknown` is how many that are.
 */
export async function namesFor(env, ids, have = new Map()) {
  const wanted = [...new Set(ids.filter((n) => Number.isSafeInteger(n) && n > 0))];
  const out = new Map();
  for (const id of wanted) if (have.has(id) && have.get(id)) out.set(id, have.get(id));
  const rest = wanted.filter((id) => !out.has(id));
  let unknown = 0;
  if (rest.length) {
    const j = JSON.stringify(rest);
    const a = await env.PROFILES_DB.prepare('SELECT user_id, name, found_at FROM census_names WHERE user_id IN (SELECT value FROM json_each(?))').bind(j).all();
    const told = new Set(); // asked Danbooru and it did not know the account: shown as "user #id", not asked again today
    for (const r of a.results) { if (r.name) out.set(r.user_id, r.name); else if (r.found_at) told.add(r.user_id); }
    const b = await env.PROFILES_DB.prepare("SELECT user_id, user_name FROM profiles WHERE user_id IN (SELECT value FROM json_each(?)) AND user_name IS NOT NULL AND user_name != ''").bind(j).all();
    for (const r of b.results) if (!out.has(r.user_id)) out.set(r.user_id, String(r.user_name).replace(/_/g, ' '));
    const missing = rest.filter((id) => !out.has(id));
    if (missing.length) {
      await env.PROFILES_DB.prepare('INSERT OR IGNORE INTO census_names (user_id, name, wanted_at) SELECT value, NULL, ? FROM json_each(?)').bind(now(), JSON.stringify(missing)).run();
      unknown = missing.filter((id) => !told.has(id)).length;
    }
  }
  return { names: out, unknown };
}

// Written like the partial indexes of schema.js, word for word, or SQLite reads the whole table instead.
const UNNAMED = `hist IS NOT NULL AND counts IS NOT NULL AND (top IS NULL OR instr(top, ',"",') > 0)`;
const NEW_NAMES = 'FROM census_names WHERE name IS NULL AND found_at IS NULL AND tries < 3';
const OLD_NAMES = 'FROM census_names WHERE name IS NULL AND found_at < ?';

/** True when a leaderboard has places without a name that the bot can still look up. */
export async function namesPending(env) {
  const r = await env.PROFILES_DB.prepare(`SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM tag_census WHERE ${UNNAMED}) OR EXISTS (SELECT 1 ${NEW_NAMES}) OR EXISTS (SELECT 1 ${OLD_NAMES})`).bind(now() - 86400).first();
  return !!r;
}

/**
 * Looks up names for leaderboards (script 2.2.2, rebuilt 2.3.0). First a tag whose top 100 has no names yet: its list is saved at once (ids only, so the page can be shown
 * right away) and then its names are asked in one request for up to 100 accounts. When no first page waits, the accounts that were looked at on the deeper pages
 * (census_names) are asked, up to 100 per request. A failed request leaves everything as it is (the next names turn tries again; an account that stays unanswered
 * three times is left alone). Resolves to what it worked on (a tag, 'names') or null when nothing was waiting. Throws Blocked (the caller pauses) and Out.
 */
export async function nameStep(env, h) {
  const { reader, meter, Blocked, Out } = h;
  meter.take();
  const r = await env.PROFILES_DB.prepare(
    `SELECT tag, counts, top FROM tag_census WHERE ${UNNAMED} ORDER BY (top IS NULL) DESC, updated_at LIMIT 1`
  ).first();
  if (!r) return await queueNameStep(env, h);
  let rows = [];
  try { rows = r.top ? JSON.parse(r.top) : []; } catch (e) { rows = []; }
  if (!Array.isArray(rows)) rows = [];
  let backfilled = false;
  if (!rows.length) {
    const list = decodeCounts(r.counts);
    const hist = list ? histOf(list) : null;
    rows = list && hist && hist.length ? topFromCounts(list, hist).map(([id, n]) => [id, '', n]) : [];
    backfilled = true;
  }
  // names that are already known come from the cache (profiles here, names looked up before) without asking Danbooru
  const known = await namesFor(env, rows.filter((x) => x && x[0] && x[1] === '').map((x) => x[0]));
  for (const x of rows) if (x[1] === '' && x[0] && known.names.has(x[0])) x[1] = known.names.get(x[0]);
  const save = async () => {
    meter.take(2, true);
    await env.PROFILES_DB.prepare('UPDATE tag_census SET top = ?, top_at = COALESCE(top_at, ?) WHERE tag = ?').bind(JSON.stringify(rows.slice(0, LIMITS.topRows).map((x) => [x[0] ?? null, x[1] === '' ? '' : x[1], x[2]])), now(), r.tag).run();
  };
  // the leaderboard is saved BEFORE Danbooru is asked: a failed or refused name lookup no longer keeps the page from being shown (names fill in later)
  if (backfilled || known.names.size) await save();
  const ids = [...new Set(rows.filter((x) => x && x[0] && x[1] === '').map((x) => x[0]))].slice(0, 100);
  if (ids.length) {
    let users = null;
    try {
      users = await reader.json(`/users.json?search%5Bid%5D=${ids.join(',')}&only=id,name&limit=100`);
    } catch (e) {
      if (e instanceof Blocked || e instanceof Out) throw e;
      return r.tag; // Danbooru had a bad moment: the next names turn tries again
    }
    if (!Array.isArray(users)) return r.tag;
    const byId = new Map(users.map((u) => [Number(u.id), String(u.name || '').replace(/_/g, ' ')]));
    for (const x of rows) if (x[1] === '' && x[0]) x[1] = byId.get(x[0]) || null;
    meter.take(2, true);
    await saveNames(env, ids.map((id) => [id, byId.get(id) || null]));
  }
  await save();
  return r.tag;
}

/** The accounts the deeper leaderboard pages asked for (census_names), up to 100 in one request. */
async function queueNameStep(env, h) {
  const { reader, meter, Blocked, Out } = h;
  meter.take();
  const rows = await env.PROFILES_DB.prepare(
    `SELECT * FROM (SELECT user_id ${NEW_NAMES} ORDER BY wanted_at LIMIT 100) UNION ALL SELECT * FROM (SELECT user_id ${OLD_NAMES} ORDER BY found_at LIMIT 100) LIMIT 100`
  ).bind(now() - 86400).all();
  const ids = rows.results.map((x) => x.user_id);
  if (!ids.length) return null;
  const failed = async () => {
    meter.take(2, true);
    // the third failed try marks the account as "not told" (shown without a name; asked again after a day)
    await env.PROFILES_DB.prepare('UPDATE census_names SET tries = tries + 1, found_at = CASE WHEN tries + 1 >= 3 THEN ? ELSE found_at END WHERE user_id IN (SELECT value FROM json_each(?))').bind(now(), JSON.stringify(ids)).run();
    return 'names';
  };
  let users = null;
  try {
    users = await reader.json(`/users.json?search%5Bid%5D=${ids.join(',')}&only=id,name&limit=100`);
  } catch (e) {
    if (e instanceof Blocked || e instanceof Out) throw e;
    return await failed();
  }
  if (!Array.isArray(users)) return await failed();
  const byId = new Map(users.map((u) => [Number(u.id), String(u.name || '').replace(/_/g, ' ')]));
  meter.take(2, true);
  await saveNames(env, ids.map((id) => [id, byId.get(id) || null]));
  return 'names';
}

// ---------------------------------------------------------------- people waiting for a tag's ranking (2.2.2)

/**
 * A verified person (or a top uploader) qualifies by post count on tags whose ranking is not known yet: remembered, so that when the census has counted a tag
 * the person is checked again at once. `results` = checked tag results with `want` set. One statement.
 */
export async function noteWaiters(env, userId, name, results) {
  const list = results.filter((r) => r && r.ok && r.want === true && Number.isSafeInteger(r.count)).slice(0, LIMITS.maxWaiters)
    .map((r) => ({ tag: r.tag, category: r.category, count: r.count, total: Number.isSafeInteger(r.total) ? r.total : null }));
  if (!list.length || !Number.isSafeInteger(userId)) return 0;
  await env.PROFILES_DB.prepare(
    `INSERT INTO census_waiters (tag, user_id, user_name, category, count, total, at)
     SELECT json_extract(value, '$.tag'), ?, ?, json_extract(value, '$.category'), json_extract(value, '$.count'), json_extract(value, '$.total'), ? FROM json_each(?) WHERE true
     ON CONFLICT (tag, user_id) DO UPDATE SET count = excluded.count, total = excluded.total, category = excluded.category, user_name = COALESCE(excluded.user_name, census_waiters.user_name)`
  ).bind(userId, name || null, now(), JSON.stringify(list)).run();
  return list.length;
}

/** The stored top rows ([[id, name, posts], ...]) of a census row, [] when there are none. */
export function parseTop(text) {
  try { const t = text ? JSON.parse(text) : []; return Array.isArray(t) ? t : []; } catch (e) { return []; }
}

/** Waiting people whose tag has a finished ranking now: one person at a time with all their ready tags ([{ user_id, user_name, tags: [{ tag, category, count, total, hist }] }]), oldest first. */
export async function readyWaiters(env, people = 2) {
  const first = await env.PROFILES_DB.prepare(
    `SELECT w.user_id AS user_id FROM census_waiters w JOIN tag_census c ON c.tag = w.tag WHERE c.hist IS NOT NULL AND w.tag NOT LIKE 'adv:%' ORDER BY w.at, w.user_id LIMIT ?`
  ).bind(people * 4).all();
  const ids = [...new Set(first.results.map((r) => r.user_id))].slice(0, people);
  if (!ids.length) return [];
  const rows = await env.PROFILES_DB.prepare(
    `SELECT w.user_id AS user_id, w.user_name AS user_name, w.tag AS tag, w.category AS category, w.count AS count, w.total AS total, c.hist AS hist, c.snap_posts AS snap_posts, c.top AS top
     FROM census_waiters w JOIN tag_census c ON c.tag = w.tag WHERE c.hist IS NOT NULL AND w.tag NOT LIKE 'adv:%' AND w.user_id IN (SELECT value FROM json_each(?)) ORDER BY w.at`
  ).bind(JSON.stringify(ids)).all();
  const out = new Map();
  for (const r of rows.results) {
    if (!out.has(r.user_id)) out.set(r.user_id, { user_id: r.user_id, user_name: r.user_name || null, tags: [] });
    out.get(r.user_id).tags.push({ tag: r.tag, category: r.category, count: r.count, total: r.total, hist: cleanHist(r.hist), snap_posts: r.snap_posts, top: parseTop(r.top) });
  }
  return [...out.values()];
}

export async function dropWaiters(env, userId, tags) {
  await env.PROFILES_DB.prepare('DELETE FROM census_waiters WHERE user_id = ? AND tag IN (SELECT value FROM json_each(?))').bind(userId, JSON.stringify(tags)).run();
}

/** Writes the changed columns of one tag and throws `stop` afterwards. */
async function save(env, meter, tag, patch, stop) {
  meter.take(2, true);
  const cols = { ...patch, updated_at: now() };
  const keys = Object.keys(cols);
  await env.PROFILES_DB.prepare(`UPDATE tag_census SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE tag = ?`).bind(...keys.map((k) => cols[k] ?? null), tag).run();
  if (stop) throw stop;
  return cols;
}

// ---------------------------------------------------------------- public reading

const PUBLIC_COLUMNS = 'tag, category, state, total, scanned, uploaders, last_id, snap_posts, (hist IS NOT NULL) AS usable, top_at, started_at, finished_at, updated_at, requested_at, next_at, error, approval, win';

/**
 * Where a tag is in the uploaders scan (2.3.0), in one word:
 *   counted   the ranking is finished (a tag that stopped at the uploader limit counts too)      counting  the bot is reading its posts right now
 *   waiting   in the queue                                                                         resting   waiting out a problem (it tries again by itself)
 *   approval  a general or meta tag with 20,000+ posts that waits for the admin                    denied    the admin said no (the tag is not a badge)
 *   unread    too many posts to read at all (the admin can allow it)
 * `statusSql` is the same decision for a database query.
 */
export function statusOf(r, t = now()) {
  if (r.approval === 'denied') return 'denied';
  if (r.approval === 'pending') return 'approval';
  if (r.state === 'done') return 'counted';
  if (r.state === 'big') return r.error === 'too_many_posts' ? 'unread' : 'counted';
  if (r.state === 'running' && !((r.next_at || 0) > t)) return 'counting';
  if ((r.next_at || 0) > t || r.state === 'failed') return 'resting';
  return 'waiting';
}
export const STATUSES = ['counting', 'waiting', 'resting', 'approval', 'counted', 'unread', 'denied'];
export const statusSql = (t) => `(CASE WHEN approval = 'denied' THEN 'denied' WHEN approval = 'pending' THEN 'approval' WHEN state = 'done' THEN 'counted'
  WHEN state = 'big' THEN (CASE WHEN error = 'too_many_posts' THEN 'unread' ELSE 'counted' END)
  WHEN state = 'running' AND next_at <= ${Math.floor(t)} THEN 'counting' WHEN next_at > ${Math.floor(t)} OR state = 'failed' THEN 'resting' ELSE 'waiting' END)`;
const CATEGORY_ORDER = "(CASE category WHEN 'artist' THEN 0 WHEN 'copyright' THEN 1 WHEN 'character' THEN 2 WHEN 'general' THEN 3 WHEN 'meta' THEN 4 ELSE 5 END), ";
const statusRank = (t) => `(CASE ${statusSql(t)} ${STATUSES.map((x, i) => `WHEN '${x}' THEN ${i}`).join(' ')} ELSE 9 END)`;

export function censusView(r) {
  return {
    tag: r.tag,
    category: r.category || null,
    state: r.state, // queued | running | done | big | failed
    status: statusOf(r), // counted | counting | waiting | resting | approval | denied | unread (see statusOf)
    approval: r.approval || null, // the whitelist: pending | approved | denied (null = not asked: counted before, or not a general / meta tag)
    usable: !!r.usable, // a finished ranking exists (a new pass may be running on top of it)
    uploaders: r.uploaders || 0, // different uploaders seen so far (all of them when the state is done)
    at_least: r.state !== 'done', // big / running / queued: the real number is at least this
    total: r.total ?? null, // posts of the tag when it was last read
    scanned: r.scanned || 0, // posts read so far
    snap_posts: r.snap_posts ?? null, // the posts the finished ranking was made from
    last_id: r.last_id || 0,
    slice: r.win || 0, // > 0: the tag is read in slices of this many post ids (Danbooru could not do the whole range in one search), last_id is where it is now
    updated_at: r.updated_at || null,
    finished_at: r.finished_at || null,
  };
}

/** `?counts=a:12,b:3` -> Map tag -> posts (the tag is everything before the LAST colon: tags like re:zero have colons themselves). */
export function parseCounts(text) {
  const out = new Map();
  for (const part of String(text || '').split(',')) {
    const at = part.lastIndexOf(':');
    if (at < 1) continue;
    const tag = cleanTag(part.slice(0, at));
    const n = Number(part.slice(at + 1));
    if (tag && Number.isSafeInteger(n) && n >= 0 && !out.has(tag)) out.set(tag, n);
    if (out.size >= LIMITS.askRanks) break;
  }
  return out;
}

/**
 * The census of the tags asked for (?tags=a,b,c, at most 60) and, for tags with a count (?counts=a:1200,b:35, at most 20), the place that count has in the
 * finished ranking: { rank, of (uploaders in the ranking), leaders: { 1, 3, 10 } }. This is what the script asks, so it never has to download a ranking.
 */
export async function publicCensus(env, url) {
  const asked = String(url.searchParams.get('tags') || '').split(',').map(cleanTag).filter(Boolean);
  const counts = parseCounts(url.searchParams.get('counts'));
  const uid = Number(url.searchParams.get('uid')); // 2.3.0: whose count it is, so their own stored entry is not counted as somebody ahead of them
  const tags = [...new Set([...asked, ...counts.keys()])].slice(0, LIMITS.askTags);
  const cap = censusCap({ census_cap: await getSetting(env, 'census_cap', '') });
  if (!tags.length) return json({ ok: true, cap, tags: {} });
  const rows = await env.PROFILES_DB.prepare(`SELECT ${PUBLIC_COLUMNS} FROM tag_census WHERE tag IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(tags)).all();
  const out = {};
  for (const r of rows.results) out[r.tag] = censusView(r);
  const ranked = [...counts.keys()].filter((k) => out[k] && out[k].usable);
  if (ranked.length) {
    const h = await env.PROFILES_DB.prepare('SELECT tag, hist, top FROM tag_census WHERE tag IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ranked)).all();
    for (const r of h.results) {
      const hist = cleanHist(r.hist);
      if (!hist) continue;
      out[r.tag].rank = rankFromHist(hist, counts.get(r.tag), Number.isSafeInteger(uid) && uid > 0 ? ownFromTop(parseTop(r.top), uid) : null);
      out[r.tag].of = uploadersOfHist(hist);
      out[r.tag].leaders = leadersFromHist(hist);
    }
  }
  return json({ ok: true, cap, tags: out }, 200, { 'cache-control': 'public, max-age=60' });
}

/**
 * One tag with the places of its leaderboard ([{ rank, user_id, name, count }], 100 per page, `?page=`) and the finished ranking (`ranking`: [[posts, uploaders], ...],
 * biggest first). Page 1 is the stored top 100; the deeper pages (script 2.3.0) are cut from the finished list of every uploader, which a finished tag keeps.
 * `pages` says how many there are; the names of the deeper places are looked up by the bot a few minutes after somebody first looks (`top_pending`).
 */
export async function publicCensusTag(env, tag, url) {
  const t = cleanTag(tag);
  if (!t) return fail(400, 'bad_tag', 'That is not a tag name.');
  const r = await env.PROFILES_DB.prepare(`SELECT ${PUBLIC_COLUMNS}, top, hist FROM tag_census WHERE tag = ?`).bind(t).first();
  if (!r) return fail(404, 'no_census', 'The bot has not counted the uploaders of this tag yet.');
  let top = [];
  try { top = r.top ? JSON.parse(r.top) : []; } catch (e) { top = []; }
  const hist = cleanHist(r.hist);
  const uploaders = hist ? uploadersOfHist(hist) : r.uploaders || 0;
  const page = clampInt(url && url.searchParams ? url.searchParams.get('page') : null, 1, 100000, 1);
  const per = askedPer(url && url.searchParams ? url.searchParams.get('per') : null, BOARD_PAGE);
  // deeper pages need the finished list (a tag that is being counted again keeps no usable list until it is done, and a long report-only tag never had one)
  let list = null;
  if (hist && r.state === 'done' && uploaders > BOARD_PAGE) {
    const c = await env.PROFILES_DB.prepare('SELECT counts FROM tag_census WHERE tag = ? AND counts IS NOT NULL').bind(t).first();
    list = c ? decodeCounts(c.counts) : null;
  }
  const pages = Math.max(1, Math.ceil((list ? uploaders : top.length) / per));
  if (page > pages) return fail(404, 'no_page', pages > 1 ? `This leaderboard has ${pages} pages.` : 'This leaderboard has only one page.');
  // the first 100 places are stored with their names; further down they are read out of the finished list
  const stored = page * per <= BOARD_PAGE || !list;
  const rows = stored
    ? top.slice((page - 1) * per, page * per).map((x) => [x[0], x[1] || '', x[2]])
    : boardRows(list, hist, page, per).map(([id, n]) => [id, '', n]);
  const known = new Map(top.filter((x) => x && x[0] && x[1]).map((x) => [x[0], x[1]]));
  const found = await namesFor(env, rows.filter((x) => !x[1]).map((x) => x[0]), known);
  const named = rows.map((x) => [x[0], x[1] || found.names.get(x[0]) || '', x[2]]);
  const pending = found.unknown > 0 || (page === 1 && top.some((x) => x[1] === '') && named.some((x) => x[1] === ''));
  return json({
    ok: true,
    ...censusView(r),
    uploaders,
    top_at: r.top_at || null,
    page,
    pages,
    per_page: per,
    top: named.map((x, i) => ({ rank: (page - 1) * per + i + 1, user_id: x[0], name: x[1] || null, count: x[2] })),
    top_pending: pending, // the names are looked up a moment after the count
    ranking: hist || [],
    leaders: hist ? leadersFromHist(hist) : {},
  }, 200, { 'cache-control': pending && page > 1 ? 'no-store' : 'public, max-age=60' });
}

/** How many tags there are per approval, state, status and category: one read of the table for every number on the list pages. */
async function censusGroups(env, t, where = '') {
  return (await env.PROFILES_DB.prepare(
    `SELECT COALESCE(approval, '') AS a, state, ${statusSql(t)} AS s, COALESCE(category, '') AS c, COUNT(*) AS n FROM tag_census ${where} GROUP BY a, state, s, c`
  ).all()).results;
}

function tally(groups, key, keep) {
  const out = {};
  for (const g of groups) if (keep(g)) out[g[key] || 'unknown'] = (out[g[key] || 'unknown'] || 0) + g.n;
  return out;
}

const totalOf = (groups, keep) => groups.reduce((sum, g) => sum + (keep(g) ? g.n : 0), 0);

/** The browsable list: ?q= (part of the tag), ?state=, ?order=uploaders|updated|name, ?page=. */
export async function publicCensusList(env, url) {
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 100);
  const state = ['queued', 'running', 'done', 'big', 'failed'].includes(url.searchParams.get('state')) ? url.searchParams.get('state') : '';
  const t = now();
  const status = STATUSES.includes(url.searchParams.get('status')) ? url.searchParams.get('status') : '';
  const category = ['artist', 'copyright', 'character', 'general', 'meta'].includes(url.searchParams.get('category')) ? url.searchParams.get('category') : '';
  const group = url.searchParams.get('order') === 'status' ? `${statusRank(t)}, ` : url.searchParams.get('order') === 'category' ? CATEGORY_ORDER : '';
  const SORTS = { uploaders: 'uploaders DESC, tag', updated: 'updated_at DESC, tag', name: 'tag' };
  const order = group + (SORTS[url.searchParams.get('sort')] || SORTS[url.searchParams.get('order')] || SORTS.uploaders);
  const page = clampInt(url.searchParams.get('page'), 1, 100000, 1);
  const where = ["COALESCE(approval, '') != 'denied'", "tag NOT LIKE 'adv:%'"]; // tags the admin did not approve are not part of the public list, nor are advanced badges
  const binds = [];
  if (q) { where.push("tag LIKE ? ESCAPE '\\'"); binds.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`); }
  if (state) { where.push('state = ?'); binds.push(state); }
  if (category) { where.push('category = ?'); binds.push(category); }
  if (status) where.push(`${statusSql(t)} = '${status}'`);
  const w = `WHERE ${where.join(' AND ')}`;
  const per = askedPer(url.searchParams.get('per'), LIMITS.listPage);
  const groups = await censusGroups(env, t, "WHERE tag NOT LIKE 'adv:%'");
  const total = q
    ? (await env.PROFILES_DB.prepare(`SELECT COUNT(*) AS n FROM tag_census ${w}`).bind(...binds).first()).n
    : totalOf(groups, (g) => g.a !== 'denied' && (!state || g.state === state) && (!category || g.c === category) && (!status || g.s === status));
  const rows = await env.PROFILES_DB.prepare(`SELECT ${PUBLIC_COLUMNS} FROM tag_census ${w} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...binds, per, (page - 1) * per).all();
  const cap = censusCap({ census_cap: await getSetting(env, 'census_cap', '') });
  // how many tags each status / category has (for the filter boxes): over the whole list, not only the page or the filter
  const byStatus = tally(groups, 's', (g) => g.a !== 'denied');
  const byCategory = tally(groups, 'c', (g) => g.a !== 'denied');
  return json({ ok: true, total, page, per_page: per, cap, groups: { status: byStatus, category: byCategory }, rows: rows.results.map(censusView) }, 200, { 'cache-control': 'public, max-age=60' });
}

/** The script asks for tags whose count it needs: they are queued (needs a passkey). */
export async function publicCensusWant(env, auth, body) {
  for (const [key, limit, window] of [[`cwant:uid:${auth.userId}`, 30, 3600], [`cwant:ip:${auth.ip}`, 120, 3600]]) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }
  const list = (Array.isArray(body.tags) ? body.tags : []).slice(0, LIMITS.maxWant);
  const added = await wantCensus(env, list, auth.userId);
  return json({ ok: true, queued: added });
}

// ---------------------------------------------------------------- the admin's side

/**
 * `url` (optional) filters the list of tags: ?status=open (everything not counted yet) | counting | waiting | resting | unread | counted, ?category=general,
 * ?group=status | category (the order of the groups). Without them the list is as it was before 2.3.0.
 */
export async function adminCensusState(env, url = null) {
  const db = env.PROFILES_DB;
  const sp = url ? url.searchParams : new URLSearchParams();
  const t0 = now();
  const askStatus = ['open', 'counting', 'waiting', 'resting', 'unread', 'counted'].includes(sp.get('status')) ? sp.get('status') : '';
  const askCategory = ['artist', 'copyright', 'character', 'general', 'meta'].includes(sp.get('category')) ? sp.get('category') : '';
  const askGroup = sp.get('group') === 'status' ? `${statusRank(t0)}, ` : sp.get('group') === 'category' ? CATEGORY_ORDER : '';
  const where = ["COALESCE(approval, '') NOT IN ('pending', 'denied')"];
  const binds = [];
  if (askStatus === 'open') where.push(`${statusSql(t0)} != 'counted'`);
  else if (askStatus) where.push(`${statusSql(t0)} = '${askStatus}'`);
  if (askCategory) { where.push('category = ?'); binds.push(askCategory); }
  const [on, cap, share] = await Promise.all(CENSUS_KEYS.slice(0, 3).map((k) => getSetting(env, k, '')));
  const settings = { census_on: on, census_cap: cap, census_share: share };
  const groups = await censusGroups(env, t0);
  const gated = (g) => g.a === 'pending' || g.a === 'denied';
  const counts = { ...tally(groups, 'state', (g) => !gated(g)), ...tally(groups, 'a', gated) };
  const rows = (await db.prepare(
    `SELECT ${PUBLIC_COLUMNS}, tries, forced, (SELECT COUNT(*) FROM census_waiters w WHERE w.tag = tag_census.tag) AS waiting FROM tag_census
     WHERE ${where.join(' AND ')}
     ORDER BY ${askGroup}CASE WHEN state = 'big' AND error = 'too_many_posts' THEN 2 ELSE (CASE state WHEN 'running' THEN 0 WHEN 'queued' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END) END, updated_at DESC LIMIT 200`
  ).bind(...binds).all()).results;
  // how many tags there are per status / type over the whole scan (the list above shows at most 200), and how many match the filter
  const by_status = tally(groups, 's', (g) => !gated(g));
  const by_category = tally(groups, 'c', (g) => !gated(g));
  const matching = totalOf(groups, (g) => !gated(g) && (!askCategory || g.c === askCategory)
    && (!askStatus || (askStatus === 'open' ? g.s !== 'counted' : g.s === askStatus)));
  // the whitelist: general / meta tags with 20,000+ posts that wait for a yes or no, the biggest first (with how many people wait for each)
  const approvals = (await db.prepare(
    `SELECT tag, category, total, requested_at, (SELECT COUNT(*) FROM census_waiters w WHERE w.tag = tag_census.tag) AS waiting FROM tag_census
     WHERE approval = 'pending' ORDER BY total DESC, tag LIMIT 300`
  ).all()).results;
  const cur = rows.find((r) => r.state === 'running');
  const t = now();
  const paused = Number(await getSetting(env, 'scan_pause_until', '0')) || 0;
  const own = Number(await getSetting(env, 'census_pause_until', '0')) || 0;
  const waiters = await db.prepare('SELECT COUNT(*) AS rows, COUNT(DISTINCT user_id) AS people, COUNT(DISTINCT tag) AS tags FROM census_waiters').first();
  return json({
    ok: true,
    on: on === '1',
    cap: censusCap(settings),
    cap_default: CENSUS.capDefault,
    cap_min: CENSUS.capMin,
    cap_max: CENSUS.capMax,
    max_posts: CENSUS.maxPosts,
    share: censusShare(settings),
    paused_until: Math.max(paused > t ? paused : 0, own > t ? own : 0),
    paused_reason: own > t ? (await getSetting(env, 'census_error', '')) || null : null,
    counts,
    by_status,
    by_category,
    matching,
    free_below: (await getSiteRules(env)).big_from,
    gated: CENSUS.gated,
    approvals,
    working_on: cur ? cur.tag : null,
    waiting: { people: waiters ? waiters.people : 0, tags: waiters ? waiters.tags : 0 },
    rows: rows.map((r) => ({ ...censusView(r), next_at: r.next_at || 0, tries: r.tries || 0, error: r.error || null, forced: !!r.forced, waiting: r.waiting || 0 })),
  });
}

export async function adminCensusToggle(env, body) {
  await setSetting(env, 'census_on', body && body.on ? '1' : '0');
  return json({ ok: true, on: !!(body && body.on) });
}

export async function adminCensusSettings(env, body) {
  if (body && body.cap !== undefined) {
    const n = Math.floor(Number(body.cap));
    if (!Number.isFinite(n) || n < CENSUS.capMin || n > CENSUS.capMax) return fail(422, 'bad_cap', `The cap must be a whole number from ${CENSUS.capMin} to ${CENSUS.capMax}.`);
    await setSetting(env, 'census_cap', n);
  }
  if (body && body.share !== undefined) {
    const n = Math.floor(Number(body.share));
    if (!Number.isFinite(n) || n < LIMITS.shareMin || n > LIMITS.shareMax) return fail(422, 'bad_share', `The share must be a whole number from ${LIMITS.shareMin} to ${LIMITS.shareMax}.`);
    await setSetting(env, 'census_share', n);
  }
  return json({ ok: true });
}

export async function adminCensusAdd(env, body) {
  const raw = Array.isArray(body && body.tags) ? body.tags : String((body && body.tags) || '').split(/[\s,]+/);
  const tags = raw.map((x) => cleanTag(String(x).replace(/ /g, '_'))).filter(Boolean);
  if (!tags.length) return fail(422, 'no_tags', 'Type one or more tag names.');
  const countable = new Set(tags.filter((t) => !isBlockedName(t)));
  const added = await wantCensus(env, [...countable], 0);
  await approveTags(env, [...countable], { queued: true }); // the admin asked for these tags himself: no whitelist question
  return json({ ok: true, added, already: Math.max(0, countable.size - added), skipped: new Set(tags).size - countable.size }); // skipped: tags that can never be badges (commentary)
}

/** Queues every tag where the scans saw somebody qualify (a badge holder, a candidate or a person's progress on a tag with a full report): their ranking is worth having. */
export async function adminCensusQueueFromScans(env) {
  const t = now();
  const r = await env.PROFILES_DB.prepare(
    `INSERT OR IGNORE INTO tag_census (tag, category, state, requested_by, requested_at, updated_at)
     SELECT tag, MIN(category), 'queued', 0, ?, ? FROM (
       SELECT tag, category FROM tag_progress WHERE uploaders >= ${REPORT_ROWS}
       UNION ALL SELECT h.tag, b.category FROM tag_holders h JOIN tag_badges b ON b.tag = h.tag
       UNION ALL SELECT tag, category FROM scan_candidates WHERE uploaders >= ${REPORT_ROWS}
     ) WHERE tag NOT LIKE '%commentary%' GROUP BY tag LIMIT ?`
  ).bind(t, t, LIMITS.maxQueue).run();
  return json({ ok: true, added: (r.meta && r.meta.changes) || 0 });
}

/** Starts a tag over from its first post. */
export async function adminCensusAgain(env, body) {
  const tag = cleanTag(body && body.tag);
  if (!tag) return fail(422, 'bad_tag', 'Which tag?');
  const t = now();
  const r = await env.PROFILES_DB.prepare(
    "UPDATE tag_census SET state = 'queued', total = NULL, scanned = 0, last_id = 0, win = 0, uploaders = 0, counts = NULL, hist = NULL, snap_posts = NULL, next_at = 0, tries = 0, error = NULL, started_at = NULL, finished_at = NULL, updated_at = ?, approval = CASE WHEN approval IN ('denied', 'pending') THEN approval ELSE 'approved' END WHERE tag = ?"
  ).bind(t, tag).run();
  return (r.meta && r.meta.changes) ? json({ ok: true }) : fail(404, 'no_census', 'That tag is not in the census.');
}

/** "Try now": a tag that is waiting out a problem (or a failed one) is tried at the next tick and CONTINUES where it was; nothing is counted again. */
export async function adminCensusRetry(env, body) {
  const tag = cleanTag(body && body.tag);
  if (!tag) return fail(422, 'bad_tag', 'Which tag?');
  const r = await env.PROFILES_DB.prepare(
    "UPDATE tag_census SET state = CASE WHEN state = 'failed' THEN (CASE WHEN counts IS NOT NULL AND scanned > 0 THEN 'running' ELSE 'queued' END) ELSE state END, next_at = 0, tries = 0, error = NULL, updated_at = ? WHERE tag = ? AND state IN ('queued', 'running', 'failed')"
  ).bind(now(), tag).run();
  return (r.meta && r.meta.changes) ? json({ ok: true }) : fail(404, 'no_census', 'That tag is not waiting for anything.');
}

/** "Count anyway": a tag with more than a million posts was not read; it is queued now and read like any other (it can take hours; the uploader limit may end it earlier). */
export async function adminCensusForce(env, body) {
  const tag = cleanTag(body && body.tag);
  if (!tag) return fail(422, 'bad_tag', 'Which tag?');
  const r = await env.PROFILES_DB.prepare(
    "UPDATE tag_census SET forced = 1, state = 'queued', scanned = 0, last_id = 0, win = 0, uploaders = 0, counts = NULL, hist = NULL, snap_posts = NULL, next_at = 0, tries = 0, error = NULL, started_at = NULL, finished_at = NULL, updated_at = ? WHERE tag = ? AND state = 'big' AND error = 'too_many_posts'"
  ).bind(now(), tag).run();
  return (r.meta && r.meta.changes) ? json({ ok: true }) : fail(404, 'no_census', 'That tag is not marked as too big.');
}

/** The tags a decision is about: `tag`, `tags` (a list) or `over` (every waiting tag with at least that many posts). */
async function decisionTags(env, body) {
  const src = body && typeof body === 'object' ? body : {};
  if (Number.isFinite(Number(src.over)) && src.over !== null && src.over !== '') {
    const n = Math.max(1, Math.floor(Number(src.over)));
    const rows = await env.PROFILES_DB.prepare("SELECT tag FROM tag_census WHERE approval = 'pending' AND total >= ? LIMIT 2000").bind(n).all();
    return rows.results.map((r) => r.tag);
  }
  const raw = Array.isArray(src.tags) ? src.tags : src.tag ? [src.tag] : [];
  return [...new Set(raw.map((x) => cleanTag(String(x).replace(/ /g, '_'))).filter(Boolean))].slice(0, 2000);
}

/**
 * The admin says yes (2.3.0): the waiting tags are counted like any other from the next minute on. A tag that was denied before is brought back too (its
 * exclusion goes), and a vote that asked for the tag to become a badge is closed as done. `queued` also approves tags that were just added by hand.
 * Resolves to how many tags changed.
 */
export async function approveTags(env, tags, { queued = false } = {}) {
  let n = 0;
  for (let i = 0; i < tags.length; i += 200) {
    const j = JSON.stringify(tags.slice(i, i + 200));
    const t = now();
    await env.PROFILES_DB.prepare("DELETE FROM tag_exclusions WHERE tag IN (SELECT tag FROM tag_census WHERE approval = 'denied' AND tag IN (SELECT value FROM json_each(?)))").bind(j).run();
    const r = await env.PROFILES_DB.prepare(
      `UPDATE tag_census SET approval = 'approved', next_at = 0, tries = 0, error = NULL, updated_at = ?
       WHERE tag IN (SELECT value FROM json_each(?)) AND (approval IN ('pending', 'denied')${queued ? " OR (approval IS NULL AND state = 'queued' AND counts IS NULL AND scanned = 0)" : ''})`
    ).bind(t, j).run();
    n += (r.meta && r.meta.changes) || 0;
    await env.PROFILES_DB.prepare("UPDATE bur_requests SET status = 'applied', decided_at = ? WHERE kind = 'badge' AND status = 'open' AND tag IN (SELECT value FROM json_each(?))").bind(t, j).run();
  }
  return n;
}

/**
 * The admin says no: the tag never becomes a badge. It is put on the exclusion list (people can vote it back, see tagbadges.js), nobody waits for it any more
 * and open "make it a badge" votes about it are closed. Only tags that wait for a decision can be denied. Resolves to how many tags changed.
 */
export async function denyTags(env, tags) {
  let n = 0;
  for (let i = 0; i < tags.length; i += 200) {
    const j = JSON.stringify(tags.slice(i, i + 200));
    const t = now();
    const r = await env.PROFILES_DB.prepare("UPDATE tag_census SET approval = 'denied', next_at = ?, updated_at = ? WHERE approval = 'pending' AND tag IN (SELECT value FROM json_each(?))").bind(t + LIMITS.refreshSeconds, t, j).run();
    n += (r.meta && r.meta.changes) || 0;
    await env.PROFILES_DB.prepare(
      `INSERT OR REPLACE INTO tag_exclusions (tag, category, name, icon, reason, excluded_by, request_id, created_at)
       SELECT tag, category, NULL, NULL, ?, 'admin', NULL, ? FROM tag_census WHERE approval = 'denied' AND tag IN (SELECT value FROM json_each(?))`
    ).bind(DENY_REASON, t, j).run();
    await env.PROFILES_DB.prepare('DELETE FROM census_waiters WHERE tag IN (SELECT value FROM json_each(?))').bind(j).run();
    await env.PROFILES_DB.prepare("UPDATE bur_requests SET status = 'rejected', decided_at = ? WHERE kind = 'badge' AND status = 'open' AND tag IN (SELECT value FROM json_each(?))").bind(t, j).run();
  }
  return n;
}
export const DENY_REASON = 'Not approved: too many posts for a badge';

export async function adminCensusApprove(env, body) {
  const tags = await decisionTags(env, body);
  if (!tags.length) return fail(422, 'no_tags', 'Which tags? Give a tag, a list of tags, or "over" with a number of posts.');
  return json({ ok: true, approved: await approveTags(env, tags) });
}

export async function adminCensusDeny(env, body) {
  const tags = await decisionTags(env, body);
  if (!tags.length) return fail(422, 'no_tags', 'Which tags? Give a tag, a list of tags, or "over" with a number of posts.');
  return json({ ok: true, denied: await denyTags(env, tags) });
}

export async function adminCensusDelete(env, body) {
  const tag = cleanTag(body && body.tag);
  if (!tag) return fail(422, 'bad_tag', 'Which tag?');
  if (isAdvKey(tag)) return fail(409, 'advanced', 'This count belongs to an advanced badge. Delete the badge in the Badges tab.');
  await env.PROFILES_DB.prepare('DELETE FROM tag_census WHERE tag = ?').bind(tag).run();
  return json({ ok: true });
}

export { censusBounds };
