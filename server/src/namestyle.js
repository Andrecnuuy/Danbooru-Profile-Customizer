// Name styles (script 1.9.0): how a person's name looks on Danbooru for everybody who runs the script.
//
//  * name_style absent  = "Default": the name stays as Danbooru shows it (the viewer can choose, in the script settings, that default names
//                         get the level gradient instead).
//  * name_style 'gradient' = the level gradient (the script draws it from the level class of the name link).
//  * name_style 'custom'   = the owner's own look. It is stored as small groups of CSS declarations, never as free CSS:
//        { base: {...}, hover: {...}, before: {...}, after: {...}, keyframes: { name: { "0": {...}, "100": {...} } } }
//    "base" styles the name itself, "hover" the name under the mouse, "before" / "after" the text or picture in front of / behind it,
//    "keyframes" the animations those use. Everything is checked against a list of harmless properties and value shapes here; the
//    script checks again before it draws. The rules are applied to the owner's own links only, and the script renames the keyframes per
//    person, so nothing in them can reach the rest of the page.

import { parseCdnUrl } from './validate.js';

export const NAME_STYLES = ['gradient', 'custom'];

const LIMITS = { sectionProps: 20, bytes: 4000, content: 16, fonts: 5, keyframes: 3, steps: 21, animations: 3, minSeconds: 0.5, maxSeconds: 60, changesPerSecond: 8 };
const PARTS = ['base', 'hover', 'before', 'after'];

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const COLOR_FN = /^(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/degturn-]{3,40}\)$/i;
const COLOR_WORD = /^[a-z]{3,20}$/i;
const COLOR_VAR = /^var\(--[a-z0-9-]{1,40}\)$/i;

export function isColor(v) {
  const s = String(v);
  return HEX_COLOR.test(s) || COLOR_FN.test(s) || COLOR_WORD.test(s) || COLOR_VAR.test(s);
}

/** Splits at commas that are not inside parentheses. */
function splitTop(text) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  parts.push(cur.trim());
  return depth === 0 ? parts : null;
}

