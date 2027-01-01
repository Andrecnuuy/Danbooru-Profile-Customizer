// Advanced badges (script 2.5.0): a badge for a search of several terms, like `blue_archive project_moon` or `project_moon is:sfw`.
//
// The key of such a badge is `adv:<id>`. It is stored in tag_badges with the category 'advanced', so holding, hiding, reordering, badge
// requests and the holder list work as they do for a tag badge. What is different:
//   * the numbers come only from the server: the uploaders scan (census.js) reads the posts of the search and counts every uploader, and
//     settleAdv() then gives the badge to everybody registered who earns it. A script cannot claim one.
//   * Danbooru only takes 2 tags from a logged-out reader, so the 2 rarest tags (plus rating: / is:, which are free) are searched and the
//     other terms are checked here.
//   * the minimum is half of the lowest minimum among its tags, and a quarter of it for an honorary badge.

import { cleanName } from './manual.js';
import { danbooruGet } from './danbooru.js';
import { decodeCounts } from './census.js'; // (census.js imports from here too: both only use each other inside functions)
import { cleanText, IMAGE_RE, LIMITS } from './badges.js';
import { BUR, cleanTag } from './tagbadges.js';
import { CATEGORY_IDS, getRules, isBlockedName, judge, needFor, overHonoraryShare, rankFromHist } from './tagrules.js';
import { SITE_DEFAULTS, getSiteRules } from './siterules.js';
import { EMOJI_NAME, forgetEmojiList } from './emoji.js';
import { fail, json, now, rateLimit, tooMany } from './util.js';

export const ADV = {
  perPerson: 5,
  maxTerms: 20,
  queryTags: 2, // what a logged-out search takes
  searchMax: 200000, // the posts the scan has to read; a search bigger than this is too broad for a badge
  filterPages: 6, // pages per run when the other tags have to be checked here (a page with tags is big, a run has 10 ms of processor time)
  listLimit: 300,
  settleCost: 12, // database queries of giving one counted badge to the people
};

export const isAdvKey = (tag) => /^adv:\d+$/.test(String(tag || ''));

const RATINGS = { g: 'g', general: 'g', s: 's', sensitive: 's', q: 'q', questionable: 'q', e: 'e', explicit: 'e' };
const METATAGS = /^(user|approver|commenter|noter|flagger|appealer|upvoter|downvoter|fav|ordfav|ordvote|ordpool|ordfavgroup|order|pool|favgroup|score|upvotes|downvotes|favcount|date|age|id|md5|width|height|mpixels|ratio|filesize|filetype|duration|source|child|parent|status|limit|random|search|tagcount|gentags|arttags|chartags|copytags|metatags|embedded|pixiv|pixiv_id|commentary|comment|note|has|disapproved):/;

/**
 * The words of a search. Allowed are tags, -tags, rating: and is:sfw / is:nsfw (with or without -). Resolves to
 * { tags, nots, metas, terms } (each sorted, `terms` = the whole search as one string) or { error }.
 */
export function parseQuery(text) {
  const words = [...new Set(String(text == null ? '' : text).toLowerCase().split(/\s+/).filter(Boolean))];
  const tags = [];
  const nots = [];
  const metas = [];
  if (words.length > ADV.maxTerms) return { error: `A search can have at most ${ADV.maxTerms} terms.` };
  for (const word of words) {
    const neg = word.startsWith('-');
    const body = neg ? word.slice(1) : word;
    if (word.startsWith('~') || word === 'or' || word === 'and' || word === '(' || word === ')') return { error: 'OR searches are not supported. Every term has to match.' };
    const rating = /^rating:(.+)$/.exec(body);
    if (rating) {
      const list = rating[1].split(',').map((v) => RATINGS[v]);
      if (list.some((v) => !v)) return { error: `"${word}" is not a rating. Use rating:g, rating:s, rating:q or rating:e.` };
      metas.push(`${neg ? '-' : ''}rating:${[...new Set(list)].sort().join(',')}`);
      continue;
    }
    if (body.startsWith('is:')) {
      if (body !== 'is:sfw' && body !== 'is:nsfw') return { error: 'Only is:sfw and is:nsfw can be used.' };
      metas.push(word);
      continue;
    }
    if (METATAGS.test(body)) return { error: `"${word}" cannot be used. Besides tags, only rating: and is:sfw / is:nsfw work.` };
    const tag = cleanTag(body);
    if (!tag || tag.startsWith('adv:')) return { error: `"${word}" is not a usable tag.` };
    if (isBlockedName(tag)) return { error: 'Tags with "commentary" in the name cannot be in a badge.' };
    (neg ? nots : tags).push(tag);
  }
  if (!tags.length) return { error: 'The search needs at least one tag.' };
  if (tags.length + nots.length + metas.length < 2) return { error: 'An advanced badge needs at least 2 terms. A single tag already has its own badge.' };
  if (tags.some((t) => nots.includes(t))) return { error: 'The same tag is both asked for and left out.' };
  tags.sort();
  nots.sort();
  metas.sort();
  return { tags, nots, metas, terms: [...tags, ...nots.map((t) => '-' + t), ...metas].join(' ') };
}

