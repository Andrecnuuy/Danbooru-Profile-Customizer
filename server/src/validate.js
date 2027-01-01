// Profile validation. The server is the only trusted validator: the userscript's checks are just for friendly messages.

import { EDITOR_KEY_SHAPE } from './util.js';
import { namePictures, validateNameCss } from './namestyle.js';

export const LIMITS = {
  bio: 4000,
  caption: 300,
  maxEmbeds: 3,
  maxHighlights: 4,
  // Generic safety limits that apply to ANY data, including fields added by future script versions.
  maxBytes: 32768,
  maxDepth: 6,
  maxKeys: 200,
  maxString: 8000,
  maxArray: 100,
};

export const EMPTY_PROFILE = Object.freeze({
  bio: '',
  pfp: '',
  banner_left: '',
  banner_right: '',
  highlights: [],
  bgm: '',
});

const CDN_HOST = 'cdn.donmai.us';
const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif'];
const AUDIO_EXTS = ['mp4', 'webm'];
// /<variant>/<aa>/<bb>/<optional pretty prefix><32 hex md5>.<ext>
const PATH_RE = /^\/(original|sample|full|720x720|360x360|180x180)\/([0-9a-f]{2})\/([0-9a-f]{2})\/[^/]*?([0-9a-f]{32})\.([a-z0-9]+)$/i;

// !post #123, !asset #123, and the older "thumb #123" form: every way DText can show an image of a post/asset.
const EMBED_RE = /(?:!(?:post|asset)\b[^\n]{0,12}|\bthumb\s+)#\d+/gi;

export function countEmbeds(text) {
  return (String(text).match(EMBED_RE) || []).length;
}

// Since script 1.5.0 every picture is linked to the post or asset it comes from, so viewers can look up its tags and rating
// (their own blacklist and rating settings need them). It is stored next to the direct link as "post:123" or "asset:123".
const SOURCE_RE = /^(post|asset):([1-9]\d{0,11})$/;

export function parseSource(raw) {
  const m = SOURCE_RE.exec(String(raw ?? '').trim().toLowerCase());
  return m ? { type: m[1], id: Number(m[2]), text: `${m[1]}:${m[2]}` } : null;
}

const ASSET_EMBED_RE = /!asset\b[^\n]{0,12}#(\d{1,12})/gi;

/** Ids of the assets embedded in a bio with !asset #123. */
export function assetEmbedIds(text) {
  return [...new Set([...String(text || '').matchAll(ASSET_EMBED_RE)].map((m) => Number(m[1])).filter((n) => n > 0))];
}

const SOURCE_FIELDS = ['pfp', 'banner_left', 'banner_right', 'banner_top', 'bgm'];

/** Ids of the assets a profile refers to (picture sources and bio embeds): the server needs their records to validate it. */
export function assetIdsOf(profile) {
  const ids = new Set();
  if (!profile || typeof profile !== 'object') return [];
  for (const f of SOURCE_FIELDS) {
    const src = parseSource(profile[f + '_src']);
    if (src && src.type === 'asset') ids.add(src.id);
  }
  for (const id of assetEmbedIds(typeof profile.bio === 'string' ? profile.bio : '')) ids.add(id);
  for (const part of ['before', 'after']) {
    const src = parseSource(profile.name_css && profile.name_css[part] && profile.name_css[part]['image-src']);
    if (src && src.type === 'asset') ids.add(src.id);
  }
  return [...ids];
}

/**
 * Accepts only Danbooru CDN direct links. Returns { url, ext, md5 } or { error }.
 * `kind` is "image" (PFP / banners), "media" (BGM) or "any" (fields the server does not know about yet).
 */