function balanced(text) {
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth++;
    else if (ch === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

export function isGradient(v) {
  const s = String(v);
  if (s.length > 300 || !/^(?:repeating-)?(?:linear|radial)-gradient\(.+\)$/i.test(s)) return false;
  if (!/^[a-z0-9#%.,\s()+\-/]+$/i.test(s) || /url|expression|image|var\(/i.test(s)) return false;
  return balanced(s);
}

const num = (s) => Number(s);

/** A length like 0.8em, 12px or 90% with the limits given in the unit. Returns the normalized text or null. */
function lengthIn(v, { em = [0, 0], px = [0, 0], pct = null }) {
  const m = /^(-?\d{1,3}(?:\.\d{1,3})?)(em|px|%)$/i.exec(String(v).trim());
  if (!m) return null;
  const n = num(m[1]);
  const unit = m[2].toLowerCase();
  const range = unit === 'em' ? em : unit === 'px' ? px : pct;
  if (!range || n < range[0] || n > range[1]) return null;
  return m[1] + unit;
}

function fontFamily(v) {
  const parts = splitTop(String(v));
  if (!parts || parts.length > LIMITS.fonts || String(v).length > 160) return null;
  const out = [];
  for (const p of parts) {
    const q = /^(["'])(.{1,40})\1$/.exec(p);
    const name = (q ? q[2] : p).trim();
    if (!/^[A-Za-z0-9 _-]{1,40}$/.test(name)) return null;
    const generic = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/i.test(name);
    out.push(generic ? name.toLowerCase() : `"${name}"`);
  }
  return out.join(', ');
}

function textShadow(v) {
  const s = String(v);
  if (s.length > 160 || !/^[a-z0-9#%.,\s()-]+$/i.test(s)) return null;
  const shadows = splitTop(s);
  if (!shadows || shadows.length > 3) return null;
  const lenRe = '(?:0|-?\\d{1,2}(?:\\.\\d{1,2})?(?:px|em))'; // a bare 0 needs no unit
  for (const sh of shadows) {
    const tokens = sh.split(/\s+(?![^(]*\))/); // spaces outside parentheses
    const lens = tokens.filter((t) => new RegExp(`^${lenRe}$`).test(t));
    const rest = tokens.filter((t) => !new RegExp(`^${lenRe}$`).test(t));
    if (lens.length < 2 || lens.length > 3 || rest.length !== 1 || !isColor(rest[0])) return null;
    for (const l of lens) if (Math.abs(parseFloat(l)) > 20) return null;
  }
  return shadows.join(', ');
}

const WORD = (list) => (v) => (list.includes(String(v).toLowerCase()) ? String(v).toLowerCase() : null);
const COLOR = (v) => (isColor(v) ? String(v).trim() : null);
const SIZE = (v) => lengthIn(v, { em: [0.5, 1.6], px: [6, 40], pct: [50, 160] });
const SPACING = (v) => lengthIn(v, { em: [-0.1, 0.5], px: [-1, 6] });
const MARGIN = (v) => lengthIn(v, { em: [0, 1.5], px: [0, 16] });
const OPACITY = (v) => (/^(?:0?\.\d{1,2}|1(?:\.0+)?)$/.test(String(v).trim()) && Number(v) >= 0.2 ? String(v).trim() : null);
const WEIGHT = (v) => (/^(?:normal|bold|bolder|lighter|[1-9]00)$/i.test(String(v).trim()) ? String(v).trim().toLowerCase() : null);
const DECORATION = (v) => (/^(?:none|(?:underline|overline|line-through)(?: (?:solid|dotted|dashed|wavy|double))?)$/i.test(String(v).trim()) ? String(v).trim().toLowerCase() : null);
const DISPLAY = WORD(['inline', 'inline-block']);
const VALIGN = WORD(['baseline', 'middle', 'sub', 'super', 'text-top', 'text-bottom', 'top', 'bottom']);

// ---- animations, transforms, pictures

const tokensOf = (v) => String(v).trim().split(/\s+(?![^(]*\))/);

/** "a(..) b(..)" -> [[name, inside]], or null when anything else is in there. */
function functionsOf(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const m = /^\s*([a-z0-9-]+)\(/.exec(text.slice(i));
    if (!m) return text.slice(i).trim() ? null : out;
    const start = i + m[0].length;
    let depth = 1;
    let j = start;
    while (j < text.length && depth) {
      if (text[j] === '(') depth++;
      else if (text[j] === ')') depth--;
      j++;
    }
    if (depth) return null;
    out.push([m[1], text.slice(start, j - 1).trim()]);
    i = j;
  }
  return out;
}

/** A number with one of the units of `ranges` inside its limits; a bare 0 always passes. */
function inRange(v, ranges) {
  const t = String(v).trim();
  if (t === '0') return true;
  const m = /^(-?(?:\d{1,4}(?:\.\d{1,3})?|\.\d{1,3}))(em|px|%|deg|turn|)$/.exec(t);
  if (!m) return false;
  const range = ranges[m[2]];
  return !!range && Number(m[1]) >= range[0] && Number(m[1]) <= range[1];
}

const ANGLE = { deg: [-360, 360], turn: [-1, 1] };
const SHIFT = { px: [-10, 10], em: [-0.6, 0.6], '%': [-50, 50] };
const FACTOR = { '': [-1, 1.6] };
const SKEW = { deg: [-30, 30] };

/** name -> [fewest arguments, most arguments, limits] */
const TRANSFORMS = {
  translate: [1, 2, SHIFT], translatex: [1, 1, SHIFT], translatey: [1, 1, SHIFT],
  rotate: [1, 1, ANGLE], rotatex: [1, 1, ANGLE], rotatey: [1, 1, ANGLE], rotatez: [1, 1, ANGLE],
  scale: [1, 2, FACTOR], scalex: [1, 1, FACTOR], scaley: [1, 1, FACTOR],
  skew: [1, 2, SKEW], skewx: [1, 1, SKEW], skewy: [1, 1, SKEW],
};

function transform(v) {
  const s = String(v).trim().toLowerCase();
  if (s === 'none') return s;
  const list = s.length <= 160 ? functionsOf(s) : null;
  if (!list || !list.length || list.length > 4) return null;
  for (const [name, inside] of list) {
    if (!Object.hasOwn(TRANSFORMS, name)) return null;
    const [min, max, range] = TRANSFORMS[name];
    const args = inside.split(',').map((a) => a.trim());
    if (args.length < min || args.length > max || !args.every((a) => inRange(a, range))) return null;
  }
  return s;
}

const FILTERS = {
  'hue-rotate': ANGLE,
  brightness: { '': [0.5, 2], '%': [50, 200] },
  contrast: { '': [0.5, 2], '%': [50, 200] },
  saturate: { '': [0, 3], '%': [0, 300] },
  grayscale: { '': [0, 1], '%': [0, 100] },
  sepia: { '': [0, 1], '%': [0, 100] },
  blur: { px: [0, 1.5] },
};

function dropShadow(inside) {
  const tokens = tokensOf(inside);
  const lens = tokens.filter((t) => inRange(t, { px: [-12, 12], em: [-0.8, 0.8] }));
  const rest = tokens.filter((t) => !inRange(t, { px: [-12, 12], em: [-0.8, 0.8] }));
  return lens.length >= 2 && lens.length <= 3 && rest.length <= 1 && rest.every(isColor);
}

function filter(v) {
  const s = String(v).trim().toLowerCase();
  if (s === 'none') return s;
  const list = s.length <= 200 ? functionsOf(s) : null;
  if (!list || !list.length || list.length > 3) return null;
  for (const [name, inside] of list) {
    const ok = name === 'drop-shadow' ? dropShadow(inside) : Object.hasOwn(FILTERS, name) && inRange(inside, FILTERS[name]);
    if (!ok) return null;
  }
  return s;
}

/** One or two words that are each a keyword of the list or a length within `range`. */
function pair(v, words, range) {
  const t = tokensOf(String(v).toLowerCase());
  return t.length >= 1 && t.length <= 2 && t.every((x) => words.includes(x) || inRange(x, range)) ? t.join(' ') : null;
}
const POSITION = (v) => pair(v, ['left', 'center', 'right', 'top', 'bottom'], { '%': [-1000, 1000], px: [-1000, 1000], em: [-50, 50] });
const BG_SIZE = (v) => pair(v, ['auto', 'contain', 'cover'], { '%': [0, 1000], px: [0, 1000], em: [0, 50] });

/** Up to `max` lengths, like padding or border-radius. */
const LENGTHS = (max, range) => (v) => {
  const t = tokensOf(String(v).toLowerCase());
  return t.length >= 1 && t.length <= max && t.every((x) => inRange(x, range)) ? t.join(' ') : null;
};

function textStroke(v) {
  const t = tokensOf(String(v));
  return t.length === 2 && inRange(t[0], { px: [0, 2], em: [0, 0.1] }) && isColor(t[1]) ? t.join(' ') : null;
}

function border(v) {
  if (String(v).trim().toLowerCase() === 'none') return 'none';
  const t = tokensOf(String(v));
  if (t.length !== 3 || !inRange(t[0], { px: [0, 3], em: [0, 0.2] }) || !/^(?:solid|dashed|dotted|double)$/i.test(t[1]) || !isColor(t[2])) return null;
  return `${t[0]} ${t[1].toLowerCase()} ${t[2]}`;
}

const KF_NAME = /^[a-z][a-z0-9_-]{0,30}$/i;
const KF_RESERVED = /^(?:none|infinite|linear|ease|ease-in|ease-out|ease-in-out|normal|reverse|alternate|alternate-reverse|forwards|backwards|both|running|paused|initial|inherit|unset|revert|step-start|step-end)$/i;
const EASING = /^(?:linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|steps\(\s*[1-9]\d?\s*(?:,\s*(?:start|end|jump-start|jump-end|jump-none|jump-both))?\s*\)|cubic-bezier\(\s*[\d.]{1,5}\s*,\s*-?[\d.]{1,5}\s*,\s*[\d.]{1,5}\s*,\s*-?[\d.]{1,5}\s*\))$/i;
const TIME = /^(\d{1,4}(?:\.\d{1,3})?|\.\d{1,3})(ms|s)$/i;

/** "name 1s linear infinite, other 0.5s" -> { value, list: [{ name, seconds, steps }] } or null. */
export function animationList(v) {
  const s = String(v).trim();
  if (s.toLowerCase() === 'none') return { value: 'none', list: [] };
  const parts = s.length <= 200 ? splitTop(s) : null;
  if (!parts || parts.length > LIMITS.animations) return null;
  const list = [];
  const out = [];
  for (const part of parts) {
    const a = {};
    for (const raw of tokensOf(part)) {
      const t = raw.toLowerCase();
      const time = TIME.exec(t);
      if (time) {
        const sec = Number(time[1]) / (time[2] === 'ms' ? 1000 : 1);
        if (a.seconds === undefined) a.seconds = sec;
        else if (a.delay === undefined) a.delay = sec;
        else return null;
      } else if (EASING.test(t) && !a.easing) a.easing = t;
      else if ((t === 'infinite' || /^(?:[1-9]|1\d|20)$/.test(t)) && !a.count) a.count = t;
      else if (/^(?:normal|reverse|alternate|alternate-reverse)$/.test(t) && !a.direction) a.direction = t;
      else if (/^(?:forwards|backwards|both)$/.test(t) && !a.fill) a.fill = t;
      else if (KF_NAME.test(raw) && !KF_RESERVED.test(raw) && !a.name) a.name = raw;
      else return null;
    }
    if (!a.name || !(a.seconds >= LIMITS.minSeconds && a.seconds <= LIMITS.maxSeconds) || a.delay > 10) return null;
    const steps = /^steps\(\s*(\d+)/.exec(a.easing || '');
    list.push({ name: a.name, seconds: a.seconds, steps: steps ? Number(steps[1]) : 1 });
    out.push([a.name, `${a.seconds}s`, a.easing, a.delay !== undefined ? `${a.delay}s` : null, a.count, a.direction, a.fill].filter(Boolean).join(' '));
  }
  return { value: out.join(', '), list };
}
const ANIMATION = (v) => {
  const a = animationList(v);
  return a ? a.value : null;
};

/** A picture of Danbooru's own pages (like its logo); every other picture has to be a direct link with a post or an asset. */
export const SITE_IMAGE = /^\/(?:packs\/static|images)\/(?:[A-Za-z0-9_-]+\/){0,3}[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(?:png|svg|gif|webp|jpe?g|ico)$/;
const IMAGE = (v) => {
  const s = String(v).trim();
  if (SITE_IMAGE.test(s)) return s;
  const r = parseCdnUrl(s, 'image');
  return r.error ? null : r.url;
};
const IMAGE_SOURCE = (v) => (/^(?:post|asset):[1-9]\d{0,11}$/.test(String(v)) ? String(v) : null);
const PICTURE_SIZE = (v) => lengthIn(v, { em: [0.5, 2.5], px: [8, 64] });

const BOX = {
  'background-color': COLOR,
  padding: LENGTHS(2, { em: [0, 0.5], px: [0, 8] }),
  border,
  'border-radius': LENGTHS(4, { em: [0, 2], px: [0, 32], '%': [0, 50] }),
};

/** property -> checker (returns the normalized value or null). */
const BASE_PROPS = {
  color: COLOR,
  'background-image': (v) => (isGradient(v) ? String(v).trim() : null),
  'background-position': POSITION,
  'background-size': BG_SIZE,
  '-webkit-background-clip': WORD(['text']),
  'background-clip': WORD(['text']),
  '-webkit-text-fill-color': COLOR,
  '-webkit-text-stroke': textStroke,
  'font-family': fontFamily,
  'font-weight': WEIGHT,
  'font-style': WORD(['normal', 'italic', 'oblique']),
  'font-variant': WORD(['normal', 'small-caps']),
  'text-decoration': DECORATION,
  'text-shadow': textShadow,
  'text-transform': WORD(['none', 'uppercase', 'lowercase', 'capitalize']),
  'letter-spacing': SPACING,
  opacity: OPACITY,
  display: DISPLAY,
  'vertical-align': VALIGN,
  animation: ANIMATION,
  transform,
  filter,
  'border-bottom': border,
  ...BOX,
};

const AROUND_PROPS = {
  content: (v) => {
    const s = String(v);
    return [...s].length <= LIMITS.content && !/[\u0000-\u001F\u007F\u2028\u2029"\\]/.test(s) ? s : null;
  },
  color: COLOR,
  'font-size': SIZE,
  'font-family': fontFamily,
  'font-weight': WEIGHT,
  'font-style': WORD(['normal', 'italic', 'oblique']),
  'text-shadow': textShadow,
  'text-decoration': DECORATION,
  'letter-spacing': SPACING,
  'margin-left': MARGIN,
  'margin-right': MARGIN,
  opacity: OPACITY,
  display: DISPLAY,
  'vertical-align': VALIGN,
  animation: ANIMATION,
  transform,
  filter,
  image: IMAGE,
  'image-src': IMAGE_SOURCE,
  width: PICTURE_SIZE,
  height: PICTURE_SIZE,
  ...BOX,
};

const KEYFRAME_PROPS = {
  color: COLOR,
  '-webkit-text-fill-color': COLOR,
  'border-color': COLOR,
  'text-shadow': textShadow,
  opacity: (v) => (/^(?:0|0?\.\d{1,2}|1(?:\.0+)?)$/.test(String(v).trim()) ? String(v).trim() : null),
  transform,
  filter,
  'background-position': POSITION,
  'letter-spacing': SPACING,
};
/** The keyframe properties that change how bright something is: these must not change faster than a few times a second. */
const FLASHING = ['color', '-webkit-text-fill-color', 'border-color', 'text-shadow', 'opacity', 'filter'];

const TABLES = { base: BASE_PROPS, hover: BASE_PROPS, before: AROUND_PROPS, after: AROUND_PROPS };

export const NAME_PROPS = { base: Object.keys(BASE_PROPS), before: Object.keys(AROUND_PROPS), after: Object.keys(AROUND_PROPS), keyframes: Object.keys(KEYFRAME_PROPS) };

/** Checks one declaration group. Returns { out } or { error }. */
function checkGroup(name, group, props) {
  if (group === undefined || group === null) return { out: {} };
  if (typeof group !== 'object' || Array.isArray(group)) return { error: `The "${name}" part of the name style must be a list of properties.` };
  const keys = Object.keys(group);
  if (keys.length > LIMITS.sectionProps) return { error: `The "${name}" part has too many properties.` };
  const out = {};
  for (const key of keys) {
    const prop = key.toLowerCase();
    const check = Object.hasOwn(props, prop) ? props[prop] : null;
    if (!check) return { error: `The name style uses "${key}", which is not allowed there.` };
    const raw = group[key];
    if (typeof raw !== 'string' && typeof raw !== 'number') return { error: `The value of "${key}" is not valid.` };
    if (/!/.test(String(raw)) && prop !== 'content') return { error: `The value of "${key}" is not valid (no "!important" needed).` };
    const v = check(typeof raw === 'string' && prop !== 'content' ? raw.replace(/\s+/g, ' ').trim() : raw);
    if (v === null || v === undefined || (v === '' && prop !== 'content')) return { error: `The value of "${key}" is not allowed.` };
    out[prop] = v;
  }
  return { out };
}

function checkKeyframes(input) {
  if (input === undefined || input === null) return { out: {} };
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'The animations of the name style are not valid.' };
  const names = Object.keys(input);
  if (names.length > LIMITS.keyframes) return { error: `A name style can have at most ${LIMITS.keyframes} animations (@keyframes).` };
  const out = {};
  for (const name of names) {
    if (!KF_NAME.test(name) || KF_RESERVED.test(name)) return { error: `"${name.slice(0, 40)}" cannot be used as an animation name.` };
    const frames = input[name];
    if (!frames || typeof frames !== 'object' || Array.isArray(frames)) return { error: `The animation "${name}" is empty.` };
    const offsets = Object.keys(frames);
    if (!offsets.length || offsets.length > LIMITS.steps) return { error: `The animation "${name}" needs 1 to ${LIMITS.steps} steps.` };
    const steps = {};
    for (const offset of offsets) {
      if (!/^(?:\d{1,2}(?:\.\d{1,2})?|100)$/.test(offset)) return { error: `The animation "${name}" has a step that is not between 0% and 100%.` };
      const r = checkGroup(`${name} ${offset}%`, frames[offset], KEYFRAME_PROPS);
      if (r.error) return { error: r.error };
      steps[offset] = r.out;
    }
    out[name] = steps;
  }
  return { out };
}

/** The animations the groups use must exist and must not flash. Returns { used } (their names) or { error }. */
function checkUse(css, keyframes) {
  const used = new Set();
  for (const part of PARTS) {
    const a = css[part] && css[part].animation;
    if (!a) continue;
    for (const one of animationList(a).list) {
      if (!Object.hasOwn(keyframes, one.name)) return { error: `The animation "${one.name}" has no @keyframes ${one.name} { ... } block.` };
      const frames = keyframes[one.name];
      const flashes = Object.values(frames).some((f) => FLASHING.some((p) => p in f));
      const changes = (new Set([0, 100, ...Object.keys(frames).map(Number)]).size - 1) * one.steps;
      if (flashes && changes / one.seconds > LIMITS.changesPerSecond) return { error: `The animation "${one.name}" flashes too fast: give it at least ${Math.ceil((changes / LIMITS.changesPerSecond) * 10) / 10}s.` };
      used.add(one.name);
    }
  }
  return { used };
}

/** Validates the custom name style sent with a profile. Returns { css } (normalized) or { error }. */
export function validateNameCss(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'The custom name style is empty.' };
  for (const k of Object.keys(input)) if (!PARTS.includes(k) && k !== 'keyframes') return { error: `The custom name style has an unknown part "${k}".` };
  const css = {};
  for (const name of PARTS) {
    const r = checkGroup(name, input[name], TABLES[name]);
    if (r.error) return { error: r.error };
    if (Object.keys(r.out).length) css[name] = r.out;
  }
  // Text put around the name needs its text, unless it is a picture.
  for (const part of ['before', 'after']) {
    const group = css[part];
    if (!group) continue;
    if (!group.image && !group.content) return { error: `The "${part}" part needs some text ("content").` };
    const own = !!group.image && SITE_IMAGE.test(group.image);
    if (group.image && !own && !group['image-src']) return { error: 'A picture next to the name must be linked as a post or an asset.' };
    if (group['image-src'] && (!group.image || own)) delete group['image-src'];
  }
  if (!PARTS.some((p) => css[p])) return { error: 'The custom name style is empty.' };
  const frames = checkKeyframes(input.keyframes);
  if (frames.error) return { error: frames.error };
  const use = checkUse(css, frames.out);
  if (use.error) return { error: use.error };
  const kept = Object.entries(frames.out).filter(([name]) => use.used.has(name));
  if (kept.length) css.keyframes = Object.fromEntries(kept);
  if (JSON.stringify(css).length > LIMITS.bytes) return { error: 'The custom name style is too long.' };
  return { css };
}

/** The pictures of a (checked) name style that come from a post or an asset. */
export const namePictures = (css) => ['before', 'after'].map((p) => css && css[p]).filter((g) => g && g['image-src']).map((g) => ({ url: g.image, src: g['image-src'] }));
