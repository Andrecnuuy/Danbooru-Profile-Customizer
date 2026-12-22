// Saving a user's own profile (shared by the userscript API and the member page on /database).

import { canMediaFor } from './grants.js';
import { levelFor } from './auth.js';
import { publicView, saveProfile, getProfileRow, isTemp } from './store.js';
import { assetIdsOf, parseStored, validateProfile } from './validate.js';
import { getAssets } from './assets.js';
import { activeLimit, limitedResponse } from './social.js';
import { fail, json, rateLimit, tooMany } from './util.js';

/** `profile` is the complete new profile. `actor` is 'user' (verified) or 'unverified'. Returns a Response. */
export async function saveOwn(env, { userId, ip, profile, nameHint, actor }) {
  for (const [key, limit, window] of [[`write:uid:${userId}`, 30, 600], [`write:ip:${ip}`, 60, 600]]) {
    const r = await rateLimit(env.KEYS_DB, key, limit, window);
    if (!r.ok) return tooMany(r.retryAfter);
  }

  // A pause after a report (1.9.0): a picture of theirs was missing or wrong in rating / tags, so editing waits until the admin's hours are over.
  const paused = await activeLimit(env, userId);
  if (paused) return limitedResponse(paused);

  const existing = await getProfileRow(env, userId);
  // A temporary profile (made by the admin for somebody who has not registered) is replaced by the person's first save: it is not theirs,
  // so it neither blocks them (even when disabled) nor lends them its old links. Its text stays in the history.
  const temp = existing ? await isTemp(env, userId) : false;
  if (existing && existing.disabled && !temp) {
    return fail(403, 'profile_disabled', 'This profile was disabled by the site admin.');
  }

  const level = await levelFor(env, userId, existing, { nameHint });
  const canMedia = canMediaFor(env, level.level);

  // Old links stay valid when untouched; new pictures must be linked to a post / asset, and an asset needs its tag record.
  const known = existing && !temp ? parseStored(existing.data) : null;
  const assets = await getAssets(env, [...assetIdsOf(profile), ...assetIdsOf(known)]);
  const result = validateProfile(profile, { canMedia, existing: known, assets });
  if (!result.ok) {
    return json({ ok: false, error: 'invalid_profile', message: result.errors[0], errors: result.errors, can_gif: canMedia, can_bgm: canMedia }, 422);
  }

  const saved = await saveProfile(env, { userId, profile: result.profile, level, actor, ip, existing, ...(temp ? { temp: false, disabled: false } : {}) });
  const row = await getProfileRow(env, userId);
  return json({ ok: true, changed: saved.changed, ...publicView(env, row) });
}
