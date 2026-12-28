// Name styles (script 1.9.0): how a person's name looks on Danbooru for everybody who runs the script.
//
//  * name_style absent  = "Default": the name stays as Danbooru shows it (the viewer can choose, in the script settings, that default names
//                         get the level gradient instead).
//  * name_style 'gradient' = the level gradient (the script draws it from the level class of the name link).
//  * name_style 'custom'   = the owner's own look. It is stored as three small groups of CSS declarations, never as free CSS:
//        { base: {...}, before: {...}, after: {...} }
//    "base" styles the name itself, "before" / "after" the text put in front of / behind it (like "(^_^) name <3").
//    Everything is checked against a list of harmless properties and value shapes here; the script checks again before it draws.
//    The rules are applied to the owner's own links only, so nothing in them can reach the rest of the page.

export const NAME_STYLES = ['gradient', 'custom'];

const LIMITS = { sectionProps: 16, bytes: 1800, content: 16, fonts: 5 };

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

/** property -> checker (returns the normalized value or null). */
const BASE_PROPS = {
  color: COLOR,
  'background-color': COLOR,
  'background-image': (v) => (isGradient(v) ? String(v).trim() : null),
  '-webkit-background-clip': WORD(['text']),
  'background-clip': WORD(['text']),
  '-webkit-text-fill-color': COLOR,
  'font-family': fontFamily,
  'font-weight': WEIGHT,
  'font-style': WORD(['normal', 'italic', 'oblique']),
  'font-variant': WORD(['normal', 'small-caps']),
  'text-decoration': DECORATION,
  'text-shadow': textShadow,
  'text-transform': WORD(['none', 'uppercase', 'lowercase', 'capitalize']),
  'letter-spacing': SPACING,
  opacity: OPACITY,
};

const AROUND_PROPS = {
  content: (v) => {
    const s = String(v);
    return [...s].length >= 1 && [...s].length <= LIMITS.content && !/[\u0000-\u001F\u007F\u2028\u2029"\\]/.test(s) ? s : null;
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
};

export const NAME_PROPS = { base: Object.keys(BASE_PROPS), before: Object.keys(AROUND_PROPS), after: Object.keys(AROUND_PROPS) };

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
    if (v === null || v === undefined || v === '') return { error: `The value of "${key}" is not allowed.` };
    out[prop] = v;
  }
  return { out };
}

/** Validates the custom name style sent with a profile. Returns { css } (normalized) or { error }. */
export function validateNameCss(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'The custom name style is empty.' };
  for (const k of Object.keys(input)) if (!['base', 'before', 'after'].includes(k)) return { error: `The custom name style has an unknown part "${k}".` };
  const css = {};
  for (const [name, props] of [['base', BASE_PROPS], ['before', AROUND_PROPS], ['after', AROUND_PROPS]]) {
    const r = checkGroup(name, input[name], props);
    if (r.error) return { error: r.error };
    if (Object.keys(r.out).length) css[name] = r.out;
  }
  // Text put around the name needs its text.
  for (const part of ['before', 'after']) if (css[part] && !css[part].content) return { error: `The "${part}" part needs some text ("content").` };
  if (!Object.keys(css).length) return { error: 'The custom name style is empty.' };
  if (JSON.stringify(css).length > LIMITS.bytes) return { error: 'The custom name style is too long.' };
  return { css };
}