/** What Danbooru is asked (`search`) and what is left to check here (`needTags`, `notTags`). `sizes` = Map tag -> number of posts. */
export function searchPlan(query, sizes) {
  const rare = [...query.tags].sort((a, b) => (sizes.get(a) || 0) - (sizes.get(b) || 0) || a.localeCompare(b));
  const sent = rare.slice(0, ADV.queryTags);
  let notTags = query.nots;
  if (sent.length < ADV.queryTags && notTags.length) {
    sent.push('-' + notTags[0]);
    notTags = notTags.slice(1);
  }
  return { search: [...sent, ...query.metas].join(' '), needTags: rare.slice(ADV.queryTags), notTags };
}

/** The check of one post for the terms Danbooru was not asked, or null when there is nothing left to check. */
export function postFilter(row) {
  const need = String(row.need_tags || '').split(' ').filter(Boolean);
  const not = String(row.not_tags || '').split(' ').filter(Boolean);
  if (!need.length && !not.length) return null;
  return (post) => {
    const have = new Set(String((post && post.tag_string) || '').split(' '));
    return need.every((t) => have.has(t)) && !not.some((t) => have.has(t));
  };
}

/** Half of the lowest minimum among the tags, and a quarter of it for an honorary badge. `tags` = [{ category, total }]. */
export function advNeed(rules, tags) {
  let low = Infinity;
  for (const t of tags) {
    const n = needFor(rules, t.category, t.total);
    low = Math.min(low, n === null ? rules[t.category].min : n);
  }
  return { need: Math.max(1, Math.ceil(low / 2)), honorary: Math.max(1, Math.ceil(low / 4)) };
}

export const advRules = (row, site = SITE_DEFAULTS) => ({ advanced: { min: row.need, honorary: row.hon_need, pct: 0, plus: false }, site });

/** The posts one person has in a counted list ([id, posts, ...], sorted by id). */
export function countIn(list, id) {
  let lo = 0;
  let hi = list.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = list[2 * mid];
    if (v === id) return list[2 * mid + 1];
    if (v < id) lo = mid + 1; else hi = mid - 1;
  }
  return 0;
}

/** What one person earns of a counted search: { count, total, rank, uploaders, tier, honorary } (tier null = nothing). */
export function gradeIn(row, list, hist, total, userId, site = SITE_DEFAULTS) {
  const count = countIn(list, userId);
  const uploaders = list.length / 2;
  const rank = count ? rankFromHist(hist, count) : null;
  const j = count ? judge(advRules(row, site), 'advanced', { count, total, rank, uploaders, uploadersMax: uploaders, outside: false }) : { tier: null, honorary: false };
  return { count, total, rank, uploaders, tier: j.tier, honorary: !!j.honorary };
}

export const advRow = (env, key) => env.PROFILES_DB.prepare('SELECT * FROM adv_badges WHERE key = ?').bind(key).first();

// ---------------------------------------------------------------- reading Danbooru