export function parseCdnUrl(raw, kind) {
  const input = String(raw || '').trim();
  let u;
  try {
    u = new URL(input);
  } catch {
    return { error: 'is not a valid link' };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { error: 'must be an https link' };
  if (u.hostname.toLowerCase() !== CDN_HOST) return { error: `must be a Danbooru direct link (${CDN_HOST})` };
  if (u.username || u.password || (u.port && u.port !== '443' && u.port !== '80')) return { error: 'has an unsupported format' };
  let path;
  try {
    path = decodeURIComponent(u.pathname);
  } catch {
    return { error: 'has an unsupported format' };
  }
  const m = PATH_RE.exec(path);
  if (!m) return { error: 'must be a direct file link copied from Danbooru' };
  const [, variant, d1, d2, md5, extRaw] = m;
  const ext = extRaw.toLowerCase();
  const m5 = md5.toLowerCase();
  if (d1.toLowerCase() !== m5.slice(0, 2) || d2.toLowerCase() !== m5.slice(2, 4)) return { error: 'does not look like a Danbooru file link' };
  const allowed = kind === 'media' ? AUDIO_EXTS : kind === 'any' ? [...IMAGE_EXTS, ...AUDIO_EXTS] : IMAGE_EXTS;
  if (!allowed.includes(ext)) {
    if (kind === 'any') return { error: 'must point to an image, mp4 or webm file' };
    return { error: kind === 'media' ? 'must point to an mp4 or webm file' : `must point to an image (${IMAGE_EXTS.join(', ')})` };
  }
  // Rebuild the URL ourselves: https, no query, no fragment.
  return { url: `https://${CDN_HOST}${encodeURI(path)}`, ext, md5: m5, variant };
}

function cleanText(v, max, label, errors, { allowNewlines }) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') {
    errors.push(`${label} must be text.`);
    return '';
  }
  let s = v.replace(/\r\n?/g, '\n');
  // Drop control characters (keep tab, and newline when allowed).
  s = s.replace(allowNewlines ? /[\u0000-\u0008\u000B-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, '');
  s = s.trim();
  if (s.length > max) {
    errors.push(`${label} is too long (${s.length}/${max} characters).`);
    return s.slice(0, max);
  }
  return s;
}

const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const KNOWN = new Set([
  'bio', 'pfp', 'banner_left', 'banner_right', 'bgm', 'highlights',
  'pfp_animated', 'banner_left_animated', 'banner_right_animated', 'bio_embeds', 'banner_ratio', 'flag_count', 'share_flag_count', 'layout', 'stats_side',
  'pfp_src', 'banner_left_src', 'banner_right_src', 'bgm_src', 'name_style', 'name_css', 'hide_medals', 'hide_feedback', 'birthday', 'birthday_public', 'badge_order', 'pfp_outline', 'pfp_effect',
  'pfp_effect_color', 'pfp_shape', 'banner_top', 'banner_top_src', 'banner_top_animated', 'banner_top_ratio', 'banner_top_y',
]);
// Animated WebP / PNG / AVIF look like any other picture by their file name, so the script that saves the profile marks them
// (it asks Danbooru). They follow the same rule as GIFs.
const ANIMATED_FLAGS = [
  ['pfp_animated', 'pfp', 'The profile picture'],
  ['banner_left_animated', 'banner_left', 'The left banner'],
  ['banner_right_animated', 'banner_right', 'The right banner'],
  ['banner_top_animated', 'banner_top', 'The top banner'],
];
/**
 * A birthday as typed (day/month/year, or year-month-day): { iso: 'YYYY-MM-DD', y, m, d } or null when it is not a real date, lies in the future,
 * or is before 1900. (2.2.0)
 */
