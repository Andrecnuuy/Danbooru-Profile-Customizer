// Prints the answers of the server's own functions for fixed inputs (JSON). test_scan.py checks that dpc_scan.py gives the same.
import { parseReportHtml, parseReportJson, parseStatsHtml, placeIn, relatedItems, statsFrom, leadersOf } from '../../server/src/scanner.js';
import { DEFAULT_RULES, pickCandidates, uploaderBounds, needFor, lowestFor, HONORARY_PERCENT, censusBounds, mergeBounds } from '../../server/src/tagrules.js';

const rules = JSON.parse(JSON.stringify(DEFAULT_RULES));
const related = {
  copyright: { related_tags: [
    { frequency: 0.5, tag: { name: 'blue_archive', post_count: 100000 } },
    { frequency: 0.001, tag: { name: 'mostly_other', post_count: 90000 } },
    { frequency: 0.2, tag: { name: 'tiny_series', post_count: 400 } },
    { frequency: 0.5, tag: { name: 'rare_commentary_x', post_count: 5000 } },
    { frequency: 30, tag: { name: 'percent_style', post_count: 7000 } },
    { tag: { name: 'no_frequency', post_count: 50000 } },
    { frequency: 0.15, tag: { name: 'small_total', post_count: 800 } },
  ] },
  general: [['1girl', 0.9], { frequency: 0.8, tag: { name: 'solo', post_count: 9000000 } }, { frequency: 0.12, tag: { name: 'bunny_ears', post_count: 40000 } }],
};
const statsHtml = `<html><table class="user-statistics"><tr><th>Join Date</th><td>2014-03-02 (12 years ago)</td></tr><tr><th>Uploads</th><td><a href="#">12,345</a></td></tr>
<tr><th>Post Changes</th><td>2,100</td></tr><tr><th>Note Changes</th><td>40 in 12 posts</td></tr><tr><th>Approvals</th><td>9</td></tr>
<tr><th>Level</th><td>Contributor</td></tr><tr><th>Deleted Posts</th><td>25 (0.79% of all uploads)</td></tr><tr><th>Favorites</th><td>65928</td></tr>
<tr><th>Votes</th><td><a>65961</a> posts, <a>75</a> comments, <a>38</a> forum posts</td></tr><tr><th>Favorite Groups</th><td>13</td></tr><tr><th>Wiki Page Changes</th><td>57</td></tr>
<tr><th>Artist Changes</th><td>554</td></tr><tr><th>Commentary Changes</th><td>2963</td></tr><tr><th>Pool Changes</th><td>45</td></tr><tr><th>Forum Posts</th><td>44</td></tr>
<tr><th>Comments</th><td>198 in 176 posts</td></tr><tr><th>Appeals</th><td>309</td></tr><tr><th>Feedback</th><td>positive:1 neutral:1 negative:0</td></tr>
<tr><th>Previous Names</th><td><a href="/a">old_one</a>, <a href="/b">older</a></td></tr></table></html>`;
const reportJson = [
  { uploader: { id: 5, name: 'First One' }, posts: 900 }, { uploader: { id: 6, name: 'second' }, posts: 700 }, { uploader_id: 7, name: 'third', count: 650 },
  ...Array.from({ length: 12 }, (_, i) => ({ uploader: { id: 100 + i, name: 'u' + i }, posts: 600 - i * 10 })),
];
const reportHtml = `<table><tbody><tr><td><a href="/users/5">First One</a></td><td>900</td></tr><tr><td><a href="/users/6">second</a></td><td>1,700</td></tr><tr><td>plain</td><td>40</td></tr></tbody></table>`;
const rows = parseReportJson(reportJson).sort((a, b) => b.count - a.count);
const tieRows = [{ id: 1, name: 'a', count: 900 }, { id: 2, name: 'b', count: 700 }, { id: 3, name: 'c', count: 700 }, { id: 4, name: 'd', count: 700 }, { id: 5, name: 'e', count: 100 }];
const out = {
  need: [needFor(rules, 'general', 100000), needFor(rules, 'general', 10), needFor(rules, 'artist', null), needFor(rules, 'copyright', 5)],
  lowest: CATEGORIESOF().map((c) => lowestFor(rules, c)),
  pick: {
    copyright: pickCandidates(rules, 'copyright', relatedItems(related.copyright), 12345),
    copyright_slack: pickCandidates(rules, 'copyright', relatedItems(related.copyright), 12345, { slack: 0.4 }),
    general: pickCandidates(rules, 'general', relatedItems(related.general), 12345),
    nouploads: pickCandidates(rules, 'copyright', relatedItems(related.copyright), 0),
  },
  related: relatedItems(related.copyright),
  related_general: relatedItems(related.general),
  stats: statsFrom(parseStatsHtml(statsHtml)),
  report_json: parseReportJson(reportJson),
  report_html: parseReportHtml(reportHtml),
  report_bad: [parseReportJson({ nope: 1 }), parseReportJson([]), parseReportHtml('<p>nothing</p>')],
  bounds: [uploaderBounds([5, 4, 3], 100), uploaderBounds(Array.from({ length: 100 }, () => 10), 5000), uploaderBounds(Array.from({ length: 100 }, () => 10), null), uploaderBounds([], 10)],
  place: [placeIn(rows, { user_id: 7 }, 'nobody', 650), placeIn(rows, { user_id: 1 }, 'SECOND', 700), placeIn(rows, { user_id: 1 }, 'x', 10), placeIn(rows, { user_id: 1 }, 'x', 5000)],
  // 2.3.0 tie rule: ties share the better place (1 + the OTHER uploaders who made more), whatever order the report lists them in
  place_ties: [
    placeIn(tieRows, { user_id: 4 }, 'd', 700), placeIn(tieRows, { user_id: 2 }, 'b', 700), placeIn(tieRows, { user_id: 1 }, 'a', 900), placeIn(tieRows, { user_id: 5 }, 'e', 100),
    placeIn(tieRows, { user_id: 0 }, 'e', 100), placeIn(tieRows, { user_id: 0 }, 'zz', 50),
  ],
  leaders: [leadersOf(rows), leadersOf(rows.slice(0, 2))],
  // the bot's uploader count: the script/Python form (usable + of) and the Worker form (hist) must give the same bounds
  census_cases: [
    { py: { usable: true, of: 300, snap_posts: 1000 }, js: { hist: [[50, 100], [5, 200]], snap_posts: 1000 }, total: 1250 },
    { py: { usable: true, of: 300, snap_posts: 1000 }, js: { hist: [[50, 100], [5, 200]], snap_posts: 1000 }, total: null },
    { py: { usable: true, of: 300, snap_posts: 1000 }, js: { hist: [[50, 100], [5, 200]], snap_posts: 1000 }, total: 900 },
    { py: { state: 'big', uploaders: 15000, scanned: 40000 }, js: { state: 'big', uploaders: 15000, scanned: 40000 }, total: 90000 },
    { py: { state: 'running', uploaders: 700, scanned: 5000 }, js: { state: 'running', uploaders: 700, scanned: 5000 }, total: 5600 },
    { py: { state: 'queued', uploaders: 0, scanned: 0 }, js: { state: 'queued', uploaders: 0, scanned: 0 }, total: 5600 },
    { py: { state: 'none' }, js: null, total: 5600 },
  ].map((c) => ({ ...c, bounds: censusBounds(c.js, c.total) })),
  merge_cases: [
    [{ min: 100, max: 100 }, { min: 300, max: 320 }],
    [{ min: 100, max: 5000 }, { min: 300, max: 320 }],
    [{ min: 100, max: null }, { min: null, max: null }],
    [{ min: 150, max: 150 }, { min: 3000, max: 3000 }],
    [{ min: 20, max: 80 }, { min: 30, max: null }],
  ].map(([a, b]) => ({ a, b, merged: mergeBounds(a, b) })),
  honorary_percent: HONORARY_PERCENT,
  rules,
};
function CATEGORIESOF() { return ['artist', 'copyright', 'character', 'general', 'meta']; }
process.stdout.write(JSON.stringify(out));
