import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countEmbeds, parseCdnUrl, validateProfile } from '../src/validate.js';
import { URLS } from './helpers.mjs';

test('parseCdnUrl accepts Danbooru direct links', () => {
  assert.equal(parseCdnUrl(URLS.pfp, 'image').url, URLS.pfp);
  assert.equal(parseCdnUrl(URLS.pfpPretty, 'image').md5, 'abcdef0123456789abcdef0123456789');
  assert.equal(parseCdnUrl(URLS.pfp + '?x=1#y', 'image').url, URLS.pfp, 'query and fragment are dropped');
  assert.equal(parseCdnUrl('http://cdn.donmai.us/original/ab/cd/abcdef0123456789abcdef0123456789.png', 'image').url, URLS.pfp, 'http becomes https');
  assert.equal(parseCdnUrl(URLS.mp4, 'media').ext, 'mp4');
});

test('parseCdnUrl rejects everything else', () => {
  const bad = [
    'https://evil.example/original/ab/cd/abcdef0123456789abcdef0123456789.png',
    'https://cdn.donmai.us.evil.example/original/ab/cd/abcdef0123456789abcdef0123456789.png',
    'https://danbooru.donmai.us/data/abcdef0123456789abcdef0123456789.png',
    'https://cdn.donmai.us/original/ab/cd/abcdef0123456789abcdef0123456789.svg',
    'https://cdn.donmai.us/original/zz/cd/abcdef0123456789abcdef0123456789.png',
    'https://cdn.donmai.us/original/ff/ff/abcdef0123456789abcdef0123456789.png', // directory does not match md5
    'https://cdn.donmai.us/original/ab/cd/short.png',
    'https://user:pw@cdn.donmai.us/original/ab/cd/abcdef0123456789abcdef0123456789.png',
    'javascript:alert(1)',
    'not a url',
    '',
  ];
  for (const u of bad) assert.ok(parseCdnUrl(u, 'image').error, 'should reject ' + u);
  assert.ok(parseCdnUrl(URLS.pfp, 'media').error, 'png is not valid BGM');
  assert.ok(parseCdnUrl(URLS.mp4, 'image').error, 'mp4 is not valid for images');
});

test('embed counting', () => {
  assert.equal(countEmbeds('hello'), 0);
  assert.equal(countEmbeds('!post #123\n!asset #5: caption\nthumb #7'), 3);
  assert.equal(countEmbeds('post #123 is nice'), 0);
});

test('bio with more than 3 embeds is rejected, 3 is fine', () => {
  const ok = validateProfile({ bio: '!post #1\n!post #2\n!asset #3' }, { canMedia: false, trustLinks: true });
  assert.equal(ok.ok, true);
  const bad = validateProfile({ bio: '!post #1\n!post #2\n!asset #3\n!post #4' }, { canMedia: false });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /maximum is 3/);
});

test('gif and bgm are gated', () => {
  const p = { pfp: URLS.gif, pfp_src: 'post:9', bgm: URLS.mp4, bgm_src: 'post:10' };
  const member = validateProfile(p, { canMedia: false });
  assert.equal(member.ok, false);
  assert.equal(member.errors.length, 2);
  const contrib = validateProfile(p, { canMedia: true });
  assert.equal(contrib.ok, true);
  assert.equal(contrib.profile.pfp, URLS.gif);
});

test('highlights: ids, descriptions, no embeds, max 4', () => {
  const r = validateProfile({ highlights: [{ post_id: '35', text: 'hello' }, { post_id: '#36', text: '' }, { post_id: '', text: 'ignored' }] }, { canMedia: false });
  assert.equal(r.ok, true);
  assert.deepEqual(r.profile.highlights, [{ post_id: 35, text: 'hello' }, { post_id: 36, text: '' }]);
  assert.equal(validateProfile({ highlights: [{ post_id: 'abc' }] }, { canMedia: false }).ok, false);
  assert.equal(validateProfile({ highlights: [{ post_id: 1, text: '!post #2 nope' }] }, { canMedia: false }).ok, false);
  assert.equal(validateProfile({ highlights: [1, 2, 3, 4].map((n) => ({ post_id: n })) }, { canMedia: false }).ok, true);
  assert.equal(validateProfile({ highlights: [1, 2, 3, 4, 5].map((n) => ({ post_id: n })) }, { canMedia: false }).ok, false);
});

