// The public medal board (2.3.0): which medals exist, how many people reached each level, and (on request) who they are.
//
//  * Medals are public and nobody can ask for a change to them (only the admin edits them on the /database site), so the board only READS.
//  * The levels are worked out here with SQL from the same numbers the script uses (badge_data) and the same rules as Medals.earned in the
//    script: the value of the medal, and the level is how many of the level numbers the value reaches.
//  * Only people who have a customizer profile that is switched on are listed, and not the ones who ticked "hide my medals".
//    A person who sent their own numbers wins over the numbers a visitor read for them (like the profile page does).

import { defView, listDefs } from './badges.js';
import { STAT_SOURCES } from './medals_builtin.js';
import { askedPer, fail, json } from './util.js';

const PAGE = 50;
const MAX_OFFSET = 5000;
const ID_RE = /^[a-z][a-z0-9_]{1,31}$/;
const DATE_GLOB = "'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'";

/** The people of the board, one row per person: their numbers (own data first), their profile data. Everything below reads this. */
const PEOPLE = `
  SELECT b.user_id AS user_id, COALESCE(p.user_name, b.user_name) AS user_name, b.stats AS stats, b.extra AS extra, p.data AS pdata
  FROM badge_data b
  JOIN profiles p ON p.user_id = b.user_id AND p.disabled = 0
  WHERE (b.kind = 'own' OR (b.kind = 'temp' AND NOT EXISTS (SELECT 1 FROM badge_data o WHERE o.user_id = b.user_id AND o.kind = 'own')))
    AND COALESCE(json_extract(p.data, '$.hide_medals'), 0) NOT IN (1, 'true')`;

/** The numbers this site counts itself (the same as siteStats in visits.js). */
const COUNTED = {
  friend_count: '((SELECT COUNT(*) FROM friends f WHERE f.a_id = s.user_id) + (SELECT COUNT(*) FROM friends f WHERE f.b_id = s.user_id))',
  like_count: '(SELECT COUNT(*) FROM profile_likes l WHERE l.profile_id = s.user_id)',
  visit_count: 'COALESCE((SELECT c.visits FROM profile_counts c WHERE c.user_id = s.user_id), 0)',
};

/** The SQL that gives the number of a medal for one person (NULL = unknown). Only names that were checked go into the text. */
export function valueSql(def) {
  if (def.source === 'stat') {
    if (!STAT_SOURCES.includes(def.req) || !/^[a-z_]+$/.test(def.req)) return null;
    if (COUNTED[def.req]) return COUNTED[def.req];
    if (def.req === 'account_years') {
      return `CASE WHEN json_extract(s.stats, '$.joined') GLOB ${DATE_GLOB} THEN CAST(MAX(0, (julianday('now') - julianday(json_extract(s.stats, '$.joined'))) / 365.25) AS INTEGER) END`;
    }
    if (def.req === 'age_years') {
      const bd = "json_extract(s.pdata, '$.birthday')";
      return `CASE WHEN json_extract(s.pdata, '$.birthday_public') = 1 AND ${bd} GLOB ${DATE_GLOB} THEN `
        + `CAST(strftime('%Y', 'now') AS INTEGER) - CAST(substr(${bd}, 1, 4) AS INTEGER) - CASE WHEN strftime('%m-%d', 'now') < substr(${bd}, 6, 5) THEN 1 ELSE 0 END END`;
    }
    return `CASE WHEN json_type(s.stats, '$.${def.req}') IN ('integer', 'real') THEN json_extract(s.stats, '$.${def.req}') END`;
  }
  if (!ID_RE.test(def.id)) return null;
  return `CASE WHEN json_type(s.extra, '$.${def.id}') IN ('integer', 'real') THEN json_extract(s.extra, '$.${def.id}') END`;
}

function usable(def) {
  return def && def.enabled && Array.isArray(def.levels) && def.levels.length >= 1 && def.levels.length <= 4
    && def.levels.every((n) => Number.isSafeInteger(n) && n >= 1) && Array.isArray(def.icons) && def.icons.length >= 1 && valueSql(def);
}

/** The level of a value: how many of the numbers it reaches (1-4), 0 = none. Same as the script. */
export function levelOf(levels, value) {
  return Math.min(4, levels.filter((n) => value >= n).length);
}

/** GET /api/medals: every medal that is switched on, with how many people reached at least each of its levels. */
export async function publicMedals(env) {
  const defs = (await listDefs(env)).filter(usable);
  const cols = [];
  defs.forEach((d, i) => {
    const v = valueSql(d);
    d.levels.forEach((n, k) => cols.push(`SUM(CASE WHEN (${v}) >= ${Number(n)} THEN 1 ELSE 0 END) AS m${i}l${k}`));
  });
  let row = {};
  if (cols.length) row = (await env.PROFILES_DB.prepare(`SELECT ${cols.join(', ')} FROM (${PEOPLE}) s`).first()) || {};
  const medals = defs.map((d, i) => ({ ...d, reached: d.levels.map((n, k) => Number(row[`m${i}l${k}`]) || 0) }));
  return json({ ok: true, medals });
}

/** GET /api/medals/<id>/holders?offset=: the people who reached the first level, the best first. */
export async function publicMedalHolders(env, medalId, url) {
  const row = await env.PROFILES_DB.prepare('SELECT * FROM medal_defs WHERE id = ? AND enabled = 1').bind(medalId).first();
  const def = row ? defView(row) : null;
  if (!usable(def)) return fail(404, 'no_medal', 'There is no such medal.');
  const offset = Math.min(MAX_OFFSET, Math.max(0, Math.floor(Number(url.searchParams.get('offset'))) || 0));
  const per = askedPer(url.searchParams.get('per'), PAGE);
  const v = valueSql(def);
  const inner = `SELECT s.user_id AS id, s.user_name AS name, (${v}) AS v FROM (${PEOPLE}) s`;
  const first = Number(def.levels[0]);
  const total = Number((await env.PROFILES_DB.prepare(`SELECT COUNT(*) AS n FROM (${inner}) WHERE v >= ?`).bind(first).first()).n) || 0;
  const rows = await env.PROFILES_DB.prepare(`SELECT id, name, v FROM (${inner}) WHERE v >= ? ORDER BY v DESC, id LIMIT ? OFFSET ?`).bind(first, per, offset).all();
  const holders = rows.results.map((r) => ({ id: r.id, name: r.name || '', value: r.v, level: levelOf(def.levels, r.v) }));
  return json({ ok: true, medal: def.id, total, offset, limit: per, holders });
}