async function readDanbooru(env, path) {
  try {
    const res = await danbooruGet(env, path);
    if (!res.ok) { try { await res.body?.cancel(); } catch (e) { /* ignore */ } return null; }
    return await res.json();
  } catch (e) {
    return null;
  }
}

/**
 * Everything about a search that needs Danbooru (2 requests): the tags (which must exist under these names), the minimum and the size.
 * `emoji` is looked up in the same request: it must not be the name of a tag. Returns { plan, need, honorary, total, tags } or { response }.
 */
async function studyQuery(env, query, emoji) {
  const names = [...new Set([...query.tags, ...query.nots, ...(emoji ? [emoji] : [])])];
  const rows = await readDanbooru(env, `/tags.json?search%5Bname_comma%5D=${encodeURIComponent(names.join(','))}&only=name,category,post_count&limit=50`);
  if (!Array.isArray(rows)) return { response: fail(503, 'cannot_check', 'Danbooru could not be asked right now. Try again in a little while.') };
  const found = new Map(rows.filter((r) => r && Number(r.post_count) > 0).map((r) => [String(r.name), r]));
  const missing = [...query.tags, ...query.nots].find((t) => !found.has(t));
  if (missing) return { response: fail(422, 'no_tag', `"${missing}" is not a tag with posts on Danbooru. Use the tag's current name, not an alias.`) };
  if (emoji && found.has(emoji)) return { response: fail(409, 'name_is_tag', `"${emoji}" is a tag on Danbooru. Choose another emoji name.`) };
  const tags = query.tags.map((name) => {
    const r = found.get(name);
    return { name, category: Object.keys(CATEGORY_IDS).find((k) => CATEGORY_IDS[k] === Number(r.category)) || 'general', total: Number(r.post_count) };
  });
  const plan = searchPlan(query, new Map(tags.map((t) => [t.name, t.total])));
  const { need, honorary } = advNeed(await getRules(env), tags);
  const count = await readDanbooru(env, `/counts/posts.json?tags=${encodeURIComponent(plan.search)}`);
  const total = count && count.counts ? count.counts.posts : count && count.posts;
  if (!Number.isSafeInteger(total)) return { response: fail(503, 'cannot_check', 'Danbooru could not count this search right now. Try again in a little while.') };
  if (total > ADV.searchMax) return { response: fail(422, 'too_broad', `This search is too broad: its two rarest tags share ${total.toLocaleString('en-US')} posts (the limit is ${ADV.searchMax.toLocaleString('en-US')}).`) };
  if (total < honorary) return { response: fail(422, 'too_small', `Only ${total.toLocaleString('en-US')} posts can match, fewer than the ${honorary.toLocaleString('en-US')} uploads anybody would need.`) };
  return { plan, need, honorary, total, tags };
}

const verifiedOnly = (auth) => (auth.verified ? null : fail(403, 'verification_required', 'Advanced badges need a verified account (a passkey).'));

async function sameSearch(env, terms) {
  return env.PROFILES_DB.prepare("SELECT key, name FROM adv_badges WHERE terms = ? AND state != 'rejected'").bind(terms).first();
}

/** "Check eligibility": what the search needs, so the script can count the person's own posts against it. Nothing is saved. */
export async function previewAdv(env, auth, body) {
  const no = verifiedOnly(auth);
  if (no) return no;
  const query = parseQuery(body.query);
  if (query.error) return fail(422, 'bad_query', query.error);
  const limit = await rateLimit(env.KEYS_DB, `advpreview:uid:${auth.userId}`, 40, 3600);
  if (!limit.ok) return tooMany(limit.retryAfter);
  const exists = await sameSearch(env, query.terms);
  const study = await studyQuery(env, query);
  if (study.response) return study.response;
  return json({ ok: true, terms: query.terms, need: study.need, honorary: study.honorary, posts: study.total, exists: exists ? { key: exists.key, name: exists.name } : null });
}