test('text is cleaned and size limits apply', () => {
  const r = validateProfile({ bio: '  hi\u0000 there  ' }, { canMedia: false });
  assert.equal(r.ok, true);
  assert.equal(r.profile.bio, 'hi there');
  assert.equal(validateProfile({ bio: 'x'.repeat(4001) }, { canMedia: false }).ok, false);
  assert.equal(validateProfile(null, { canMedia: false }).ok, false);
  assert.equal(validateProfile([], { canMedia: false }).ok, false);
});

test('new fields from future script versions are stored without any server change', () => {
  const input = {
    bio: 'hi',
    banner_bottom: URLS.banner, // a field the server has never heard of
    theme: { accent: '#c797de', layout: ['a', 'b'], compact: true, size: 3 },
    notes: 'see https://example.com/page for more', // links inside longer text are fine
  };
  const r = validateProfile(input, { canMedia: false });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.profile.banner_bottom, URLS.banner);
  assert.deepEqual(r.profile.theme, input.theme);
  assert.equal(r.profile.notes, input.notes);
  assert.equal(r.profile.bio, 'hi');
});

test('unknown fields still get the generic safety rules', () => {
  const m = { canMedia: false };
  // a link that is not a Danbooru direct link
  const ext = validateProfile({ banner_bottom: 'https://evil.example/track.png' }, m);
  assert.equal(ext.ok, false);
  assert.match(ext.errors[0], /banner_bottom/);
  // the same rule inside nested data
  assert.equal(validateProfile({ theme: { images: ['https://evil.example/a.png'] } }, m).ok, false);
  // GIF and video links are gated by level, whatever the field is called
  assert.equal(validateProfile({ banner_bottom: URLS.gif }, m).ok, false);
  assert.equal(validateProfile({ jingle: URLS.mp4 }, m).ok, false);
  assert.equal(validateProfile({ banner_bottom: URLS.gif, jingle: URLS.mp4 }, { canMedia: true }).ok, true);
  // odd field names, prototype tricks, depth, size
  assert.equal(validateProfile({ 'bad key!': 1 }, m).ok, false);
  assert.equal(validateProfile(JSON.parse('{"__proto__": {"x": 1}}'), m).ok, false);
  assert.equal(validateProfile({ a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } }, m).ok, false);
  assert.equal(validateProfile({ big: 'x'.repeat(8001) }, m).ok, false);
  const wide = {};
  for (let i = 0; i < 250; i++) wide['k' + i] = 1;
  assert.equal(validateProfile(wide, m).ok, false);
  const heavy = {};
  for (let i = 0; i < 6; i++) heavy['f' + i] = 'y'.repeat(7000);
  assert.equal(validateProfile(heavy, m).ok, false, 'total size is capped');
});

test('highlights keep extra properties for future features', () => {
  const r = validateProfile({ highlights: [{ post_id: 5, text: 'x', border: 'gold' }] }, { canMedia: false });
  assert.equal(r.ok, true);
  assert.deepEqual(r.profile.highlights, [{ post_id: 5, text: 'x', border: 'gold' }]);
  assert.equal(validateProfile({ highlights: [{ post_id: 5, extra: 'https://evil.example/a.png' }] }, { canMedia: false }).ok, false);
});

// ------------------------------------------------------------ fields added in 1.3.0

const PNG = 'https://cdn.donmai.us/original/ab/cd/abcdef0123456789abcdef0123456789.png';

