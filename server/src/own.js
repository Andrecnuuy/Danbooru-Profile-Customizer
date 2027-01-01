// Saving a user's own profile (shared by the userscript API and the member page on /database).

import { canMediaFor } from './grants.js';
import { levelFor } from './auth.js';
import { publicView, saveProfile, getProfileRow, isTemp } from './store.js';
import { assetIdsOf, parseCdnUrl, parseSource, parseStored, validateProfile } from './validate.js';
import { namePictures } from './namestyle.js';
import { danbooruGet } from './danbooru.js';
import { getAssets } from './assets.js';
import { activeLimit, limitedResponse } from './social.js';
import { cancelSuggestionsFor, FIELDS } from './suggest.js';
import { fail, json, rateLimit, tooMany } from './util.js';

/**
 * What others put on the profile of somebody who registered afterwards (a temporary or community profile), offered to them until their first own save.
 * Only the look (what a suggestion can change), without what their level does not allow (listed in left_out). Null when there is nothing to offer.
 */
export async function communityOffer(env, userId, row, canMedia) {
  if (!row || row.disabled || !(await isTemp(env, userId))) return null;
  const stored = publicView(env, row).profile;
  const profile = {};
  for (const f of FIELDS) {
    const v = stored[f];
    if (v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)) profile[f] = v;
  }
  const left_out = [];
  if (!canMedia) {
    for (const [key, label] of [['pfp', 'profile picture'], ['banner_left', 'left banner'], ['banner_right', 'right banner'], ['banner_top', 'top banner']]) {
      if (!profile[key] || !(/\.gif$/i.test(profile[key]) || profile[key + '_animated'] === true)) continue;
      for (const f of [key, key + '_src', key + '_animated']) delete profile[f];
      left_out.push(`animated ${label}`);
    }
    if (profile.bgm) { delete profile.bgm; delete profile.bgm_src; left_out.push('background music'); }
    if (profile.pfp_effect) { delete profile.pfp_effect; left_out.push('picture effect'); }
    if (namePictures(profile.name_css).some((p) => /\.gif$/i.test(p.url))) { delete profile.name_style; delete profile.name_css; left_out.push('name style (GIF)'); }
  }
  if (!Object.keys(profile).length) return null;
  const community = !!(await env.PROFILES_DB.prepare("SELECT 1 AS x FROM profile_suggestions WHERE target_id = ? AND status = 'applied' LIMIT 1").bind(userId).first());
  return { profile, community, updated_at: row.updated_at, left_out };
}

/**
 * `profile` is the complete new profile. `actor` is 'user' (verified) or 'unverified'. `adopt`: the person started from what others had put on
 * their profile, so its links count as their own. Returns a Response.
 */
export async function saveOwn(env, { userId, ip, profile, nameHint, actor, adopt }) {
  for (const [key, limit, window] of [[`write:uid:${userId}`, 30, 600], [`write:ip:${ip}`, 60, 600]]) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }

  // A pause after a report (1.9.0): a picture of theirs was missing or wrong in rating / tags, so editing waits until the admin's hours are over.
  const paused = await activeLimit(env, userId);
  if (paused) return limitedResponse(paused);

  const existing = await getProfileRow(env, userId);
  // A temporary profile (made by the admin for somebody who has not registered) is replaced by the person's first save: it is not theirs,
  // so it neither blocks them (even when disabled) nor lends them its old links, unless they chose to start from it. It stays in the history.
  const temp = existing ? await isTemp(env, userId) : false;
  if (existing && existing.disabled && !temp) {
    return fail(403, 'profile_disabled', 'This profile was disabled by the site admin.');
  }

  const level = await levelFor(env, userId, existing, { nameHint });
  const canMedia = canMediaFor(env, level.level);

  // Old links stay valid when untouched; new pictures must be linked to a post / asset, and an asset needs its tag record.
  const known = existing && (!temp || (adopt === true && !existing.disabled)) ? parseStored(existing.data) : null;
  const assets = await getAssets(env, [...assetIdsOf(profile), ...assetIdsOf(known)]);
  const result = validateProfile(profile, { canMedia, existing: known, assets });
  if (!result.ok) {
    return json({ ok: false, error: 'invalid_profile', message: result.errors[0], errors: result.errors, can_gif: canMedia, can_bgm: canMedia }, 422);
  }

  const refused = await refusedNamePost(env, result.profile.name_css, known && known.name_css);
  if (refused) return json({ ok: false, error: 'invalid_profile', message: refused, errors: [refused], can_gif: canMedia, can_bgm: canMedia }, 422);

  const saved = await saveProfile(env, { userId, profile: result.profile, level, actor, ip, existing, ...(temp ? { temp: false, disabled: false } : {}) });
  // Their first own profile: suggestions that were still being voted on are dropped.
  if (!existing || temp) await cancelSuggestionsFor(env, userId, 'The person saved their own profile.');
  const row = await getProfileRow(env, userId);
  return json({ ok: true, changed: saved.changed, ...publicView(env, row) });
}

/**
 * A post newly used as a picture next to a name must be that file and rated general or sensitive. Returns the problem, or null.
 * When Danbooru does not answer the server, the save goes through: the viewers' own blacklist and rating settings still apply.
 */
export async function refusedNamePost(env, css, before) {
  const had = new Set(namePictures(before).map((p) => p.url));
  for (const pic of namePictures(css)) {
    const src = parseSource(pic.src);
    if (src.type !== 'post' || had.has(pic.url)) continue;
    let post;
    try {
      const res = await danbooruGet(env, `/posts/${src.id}.json?only=id,rating,md5,is_banned`);
      if (res.status === 404) return `The picture next to the name: post #${src.id} does not exist.`;
      post = res.ok ? await res.json() : null;
    } catch {
      post = null;
    }
    if (!post) continue;
    if (post.is_banned) return `The picture next to the name: post #${src.id} is not available.`;
    if (post.rating !== 'g' && post.rating !== 's') return 'A picture next to the name must be rated general or sensitive.';
    if (post.md5 && post.md5 !== parseCdnUrl(pic.url, 'image').md5) return `The picture next to the name is not the file of post #${src.id}.`;
  }
  return null;
}