/** Asks for a new advanced badge. `count` = the asker's own matching posts as their script found them; the scan checks them. */
export async function createAdv(env, auth, body, nameHint) {
  const no = verifiedOnly(auth);
  if (no) return no;
  const query = parseQuery(body.query);
  if (query.error) return fail(422, 'bad_query', query.error);
  const name = cleanText(body.name, LIMITS.maxName);
  const icon = String(body.icon == null ? '' : body.icon).trim();
  const flavor = cleanText(body.flavor, LIMITS.maxFlavor) || '';
  const emoji = String(body.emoji || '').trim().toLowerCase().replace(/^:|:$/g, '');
  if (!name) return fail(422, 'bad_naming', 'Give the badge a name.');
  if (!IMAGE_RE.test(icon)) return fail(422, 'bad_naming', 'The icon must be an https image link on donmai.us.');
  if (!EMOJI_NAME.test(emoji)) return fail(422, 'bad_emoji', 'The emoji name is 3 to 32 letters, numbers or _ (not only numbers).');
  const count = body.count;
  if (!Number.isSafeInteger(count) || count < 1) return fail(422, 'bad_count', 'Check your eligibility first.');

  for (const [key, max] of [[`advnew:uid:${auth.userId}`, 8], [`advnew:ip:${auth.ip}`, 16]]) {
    const limit = await rateLimit(env.KEYS_DB, key, max, 86400);
    if (!limit.ok) return tooMany(limit.retryAfter);
  }
  const db = env.PROFILES_DB;
  const mine = (await db.prepare("SELECT COUNT(*) AS n FROM adv_badges WHERE created_by = ? AND state != 'rejected'").bind(auth.userId).first()).n;
  if (mine >= ADV.perPerson) return fail(409, 'adv_limit', `You can make at most ${ADV.perPerson} advanced badges.`);
  const exists = await sameSearch(env, query.terms);
  if (exists) return fail(409, 'exists', `"${exists.name}" already is the badge for this search.`, { key: exists.key });
  if ((await db.prepare("SELECT 1 AS x FROM adv_badges WHERE emoji = ? AND state != 'rejected'").bind(emoji).first())
    || (await db.prepare('SELECT 1 AS x FROM emojis WHERE name = ?').bind(emoji).first())
    || (await db.prepare('SELECT 1 AS x FROM tag_badges WHERE tag = ?').bind(emoji).first())) return fail(409, 'name_taken', 'This emoji name is already used. Choose another.');

  const study = await studyQuery(env, query, emoji);
  if (study.response) return study.response;
  if (count < study.honorary) return fail(422, 'not_eligible', `You need at least ${study.honorary.toLocaleString('en-US')} matching uploads for this badge.`);
  if (count > study.total) return fail(422, 'bad_count', 'That is more uploads than the search has posts.');

  const t = now();
  const who = cleanName(nameHint) || null;
  const ins = await db.prepare(
    `INSERT INTO adv_badges (terms, emoji, search, need_tags, not_tags, need, hon_need, state, total, created_by, created_by_name, name, icon, flavor, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'counting', NULL, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(query.terms, emoji, study.plan.search, study.plan.needTags.join(' '), study.plan.notTags.join(' '), study.need, study.honorary, auth.userId, who, name, icon, flavor, t, t).run();
  const key = 'adv:' + ins.meta.last_row_id;
  await db.batch([
    db.prepare('UPDATE adv_badges SET key = ? WHERE id = ?').bind(key, ins.meta.last_row_id),
    db.prepare("INSERT OR REPLACE INTO tag_badges (tag, category, name, icon, flavor, named_by, named_by_name, created_at, updated_at) VALUES (?, 'advanced', ?, ?, ?, ?, ?, ?, ?)").bind(key, name, icon, flavor, auth.userId, who, t, t),
    db.prepare("INSERT OR REPLACE INTO tag_census (tag, category, state, requested_by, requested_at, updated_at, approval, total) VALUES (?, 'advanced', 'queued', ?, ?, ?, 'approved', ?)").bind(key, auth.userId, t, t, study.total),
    // somebody is waiting for this count: the scan takes it before the rest of the queue
    db.prepare("INSERT OR REPLACE INTO census_waiters (tag, user_id, user_name, category, count, total, at) VALUES (?, ?, ?, 'advanced', ?, ?, ?)").bind(key, auth.userId, who, count, study.total, t),
  ]);
  forgetEmojiList(env);
  return json({ ok: true, badge: advView(await advRow(env, key)) });
}

function advView(r) {
  return {
    key: r.key,
    terms: r.terms,
    emoji: r.emoji,
    name: r.name,
    icon: r.icon,
    flavor: r.flavor || '',
    need: r.need,
    honorary: r.hon_need,
    state: r.state, // counting | counted (the badges are being given out) | live | rejected
    note: r.note || null,
    total: r.total ?? null,
    created_by: r.created_by,
    created_by_name: r.created_by_name || null,
    ...(r.holders === undefined ? {} : { holders: r.holders }),
    ...(r.read === undefined || r.state !== 'counting' ? {} : { read: r.read || 0, to_read: r.to_read ?? null }),
  };
}

const LIST_SQL = `SELECT a.*, b.name AS b_name, b.icon AS b_icon, b.flavor AS b_flavor, c.scanned AS read, c.total AS to_read,
    (SELECT COUNT(*) FROM tag_holders h WHERE h.tag = a.key) AS holders
  FROM adv_badges a LEFT JOIN tag_badges b ON b.tag = a.key LEFT JOIN tag_census c ON c.tag = a.key`;
// a badge request changes the name, icon and flavor text on tag_badges, so those win
const listed = (r) => advView({ ...r, name: r.b_name || r.name, icon: r.b_icon || r.icon, flavor: r.b_flavor ?? r.flavor });

export async function publicAdvList(env) {
  const rows = await env.PROFILES_DB.prepare(
    `${LIST_SQL} WHERE a.state != 'rejected' AND NOT EXISTS (SELECT 1 FROM tag_exclusions e WHERE e.tag = a.key) ORDER BY a.name COLLATE NOCASE LIMIT ${ADV.listLimit}`
  ).all();
  return json({ ok: true, max: ADV.perPerson, max_terms: ADV.maxTerms, badges: rows.results.map(listed) });
}

export async function mineAdv(env, auth) {
  const rows = await env.PROFILES_DB.prepare(`${LIST_SQL} WHERE a.created_by = ? ORDER BY a.id DESC LIMIT 50`).bind(auth.userId).all();
  return json({ ok: true, max: ADV.perPerson, badges: rows.results.map(listed) });
}

/** Removes an advanced badge and everything that belongs to it. */
export async function removeAdv(env, key) {
  const db = env.PROFILES_DB;
  await db.batch([
    db.prepare('DELETE FROM bur_votes WHERE request_id IN (SELECT id FROM bur_requests WHERE tag = ?)').bind(key),
    ...['bur_requests', 'tag_holders', 'tag_badges', 'tag_exclusions', 'tag_census', 'census_waiters', 'scan_candidates'].map((t) => db.prepare(`DELETE FROM ${t} WHERE tag = ?`).bind(key)),
    db.prepare('DELETE FROM adv_badges WHERE key = ?').bind(key),
  ]);
  forgetEmojiList(env);
}

/** The maker may take an advanced badge back as long as nobody else holds it. */
export async function deleteAdv(env, auth, body) {
  const no = verifiedOnly(auth);
  if (no) return no;
  const row = await advRow(env, String(body.key || ''));
  if (!row || row.created_by !== auth.userId) return fail(404, 'not_found', 'That badge is not one of yours.');
  if (await env.PROFILES_DB.prepare('SELECT 1 AS x FROM tag_holders WHERE tag = ? AND user_id != ?').bind(row.key, auth.userId).first()) {
    return fail(409, 'held', 'Other people hold this badge, so it stays. A badge request can take it out.');
  }
  await removeAdv(env, row.key);
  return json({ ok: true });
}

const HOLDER_UPSERT = `INSERT INTO tag_holders (user_id, tag, count, total, rank, uploaders, tier, honorary, scanned_by, created_at, updated_at)
  SELECT json_extract(value, '$.user_id'), ?, json_extract(value, '$.count'), json_extract(value, '$.total'), json_extract(value, '$.rank'),
         json_extract(value, '$.uploaders'), json_extract(value, '$.tier'), json_extract(value, '$.honorary'), 0, ?, ? FROM json_each(?) WHERE true
  ON CONFLICT (user_id, tag) DO UPDATE SET count = excluded.count, total = excluded.total, rank = excluded.rank, uploaders = excluded.uploaders,
    tier = excluded.tier, honorary = excluded.honorary, updated_at = excluded.updated_at`;

const holderRow = (userId, g) => ({ user_id: userId, count: g.count, total: g.total, rank: g.rank, uploaders: g.uploaders, tier: g.tier, honorary: g.honorary ? 1 : 0 });

/**
 * "Check me" on one badge: the asker is judged from the stored count (no Danbooru requests). Also for somebody who registered after the
 * badge was counted, and it undoes an earlier "remove".
 */
export async function checkAdv(env, auth, body) {
  const no = verifiedOnly(auth);
  if (no) return no;
  const limit = await rateLimit(env.KEYS_DB, `advcheck:uid:${auth.userId}`, 60, 3600);
  if (!limit.ok) return tooMany(limit.retryAfter);
  const db = env.PROFILES_DB;
  const row = await advRow(env, String(body.key || ''));
  if (!row || row.state === 'rejected' || (await db.prepare('SELECT 1 AS x FROM tag_exclusions WHERE tag = ?').bind(row.key).first())) return fail(404, 'no_badge', 'There is no such badge.');
  const cen = await db.prepare('SELECT state, counts, hist, snap_posts FROM tag_census WHERE tag = ?').bind(row.key).first();
  const list = cen && cen.state === 'done' ? decodeCounts(cen.counts) : null;
  if (!list || row.state !== 'live') return fail(409, 'counting', 'The bot is counting this badge right now. Try again later.');
  let hist = [];
  try { hist = JSON.parse(cen.hist || '[]'); } catch (e) { hist = []; }
  const g = gradeIn(row, list, hist, cen.snap_posts || 0, auth.userId, await getSiteRules(env));
  await db.prepare('DELETE FROM scan_candidates WHERE user_id = ? AND tag = ?').bind(auth.userId, row.key).run();
  if (g.tier) {
    const have = await db.prepare('SELECT COUNT(*) AS n, SUM(tag = ?) AS mine FROM tag_holders WHERE user_id = ?').bind(row.key, auth.userId).first();
    if (!have.mine && have.n >= BUR.maxHoldings) return fail(422, 'too_many', `One person can hold at most ${BUR.maxHoldings} tag badges.`);
    const t = now();
    await db.prepare(HOLDER_UPSERT).bind(row.key, t, t, JSON.stringify([holderRow(auth.userId, g)])).run();
  } else {
    await db.prepare('DELETE FROM tag_holders WHERE user_id = ? AND tag = ?').bind(auth.userId, row.key).run();
  }
  return json({ ok: true, key: row.key, count: g.count, total: g.total, rank: g.rank, uploaders: g.uploaders, tier: g.tier, honorary: g.honorary, need: row.need, honorary_need: row.hon_need });
}

/** Somebody removed an advanced badge of theirs: the next count does not give it back. */
export async function noteAdvReleased(env, userId, key) {
  await env.PROFILES_DB.prepare(
    `INSERT INTO scan_candidates (user_id, tag, category, count, tier, added, scanned_at) VALUES (?, ?, 'advanced', 0, 'honorary', 1, ?)
     ON CONFLICT (user_id, tag) DO UPDATE SET added = 1`
  ).bind(userId, key, now()).run();
}

/**
 * Gives one freshly counted badge (state 'counted') to everybody registered who earns it, and takes it from those who no longer do. The
 * first time, a badge whose maker turns out not to have enough posts is rejected. Resolves to the key, or null when nothing was waiting.
 */
export async function settleAdv(env) {
  const db = env.PROFILES_DB;
  const row = await db.prepare("SELECT * FROM adv_badges WHERE state = 'counted' ORDER BY id LIMIT 1").first();
  if (!row) return null;
  const cen = await db.prepare('SELECT counts, hist, snap_posts FROM tag_census WHERE tag = ?').bind(row.key).first();
  const list = cen ? decodeCounts(cen.counts) : null;
  const t = now();
  if (!list) { // the count is gone (an admin removed it): it is counted again
    await db.batch([
      db.prepare("UPDATE adv_badges SET state = 'counting', updated_at = ? WHERE key = ?").bind(t, row.key),
      db.prepare("INSERT OR IGNORE INTO tag_census (tag, category, state, requested_by, requested_at, updated_at, approval) VALUES (?, 'advanced', 'queued', ?, ?, ?, 'approved')").bind(row.key, row.created_by, t, t),
    ]);
    return row.key;
  }
  let hist = [];
  try { hist = JSON.parse(cen.hist || '[]'); } catch (e) { hist = []; }
  const total = cen.snap_posts || 0;
  const site = await getSiteRules(env);
  // the first time only: did the maker have what they said?
  if (row.total === null) {
    const g = gradeIn(row, list, hist, total, row.created_by, site);
    if (!(g.count >= row.need || (g.count >= row.hon_need && overHonoraryShare(g.count, total, site.honorary_pct)))) {
      const note = `The scan found ${g.count.toLocaleString('en-US')} of your uploads among ${total.toLocaleString('en-US')} matching posts; the badge needs ${row.need.toLocaleString('en-US')} (or ${row.hon_need.toLocaleString('en-US')} with more than ${site.honorary_pct}% of them).`;
      await removeAdv(env, row.key);
      await db.prepare(
        `INSERT INTO adv_badges (id, key, terms, emoji, search, need_tags, not_tags, need, hon_need, state, note, total, created_by, created_by_name, name, icon, flavor, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'rejected', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(row.id, row.key, row.terms, row.emoji, row.search, row.need_tags, row.not_tags, row.need, row.hon_need, note, total, row.created_by, row.created_by_name, row.name, row.icon, row.flavor, row.created_at, t).run();
      return row.key;
    }
  }
  const passkeys = (await env.KEYS_DB.prepare('SELECT user_id FROM passkeys').all()).results;
  const profiles = (await db.prepare('SELECT user_id FROM profiles WHERE disabled = 0').all()).results;
  const held = new Set((await db.prepare('SELECT user_id FROM tag_holders WHERE tag = ?').bind(row.key).all()).results.map((r) => r.user_id));
  const removed = new Set((await db.prepare('SELECT user_id FROM scan_candidates WHERE tag = ? AND added = 1').bind(row.key).all()).results.map((r) => r.user_id));
  const people = new Set([row.created_by, ...passkeys.map((r) => r.user_id), ...profiles.map((r) => r.user_id), ...held]);
  const give = [];
  const take = [];
  for (const id of people) {
    if (removed.has(id)) continue;
    const g = gradeIn(row, list, hist, total, id, site);
    if (g.tier) give.push(holderRow(id, g));
    else if (held.has(id)) take.push(id);
  }
  if (give.length) {
    const ids = JSON.stringify(give.filter((h) => !held.has(h.user_id)).map((h) => h.user_id));
    const full = new Set((await db.prepare('SELECT user_id FROM tag_holders WHERE user_id IN (SELECT value FROM json_each(?)) GROUP BY user_id HAVING COUNT(*) >= ?').bind(ids, BUR.maxHoldings).all()).results.map((r) => r.user_id));
    await db.prepare(HOLDER_UPSERT).bind(row.key, t, t, JSON.stringify(give.filter((h) => !full.has(h.user_id)))).run();
  }
  if (take.length) await db.prepare('DELETE FROM tag_holders WHERE tag = ? AND user_id IN (SELECT value FROM json_each(?))').bind(row.key, JSON.stringify(take)).run();
  await db.batch([
    db.prepare("UPDATE adv_badges SET state = 'live', total = ?, updated_at = ? WHERE key = ?").bind(total, t, row.key),
    db.prepare('DELETE FROM census_waiters WHERE tag = ?').bind(row.key),
  ]);
  return row.key;
}