export function parseBirthday(raw, nowMs = Date.now()) {
  const s = String(raw == null ? '' : raw).trim();
  let y, m, d;
  let x = /^(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{4})$/.exec(s);
  if (x) { d = Number(x[1]); m = Number(x[2]); y = Number(x[3]); }
  else if ((x = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) { y = Number(x[1]); m = Number(x[2]); d = Number(x[3]); }
  else return null;
  if (y < 1900 || m < 1 || m > 12 || d < 1) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null; // 31/02 and the like
  if (dt.getTime() > nowMs + 14 * 3600 * 1000) return null; // (a day of slack for the time zones)
  const p2 = (n) => String(n).padStart(2, '0');
  return { iso: `${y}-${p2(m)}-${p2(d)}`, y, m, d };
}

export const EMBED_MODES = ['left', 'center', 'right', 'full', 'half'];
export const BANNER_RATIOS = ['1:4', '1:3', '1:2', '2:3', '1:1'];
export const LAYOUTS = ['steam', 'simple', 'discord']; // steam = a banner on each side (the default); simple = the profile in the left part; discord = one wide banner on top
export const TOP_BANNER_RATIOS = ['5:2', '3:1', '4:1', '6:1']; // width : height of the Discord layout's banner; 4:1 is the default and is not stored
export const PFP_SHAPES = ['circle', 'square', 'rounded']; // circle is the default and is not stored
export const STATS_SIDES = ['right', 'left'];
export const PFP_EFFECTS = ['glow', 'pulse', 'ring', 'sparkle'];
const WHOLE_URL_RE = /^https?:\/\/\S+$/i;

/**
 * The profile is a free-form JSON object that is replaced as a whole on every save.
 *
 * - Fields the server knows (bio, pfp, banners, bgm, highlights) get strict rules.
 * - Any other field is accepted as it is, so a new script version can store new things without a server change,
 *   but it still goes through generic safety rules: size and depth limits, sane key names, and
 *   "a value that is a link must be a Danbooru direct link" (GIF / video links are gated by level like everywhere else).
 *
 * @param {object} input
 * @param {{canMedia: boolean, existing?: object, assets?: Map, trustLinks?: boolean}} opts
 *   canMedia: whether this user may use GIFs and BGM.
 *   existing: the profile as it is stored now. Links that are unchanged stay valid even without a post/asset link ("old links live").
 *   assets: records (Map id -> row) of the assets the profile refers to, to check that an asset is tagged and the picture is its file.
 *   trustLinks: the admin may set any link; restoring an old version must not fail on its old links either.
 * @returns {{ok: true, profile: object} | {ok: false, errors: string[]}}
 */
export function validateProfile(input, { canMedia, existing = null, assets = null, trustLinks = false }) {
  const errors = [];
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['Profile data is missing.'] };
  }

  // The admin's editor key must never end up in a public profile (it is typed into the bio to unlock the editor, then removed).
  if (EDITOR_KEY_SHAPE.test(JSON.stringify(input))) {
    return { ok: false, errors: ['The text contains something that looks like an editor key. Remove it before saving.'] };
  }

  const ctx = { errors, canMedia, keys: 0 };
  const out = { ...EMPTY_PROFILE, highlights: [] };

  // ---- known fields ----
  out.bio = cleanText(input.bio, LIMITS.bio, 'The bio', errors, { allowNewlines: true });
  const embeds = countEmbeds(out.bio);
  if (embeds > LIMITS.maxEmbeds) errors.push(`The bio has ${embeds} image embeds (!post / !asset). The maximum is ${LIMITS.maxEmbeds}.`);

  // A picture is a direct link plus (new) the post or asset it comes from. See SOURCE_RE above.
  const prev = existing && typeof existing === 'object' ? existing : {};
  const sourceFor = (key, label, r) => {
    const srcKey = key + '_src';
    const givenRaw = input[srcKey];
    const hasGiven = givenRaw !== undefined && givenRaw !== null && String(givenRaw).trim() !== '';
    const src = hasGiven ? parseSource(givenRaw) : null;
    if (hasGiven && !src) {
      errors.push(`${label}: the post / asset link is not valid (use post #123 or asset #123).`);
      return null;
    }
    const prevUrl = typeof prev[key] === 'string' ? prev[key] : '';
    const prevParts = prevUrl ? parseCdnUrl(prevUrl, 'any') : null;
    const prevSrc = typeof prev[srcKey] === 'string' ? prev[srcKey] : '';
    const unchanged = !!(prevParts && !prevParts.error && (prevParts.url === r.url || prevUrl === r.url));
    if (src) {
      if (!trustLinks) {
        // The same post/asset with a different file is a stale link (an older script that only changed the picture).
        if (prevSrc === src.text && prevParts && !prevParts.error && prevParts.md5 !== r.md5) {
          errors.push(`${label} does not match the ${src.type} it is linked to any more. Link the new picture by its post or asset.`);
          return null;
        }
        if (src.type === 'asset') {
          const a = assets && assets.get(src.id);
          if (!a) {
            errors.push(`${label}: asset #${src.id} has not been tagged and rated yet. Open the asset page, press "Tag asset", save, then try again.`);
            return null;
          }
          if (a.md5 !== r.md5) {
            errors.push(`${label} is not the file of asset #${src.id}.`);
            return null;
          }
        }
      }
      return src.text;
    }
    if (unchanged) return prevSrc || null; // an old link that was not touched stays as it is
    if (!trustLinks) {
      errors.push(`${label} must be linked as a post or an asset now (post #123 or asset #123). Update the script to 1.5.0 or newer.`);
    }
    return null;
  };
  // Assets embedded in the bio need a tag/rating record too (unless the same embed was already in the stored bio).
  if (!trustLinks) {
    const had = new Set(assetEmbedIds(typeof prev.bio === 'string' ? prev.bio : ''));
    const missing = assetEmbedIds(out.bio).filter((id) => !had.has(id) && !(assets && assets.get(id)));
    if (missing.length) errors.push(`The bio embeds asset${missing.length > 1 ? 's' : ''} ${missing.map((id) => '#' + id).join(', ')} that ${missing.length > 1 ? 'have' : 'has'} not been tagged and rated yet. Open the asset page and press "Tag asset" first.`);
  }

  const imageField = (key, label) => {
    const raw = input[key];
    if (raw === undefined || raw === null || String(raw).trim() === '') return '';
    const r = parseCdnUrl(raw, 'image');
    if (r.error) {
      errors.push(`${label} ${r.error}.`);
      return '';
    }
    if (r.ext === 'gif' && !canMedia) {
      errors.push(`${label} is a GIF. GIFs are only available to Contributor level and above.`);
      return '';
    }
    const src = sourceFor(key, label, r);
    if (src) out[key + '_src'] = src;
    return r.url;
  };
  out.pfp = imageField('pfp', 'The profile picture');
  out.banner_left = imageField('banner_left', 'The left banner');
  out.banner_right = imageField('banner_right', 'The right banner');
  const top = imageField('banner_top', 'The top banner'); // only stored when there is one, so older profiles stay as they are
  if (top) out.banner_top = top;

  for (const [flag, field, label] of ANIMATED_FLAGS) {
    if (input[flag] !== true || !out[field]) continue;
    if (!canMedia) errors.push(`${label} is animated (animated WebP/PNG). Animated pictures are only available to Contributor level and above.`);
    else out[flag] = true;
  }

  // Layout choices of the page: anything unknown is dropped (the page falls back to its defaults).
  if (Array.isArray(input.bio_embeds)) {
    const modes = input.bio_embeds.slice(0, LIMITS.maxEmbeds).map((m) => (EMBED_MODES.includes(m) ? m : 'left'));
    if (modes.some((m) => m !== 'left')) out.bio_embeds = modes;
  }
  if (BANNER_RATIOS.includes(input.banner_ratio)) out.banner_ratio = input.banner_ratio;
  // Only the non-default choices are stored.
  if (input.layout === 'simple' || input.layout === 'discord') out.layout = input.layout;
  if (input.banner_top_ratio !== '4:1' && TOP_BANNER_RATIOS.includes(input.banner_top_ratio)) out.banner_top_ratio = input.banner_top_ratio;
  // Which part of the top banner's picture shows, from 0 (its top) to 100 (its bottom); the middle is the default.
  if (Number.isInteger(input.banner_top_y) && input.banner_top_y >= 0 && input.banner_top_y <= 100 && input.banner_top_y !== 50) out.banner_top_y = input.banner_top_y;
  if (input.stats_side === 'left') out.stats_side = 'left';

  // How the name looks (1.9.0): absent = "Default". The custom style is checked piece by piece (see namestyle.js), never stored as free CSS.
  if (input.name_style === 'gradient') out.name_style = 'gradient';
  else if (input.name_style === 'custom') {
    const r = validateNameCss(input.name_css);
    if (r.error) errors.push(r.error);
    else {
      out.name_style = 'custom';
      out.name_css = r.css;
      for (const pic of namePictures(r.css)) checkNamePicture(pic, { errors, canMedia, assets, trustLinks });
    }
  }

  // 2.5.0: the outline of the profile picture. Everybody can pick its colour; the effects are for Contributor and above.
  if (/^#[0-9a-f]{6}$/i.test(String(input.pfp_outline || ''))) out.pfp_outline = String(input.pfp_outline).toLowerCase();
  if (PFP_EFFECTS.includes(input.pfp_effect)) {
    if (!canMedia) errors.push('Picture outline effects are only available to Contributor level and above.');
    else out.pfp_effect = input.pfp_effect;
  }

  if (input.pfp_shape !== 'circle' && PFP_SHAPES.includes(input.pfp_shape)) out.pfp_shape = input.pfp_shape;
  // The colour of the effect on its own; without it the effect takes the outline's colour.
  if (/^#[0-9a-f]{6}$/i.test(String(input.pfp_effect_color || ''))) out.pfp_effect_color = String(input.pfp_effect_color).toLowerCase();

  // 2.1.0: the owner can keep the achievement medals and / or the feedback badges off their profile (stored only when switched on).
  if (input.hide_medals === true) out.hide_medals = true;
  if (input.hide_feedback === true) out.hide_feedback = true;

  // 2.2.2: the order the owner put their badges in. The badges stay grouped by type; this only says who comes first inside a group. A list holds the
  // medals' ids, the tags of the tag badges, the Danbooru ids of the feedback givers; badges that are not in a list follow in their usual order.
  if (input.badge_order !== undefined && input.badge_order !== null) {
    const o = input.badge_order;
    if (typeof o !== 'object' || Array.isArray(o)) {
      errors.push('badge_order must be an object with the lists medals, tags and feedback.');
    } else {
      const pick = (arr, ok, max, fix = (x) => x) => {
        const seen = new Set();
        const list = [];
        for (const x of Array.isArray(arr) ? arr.slice(0, max) : []) {
          if (!ok(x)) continue;
          const v = fix(x);
          if (!seen.has(v)) { seen.add(v); list.push(v); }
        }
        return list;
      };
      const order = {
        medals: pick(o.medals, (x) => typeof x === 'string' && KEY_RE.test(x), 100),
        tags: pick(o.tags, (x) => typeof x === 'string' && x.length >= 1 && x.length <= 120 && !/[\s,\u0000-\u001f]/.test(x), 200, (x) => x.toLowerCase()),
        feedback: pick(o.feedback, (x) => Number.isSafeInteger(x) && x > 0, 300),
      };
      for (const k of Object.keys(order)) if (!order[k].length) delete order[k];
      if (Object.keys(order).length) out.badge_order = order;
    }
  }

  // 2.2.0: the birthday is only ever stored while the owner made it public (the script keeps a private one in their own browser), as YYYY-MM-DD.
  if (input.birthday_public === true && input.birthday !== undefined && input.birthday !== null && String(input.birthday).trim() !== '') {
    const b = parseBirthday(input.birthday);
    if (!b) errors.push('The birthday must be a real date written as day/month/year (like 24/03/2001).');
    else {
      out.birthday = b.iso;
      out.birthday_public = true;
    }
  }

  // The flag count is only stored while the owner chose to share it (a plain number, shown without a link).
  if (input.share_flag_count === true && Number.isInteger(input.flag_count) && input.flag_count >= 0 && input.flag_count <= 100000000) {
    out.share_flag_count = true;
    out.flag_count = input.flag_count;
  }

  if (input.bgm !== undefined && input.bgm !== null && String(input.bgm).trim() !== '') {
    const r = parseCdnUrl(input.bgm, 'media');
    if (r.error) errors.push(`The background music ${r.error}.`);
    else if (!canMedia) errors.push('Background music is only available to Contributor level and above.');
    else {
      out.bgm = r.url;
      const src = sourceFor('bgm', 'The background music', r);
      if (src) out.bgm_src = src;
    }
  }

  if (input.highlights !== undefined && input.highlights !== null) {
    if (!Array.isArray(input.highlights)) {
      errors.push('Highlights must be a list.');
    } else {
      const items = input.highlights.filter((h) => h && typeof h === 'object' && !Array.isArray(h) && String(h.post_id ?? '').trim() !== '');
      if (items.length > LIMITS.maxHighlights) errors.push(`You can highlight at most ${LIMITS.maxHighlights} posts.`);
      items.slice(0, LIMITS.maxHighlights).forEach((h, i) => {
        const label = `Highlight ${i + 1}`;
        const idStr = String(h.post_id).trim().replace(/^#/, '');
        if (!/^\d{1,10}$/.test(idStr) || Number(idStr) < 1) {
          errors.push(`${label}: the post ID must be a number.`);
          return;
        }
        const text = cleanText(h.text, LIMITS.caption, `${label} description`, errors, { allowNewlines: false });
        if (countEmbeds(text) > 0) errors.push(`${label}: the description cannot contain image embeds (!post / !asset).`);
        const item = { post_id: Number(idStr), text };
        // Extra properties on a highlight (future features) are kept, with the generic rules.
        for (const k of Object.keys(h)) {
          if (k === 'post_id' || k === 'text') continue;
          if (!checkKey(k, `${label}.${k}`, ctx)) continue;
          item[k] = scanValue(h[k], `${label}.${k}`, ctx, 3);
        }
        out.highlights.push(item);
      });
    }
  }

  // ---- everything else: accepted as is, with the generic rules ----
  for (const key of Object.keys(input)) {
    if (KNOWN.has(key)) continue;
    if (!checkKey(key, key, ctx)) continue;
    out[key] = scanValue(input[key], key, ctx, 1);
  }

  if (!errors.length && JSON.stringify(out).length > LIMITS.maxBytes) {
    errors.push(`The profile data is too large (limit ${Math.round(LIMITS.maxBytes / 1024)} KB).`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, profile: out };
}

/** A picture next to the name: a GIF follows the level rule, and an asset needs its record, with a general or sensitive rating. */
function checkNamePicture(pic, { errors, canMedia, assets, trustLinks }) {
  const file = parseCdnUrl(pic.url, 'image');
  const src = parseSource(pic.src);
  if (file.ext === 'gif' && !canMedia) errors.push('GIFs next to the name are only available to Contributor level and above.');
  if (trustLinks || src.type !== 'asset') return;
  const a = assets && assets.get(src.id);
  if (!a) errors.push(`The picture next to the name: asset #${src.id} has not been tagged and rated yet. Open the asset page, press "Tag asset", save, then try again.`);
  else if (a.md5 !== file.md5) errors.push(`The picture next to the name is not the file of asset #${src.id}.`);
  else if (a.rating !== 'g' && a.rating !== 's') errors.push('A picture next to the name must be rated general or sensitive.');
}

function checkKey(key, path, ctx) {
  if (++ctx.keys > LIMITS.maxKeys) {
    if (ctx.keys === LIMITS.maxKeys + 1) ctx.errors.push('The profile data has too many fields.');
    return false;
  }
  if (BAD_KEYS.has(key) || !KEY_RE.test(key)) {
    ctx.errors.push(`"${path}" is not an allowed field name (letters, numbers, _ and - only, up to 64 characters).`);
    return false;
  }
  return true;
}

/** Generic rules for values the server has no specific rule for. Returns a cleaned copy. */
function scanValue(v, path, ctx, depth) {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) {
      ctx.errors.push(`"${path}" is not a valid number.`);
      return 0;
    }
    return v;
  }
  if (typeof v === 'string') {
    if (v.length > LIMITS.maxString) {
      ctx.errors.push(`"${path}" is too long (${v.length}/${LIMITS.maxString} characters).`);
      return '';
    }
    const s = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
    const t = s.trim();
    // A value that is only a link must be a Danbooru direct link. Links inside longer text are left alone.
    if (WHOLE_URL_RE.test(t)) {
      const r = parseCdnUrl(t, 'any');
      if (r.error) {
        ctx.errors.push(`"${path}" ${r.error}.`);
        return '';
      }
      if ((r.ext === 'gif' || AUDIO_EXTS.includes(r.ext)) && !ctx.canMedia) {
        ctx.errors.push(`"${path}" is a ${r.ext === 'gif' ? 'GIF' : 'video/audio'} link. Those are only available to Contributor level and above.`);
        return '';
      }
      return r.url;
    }
    return s;
  }
  if (Array.isArray(v)) {
    if (depth > LIMITS.maxDepth) {
      ctx.errors.push(`"${path}" is nested too deeply.`);
      return [];
    }
    if (v.length > LIMITS.maxArray) {
      ctx.errors.push(`"${path}" has too many items (${v.length}/${LIMITS.maxArray}).`);
      return [];
    }
    return v.map((item, i) => scanValue(item, `${path}[${i}]`, ctx, depth + 1));
  }
  if (typeof v === 'object') {
    if (depth > LIMITS.maxDepth) {
      ctx.errors.push(`"${path}" is nested too deeply.`);
      return {};
    }
    const o = {};
    for (const k of Object.keys(v)) {
      if (!checkKey(k, `${path}.${k}`, ctx)) continue;
      o[k] = scanValue(v[k], `${path}.${k}`, ctx, depth + 1);
    }
    return o;
  }
  ctx.errors.push(`"${path}" has an unsupported value.`);
  return null;
}

/** Safe parse of a stored profile row. */
export function parseStored(json) {
  try {
    const v = JSON.parse(json);
    return { ...EMPTY_PROFILE, ...(v && typeof v === 'object' ? v : {}) };
  } catch {
    return { ...EMPTY_PROFILE };
  }
}
