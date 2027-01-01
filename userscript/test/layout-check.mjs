// Developer check (not part of npm test): runs the userscript in a real Chromium on a page that copies Danbooru's profile markup
// and checks the layout in many scenarios (banners, bio length, number of highlights, window sizes).
//   node test/layout-check.mjs <outdir> [scenario-name-filter]
import { readFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

import { BUILTIN_MEDALS } from '../../server/src/medals_builtin.js';

const out = process.argv[2] || '.';
const only = process.argv[3] || '';
mkdirSync(out, { recursive: true });
const SCRIPT = readFileSync(new URL('../danbooru-profile-customizer.user.js', import.meta.url), 'utf8').replace('YOUR-SUBDOMAIN', 'test');

// ---------- fake pictures: the CDN answers with a coloured SVG of the right size ----------
const dims = new Map(); // md5 -> [w, h, colour, label]
const hex = (n) => n.toString(16).padStart(8, '0').repeat(4);
const COLOURS = ['#c0504d', '#4f81bd', '#9bbb59', '#8064a2', '#f79646', '#4bacc6', '#d4a017', '#6b8e23'];
function reg(n, w, h, label) {
  dims.set(hex(n), [w, h, COLOURS[n % COLOURS.length], label || '#' + n]);
  return hex(n);
}
// medal icons and the default face: round pictures with see-through corners (like real medals), so the shine's shape can be judged
const MEDAL_ICONS = new Map();
BUILTIN_MEDALS.forEach((m, mi) => m.icons.forEach((u, i) => MEDAL_ICONS.set(/([0-9a-f]{32})\./.exec(u)[1], COLOURS[(mi * 3 + i) % COLOURS.length])));
MEDAL_ICONS.set('902c80730ace84ab81e87c1ff5c348c3', '#9aa3b2');
// 1.7.0: tag badges (icons are round like the medals; the tier decides the effect)
const TAG_ICON_IDS = ['a1', 'b2', 'c3', 'd4'].map((x) => x.repeat(16));
TAG_ICON_IDS.forEach((id, i) => MEDAL_ICONS.set(id, COLOURS[(i + 3) % COLOURS.length]));
const TAG_TIERS = ['top1', 'top3', 'top10', 'share', 'top1pct', 'share'];
function makeTagBadges(n) {
  return Array.from({ length: n }, (_, i) => {
    const category = i < Math.ceil(n * 0.55) ? 'copyright' : i < n - (n >= 6 ? 1 : 0) ? 'character' : 'artist';
    const tier = TAG_TIERS[i % TAG_TIERS.length];
    return { tag: 'tag_' + i, category, name: ['Blue Archive', 'Genshin', 'Fate Grand Order', 'Hatsune Miku', 'Touhou', 'Pokemon'][i % 6] + (i >= 6 ? ' ' + i : ''), icon: `https://cdn.donmai.us/original/${TAG_ICON_IDS[i % 4].slice(0, 2)}/${TAG_ICON_IDS[i % 4].slice(2, 4)}/${TAG_ICON_IDS[i % 4]}.png`, tier, count: 1200 + i * 37, total: 90000 + i * 1000, rank: tier === 'top1' ? 1 : tier === 'top3' ? 3 : tier === 'top10' ? 8 : null, updated_at: 1 };
  });
}
const DISCORD = { banner_top: `https://cdn.donmai.us/original/00/00/${'00000009'.repeat(4)}.jpg`, pfp_outline: '#c797de', pfp_effect: 'sparkle', pfp_effect_color: '#66ffcc' };
const DEFS = BUILTIN_MEDALS.map((m) => ({ ...m, description: '', enabled: true, built_in: true }));
const cdnUrl = (variant, md5, ext) => `https://cdn.donmai.us/${variant}/${md5.slice(0, 2)}/${md5.slice(2, 4)}/${md5}.${ext}`;

// ---------- Danbooru-like page ----------
const CSS = `
:root { --preview-has-children-color: #0f0; }
* { box-sizing: border-box; } img, picture { display: block; }
body { margin: 0; background: #1f1f2b; color: #d4d4dc; font: 14px/1.4 Verdana, sans-serif; }
a { color: #2a9df4; text-decoration: none; }
header { padding: 10px 20px; background: #26263a; }
#page { padding: 0 30px 0 30px; }
h1 { font-size: 2em; } h2 { font-size: 1.2em; margin: 0 0 .5em; }
.user-statistics { border-collapse: collapse; } .user-statistics th { text-align: left; padding: 2px 8px 2px 0; white-space: nowrap; } .user-statistics td { padding: 2px 0; }
.recent-posts { margin-top: 20px; }
.posts-container { display: grid; gap: .5rem; }
.post-gallery-grid .post-preview-container { display: flex; place-items: flex-end; }
@media screen and (min-width: 660px) { .post-gallery-270 .post-preview-container { height: 270px; } .post-gallery-150 .post-preview-container { height: 150px; } }
.post-gallery-270 .posts-container { grid-template-columns: repeat(auto-fill, minmax(270px, 1fr)); }
@media screen and (min-width: 660px) { .post-gallery-180 .post-preview-container { height: 180px; } }
.post-gallery-180 .posts-container { grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); }
.post-preview-180 .post-preview-image { max-height: 180px; width: auto; }
.post-preview-fit-fixed { display: inline-flex; flex-direction: column; place-items: center; } .post-preview-fit-fixed.post-preview-180 { width: 180px; }
.post-gallery-150 .posts-container { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
article.post-preview .post-preview-link { display: block; position: relative; margin: 0 auto; }
.post-preview-image { max-width: 100%; height: auto; border: 2px solid transparent; }
.post-preview-270 .post-preview-image { max-height: 270px; width: auto; } .post-preview-150 .post-preview-image { max-height: 150px; width: auto; }
.post-preview-score { text-align: center; margin-top: 4px; font-size: .85em; }
.prose p { margin: 0 0 .6em; }
.dtext-media-embed img { max-width: 100%; height: auto; display: block; }
article .media-embed-image img { max-width: 100%; max-height: 270px; width: auto; height: auto; }
#main-menu { display: flex; flex-wrap: wrap; gap: 4px 14px; padding: 6px 20px; background: #2e2e44; } /* the real menu has about ten links, so it has to wrap (or scroll) on a phone; four plain links never showed that */
`;

function statsRows(n, withEmail = true) {
  const rows = [['User ID', '597558'], ['Join Date', '2019-01-22']];
  if (withEmail) rows.push(['Email Address', 'someone@example.com (edit)']);
  rows.push(['Level', 'Approver'], ['Post Limit', 'none (help)'], ['Posts', '41090 (tag changes report)'], ['Deleted Posts', '27'], ['Favorites', '7541'],
    ['Votes', '9348 posts, 2117 comments, 405 forum posts'], ['Favorite Groups', '9'], ['Post Changes', '88715 (refresh)'], ['Note Changes', '4252 in 1043 posts (note changes report)'],
    ['Wiki Page Changes', '1430'], ['Artist Changes', '2023'], ['Commentary Changes', '9822'], ['Pool Changes', '71'], ['Forum Posts', '241'], ['Approvals', '73363'],
    ['Comments', '710 in 680 posts'], ['Appeals', '18'], ['Flags', '331'], ['Feedback', 'positive:9 neutral:2 negative:0'], ['API Key', 'View (help)']);
  return rows.slice(0, n).map(([k, v], i) => `<tr${k === 'Email Address' ? ' class="user-email-address"' : ''}><th>${k}</th><td>${v}</td></tr>`).join('');
}

function gallery(cls, title, ids, size = 270) {
  const items = ids.map((id) => {
    const md5 = hex(id);
    const [w, h] = dims.get(md5);
    const k = Math.min(size / w, size / h, 1);
    return `<article id="post_${id}" class="post-preview post-preview-${size} ${size === 180 ? 'post-preview-fit-fixed' : 'post-preview-fit-compact'}"><div class="post-preview-container"><a class="post-preview-link" href="/posts/${id}"><picture><img class="post-preview-image" src="${cdnUrl('180x180', md5, 'jpg')}" width="${Math.round(w * k)}" height="${Math.round(h * k)}"></picture></a></div><div class="post-preview-score">&uarr; 7 &#9825;</div></article>`;
  });
  return `<div class="${cls} recent-posts"><h2 class="recent-posts-header"><a href="#">${title}</a></h2><div class="post-gallery post-gallery-grid post-gallery-${size}"><div class="posts-container gap-2">${items.join('')}</div></div></div>`;
}

function pageHtml(o) {
  const size = o.thumbSize || 270;
  const favRow = (html) => (o.favs === 'none' ? html.replace('<th>Favorites</th><td>7541</td>', '<th>Favorites</th><td>0</td>') : html);
  return `<!doctype html><html><head><meta name="csrf-token" content="t"><style>${CSS}</style></head>
<body data-current-user-id="${o.loggedOut ? '' : '1'}" data-current-user-name="${o.loggedOut ? '' : 'viewer'}"><header>Danbooru</header><nav><div id="main-menu"><a href="/posts">Posts</a><a href="/comments">Comments</a><a href="/forum_topics">Forum</a><a href="/site_map">More &raquo;</a></div></nav>
<div id="page"><div id="c-users"><div id="a-show"><div>
<h1><a class="user-approver" href="/users/597558">shibi</a></h1>
<div><h2>Statistics</h2><table width="100%" class="user-statistics table-sm"><tbody>${favRow(statsRows(o.statsRows ?? 24))}</tbody></table></div>
<div id="danbooru-grass-wrapper"><div id="danbooru-grass-container" style="height:140px;background:#7a1f1f;color:#fff;padding:10px">calendar</div></div>
${o.uploads === false ? '' : gallery('user-uploads', 'Posts', [901, 902, 903, 904, 905, 906], size)}
${o.favs === 'private' || o.favs === 'none' ? '' : gallery('user-favorites', 'Favorites', [911, 912, 913, 914, 915, 916], size)}
</div></div></div></div></body></html>`;
}

// ---------- scenario helpers ----------
const WORDS = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore'.split(' ');
const para = (n, seed = 0) => Array.from({ length: n }, (_, i) => WORDS[(i + seed) % WORDS.length]).join(' ');

const IMG = { square: [800, 800], wide: [1600, 900], tall: [700, 1300], big: [3000, 2000] };
function highlightList(kinds, withText = true) {
  return kinds.map((k, i) => {
    const id = 100 + i;
    const [w, h] = IMG[k];
    reg(id, w, h, 'post ' + id);
    return { post_id: id, text: withText ? (i % 2 ? 'a short caption' : 'this is a test') : '' };
  });
}

const document_embeds = (m) => m.embeds > 0;

// a name look with long text before and after (the worst case for the name row)
const NAME_CUSTOM = { base: { color: '#ff99cc', 'font-weight': 'bold' }, before: { content: '✧✧✧✧✧✧✧✧ ', color: '#68b1ff' }, after: { content: ' ♡♡♡♡♡♡♡♡', color: '#ff6688' } };
const COMMENT_NAMES = { 7001: { style: 'custom', css: NAME_CUSTOM }, 7002: { style: 'gradient' } };
function makeComments(n, page, long) {
  const total = n;
  const from = (page - 1) * 10;
  const list = Array.from({ length: Math.max(0, Math.min(10, total - from)) }, (_, i) => {
    const k = from + i;
    return { id: 9000 - k, author_id: 7001 + (k % 3), author_name: ['sabi_like_with_a_long_name', 'rainbow_girl', 'quiet_one'][k % 3], ...(k % 3 === 0 ? { pfp: cdnUrl('original', hex(60), 'png') } : {}), body: long ? 'A very long comment that goes on and on ' + 'withoutspaces'.repeat(12) + '\n' + para(60, k) : k % 2 ? 'Nice profile!' : 'Hello there, I like your highlights.\nSecond line of the comment.', created_at: Math.floor(Date.now() / 1000) - 600 * (k + 1) };
  });
  return { ok: true, comments: list, total, page, pages: Math.max(1, Math.ceil(total / 10)), per_page: 10, comments_on: true };
}

const SCENARIOS = [
  // the ones from the friend's videos
  { name: '01-nobanner-short-1hl', banners: 'none', bio: 'Hey its me', hl: ['square'] },
  { name: '02-nobanner-short-3hl', banners: 'none', bio: 'Hey its me', hl: ['square', 'square', 'square'] },
  { name: '03-both-short-3hl', resize: [[1366, 768], [1100, 800], [850, 900], [1918, 900]], banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'] },
  { name: '04-both-short-4hl', resize: [[1100, 800], [1918, 900]], banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square', 'square'] },
  { name: '05-both-short-1hl', banners: 'both', bio: 'Hey its me', hl: ['wide'] },
  { name: '06-both-short-2hl', banners: 'both', bio: 'Hey its me', hl: ['tall', 'wide'] },
  // not enough room beside the bio -> strip below the banners
  { name: '07-both-long-bio-4hl', resize: [[1366, 768]], banners: 'both', bio: Array.from({ length: 22 }, (_, i) => para(40, i)).join('\n'), hl: ['square', 'square', 'square', 'square'] },
  { name: '08-both-fewstats-3hl', resize: [[1100, 800]], banners: 'both', bio: 'Hey its me', statsRows: 8, hl: ['square', 'square', 'square'] },
  { name: '09-both-embed-3hl', banners: 'both', bio: 'look\n[embed]', embed: 'big', hl: ['square', 'wide', 'tall'] },
  { name: '10-left-mid-2hl', banners: 'left', bio: Array.from({ length: 6 }, (_, i) => para(30, i)).join('\n'), hl: ['square', 'wide'] },
  { name: '11-right-short-4hl', banners: 'right', bio: 'Hey its me', hl: ['tall', 'tall', 'wide', 'square'] },
  { name: '12-both-nohl', banners: 'both', bio: 'Hey its me', hl: [] },
  { name: '13-nobanner-long-4hl', banners: 'none', bio: Array.from({ length: 18 }, (_, i) => para(40, i)).join('\n'), hl: ['square', 'square', 'square', 'square'] },
  { name: '14-both-mid-2hl', resize: [[1366, 768], [1918, 900]], banners: 'both', bio: Array.from({ length: 10 }, (_, i) => para(30, i)).join('\n'), hl: ['square', 'square'] },
  { name: '15-both-nocaption-4hl', banners: 'both', bio: 'Hey', hl: ['square', 'square', 'square', 'square'], noText: true },
  // other windows
  { name: '16-laptop-both-4hl', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square', 'square'], vp: [1366, 768] },
  { name: '17-small-both-3hl', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [1000, 800] },
  { name: '18-tablet-3hl', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [850, 900] },
  { name: '19-phone-3hl', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [420, 900] },
  { name: '20-wide-both-4hl', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square', 'square'], vp: [2560, 1200] },
  // 1.3.0: zoomed-out pages (67% = 2863 css px wide, 50% = 3836) with a big embed in the bio, like the friend's screenshots
  { name: '21-zoom67-both-short-3hl', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [2863, 1343] },
  { name: '22-zoom50-both-short-4hl', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square', 'square'], vp: [3836, 1800] },
  { name: '23-zoom67-bigembed-natural-3hl', banners: 'both', bio: 'look at this\n[embed]', embed: 'big', hl: ['square', 'wide', 'tall'], vp: [2863, 1343] },
  { name: '24-zoom67-bigembed-full-3hl', banners: 'both', bio: 'look at this\n[embed]', embed: 'big', embedModes: ['full'], hl: ['square', 'wide', 'tall'], vp: [2863, 1343] },
  { name: '25-zoom50-bigembed-full-4hl', banners: 'both', bio: 'look at this\n[embed]', embed: 'big', embedModes: ['full'], hl: ['square', 'square', 'square', 'square'], vp: [3836, 1800] },
  { name: '26-bigembed-center-4hl', banners: 'both', bio: 'look at this\n[embed]', embed: 'big', embedModes: ['center'], hl: ['square', 'square', 'square', 'square'] },
  // bio shorter than the statistics, but bio + highlights are taller: highlights stay under the bio and the statistics stretch
  { name: '27-stretch-a', banners: 'both', bio: Array.from({ length: 7 }, (_, i) => para(30, i)).join('\n'), hl: ['square', 'square', 'square'] },
  { name: '28-stretch-b', banners: 'both', bio: Array.from({ length: 9 }, (_, i) => para(30, i)).join('\n'), hl: ['square', 'square', 'square'] },
  { name: '29-stretch-c', banners: 'both', bio: Array.from({ length: 11 }, (_, i) => para(30, i)).join('\n'), hl: ['square', 'wide', 'square'] },
  { name: '30-stretch-d-4hl', banners: 'both', bio: Array.from({ length: 8 }, (_, i) => para(30, i)).join('\n'), hl: ['square', 'square', 'square', 'square'] },
  // banner shapes
  { name: '31-ratio-1to4', banners: 'both', bio: 'Hey its me', hl: ['square', 'square'], ratio: '1:4' },
  { name: '32-ratio-1to1-zoom50', banners: 'both', bio: 'Hey its me', hl: ['square', 'square'], ratio: '1:1', vp: [3836, 1800] },
  { name: '33-ratio-default-zoom50-onlyright', banners: 'right', bio: 'Hey its me', hl: ['square', 'square'], vp: [3836, 1800] },
  // 1.4.0: the gap between the bottom of the bio side and the bottom of the statistics (Danbooru's default 180px thumbnails)
  { name: '35-gap-tabs-3hl', thumbSize: 180, banners: 'both', bio: Array.from({ length: 3 }, (_, i) => para(22, i)).join('\n'), hl: ['square', 'square', 'square'], expectPlan: 'fill-tabs' },
  { name: '36-gap-both-3hl', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], expectPlan: 'fill-both' },
  { name: '37-gap-both-nohl', thumbSize: 180, banners: 'both', bio: Array.from({ length: 6 }, (_, i) => para(22, i)).join('\n'), hl: [], expectPlan: 'fill-both' },
  { name: '38-gap-both-nohl-short', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: [], expectPlan: 'fill-both' },
  { name: '39-small-gap-cut-3hl', thumbSize: 180, banners: 'both', bio: Array.from({ length: 8 }, (_, i) => para(22, i)).join('\n'), hl: ['square', 'square', 'square'], expectPlan: 'plain' },
  { name: '40-small-gap-cut-4hl', thumbSize: 180, banners: 'both', bio: Array.from({ length: 9 }, (_, i) => para(22, i)).join('\n'), hl: ['square', 'square', 'square', 'square'], expectPlan: 'plain' },
  { name: '41-gap-private-favs', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], favs: 'private', expectPlan: 'fill' },
  { name: '42-gap-no-favs-one-row', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], favs: 'none', expectPlan: 'fill-one' },
  { name: '43-gap-no-uploads-no-favs', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], favs: 'none', uploads: false, expectPlan: 'plain' },
  { name: '44-bio-over-tabs-nohl', thumbSize: 180, banners: 'both', bio: Array.from({ length: 17 }, (_, i) => para(22, i)).join('\n'), hl: [], expectPlan: 'tabs' },
  { name: '45-bio-over-tabs-4hl', thumbSize: 180, banners: 'both', bio: Array.from({ length: 19 }, (_, i) => para(22, i)).join('\n'), hl: ['square', 'square', 'square', 'square'], expectPlan: 'tabs' },
  { name: '46-gap-zoom67', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [2863, 1343], expectPlan: 'fill' },
  { name: '47-gap-zoom50-nohl', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: [], vp: [3836, 1800], expectPlan: 'fill' },
  { name: '48-gap-laptop', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [1366, 768] },
  { name: '49-gap-resize', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], resize: [[1366, 768], [1100, 800], [850, 900], [1918, 900]] },
  { name: '50-narrow-no-fill', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square'], vp: [800, 900], expectPlan: 'plain' },
  // presets and sides
  { name: '51-simple-short', thumbSize: 180, layout: 'simple', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'] },
  { name: '52-simple-nobanner', thumbSize: 180, layout: 'simple', banners: 'none', bio: 'Hey its me', hl: [] },
  { name: '53-simple-long-bio-embed', thumbSize: 180, layout: 'simple', banners: 'right', bio: 'look\n[embed]\n' + Array.from({ length: 10 }, (_, i) => para(22, i)).join('\n'), embed: 'big', hl: [] },
  { name: '54-simple-zoom50', thumbSize: 180, layout: 'simple', banners: 'right', bio: 'Hey its me', hl: [], vp: [3836, 1800] },
  { name: '55-stats-left', thumbSize: 180, statsSide: 'left', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'] },
  { name: '56-stats-left-simple', thumbSize: 180, statsSide: 'left', layout: 'simple', banners: 'right', bio: 'Hey its me', hl: [] },
  { name: '57-steam-nobanner-centred', thumbSize: 180, banners: 'none', bio: 'Hey its me', hl: ['square', 'square', 'square'] },
  { name: '58-steam-only-left', thumbSize: 180, banners: 'left', bio: 'Hey its me', hl: ['square', 'square'] },
  { name: '59-steam-only-right', thumbSize: 180, banners: 'right', bio: 'Hey its me', hl: ['square', 'square'] },
  // 1.5.0: covers and blur of the blacklist / rating guard must not move or resize anything (compared with the same scenario without it)
  { name: '60-guard-blacklist', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], guard: { blacklist: 'nude', tagged: [60, 7, 100], rating: 'e' }, control: '03-both-short-3hl' },
  { name: '61-guard-blur', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], guard: { blacklist: '', tagged: [60, 8, 101], rating: 'q' }, control: '03-both-short-3hl' },
  { name: '62-guard-phone', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [420, 900], guard: { blacklist: 'nude', tagged: [60, 7, 8, 100], rating: 'e' }, control: '19-phone-3hl' },
  { name: '63c-simple-right-control', thumbSize: 180, layout: 'simple', banners: 'right', bio: 'Hey its me', hl: [] },
  { name: '63-guard-simple', thumbSize: 180, layout: 'simple', banners: 'right', bio: 'Hey its me', hl: [], guard: { blacklist: 'nude', tagged: [60, 8], rating: 'e' }, control: '63c-simple-right-control' },
  // 1.6.0: the medals / feedback badges block above the statistics
  { name: '64-badges-steam', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], badges: { feedback: 14, withPfp: 4, medals: 7 } },
  { name: '65-badges-nobanner-long', banners: 'none', bio: Array.from({ length: 14 }, (_, i) => para(30, i)).join('\n'), hl: ['square', 'square', 'square', 'square'], badges: { feedback: 20, withPfp: 6, medals: 7 } },
  { name: '66-badges-simple', thumbSize: 180, layout: 'simple', banners: 'right', bio: 'Hey its me', hl: [], badges: { feedback: 9, withPfp: 3, medals: 7 } },
  { name: '67-badges-phone', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [420, 900], badges: { feedback: 16, withPfp: 4, medals: 7 } },
  { name: '68-badges-stats-left', thumbSize: 180, statsSide: 'left', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], badges: { feedback: 10, withPfp: 2, medals: 7 } },
  { name: '69-badges-many-resize', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], resize: [[1366, 768], [1100, 800], [850, 900], [1918, 900]], badges: { feedback: 60, withPfp: 12, medals: 7 } },
  { name: '70-badges-zoom50', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square'], vp: [3836, 1800], badges: { feedback: 25, withPfp: 5, medals: 7 } },
  { name: '71-badges-few', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square'], badges: { feedback: 0, medals: 2 } },
  // 2.1.0: somebody else's profile without medals: the hint with "Fetch medals" / "Scan tag badges" sits on top of the statistics
  { name: '72b-bar-steam', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], bar: true },
  { name: '72c-bar-phone', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [420, 900], bar: true },
  { name: '72d-bar-simple', thumbSize: 180, layout: 'simple', banners: 'right', bio: 'Hey its me', hl: [], bar: true },
  { name: '73-tags-steam', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], badges: { feedback: 10, withPfp: 3, medals: 7, tags: 6 } },
  { name: '74-tags-phone', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [420, 900], badges: { feedback: 12, withPfp: 3, medals: 7, tags: 8 } },
  { name: '75-tags-simple', thumbSize: 180, layout: 'simple', banners: 'right', bio: 'Hey its me', hl: [], badges: { feedback: 6, withPfp: 2, medals: 7, tags: 5 } },
  { name: '76-tags-many-resize', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], resize: [[1366, 768], [1100, 800], [850, 900], [1918, 900]], badges: { feedback: 20, withPfp: 4, medals: 7, tags: 30 } },
  { name: '77-tags-only-no-feedback', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square'], badges: { feedback: 0, medals: 2, tags: 4 } },
  // 1.8.0: the small "Temporary profile" label in the top left corner takes no room (same layout as the control without it)
  { name: '78c-temp-control-steam', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], badges: { feedback: 4, withPfp: 1, medals: 7 } },
  { name: '78-temp-steam', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], badges: { feedback: 4, withPfp: 1, medals: 7 }, temp: true, control: '78c-temp-control-steam' },
  { name: '79c-temp-control-phone', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [420, 900], badges: { feedback: 4, withPfp: 1, medals: 7 } },
  { name: '79-temp-phone', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [420, 900], badges: { feedback: 4, withPfp: 1, medals: 7 }, temp: true, control: '79c-temp-control-phone' },
  // 1.9.0: friend buttons beside the name, the Report button in the menu bar, the comment section under the calendar, styled names
  { name: '80c-social-control', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], loggedOut: true },
  { name: '80-social-steam', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], social: { comments: 3, friends: 12 }, control: '80c-social-control' },
  { name: '81c-social-control-phone', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [420, 900], loggedOut: true },
  { name: '81-social-phone', banners: 'both', bio: 'Hey its me', hl: ['square', 'square', 'square'], vp: [420, 900], social: { comments: 3, friends: 12 }, control: '81c-social-control-phone' },
  { name: '82-social-pager', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square'], social: { comments: 27, friends: 3 } },
  { name: '83c-social-control-simple', thumbSize: 180, layout: 'simple', banners: 'right', bio: 'Hey its me', hl: [], loggedOut: true },
  { name: '83-social-simple', thumbSize: 180, layout: 'simple', banners: 'right', bio: 'Hey its me', hl: [], social: { comments: 2, friends: 0 }, control: '83c-social-control-simple' },
  { name: '84-social-zoom50', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square', 'square'], vp: [3836, 1800], social: { comments: 3, friends: 120 } },
  { name: '85-social-nobanner-resize', banners: 'none', bio: Array.from({ length: 10 }, (_, i) => para(30, i)).join('\n'), hl: ['square', 'square', 'square'], resize: [[1366, 768], [850, 900], [420, 900]], social: { comments: 12, friends: 7 } },
  { name: '86-social-long-text', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square'], vp: [1100, 800], social: { comments: 4, friends: 2, long: true } },
  { name: '87-name-custom', banners: 'both', bio: 'Hey its me', hl: ['square', 'square'], nameStyle: 'custom', social: { comments: 0, friends: 1 } },
  { name: '88-name-custom-phone', banners: 'both', bio: 'Hey its me', hl: ['square', 'square'], vp: [420, 900], nameStyle: 'custom', social: { comments: 0, friends: 1 } },
  { name: '89-name-gradient', banners: 'both', bio: 'Hey its me', hl: ['square', 'square'], nameStyle: 'gradient', social: { comments: 0, friends: 1 } },
  { name: '72-badges-fetch-prompt', thumbSize: 180, banners: 'none', bio: '', hl: [], emptyProfile: true },
  { name: '34-two-half-embeds', banners: 'both', bio: '[embed]\n[embed]', embed: 'big', embedModes: ['half', 'half'], hl: ['square', 'square'] },
  // 2.7.0: the Discord profile (one banner on top, the picture over its edge) and the picture shapes
  { name: '90-discord', thumbSize: 180, layout: 'discord', banners: 'none', bio: 'Hey its me', hl: ['square', 'square', 'square'], extra: DISCORD },
  { name: '91-discord-phone', layout: 'discord', banners: 'none', bio: 'Hey its me', hl: ['square', 'square'], vp: [420, 900], extra: DISCORD },
  { name: '92-discord-square-noimage', thumbSize: 180, layout: 'discord', banners: 'none', bio: 'Hey its me', hl: [], extra: { pfp_shape: 'square', pfp_outline: '#ffaa33' } },
  { name: '93-discord-rounded-social', thumbSize: 180, layout: 'discord', banners: 'none', bio: 'Hey its me', hl: ['square'], extra: { ...DISCORD, pfp_shape: 'rounded', banner_top_ratio: '3:1' }, social: { comments: 2, friends: 4 }, badges: { feedback: 6, withPfp: 2, medals: 7, tags: 5 } },
  { name: '94-discord-zoom50', thumbSize: 180, layout: 'discord', banners: 'none', bio: 'Hey its me', hl: ['square', 'square'], vp: [3836, 1800], extra: DISCORD },
  { name: '95-steam-square', thumbSize: 180, banners: 'both', bio: 'Hey its me', hl: ['square'], extra: { pfp_shape: 'square', pfp_outline: '#33ccaa', pfp_effect: 'ring', pfp_effect_color: '#ff3366' } },
];

async function run() {
  // thumbnails of the recent posts: assorted shapes
  [[901, 400, 600], [902, 900, 500], [903, 700, 700], [904, 300, 900], [905, 1200, 500], [906, 600, 800], [911, 800, 500], [912, 500, 800], [913, 900, 900], [914, 1000, 400], [915, 350, 900], [916, 700, 500]]
    .forEach(([id, w, h]) => reg(id, w, h));
  reg(7, 600, 400, 'banner left');
  reg(8, 600, 2400, 'banner right');
  reg(70, 3000, 2000, 'embed');
  reg(9, 1600, 400, 'banner top');

  const browser = await chromium.launch();
  const failures = [];
  const summary = [];
  const rectsByName = new Map(); // scenario -> rectangles, for the "nothing moved" comparison of the guard scenarios

  for (const sc of SCENARIOS) {
    if (only && !sc.name.includes(only) && !SCENARIOS.some((o) => o.control === sc.name && o.name.includes(only))) continue; // controls of the selected guard scenarios run too
    const [vw, vh] = sc.vp || [1918, 900];
    const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });

    const profile = {
      bio: sc.bio,
      pfp: cdnUrl('original', reg(60, 400, 400, 'pfp'), 'png'),
      banner_left: sc.banners === 'both' || sc.banners === 'left' ? cdnUrl('original', hex(7), 'jpg') : '',
      banner_right: sc.banners === 'both' || sc.banners === 'right' ? cdnUrl('original', hex(8), 'jpg') : '',
      highlights: highlightList(sc.hl, !sc.noText),
      ...(sc.embedModes ? { bio_embeds: sc.embedModes } : {}),
      ...(sc.ratio ? { banner_ratio: sc.ratio } : {}),
      ...(sc.nameStyle === 'custom' ? { name_style: 'custom', name_css: NAME_CUSTOM } : sc.nameStyle === 'gradient' ? { name_style: 'gradient' } : {}),
      ...(sc.layout ? { layout: sc.layout } : {}),
      ...(sc.statsSide ? { stats_side: sc.statsSide } : {}),
      ...(sc.extra || {}),
      ...(sc.guard ? { pfp_src: 'post:60', ...(sc.banners === 'both' || sc.banners === 'left' ? { banner_left_src: 'post:7' } : {}), ...(sc.banners === 'both' || sc.banners === 'right' ? { banner_right_src: 'post:8' } : {}) } : {}),
    };
    const tagsOf = (id) => (sc.guard && sc.guard.tagged.includes(id) ? { tag_string: 'nude 1girl', rating: sc.guard.rating } : { tag_string: 'cat', rating: 'g' });

    await page.route('https://danbooru.donmai.us/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/profile') return route.fulfill({ contentType: 'text/html', body: pageHtml(sc) });
      if (url.pathname === '/dtext_preview') {
        const body = new URLSearchParams(route.request().postData() || '').get('body') || '';
        const embeds = new URLSearchParams(route.request().postData() || '').get('media_embeds') !== 'false';
        const html = body.split('\n').map((l) => {
          if (l === '[embed]' && !embeds) return '<p><a href="/posts/70">post #70</a></p>';
          if (l === '[embed]') return `<article data-type="post" data-id="70" class="dtext-media-embed"><div class="media-embed-image"><a href="/posts/70"><img src="${cdnUrl('720x720', hex(70), 'webp')}" width="720" height="480"></a></div></article>`;
          return `<p>${l.replace(/</g, '&lt;')}</p>`;
        }).join('');
        return route.fulfill({ contentType: 'text/html', body: html });
      }
      if (url.pathname === '/profile.json') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: 1, blacklisted_tags: sc.guard ? sc.guard.blacklist : '' }) });
      const m = /^\/posts\/(\d+)\.json$/.exec(url.pathname);
      if (m) {
        const d = dims.get(hex(Number(m[1])));
        if (!d) return route.fulfill({ status: 404, body: '{}' });
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: Number(m[1]), md5: hex(Number(m[1])), file_ext: 'jpg', ...(sc.guard ? tagsOf(Number(m[1])) : {}), media_asset: { id: Number(m[1]), file_ext: 'jpg', image_width: d[0], image_height: d[1], duration: null, variants: [{ type: '720x720', url: cdnUrl('720x720', hex(Number(m[1])), 'webp'), file_ext: 'webp' }, { type: 'original', url: cdnUrl('original', hex(Number(m[1])), 'jpg'), file_ext: 'jpg' }] } }) });
      }
      return route.fulfill({ status: 404, body: '' });
    });
    await page.route('https://cdn.donmai.us/**', (route) => {
      const md5 = /([0-9a-f]{32})\./.exec(route.request().url());
      if (md5 && MEDAL_ICONS.has(md5[1])) {
        const c = MEDAL_ICONS.get(md5[1]);
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><circle cx="128" cy="128" r="120" fill="${c}" stroke="#fff" stroke-width="8"/><circle cx="128" cy="128" r="80" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="10"/><path d="M128 60 L148 112 L204 112 L158 146 L176 200 L128 168 L80 200 L98 146 L52 112 L108 112 Z" fill="rgba(255,255,255,.85)"/></svg>`;
        return route.fulfill({ contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: svg });
      }
      const d = md5 && dims.get(md5[1]);
      if (!d) return route.fulfill({ status: 404, body: '' });
      const [w, h, c, label] = d;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="${c}"/><rect x="${w * 0.04}" y="${h * 0.04}" width="${w * 0.92}" height="${h * 0.92}" fill="none" stroke="#fff" stroke-width="${Math.max(w, h) / 60}"/><text x="50%" y="50%" fill="#fff" font-size="${Math.max(24, Math.min(w, h) / 8)}" text-anchor="middle" font-family="sans-serif">${label}</text></svg>`;
      route.fulfill({ contentType: 'image/svg+xml', body: svg });
    });
    await page.exposeFunction('__dpcServer', async (method, path, search) => {
      if (path.startsWith('/api/comments/')) {
        if (!sc.social || !sc.social.comments) return JSON.stringify({ ok: true, comments: [], total: 0, page: 1, pages: 1, per_page: 10, comments_on: false });
        return JSON.stringify(makeComments(sc.social.comments, Number(new URLSearchParams(search || '').get('page')) || 1, sc.social.long));
      }
      if (path.startsWith('/api/friends/')) return JSON.stringify(sc.social ? { ok: true, count: sc.social.friends ?? 0, friends_public: false } : { ok: false });
      if (path === '/api/names') {
        const ids = String(new URLSearchParams(search || '').get('ids') || '').split(',');
        const names = {};
        for (const id of ids) if (COMMENT_NAMES[id]) names[id] = COMMENT_NAMES[id];
        return JSON.stringify({ ok: true, names });
      }
      if (path.startsWith('/api/profile/')) {
        const b = sc.badges;
        const feedback = b ? Array.from({ length: b.feedback }, (_, i) => ({ id: 5000 + i, name: 'giver_' + i, ...(i < (b.withPfp || 0) ? { pfp: cdnUrl('original', hex(60), 'png'), pfp_src: 'post:60' } : {}) })) : [];
        const badges = b ? { kind: 'own', user_id: 597558, user_name: 'shibi', updated_at: Math.floor(Date.now() / 1000), stats: { uploads: 41090, approvals: 73363, post_changes: 88715, translated_posts: 1043, flags: 331, joined: '2014-01-01' }, extra: { fell_again: 120 }, feedback } : null;
        if (b && b.medals < 7) { badges.stats = { uploads: 41090, approvals: 100, post_changes: 10, translated_posts: 3, flags: null, joined: '2024-06-01' }; badges.extra = {}; }
        return JSON.stringify({ ok: true, user_name: 'shibi', can_gif: true, can_bgm: false, profile: sc.emptyProfile ? null : profile, ...(sc.temp ? { temp: true } : {}), badges, medal_defs: DEFS, tag_badges: b && b.tags ? makeTagBadges(b.tags) : [] });
      }
      return JSON.stringify({ ok: false });
    });
    // 2.1.0: somebody else's profile gets a bar with "Fetch medals" / "Scan tag badges" (it makes the statistics taller). The scenarios that are not about
    // badges run with the badge block switched off, so they keep measuring what they always measured; the badge scenarios (and the ones named bar) see the bar.
    const withBlock = !!(sc.badges || sc.emptyProfile || sc.temp || sc.bar);
    await page.addInitScript((settings) => { window.__dpcSettings = settings; }, withBlock ? undefined : { showBadges: false });
    await page.addInitScript(() => {
      window.GM_getValue = (k) => (k === 'settings' ? window.__dpcSettings : undefined);
      window.GM_setValue = () => {};
      window.GM_deleteValue = () => {};
      window.GM_registerMenuCommand = () => {};
      window.GM_info = { script: { version: '2.2.0', downloadURL: 'https://gist.githubusercontent.com/x/y/raw/dpc.user.js' } }; // 2.2.1: an older copy, so the version button shows its longest label
      window.GM_xmlhttpRequest = (o) => {
        if (o.url.includes('gist.githubusercontent.com')) { setTimeout(() => o.onload({ status: 200, responseText: '// @version      2.9.0\n' }), 20); return; }
        window.__dpcServer(o.method, new URL(o.url).pathname, new URL(o.url).search).then((t) => o.onload({ status: 200, responseText: t }));
      };
    });
    await page.goto('https://danbooru.donmai.us/profile');
    await page.addScriptTag({ content: SCRIPT });
    try {
      await page.waitForSelector('#dpc-root', { timeout: 8000 });
      if (sc.hl.length && sc.layout !== 'simple') await page.waitForSelector('.dpc-highlights[data-dpc-place]', { timeout: 8000 });
      await page.waitForSelector('#dpc-root[data-dpc-plan]', { timeout: 8000 });
    } catch (e) {
      failures.push(`${sc.name}: profile did not render (${e.message.split('\n')[0]})`);
      await ctx.close();
      continue;
    }
    await page.waitForTimeout(3000); // late images, fonts and the placer's follow-up runs
    await page.addStyleTag({ content: 'html{scroll-behavior:auto!important}' });

    const sizes = [[vw, vh], ...(sc.resize || [])];
    for (let si = 0; si < sizes.length; si++) {
    const [vw, vh] = sizes[si];
    if (si > 0) { await page.setViewportSize({ width: vw, height: vh }); await page.waitForTimeout(1500); }
    const label = si === 0 ? sc.name : `${sc.name} -> resized to ${vw}`;
    const m = await page.evaluate(() => {
      const r = (n) => { if (!n) return null; const b = n.getBoundingClientRect(); return { x: b.left, y: b.top + scrollY, w: b.width, h: b.height, b: b.bottom + scrollY, r: b.right }; };
      const section = document.querySelector('.dpc-highlights');
      return {
        vw: document.documentElement.clientWidth,
        stage: r(document.querySelector('.dpc-stage')),
        root: r(document.querySelector('#dpc-root')),
        main: r(document.querySelector('.dpc-main')),
        bio: r(document.querySelector('.dpc-bio')),
        stats: r(document.querySelector('.dpc-stats')),
        row: r(document.querySelector('.dpc-row')),
        bannerL: r(document.querySelector('.dpc-banner-left')),
        bannerR: r(document.querySelector('.dpc-banner-right')),
        place: section ? section.dataset.dpcPlace : null,
        inBioCol: section ? !!section.closest('.dpc-bio-col') : false,
        section: r(section),
        cards: section ? [...section.children].map(r) : [],
        below: r(document.querySelector('.dpc-hl-below')),
        calendar: r(document.querySelector('.dpc-calendar')),
        tail: r(document.querySelector('.dpc-tail')),
        bar: r(document.querySelector('.dpc-blbar')),
        embeds: document.querySelectorAll('.dpc-bio .dtext-media-embed').length,
        plan: document.querySelector('#dpc-root').dataset.dpcPlan,
        cut: document.querySelector('.dpc-stats').dataset.dpcCut,
        cutBtn: r(document.querySelector('.dpc-stats-more')),
        cutBtnShown: !!document.querySelector('.dpc-stats-more') && getComputedStyle(document.querySelector('.dpc-stats-more')).display !== 'none',
        fill: r(document.querySelector('.dpc-fill')),
        fillIn: !!document.querySelector('.dpc-bio-col > .dpc-fill'),
        fillCfg: document.querySelector('.dpc-fill') ? document.querySelector('.dpc-fill').className : '',
        fillPrivate: document.querySelector('.dpc-fav-private') ? document.querySelector('.dpc-fav-private').innerText : '',
        tabsBar: r(document.querySelector('.dpc-tabs')),
        tabsInFill: !!document.querySelector('.dpc-fill .dpc-tabs'),
        lastRecentBottom: Math.max(0, ...[...document.querySelectorAll('.recent-posts')].filter((n) => n.getBoundingClientRect().height > 0 && !n.closest('#dpc-root')).map((n) => n.getBoundingClientRect().bottom + scrollY)),
        outside: [...document.querySelectorAll('.recent-posts')].filter((n) => !n.closest('#dpc-root') && n.getBoundingClientRect().height > 0).length,
        tailLast: document.querySelector('.dpc-tail') ? [...document.querySelector('.dpc-tail').parentElement.children].slice([...document.querySelector('.dpc-tail').parentElement.children].indexOf(document.querySelector('.dpc-tail')) + 1).every((n) => n.classList.contains('dpc-comments')) : false,
        roundedBanner: document.querySelector('.dpc-banner img') ? getComputedStyle(document.querySelector('.dpc-banner img')).borderTopLeftRadius : null,
        statsText: document.querySelector('.dpc-stats').innerText.includes('Email'),
        up: [...document.querySelectorAll('.user-uploads article')].map((a) => ({ art: r(a), cont: r(a.querySelector('.post-preview-container')), img: r(a.querySelector('img')), score: r(a.querySelector('.post-preview-score')) })),
        fav: [...document.querySelectorAll('.user-favorites article')].map((a) => ({ art: r(a), cont: r(a.querySelector('.post-preview-container')), img: r(a.querySelector('img')), score: r(a.querySelector('.post-preview-score')) })),
        scrollW: document.documentElement.scrollWidth,
        comments: r(document.querySelector('.dpc-comments:not([hidden])')),
        commentItems: [...document.querySelectorAll('.dpc-comments .dpc-cm')].map(r),
        commentNames: [...document.querySelectorAll('.dpc-cm a.user')].map((a) => ({ cls: a.className, ...r(a) })),
        pagerButtons: [...document.querySelectorAll('.dpc-comments .dpc-pager button')].map((b) => b.textContent + (b.classList.contains('dpc-on') ? '*' : '')),
        nameRow: r(document.querySelector('.dpc-name-row')),
        nameEl: r(document.querySelector('.dpc-name')),
        social: r(document.querySelector('.dpc-name-row .dpc-social')),
        socialButtons: [...document.querySelectorAll('.dpc-name-row .dpc-social button')].map((b) => ({ text: b.textContent, ...r(b) })),
        report: r(document.querySelector('#main-menu .dpc-nav-report')),
        menu: r(document.querySelector('#main-menu')),
        menuScrollW: document.querySelector('#main-menu') ? document.querySelector('#main-menu').scrollWidth : 0,
        menuClientW: document.querySelector('#main-menu') ? document.querySelector('#main-menu').clientWidth : 0,
        nameRowOverflow: document.querySelector('.dpc-name-row') ? document.querySelector('.dpc-name-row').scrollWidth - document.querySelector('.dpc-name-row').clientWidth : 0,
        nameLook: document.querySelector('.dpc-name') ? { cls: document.querySelector('.dpc-name').className, before: getComputedStyle(document.querySelector('.dpc-name'), '::before').content, after: getComputedStyle(document.querySelector('.dpc-name'), '::after').content, fill: getComputedStyle(document.querySelector('.dpc-name')).webkitTextFillColor, clip: getComputedStyle(document.querySelector('.dpc-name')).webkitBackgroundClip || getComputedStyle(document.querySelector('.dpc-name')).backgroundClip, bgImage: getComputedStyle(document.querySelector('.dpc-name')).backgroundImage } : null,
      };
    });

    if (process.env.DPC_DEBUG && sc.name.includes(process.env.DPC_DEBUG)) {
      for (let k = 0; k < 4; k++) {
        const d = await page.evaluate(() => { const q = (x) => document.querySelector(x); const b = (n) => (n ? Math.round(n.getBoundingClientRect().bottom + scrollY) : null); return { plan: q('#dpc-root').dataset.dpcPlan, cut: q('.dpc-stats').dataset.dpcCut, statsB: b(q('.dpc-stats')), fillB: b(q('.dpc-fill')), innerScroll: q('.dpc-stats-inner').scrollHeight, badgesH: Math.round(q('.dpc-badges').getBoundingClientRect().height), bioB: b(q('.dpc-bio')), cardsB: b(q('.dpc-highlights')), vw: document.documentElement.clientWidth }; });
        console.log('DEBUG', label, k, JSON.stringify(d));
        await page.waitForTimeout(1200);
      }
    }
    const bad = [];
    const near = (a, b, tol = 1.5) => Math.abs(a - b) <= tol;
    if (si === 0) rectsByName.set(sc.name, { navH: await page.evaluate(() => document.querySelector('nav').getBoundingClientRect().height), stage: m.stage, main: m.main, bio: m.bio, stats: m.stats, bannerL: m.bannerL, bannerR: m.bannerR, section: m.section, tail: m.tail, bar: m.bar });
    if (process.env.NAVDBG) console.log('NAV', sc.name, await page.evaluate(() => { const n = document.querySelector('nav'); return JSON.stringify({ navH: Math.round(n.getBoundingClientRect().height), kids: [...n.querySelectorAll('#main-menu > *')].map((e) => e.tagName + '.' + (e.className || '') + '[' + e.textContent.slice(0,14) + ']@' + Math.round(e.getBoundingClientRect().top) + '/' + Math.round(e.getBoundingClientRect().height) + '/w' + Math.round(e.getBoundingClientRect().width)) }); }));
    // ---- 1.8.0: the "Temporary profile" label ----
    if (sc.temp && si === 0) {
      const t = await page.evaluate(() => {
        const root = document.querySelector('#dpc-root');
        const box = root.querySelector(':scope > .dpc-temp-mark');
        if (!box) return null;
        const sp = box.firstElementChild.getBoundingClientRect();
        const rr = root.getBoundingClientRect();
        return { text: box.textContent, first: root.firstElementChild === box, boxH: box.getBoundingClientRect().height, x: sp.left, right: sp.right, y: sp.top + scrollY, h: sp.height, rootX: rr.left, rootY: rr.top + scrollY, vw: document.documentElement.clientWidth, font: parseFloat(getComputedStyle(box.firstElementChild).fontSize) };
      });
      if (!t) bad.push('temp: no label');
      else {
        if (t.text !== 'Temporary profile') bad.push('temp: wrong text ' + t.text);
        if (!t.first) bad.push('temp: the label is not the first thing of the profile');
        if (t.boxH > 0.5) bad.push('temp: the label box takes room (' + t.boxH + 'px)');
        if (t.x < 0 || t.x - t.rootX > 40) bad.push('temp: not in the left corner (x ' + t.x.toFixed(0) + ', profile starts at ' + t.rootX.toFixed(0) + ')');
        if (t.right > t.vw) bad.push('temp: the label runs off the screen');
        if (t.y < t.rootY - 16 || t.y > t.rootY + 6) bad.push('temp: not at the top (y ' + t.y.toFixed(0) + ', profile starts at ' + t.rootY.toFixed(0) + ')');
        if (t.font > 12) bad.push('temp: the text is not small (' + t.font + 'px)');
      }
      const ctl = rectsByName.get(sc.control);
      if (!ctl) bad.push('temp: control scenario ' + sc.control + ' was not run in this pass (run without a filter)');
      else for (const k of ['stage', 'main', 'bio', 'stats', 'bannerL', 'bannerR', 'section', 'tail']) {
        const a = ctl[k], b = m[k];
        if (!a && !b) continue;
        if (!a || !b) { bad.push(`temp: ${k} exists in only one of the two`); continue; }
        if (['x', 'y', 'w', 'h'].some((d) => Math.abs(a[d] - b[d]) > 2.5)) bad.push(`temp: ${k} moved or changed size (${a.x.toFixed(0)},${a.y.toFixed(0)} ${a.w.toFixed(0)}x${a.h.toFixed(0)} -> ${b.x.toFixed(0)},${b.y.toFixed(0)} ${b.w.toFixed(0)}x${b.h.toFixed(0)})`);
      }
    }
    // ---- 1.9.0: friend buttons, Report in the menu, comments, name looks ----
    if (sc.social) {
      let reportOpen = null;
      {
        // 2.2.0: the nav group "Profile Customizer": opened it stays inside the window and does not make the page scroll sideways; closed again the bar is as tall as before
        const navH = () => page.evaluate(() => document.querySelector('nav').getBoundingClientRect().height);
        const h0 = await navH();
        await page.click('#main-menu .dpc-nav-group');
        await page.waitForTimeout(700);
        const o = await page.evaluate(() => {
          const f = document.querySelector('.dpc-nav-fly');
          const rs = [...f.children].map((c) => c.getBoundingClientRect());
          const rb = document.querySelector('#main-menu .dpc-nav-report');
          const rr = rb ? rb.getBoundingClientRect() : null;
          return { report: rr ? { x: rr.left, r: rr.right } : null, vis: getComputedStyle(f).visibility, n: rs.length, left: Math.min(...rs.map((r) => r.left)), right: Math.max(...rs.map((r) => r.right)), sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, shown: rs.every((r) => r.width > 0 && r.height > 0) };
        });
        if (o.vis !== 'visible' || !o.n) bad.push('nav group: it did not open (' + o.vis + ', ' + o.n + ' buttons)');
        else {
          if (o.left < -1 || o.right > o.vw + 1) bad.push(`nav group: the opened buttons leave the window (${o.left.toFixed(0)}..${o.right.toFixed(0)} of ${o.vw})`);
          if (o.sw > o.vw + 1) bad.push(`nav group: opened, the page scrolls sideways (${o.sw} > ${o.vw})`);
          if (!o.shown) bad.push('nav group: a button of the opened group has no size');
          reportOpen = o.report;
        }
        await page.click('#main-menu .dpc-nav-group');
        await page.waitForTimeout(600);
        const h1 = await navH();
        if (Math.abs(h1 - h0) > 1) bad.push(`nav group: closed again the bar is ${h1}px high instead of ${h0}px`);
      }
      {
        // 2.2.1: the version button (outdated: the longest label, "v2.2.0 → 2.9.0") keeps the bar as tall as it was, and its window stays inside the window of the browser
        const navH = () => page.evaluate(() => document.querySelector('nav').getBoundingClientRect().height);
        await page.waitForFunction(() => /→/.test((document.querySelector('.dpc-nav-version') || {}).textContent || ''), null, { timeout: 4000 }).catch(() => {});
        const h0 = await navH();
        const v = await page.evaluate(() => { const b = document.querySelector('#main-menu .dpc-nav-version'); if (!b) return null; const r = b.getBoundingClientRect(); return { w: r.width, h: r.height, text: b.textContent, old: b.classList.contains('dpc-ver-old') }; });
        if (!v) bad.push('version button: missing in the navigation bar');
        else {
          if (v.w < 5 || v.h < 5) bad.push('version button: has no size');
          if (!v.old || !/→/.test(v.text)) bad.push(`version button: did not show the newer version (${v.text})`);
          await page.click('#main-menu .dpc-nav-version');
          await page.waitForTimeout(500);
          const p = await page.evaluate(() => { const e = document.querySelector('.dpc-ver-pop'); if (!e) return null; const r = e.getBoundingClientRect(); const a = e.querySelector('a.dpc-ver-update'); const ar = a ? a.getBoundingClientRect() : null; return { l: r.left, r: r.right, w: r.width, sw: document.documentElement.scrollWidth, vw: innerWidth, link: !!a, linkR: ar ? ar.right : 0 }; });
          if (!p) bad.push('version window: did not open');
          else {
            if (p.l < -1 || p.r > p.vw + 1) bad.push(`version window: leaves the window (${p.l.toFixed(0)}..${p.r.toFixed(0)} of ${p.vw})`);
            if (p.sw > p.vw + 1) bad.push(`version window: opened, the page scrolls sideways (${p.sw} > ${p.vw})`);
            if (!p.link) bad.push('version window: no Update link although a newer version exists');
            else if (p.linkR > p.vw + 1) bad.push('version window: the Update link is cut off');
          }
          await page.click('#main-menu .dpc-nav-version').catch(() => {});
          await page.waitForTimeout(300);
          const h1 = await navH();
          if (Math.abs(h1 - h0) > 1) bad.push(`version button: closed again the bar is ${h1}px high instead of ${h0}px`);
        }
      }
      await page.waitForFunction((n) => { const b = document.querySelector('.dpc-name-row .dpc-social button'); return b && b.textContent === 'Friends ' + n; }, sc.social.friends, { timeout: 4000 }).catch(() => {});
      if (sc.social.comments) {
        await page.waitForSelector('.dpc-comments:not([hidden]) .dpc-cm', { timeout: 6000 }).catch(() => bad.push('social: the comments did not appear'));
        await page.waitForTimeout(si === 0 ? 800 : 400); // the section lines itself up once it is shown (a resize)
      }
      const c = await page.evaluate(() => {
        const r = (n) => { if (!n) return null; const b = n.getBoundingClientRect(); return { x: b.left, y: b.top + scrollY, w: b.width, h: b.height, r: b.right, b: b.bottom + scrollY }; };
        const q = (x) => document.querySelector(x);
        const lineUp = (sel) => { const n = q(sel); return n ? { x: n.getBoundingClientRect().left } : null; };
        return {
          main: r(q('.dpc-main')), tail: r(q('.dpc-tail')), box: r(q('.dpc-comments:not([hidden])')), items: [...document.querySelectorAll('.dpc-comments .dpc-cm')].map(r),
          heads: [...document.querySelectorAll('.dpc-comments .dpc-cm-head')].map(r), pager: [...document.querySelectorAll('.dpc-comments .dpc-pager button')].map((b) => b.textContent + (b.classList.contains('dpc-on') ? '*' : '')),
          title: q('.dpc-comments h2') ? q('.dpc-comments h2').textContent : '', form: !!q('.dpc-comments textarea'), formNote: q('.dpc-cm-form') ? q('.dpc-cm-form').innerText : '',
          names: [...document.querySelectorAll('.dpc-cm a.user')].map((a) => ({ cls: a.className, w: a.getBoundingClientRect().width })), avatars: [...document.querySelectorAll('.dpc-cm .dpc-av')].map(r),
          vw: document.documentElement.clientWidth, scrollW: document.documentElement.scrollWidth,
          btns: [...document.querySelectorAll('.dpc-name-row .dpc-social button')].map((b) => ({ t: b.textContent, ...r(b) })), social: r(q('.dpc-name-row .dpc-social')), name: r(q('.dpc-name')), nameRow: r(q('.dpc-name-row')),
          report: r(q('#main-menu .dpc-nav-report')), menu: r(q('#main-menu')), menuScroll: q('#main-menu') ? q('#main-menu').scrollWidth - q('#main-menu').clientWidth : 0,
          nameRowOverflow: q('.dpc-name-row') ? q('.dpc-name-row').scrollWidth - q('.dpc-name-row').clientWidth : 0,
          look: q('.dpc-name') ? { cls: q('.dpc-name').className, before: getComputedStyle(q('.dpc-name'), '::before').content, after: getComputedStyle(q('.dpc-name'), '::after').content, fill: getComputedStyle(q('.dpc-name')).webkitTextFillColor, clip: getComputedStyle(q('.dpc-name')).webkitBackgroundClip || getComputedStyle(q('.dpc-name')).backgroundClip, bg: getComputedStyle(q('.dpc-name')).backgroundImage, color: getComputedStyle(q('.dpc-name')).color } : null,
        };
      });
      // the buttons beside the name
      if (c.btns.length !== 2) bad.push(`social: ${c.btns.length} buttons beside the name, expected 2 (Friends, Add friend): ${c.btns.map((b) => b.t).join(' / ')}`);
      else {
        if (c.btns[0].t !== `Friends ${sc.social.friends}`) bad.push(`social: the friends button says "${c.btns[0].t}", expected "Friends ${sc.social.friends}"`);
        for (const b of c.btns) if (b.r > c.vw + 0.5 || b.x < -0.5) bad.push(`social: the button "${b.t}" is outside the window`);
        for (const b of c.btns) if (b.x < c.nameRow.x - 1 || b.r > c.nameRow.r + 1) bad.push(`social: the button "${b.t}" sticks out of the name row (${b.x.toFixed(0)}-${b.r.toFixed(0)} vs ${c.nameRow.x.toFixed(0)}-${c.nameRow.r.toFixed(0)})`);
        const sameLine = c.social.y < c.name.b - 4 && c.social.b > c.name.y + 4;
        if (sameLine && c.social.x < c.name.r - 1) bad.push('social: the buttons overlap the name');
        if (!sameLine && c.social.y < c.name.b - 1) bad.push('social: the buttons wrap in a strange place');
      }
      if (c.nameRowOverflow > 1) bad.push(`social: the name row overflows sideways by ${c.nameRowOverflow}px`);
      // Report in the menu bar
      if (!c.report) bad.push('social: no Report button in the menu bar');
      else {
        // 2.2.0: the Report button lives in the nav group; it is measured while the group is opened (closed, it is clipped away)
        if (!reportOpen || reportOpen.r > c.vw + 0.5 || reportOpen.x < -0.5) bad.push('social: the Report button is outside the window (group opened)');
        if (c.menuScroll > 1) bad.push('social: the menu bar scrolls sideways (' + c.menuScroll + 'px)');
      }
      if (c.scrollW > c.vw + 1) bad.push(`social: the page scrolls sideways (${c.scrollW} > ${c.vw})`);
      // the comment section
      if (sc.social.comments) {
        const total = sc.social.comments;
        const shown = Math.min(10, total);
        if (!c.box) bad.push('social: no comment section');
        else {
          if (c.items.length !== shown) bad.push(`social: ${c.items.length} comments on the page, expected ${shown}`);
          if (c.tail && c.box.y < c.tail.b - 1) bad.push(`social: the comments start above the calendar's end (${c.box.y.toFixed(0)} < ${c.tail.b.toFixed(0)})`);
          if (c.vw > 900 && c.main) {
            if (!near(c.box.x, c.main.x + 20, 3)) bad.push(`social: the comments are not lined up with the bio on the left (${c.box.x.toFixed(0)} vs ${(c.main.x + 20).toFixed(0)})`);
            if (!near(c.box.r, c.main.r - 20, 3)) bad.push(`social: the comments are not lined up with the statistics on the right (${c.box.r.toFixed(0)} vs ${(c.main.r - 20).toFixed(0)})`);
          } else if (c.box.x < -0.5 || c.box.r > c.vw + 0.5) bad.push('social: the comments run out of the window');
          for (const it of c.items) if (it.r > c.box.r + 1 || it.x < c.box.x - 1) bad.push('social: a comment sticks out of its section');
          if (c.items.length > 1) for (let i = 1; i < c.items.length; i++) if (c.items[i].y < c.items[i - 1].b - 1) bad.push('social: comments overlap');
          if (!/Comments \(\d+\)/.test(c.title) || !c.title.includes('(' + total + ')')) bad.push(`social: the title says "${c.title}", expected the number ${total}`);
          if (!c.form && !/passkey/i.test(c.formNote)) bad.push('social: neither a comment form nor the note about the passkey');
          if (c.avatars.some((a) => Math.abs(a.w - 40) > 1)) bad.push('social: a comment picture is not 40px');
          if (!c.names.some((n) => /dpc-nm/.test(n.cls))) bad.push('social: the names in the comments got no look');
          if (total > 10) {
            if (c.pager[0] !== '‹' && c.pager[0] !== '‹*') bad.push('social: the pager has no "previous" arrow: ' + c.pager.join(' '));
            if (!c.pager.includes('1*')) bad.push('social: page 1 is not marked in ' + c.pager.join(' '));
            if (c.pager.some((t) => t.startsWith('‹') && t.endsWith('*'))) bad.push('social: the previous arrow looks like the current page');
            if (c.pager.length !== Math.ceil(total / 10) + 2) bad.push('social: the pager has ' + c.pager.length + ' buttons, expected ' + (Math.ceil(total / 10) + 2) + ': ' + c.pager.join(' '));
          } else if (c.pager.length) bad.push('social: a pager for ' + total + ' comments');
        }
        if (total > 10 && si === 0) {
          const pages = Math.ceil(total / 10);
          await page.locator('.dpc-comments .dpc-pager button', { hasText: new RegExp('^' + pages + '$') }).click();
          await page.waitForTimeout(500);
          const last = await page.evaluate(() => ({ n: document.querySelectorAll('.dpc-comments .dpc-cm').length, cur: [...document.querySelectorAll('.dpc-comments .dpc-pager button.dpc-on')].map((b) => b.textContent) }));
          if (last.n !== total - (pages - 1) * 10) bad.push(`social: page ${pages} shows ${last.n} comments, expected ${total - (pages - 1) * 10}`);
          if (last.cur.join() !== String(pages)) bad.push(`social: page ${pages} is not marked: ` + last.cur.join());
          await page.locator('.dpc-comments .dpc-pager button', { hasText: /^1$/ }).click();
          await page.waitForTimeout(400);
        }
      }
      // a custom or gradient look on the profile's own name
      if (sc.nameStyle === 'custom') {
        if (!/✧/.test(c.look.before) || !/♡/.test(c.look.after)) bad.push(`name look: text before / after the name is missing (${c.look.before} / ${c.look.after})`);
        if (c.nameRow && c.nameRowOverflow > 1) bad.push('name look: the row overflows');
        if (c.look.color !== 'rgb(255, 153, 204)') bad.push('name look: the colour is not the chosen one (' + c.look.color + ')');
      }
      if (sc.nameStyle === 'gradient') {
        if (!/dpc-lv-approver/.test(c.look.cls)) bad.push('name look: no level gradient class on the name (' + c.look.cls + ')');
        if (!/gradient/.test(c.look.bg)) bad.push('name look: no gradient background (' + c.look.bg + ')');
        if (!/transparent|rgba\(0, 0, 0, 0\)/.test(c.look.fill)) bad.push('name look: the text is not filled by the gradient (' + c.look.fill + ')');
      }
      // nothing above the comments moved compared with the same page without friend buttons and comments
      if (sc.control && si === 0) {
        const ctl = rectsByName.get(sc.control);
        if (!ctl) bad.push('social: control scenario ' + sc.control + ' was not run in this pass (run without a filter)');
        else for (const k of ['stage', 'main', 'bio', 'stats', 'bannerL', 'bannerR', 'section']) {
          const a = ctl[k], b = m[k];
          if (!a && !b) continue;
          if (!a || !b) { bad.push(`social: ${k} exists in only one of the two`); continue; }
          // the fake menu of this test page has only four links: on a 420 px phone the extra "API" link of a script page can wrap the menu to a second line (the logged-out control has no such link); that shift of the whole page is not a move of the profile
          const dy = a.w || a.h ? rectsByName.get(sc.name).navH - ctl.navH : 0; // a banner that is not shown has no position to move
          if (['x', 'y', 'w', 'h'].some((d) => Math.abs(a[d] + (d === 'y' ? dy : 0) - b[d]) > 2.5)) bad.push(`social: ${k} moved or changed size next to the control (${a.x.toFixed(0)},${a.y.toFixed(0)} ${a.w.toFixed(0)}x${a.h.toFixed(0)} -> ${b.x.toFixed(0)},${b.y.toFixed(0)} ${b.w.toFixed(0)}x${b.h.toFixed(0)})`);
        }
      }
      if (si === 0 && ['80-social-steam', '81-social-phone', '88-name-custom-phone'].includes(sc.name)) await page.locator('.dpc-header').screenshot({ path: `${out}/${sc.name}-header.png` }).catch(() => {});
      if (si === 0 && sc.social.comments) await page.locator('.dpc-comments').screenshot({ path: `${out}/${sc.name}-comments.png` }).catch(() => {});
    }
    // ---- 1.5.0: the guard (covers, blur) ----
    if (sc.guard && si === 0) {
      await page.waitForSelector('.dpc-g-cover, .dpc-g-veil', { state: 'attached', timeout: 8000 }).catch(() => bad.push('no cover or blur appeared'));
      await page.waitForTimeout(500);
      const g = await page.evaluate(() => {
        const rect = (n) => { const b = n.getBoundingClientRect(); return { x: b.left, y: b.top + scrollY, w: b.width, h: b.height }; };
        const out = [];
        for (const host of document.querySelectorAll('.dpc-g.dpc-g-off, .dpc-g.dpc-g-blur')) {
          const cover = host.querySelector(':scope > .dpc-g-cover, :scope > .dpc-g-veil');
          const media = host.querySelector('img, video');
          out.push({
            what: host.className.split(' ').filter((c) => /^dpc-(pfp|banner|hl-media|g-)/.test(c)).join(' '),
            host: rect(host), cover: cover ? rect(cover) : null,
            fits: cover ? cover.scrollHeight <= cover.clientHeight + 1 && cover.scrollWidth <= cover.clientWidth + 1 : null,
            kind: cover ? cover.className : null,
            mediaHidden: media ? getComputedStyle(media).visibility === 'hidden' : null,
            blurred: media ? getComputedStyle(media).filter.includes('blur') : null,
            loaded: media ? !!media.getAttribute('src') : null,
          });
        }
        return out;
      });
      if (!g.length) bad.push('guard: nothing is hidden or blurred');
      for (const x of g) {
        const nm = x.what;
        if (!x.cover) { bad.push(`guard ${nm}: no cover`); continue; }
        if (Math.abs(x.cover.w - x.host.w) > 1.5 || Math.abs(x.cover.h - x.host.h) > 1.5) bad.push(`guard ${nm}: cover ${x.cover.w.toFixed(0)}x${x.cover.h.toFixed(0)} does not fill its picture ${x.host.w.toFixed(0)}x${x.host.h.toFixed(0)}`);
        if (x.kind.includes('dpc-g-cover') && !x.fits) bad.push(`guard ${nm}: the text of the cover does not fit (${x.host.w.toFixed(0)}x${x.host.h.toFixed(0)})`);
        if (x.kind.includes('dpc-g-cover') && x.mediaHidden === false) bad.push(`guard ${nm}: the picture is still visible under the cover`);
        if (x.kind.includes('dpc-g-cover') && x.loaded) bad.push(`guard ${nm}: a hidden picture was loaded`);
        if (x.kind.includes('dpc-g-veil') && x.blurred === false) bad.push(`guard ${nm}: blur class without a blur`);
      }
      // nothing moved compared with the same page without the guard
      const ctl = rectsByName.get(sc.control);
      if (ctl) {
        for (const k of ['stage', 'main', 'bio', 'stats', 'bannerL', 'bannerR', 'section', 'tail']) {
          let a = ctl[k], b = m[k];
          // the bar at the end of the profile lives inside the tail and its text may wrap differently ("3 hidden" ...): that is content, not layout
          if (k === 'tail' && a && b) { a = { ...a, h: a.h - (ctl.bar ? ctl.bar.h : 0) }; b = { ...b, h: b.h - (m.bar ? m.bar.h : 0) }; }
          if (!a && !b) continue;
          if (!a || !b) { bad.push(`guard: ${k} exists in only one of the two`); continue; }
          if (['x', 'y', 'w', 'h'].some((d) => Math.abs(a[d] - b[d]) > 2.5)) bad.push(`guard: ${k} moved or changed size (${a.x.toFixed(0)},${a.y.toFixed(0)} ${a.w.toFixed(0)}x${a.h.toFixed(0)} -> ${b.x.toFixed(0)},${b.y.toFixed(0)} ${b.w.toFixed(0)}x${b.h.toFixed(0)})`);
        }
      } else bad.push('guard: control scenario ' + sc.control + ' was not run in this pass (run without a filter)');
      // "Unblacklist" shows the picture, the hover button puts it back
      const cover = page.locator('.dpc-pfp .dpc-g-cover button, .dpc-pfp .dpc-g-veil').first();
      if (await cover.count()) {
        await cover.click();
        await page.waitForTimeout(400);
        const shown = await page.evaluate(() => { const pfp = document.querySelector('.dpc-pfp'); const img = pfp.querySelector('img'); return { off: pfp.classList.contains('dpc-g-off'), blur: pfp.classList.contains('dpc-g-blur'), src: !!img.getAttribute('src'), toggle: !!pfp.querySelector('.dpc-g-toggle') }; });
        if (shown.off || shown.blur) bad.push('guard: the profile picture is still covered after "Unblacklist" / click');
        if (!shown.src) bad.push('guard: the profile picture was not loaded after "Unblacklist"');
        if (!shown.toggle) bad.push('guard: no "Blacklist again" button after showing');
        await page.hover('.dpc-pfp');
        await page.waitForTimeout(300);
        const op = await page.evaluate(() => { const t = document.querySelector('.dpc-pfp .dpc-g-toggle'); return t ? getComputedStyle(t).opacity : null; });
        if (op !== '1') bad.push(`guard: the "Blacklist again" button is not visible on hover (opacity ${op})`);
        await page.screenshot({ path: `${out}/${sc.name}-hover.png`, fullPage: true });
        await page.mouse.move(5, 5);
        await page.waitForTimeout(250);
        const t = await page.locator('.dpc-pfp .dpc-g-toggle');
        if (await t.count()) { await t.evaluate((n) => n.click()); await page.waitForTimeout(250); }
        const again = await page.evaluate(() => { const p = document.querySelector('.dpc-pfp'); return p.classList.contains('dpc-g-off') || p.classList.contains('dpc-g-blur'); });
        if (!again) bad.push('guard: "Blacklist again" did not cover the picture again');
      }
      // the bar at the bottom
      const bar = await page.evaluate(() => { const b = document.querySelector('.dpc-blbar'); return b ? { text: b.innerText, shown: getComputedStyle(b).display !== 'none' } : null; });
      if (!bar || !bar.shown) bad.push('guard: no bar at the bottom of the profile');
    }
    // ---- 1.6.0: medals and feedback badges ----
    if (sc.badges || sc.emptyProfile) {
      await page.waitForTimeout(si === 0 ? 800 : 0); // the shine masks are decided after the icons were tested for CORS
      const g = await page.evaluate(() => {
        const box = document.querySelector('.dpc-badges');
        if (!box) return null;
        const stats = document.querySelector('.dpc-stats');
        const inner = document.querySelector('.dpc-stats-inner');
        const rect = (n) => { const b = n.getBoundingClientRect(); return { x: b.left, y: b.top + scrollY, w: b.width, h: b.height, r: b.right, b: b.bottom + scrollY }; };
        const face = (f) => { const img = f.querySelector('img'); return { cls: f.className, anim: getComputedStyle(f, '::after').animationName, filter: getComputedStyle(img).filter, loaded: img.complete && img.naturalWidth > 0 }; };
        return {
          hidden: box.hidden, box: rect(box), stats: rect(stats), inner: rect(inner), first: stats.firstElementChild === box, order: box.nextElementSibling === inner,
          medals: [...box.querySelectorAll('.dpc-medal')].map(rect), givers: [...box.querySelectorAll('.dpc-fb-item')].map(rect), more: !!box.querySelector('.dpc-fb-more'),
          overflowX: box.scrollWidth > box.clientWidth + 1, button: !!box.querySelector('button.dpc-reveal'), text: box.innerText,
          faces: [...box.querySelectorAll('.dpc-medal-face')].map(face), masked: box.querySelectorAll('.dpc-shine-masked').length,
          pics: [...box.querySelectorAll('.dpc-fb-pic img, .dpc-fb-item > img')].map((i) => i.complete && i.naturalWidth > 0),
        };
      });
      if (!g) bad.push('badges: no block');
      else if (sc.emptyProfile) {
        if (g.hidden) bad.push('badges: the "Fetch medals" prompt is hidden');
        if (!g.button || !/Fetch medals/.test(g.text)) bad.push('badges: no "Fetch medals" button');
        if (!g.first || !g.order) bad.push('badges: the prompt is not above the statistics');
      } else {
        if (g.hidden) bad.push('badges: the block is hidden');
        if (!g.first || !g.order) bad.push('badges: the block is not the first thing in the statistics panel, right above the statistics');
        if (g.box.x < g.stats.x - 1 || g.box.r > g.stats.r + 1) bad.push(`badges: block sticks out of the statistics panel (${g.box.x.toFixed(0)}-${g.box.r.toFixed(0)} vs ${g.stats.x.toFixed(0)}-${g.stats.r.toFixed(0)})`);
        if (g.inner.y < g.box.b - 1) bad.push('badges: the statistics start inside the block');
        if (g.overflowX) bad.push('badges: horizontal overflow inside the block');
        if (g.medals.length !== sc.badges.medals + (sc.badges.tags || 0)) bad.push(`badges: ${g.medals.length} medals and tag badges, expected ${sc.badges.medals + (sc.badges.tags || 0)}`);
        for (const r of g.medals) {
          if (Math.abs(r.w - 38) > 1 || Math.abs(r.h - 38) > 1) bad.push(`badges: a medal is ${r.w.toFixed(0)}x${r.h.toFixed(0)}, expected 38x38`);
          if (r.r > g.box.r + 1 || r.x < g.box.x - 1) bad.push('badges: a medal sticks out of the block');
        }
        const shown = Math.min(sc.badges.feedback, 36);
        if (g.givers.length !== shown) bad.push(`badges: ${g.givers.length} feedback badges, expected ${shown}`);
        if ((sc.badges.feedback > 36) !== g.more) bad.push('badges: the "+N more" button is ' + (g.more ? 'there without need' : 'missing'));
        for (const r of g.givers) {
          if (Math.abs(r.w - 28) > 1 || Math.abs(r.h - 28) > 1) bad.push(`badges: a feedback badge is ${r.w.toFixed(0)}x${r.h.toFixed(0)}, expected 28x28`);
          if (r.r > g.box.r + 1) bad.push('badges: a feedback badge sticks out of the block');
        }
        if (!g.faces.every((f) => f.loaded)) bad.push('badges: a medal icon did not load');
        if (!g.pics.every(Boolean)) bad.push('badges: a feedback picture did not load');
        const shining = g.faces.filter((f) => f.cls.split(' ').includes('dpc-shine'));
        const tagShine = sc.badges.tags ? makeTagBadges(sc.badges.tags).filter((t) => ['top1', 'top3', 'top10'].includes(t.tier)).length : 0;
        const wantShine = (sc.badges.medals === 7 ? 6 : 1) + tagShine; // levels 3 and 4 shine (flagger is level 2, oldge is level 1 in the second case); so do the top 10, 3 and 1 tag badges
        if (shining.length !== wantShine) bad.push(`badges: ${shining.length} medals shine, expected ${wantShine}`);
        if (shining.some((f) => f.anim !== 'dpc-shine')) bad.push('badges: a level 3-4 medal has no shine animation');
        if (si === 0 && g.masked !== shining.length) bad.push(`badges: the shine follows the icon shape on ${g.masked} of ${shining.length} medals (CORS-enabled icons should all get the mask)`);
        for (const f of g.faces) if (/dpc-lv[234]/.test(f.cls) && f.filter === 'none') bad.push('badges: a tinted medal (level 2-4, one icon) has no colour filter');
        if (sc.badges.tags) {
          // 1.7.0: the tag badges: sections in order, effects by tier, same size as the medals
          const t = await page.evaluate(() => {
            const box = document.querySelector('.dpc-badges');
            const clean = (h) => h.textContent.replace(/\s*\(\d+\)$/, '');
            return {
              heads: [...box.querySelectorAll('.dpc-bt')].map(clean),
              items: [...box.querySelectorAll('.dpc-tbadge')].map((b) => ({ tier: b.dataset.tier, filter: getComputedStyle(b.querySelector('img')).filter, shine: b.querySelector('.dpc-medal-face').classList.contains('dpc-shine'), section: clean(b.closest('.dpc-tsec').querySelector('.dpc-bt')) })),
            };
          });
          const want = makeTagBadges(sc.badges.tags);
          if (t.items.length !== want.length) bad.push(`tag badges: ${t.items.length} shown, expected ${want.length}`);
          for (const it of t.items) {
            const ring = ['top3', 'top1'].includes(it.tier);
            if (ring && !/drop-shadow/.test(it.filter)) bad.push(`tag badges: a ${it.tier} badge has no glow`);
            if (!ring && it.filter !== 'none') bad.push(`tag badges: a ${it.tier} badge has a glow it should not have (${it.filter})`);
            if (it.shine !== ['top1', 'top3', 'top10'].includes(it.tier)) bad.push(`tag badges: a ${it.tier} badge ${it.shine ? 'shines' : 'does not shine'}`);
          }
          const at = (n) => t.heads.indexOf(n);
          // 2.2.0: one section per category, in the order artist, copyright, character (general / meta / honorary are not in these fixtures)
          if (!(at('Achievement medals') < at('Copyright badges') && at('Copyright badges') < at('Character badges'))) bad.push('tag badges: the sections are not in the order medals, copyright, character: ' + t.heads.join(' / '));
          if (at('Feedback badges') >= 0 && at('Feedback badges') < Math.max(at('Artist badges'), at('Copyright badges'), at('Character badges'))) bad.push('tag badges: the feedback badges come before the tag badges');
          if ((want.some((w) => w.category === 'artist')) !== (at('Artist badges') >= 0)) bad.push('tag badges: the "Artist badges" section does not match the data');
          if (at('Artist badges') >= 0 && !(at('Achievement medals') < at('Artist badges') && at('Artist badges') < at('Copyright badges'))) bad.push('tag badges: the artist section is not between the medals and the copyright badges: ' + t.heads.join(' / '));
          if (at('Other badges') >= 0) bad.push('tag badges: an "Other badges" section appeared although every fixture badge has a category');
          if (si === 0 && ['73-tags-steam', '74-tags-phone', '76-tags-many-resize'].includes(sc.name)) await page.locator('.dpc-badges').screenshot({ path: `${out}/${sc.name}-badges.png` });
        }
        // the hover box of the first and the last medal stays inside the window and is not cut off by a parent
        for (const which of [0, -1]) {
          const loc = page.locator('.dpc-badges .dpc-medal').nth(which);
          if (!(await loc.count())) break;
          await loc.hover();
          await page.waitForTimeout(250);
          const t = await loc.evaluate((n) => {
            const tip = n.querySelector('.dpc-tip');
            const b = tip.getBoundingClientRect();
            const cs = getComputedStyle(tip);
            let clipped = null;
            for (let a = tip.parentElement; a && a !== document.documentElement; a = a.parentElement) {
              const o = getComputedStyle(a);
              if (o.overflowX === 'visible' && o.overflowY === 'visible') continue;
              const r = a.getBoundingClientRect();
              if (b.left < r.left - 1 || b.right > r.right + 1 || b.top < r.top - 1) { clipped = a.className || a.tagName; break; }
            }
            return { l: b.left, r: b.right, display: cs.display, vw: document.documentElement.clientWidth, clipped, text: tip.innerText.replace(/\s+/g, ' ') };
          });
          if (t.display === 'none') bad.push('badges: the hover box does not show');
          if (t.l < 0 || t.r > t.vw) bad.push(`badges: the hover box is outside the window (${t.l.toFixed(0)}-${t.r.toFixed(0)} of ${t.vw})`);
          if (t.clipped) bad.push(`badges: the hover box is cut off by ${t.clipped}`);
          if (si === 0 && which === 0 && ['64-badges-steam', '67-badges-phone'].includes(sc.name)) await page.screenshot({ path: `${out}/${sc.name}-tip.png`, clip: { x: Math.max(0, g.box.x - 20), y: Math.max(0, g.box.y - 60), width: Math.min(vw, g.box.w + 40), height: Math.min(400, g.box.h + 80) }, fullPage: true });
          await page.mouse.move(2, 2);
        }
        // the shine, frozen at three moments of the first sweep (it should travel from the bottom right to the top left)
        if (si === 0 && sc.name === '64-badges-steam') {
          for (const t of [90, 200, 310]) {
            await page.evaluate((ms) => document.getAnimations().forEach((a) => { if (a.animationName === 'dpc-shine') { a.pause(); a.currentTime = ms; } }), t);
            await page.locator('.dpc-badges .dpc-medals').screenshot({ path: `${out}/${sc.name}-shine-${t}.png` });
          }
          await page.evaluate(() => document.getAnimations().forEach((a) => { if (a.animationName === 'dpc-shine') a.play(); }));
        }
      }
    }
    const stageBottom = m.stage.b;
    const contentBottom = Math.max(m.bio.b, m.stats.b);
    const wide = vw > 900;
    if (errors.length) bad.push('page errors: ' + errors.join(' | '));
    if (m.statsText) bad.push('email row is visible');
    if (m.scrollW > vw + 1) {
      bad.push(`horizontal scroll (${m.scrollW} > ${vw})`);
      if (process.env.DPC_WIDE) {
        const off = await page.evaluate((limit) => [...document.querySelectorAll('body *')].map((n) => ({ n, r: n.getBoundingClientRect() })).filter((x) => x.r.width > 0 && x.r.right > limit + 1).slice(0, 12).map((x) => `${x.n.tagName}.${String(x.n.className).slice(0, 40)}#${x.n.id} right=${Math.round(x.r.right)} w=${Math.round(x.r.width)} text=${(x.n.textContent || '').slice(0, 30)}`), vw);
        console.log('WIDE', sc.name, JSON.stringify(off, null, 1));
      }
    }
    // banners end exactly where the stage (and the statistics) end
    for (const [nm, b] of [['left', m.bannerL], ['right', m.bannerR]]) {
      if (!b) continue;
      if (!wide) continue;
      if (!near(b.b, stageBottom)) bad.push(`${nm} banner bottom ${b.b.toFixed(1)} != stage bottom ${stageBottom.toFixed(1)}`);
      if (!near(b.y, m.stage.y)) bad.push(`${nm} banner top ${b.y.toFixed(1)} != stage top ${m.stage.y.toFixed(1)}`);
    }
    const isBeside = !!m.place && m.place.startsWith('beside');
    if (wide && !near(stageBottom, contentBottom + 0, 1.5) && !isBeside) bad.push(`stage bottom ${stageBottom.toFixed(1)} != content bottom ${contentBottom.toFixed(1)}`);
    // banners: as tall as the stage, shaped by their ratio (default 1:2), never wider than their side (1/5 of the page), hugging the profile
    if (wide) {
      const ratio = { '1:4': 0.25, '1:3': 1 / 3, '1:2': 0.5, '2:3': 2 / 3, '1:1': 1 }[sc.ratio || '1:2'];
      const slot = m.vw / 5;
      const only = !!m.bannerL !== !!m.bannerR;
      const slotNow = only ? m.vw / 5 : slot;
      for (const [nm, b] of [['left', m.bannerL], ['right', m.bannerR]]) {
        if (!b) continue;
        const want = Math.min(slotNow, m.stage.h * ratio);
        if (Math.abs(b.w - want) > 2.5) bad.push(`${nm} banner is ${b.w.toFixed(0)}px wide, expected ${want.toFixed(0)} (ratio ${sc.ratio || '1:2'}, stage ${m.stage.h.toFixed(0)}px tall)`);
        if (b.w > slotNow + 1) bad.push(`${nm} banner wider than its side of the page`);
      }
      if (m.bannerL && !near(m.bannerL.r, m.main.x, 1.5)) bad.push('left banner does not touch the profile column');
      if (m.bannerR && sc.layout !== 'simple' && !near(m.bannerR.x, m.main.r, 1.5)) bad.push('right banner does not touch the profile column');
    }
    // statistics panel never gets pushed by the highlights
    if (isBeside) {
      const first = m.cards[0];
      if (!m.inBioCol) bad.push('beside, but not in the bio column');
      if (m.section.b > m.stats.b + 1) bad.push(`highlights (${m.section.b.toFixed(1)}) go below the statistics bottom (${m.stats.b.toFixed(1)})`);
      if (!near(first.x, m.bio.x)) bad.push('highlights do not start at the bio left edge');
      const gap = m.section.y - m.bio.b;
      if (gap < 8 || gap > 24) bad.push(`gap between bio and highlights is ${gap.toFixed(1)}`);
      if (!near(stageBottom, m.stats.b, 1.5)) bad.push(`stage bottom ${stageBottom.toFixed(1)} != stats bottom ${m.stats.b.toFixed(1)}`);
      if (m.section.r > m.bio.r + 1) bad.push('highlights stick out of the bio column');
      if (m.place === 'beside-stretch' && !near(m.stats.b, m.section.b, 1.5)) bad.push(`statistics (${m.stats.b.toFixed(1)}) did not stretch to the bottom of the highlights (${m.section.b.toFixed(1)})`);
      // all highlights in one row when there are 4 or fewer (that is the preference), unless the bio column is far too narrow
      const rows = new Set(m.cards.map((c) => Math.round(c.y)));
      if (m.cards.length <= 4 && m.bio.w >= m.cards.length * 130 + (m.cards.length - 1) * 14 && rows.size > 1) bad.push(`highlights are in ${rows.size} rows although one row would fit`);
    } else if (m.place === 'below') {
      if (m.section.y < stageBottom - 1) bad.push('highlights below, but overlap the stage');
      const lm = m.section.x, rm = m.vw - m.section.r;
      if (wide && Math.abs(lm - rm) > 3 && !(m.root && Math.abs(m.root.x) > 1)) bad.push(`highlights not centred (${lm.toFixed(0)} vs ${rm.toFixed(0)})`);
      if (m.section.r > m.vw + 1) bad.push('highlights wider than the window');
      const heights = m.cards.map((c) => c.h);
      if (Math.max(...heights) - Math.min(...heights) > 1) bad.push('cards in a row have different heights');
    }
    // no card overlaps the statistics panel or the banners
    for (const c of m.cards) {
      const overlapX = c.x < m.stats.x + m.stats.w && c.r > m.stats.x;
      const overlapY = c.y < m.stats.b && c.b > m.stats.y;
      if (overlapX && overlapY) bad.push('a highlight overlaps the statistics');
      for (const b of [m.bannerL, m.bannerR]) if (b && wide && c.x < b.r && c.r > b.x && c.y < b.b && c.b > b.y) bad.push('a highlight overlaps a banner');
    }
    // ---- layout presets, the gap under the bio (1.4.0) ----
    if (wide) {
      const slot = m.vw / 5;
      // the profile sits in the middle 3/5 whether banners exist or not; the simple layout keeps it at the left
      if (sc.layout === 'simple') {
        if (m.bannerL) bad.push('simple layout shows a left banner');
        if (!near(m.main.x, m.root.x, 1.5)) bad.push(`simple: profile is not at the left (${m.main.x.toFixed(0)})`);
        if (!near(m.main.w, slot * 3, 2)) bad.push(`simple: profile is ${m.main.w.toFixed(0)}px wide, expected ${(slot * 3).toFixed(0)}`);
        if (m.bannerR && !near(m.bannerR.x, m.root.x + slot * 4, 2)) bad.push(`simple: right banner starts at ${m.bannerR.x.toFixed(0)}, expected ${(m.root.x + slot * 4).toFixed(0)} (an empty slot between)`);
        if (m.section) bad.push('simple layout shows highlights');
        if (document_embeds(m)) bad.push('simple layout shows bio embeds');
      } else {
        if (!near(m.main.w, slot * 3, 2)) bad.push(`profile is ${m.main.w.toFixed(0)}px wide, expected ${(slot * 3).toFixed(0)} (3/5 of the page, banners or not)`);
        if (!near(m.main.x - m.root.x, slot, 2)) bad.push(`profile is not centred (starts ${(m.main.x - m.root.x).toFixed(0)} from the left)`);
      }
      if (sc.statsSide === 'left' && !(m.stats.x < m.bio.x)) bad.push('statistics are not on the left of the bio');
      if (sc.statsSide !== 'left' && !(m.stats.x > m.bio.x)) bad.push('statistics are not on the right of the bio');
      // the calendar is the last thing on the page, aligned with the profile
      if (!m.tailLast) bad.push('calendar is not the last element of the page (only the comment section may follow)');
      if (m.tail && m.lastRecentBottom && m.tail.y < m.lastRecentBottom - 1) bad.push(`calendar (${m.tail.y.toFixed(0)}) is above the last uploads/favorites (${m.lastRecentBottom.toFixed(0)})`);
      if (m.tail && m.tail.y < m.stage.b - 1) bad.push('calendar overlaps the profile');
      if (m.tail && !near(m.tail.x, m.main.x + 20, 3)) bad.push(`calendar is not aligned with the profile (${m.tail.x.toFixed(0)} vs ${(m.main.x + 20).toFixed(0)})`);
      if (sc.expectPlan && !String(m.plan).startsWith(sc.expectPlan)) bad.push(`plan is "${m.plan}", expected "${sc.expectPlan}"`);
      if (String(m.plan).startsWith('fill')) {
        if (!m.fillIn) bad.push('fill block is not in the bio column');
        const left = m.section && m.place && m.place.startsWith('beside') ? m.section : m.bio;
        const g = m.fill.y - left.b;
        if (g < 8 || g > 24) bad.push(`gap between the bio side and the fill block is ${g.toFixed(1)}`);
        if (m.fill.b > m.stats.b + 1.5) bad.push(`fill block (${m.fill.b.toFixed(1)}) sticks out below the statistics (${m.stats.b.toFixed(1)})`);
        if (!near(m.stats.b, m.stage.b, 1.5)) bad.push('statistics do not end where the stage ends');
        if (m.cut) {
          // A tall medals / badges block above the statistics holds the cut at its floor (90 px): the panel may then end lower than the fill block, never higher.
          const atFloor = Number(m.cut) === 90 && m.stats.b > m.fill.b;
          if (!atFloor && !near(m.stats.b, m.fill.b, 2)) bad.push(`statistics are cut to ${m.stats.b.toFixed(1)}, fill block ends at ${m.fill.b.toFixed(1)}`);
          if (!m.cutBtnShown) bad.push('statistics are cut but there is no "show all" button');
        } else if (m.stats.b - m.fill.b > 12) bad.push(`${(m.stats.b - m.fill.b).toFixed(0)}px of the statistics are left uncovered under the fill block, not cut`);
        if (m.outside) bad.push(`${m.outside} uploads/favorites section(s) are shown twice (also at the bottom of the page)`);
        if (m.fillCfg.includes('dpc-fill-tabs') && !m.tabsInFill) bad.push('switch config without the switch');
        if (m.fillCfg.includes('dpc-fill-both') && m.tabsInFill) bad.push('both rows shown, but also a switch');
        // 6 thumbnails per row inside the bio column
        for (const [nm, list] of [['uploads', m.up], ['favorites', m.fav]]) {
          const vis = list.filter((a) => a.art.w > 0);
          if (!vis.length) continue;
          if (vis.length !== 6) bad.push(`${nm}: ${vis.length} thumbnails in the fill block`);
          if (new Set(vis.map((a) => Math.round(a.art.y))).size !== 1) bad.push(`${nm}: not in one row inside the fill block`);
          if (vis[0].art.x < m.bio.x - 1 || vis[5].art.r > m.bio.r + 1) bad.push(`${nm}: thumbnails stick out of the bio column`);
          vis.forEach((a, i) => { if (a.img.w > a.art.w + 1 || a.img.h > a.cont.h + 1) bad.push(`${nm} #${i}: thumbnail bigger than its cell (${a.img.w.toFixed(0)}x${a.img.h.toFixed(0)} in ${a.art.w.toFixed(0)}x${a.cont.h.toFixed(0)})`); });
        }
        if (m.fillPrivate && !/private/i.test(m.fillPrivate)) bad.push('private favorites row has no text');
      } else if (m.plan === 'tabs') {
        if (!m.tabsBar) bad.push('tabs mode without the switch');
        const shown = [m.up, m.fav].filter((l) => l.length && l[0].art.w > 0).length;
        if (shown !== 1) bad.push(`tabs mode shows ${shown} of uploads/favorites, expected one`);
        if (m.tabsBar && !near(m.tabsBar.x, m.main.x + 20, 3)) bad.push('switch is not aligned with the profile');
      } else if (m.cut && m.plan === 'plain') {
        if (!near(m.stats.b, (m.section && m.place && m.place.startsWith('beside') ? m.section.b : m.bio.b), 2.5)) bad.push(`small gap: statistics are cut to ${m.stats.b.toFixed(1)} but the left side ends at ${(m.section && m.place && m.place.startsWith('beside') ? m.section.b : m.bio.b).toFixed(1)}`);
        if (!m.cutBtnShown) bad.push('statistics are cut but there is no "show all" button');
        if (!m.up.length || m.up[0].art.w <= 0) bad.push('small gap: uploads are not at the bottom of the page');
      }
      if (!m.cut && m.cutBtnShown) bad.push('"show all" button visible without a cut');
    }
    // uploads / favorites at the bottom of the page: 6 equal columns, centred thumbnails, lined up with the profile
    const atBottom = !String(m.plan).startsWith('fill');
    if (vw >= 1000 && atBottom) {
      for (const [nm, list] of [['uploads', m.up], ['favorites', m.fav]]) {
        if (!list.length || list[0].art.w <= 0) continue; // hidden by the switch, or private / none
        const xs = list.map((a) => a.art.x);
        const ys = list.map((a) => a.score.y);
        if (new Set(xs.map((x) => Math.round(x))).size !== 6) bad.push(`${nm}: not 6 distinct columns`);
        if (Math.max(...ys) - Math.min(...ys) > 1) bad.push(`${nm}: score lines are not aligned`);
        const pitch = xs.slice(1).map((x, i) => x - xs[i]);
        if (Math.max(...pitch) - Math.min(...pitch) > 1.5) bad.push(`${nm}: uneven column spacing`);
        list.forEach((a, i) => {
          const dy = (a.img.y + a.img.h / 2) - (a.cont.y + a.cont.h / 2);
          const dx = (a.img.x + a.img.w / 2) - (a.art.x + a.art.w / 2);
          if (Math.abs(dy) > 2) bad.push(`${nm} #${i}: thumbnail not vertically centred (${dy.toFixed(1)})`);
          if (Math.abs(dx) > 2) bad.push(`${nm} #${i}: thumbnail not horizontally centred (${dx.toFixed(1)})`);
        });
        // lined up with the profile (inside its 20px padding), not the whole page
        const padL = 20;
        if (xs[0] < m.main.x + padL - 2) bad.push(`${nm} start left of the profile (${xs[0].toFixed(0)} < ${(m.main.x + padL).toFixed(0)})`);
        if (list[5].art.x + list[5].art.w > m.main.r - padL + 2) bad.push(`${nm} stick out right of the profile`);
        if (xs[0] > m.main.x + padL + 40) bad.push(`${nm} are not at the left of the profile`);
      }
      if (m.up.length && m.fav.length && m.up[0].art.w > 0 && m.fav[0].art.w > 0) m.up.forEach((a, i) => { if (Math.abs(a.art.x - m.fav[i].art.x) > 1) bad.push('uploads and favorites columns differ'); });
    }

    await page.screenshot({ path: `${out}/${sc.name}${si ? '-r' + vw : ''}.png`, fullPage: true });
    summary.push(`${label.padEnd(36)} ${String(vw).padStart(4)}px  plan=${String(m.plan).padEnd(10)} cut=${String(m.cut || '-').padEnd(4)} place=${String(m.place).padEnd(13)} ${isBeside ? `cards=${m.cards.length} w=${Math.round(m.cards[0].w)} ` : m.cards.length ? `cards=${m.cards.length} w=${Math.round(m.cards[0].w)} ` : ''}stage ${Math.round(m.stage.h)}px bio ${Math.round(m.bio.h)} stats ${Math.round(m.stats.h)}${bad.length ? '  <-- ' + bad.length + ' problem(s)' : ''}`);
    for (const b of bad) failures.push(`${label}: ${b}`);
    }
    await ctx.close();
  }
  await browser.close();
  console.log(summary.join('\n'));
  if (failures.length) {
    console.log('\nPROBLEMS:\n' + failures.map((f) => ' - ' + f).join('\n'));
    process.exitCode = 1;
  } else console.log('\nAll layout checks passed.');
}

run();
