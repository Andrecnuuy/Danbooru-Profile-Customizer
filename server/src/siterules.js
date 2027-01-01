// Numbers the owner can change on the admin site (/database, "Rules" tab) without touching any code (2.7.0): the cutoffs of the badge ranks,
// the scores and lengths of the votes, and a few limits. Only the numbers that differ from the defaults are stored (settings table, key
// "site_rules", JSON), so a number that was never changed keeps following the default.
// The per category tag badge numbers have their own, older setting (tagrules.js); the Rules tab shows both.

import { getSetting, setSetting } from './grants.js';
import { fail, json } from './util.js';

const DAY = 86400;

export const SITE_RULE_GROUPS = [
  {
    id: 'ranks',
    title: 'Badge ranks',
    note: 'The first three ranks stay top 1, top 3 and top 10. These are the numbers behind the 4th and 5th rank and the honorary badge. After changing one, press "Re-grade all badges" below so the badges people already hold follow it.',
    rules: [
      { key: 'rank4_pct', label: '4th rank: top this % of the uploaders of a tag', def: 1, min: 1, max: 49, decimals: 1 },
      { key: 'rank5_pct', label: '5th rank: top this % of the uploaders of a tag (more than the 4th)', def: 5, min: 2, max: 50, decimals: 1 },
      { key: 'honorary_pct', label: 'Honorary badge: more than this % of all posts of a tag', def: 33, min: 5, max: 95 },
    ],
  },
  {
    id: 'suggest',
    title: 'Profile update requests',
    note: 'Edits people suggest for somebody without the script. The score is checked when a vote ends, so a new score also counts for votes that are running. A new length only counts for votes started after saving.',
    rules: [
      { key: 'suggest_need', label: 'Score needed (upvotes minus downvotes)', def: 10, min: 1, max: 1000 },
      { key: 'suggest_days', label: 'A vote runs for this many days', def: 7, min: 1, max: 60 },
      { key: 'suggest_per_author', label: 'Open requests one person can have', def: 5, min: 1, max: 100 },
      { key: 'suggest_per_target', label: 'Open requests one profile can hold', def: 10, min: 1, max: 100 },
    ],
  },
  {
    id: 'badge_votes',
    title: 'Badge requests',
    note: 'Votes about tag badges. Running votes keep their end time; the take out, bring back and make a badge votes also keep the score they started with. The name and icon score is checked when the vote ends.',
    rules: [
      { key: 'rename_need', label: 'New name, icon or flavor text: score needed', def: 1, min: 1, max: 1000 },
      { key: 'rename_days', label: 'New name, icon or flavor text: days', def: 3, min: 1, max: 60 },
      { key: 'tie_days', label: 'A tie waits this many days for your pick', def: 1, min: 1, max: 60 },
      { key: 'exclude_need', label: 'Take a tag out, or bring a voted out tag back: score needed', def: 2, min: 1, max: 1000 },
      { key: 'exclude_days', label: 'Take a tag out, or bring a voted out tag back: days', def: 3, min: 1, max: 60 },
      { key: 'restore_need', label: 'Bring back a tag YOU took out: score needed', def: 10, min: 1, max: 1000 },
      { key: 'restore_days', label: 'Bring back a tag YOU took out: days', def: 7, min: 1, max: 60 },
      { key: 'big_from', label: 'General and meta tags with this many posts wait for approval', def: 20000, min: 1000, max: 10000000 },
      { key: 'badge_need', label: 'Make it a badge: score needed', def: 3, min: 1, max: 1000 },
      { key: 'badge_high_from', label: 'A tag counts as huge from this many posts', def: 100000, min: 1000, max: 100000000 },
      { key: 'badge_high_need', label: 'Make it a badge, huge tag: score needed', def: 10, min: 1, max: 1000 },
      { key: 'badge_days', label: 'Make it a badge: days', def: 7, min: 1, max: 60 },
    ],
  },
  {
    id: 'other',
    title: 'Other limits',
    note: '',
    rules: [{ key: 'emoji_per_person', label: 'Custom emojis one person can have', def: 5, min: 1, max: 100 }],
  },
];

const RULES = SITE_RULE_GROUPS.flatMap((g) => g.rules);
export const SITE_DEFAULTS = Object.freeze(Object.fromEntries(RULES.map((r) => [r.key, r.def])));

/** Is `n` a usable value for this rule? Whole numbers, except for the rules that allow a decimal. */
function fits(rule, n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < rule.min || n > rule.max) return false;
  const scale = 10 ** (rule.decimals || 0);
  return Math.abs(n * scale - Math.round(n * scale)) < 1e-9;
}

/** Every rule with a usable value: what is in `input`, else the default. */
export function cleanSiteRules(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = Object.fromEntries(RULES.map((r) => [r.key, fits(r, src[r.key]) ? src[r.key] : r.def]));
  if (out.rank5_pct <= out.rank4_pct) {
    out.rank4_pct = SITE_DEFAULTS.rank4_pct;
    out.rank5_pct = SITE_DEFAULTS.rank5_pct;
  }
  return out;
}

export async function getSiteRules(env) {
  const raw = await getSetting(env, 'site_rules', '');
  if (!raw) return { ...SITE_DEFAULTS };
  try { return cleanSiteRules(JSON.parse(raw)); } catch (e) { return { ...SITE_DEFAULTS }; }
}

/** Saves the numbers in `input` (others stay as they are). Returns { rules } or { error } and then nothing is saved. */
export async function saveSiteRules(env, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'No numbers were sent.' };
  const next = await getSiteRules(env);
  for (const rule of RULES) {
    if (input[rule.key] === undefined) continue;
    if (!fits(rule, input[rule.key])) return { error: `"${rule.label}" must be a ${rule.decimals ? 'number (one decimal at most)' : 'whole number'} from ${rule.min} to ${rule.max}.` };
    next[rule.key] = input[rule.key];
  }
  if (next.rank5_pct <= next.rank4_pct) return { error: 'The 5th rank must take in more uploaders than the 4th: give it a bigger percentage.' };
  const changed = Object.fromEntries(RULES.filter((r) => next[r.key] !== r.def).map((r) => [r.key, next[r.key]]));
  await setSetting(env, 'site_rules', JSON.stringify(changed));
  return { rules: next };
}

/** What the script needs to know to word its texts and to judge tags the same way the server does. */
export function publicSiteRules(site) {
  return {
    ranks: { pct4: site.rank4_pct, pct5: site.rank5_pct },
    votes: {
      suggest_need: site.suggest_need, suggest_days: site.suggest_days,
      rename_need: site.rename_need, rename_days: site.rename_days, exclude_days: site.exclude_days,
    },
  };
}

export const days = (n) => n * DAY;

/** For the "Rules" tab of the /database site: every rule with its label, its limits, its default and the number in force. */
export async function adminSiteRules(env) {
  return json({ ok: true, groups: SITE_RULE_GROUPS, values: await getSiteRules(env) });
}

export async function adminSaveSiteRules(env, body) {
  const out = await saveSiteRules(env, body && body.values);
  return out.error ? fail(422, 'bad_rules', out.error) : json({ ok: true, groups: SITE_RULE_GROUPS, values: out.rules });
}
