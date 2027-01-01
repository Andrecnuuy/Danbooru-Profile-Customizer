// The public page /uploaders (script 2.2.1): how many different people uploaded each tag the bot has counted, and the top 100 uploaders of a tag.
// No login: the data is public (it is what the uploader report and the tag's posts show on Danbooru). Everything the page shows is loaded from
// /api/tag-census/* and put in with textContent. NOTE: no backticks and no dollar-brace inside the page script (the page is a template string).

import { getSiteRules, SITE_DEFAULTS } from './siterules.js';
import { randomToken } from './util.js';

export async function censusPageResponse(env) {
  const nonce = randomToken().slice(0, 24);
  // the two percentage ranks are the owner's numbers (2.7.0, "Rules" tab): the text of the page says what applies now
  let site = SITE_DEFAULTS;
  try { site = await getSiteRules(env); } catch (e) { /* the defaults */ }
  const needs = (pct) => Math.ceil(3000 / pct).toLocaleString('en-US'); // uploaders a tag needs for somebody ranked 30th
  const page = PAGE.replace(/__NONCE__/g, nonce)
    .replace(/__PCT4__/g, String(site.rank4_pct)).replace(/__PCT5__/g, String(site.rank5_pct))
    .replace('__NEED4__', needs(site.rank4_pct)).replace('__NEED5__', needs(site.rank5_pct));
  return new Response(page, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });
}

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tag uploader counts</title>
<style nonce="__NONCE__">
:root { color-scheme: dark; --bg:#14151a; --panel:#1d1f27; --panel2:#252835; --line:#343848; --text:#e6e8ee; --muted:#9097a8; --accent:#c797de; --good:#5fd38d; --bad:#ff6b6b; --warn:#f2c14e; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; }
main { max-width:900px; margin:0 auto; padding:16px; }
h1 { font-size:18px; margin:0 0 6px; } h2 { font-size:15px; margin:0 0 8px; }
a { color:var(--accent); }
.muted { color:var(--muted); } .good { color:var(--good); } .bad { color:var(--bad); } .warn { color:var(--warn); }
.card { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:14px; margin:12px 0; }
.row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
input, select, button { font:inherit; color:inherit; background:var(--panel2); border:1px solid var(--line); border-radius:6px; padding:6px 10px; max-width:100%; }
input { flex:1; min-width:140px; background:#101218; }
button { cursor:pointer; } button:hover { border-color:var(--accent); } button:disabled { opacity:.5; cursor:default; }
.tw { overflow-x:auto; }
table { border-collapse:collapse; width:100%; }
th, td { text-align:left; padding:6px 8px; border-bottom:1px solid var(--line); white-space:nowrap; }
th { color:var(--muted); font-weight:600; }
tr.pick { cursor:pointer; } tr.pick:hover td { background:var(--panel2); }
</style>
</head>
<body>
<main>
<h1>Tag uploader counts</h1>
<p class="muted">The whole ranking of every tag the Profile Customizer bot has counted: how many different people uploaded it, how many posts each of them made, and every place of the ranking, 20, 50 or 100 per page (Previous, Next, Jump). It decides who is in the top __PCT4__% or top __PCT5__% of a tag's uploaders: somebody ranked 30th needs a tag with at least __NEED4__ uploaders for the top __PCT4__%, or __NEED5__ for the top __PCT5__%. The bot reads a tag's posts from the oldest to the newest and counts the posts of every uploader. A tag with 15,000 uploaders is "too big": every place of the uploader report (150 places x 100 = 15,000) is already inside its top 1%, so the bot stops there and the places of those tags come from the report. Counts grow a little every 3 weeks, when the bot reads the posts made since.</p>
<div class="card">
<div class="row">
<input id="q" type="text" placeholder="search a tag, for example blue_archive">
<select id="order"><option value="uploaders">Most uploaders first</option><option value="updated">Recently updated</option><option value="name">By name</option></select>
<button id="go">Search</button>
</div>
</div>
<div id="detail"></div>
<div class="card">
<div class="tw"><table><thead><tr><th>Tag</th><th>Uploaders</th><th>State</th><th>Posts read</th><th>Updated</th></tr></thead><tbody id="rows"></tbody></table></div>
<p id="msg" class="muted"></p>
<div class="row"><button id="prev">Previous</button><span id="page" class="muted"></span><button id="next">Next</button><select id="per" aria-label="Items per page"><option value="20">20 per page</option><option value="50">50 per page</option><option value="100">100 per page</option></select></div>
</div>
</main>
<script nonce="__NONCE__">
(function () {
  var page = 1, pages = 1;
  var rowsEl = document.getElementById('rows'), msg = document.getElementById('msg'), detail = document.getElementById('detail');
  function h(tag, attrs, kids) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { if (k === 'text') e.textContent = attrs[k]; else e.setAttribute(k, attrs[k]); });
    (kids || []).forEach(function (c) { if (c) e.append(c); });
    return e;
  }
  function num(n) { return Number(n || 0).toLocaleString('en-US'); }
  // the page sizes picked here are remembered in this browser; the list starts at 50 and a leaderboard at 100
  var picked = {};
  function perOf(key, def) {
    var n = picked[key];
    if (!n) { try { n = Number(localStorage.getItem(key)); } catch (e) { n = 0; } }
    return n === 20 || n === 50 || n === 100 ? n : def;
  }
  function keepPer(key, n) { picked[key] = n; try { localStorage.setItem(key, String(n)); } catch (e) { /* ignore */ } }
  var LIST_PER = 'dpcListPerPage', BOARD_PER = 'dpcBoardPerPage';
  function ago(t) {
    if (!t) return '';
    var s = Math.max(0, Math.floor(Date.now() / 1000) - t);
    if (s < 3600) return Math.max(1, Math.round(s / 60)) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' days ago';
  }
  var STATES = { done: 'counted', big: 'too big (report only)', running: 'counting...', queued: 'waiting', failed: 'resting (problem)' };
  var STATUS_TEXT = { counted: 'counted', counting: 'counting...', resting: 'resting', waiting: 'waiting', approval: 'waiting for approval', unread: 'too big (not read)' };
  function stateText(r) { return r.state === 'big' && r.status === 'counted' ? STATES.big : (STATUS_TEXT[r.status] || STATES[r.state] || r.state); }
  function count(r) {
    if (r.state === 'done') return num(r.uploaders);
    if (r.state === 'big') return r.uploaders ? num(r.uploaders) + '+' : 'many';
    if (r.usable) return num(r.uploaders) + ' (recounting)';
    return r.uploaders ? num(r.uploaders) + ' so far' : '';
  }
  function load() {
    var q = document.getElementById('q').value.trim().toLowerCase().replace(/ /g, '_');
    var url = '/api/tag-census/list?page=' + page + '&per=' + perOf(LIST_PER, 50) + '&order=' + document.getElementById('order').value + (q ? '&q=' + encodeURIComponent(q) : '');
    msg.textContent = 'Loading...';
    fetch(url).then(function (r) { return r.json(); }).then(function (d) {
      rowsEl.replaceChildren();
      if (!d.ok) { msg.textContent = 'Could not load the list.'; return; }
      pages = Math.max(1, Math.ceil(d.total / d.per_page));
      msg.textContent = d.total ? d.total + ' tags' : 'No tag counted yet.';
      document.getElementById('page').textContent = 'Page ' + page + ' of ' + pages;
      document.getElementById('prev').disabled = page <= 1;
      document.getElementById('next').disabled = page >= pages;
      d.rows.forEach(function (r) {
        var tr = h('tr', { 'class': 'pick', title: 'Show the leaderboard' }, [
          h('td', { text: r.tag }), h('td', { text: count(r) }), h('td', { text: stateText(r) }),
          h('td', { text: r.total ? num(r.scanned) + ' of ' + num(r.total) : num(r.scanned) }), h('td', { text: ago(r.updated_at) })
        ]);
        tr.addEventListener('click', function () { show(r.tag); });
        rowsEl.append(tr);
      });
    }).catch(function () { msg.textContent = 'Could not reach the server.'; });
  }
  var refreshTimer = null, refreshes = 0;
  // Previous / Next / Jump for the places of a leaderboard, and how many places a page has
  function makePager(d, tag) {
    var per = d.per_page || 100, from = (d.page - 1) * per + 1, to = from + d.top.length - 1;
    var prev = h('button', { text: 'Previous' }), next = h('button', { text: 'Next' });
    prev.disabled = d.page <= 1;
    next.disabled = d.page >= d.pages;
    prev.addEventListener('click', function () { show(tag, d.page - 1, true); });
    next.addEventListener('click', function () { show(tag, d.page + 1, true); });
    var jump = h('input', { type: 'number', min: '1', max: String(d.pages), placeholder: 'page', 'aria-label': 'Jump to page', style: 'max-width:90px;min-width:70px;flex:0 1 90px' });
    var go = h('button', { text: 'Jump' });
    function doJump() { var n = Math.floor(Number(jump.value)); if (n >= 1 && n <= d.pages) show(tag, n, true); else jump.value = ''; }
    go.addEventListener('click', doJump);
    jump.addEventListener('keydown', function (e) { if (e.key === 'Enter') doJump(); });
    var size = h('select', { 'aria-label': 'Places per page' }, [20, 50, 100].map(function (n) { return h('option', { value: String(n), text: n + ' per page' }); }));
    size.value = String(per);
    size.addEventListener('change', function () { keepPer(BOARD_PER, Number(size.value)); show(tag, 1, true); });
    return h('div', { 'class': 'row pager', style: 'margin:8px 0' }, [prev, h('span', { 'class': 'muted', text: 'Places ' + num(from) + ' to ' + num(to) + ' of ' + num(d.uploaders) + ' (page ' + d.page + ' of ' + d.pages + ')' }), next, jump, go, size]);
  }
  function show(tag, pageNo, quiet) {
    if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
    var pg = pageNo || 1;
    if (!quiet) { refreshes = 0; detail.replaceChildren(h('div', { 'class': 'card' }, [h('p', { 'class': 'muted', text: 'Loading ' + tag + '...' })])); }
    var per = perOf(BOARD_PER, 100);
    fetch('/api/tag-census/' + encodeURIComponent(tag) + '?per=' + per + (pg > 1 ? '&page=' + pg : '')).then(function (r) { return r.json(); }).then(function (d) {
      detail.replaceChildren();
      if (!d.ok) { detail.append(h('div', { 'class': 'card' }, [h('p', { 'class': 'bad', text: d.message || 'Not found.' })])); return; }
      var tb = h('tbody', {});
      d.top.forEach(function (u) {
        tb.append(h('tr', {}, [
          h('td', { text: '#' + u.rank }),
          h('td', {}, [u.user_id ? h('a', { href: 'https://danbooru.donmai.us/users/' + u.user_id, text: u.name || ('user ' + u.user_id), rel: 'noreferrer' }) : h('span', { text: u.name || '' })]),
          h('td', { text: num(u.count) })
        ]));
      });
      var line = d.state === 'done' ? 'The tag has ' + num(d.uploaders) + ' uploaders (counted ' + ago(d.finished_at) + ', ' + num(d.scanned) + ' posts read).'
        : d.state === 'big' ? (d.uploaders ? 'The tag has at least ' + num(d.uploaders) + ' uploaders: the bot stopped counting there because every place of the uploader report is already inside the top 1%. Places below the report are not known.' : 'The tag is too large to count. The places of the uploader report are all that is known.')
        : d.ranking && d.ranking.length ? 'The tag has ' + num(d.uploaders) + ' uploaders as of the last finished count' + (d.state === 'running' ? ' (a new count is running)' : '') + '.'
        : d.uploaders ? 'Counted so far: ' + num(d.uploaders) + ' uploaders in ' + num(d.scanned) + ' posts' + (d.total ? ' of ' + num(d.total) : '') + '. The real number is at least that.' : 'The count has not started yet.';
      var mine = h('p', { 'class': 'muted' });
      var mineIn = h('input', { type: 'number', min: '1', placeholder: 'your posts of this tag' });
      function placeOf(n) { var ahead = 0; for (var i = 0; i < d.ranking.length; i++) { if (d.ranking[i][0] <= n) break; ahead += d.ranking[i][1]; } return ahead + 1; }
      mineIn.addEventListener('input', function () {
        var n = Math.floor(Number(mineIn.value));
        if (!(n >= 1)) { mine.textContent = ''; return; }
        var p = placeOf(n);
        mine.textContent = 'With ' + num(n) + ' posts you would be ranked ' + num(p) + ' out of ' + num(d.uploaders) + ' uploaders (top ' + (p * 100 / d.uploaders).toFixed(p * 100 / d.uploaders < 10 ? 2 : 1) + '%), counted ' + ago(d.finished_at) + '.';
      });
      detail.append(h('div', { 'class': 'card' }, [
        h('h2', {}, [h('a', { href: 'https://danbooru.donmai.us/posts?tags=' + encodeURIComponent(d.tag), text: d.tag, rel: 'noreferrer' })]),
        h('p', { text: line }),
        d.ranking && d.ranking.length ? h('div', { 'class': 'row' }, [h('span', { text: 'Your rank:' }), mineIn]) : '',
        d.ranking && d.ranking.length ? mine : '',
        d.pages > 1 && d.top.length > 12 ? makePager(d, d.tag) : '',
        d.top.length ? h('div', { 'class': 'tw' }, [h('table', {}, [h('thead', {}, [h('tr', {}, ['Rank', 'Uploader', 'Posts'].map(function (t) { return h('th', { text: t }); }))]), tb])]) : h('p', { 'class': 'muted', text: d.state === 'big' ? 'No top list is made for a tag that is too big to count.' : d.state === 'done' ? 'The top list is being made from the count (it appears within a few minutes).' : 'The top list appears when the tag has been counted.' }),
        d.pages > 1 || d.top.length > 20 ? makePager(d, d.tag) : '',
        d.top_pending ? h('p', { 'class': 'muted', text: 'Some names are still being looked up (the bot does a hundred every few minutes; this page refreshes by itself).' }) : '',
        d.top_at ? h('p', { 'class': 'muted', text: 'Top list made ' + ago(d.top_at) + '.' }) : ''
      ]));
      if (!quiet) detail.scrollIntoView();
      // names of deeper places arrive a few minutes after somebody looks: the page asks again by itself (at most 8 times)
      if (d.top_pending && d.page > 1 && refreshes < 8) { refreshes += 1; refreshTimer = setTimeout(function () { show(tag, pg, true); }, 15000); }
    }).catch(function () { detail.replaceChildren(h('div', { 'class': 'card' }, [h('p', { 'class': 'bad', text: 'Could not reach the server.' })])); });
  }
  document.getElementById('go').addEventListener('click', function () { page = 1; load(); });
  document.getElementById('q').addEventListener('keydown', function (e) { if (e.key === 'Enter') { page = 1; load(); } });
  document.getElementById('order').addEventListener('change', function () { page = 1; load(); });
  var sizeEl = document.getElementById('per');
  sizeEl.value = String(perOf(LIST_PER, 50));
  sizeEl.addEventListener('change', function () { keepPer(LIST_PER, Number(sizeEl.value)); page = 1; load(); });
  document.getElementById('prev').addEventListener('click', function () { if (page > 1) { page -= 1; load(); } });
  document.getElementById('next').addEventListener('click', function () { if (page < pages) { page += 1; load(); } });
  var want = new URLSearchParams(location.search).get('tag');
  load();
  if (want) show(want.toLowerCase());
})();
</script>
</body>
</html>`;