test('animated WebP/PNG flags follow the GIF rule', () => {
  const body = { pfp: PNG, pfp_animated: true, banner_left: PNG, banner_left_animated: false };
  const ok = validateProfile(body, { canMedia: true, trustLinks: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.profile.pfp_animated, true);
  assert.equal(ok.profile.banner_left_animated, undefined, 'only true is stored');

  const no = validateProfile(body, { canMedia: false, trustLinks: true });
  assert.equal(no.ok, false);
  assert.match(no.errors.join(' '), /profile picture is animated/i);

  // a flag without a picture is dropped, not an error
  const empty = validateProfile({ pfp_animated: true }, { canMedia: false });
  assert.equal(empty.ok, true);
  assert.equal(empty.profile.pfp_animated, undefined);
});

test('bio embed layouts and banner shape: valid values are kept, anything else falls back', () => {
  const r = validateProfile({ bio_embeds: ['full', 'nonsense', 'center', 'half'], banner_ratio: '1:3' }, { canMedia: false });
  assert.deepEqual(r.profile.bio_embeds, ['full', 'left', 'center'], 'at most 3, unknown becomes left');
  assert.equal(r.profile.banner_ratio, '1:3');

  const d = validateProfile({ bio_embeds: ['left', 'left'], banner_ratio: '9:9' }, { canMedia: false });
  assert.equal(d.profile.bio_embeds, undefined, 'all default = nothing stored');
  assert.equal(d.profile.banner_ratio, undefined);
});

test('page layout choices: only the non-default values are stored, anything else is dropped', () => {
  const r = validateProfile({ layout: 'simple', stats_side: 'left' }, { canMedia: false });
  assert.equal(r.ok, true);
  assert.equal(r.profile.layout, 'simple');
  assert.equal(r.profile.stats_side, 'left');
  const d = validateProfile({ layout: 'steam', stats_side: 'right' }, { canMedia: false });
  assert.equal(d.profile.layout, undefined, 'the default is not stored');
  assert.equal(d.profile.stats_side, undefined);
  const junk = validateProfile({ layout: 'steam\u0000<b>', stats_side: { x: 1 } }, { canMedia: false });
  assert.equal(junk.ok, true);
  assert.equal(junk.profile.layout, undefined);
  assert.equal(junk.profile.stats_side, undefined);
});

test('flag count is only stored while it is shared, and only as a sane number', () => {
  const on = validateProfile({ share_flag_count: true, flag_count: 42 }, { canMedia: false });
  assert.equal(on.profile.flag_count, 42);
  assert.equal(on.profile.share_flag_count, true);

  const off = validateProfile({ share_flag_count: false, flag_count: 42 }, { canMedia: false });
  assert.equal(off.profile.flag_count, undefined, 'not shared: the number is not kept');
  assert.equal(off.profile.share_flag_count, undefined);

  for (const bad of [-1, 1.5, '12', 1e12, null]) {
    const r = validateProfile({ share_flag_count: true, flag_count: bad }, { canMedia: false });
    assert.equal(r.profile.flag_count, undefined, 'rejected value ' + bad);
    assert.equal(r.profile.share_flag_count, undefined);
  }
});

test('hide_medals and hide_feedback are stored only when switched on', () => {
  const on = validateProfile({ hide_medals: true, hide_feedback: true }, { canMedia: false });
  assert.equal(on.profile.hide_medals, true);
  assert.equal(on.profile.hide_feedback, true);
  for (const off of [false, 'true', 1, null, undefined]) {
    const r = validateProfile({ hide_medals: off, hide_feedback: off }, { canMedia: false });
    assert.equal(r.profile.hide_medals, undefined, 'not stored for ' + String(off));
    assert.equal(r.profile.hide_feedback, undefined);
  }
});

test('the picture outline: a colour for everybody, effects only for Contributor and above', () => {
  const save = (p, canMedia) => validateProfile(p, { canMedia });
  const member = save({ pfp_outline: '#AA3366' }, false);
  assert.equal(member.ok, true);
  assert.equal(member.profile.pfp_outline, '#aa3366');
  assert.equal(save({ pfp_outline: 'red; }' }, false).profile.pfp_outline, undefined);
  assert.equal(save({ pfp_effect: 'glow' }, false).ok, false);
  assert.equal(save({ pfp_effect: 'glow' }, true).profile.pfp_effect, 'glow');
  assert.equal(save({ pfp_effect: 'explode' }, true).profile.pfp_effect, undefined);
});
