// The /database page: one static HTML document. It contains no data; everything is loaded through /database/api/* after login.
// All user-provided text is inserted with textContent (never innerHTML).
// NOTE: this file avoids backticks and ${} inside the page script on purpose, because the page is stored in a template string.

export function adminHtml(nonce) {
  return PAGE.replace(/__NONCE__/g, nonce);
}

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Profile Customizer Database</title>
<style nonce="__NONCE__">
:root { color-scheme: dark; --bg:#14151a; --panel:#1d1f27; --panel2:#252835; --line:#343848; --text:#e6e8ee; --muted:#9097a8; --accent:#c797de; --good:#5fd38d; --bad:#ff6b6b; --warn:#f2c14e; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; }
header { display:flex; align-items:center; gap:12px; padding:12px 20px; border-bottom:1px solid var(--line); background:var(--panel); position:sticky; top:0; z-index:5; }
header h1 { font-size:16px; margin:0; font-weight:700; letter-spacing:.3px; }
header h1 span { color:var(--accent); }
header .sp { flex:1; }
main { max-width:1100px; margin:0 auto; padding:20px; }
nav { display:flex; gap:6px; margin-bottom:16px; flex-wrap:wrap; }
button, input, select, textarea { font:inherit; color:inherit; }
select { max-width:100%; }
button { background:var(--panel2); border:1px solid var(--line); border-radius:6px; padding:6px 12px; cursor:pointer; }
button:hover { border-color:var(--accent); }
button.primary { background:var(--accent); color:#1a1020; border-color:var(--accent); font-weight:600; }
button.danger { color:var(--bad); }
button.tab.active { background:var(--accent); color:#1a1020; border-color:var(--accent); font-weight:600; }
button:disabled { opacity:.5; cursor:default; }
input[type=text], input[type=password], input[type=number], textarea { background:#101218; border:1px solid var(--line); border-radius:6px; padding:7px 9px; width:100%; }
textarea { font-family:ui-monospace,Menlo,Consolas,monospace; font-size:12.5px; min-height:260px; resize:vertical; }
.card { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:14px; margin-bottom:12px; }
.row { display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
.row > .grow { flex:1; min-width:160px; }
.muted { color:var(--muted); }
.good { color:var(--good); } .bad { color:var(--bad); } .warn { color:var(--warn); }
.badge { display:inline-block; padding:1px 8px; border-radius:99px; font-size:12px; border:1px solid var(--line); background:var(--panel2); }
.badge.off { color:var(--bad); border-color:var(--bad); }
.badge.on { color:var(--good); border-color:var(--good); }
.ro-btn { padding:2px 10px; font-size:12px; border-radius:99px; }
.ro-btn.on { color:#fff; background:var(--bad); border-color:var(--bad); font-weight:700; }
.ro-banner { padding:8px 20px; background:var(--bad); color:#fff; font-size:13px; font-weight:600; }
td.act button { margin:2px 4px 2px 0; }
.tw { overflow-x:auto; }
.tw table { min-width:560px; }
.big { font-size:18px; letter-spacing:1px; }
.cards { display:grid; grid-template-columns:repeat(auto-fill,minmax(230px,1fr)); gap:10px; }
.cards .card { margin:0; cursor:pointer; } .cards .card:hover { border-color:var(--accent); }
.cards img.pf { width:48px; height:48px; border-radius:50%; object-fit:cover; background:#101218; float:left; margin-right:10px; }
table { width:100%; border-collapse:collapse; }
th, td { text-align:left; padding:7px 8px; border-bottom:1px solid var(--line); vertical-align:top; }
th { color:var(--muted); font-weight:600; font-size:12px; text-transform:uppercase; letter-spacing:.4px; }
tr.click { cursor:pointer; } tr.click:hover td { background:var(--panel2); }
pre { margin:6px 0 0; padding:10px; background:#101218; border:1px solid var(--line); border-radius:6px; overflow:auto; max-height:320px; font-size:12px; white-space:pre-wrap; word-break:break-word; }
.login { max-width:380px; margin:12vh auto 0; }
.login h1 { margin-top:0; }
.field { margin:12px 0; }
.field label { display:block; margin-bottom:4px; color:var(--muted); font-size:12px; }
.msg { min-height:20px; margin-top:10px; }
.thumbs { display:flex; gap:10px; align-items:flex-end; margin:10px 0; }
.imglinks { margin:6px 0 2px; font-size:13px; line-height:1.6; }
.imgfail { display:inline-block; padding:10px 12px; border:1px dashed var(--line); border-radius:6px; font-size:12px; }
.thumbs img { max-height:120px; max-width:200px; border-radius:6px; border:1px solid var(--line); background:#101218; }
.grid2 { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
@media (max-width:700px) { .grid2 { grid-template-columns:1fr; } }
.stat { display:inline-block; min-width:110px; margin-right:16px; }
.stat b { display:block; font-size:22px; }
</style>
</head>
<body>
<div id="app"></div>
<script nonce="__NONCE__">
(function () {
  'use strict';

  function h(tag, attrs, kids) {
    var e = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v;
      else e.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined) e.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return e;
  }

  // Danbooru direct links look like https://cdn.donmai.us/original/ab/cd/<md5>.<ext>
  function cdnParts(url) {
    var p = String(url || '').split('/');
    if (p[0] !== 'https:' || p[2] !== 'cdn.donmai.us' || p.length !== 7) return null;
    var md5 = p[6].split('.')[0];
    return md5.length === 32 ? { dir: p[4] + '/' + p[5], md5: md5 } : null;
  }
  // An image from the Danbooru CDN (2.1.0). Three ways, until one works: the plain address (sent without a referrer), the same with CORS,
  // and through the Worker (the Worker asks Danbooru's image server itself). The way that worked is used first for the next pictures.
  // The smaller copies are tried too, and at last a visible "open it" link replaces the broken-image icon.
  var imgWay = 'plain';
  function imgSteps(urls) {
    var out = [];
    urls.forEach(function (u, i) {
      var ways = {
        plain: { src: u, way: 'plain' },
        cors: { src: u, way: 'cors' },
        proxy: { src: '/database/api/img?u=' + encodeURIComponent(u), way: 'proxy' }
      };
      var order = [imgWay].concat(['plain', 'cors', 'proxy'].filter(function (w) { return w !== imgWay; }));
      if (i > 0) order = order.filter(function (w) { return w !== 'cors'; });
      order.forEach(function (w) { out.push(ways[w]); });
    });
    return out;
  }
  function cdnImg(url, attrs) {
    var c = cdnParts(url);
    var urls = [url];
    if (c) {
      urls.push('https://cdn.donmai.us/720x720/' + c.dir + '/' + c.md5 + '.webp');
      urls.push('https://cdn.donmai.us/360x360/' + c.dir + '/' + c.md5 + '.jpg');
    }
    var steps = imgSteps(urls);
    var a = { referrerpolicy: 'no-referrer' };
    Object.keys(attrs || {}).forEach(function (k) { a[k] = attrs[k]; });
    var img = h('img', a);
    var n = 0;
    function show() {
      var st = steps[n];
      if (st.way === 'cors') img.crossOrigin = 'anonymous'; else img.removeAttribute('crossorigin');
      img.src = st.src;
    }
    img.addEventListener('load', function () { imgWay = steps[n].way; });
    img.addEventListener('error', function () {
      n += 1;
      if (n < steps.length) { show(); return; }
      img.replaceWith(h('a', { class: 'imgfail', href: url, target: '_blank', rel: 'noopener noreferrer', title: 'The image could not be shown here. Open it on Danbooru.', text: 'image not shown - open it' }));
    });
    show();
    return img;
  }
  // "post:123" / "asset:123" (how a profile remembers where a picture comes from) -> a link to it on Danbooru.
  function sourceLink(src) {
    var m = /^(post|asset):([0-9]+)$/.exec(String(src || ''));
    if (!m) return null;
    return h('a', { href: 'https://danbooru.donmai.us/' + (m[1] === 'post' ? 'posts/' : 'media_assets/') + m[2], target: '_blank', rel: 'noopener noreferrer', text: m[1] + ' #' + m[2] });
  }
  // Under the pictures: where each one comes from (the post or asset it was linked to, and the direct link).
  // Pictures saved before script 1.5.0 have no post/asset recorded: they stay as they are, with search links.
  function imageLinks(profile) {
    var box = h('div', { class: 'imglinks' });
    [['banner_top', 'Top banner'], ['banner_left', 'Banner left'], ['pfp', 'Profile picture'], ['banner_right', 'Banner right'], ['bgm', 'Background music']].forEach(function (pair) {
      var url = profile[pair[0]];
      if (!url || String(url).slice(0, 8) !== 'https://') return;
      var c = cdnParts(url);
      var row = h('div', { class: 'muted' }, [pair[1] + ': ']);
      var link = sourceLink(profile[pair[0] + '_src']);
      if (link) row.append(link, ' | ');
      row.append(h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: 'direct image link' }));
      if (!link && c) {
        row.append(' | ', h('a', { href: 'https://danbooru.donmai.us/posts?tags=md5%3A' + c.md5, target: '_blank', rel: 'noopener noreferrer', text: 'find the post' }));
        row.append(' | ', h('a', { href: 'https://danbooru.donmai.us/media_assets?search%5Bmd5%5D=' + c.md5, target: '_blank', rel: 'noopener noreferrer', text: 'find the asset' }));
        row.append(' ', h('span', { class: 'badge', text: 'old link' }));
      }
      box.append(row);
    });
    return box;
  }
  // "post #123", "asset 123", a posts/123 or media_assets/123 address -> "post:123" / "asset:123" ('' when there is nothing, null when unreadable).
  function parseRef(text) {
    var t = String(text || '').trim();
    if (!t) return '';
    var m = /(media_assets|assets?|posts?)[^0-9]{0,12}([0-9]{1,12})/i.exec(t);
    if (!m) return null;
    return (/^post/i.test(m[1]) ? 'post:' : 'asset:') + m[2];
  }
  function refText(src) {
    var m = /^(post|asset):([0-9]+)$/.exec(String(src || ''));
    return m ? m[1] + ' #' + m[2] : '';
  }
  function api(method, path, body) {
    return fetch('/database/api/' + path, {
      method: method,
      headers: { 'content-type': 'application/json', 'x-dpc-admin': '1' },
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body)
    }).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, data: j }; }, function () { return { status: r.status, data: null }; });
    }, function () { return { status: 0, data: null }; });
  }
  function when(sec) { return sec ? new Date(sec * 1000).toLocaleString() : '-'; }
  function msg(el, text, cls) { el.textContent = text || ''; el.className = 'msg ' + (cls || ''); }
  function errText(r) { return (r.data && (r.data.message || r.data.error)) || ('Request failed (' + r.status + ')'); }

  // 20, 50 or 100 per page (2.5.0), remembered in this browser
  var PER_CHOICES = [20, 50, 100];
  var perPicked = 0;
  function perPage() {
    var n = perPicked;
    if (!n) { try { n = Number(localStorage.getItem('dpcPerPage')); } catch (e) { n = 0; } }
    return PER_CHOICES.indexOf(n) >= 0 ? n : 20;
  }
  function perSelect(onChange) {
    var s = h('select', { 'aria-label': 'Items per page', style: 'width:auto' }, PER_CHOICES.map(function (n) { return h('option', { value: String(n), text: n + ' per page' }); }));
    s.value = String(perPage());
    s.addEventListener('change', function () {
      perPicked = Number(s.value);
      try { localStorage.setItem('dpcPerPage', s.value); } catch (e) { /* ignore */ }
      onChange();
    });
    return s;
  }
  // The row under a list: back, where you are, forth, and the page size. go(offset) shows the items from there on.
  function pagerRow(offset, shown, total, go, words) {
    var per = perPage();
    return h('div', { class: 'row', style: 'margin-top:8px' }, [
      h('button', { text: words ? words[0] : 'Previous', disabled: offset <= 0, onclick: function () { go(Math.max(0, offset - per)); } }),
      h('span', { class: 'muted', text: (total ? offset + 1 : 0) + '-' + (offset + shown) + ' of ' + total }),
      h('button', { text: words ? words[1] : 'Next', disabled: offset + shown >= total, onclick: function () { go(offset + per); } }),
      perSelect(function () { go(0); })
    ]);
  }
  // A list that is already here, one page at a time. key remembers the place while a tab is loaded again; draw(items) returns the node of one page.
  var pageAt = {};
  function paged(key, items, draw) {
    var box = h('div', {});
    function show(offset) {
      var per = perPage();
      if (offset >= items.length) offset = Math.max(0, Math.ceil(items.length / per) - 1) * per;
      offset -= offset % per;
      pageAt[key] = offset;
      var part = items.slice(offset, offset + per);
      box.replaceChildren(draw(part));
      if (items.length > PER_CHOICES[0]) box.append(pagerRow(offset, part.length, items.length, show));
    }
    show(pageAt[key] || 0);
    return box;
  }
  function tableOf(heads, rows) {
    return h('div', { class: 'tw' }, [h('table', {}, [h('thead', {}, [h('tr', {}, heads.map(function (t) { return h('th', { text: t }); }))]), h('tbody', {}, rows)])]);
  }
  function pagedTable(key, items, heads, row) { return paged(key, items, function (part) { return tableOf(heads, part.map(row)); }); }
  function pagedDivs(key, items, item) { return paged(key, items, function (part) { return h('div', {}, part.map(item)); }); }

  var app = document.getElementById('app');
  var state = { tab: '', historyUser: '', role: '', mode: 'manual', name: '' };

  // ---------------------------------------------------------------- login
  function loadMode(next) {
    fetch('/api/status').then(function (r) { return r.json(); }).then(function (d) {
      if (d && d.mode) state.mode = d.mode;
      next();
    }, function () { next(); });
  }

  function showLogin(note) {
    if (state.roTimer) { clearInterval(state.roTimer); state.roTimer = null; }
    app.replaceChildren();
    var manual = state.mode !== 'bot';
    var user = h('input', { type: 'text', placeholder: manual ? 'User ID (admin: the admin name)' : 'Danbooru username', autocomplete: 'username' });
    var key = h('input', { type: 'password', placeholder: manual ? 'Passkey (admin: the admin secret)' : 'Passkey from your dmail', autocomplete: 'current-password' });
    var keyNote = manual ? h('p', { class: 'muted', text: 'No passkey yet? While the admin has verification switched off you can log in with just your user ID to look around (read-only). Accounts that already have a passkey always need it.' }) : null;
    var out = h('div', { class: 'msg' });
    if (note) msg(out, note, 'warn');
    var go = h('button', { class: 'primary', text: 'Log in' });
    var ask = manual ? null : h('button', { text: 'Send me a passkey by dmail' });

    function submit() {
      go.disabled = true; msg(out, 'Checking...');
      api('POST', 'login', { username: user.value, passkey: key.value }).then(function (r) {
        go.disabled = false;
        if (r.status === 200 && r.data && r.data.ok) { key.value = ''; state.role = r.data.role || 'admin'; state.name = r.data.name || ''; state.tab = ''; showApp(); }
        else msg(out, errText(r), 'bad');
      });
    }
    go.addEventListener('click', submit);
    key.addEventListener('keydown', function (e) { if (e.key === 'Enter') submit(); });
    if (ask) ask.addEventListener('click', function () {
      if (!user.value.trim()) { msg(out, 'Enter your username first.', 'warn'); return; }
      ask.disabled = true; msg(out, 'Sending...');
      api('POST', 'request-passkey', { username: user.value }).then(function (r) {
        ask.disabled = false;
        msg(out, (r.data && r.data.message) || errText(r), r.status === 200 ? 'good' : 'bad');
      });
    });

    app.append(h('div', { class: 'login card' }, [
      h('h1', {}, ['Profile Customizer ', h('span', { class: 'muted', text: 'database' })]),
      h('p', { class: 'muted', text: manual
        ? 'Members: sign in with your Danbooru user ID and your passkey to browse all the setups and edit your own profile here. No passkey yet? Open the customization window of the userscript on Danbooru and press "Request a passkey".'
        : 'Sign in with your Danbooru username and the passkey that was sent to you by dmail.' }),
      h('div', { class: 'field' }, [h('label', { text: manual ? 'User ID' : 'Username' }), user]),
      h('div', { class: 'field' }, [h('label', { text: 'Passkey' }), key]),
      keyNote,
      h('div', { class: 'row' }, ask ? [go, ask] : [go]),
      out
    ]));
    user.focus();
  }

  // ---------------------------------------------------------------- shell
  function copyText(text, btn) {
    var label = btn.textContent;
    function done() { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = label; }, 1200); }
    function fallback() {
      var box = h('textarea', { style: 'position:fixed;opacity:0' });
      box.value = text; document.body.append(box); box.select();
      try { document.execCommand('copy'); done(); } catch (e) { btn.textContent = 'Copy failed'; }
      box.remove();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
  }

  function showApp() {
    app.replaceChildren();
    var isAdmin = state.role === 'admin';
    var logout = h('button', { text: 'Log out', onclick: function () { api('POST', 'logout', {}).then(function () { showLogin(); }); } });
    var roleText = isAdmin ? 'admin: read and edit' : (state.role === 'member' ? 'member: browse + edit your own profile' : 'viewer: read-only');
    // Read-only mode (maintenance switch): the admin's button, and a banner for everybody while it is on.
    var roBtn = h('button', { class: 'ro-btn', title: 'Read-only mode: while it is on nothing can be changed from the script or from this site (reading still works), and the bots pause' });
    var roBanner = h('div', { class: 'ro-banner', style: 'display:none' });
    function drawRo() {
      var ro = state.ro || { on: false };
      roBtn.textContent = ro.on ? 'Read-only: ON' : 'Read-only: off';
      roBtn.classList.toggle('on', !!ro.on);
      roBtn.style.display = isAdmin || ro.on ? '' : 'none';
      roBanner.style.display = ro.on ? '' : 'none';
      roBanner.textContent = ro.on ? 'Read-only mode is ON' + (ro.since ? ' since ' + new Date(ro.since * 1000).toLocaleString() : '') + ': nothing can be changed from the script or from this site' + (isAdmin ? ' (switch it off with the button at the top)' : '') + '.' + (ro.note ? ' ' + ro.note : '') : '';
    }
    function loadRo() {
      api('GET', 'read-only').then(function (r) { if (r.status === 200 && r.data && r.data.ok) { state.ro = r.data; drawRo(); } });
    }
    if (isAdmin) {
      roBtn.onclick = function () {
        var on = !(state.ro && state.ro.on);
        var note = '';
        if (on) {
          if (!confirm('Switch read-only mode ON? Nobody can change anything (script or this site) until you switch it off. The bots pause. Reading keeps working.')) return;
          note = prompt('A short message to show people (optional, leave empty for none):', '') || '';
        } else if (!confirm('Switch read-only mode off? Changes work again.')) return;
        roBtn.disabled = true;
        api('POST', 'read-only', { on: on, note: note }).then(function (r) {
          roBtn.disabled = false;
          if (r.status === 200 && r.data && r.data.ok) { state.ro = r.data; drawRo(); } else alert((r.data && r.data.message) || 'That did not work.');
        });
      };
    }
    if (state.roTimer) clearInterval(state.roTimer);
    state.roTimer = setInterval(loadRo, 60000);
    app.append(h('header', {}, [h('h1', {}, ['Profile Customizer ', h('span', { text: isAdmin ? (state.name || 'admin') : 'database' })]), h('div', { class: 'sp' }), roBtn, h('span', { class: 'badge', text: roleText }), logout]), roBanner);
    drawRo();
    loadRo();
    var main = h('main', {});
    var nav = h('nav', {});
    var view = h('div', {});
    var tabs = isAdmin
      ? (state.mode === 'bot'
        ? { profiles: 'Profiles', assets: 'Assets', medals: 'Medals', badges: 'Badges', rules: 'Rules', scan: 'Badge scan', census: 'Uploaders scan', social: 'Social', forum: 'Forum', history: 'History', passkeys: 'Passkeys', backup: 'Backup', tools: 'Tools' }
        : { requests: 'Requests', profiles: 'Profiles', assets: 'Assets', medals: 'Medals', badges: 'Badges', rules: 'Rules', scan: 'Badge scan', census: 'Uploaders scan', social: 'Social', forum: 'Forum', history: 'History', backup: 'Backup', tools: 'Tools' })
      : (state.role === 'member' ? { browse: 'Browse', mine: 'My profile', census: 'Uploaders scan' } : { browse: 'Browse', census: 'Uploaders scan' });
    var views = { requests: viewRequests, browse: viewBrowse, mine: viewMine, profiles: viewProfiles, assets: viewAssets, medals: viewMedals, badges: viewBadges, rules: viewRules, scan: viewScan, census: viewCensus, social: viewSocial, forum: viewForum, history: viewHistory, passkeys: viewPasskeys, backup: viewBackup, tools: viewTools };
    function go(tab) {
      state.tab = tab;
      if (state.timer) { clearInterval(state.timer); state.timer = null; }
      Array.prototype.forEach.call(nav.children, function (b) { b.classList.toggle('active', b.dataset.tab === tab); });
      view.replaceChildren();
      views[tab](view, go);
    }
    Object.keys(tabs).forEach(function (t) {
      nav.append(h('button', { class: 'tab', 'data-tab': t, text: tabs[t], onclick: function () { go(t); } }));
    });
    main.append(nav, view);
    app.append(main);
    go(tabs[state.tab] ? state.tab : Object.keys(tabs)[0]);
  }

  function guard(r, then) {
    if (r.status === 401) { showLogin('Your session ended. Please log in again.'); return; }
    then(r);
  }

  // ---------------------------------------------------------------- profiles
  function viewProfiles(view, go) {
    var q = h('input', { type: 'text', placeholder: 'Search by user ID or name' });
    var openId = h('input', { type: 'number', placeholder: 'Open user ID', style: 'max-width:150px' });
    var list = h('div', {});
    var detail = h('div', {});
    var offset = 0;

    function load() {
      api('GET', 'profiles?limit=' + perPage() + '&offset=' + offset + '&q=' + encodeURIComponent(q.value.trim())).then(function (r) {
        guard(r, function () {
          list.replaceChildren();
          if (!r.data || !r.data.ok) { list.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var rows = r.data.rows;
          var tbody = h('tbody', {});
          rows.forEach(function (p) {
            tbody.append(h('tr', { class: 'click', onclick: function () { openProfile(p.user_id); } }, [
              h('td', { text: String(p.user_id) }),
              h('td', { text: p.user_name || '-' }),
              h('td', { text: p.level_string || '-' }),
              h('td', {}, [p.disabled ? h('span', { class: 'badge off', text: 'disabled' }) : '', p.temp ? h('span', { class: 'badge', text: 'temporary' }) : '', p.has_bgm ? h('span', { class: 'badge', text: 'bgm' }) : '']),
              h('td', { text: 'v' + p.version }),
              h('td', { text: when(p.updated_at) }),
              h('td', { class: 'muted', text: p.bio_preview })
            ]));
          });
          list.append(h('div', { class: 'card' }, [
            h('div', { class: 'tw' }, [h('table', {}, [
              h('thead', {}, [h('tr', {}, ['ID', 'Name', 'Level', 'Flags', 'Ver', 'Updated', 'Bio'].map(function (t) { return h('th', { text: t }); }))]),
              tbody
            ])]),
            rows.length ? '' : h('p', { class: 'muted', text: 'No profiles found.' }),
            pagerRow(offset, rows.length, r.data.total, function (o) { offset = o; load(); })
          ]));
        });
      });
    }

    function openProfile(id) {
      api('GET', 'profile/' + id).then(function (r) {
        guard(r, function () {
          detail.replaceChildren();
          if (!r.data || !r.data.ok) { detail.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var row = r.data.row;
          var profile = row ? row.profile : { bio: '', pfp: '', banner_left: '', banner_right: '', highlights: [], bgm: '' };
          var ta = h('textarea', { spellcheck: 'false' });
          ta.value = JSON.stringify(profile, null, 2);
          var out = h('div', { class: 'msg' });
          var thumbs = h('div', { class: 'thumbs' });
          ['banner_top', 'banner_left', 'pfp', 'banner_right'].forEach(function (k) {
            if (profile[k]) thumbs.append(cdnImg(profile[k], { alt: k, title: k }));
          });

          function save() {
            var parsed;
            try { parsed = JSON.parse(ta.value); } catch (e) { msg(out, 'That is not valid JSON: ' + e.message, 'bad'); return; }
            msg(out, 'Saving...');
            api('PUT', 'profile/' + id, { profile: parsed }).then(function (r2) {
              guard(r2, function () {
                if (r2.data && r2.data.ok) { msg(out, r2.data.changed ? 'Saved (new version in history).' : 'No changes.', 'good'); load(); }
                else msg(out, (r2.data && r2.data.errors ? r2.data.errors.join(' ') : errText(r2)), 'bad');
              });
            });
          }

          detail.append(h('div', { class: 'card' }, [
            h('div', { class: 'row' }, [
              h('strong', { text: 'User #' + id + (row && row.user_name ? ' - ' + row.user_name : '') }),
              row ? h('span', { class: 'badge', text: row.level_string || 'level unknown' }) : h('span', { class: 'badge', text: 'no profile yet' }),
              row && row.disabled ? h('span', { class: 'badge off', text: 'disabled' }) : '',
              row && row.temp ? h('span', { class: 'badge', text: 'temporary profile' }) : '',
              r.data.passkey ? h('span', { class: 'badge', text: 'passkey issued ' + when(r.data.passkey.created_at) }) : h('span', { class: 'badge', text: 'no passkey' }),
              h('div', { class: 'grow' }),
              h('button', { text: 'Close', onclick: function () { detail.replaceChildren(); } })
            ]),
            thumbs,
            imageLinks(profile),
            state.mode === 'bot' ? '' : mediaRow(id, r.data.grant, r.data.request),
            h('div', { class: 'field' }, [h('label', { text: 'Profile JSON (validated on save; the admin is not limited by the level gate)' }), ta]),
            h('div', { class: 'row' }, [
              h('button', { class: 'primary', text: 'Save', onclick: save }),
              row ? h('button', { text: row.disabled ? 'Enable' : 'Disable', onclick: function () {
                api('POST', 'profile/' + id + '/disable', { disabled: !row.disabled }).then(function (r2) { guard(r2, function () { openProfile(id); load(); }); });
              } }) : '',
              row ? h('button', { class: 'danger', text: 'Delete profile', onclick: function () {
                if (!confirm('Delete the profile of user #' + id + '? It stays in the history so you can restore it.')) return;
                api('DELETE', 'profile/' + id).then(function (r2) { guard(r2, function () { detail.replaceChildren(); load(); }); });
              } }) : '',
              h('button', { text: 'View history', onclick: function () { state.historyUser = String(id); go('history'); } }),
              r.data.passkey ? h('button', { class: 'danger', text: 'Reset passkey', onclick: function () {
                if (!confirm('Reset the passkey of user #' + id + '? They will have to request a new one by dmail.')) return;
                api('DELETE', 'passkey/' + id).then(function (r2) { guard(r2, function () { openProfile(id); }); });
              } }) : ''
            ]),
            out
          ]));
        });
      });
    }

    q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { offset = 0; load(); } });
    openId.addEventListener('keydown', function (e) { if (e.key === 'Enter' && openId.value) openProfile(Number(openId.value)); });
    view.append(
      h('div', { class: 'card row' }, [
        h('div', { class: 'grow' }, [q]),
        h('button', { text: 'Search', onclick: function () { offset = 0; load(); } }),
        openId,
        h('button', { text: 'Open', onclick: function () { if (openId.value) openProfile(Number(openId.value)); } })
      ]),
      detail, list
    );
    load();
  }

  // ---------------------------------------------------------------- history
  function viewHistory(view, go) {
    var user = h('input', { type: 'number', placeholder: 'Filter by user ID', style: 'max-width:180px', value: state.historyUser });
    var list = h('div', {});
    var offset = 0;

    function load() {
      state.historyUser = user.value.trim();
      api('GET', 'history?limit=' + perPage() + '&offset=' + offset + (state.historyUser ? '&user_id=' + encodeURIComponent(state.historyUser) : '')).then(function (r) {
        guard(r, function () {
          list.replaceChildren();
          if (!r.data || !r.data.ok) { list.append(h('p', { class: 'bad', text: errText(r) })); return; }
          r.data.rows.forEach(function (e) {
            var diff = h('div', { style: 'display:none' });
            var out = h('span', { class: 'muted' });
            function act(mode) {
              var label = mode === 'undo' ? 'Undo this change (go back to the version before it)' : 'Restore this version (the version after this change)';
              if (!confirm(label + '? for user #' + e.user_id)) return;
              api('POST', 'history/' + e.id + '/revert', { mode: mode }).then(function (r2) {
                guard(r2, function () {
                  if (r2.data && r2.data.ok) load(); else out.textContent = (r2.data && r2.data.errors ? r2.data.errors.join(' ') : errText(r2));
                });
              });
            }
            diff.append(
              h('div', { class: 'grid2' }, [
                h('div', {}, [h('strong', { text: 'Before' }), h('pre', { text: e.before ? JSON.stringify(e.before, null, 2) : '(no profile)' })]),
                h('div', {}, [h('strong', { text: 'After' }), h('pre', { text: e.after ? JSON.stringify(e.after, null, 2) : '(no profile)' })])
              ])
            );
            list.append(h('div', { class: 'card' }, [
              h('div', { class: 'row' }, [
                h('strong', { text: '#' + e.id }),
                h('span', { text: when(e.created_at) }),
                h('span', { text: 'user #' + e.user_id + (e.user_name ? ' (' + e.user_name + ')' : '') }),
                h('span', { class: 'badge', text: e.actor }),
                h('span', { class: 'badge', text: e.action }),
                h('span', { class: 'muted', text: e.fields.length ? 'changed: ' + e.fields.join(', ') : 'no field changes' }),
                e.ip_hash ? h('span', { class: 'muted', text: 'ip ' + e.ip_hash.slice(0, 8) }) : ''
              ]),
              h('div', { class: 'row', style: 'margin-top:8px' }, [
                h('button', { text: 'Show / hide diff', onclick: function () { diff.style.display = diff.style.display === 'none' ? 'block' : 'none'; } }),
                h('button', { text: 'Undo this change', onclick: function () { act('undo'); } }),
                h('button', { text: 'Restore this version', onclick: function () { act('restore'); } }),
                out
              ]),
              diff
            ]));
          });
          if (!r.data.rows.length) list.append(h('p', { class: 'muted', text: 'No history yet.' }));
          list.append(pagerRow(offset, r.data.rows.length, r.data.total, function (o) { offset = o; load(); }, ['Newer', 'Older']));
        });
      });
    }
    user.addEventListener('keydown', function (e) { if (e.key === 'Enter') { offset = 0; load(); } });
    view.append(h('div', { class: 'card row' }, [user, h('button', { text: 'Filter', onclick: function () { offset = 0; load(); } }), h('button', { text: 'Clear', onclick: function () { user.value = ''; offset = 0; load(); } })]), list);
    load();
  }

  // ---------------------------------------------------------------- assets (tags and rating given to Danbooru media assets by script users)
  var RATING_NAMES = { g: 'general', s: 'sensitive', q: 'questionable', e: 'explicit' };
  function viewAssets(view) {
    var q = h('input', { type: 'text', placeholder: 'Asset ID, a tag, or a user name', style: 'max-width:280px' });
    var list = h('div', {});
    var detail = h('div', {});
    var offset = 0;

    function openOne(id) {
      api('GET', 'assets/' + id).then(function (r) {
        guard(r, function () {
          detail.replaceChildren();
          if (!r.data || !r.data.ok) { detail.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var a = r.data.asset;
          var out = h('span', { class: 'muted' });
          function after(r2) { guard(r2, function () { if (r2.data && r2.data.ok) { openOne(id); load(); } else out.textContent = errText(r2); }); }
          var rows = r.data.history.map(function (e) {
            return h('div', { class: 'card' }, [
              h('div', { class: 'row' }, [
                h('strong', { text: 'v' + e.version }), h('span', { class: 'badge', text: e.action }),
                h('span', { text: when(e.created_at) }),
                h('span', { text: e.user_id ? 'user #' + e.user_id + (e.user_name ? ' (' + e.user_name + ')' : '') : (e.user_name || '') }),
                h('span', { class: 'muted', text: (e.before_rating ? RATING_NAMES[e.before_rating] + ' -> ' : '') + RATING_NAMES[e.after_rating] })
              ]),
              h('div', { class: 'muted', text: 'tags after: ' + e.after_tags }),
              h('div', { class: 'row', style: 'margin-top:6px' }, [
                h('button', { text: 'Undo this change', onclick: function () {
                  if (!confirm('Put the asset back to how it was before this change?')) return;
                  api('POST', 'assets/' + id + '/revert', { history_id: e.id, mode: 'undo' }).then(after);
                } }),
                h('button', { text: 'Restore this version', onclick: function () {
                  if (!confirm('Put the asset to how it was after this change?')) return;
                  api('POST', 'assets/' + id + '/revert', { history_id: e.id, mode: 'restore' }).then(after);
                } })
              ])
            ]);
          });
          detail.append(h('div', { class: 'card' }, [
            h('div', { class: 'row' }, [
              h('strong', { text: 'Asset #' + a.id }),
              h('span', { class: 'badge', text: RATING_NAMES[a.rating] }),
              h('span', { class: 'badge', text: 'v' + a.version }),
              a.locked ? h('span', { class: 'badge off', text: 'locked' }) : '',
              h('a', { href: 'https://danbooru.donmai.us/media_assets/' + a.id, target: '_blank', rel: 'noopener noreferrer' }, [h('button', { text: 'Open on Danbooru' })]),
              h('button', { text: a.locked ? 'Unlock' : 'Lock (nobody else can change it)', onclick: function () { api('POST', 'assets/' + id + '/lock', { locked: !a.locked }).then(after); } }),
              h('button', { text: 'Close', onclick: function () { detail.replaceChildren(); } }),
              out
            ]),
            h('div', { class: 'muted', text: 'file ' + a.md5 }),
            h('pre', { text: a.tags })
          ]), h('h3', { text: 'History' }), h('div', {}, rows));
          window.scrollTo(0, 0);
        });
      });
    }

    function load() {
      api('GET', 'assets?limit=' + perPage() + '&offset=' + offset + '&q=' + encodeURIComponent(q.value.trim())).then(function (r) {
        guard(r, function () {
          list.replaceChildren();
          if (!r.data || !r.data.ok) { list.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var tbody = h('tbody', {});
          r.data.rows.forEach(function (a) {
            tbody.append(h('tr', {}, [
              h('td', { text: '#' + a.id }),
              h('td', { text: RATING_NAMES[a.rating] }),
              h('td', { text: a.tags.length > 90 ? a.tags.slice(0, 90) + '...' : a.tags }),
              h('td', { text: a.updated_by_name || (a.updated_by ? '#' + a.updated_by : '') }),
              h('td', { text: 'v' + a.version + (a.locked ? ' (locked)' : '') }),
              h('td', { text: when(a.updated_at) }),
              h('td', {}, [h('button', { text: 'Open', onclick: function () { openOne(a.id); } })])
            ]));
          });
          list.append(h('table', {}, [h('thead', {}, [h('tr', {}, ['Asset', 'Rating', 'Tags', 'Last change by', 'Version', 'Updated', ''].map(function (t) { return h('th', { text: t }); }))]), tbody]));
          if (!r.data.rows.length) list.append(h('p', { class: 'muted', text: 'No tagged assets yet.' }));
          list.append(pagerRow(offset, r.data.rows.length, r.data.total, function (o) { offset = o; load(); }, ['Newer', 'Older']));
        });
      });
    }
    q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { offset = 0; load(); } });
    view.append(h('div', { class: 'card row' }, [q, h('button', { text: 'Search', onclick: function () { offset = 0; load(); } }), h('button', { text: 'Clear', onclick: function () { q.value = ''; offset = 0; load(); } })]), list, detail);
    load();
  }

  // ---------------------------------------------------------------- medals (the list of medals, and temporary profiles made by visitors)
  var STAT_NAMES = {
    uploads: 'uploads (Posts)', deleted_posts: 'deleted posts', favorites: 'favorites', favorite_groups: 'favorite groups',
    votes_posts: 'votes on posts', votes_comments: 'votes on comments', votes_forum_posts: 'votes on forum posts',
    approvals: 'approvals', post_changes: 'post changes', note_changes: 'note changes', translated_posts: 'posts translated (Note changes: ... in N posts)',
    wiki_changes: 'wiki page changes', artist_changes: 'artist changes', commentary_changes: 'commentary changes', pool_changes: 'pool changes',
    forum_posts: 'forum posts', comments: 'comments', commented_posts: 'posts commented on (Comments: ... in N posts)', appeals: 'appeals',
    flags: 'flags (only if the person shares it)', feedback_positive: 'feedback: positive', feedback_neutral: 'feedback: neutral', feedback_negative: 'feedback: negative',
    past_names: 'past names (how many earlier names the profile lists)', friend_count: 'friends (counted by this site)', like_count: 'profile likes (counted by this site)', visit_count: 'profile visits by script users (counted by this site)', level_rank: 'account level (1 Member, 2 Gold, 3 Platinum, 4 Builder, 5 Contributor, 6 Approver, 7 Moderator, 8 Admin, 9 Owner)',
    account_years: 'years since joining', age_years: 'age in years (from the public birthday)'
  };
  function viewMedals(view) {
    var list = h('div', {});
    var form = h('div', {});
    var temps = h('div', {});

    function icons(m) {
      return h('span', { class: 'row', style: 'gap:4px' }, m.icons.map(function (u) { return cdnImg(u, { alt: '', style: 'width:28px;height:28px;object-fit:contain' }); }));
    }

    function edit(m) {
      var isNew = !m;
      var d = m || { id: '', name: '', kind: 'progress', source: 'stat', req: 'uploads', levels: [100, 500, 2000, 10000], icons: [], unit: '', description: '', flavor: '', effect: 'tint', enabled: true, sort: 100, built_in: false };
      var out = h('span', { class: 'muted' });
      var id = h('input', { type: 'text', value: d.id, placeholder: 'foodie', disabled: !isNew, style: 'max-width:160px' });
      var name = h('input', { type: 'text', value: d.name, placeholder: 'Foodie', style: 'max-width:220px' });
      var kind = h('select', {}, [h('option', { value: 'progress', text: 'Progression (4 levels)' }), h('option', { value: 'once', text: 'One-time (you have it or not)' })]);
      kind.value = d.kind;
      var source = h('select', {}, [h('option', { value: 'stat', text: 'A number from the profile page' }), h('option', { value: 'tag', text: 'Uploads with a tag' }), h('option', { value: 'search', text: 'A Danbooru search' })]);
      source.value = d.source;
      var stat = h('select', {}, Object.keys(STAT_NAMES).map(function (k) { return h('option', { value: k, text: STAT_NAMES[k] }); }));
      var req = h('input', { type: 'text', value: d.source === 'stat' ? '' : d.req, placeholder: 'food_focus   or   approver:{name} ai-generated', style: 'min-width:300px' });
      if (d.source === 'stat') stat.value = d.req;
      var levels = h('input', { type: 'text', value: d.levels.join(' '), placeholder: '500 2000 10000 50000', style: 'max-width:280px' });
      var iconBox = h('textarea', { rows: '3', placeholder: 'One image link (levels 2-4 get a silver / gold / purple tint) or four links, one per level. Links on donmai.us.' });
      iconBox.value = d.icons.join(String.fromCharCode(10));
      var unit = h('input', { type: 'text', value: d.unit, placeholder: 'posts', style: 'max-width:240px' });
      // a new progression medal starts with the description the built-in medals have, so there is something to work with (2.3.0)
      var STARTER = '{n}+ {unit} ({v})';
      var desc = h('input', { type: 'text', value: d.description || (isNew && d.kind === 'progress' ? STARTER : ''), placeholder: STARTER + '   (empty = the same, like "500+ posts (523)")', style: 'min-width:340px' });
      var flavor = h('input', { type: 'text', value: d.flavor || '', placeholder: 'A line of lore under the medal name (optional, up to 160 characters)', style: 'min-width:340px', maxlength: '160' });
      var effect = h('select', {}, [h('option', { value: 'tint', text: 'Tint: levels 2-4 get a grey / gold / purple tint' }), h('option', { value: 'tiers', text: 'Glow, like the tag badges: level 1 grey, 2 normal, 3 white glow, 4 gold glow (a one-time medal glows gold)' })]);
      effect.value = d.effect === 'tiers' ? 'tiers' : 'tint';
      // an own name for each level (2.7.0): optional, a level left empty uses the name above
      var saved = d.level_names || [];
      var ownNames = h('input', { type: 'checkbox' });
      ownNames.checked = saved.some(function (n) { return !!n; });
      var nameBoxes = [0, 1, 2, 3].map(function (i) { return h('input', { type: 'text', value: saved[i] || '', placeholder: 'Level ' + (i + 1) + ' name', maxlength: '48', style: 'max-width:220px' }); });
      var ownNamesRow = h('div', { class: 'row', style: 'margin:6px 0 6px 130px' }, [h('label', {}, [ownNames, ' Give each level its own name'])]);
      var namesRow = h('div', { class: 'row', style: 'margin:6px 0 6px 130px' }, nameBoxes);
      function syncNames() {
        var progress = kind.value !== 'once';
        ownNamesRow.style.display = progress ? '' : 'none';
        namesRow.style.display = progress && ownNames.checked ? '' : 'none';
      }
      ownNames.addEventListener('change', syncNames);
      kind.addEventListener('change', syncNames);
      syncNames();
      var sort = h('input', { type: 'number', value: String(d.sort), style: 'max-width:90px' });
      var enabled = h('input', { type: 'checkbox' });
      enabled.checked = !!d.enabled;
      var hint = h('p', { class: 'muted' });
      function sync() {
        var st = source.value === 'stat';
        stat.style.display = st ? '' : 'none';
        req.style.display = st ? 'none' : '';
        levels.placeholder = kind.value === 'once' ? '1  (how many it takes)' : '500 2000 10000 50000';
        hint.textContent = source.value === 'tag' ? 'Counts the posts the person uploaded with this tag (user:NAME tag). Write one plain tag.'
          : source.value === 'search' ? 'Counts the posts a search finds. {name} is replaced by the name of the person, like user:{name} id:10000000 for a one-time "owner of that post" medal. Members can only search 2 tags, Gold 6.'
          : 'Read from the statistics on the Danbooru profile page of the person.';
      }
      source.addEventListener('change', sync);
      kind.addEventListener('change', function () {
        // the starter text only fits a progression medal (a one-time medal says nothing by default)
        if (kind.value === 'once' && desc.value === STARTER) desc.value = '';
        if (kind.value !== 'once' && isNew && !desc.value.trim()) desc.value = STARTER;
        // a one-time medal needs one number, a progression four: fix the field that still holds the other kind's numbers
        var count = levels.value.split(' ').filter(Boolean).length;
        if (kind.value === 'once' && count !== 1) levels.value = '1';
        if (kind.value !== 'once' && count !== 4) levels.value = '500 2000 10000 50000';
        sync();
      });
      sync();
      function save() {
        out.textContent = 'Saving...';
        var body = {
          name: name.value, kind: kind.value, source: source.value,
          level_names: kind.value !== 'once' && ownNames.checked ? nameBoxes.map(function (box) { return box.value; }) : [],
          req: source.value === 'stat' ? stat.value : req.value,
          levels: kind.value === 'once' ? (levels.value.trim() || '1') : levels.value,
          icons: iconBox.value.split(String.fromCharCode(10)).join(' ').split(' ').filter(Boolean), unit: unit.value, description: desc.value, flavor: flavor.value, effect: effect.value,
          sort: sort.value, enabled: enabled.checked
        };
        api('PUT', 'medals/' + (isNew ? id.value.trim().toLowerCase() : d.id), body).then(function (r) {
          guard(r, function () {
            if (r.data && r.data.ok) { form.replaceChildren(); loadList(); } else out.textContent = errText(r);
          });
        });
      }
      // what the words in curly brackets mean, and a preview with made-up numbers (2.3.0)
      var help = h('div', { class: 'muted', style: 'margin:2px 0 6px 0;font-size:13px' }, [
        h('div', { text: 'These words can be used in the name, the description and the flavor text. Each one is replaced for every person who has the medal:' }),
        h('div', { text: '{n}  =  the number of the level the person reached (for example 500)' }),
        h('div', { text: '{v}  =  the number the person has now (for example 523)' }),
        h('div', { text: '{unit}  =  the text of the Unit box above (for example posts)' }),
        h('div', { text: '{name}  =  the name of the person who has the medal' }),
        h('div', { text: 'Left empty, a progression medal says {n}+ {unit} ({v}), like 500+ posts (523), and a one-time medal says nothing.' })
      ]);
      var previewBox = h('div', { class: 'card', style: 'display:none;margin:6px 0;max-width:420px' });
      function fill(text, n, v, who) {
        return String(text || '').split('{n}').join(String(n)).split('{v}').join(String(v)).split('{unit}').join(unit.value).split('{name}').join(who);
      }
      function showPreview() {
        var once = kind.value === 'once';
        var nums = levels.value.split(' ').map(Number).filter(function (x) { return x > 0; });
        var n = once ? (nums[0] || 1) : (nums[1] || nums[0] || 500);
        var levelName = !once && ownNames.checked ? nameBoxes[1].value.trim() : ''; // the preview shows level 2
        var v = once ? n : Math.round(n * 1.05) + 3;
        var who = 'Example_User';
        var unitText = unit.value ? ' ' + unit.value : '';
        var line = desc.value.trim() ? fill(desc.value, n, v, who) : (once ? '' : n + '+' + unitText + ' (' + v + ')');
        var firstIcon = iconBox.value.split(String.fromCharCode(10)).join(' ').split(' ').filter(Boolean)[0];
        previewBox.replaceChildren(
          h('div', { class: 'muted', text: 'Preview for a made-up person called ' + who + ' (level reached: ' + n + ', has ' + v + '):' }),
          h('div', { class: 'row', style: 'gap:10px;margin-top:6px' }, [
            firstIcon ? cdnImg(firstIcon, { alt: '', style: 'width:40px;height:40px;object-fit:contain' }) : '',
            h('div', {}, [
              h('strong', { text: fill(levelName || name.value, n, v, who) || '(no name yet)' }),
              line ? h('div', { text: line }) : '',
              flavor.value.trim() ? h('div', { class: 'muted', text: fill(flavor.value, n, v, who) }) : ''
            ])
          ])
        );
        previewBox.style.display = '';
      }
      function row(label, el) { return h('div', { class: 'row', style: 'margin:6px 0' }, [h('label', { text: label, style: 'min-width:130px' }), el]); }
      form.replaceChildren(h('div', { class: 'card' }, [
        h('h3', { text: isNew ? 'New medal' : 'Edit: ' + d.name }),
        row('Id', id), row('Name', name), ownNamesRow, namesRow, row('Type', kind), row('Counts', source), row('', stat), row('', req), hint,
        row('Levels', levels), row('Icons', iconBox), row('Unit', unit), row('Description', desc), help, row('Flavor text', flavor), row('', h('button', { text: 'Preview', onclick: showPreview })), previewBox, row('Look', effect), row('Order', sort), row('Switched on', enabled),
        h('div', { class: 'row' }, [
          h('button', { class: 'primary', text: 'Save', onclick: save }),
          h('button', { text: 'Cancel', onclick: function () { form.replaceChildren(); } }),
          out
        ])
      ]));
      window.scrollTo(0, document.body.scrollHeight);
    }

    function loadList() {
      api('GET', 'medals').then(function (r) {
        guard(r, function () {
          list.replaceChildren();
          if (!r.data || !r.data.ok) { list.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var medalRow = function (m) {
            return h('tr', {}, [
              h('td', {}, [icons(m)]),
              h('td', { text: m.name + (m.built_in ? ' (built in)' : '') + ((m.level_names || []).some(Boolean) ? ' · levels: ' + m.level_names.map(function (n) { return n || m.name; }).join(' / ') : '') }),
              h('td', { text: m.kind === 'once' ? 'one-time' : 'levels' }),
              h('td', { text: m.source === 'stat' ? 'profile: ' + m.req : (m.source === 'tag' ? 'tag: ' : 'search: ') + (m.source === 'stat' ? '' : m.req) }),
              h('td', { text: m.levels.join(' / ') }),
              h('td', {}, [h('span', { class: 'badge' + (m.enabled ? '' : ' off'), text: m.enabled ? 'on' : 'off' })]),
              h('td', {}, [
                h('button', { text: 'Edit', onclick: function () { edit(m); } }),
                m.built_in ? '' : h('button', { class: 'danger', text: 'Delete', onclick: function () {
                  if (!confirm('Delete the medal "' + m.name + '"? Profiles stop showing it.')) return;
                  api('DELETE', 'medals/' + m.id).then(function (r2) { guard(r2, function () { if (r2.data && r2.data.ok) loadList(); else alert(errText(r2)); }); });
                } })
              ])
            ]);
          };
          list.append(h('div', { class: 'card' }, [
            h('div', { class: 'row' }, [h('h3', { text: 'Medals' }), h('div', { class: 'sp' }), h('button', { class: 'primary', text: 'New medal', onclick: function () { edit(null); } })]),
            h('p', { class: 'muted', text: 'The script works out the medal level of each person from the numbers it collected and these thresholds, so a change here shows on every profile as soon as it is opened. Level 1 is the first image; for medals with one image the script tints it silver, gold and purple for levels 2-4.' }),
            pagedTable('medals', r.data.medals, ['Icon', 'Name', 'Type', 'Counts', 'Levels', 'State', ''], medalRow)
          ]));
        });
      });
    }

    var tOffset = 0;
    function loadTemps() {
      api('GET', 'temp-profiles?limit=' + perPage() + '&offset=' + tOffset).then(function (r) {
        guard(r, function () {
          temps.replaceChildren();
          if (!r.data || !r.data.ok) { temps.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var tbody = h('tbody', {});
          r.data.rows.forEach(function (t) {
            tbody.append(h('tr', {}, [
              h('td', { text: '#' + t.user_id + (t.user_name ? ' ' + t.user_name : '') }),
              h('td', { text: t.uploads === null ? '-' : String(t.uploads) }),
              h('td', { text: t.scanned_by ? '#' + t.scanned_by + (t.scanned_by_name ? ' ' + t.scanned_by_name : '') : '' }),
              h('td', { text: when(t.updated_at) }),
              h('td', {}, [h('span', { class: 'badge' + (t.buried ? ' off' : ''), text: t.buried ? 'buried (own numbers exist)' : 'shown' })]),
              h('td', {}, [h('button', { class: 'danger', text: 'Delete', onclick: function () {
                if (!confirm('Delete the temporary profile of user #' + t.user_id + '?')) return;
                api('DELETE', 'temp-profiles/' + t.user_id).then(function (r2) { guard(r2, function () { loadTemps(); }); });
              } })])
            ]));
          });
          temps.append(h('div', { class: 'card' }, [
            h('h3', { text: 'Temporary profiles' }),
            h('p', { class: 'muted', text: 'Made when a script user presses "Fetch badges" on the profile of somebody who does not use the script. Only you can delete them. When the person gets a real profile the temporary one is kept but never shown.' }),
            r.data.rows.length ? h('div', { class: 'tw' }, [h('table', {}, [h('thead', {}, [h('tr', {}, ['Person', 'Uploads', 'Scanned by', 'Updated', 'State', ''].map(function (t) { return h('th', { text: t }); }))]), tbody])]) : h('p', { class: 'muted', text: 'None yet.' }),
            pagerRow(tOffset, r.data.rows.length, r.data.total, function (o) { tOffset = o; loadTemps(); }, ['Newer', 'Older'])
          ]));
        });
      });
    }

    view.append(list, form, temps);
    loadList();
    loadTemps();
  }

  // ---------------------------------------------------------------- social: reports, edit pauses, comments (script 1.9.0)
  // Every entry is a small block (not a table row) so its buttons are never pushed off the screen of a phone.
  var REPORT_ELEMENT_NAMES = { pfp: 'profile picture', banner_left: 'left banner', banner_right: 'right banner', banner_top: 'top banner', bgm: 'background music', highlight: 'highlight', bio_embed: 'picture in the bio', other: 'something else' };
  var REPORT_PROBLEM_NAMES = { rating: 'missing or wrong rating', tags: 'missing or wrong tags', both: 'rating and tags' };
  function viewSocial(view) {
    var box = h('div', {});
    function who(id, name) { return '#' + id + (name ? ' ' + name : ''); }
    function srcLink(src) {
      var m = /^(post|asset):([0-9]+)$/.exec(src || '');
      if (!m) return h('span', { class: 'muted', text: src || 'no post given' });
      return h('a', { href: 'https://danbooru.donmai.us/' + (m[1] === 'post' ? 'posts/' : 'media_assets/') + m[2], target: '_blank', rel: 'noopener noreferrer', text: src });
    }
    function item(kids) { return h('div', { style: 'border-top:1px solid var(--line);padding:10px 0;display:grid;gap:6px' }, kids); }
    function line(kids) { return h('div', { style: 'overflow-wrap:anywhere' }, kids); }
    function act(path, body, ask) {
      if (ask && !confirm(ask)) return;
      api('POST', path, body).then(function (r) { guard(r, function () { if (r.data && r.data.ok) load(); else alert(errText(r)); }); });
    }

    function reportItem(rp) {
      var open = rp.status === 'open';
      var kids = [
        line([h('strong', { text: who(rp.target_id, rp.target_name) }), ' - ' + (REPORT_ELEMENT_NAMES[rp.element] || rp.element) + ': ' + (REPORT_PROBLEM_NAMES[rp.problem] || rp.problem)]),
        line([h('span', { class: 'muted', text: 'Post / asset: ' }), srcLink(rp.src)]),
        line([h('span', { class: 'muted', text: 'Reported by ' + who(rp.reporter_id, rp.reporter_name) + ' on ' + when(rp.created_at) })])
      ];
      if (rp.note) kids.push(line(['"' + rp.note + '"']));
      if (open) {
        var hours = h('input', { type: 'number', value: '6', min: '1', max: '720', style: 'width:80px' });
        var note = h('input', { type: 'text', placeholder: 'Note for yourself (optional)' });
        kids.push(h('div', { class: 'row' }, [h('span', { class: 'muted', text: 'Pause for' }), hours, h('span', { class: 'muted', text: 'hours' })]));
        kids.push(note);
        kids.push(h('div', { class: 'row' }, [
          h('button', { class: 'danger', text: 'Pause editing', onclick: function () {
            var n = Number(hours.value);
            act('reports/' + rp.id, { action: 'limit', hours: n, note: note.value }, 'Pause the profile editing of ' + who(rp.target_id, rp.target_name) + ' for ' + n + ' hour(s)?');
          } }),
          h('button', { text: 'Fixed', onclick: function () { act('reports/' + rp.id, { action: 'resolved', note: note.value }); } }),
          h('button', { text: 'Dismiss', onclick: function () { act('reports/' + rp.id, { action: 'dismiss', note: note.value }); } })
        ]));
      } else {
        kids.push(line([
          h('span', { class: 'badge' + (rp.status === 'limited' ? ' off' : ''), text: rp.status === 'limited' ? 'paused ' + rp.limit_hours + ' h' : rp.status }),
          h('span', { class: 'muted', text: ' ' + (rp.admin_note || '') + (rp.decided_at ? ' (' + when(rp.decided_at) + ')' : '') })
        ]));
      }
      return item(kids);
    }

    var COMMENT_REASON_NAMES = { rude: 'rude or hateful', spam: 'spam', picture: 'a picture that does not belong', other: 'something else' };
    function commentReportItem(rp) {
      var open = rp.status === 'open';
      var kids = [
        line([h('strong', { text: who(rp.author_id, rp.author_name) }), ' wrote on profile ' + who(rp.profile_id, rp.profile_name) + ': ' + (COMMENT_REASON_NAMES[rp.reason] || rp.reason)]),
        line(['"' + rp.body + '"']),
        line([h('span', { class: 'muted', text: 'Reported by ' + who(rp.reporter_id, rp.reporter_name) + ' on ' + when(rp.created_at) })])
      ];
      if (rp.note) kids.push(line(['Note: "' + rp.note + '"']));
      if (open) {
        var note = h('input', { type: 'text', placeholder: 'Note for yourself (optional)' });
        kids.push(note);
        kids.push(h('div', { class: 'row' }, [
          h('button', { class: 'danger', text: 'Delete the comment', onclick: function () { act('comment-reports/' + rp.id, { action: 'delete', note: note.value }, 'Delete this comment?'); } }),
          h('button', { text: 'Dismiss', onclick: function () { act('comment-reports/' + rp.id, { action: 'dismiss', note: note.value }); } }),
          h('button', { text: 'Handled', onclick: function () { act('comment-reports/' + rp.id, { action: 'resolved', note: note.value }); } })
        ]));
      } else {
        kids.push(line([
          h('span', { class: 'badge' + (rp.status === 'deleted' ? ' off' : ''), text: rp.status === 'deleted' ? 'comment deleted' : rp.status }),
          h('span', { class: 'muted', text: ' ' + (rp.admin_note || '') + (rp.decided_at ? ' (' + when(rp.decided_at) + ')' : '') })
        ]));
      }
      return item(kids);
    }

    function load() {
      api('GET', 'social').then(function (r) {
        guard(r, function () {
          box.replaceChildren();
          if (!r.data || !r.data.ok) { box.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var d = r.data;
          var open = d.reports.filter(function (x) { return x.status === 'open'; });
          var closed = d.reports.filter(function (x) { return x.status !== 'open'; });

          box.append(h('div', { class: 'card' }, [
            h('h3', { text: 'Reports of pictures (' + open.length + ' open)' }),
            h('p', { class: 'muted', text: 'People report pictures with a missing or wrong rating or tags. "Pause editing" stops that person from saving their profile for the hours you choose; they are told to fix the rating and tags of the post or asset first. Content that breaks Danbooru rules is not sent here: the script tells the reporter to go to the Danbooru staff.' }),
            open.length ? pagedDivs('reports', open, reportItem) : h('p', { class: 'muted', text: 'Nothing waiting.' })
          ]));

          var cReports = d.comment_reports || [];
          var cOpen = cReports.filter(function (x) { return x.status === 'open'; });
          var cClosed = cReports.filter(function (x) { return x.status !== 'open'; });
          box.append(h('div', { class: 'card' }, [
            h('h3', { text: 'Reported comments (' + cOpen.length + ' open)' }),
            h('p', { class: 'muted', text: 'People report comments that are rude, spam or carry a picture that does not belong. The text is kept in the report, so you still see it after the comment is gone. "Delete the comment" also closes every other open report about it.' }),
            cOpen.length ? pagedDivs('comment-reports', cOpen, commentReportItem) : h('p', { class: 'muted', text: 'Nothing waiting.' })
          ]));

          box.append(h('div', { class: 'card' }, [
            h('h3', { text: 'Paused profiles (' + d.limits.length + ')' }),
            d.limits.length ? pagedDivs('limits', d.limits, function (l) {
              return item([
                line([h('strong', { text: '#' + l.user_id }), ' until ' + when(l.until)]),
                line([h('span', { class: 'muted', text: l.reason || '' })]),
                h('div', { class: 'row' }, [h('button', { text: 'Lift the pause', onclick: function () {
                  if (!confirm('Let #' + l.user_id + ' edit their profile again?')) return;
                  api('DELETE', 'limits/' + l.user_id).then(function (r2) { guard(r2, function () { load(); }); });
                } })])
              ]);
            }) : h('p', { class: 'muted', text: 'Nobody is paused.' })
          ]));

          box.append(h('div', { class: 'card' }, [
            h('h3', { text: 'Latest profile comments' }),
            h('p', { class: 'muted', text: d.totals.friendships + ' friendships, ' + d.totals.requests + ' friend requests waiting, ' + d.totals.comments + ' comments in all. The newest 100 comments are listed.' }),
            d.comments.length ? pagedDivs('comments', d.comments, function (c) {
              return item([
                line([h('strong', { text: who(c.author_id, c.author_name) }), h('span', { class: 'muted', text: ' on profile #' + c.profile_id + ' - ' + when(c.created_at) })]),
                line([c.body]),
                h('div', { class: 'row' }, [h('button', { class: 'danger', text: 'Delete', onclick: function () {
                  if (!confirm('Delete this comment?')) return;
                  api('DELETE', 'comments/' + c.id).then(function (r2) { guard(r2, function () { load(); }); });
                } })])
              ]);
            }) : h('p', { class: 'muted', text: 'No comments yet.' })
          ]));

          var emojiCard = h('div', { class: 'card' }, [h('h3', { text: 'Custom emojis' }), h('p', { class: 'muted', text: 'Loading...' })]);
          box.append(emojiCard);
          api('GET', 'emojis').then(function (r3) {
            guard(r3, function () {
              var list = (r3.data && r3.data.emojis) || [];
              emojiCard.replaceChildren(h('h3', { text: 'Custom emojis (' + list.length + ')' }),
                list.length ? pagedDivs('emojis', list, function (e) {
                  return item([
                    line([cdnImg(e.url, { alt: e.name, style: 'width:32px;height:32px;object-fit:contain;vertical-align:middle;margin-right:8px' }), h('strong', { text: ':' + e.name + ':' }), h('span', { class: 'muted', text: ' by ' + who(e.owner_id, e.owner_name) + ' - ' + e.src })]),
                    h('div', { class: 'row' }, [h('button', { class: 'danger', text: 'Delete', onclick: function () {
                      if (!confirm('Delete the emoji :' + e.name + ': ?')) return;
                      api('DELETE', 'emojis/' + e.name).then(function (r2) { guard(r2, function () { load(); }); });
                    } })])
                  ]);
                }) : h('p', { class: 'muted', text: 'None yet.' }));
            });
          });

          var sugCard = h('div', { class: 'card' }, [h('h3', { text: 'Profile suggestions' }), h('p', { class: 'muted', text: 'Loading...' })]);
          box.append(sugCard);
          api('GET', 'suggestions').then(function (r4) {
            guard(r4, function () {
              var all = (r4.data && r4.data.suggestions) || [];
              var blocked = (r4.data && r4.data.blocked) || [];
              function send(method, path, ask) {
                if (ask && !confirm(ask)) return;
                api(method, path).then(function (r2) { guard(r2, function () { if (r2.data && r2.data.ok) load(); else alert(errText(r2)); }); });
              }
              function shown(v) {
                if (v === null || v === undefined || v === '') return 'none';
                var t = typeof v === 'string' ? v : JSON.stringify(v);
                return t.length > 200 ? t.slice(0, 200) + '...' : t;
              }
              sugCard.replaceChildren(
                h('h3', { text: 'Profile suggestions (' + all.filter(function (x) { return x.status === 'open'; }).length + ' open)' }),
                h('p', { class: 'muted', text: 'People with a passkey suggest a customization for somebody who does not use the script. With a score of ' + ((r4.data && r4.data.need) || 10) + ' after ' + ((r4.data && r4.data.days) || 7) + ' days it goes on that profile. Delete removes the suggestion; a profile it already changed stays as it is (put an older version back in History). Switch off stops all suggestions for that person.' }),
                all.length ? pagedDivs('suggestions', all, function (x) {
                  var kids = [
                    line([h('a', { href: 'https://danbooru.donmai.us/users/' + x.target_id, target: '_blank', rel: 'noopener noreferrer', text: who(x.target_id, x.target_name) }), h('span', { class: 'muted', text: ' by ' + who(x.author_id, x.author_name) + ' - ' + when(x.created_at) })]),
                    line([h('span', { class: 'badge' + (x.status === 'open' ? '' : ' off'), text: x.status }), h('span', { class: 'muted', text: ' score ' + x.score + ' (' + x.up + ' up, ' + x.meh + ' meh, ' + x.down + ' down)' + (x.status === 'open' ? ', ends ' + when(x.ends_at) : '') + (x.note ? ' - ' + x.note : '') })]),
                    line(['Reason: ' + x.reason])
                  ];
                  Object.keys(x.changes || {}).forEach(function (f) {
                    if (shown(x.changes[f]) === shown(x.before && x.before[f])) return;
                    kids.push(line([h('span', { class: 'muted', text: f + ': ' }), shown(x.before && x.before[f]) + ' -> ' + shown(x.changes[f])]));
                  });
                  kids.push(h('div', { class: 'row' }, [
                    h('button', { class: 'danger', text: 'Delete', onclick: function () { send('DELETE', 'suggestions/' + x.id, 'Delete this suggestion and its votes?'); } }),
                    h('button', { text: 'Switch off for this person', onclick: function () { send('POST', 'suggestions/block/' + x.target_id, 'Stop all suggestions for ' + who(x.target_id, x.target_name) + '?'); } })
                  ]));
                  return item(kids);
                }) : h('p', { class: 'muted', text: 'None yet.' }),
                blocked.length ? pagedDivs('suggest-blocked', blocked, function (b) {
                  return item([line(['Switched off for #' + b.user_id]), h('div', { class: 'row' }, [h('button', { text: 'Allow again', onclick: function () { send('DELETE', 'suggestions/block/' + b.user_id); } })])]);
                }) : h('span', {})
              );
            });
          });

          if (closed.length) box.append(h('div', { class: 'card' }, [h('h3', { text: 'Decided reports' }), pagedDivs('closed', closed, reportItem)]));
          if (cClosed.length) box.append(h('div', { class: 'card' }, [h('h3', { text: 'Decided comment reports' }), pagedDivs('closed-comments', cClosed, commentReportItem)]));
        });
      });
    }
    view.append(box);
    load();
  }

  // ---------------------------------------------------------------- the forum (2.4.0)
  function viewForum(view) {
    var box = h('div', {});
    function who(id, name) { return '#' + id + (name ? ' ' + name : ''); }
    function item(kids) { return h('div', { style: 'border-top:1px solid var(--line);padding:10px 0;display:grid;gap:6px' }, kids); }
    function line(kids) { return h('div', { style: 'overflow-wrap:anywhere' }, kids); }
    function run(method, path, body, ask) {
      if (ask && !confirm(ask)) return;
      api(method, path, body).then(function (r) { guard(r, function () { if (r.data && r.data.ok) load(); else alert(errText(r)); }); });
    }
    function topicItem(t) {
      return item([
        line([h('strong', { text: t.title }), h('span', { class: 'muted', text: ' ' + t.category + (t.sticky ? ' - pinned' : '') + (t.locked ? ' - locked' : '') })]),
        line([h('span', { class: 'muted', text: who(t.author_id, t.author_name) + ' - ' + t.posts + ' posts - last ' + when(t.updated_at) })]),
        h('div', { class: 'row' }, [
          h('button', { text: t.sticky ? 'Unpin' : 'Pin to the top', onclick: function () { run('POST', 'forum/topics/' + t.id, { action: t.sticky ? 'unsticky' : 'sticky' }); } }),
          h('button', { text: t.locked ? 'Unlock' : 'Lock', onclick: function () { run('POST', 'forum/topics/' + t.id, { action: t.locked ? 'unlock' : 'lock' }); } }),
          h('button', { class: 'danger', text: 'Delete the topic', onclick: function () { run('POST', 'forum/topics/' + t.id, { action: 'delete' }, 'Delete this topic and all its posts?'); } })
        ])
      ]);
    }
    function postItem(p) {
      return item([
        line([h('strong', { text: who(p.author_id, p.author_name) }), h('span', { class: 'muted', text: ' in ' + p.title + ' - ' + when(p.created_at) })]),
        line([p.body.slice(0, 600)]),
        h('div', { class: 'row' }, [h('button', { class: 'danger', text: 'Delete', onclick: function () { run('DELETE', 'forum/posts/' + p.id, undefined, 'Delete this post? The first post of a topic takes the whole topic with it.'); } })])
      ]);
    }
    function load() {
      api('GET', 'forum').then(function (r) {
        guard(r, function () {
          box.replaceChildren();
          if (!r.data || !r.data.ok) { box.append(h('p', { class: 'bad', text: errText(r) })); return; }
          box.append(h('div', { class: 'card' }, [
            h('h3', { text: 'Topics (' + r.data.topics.length + ')' }),
            h('p', { class: 'muted', text: 'Members read and write the forum in the script (the Forum button in the navigation bar). Here you pin, lock and delete. To stop one person from posting, disable their profile.' }),
            r.data.topics.length ? pagedDivs('topics', r.data.topics, topicItem) : h('p', { class: 'muted', text: 'No topics yet.' })
          ]));
          box.append(h('div', { class: 'card' }, [
            h('h3', { text: 'Latest posts' }),
            r.data.posts.length ? pagedDivs('posts', r.data.posts, postItem) : h('p', { class: 'muted', text: 'No posts yet.' })
          ]));
        });
      });
    }
    view.append(box);
    load();
  }


  // ---------------------------------------------------------------- rules: the numbers the admin can change (2.7.0)
  function viewRules(view) {
    var numbers = h('div', {});
    var tagRules = h('div', {});
    view.append(numbers, tagRules);
    var saved = '';
    function load() {
      api('GET', 'rules').then(function (r) {
        guard(r, function () {
          numbers.replaceChildren();
          if (!r.data || !r.data.ok) { numbers.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var inputs = {};
          var defaults = {};
          var out = h('span', { class: 'muted', text: saved });
          saved = '';
          r.data.groups.forEach(function (g) {
            var card = h('div', { class: 'card' }, [h('h3', { text: g.title }), g.note ? h('p', { class: 'muted', text: g.note }) : '']);
            g.rules.forEach(function (rule) {
              var input = h('input', { type: 'number', min: String(rule.min), max: String(rule.max), step: rule.decimals ? '0.1' : '1', value: String(r.data.values[rule.key]), style: 'width:120px' });
              inputs[rule.key] = input;
              defaults[rule.key] = rule.def;
              card.append(h('div', { class: 'row', style: 'margin-top:8px' }, [h('span', { class: 'grow', text: rule.label }), input, h('span', { class: 'muted', style: 'min-width:100px', text: 'default ' + rule.def })]));
            });
            numbers.append(card);
          });
          function save() {
            var values = {};
            Object.keys(inputs).forEach(function (k) { values[k] = inputs[k].value.trim() === '' ? null : Number(inputs[k].value); });
            out.textContent = 'Saving...';
            api('PUT', 'rules', { values: values }).then(function (r2) {
              guard(r2, function () {
                if (!r2.data || !r2.data.ok) { out.textContent = errText(r2); return; }
                saved = 'Saved. Scripts pick the new numbers up within a few hours.';
                load();
              });
            });
          }
          function reset() {
            Object.keys(inputs).forEach(function (k) { inputs[k].value = String(defaults[k]); });
            out.textContent = 'The defaults are filled in. Press Save numbers to use them.';
          }
          numbers.append(h('div', { class: 'card' }, [h('div', { class: 'row' }, [h('button', { class: 'primary', text: 'Save numbers', onclick: save }), h('button', { text: 'Fill in the defaults', onclick: reset }), out])]));
          loadTagRules(tagRules);
        });
      });
    }
    load();
  }

  function loadTagRules(rulesBox) {
    api('GET', 'tag-rules').then(function (r) {
      guard(r, function () {
        rulesBox.replaceChildren();
        if (!r.data || !r.data.ok) { rulesBox.append(h('p', { class: 'bad', text: errText(r) })); return; }
        var inputs = {};
        var out = h('span', { class: 'muted' });
        var tbody = h('tbody', {});
        RULE_CATEGORIES.forEach(function (c) {
          var v = r.data.rules[c];
          var min = h('input', { type: 'number', min: '1', step: '1', value: String(v.min), style: 'width:74px' });
          var pct = h('input', { type: 'number', min: '0', max: '50', step: '0.001', value: String(v.pct), style: 'width:74px' });
          var hon = h('input', { type: 'number', min: '1', step: '1', value: String(v.honorary), style: 'width:74px' });
          var plus = h('input', { type: 'checkbox' });
          plus.checked = !!v.plus;
          inputs[c] = { min: min, pct: pct, hon: hon, plus: plus };
          tbody.append(h('tr', {}, [h('td', { text: c }), h('td', {}, [min]), h('td', {}, [pct]), h('td', {}, [plus]), h('td', {}, [hon])]));
        });
        var regradeOut = h('span', { class: 'muted' });
        var regradeButton = h('button', { text: 'Re-grade all badges', onclick: function () {
          if (!confirm('Judge every tag badge again? First from its saved numbers, then (for badges written before the place fix) from the finished rankings. Nothing is read from Danbooru here and no badge is taken away. People whose badge needs live numbers (a top 15 place, an old 1% badge, a ranking that no longer supports the badge) are put into a small priority scan, if the scan bot is on.')) return;
          var sum = { checked: 0, changed: 0, kept: 0, fixed: 0, live: 0, owner: 0, undecided: 0, wanted: 0, queued: 0, others: 0, botOff: false };
          var moves = {};
          regradeButton.disabled = true;
          function round(after) {
            regradeOut.textContent = 'Working... ' + sum.checked + ' badges checked, ' + sum.changed + ' changed';
            api('POST', 'tag-badges/regrade', after ? { after: after } : {}).then(function (r3) {
              guard(r3, function () {
                var d = r3.data;
                if (!d || !d.ok) { regradeOut.textContent = errText(r3); regradeButton.disabled = false; return; }
                sum.checked += d.checked; sum.changed += d.changed; sum.kept += d.kept;
                var cs = d.census || {};
                sum.fixed += cs.fixed || 0; sum.live += cs.live || 0; sum.owner += cs.owner || 0; sum.undecided += cs.undecided || 0;
                sum.wanted += d.wanted_scan || 0;
                if (d.scan) { sum.queued += d.scan.queued || 0; sum.others += d.scan.others || 0; if (d.scan.bot_on === false && (d.wanted_scan || 0) > 0) sum.botOff = true; }
                Object.keys(d.moves || {}).forEach(function (k) { moves[k] = (moves[k] || 0) + d.moves[k]; });
                if (d.next) { round(d.next); return; }
                var list = Object.keys(moves).map(function (k) { return k + ': ' + moves[k]; }).join(', ');
                regradeOut.textContent = 'Done. ' + sum.checked + ' badges checked, ' + sum.changed + ' changed' + (list ? ' (' + list + ')' : '') + ', ' + sum.kept + ' left as they are because their saved numbers no longer earn anything (the next real check decides). From the rankings: ' + sum.fixed + ' places corrected on the spot, ' + sum.live + ' badges need live numbers (' + sum.queued + ' people put into a priority scan' + (sum.others ? ', ' + sum.others + ' without the script are left to the next temporary scan' : '') + (sum.botOff ? '; the scan bot is OFF, so nobody was queued: switch it on and press this button again' : '') + '), ' + sum.owner + ' badges that people claimed themselves differ from the ranking (their own script corrects those when they visit), ' + sum.undecided + ' could not be decided either way.';
                regradeButton.disabled = false;
              });
            });
          }
          round(null);
        } });
        function save() {
          var rules = {};
          RULE_CATEGORIES.forEach(function (c) {
            rules[c] = { min: Number(inputs[c].min.value), pct: Number(inputs[c].pct.value || 0), plus: !!inputs[c].plus.checked, honorary: Number(inputs[c].hon.value) };
          });
          out.textContent = 'Saving...';
          api('PUT', 'tag-rules', { rules: rules }).then(function (r2) {
            guard(r2, function () { out.textContent = r2.data && r2.data.ok ? 'Saved. Scripts pick the new numbers up the next time they ask.' : errText(r2); });
          });
        }
        rulesBox.append(h('div', { class: 'card' }, [
          h('h3', { text: 'Tag badge rules' }),
          h('p', { class: 'muted', text: 'Numbers are uploads of the tag. "% of the tag" is a percent of all the posts of the tag (0 = off). With "Added on top" ticked a normal badge needs Needs PLUS that percentage (general 200 + 0.1%: a tag of 500,000 posts needs 700 uploads); without it the badge needs the BIGGER of the two, so small tags keep the easy base number. Either way a huge tag like 1girl needs so many uploads that it drops out on its own. On top of that a person must be in the top ' + r.data.ranks.pct5 + '% of the uploaders of the tag (or top 10 / 3 / 1; the top ' + r.data.ranks.pct4 + '% gets its own tier). An honorary badge needs the honorary number of uploads AND more than ' + r.data.honorary_percent + '% of all the posts of the tag. Honorary badges are only for people BELOW the normal requirement of the category and are shown in front of all the others; somebody who has the normal requirement as well keeps a normal badge in the normal section and gets a purple glow. Tags with "' + r.data.blocked.join('", "') + '" in the name can never be badges.' }),
          h('div', { class: 'tw' }, [h('table', {}, [h('thead', {}, [h('tr', {}, ['Category', 'Needs', '% of tag', 'Added on top', 'Honorary'].map(function (t) { return h('th', { text: t }); }))]), tbody])]),
          h('div', { class: 'row', style: 'margin-top:8px' }, [h('button', { class: 'primary', text: 'Save rules', onclick: save }), out]),
          h('h3', { text: 'Re-grade the badges', style: 'margin-top:14px' }),
          h('p', { class: 'muted', text: 'Judges every tag badge somebody holds again from the numbers saved with it (uploads, size of the tag, place, uploaders) against the rules above. Nothing is read from Danbooru, nobody is scanned and no badge is taken away: it only fixes the tier and the honorary mark, for example somebody who has the normal requirement and also the honorary share of a tag but was put under Honorary. The scan bot also does this once by itself after the update.' }),
          h('div', { class: 'row', style: 'margin-top:6px' }, [regradeButton, regradeOut])
        ]));
      });
    });
  }

  // ---------------------------------------------------------------- tag badges and badge update requests (BUR)
  var BADGE_CATEGORIES = ['copyright', 'character', 'artist', 'general', 'meta'];
  var TIER_NAMES = { share: 'old rule: 1% of the posts', top5pct: 'top 5%', top1pct: 'top 1%', top10: 'top 10', top3: 'top 3', top1: 'top 1', honorary: 'honorary (over a third of the tag)' };
  var RULE_CATEGORIES = ['artist', 'copyright', 'character', 'general', 'meta'];
  function viewBadges(view) {
    api('GET', 'rules').then(function (r) {
      if (!r.data || !r.data.ok) return;
      var v = r.data.values;
      TIER_NAMES.top1pct = 'top ' + v.rank4_pct + '%';
      TIER_NAMES.top5pct = 'top ' + v.rank5_pct + '%';
      TIER_NAMES.honorary = 'honorary (over ' + v.honorary_pct + '% of the tag)';
    });
    var votes = h('div', {});
    var list = h('div', {});
    var form = h('div', {});
    var detail = h('div', {});

    function pic(u) { return cdnImg(u, { alt: '', style: 'width:28px;height:28px;object-fit:contain' }); }
    function tagUrl(tag) { return 'tag-badges/' + encodeURIComponent(tag); }
    var exclBox = h('div', {});
    function reload() { loadVotes(); loadExclusions(); loadList(); }

    function loadExclusions() {
      api('GET', 'tag-exclusions').then(function (r) {
        guard(r, function () {
          exclBox.replaceChildren();
          if (!r.data || !r.data.ok) { exclBox.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var out = h('span', { class: 'muted' });
          var tag = h('input', { type: 'text', placeholder: 'tag_name', style: 'max-width:220px' });
          var category = h('select', {}, RULE_CATEGORIES.map(function (c) { return h('option', { value: c, text: c }); }));
          var reason = h('input', { type: 'text', placeholder: 'why (optional)', style: 'max-width:260px' });
          var exclRow = function (x) {
            return h('tr', {}, [
              h('td', { text: x.tag }), h('td', { text: x.category || '' }), h('td', { text: x.reason || '' }),
              h('td', { text: x.excluded_by === 'admin' ? 'you' : x.excluded_by === 'vote' ? 'a vote' : x.excluded_by }),
              h('td', { text: when(x.created_at) }),
              h('td', {}, [h('button', { text: 'Bring back', onclick: function () {
                api('DELETE', 'tag-exclusions/' + encodeURIComponent(x.tag)).then(function (r2) { guard(r2, function () { if (r2.data && r2.data.ok) loadExclusions(); else alert(errText(r2)); }); });
              } })])
            ]);
          };
          function add() {
            var t = tag.value.trim().toLowerCase();
            if (!t) { out.textContent = 'Type a tag.'; return; }
            out.textContent = 'Saving...';
            api('PUT', 'tag-exclusions/' + encodeURIComponent(t), { category: category.value, reason: reason.value.trim() }).then(function (r2) {
              guard(r2, function () { if (r2.data && r2.data.ok) { tag.value = ''; reason.value = ''; loadExclusions(); } else out.textContent = errText(r2); });
            });
          }
          exclBox.append(h('div', { class: 'card' }, [
            h('h3', { text: 'Tags that are not badges' }),
            h('p', { class: 'muted', text: 'Tags the people voted out (or you put here). Nothing is deleted: a badge of an excluded tag disappears from the profiles, its holders stay in the database, and bringing the tag back shows it again. The scan bot leaves these tags alone. For a tag nobody has a badge for yet, pick its category when you add it.' }),
            h('div', { class: 'row', style: 'margin:6px 0' }, [tag, category, reason, h('button', { text: 'Take out', onclick: add }), out]),
            r.data.exclusions.length ? pagedTable('exclusions', r.data.exclusions, ['Tag', 'Category', 'Reason', 'By', 'When', ''], exclRow) : h('p', { class: 'muted', text: 'No tag is excluded.' })
          ]));
        });
      });
    }

    function isRenameQ(q) { return !q.kind || q.kind === 'rename'; }

    function loadVotes() {
      api('GET', 'bur').then(function (r) {
        guard(r, function () {
          votes.replaceChildren();
          if (!r.data || !r.data.ok) { votes.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var voteRow = function (q) {
            var state = q.status;
            if (q.status === 'open') state = 'voting, ends ' + when(q.ends_at);
            if (q.status === 'tie') state = 'TIE, expires ' + when(q.decided_at + r.data.tie_seconds);
            var buttons = [];
            if (q.status === 'tie') buttons.push(h('button', { class: 'primary', text: 'Pick this one', onclick: function () {
              if (!confirm('Apply this request to the badge "' + q.tag + '"? Only what it changes is written.')) return;
              api('POST', 'bur/' + q.id + '/pick', {}).then(function (r2) { guard(r2, function () { if (r2.data && r2.data.ok) reload(); else alert(errText(r2)); }); });
            } }));
            if (q.status === 'open') buttons.push(h('button', { class: 'primary', text: 'Approve now', onclick: function () {
              if (!confirm(isRenameQ(q) ? 'Approve this request now? Only what it changes goes onto the badge "' + q.tag + '". Other requests for the same thing are thrown out.' : (q.kind === 'exclude' ? 'Approve now? The tag "' + q.tag + '" is taken out of the badges at once.' : q.kind === 'badge' ? 'Approve now? The tag "' + q.tag + '" is allowed to become a badge: the uploaders scan counts it from the next minute on.' : 'Approve now? The tag "' + q.tag + '" comes back at once.'))) return;
              api('POST', 'bur/' + q.id + '/approve', {}).then(function (r2) { guard(r2, function () { if (r2.data && r2.data.ok) reload(); else alert(errText(r2)); }); });
            } }));
            if (q.status === 'tie' || q.status === 'open') buttons.push(h('button', { class: 'danger', text: 'Reject', onclick: function () {
              if (!confirm('Throw out this request?')) return;
              api('POST', 'bur/' + q.id + '/reject', {}).then(function (r2) { guard(r2, function () { if (r2.data && r2.data.ok) reload(); else alert(errText(r2)); }); });
            } }));
            var isRename = !q.kind || q.kind === 'rename';
            if (!isRename) buttons = buttons.filter(function (b) { return b.textContent !== 'Pick this one'; });
            return h('tr', {}, [
              h('td', { text: q.tag }),
              h('td', {}, [isRename
                ? h('span', { class: 'row', style: 'gap:6px' }, [pic(q.old_icon), h('span', { text: q.old_name }), h('span', { text: '->' }), pic(q.new_icon), h('span', { text: q.new_name }), (q.new_flavor || '') !== (q.old_flavor || '') ? h('span', { class: 'muted', text: ' flavor: "' + (q.old_flavor || '') + '" -> "' + (q.new_flavor || '') + '"' }) : ''])
                : h('span', {}, [h('strong', { text: q.kind === 'exclude' ? 'Take out of the badges' : q.kind === 'badge' ? 'Make it a badge' + (q.total ? ' (' + Number(q.total).toLocaleString('en-US') + ' posts)' : '') : 'Bring back' }), q.reason ? h('span', { class: 'muted', text: ' - ' + q.reason }) : '', h('span', { class: 'muted', text: ' (needs a score of ' + (q.min_score || 2) + ')' })])]),
              h('td', { text: '#' + q.requested_by + (q.requested_by_name ? ' ' + q.requested_by_name : '') }),
              h('td', { text: q.ups + ' up / ' + q.meh + ' meh / ' + q.downs + ' down (score ' + q.score + ')' }),
              h('td', { text: state }),
              h('td', {}, buttons)
            ]);
          };
          votes.append(h('div', { class: 'card' }, [
            h('h3', { text: 'Badge update requests (BUR)' }),
            h('p', { class: 'muted', text: 'A badge update vote runs for a few days. At the end the request with the highest score wins if it reaches the score set for it. Requests that change different things (name, icon, flavor text) do not compete, so more than one can win. There are also votes to take a tag out, to bring it back and to make a general or meta tag a badge (winning that one lets the uploaders scan count the tag). How long each vote runs and the score it needs are on the Rules tab. When the wish is already clear you can press "Approve now" and it takes effect at once. A tie waits here for you; if you pick nothing in time the tied requests expire and the badge can be requested again.' }),
            r.data.requests.length ? pagedTable('votes', r.data.requests, ['Tag', 'Before -> after', 'Asked by', 'Votes', 'State', ''], voteRow) : h('p', { class: 'muted', text: 'No requests.' })
          ]));
        });
      });
    }

    function edit(b) {
      var isNew = !b;
      var d = b || { tag: '', category: 'copyright', name: '', icon: '', flavor: '' };
      var out = h('span', { class: 'muted' });
      var tag = h('input', { type: 'text', value: d.tag, placeholder: 'blue_archive', disabled: !isNew, style: 'max-width:260px' });
      var category = h('select', {}, (d.category === 'advanced' ? ['advanced'] : BADGE_CATEGORIES).map(function (c) { return h('option', { value: c, text: c }); }));
      category.value = d.category;
      var name = h('input', { type: 'text', value: d.name, placeholder: 'Blue Archive', style: 'max-width:260px' });
      var icon = h('input', { type: 'text', value: d.icon, placeholder: 'https://cdn.donmai.us/original/ab/cd/abcd....png', style: 'min-width:340px' });
      var flavor = h('input', { type: 'text', value: d.flavor || '', placeholder: 'A line of lore under the badge name (optional, up to 160 characters)', style: 'min-width:340px', maxlength: '160' });
      function save() {
        out.textContent = 'Saving...';
        api('PUT', tagUrl(isNew ? tag.value.trim().toLowerCase() : d.tag), { name: name.value, icon: icon.value.trim(), category: category.value, flavor: flavor.value }).then(function (r) {
          guard(r, function () {
            if (r.data && r.data.ok) { form.replaceChildren(); reload(); } else out.textContent = errText(r);
          });
        });
      }
      function row(label, el) { return h('div', { class: 'row', style: 'margin:6px 0' }, [h('label', { text: label, style: 'min-width:130px' }), el]); }
      form.replaceChildren(h('div', { class: 'card' }, [
        h('h3', { text: isNew ? 'New badge' : 'Edit: ' + d.tag }),
        row('Tag', tag), row('Category', category), row('Name', name), row('Icon link', icon), row('Flavor text', flavor),
        h('div', { class: 'row' }, [h('button', { class: 'primary', text: 'Save', onclick: save }), h('button', { text: 'Cancel', onclick: function () { form.replaceChildren(); } }), out])
      ]));
      window.scrollTo(0, document.body.scrollHeight);
    }

    function showHolders(b) {
      api('GET', tagUrl(b.tag)).then(function (r) {
        guard(r, function () {
          detail.replaceChildren();
          if (!r.data || !r.data.ok) { detail.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var holderRow = function (x) {
            return h('tr', {}, [
              h('td', { text: '#' + x.user_id + (x.user_name ? ' ' + x.user_name : '') }),
              h('td', { text: String(x.count) + (x.total === null ? '' : ' of ' + x.total) }),
              h('td', { text: (x.rank === null ? '' : '#' + x.rank + (x.uploaders ? ' of ' + x.uploaders + '+ ' : ' ')) + (TIER_NAMES[x.tier] || x.tier) + (x.honorary && x.tier !== 'honorary' ? ' + honorary' : '') + (x.scanned_by === 0 ? ' (scan bot)' : '') }),
              h('td', { text: when(x.updated_at) }),
              h('td', {}, [h('button', { class: 'danger', text: 'Remove', onclick: function () {
                if (!confirm('Take the badge away from user #' + x.user_id + '? Their script gives it back at the next check if they still qualify.')) return;
                api('DELETE', tagUrl(b.tag) + '/holders/' + x.user_id).then(function (r2) { guard(r2, function () { showHolders(b); loadList(); }); });
              } })])
            ]);
          };
          detail.append(h('div', { class: 'card' }, [
            h('div', { class: 'row' }, [h('h3', { text: 'Holders of ' + b.tag }), h('div', { class: 'sp' }), h('button', { text: 'Close', onclick: function () { detail.replaceChildren(); } })]),
            r.data.holders.length ? pagedTable('holders:' + b.tag, r.data.holders, ['Person', 'Uploads', 'Rank', 'Checked', ''], holderRow) : h('p', { class: 'muted', text: 'Nobody holds it right now.' })
          ]));
        });
      });
    }

    function loadList() {
      api('GET', 'tag-badges').then(function (r) {
        guard(r, function () {
          list.replaceChildren();
          if (!r.data || !r.data.ok) { list.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var badgeRow = function (b) {
            return h('tr', {}, [
              h('td', {}, [pic(b.icon)]),
              h('td', { text: b.name }),
              h('td', { text: b.query ? b.tag + ' (' + b.query + ')' : b.tag }),
              h('td', { text: b.category }),
              h('td', { text: String(b.holders) }),
              h('td', { text: b.named_by ? '#' + b.named_by + (b.named_by_name ? ' ' + b.named_by_name : '') : (b.named_by_name || '') }),
              h('td', {}, [b.pending ? h('span', { class: 'badge', text: 'vote open' }) : '']),
              h('td', {}, [
                h('button', { text: 'Holders', onclick: function () { showHolders(b); } }),
                h('button', { text: 'Edit', onclick: function () { edit(b); } }),
                h('button', { class: 'danger', text: 'Delete', onclick: function () {
                  if (!confirm('Delete the badge "' + b.name + '" for the tag ' + b.tag + '? Its holders and requests go with it. The next person to qualify names it again.')) return;
                  api('DELETE', tagUrl(b.tag)).then(function (r2) { guard(r2, function () { if (r2.data && r2.data.ok) { detail.replaceChildren(); reload(); } else alert(errText(r2)); }); });
                } })
              ])
            ]);
          };
          list.append(h('div', { class: 'card' }, [
            h('div', { class: 'row' }, [h('h3', { text: 'Tag badges' }), h('div', { class: 'sp' }), h('button', { class: 'primary', text: 'New badge', onclick: function () { edit(null); } })]),
            h('p', { class: 'muted', text: 'The first person who qualifies for a tag names its badge and picks the icon. After that only a vote (BUR) or you change them. Deleting a badge removes it from every profile.' }),
            r.data.badges.length ? pagedTable('badges', r.data.badges, ['Icon', 'Name', 'Tag', 'Category', 'Holders', 'Named by', 'Vote', ''], badgeRow) : h('p', { class: 'muted', text: 'No badges yet.' })
          ]));
        });
      });
    }

    view.append(h('p', { class: 'muted', text: 'The numbers a tag needs for a badge, the rank cutoffs and the vote scores are on the Rules tab.' }), votes, exclBox, list, form, detail);
    reload();
  }

  // ---------------------------------------------------------------- scan bot (2.2.0)
  function viewScan(view) {
    var box = h('div', {});
    var out = h('p', { class: 'muted' });
    function call(path, body, okText) {
      out.textContent = 'Working...';
      api('POST', path, body || {}).then(function (r) {
        guard(r, function () { out.textContent = r.data && r.data.ok ? (okText || 'Done.') : errText(r); reload(); });
      });
    }
    function jobLine(j) { return (j.kind === 'new' ? 'new members (scanned on registration)' : j.kind) + ' scan #' + j.id + ': ' + j.status + ', ' + j.done + ' of ' + j.total + ' people' + (j.failed ? ', ' + j.failed + ' failed' : ''); }
    function reload() {
      api('GET', 'scan').then(function (r) {
        guard(r, function () {
          box.replaceChildren();
          if (!r.data || !r.data.ok) { box.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var d = r.data;
          var cur = d.current;
          var head = [
            h('div', { class: 'row' }, [
              h('h3', { text: 'Badge scan' }),
              h('span', { class: 'badge', text: d.on ? (d.paused_until ? 'on, waiting' : 'on') : 'off' }),
              h('div', { class: 'sp' }),
              h('button', { class: d.on ? 'danger' : 'primary', text: d.on ? 'Switch off' : 'Switch on', onclick: function () { call('scan/toggle', { on: !d.on }, d.on ? 'The bot is off.' : 'The bot is on. Start a scan below.'); } })
            ]),
            h('p', { class: 'muted', text: 'The bot goes through people ahead of time and saves their medal numbers and tag badges, so everything is ready when they (or a visitor) open a profile. It reads Danbooru slowly, a little every minute (' + d.limits.tick_requests + ' requests and database queries per minute, ' + d.limits.pace_ms + ' ms between two requests to Danbooru). Tag badges that nobody has made yet are not created: they are only saved, and the person is told in Customize Profile that they are available. If Danbooru refuses (429 or its bot protection) the bot stops for 30 minutes and you get a push message; the python scripts (agent/dpc_scan.py) do the same scans from your own computer.' })
          ];
          if (d.paused_until) head.push(h('p', { class: 'bad', text: 'Paused until ' + when(d.paused_until) + (d.last_error ? ': ' + d.last_error : '') }), h('button', { text: 'Resume now', onclick: function () { call('scan/resume', {}, 'Resumed. The rests of both scans are cleared.'); } }));
          else if (d.last_error) head.push(h('p', { class: 'muted', text: 'Last problem (' + when(d.last_error_at) + '): ' + d.last_error }));
          box.append(h('div', { class: 'card' }, head));

          // 2.2.2: what it is doing right now, so a scan that shows "0 of 46 people" is never a mystery
          var STEP_NAMES = { name: 'looking up the name', stats: 'reading the profile numbers', noter: 'counting translated posts', extra: 'reading more numbers', feedback: 'reading the feedback', names: 'looking up the names of feedback givers', related: 'listing the tags', verify: 'checking the tags one by one', save: 'saving', done: 'finished' };
          var live = [];
          if (d.working_on) {
            var w = d.working_on;
            live.push(h('p', { text: 'Working on: ' + (w.user_name || ('user #' + w.user_id)) + ' (#' + w.user_id + '), step "' + (STEP_NAMES[w.step] || w.step) + '"' + (w.of ? ', ' + w.checked + ' of ' + w.of + ' tags checked' : '') + (w.tries ? ', try ' + w.tries : '') + '.' }));
            if (w.error) live.push(h('p', { class: 'bad', text: 'Last problem with this person: ' + w.error }));
          } else if (cur) live.push(h('p', { class: 'muted', text: 'Nobody is being scanned at this moment (the next person is taken at the next minute).' }));
          else live.push(h('p', { class: 'muted', text: 'No scan is running.' }));
          if (d.last_tick) {
            var lt = d.last_tick;
            live.push(h('p', { class: 'muted', text: 'Last minute (' + when(lt.at) + '): ' + (lt.turn === 'census' ? 'it was the turn of the uploaders scan' + (lt.census ? ' (tag ' + lt.census + ')' : '') : lt.turn === 'people' ? 'it was the turn of the badge scan' : 'nothing to do') + ', ' + (lt.requests || 0) + ' requests to Danbooru' + (lt.processed ? ', ' + lt.processed + ' people moved on' : '') + (lt.settled ? ', ' + lt.settled + ' waiting people finished from the uploaders scan' : '') + (lt.blocked ? ', Danbooru said "' + lt.blocked + '"' : '') + (lt.error ? ', problem: ' + lt.error : '') + '.' }));
          } else if (d.on) live.push(h('p', { class: 'muted', text: 'The bot has not run a minute yet. If this stays like this, check the one-minute cron trigger of the Worker.' }));
          if (d.waiting && d.waiting.people) live.push(h('p', { text: d.waiting.people + ' people are waiting for the uploaders scan to count ' + d.waiting.tags + ' tags (they qualify by their number of posts, but there is no ranking of the tag yet).' + (d.waiting.ready ? ' ' + d.waiting.ready + ' of them can be finished as soon as the next minute.' : '') }));
          if (d.census_paused_until) live.push(h('p', { class: 'muted', text: 'The uploaders scan is resting until ' + when(d.census_paused_until) + ' (Danbooru held it back). The badge scan keeps going meanwhile.' }));
          (d.problems || []).forEach(function (pr) { live.push(h('p', { class: 'muted', text: 'Problem seen with ' + (pr.user_name || ('user #' + pr.user_id)) + ': ' + pr.error + (pr.tries ? ' (try ' + pr.tries + ')' : '') })); });
          box.append(h('div', { class: 'card' }, [h('h3', { text: 'What it is doing' })].concat(live)));

          function kindCard(kind, title, doneAt, extra) {
            var running = cur && cur.kind === kind;
            var queued = d.jobs.some(function (j) { return j.kind === kind && (j.status === 'queued' || j.status === 'running'); });
            return h('div', { class: 'card' }, [
              h('h3', { text: title }),
              h('p', { class: 'muted', text: extra }),
              h('p', { text: doneAt ? 'Last finished: ' + when(doneAt) : 'Never finished yet. The first scan is started by you.' }),
              h('div', { class: 'row' }, [
                h('button', { class: 'primary', text: doneAt ? 'Scan again now' : 'Start the first scan', disabled: !d.on || queued, onclick: function () {
                  if (!confirm('Start the ' + kind + ' scan?')) return;
                  call('scan/start', { kind: kind }, 'Started.');
                } }),
                running ? h('button', { class: 'danger', text: 'Stop it', onclick: function () { call('scan/stop', { kind: kind }, 'Stopped.'); } }) : ''
              ])
            ]);
          }
          box.append(kindCard('verified', 'Verified people (the script users)', d.done_verified_at, 'Everybody with a passkey or a saved profile. After the first run it repeats itself every ' + d.rescan_days + ' days' + (d.next_auto_at ? ' (next: ' + when(d.next_auto_at) + ')' : '') + '. People can always press the refresh in their own editor if they are impatient.'));
          box.append(kindCard('temporary', 'Temporary profiles (the top 1000 uploaders)', d.done_temporary_at, 'The top 1000 uploaders of Danbooru (10 pages of the user list sorted by uploads) who do not use the script. It never repeats by itself: only when you start it.'));

          if (cur) {
            var total = cur.total || 0;
            var done = cur.done + cur.failed;
            box.append(h('div', { class: 'card' }, [
              h('h3', { text: 'Running now' }),
              h('p', { text: jobLine(cur) + (cur.phase === 'list' ? ' - listing the top uploaders first' : '') }),
              h('progress', { max: String(Math.max(total, 1)), value: String(done), style: 'width:100%' }),
              h('div', { class: 'row', style: 'margin-top:8px' }, [h('button', { text: 'Run one step now', disabled: !d.on, onclick: function () { call('scan/tick', {}, 'One step done.'); } }), h('button', { text: 'Refresh', onclick: reload })])
            ]));
          }
          box.append(h('div', { class: 'card' }, [
            h('h3', { text: 'What the bot saved so far' }),
            h('p', { text: d.totals.medals + ' people with medal numbers, ' + d.totals.holders + ' tag badges given, ' + d.totals.candidates + ' tag badges waiting for somebody to name them (' + d.totals.people_with_candidates + ' people).' })
          ]));
          var jobRow = function (j) {
            return h('tr', {}, [h('td', { text: '#' + j.id }), h('td', { text: j.kind }), h('td', { text: j.trigger }), h('td', { text: j.status }), h('td', { text: j.done + ' / ' + j.total + (j.failed ? ' (' + j.failed + ' failed)' : '') }), h('td', { text: when(j.started_at) }), h('td', { text: j.finished_at ? when(j.finished_at) : '' })]);
          };
          box.append(h('div', { class: 'card' }, [h('h3', { text: 'Recent scans' }), d.jobs.length ? pagedTable('jobs', d.jobs, ['Job', 'Kind', 'Started by', 'State', 'People', 'Started', 'Finished'], jobRow) : h('p', { class: 'muted', text: 'No scan has run yet.' })]));
          box.append(out);
        });
      });
    }
    // Badge progress of one person (2.2.0): what the bot saw during their last verified scan, per category, with how close each tag is
    var progOut = h('div', {});
    var progId = h('input', { type: 'text', placeholder: 'user id', style: 'max-width:140px' });
    function showProgress() {
      var id = progId.value.replace(/[^0-9]/g, '');
      progOut.replaceChildren();
      if (!id) { progOut.append(h('p', { class: 'bad', text: 'Type a user id.' })); return; }
      api('GET', 'tag-progress/' + id).then(function (r) {
        guard(r, function () {
          progOut.replaceChildren();
          if (!r.data || !r.data.ok) { progOut.append(h('p', { class: 'bad', text: errText(r) })); return; }
          if (!r.data.rows.length) { progOut.append(h('p', { class: 'muted', text: 'Nothing saved for #' + id + ' yet: the bot saves it during a verified scan (or the first scan after they register).' })); return; }
          progOut.append(h('p', { class: 'muted', text: 'Saved ' + when(r.data.scanned_at) + '. ' + r.data.rows.length + ' tags.' }));
          ['artist', 'copyright', 'character', 'general', 'meta'].forEach(function (cat) {
            var rows = r.data.rows.filter(function (x) { return x.category === cat; });
            if (!rows.length) return;
            var progRow = function (x) {
              var share = x.total ? (Math.round((x.count / x.total) * 1000) / 10) + '%' : '';
              return h('tr', {}, [
                h('td', { text: x.tag }),
                h('td', { text: x.count + (x.need ? ' / ' + x.need : '') + (x.total ? ' (tag total ' + x.total + ')' : '') }),
                h('td', { text: share }),
                h('td', { text: x.rank ? '#' + x.rank + (x.uploaders ? ' of at least ' + x.uploaders : '') : '' }),
                h('td', { text: (x.tier ? (TIER_NAMES[x.tier] || x.tier) : '') + (x.honorary && x.tier !== 'honorary' ? ' + honorary' : '') + (x.held ? ' (badge)' : '') })
              ]);
            };
            progOut.append(h('h4', { text: cat }), pagedTable('progress:' + id + ':' + cat, rows, ['Tag', 'Posts / needed', 'Share', 'Place', 'Result'], progRow));
          });
        });
      });
    }
    var progCard = h('div', { class: 'card' }, [
      h('h3', { text: 'Badge progress of a person' }),
      h('p', { class: 'muted', text: 'What the bot saw of a verified person during their last scan: for every tag the number of posts against what its badge needs, their share, their place among the uploaders. People see the same thing in their profile (the "Badge progress" button under the badges).' }),
      h('div', { class: 'row' }, [progId, h('button', { class: 'primary', text: 'Show', onclick: showProgress })]),
      progOut
    ]);
    view.append(box, progCard);
    reload();
    state.timer = setInterval(function () { if (!document.hidden) reload(); }, 60000);
  }

  // ---------------------------------------------------------------- uploader counts (the tag census, 2.2.1)
  // Everybody who is logged in sees the counts (they are public); the admin also gets the switch, the settings and the queue.
  function viewCensus(view) {
    var isAdmin = state.role === 'admin';
    var page = 1, pages = 1;
    var STATES = { done: 'counted', big: 'too big (report only)', running: 'counting...', queued: 'waiting', failed: 'resting (problem)' };
    var STATUS_TEXT = { counted: 'counted', counting: 'counting...', resting: 'resting', waiting: 'waiting', approval: 'waiting for approval', unread: 'too big (not read)' };
    var STATUS_HEAD = { counted: 'Counted', counting: 'Counting now', resting: 'Resting', waiting: 'Waiting', approval: 'Waiting for approval', unread: 'Too big (not read)' };
    var TYPE_TEXT = { artist: 'Artist', copyright: 'Copyright', character: 'Character', general: 'General', meta: 'Meta', advanced: 'Advanced badge', unknown: 'Unknown' };
    function pickBox(options) { return h('select', {}, options.map(function (o) { return h('option', { value: o[0], text: o[1] }); })); }
    function statusText(r) { return r.state === 'big' && r.status === 'counted' ? STATES.big : (STATUS_TEXT[r.status] || STATES[r.state] || r.state); }
    function summaryOf(byStatus) {
      return ['counting', 'waiting', 'resting', 'approval', 'unread', 'counted'].filter(function (k) { return byStatus && byStatus[k]; }).map(function (k) { return Number(byStatus[k]).toLocaleString('en-US') + ' ' + STATUS_TEXT[k]; }).join(', ');
    }
    function num(n) { return Number(n || 0).toLocaleString('en-US'); }
    function countText(r) {
      if (r.state === 'done') return num(r.uploaders);
      if (r.state === 'big') return r.uploaders ? num(r.uploaders) + '+' : 'many';
      if (r.usable) return num(r.uploaders) + ' (recounting)';
      return r.uploaders ? num(r.uploaders) + ' so far' : '';
    }
    var ctl = h('div', {});
    var detail = h('div', {});
    var rowsBody = h('tbody', {});
    var listMsg = h('p', { class: 'muted' });
    var q = h('input', { type: 'text', placeholder: 'search a tag, for example blue_archive' });
    var order = h('select', {}, [h('option', { value: 'uploaders', text: 'Most uploaders first' }), h('option', { value: 'updated', text: 'Recently updated' }), h('option', { value: 'name', text: 'By name' })]);
    var fStatus = pickBox([['', 'Every status'], ['counted', 'Counted'], ['counting', 'Counting now'], ['resting', 'Resting'], ['waiting', 'Waiting'], ['approval', 'Waiting for approval'], ['unread', 'Too big (not read)']]);
    var fType = pickBox([['', 'Every tag type'], ['artist', 'Artist'], ['copyright', 'Copyright'], ['character', 'Character'], ['general', 'General'], ['meta', 'Meta']]);
    var fGroup = pickBox([['', 'No grouping'], ['status', 'Group by status'], ['category', 'Group by tag type']]);
    var groupLine = h('p', { class: 'muted' });
    var pageText = h('span', { class: 'muted' });
    var prev = h('button', { text: 'Previous', onclick: function () { if (page > 1) { page -= 1; load(); } } });
    var next = h('button', { text: 'Next', onclick: function () { if (page < pages) { page += 1; load(); } } });

    function topWhy(d) {
      if (d.state === 'big') return 'No top list is made for a tag that is too big to count.';
      if (d.state === 'done') return 'The top list is being made from the count (it appears within a few minutes).';
      return 'The top list appears when the tag has been counted.';
    }
    function show(tag) {
      detail.replaceChildren(h('div', { class: 'card' }, [h('p', { class: 'muted', text: 'Loading ' + tag + '...' })]));
      api('GET', 'census/tag/' + encodeURIComponent(tag)).then(function (r) {
        guard(r, function () {
          detail.replaceChildren();
          var d = r.data;
          if (!d || !d.ok) { detail.append(h('div', { class: 'card' }, [h('p', { class: 'bad', text: errText(r) })])); return; }
          var topRow = function (u) {
            return h('tr', {}, [h('td', { text: '#' + u.rank }), h('td', { text: (u.name || 'name not looked up yet') + (u.user_id ? ' (#' + u.user_id + ')' : '') }), h('td', { text: num(u.count) })]);
          };
          var line = d.state === 'done' ? 'The tag has ' + num(d.uploaders) + ' uploaders (counted ' + when(d.finished_at) + ', ' + num(d.scanned) + ' posts read).'
            : d.state === 'big' ? (d.uploaders ? 'The tag has at least ' + num(d.uploaders) + ' uploaders: the bot stopped counting there (every place of the report is already inside the top 1%), so places below the report are not known.' : 'The tag is too large to count, so places below the report are not known.')
            : d.uploaders ? 'Counted so far: ' + num(d.uploaders) + ' uploaders in ' + num(d.scanned) + ' posts' + (d.total ? ' of ' + num(d.total) : '') + '. The real number is at least that.' : 'The count has not started yet.';
          detail.append(h('div', { class: 'card' }, [
            h('h3', { text: d.tag }),
            h('p', { text: line }),
            d.top.length ? pagedTable('top:' + d.tag, d.top, ['Place', 'Uploader', 'Posts'], topRow) : h('p', { class: 'muted', text: topWhy(d) }),
            d.top_pending ? h('p', { class: 'muted', text: 'Some names are still being looked up (a few every minute).' }) : '',
            d.top_at ? h('p', { class: 'muted', text: 'Top list made ' + when(d.top_at) + '.' }) : ''
          ]));
        });
      });
    }
    function load() {
      var text = q.value.trim().toLowerCase().replace(/ /g, '_');
      listMsg.textContent = 'Loading...';
      api('GET', 'census/list?page=' + page + '&per=' + perPage() + '&order=' + (fGroup.value || order.value) + '&sort=' + order.value + (fStatus.value ? '&status=' + fStatus.value : '') + (fType.value ? '&category=' + fType.value : '') + (text ? '&q=' + encodeURIComponent(text) : '')).then(function (r) {
        guard(r, function () {
          rowsBody.replaceChildren();
          var d = r.data;
          if (!d || !d.ok) { listMsg.textContent = errText(r); return; }
          pages = Math.max(1, Math.ceil(d.total / d.per_page));
          var filtered = !!(text || fStatus.value || fType.value);
          listMsg.textContent = d.total ? d.total + (filtered ? ' tags match' : ' tags') : (filtered ? 'No tag matches.' : 'No tag counted yet.');
          groupLine.textContent = d.groups && d.groups.status && Object.keys(d.groups.status).length ? 'Whole list: ' + summaryOf(d.groups.status) + '.' : '';
          pageText.textContent = 'Page ' + page + ' of ' + pages;
          prev.disabled = page <= 1;
          next.disabled = page >= pages;
          var lastKey = null;
          d.rows.forEach(function (x) {
            var key = fGroup.value === 'status' ? x.status : fGroup.value === 'category' ? (x.category || 'unknown') : null;
            if (key !== null && key !== lastKey) {
              lastKey = key;
              var inGroup = (d.groups && d.groups[fGroup.value] && d.groups[fGroup.value][key]) || 0;
              rowsBody.append(h('tr', {}, [h('td', { colspan: '6', style: 'font-weight:bold;padding-top:12px', text: (fGroup.value === 'status' ? (STATUS_HEAD[key] || key) : (TYPE_TEXT[key] || key)) + ' (' + num(inGroup) + ' in the whole list)' })]));
            }
            var tr = h('tr', { title: 'Show the top 100 uploaders', style: 'cursor:pointer' }, [
              h('td', { text: x.tag }), h('td', { text: TYPE_TEXT[x.category] || '' }), h('td', { text: countText(x) }), h('td', { text: statusText(x) }),
              h('td', { text: x.total ? num(x.scanned) + ' of ' + num(x.total) : num(x.scanned) }), h('td', { text: when(x.updated_at) })
            ]);
            tr.addEventListener('click', function () { show(x.tag); });
            rowsBody.append(tr);
          });
        });
      });
    }

    // the admin's part
    var out = h('p', { class: 'muted' });
    function call(path, body, okText) {
      out.textContent = 'Working...';
      api('POST', path, body || {}).then(function (r) {
        guard(r, function () { out.textContent = r.data && r.data.ok ? (typeof okText === 'function' ? okText(r.data) : (okText || 'Done.')) : errText(r); loadCtl(); load(); });
      });
    }
    var oStatus = pickBox([['open', 'Everything not finished'], ['counting', 'Counting now'], ['waiting', 'Waiting'], ['resting', 'Resting'], ['unread', 'Too big (not read)'], ['counted', 'Counted (the latest 200)']]);
    var oType = pickBox([['', 'Every tag type'], ['artist', 'Artist'], ['copyright', 'Copyright'], ['character', 'Character'], ['general', 'General'], ['meta', 'Meta']]);
    var oGroup = pickBox([['', 'No grouping'], ['status', 'Group by status'], ['category', 'Group by tag type']]);
    oGroup.value = 'status';
    var overIn = h('input', { type: 'number', min: '1', value: '100000', style: 'max-width:130px' });
    var capIn = h('input', { type: 'number', style: 'max-width:140px' });
    var shareIn = h('input', { type: 'number', min: '10', max: '100', style: 'max-width:100px' });
    var addIn = h('input', { type: 'text', placeholder: 'tags, separated by spaces or commas' });
    function loadCtl(force) {
      if (!isAdmin) return;
      if (!force && (document.activeElement === oStatus || document.activeElement === oType || document.activeElement === oGroup || document.activeElement === overIn)) return;
      api('GET', 'census?status=' + oStatus.value + (oType.value ? '&category=' + oType.value : '') + (oGroup.value ? '&group=' + oGroup.value : '')).then(function (r) {
        guard(r, function () {
          ctl.replaceChildren();
          var d = r.data;
          if (!d || !d.ok) { ctl.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var c = d.counts || {};
          if (document.activeElement !== capIn) capIn.value = String(d.cap);
          if (document.activeElement !== shareIn) shareIn.value = String(d.share);
          var nowSec = Math.floor(Date.now() / 1000);
          function clock(sec) { return new Date(sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
          function problemText(x) {
            if (x.state === 'big' && x.error === 'too_many_posts') return 'more than ' + num(d.max_posts || 1000000) + ' posts: not read';
            var sliced = x.slice > 0 && x.state !== 'done' && x.state !== 'big' ? 'read in slices of ' + num(x.slice) + ' post ids, now at post id ' + num(x.last_id) : '';
            if (!x.error) return (x.next_at > nowSec && x.state !== 'big' ? 'resting' : '') + (sliced ? (x.next_at > nowSec && x.state !== 'big' ? ', ' : '') + sliced : '');
            return x.error + (x.tries ? ' (try ' + x.tries + ')' : '') + (sliced ? ', ' + sliced : '');
          }
          // the list the server sends is already filtered (status, tag type) and ordered (grouping)
          var groupCount = {};
          d.rows.forEach(function (x) { var k = oGroup.value === 'status' ? x.status : (x.category || 'unknown'); groupCount[k] = (groupCount[k] || 0) + 1; });
          var lastGroup = null;
          var queueRows = function (x) {
            var out2 = [];
            var gk = oGroup.value === 'status' ? x.status : oGroup.value === 'category' ? (x.category || 'unknown') : null;
            if (gk !== null && gk !== lastGroup) {
              lastGroup = gk;
              out2.push(h('tr', {}, [h('td', { colspan: '6', style: 'font-weight:bold;padding-top:12px', text: (oGroup.value === 'status' ? (STATUS_HEAD[gk] || gk) : (TYPE_TEXT[gk] || gk)) + ' (' + num(groupCount[gk]) + (d.matching > d.rows.length ? ' shown' : '') + ')' })]));
            }
            var rest = x.next_at > nowSec && x.state !== 'big' ? 'trying again at ' + clock(x.next_at) : '';
            var buttons = [];
            if (x.state === 'big' && x.error === 'too_many_posts') {
              buttons.push(h('button', { class: 'primary', text: 'Count anyway', title: 'Read this tag although it has more than ' + num(d.max_posts || 1000000) + ' posts. It can take many hours; the uploader limit may end it earlier.', onclick: function () { if (confirm('Count ' + x.tag + ' anyway? It has more than ' + num(d.max_posts || 1000000) + ' posts, so it takes a long time (one tag at a time, the others wait).')) call('census/force', { tag: x.tag }, 'Queued. It is read like any other tag.'); } }));
            } else if (x.status === 'counted') {
              buttons.push(h('button', { text: 'Start over', title: 'Throw away what was counted and begin again from the first post', onclick: function () { if (confirm('Throw away what was counted of ' + x.tag + ' and start from its first post?')) call('census/again', { tag: x.tag }, 'Queued again from the start.'); } }));
            } else {
              buttons.push(h('button', { class: 'primary', text: 'Try now', title: 'Skip the rest and go on at the next minute, from where it stopped (nothing is counted again)', onclick: function () { call('census/retry', { tag: x.tag }, 'It goes on at the next minute.'); } }));
              buttons.push(' ');
              buttons.push(h('button', { text: 'Start over', title: 'Throw away what was counted and begin again from the first post', onclick: function () { if (confirm('Throw away what was counted of ' + x.tag + ' and start from its first post?')) call('census/again', { tag: x.tag }, 'Queued again from the start.'); } }));
            }
            buttons.push(' ');
            buttons.push(h('button', { class: 'danger', text: 'Remove', onclick: function () { if (confirm('Remove ' + x.tag + ' from the uploaders scan?')) call('census/delete', { tag: x.tag }, 'Removed.'); } }));
            out2.push(h('tr', {}, [
              h('td', { text: x.tag + (x.category ? ' [' + (TYPE_TEXT[x.category] || x.category) + ']' : '') + (x.waiting ? ' (' + x.waiting + ' waiting)' : '') + (x.forced ? ' (allowed)' : '') }), h('td', { text: statusText(x) }), h('td', { text: countText(x) }),
              h('td', { text: x.total ? num(x.scanned) + ' of ' + num(x.total) : num(x.scanned) }),
              h('td', { class: x.error && x.state !== 'big' ? 'bad' : 'muted', text: [problemText(x), rest].filter(Boolean).join(', ') }),
              h('td', {}, buttons)
            ]));
            return out2;
          };
          ctl.append(h('div', { class: 'card' }, [
            h('div', { class: 'row' }, [
              h('h3', { text: 'Uploaders scan' }),
              h('span', { class: 'badge', text: d.on ? (d.paused_until ? 'on, waiting' : 'on') : 'off' }),
              h('div', { class: 'sp' }),
              h('button', { class: d.on ? 'danger' : 'primary', text: d.on ? 'Switch off' : 'Switch on', onclick: function () { call('census/toggle', { on: !d.on }, d.on ? 'The census is off.' : 'The census is on. It needs the one-minute trigger of the scan bot.'); } })
            ]),
            h('p', { class: 'muted', text: 'This scan counts, for one tag at a time, how many posts every uploader has in it. For that it reads the posts of the tag from the oldest to the newest (200 per request, only the uploader of each post) and keeps one number per uploader. From those numbers it knows the whole ranking of the tag: the place of any number of posts, how many different uploaders there are, and the top 100 list shown on /uploaders. It remembers the last post it read, so the next round (every 3 weeks) only reads the new posts. If Danbooru refuses or something goes wrong it never gives up: it rests a little (1 minute, then 2, 4, 8, 16, 32 and at most 1 hour) and CONTINUES where it stopped. The badge scan asks this scan for a tag when it meets somebody whose number of posts is enough for a badge but whose place in the tag nobody has counted yet, and takes the answer back the moment the tag is counted.' }),
            d.paused_until ? h('p', { class: 'bad', text: 'Resting until ' + when(d.paused_until) + (d.paused_reason ? ' (' + d.paused_reason + ')' : ' (Danbooru held the bot back)') + '. The badge scan tab has a Resume now button.' }) : '',
            d.waiting && d.waiting.people ? h('p', { text: d.waiting.people + ' people on the badge scan are waiting for ' + d.waiting.tags + ' tags to be counted here. Those tags go first.' }) : '',
            h('p', { text: (c.queued || 0) + ' waiting, ' + (c.running || 0) + ' counting' + (d.working_on ? ' (last: ' + d.working_on + ')' : '') + ', ' + (c.done || 0) + ' counted, ' + (c.big || 0) + ' too big (report only)' + (c.failed ? ', ' + c.failed + ' resting after a problem' : '') + (c.pending ? ', ' + c.pending + ' waiting for your approval' : '') + (c.denied ? ', ' + c.denied + ' denied' : '') + '.' }),
            h('div', { class: 'row' }, [
              h('label', { text: 'Do not count a tag with more than ' }), capIn, h('span', { class: 'muted', text: 'different uploaders (' + d.cap_min + ' to ' + d.cap_max + ')' })
            ]),
            h('p', { class: 'muted', text: 'In plain words: the scan stores one number for every different person who ever uploaded the tag. A tag with a huge number of different uploaders would need more room (and more time per minute) than the free plan allows, so when it reaches this many uploaders the scan stops reading it and marks it "too big (report only)". That is fine for the badges: with that many uploaders every place of Danbooru\\'s own uploader report (the top 150) is automatically inside the top 1%, so nothing more has to be counted. A higher number gives more tags a full ranking, but each one takes more of the free plan; above about 30,000 it may become too much (10 ms of work per minute).' }),
            h('div', { class: 'row', style: 'margin-top:6px' }, [
              h('label', { text: 'Minutes given to this scan out of every 100: ' }), shareIn,
              h('button', { text: 'Save', onclick: function () { call('census/settings', { cap: Number(capIn.value), share: Number(shareIn.value) }, 'Saved.'); } })
            ]),
            h('p', { class: 'muted', text: 'In plain words: every minute the Worker can only do a small amount of work, so the badge scan and this uploaders scan take turns, a whole minute each, never both at once (that is what keeps Danbooru from refusing). This number says how many of every 100 minutes are for this scan while people are also waiting on the badge scan (50 = every second minute, 25 = every fourth minute). When one of the two scans has nothing to do, the other one gets all the minutes.' }),
            h('div', { class: 'row', style: 'margin-top:10px' }, [
              h('div', { class: 'grow' }, [addIn]),
              h('button', { class: 'primary', text: 'Add tags', onclick: function () {
                if (!addIn.value.trim()) return;
                call('census/add', { tags: addIn.value }, function (res) { addIn.value = ''; return res.added + ' tags added' + (res.already ? ', ' + res.already + ' were already there' : '') + (res.skipped ? ', ' + res.skipped + ' can never be badges (commentary)' : '') + '.'; });
              } }),
              h('button', { text: 'Queue the tags from the scans', title: 'Every tag where the scans saw somebody qualify (badge holders, candidates, progress) and the report is full', onclick: function () { call('census/queue-scans', {}, function (res) { return res.added + ' tags added.'; }); } })
            ]),
            out
          ]));
          // the whitelist (2.3.0): general and meta tags with 20,000+ posts wait here until the admin says yes or no
          var waitRows = d.approvals || [];
          if (waitRows.length || c.pending) {
            var waitRow = function (x) {
              return h('tr', {}, [
                h('td', {}, [h('strong', { text: x.tag }), h('div', { class: 'muted', text: (TYPE_TEXT[x.category] || x.category || 'Unknown') + ', ' + num(x.total) + ' posts' + (x.waiting ? ', ' + x.waiting + (x.waiting === 1 ? ' person waits' : ' people wait') : '') }),
                  h('div', { style: 'margin-top:4px' }, [
                  h('button', { class: 'primary', text: 'Approve', title: 'The tag is counted like any other from the next minute on', onclick: function () { call('census/approve', { tag: x.tag }, 'Approved. It is counted from the next minute on.'); } }), ' ',
                  h('button', { class: 'danger', text: 'Deny', title: 'The tag can not become a badge. It goes on the excluded list, where people can vote it back', onclick: function () { if (confirm('Deny ' + x.tag + '? It goes on the excluded list; people can vote to bring it back (10 points within 7 days).')) call('census/deny', { tag: x.tag }, 'Denied. It is on the excluded list now.'); } })
                  ])
                ])
              ]);
            };
            ctl.append(h('div', { class: 'card' }, [
              h('h3', { text: 'Waiting for your approval (' + num(c.pending || waitRows.length) + ')' }),
              h('p', { class: 'muted', text: 'A general or meta tag with ' + num(d.free_below) + ' posts or more is not counted until you say yes: huge tags take days to count and rarely make a good badge. Smaller tags are counted by themselves. A tag of any type with more than ' + num(d.max_posts || 1000000) + ' posts waits here too; a tag of a million posts takes about 4 hours of the scan, one of 8 million more than a day. Tags that are already being counted, or are counted, are left alone; only tags still waiting for their turn are checked. Deny puts the tag on the excluded list of the Badge Requests window (people can vote it back with 10 points within 7 days). People can also vote with Request to be made a badge (3 points up to 99,999 posts, 10 from 100,000); a won vote approves the tag.' }),
              waitRows.length ? pagedTable('approvals', waitRows, ['Tag (the biggest first)'], waitRow) : h('p', { class: 'muted', text: 'Nothing to decide.' }),
              (c.pending || 0) > waitRows.length ? h('p', { class: 'muted', text: 'Showing the biggest ' + waitRows.length + ' of ' + num(c.pending) + '.' }) : '',
              h('div', { class: 'row', style: 'margin-top:8px' }, [
                h('label', { text: 'Deny every waiting tag with at least ' }), overIn, h('label', { text: ' posts' }),
                h('button', { class: 'danger', text: 'Deny them', onclick: function () {
                  var n = Math.floor(Number(overIn.value));
                  if (!(n >= 1)) { out.textContent = 'Type a number of posts first.'; return; }
                  if (confirm('Deny every waiting tag with at least ' + num(n) + ' posts?')) call('census/deny', { over: n }, function (res) { return res.denied + ' tags denied.'; });
                } }),
                h('button', { text: 'Approve all shown', title: 'Approve every tag in the list above', onclick: function () {
                  if (!waitRows.length) return;
                  if (confirm('Approve all ' + waitRows.length + ' tags in the list? They are all counted, one after the other.')) call('census/approve', { tags: waitRows.map(function (x) { return x.tag; }) }, function (res) { return res.approved + ' tags approved.'; });
                } })
              ])
            ]));
          }
          ctl.append(h('div', { class: 'card' }, [
            h('h3', { text: 'Waiting, counting, resting and unread tags' }),
            h('div', { class: 'row' }, [oStatus, oType, oGroup]),
            h('p', { class: 'muted', text: (d.by_status && Object.keys(d.by_status).length ? 'Whole scan: ' + summaryOf(d.by_status) + '. ' : '') + (d.matching ? (d.matching > d.rows.length ? 'Showing ' + num(d.rows.length) + ' of ' + num(d.matching) + ' tags that match (the list stops at 200).' : num(d.matching) + ' tags match.') : 'No tag matches.') }),
            d.rows.length ? paged('queue', d.rows, function (part) {
              lastGroup = null; // every page starts with the heading of its first group
              return tableOf(['Tag', 'State', 'Uploaders', 'Posts read', 'Note', ''], [].concat.apply([], part.map(queueRows)));
            }) : ''
          ]));
        });
      });
    }

    view.append(
      ctl,
      h('div', { class: 'card' }, [
        h('h3', { text: 'Uploaders per tag' }),
        h('p', { class: 'muted', text: 'How many different people uploaded each tag the bot has counted, and the top 100 uploaders of a tag (click a row). Everybody can see this, also without logging in, on the page /uploaders. The script uses the count to tell whether a place is inside the top 1% (place x 100 of the uploaders) or the top 5% (place x 20).' }),
        h('div', { class: 'row' }, [h('div', { class: 'grow' }, [q]), order, h('button', { class: 'primary', text: 'Search', onclick: function () { page = 1; load(); } })]),
        h('div', { class: 'row', style: 'margin-top:6px' }, [fStatus, fType, fGroup]),
        groupLine
      ]),
      detail,
      h('div', { class: 'card' }, [
        h('div', { class: 'tw' }, [h('table', {}, [h('thead', {}, [h('tr', {}, ['Tag', 'Type', 'Uploaders', 'State', 'Posts read', 'Updated'].map(function (t) { return h('th', { text: t }); }))]), rowsBody])]),
        listMsg,
        h('div', { class: 'row' }, [prev, pageText, next, perSelect(function () { page = 1; load(); })])
      ])
    );
    q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { page = 1; load(); } });
    [order, fStatus, fType, fGroup].forEach(function (box) { box.addEventListener('change', function () { page = 1; load(); }); });
    [oStatus, oType, oGroup].forEach(function (box) { box.addEventListener('change', function () { loadCtl(true); }); });
    loadCtl();
    load();
    if (isAdmin) state.timer = setInterval(function () { if (!document.hidden) loadCtl(); }, 60000);
  }

  // ---------------------------------------------------------------- passkeys
  function viewPasskeys(view, from) {
    var list = h('div', {});
    var offset = from || 0;
    function again(o) { view.replaceChildren(); viewPasskeys(view, o); }
    api('GET', 'passkeys?limit=' + perPage() + '&offset=' + offset).then(function (r) {
      guard(r, function () {
        if (!r.data || !r.data.ok) { list.append(h('p', { class: 'bad', text: errText(r) })); return; }
        var tbody = h('tbody', {});
        r.data.rows.forEach(function (k) {
          tbody.append(h('tr', {}, [
            h('td', { text: String(k.user_id) }),
            h('td', { text: when(k.created_at) }),
            h('td', { text: when(k.last_used_at) }),
            h('td', {}, [h('button', { class: 'danger', text: 'Reset', onclick: function () {
              if (!confirm('Reset the passkey of user #' + k.user_id + '?')) return;
              api('DELETE', 'passkey/' + k.user_id).then(function (r2) { guard(r2, function () { again(offset); }); });
            } })])
          ]));
        });
        list.append(h('div', { class: 'card' }, [
          h('p', { class: 'muted', text: 'Passkeys are stored only as hashes, so they cannot be shown. Resetting one lets that user request a new passkey by dmail.' }),
          h('div', { class: 'tw' }, [h('table', {}, [h('thead', {}, [h('tr', {}, ['User ID', 'Issued', 'Last used', ''].map(function (t) { return h('th', { text: t }); }))]), tbody])]),
          r.data.rows.length ? '' : h('p', { class: 'muted', text: 'No passkeys issued yet.' }),
          r.data.total > PER_CHOICES[0] ? pagerRow(offset, r.data.rows.length, r.data.total, again) : ''
        ]));
      });
    });
    view.append(list);
  }

  // ---------------------------------------------------------------- backup
  function viewBackup(view) {
    var status = h('div', { class: 'card' }, [h('p', { class: 'muted', text: 'Loading...' })]);
    var sendOut = h('div', { class: 'msg' });
    function loadStatus() {
      api('GET', 'backup/status').then(function (r) {
        guard(r, function () {
          status.replaceChildren();
          if (!r.data || !r.data.ok) { status.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var d = r.data;
          var cls = d.last_status === 'ok' || d.last_status === 'empty' ? 'good' : (d.last_status === 'never' ? 'muted' : 'bad');
          if (d.manual) {
            var age = d.last_backup_at ? Math.floor(Date.now() / 1000) - d.last_backup_at : null;
            var stale = age === null || age > 3 * 86400;
            status.append(
              h('strong', { text: 'Backups' }),
              h('p', { class: 'muted', text: 'Your agent script downloads a backup file to your device every day. You can also download one here at any time. Keep a copy of the PASSKEY_PEPPER and ADMIN_SECRET secrets too.' }),
              h('p', {}, ['Last backup taken: ', h('b', { class: stale ? 'bad' : 'good', text: when(d.last_backup_at) }), ' ', h('span', { class: 'muted', text: d.last_detail || '' })]),
              stale ? h('p', { class: 'warn', text: 'No backup in the last 3 days. Start the agent script or download one now.' }) : '',
              h('div', { class: 'row' }, [h('a', { href: '/database/api/backup/file', download: '' }, [h('button', { class: 'primary', text: 'Download backup file (.txt)' })])])
            );
            return;
          }
          status.append(
            h('strong', { text: 'Weekly backup by dmail' }),
            h('p', { class: 'muted', text: 'Every week the server dmails a compressed copy of all profiles and passkey hashes to your Danbooru account (checked daily at 03:00 UTC; a failed attempt is retried the next day).' }),
            h('p', {}, ['Last successful backup: ', h('b', { text: when(d.last_backup_at) })]),
            h('p', {}, ['Last status: ', h('b', { class: cls, text: d.last_status }), ' ', h('span', { class: 'muted', text: d.last_detail || '' })]),
            h('div', { class: 'row' }, [h('button', { class: 'primary', text: 'Send a backup dmail now', onclick: function (ev) {
              ev.target.disabled = true; msg(sendOut, 'Sending...');
              api('POST', 'backup/send', {}).then(function (r2) {
                ev.target.disabled = false;
                guard(r2, function () {
                  if (r2.data && r2.data.ok) { msg(sendOut, 'Done: ' + r2.data.detail, 'good'); loadStatus(); }
                  else { msg(sendOut, errText(r2), 'bad'); loadStatus(); }
                });
              });
            } })]),
            sendOut
          );
        });
      });
    }
    loadStatus();

    var ta = h('textarea', { spellcheck: 'false', placeholder: 'Paste the text of ALL the backup dmails here (or the JSON of a full export), or choose a file below.', style: 'min-height:140px' });
    var file = h('input', { type: 'file', accept: '.json,.txt,application/json,text/plain' });
    var mode = h('select', {}, [
      h('option', { value: 'merge', text: 'Merge: write the backup over the current data, keep everything else' }),
      h('option', { value: 'replace', text: 'Replace: delete all current profiles and passkeys first' })
    ]);
    var out = h('div', { class: 'msg' });
    file.addEventListener('change', function () {
      if (!file.files[0]) return;
      var rd = new FileReader();
      rd.onload = function () { ta.value = String(rd.result); msg(out, 'File loaded (' + ta.value.length + ' characters). Press Restore to continue.', 'muted'); };
      rd.readAsText(file.files[0]);
    });

    view.append(
      status,
      h('div', { class: 'card' }, [
        h('strong', { text: 'Full export' }),
        h('p', { class: 'muted', text: 'Downloads everything, including the whole change history, as one JSON file. Keep a copy of your PASSKEY_PEPPER secret too: without it the passkey hashes in a backup cannot be checked.' }),
        h('a', { href: '/database/api/export', download: '' }, [h('button', { text: 'Download full export' })])
      ]),
      h('div', { class: 'card' }, [
        h('strong', { text: 'Restore' }),
        h('p', { class: 'muted', text: 'Use this if the database was damaged or emptied. Every restored profile also gets a history entry, so a restore can be undone.' }),
        h('div', { class: 'field' }, [ta]),
        h('div', { class: 'field' }, [file]),
        h('div', { class: 'field' }, [mode]),
        h('div', { class: 'row' }, [h('button', { class: 'danger', text: 'Restore', onclick: function (ev) {
          if (!ta.value.trim()) { msg(out, 'Paste the backup text or choose a file first.', 'warn'); return; }
          if (!confirm('Restore from this backup (' + mode.value + ' mode)?')) return;
          ev.target.disabled = true; msg(out, 'Restoring...');
          api('POST', 'restore', { text: ta.value, mode: mode.value }).then(function (r) {
            ev.target.disabled = false;
            guard(r, function () {
              if (r.data && r.data.ok) msg(out, 'Restored ' + r.data.profiles + ' profiles and ' + r.data.passkeys + ' passkeys.' + (r.data.warnings.length ? ' Warnings: ' + r.data.warnings.join(' ') : ''), 'good');
              else if (r.data) msg(out, errText(r), 'bad');
              else msg(out, 'The server did not answer (' + r.status + '), so it is not known whether the backup was restored. Run the same restore again, that is safe.', 'bad');
            });
          });
        } })]),
        out
      ])
    );
  }

  // ---------------------------------------------------------------- tools
  function viewTools(view) {
    var box = h('div', { class: 'card' }, [h('p', { class: 'muted', text: 'Loading...' })]);
    var sw = h('div', { class: 'card' }, [h('p', { class: 'muted', text: 'Loading...' })]);
    var ek = h('div', { class: 'card' }, [h('p', { class: 'muted', text: 'Loading...' })]);
    var au = h('div', { class: 'card' }, [h('p', { class: 'muted', text: 'Loading...' })]);
    var ic = h('div', { class: 'card' });
    view.append(box, sw, au, ic, ek);
    api('GET', 'stats').then(function (r) {
      guard(r, function () {
        box.replaceChildren();
        if (r.data && r.data.ok) {
          [['Profiles', r.data.profiles], ['Disabled', r.data.disabled], ['Passkeys', r.data.passkeys], ['Waiting requests', r.data.requests_waiting], ['History entries', r.data.history], ['Changes (24h)', r.data.last_24h]].forEach(function (s) {
            box.append(h('span', { class: 'stat' }, [h('b', { text: String(s[1]) }), h('span', { class: 'muted', text: s[0] })]));
          });
        }
      });
    });

    function loadSwitches() {
      api('GET', 'settings').then(function (r) {
        guard(r, function () {
          sw.replaceChildren();
          if (!r.data || !r.data.ok) { sw.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var on = r.data.verification === 'on';
          var out = h('div', { class: 'msg' });
          sw.append(
            h('strong', { text: 'Passkey verification' }),
            h('p', {}, ['Right now: ', h('span', { class: 'badge ' + (on ? 'on' : 'off'), text: on ? 'ON (passkey required)' : 'OFF (open mode)' })]),
            h('p', { class: 'muted', text: 'Turn it off if you cannot hand out passkeys for a while. New people (nobody has sent them a passkey yet) can then save their profile without one, and the userscript notices by itself. Accounts whose passkey was sent (marked verified) always still need it, and so do their logins here. Changes made without verification are marked "unverified" in the History, where you can undo them. Turn it back on when you can send passkeys again.' }),
            h('div', { class: 'row', style: 'margin-top:10px' }, [h('button', { class: on ? 'danger' : 'primary', text: on ? 'Turn verification OFF' : 'Turn verification back ON', onclick: function () {
              if (on && !confirm('Turn passkey verification OFF? People will be able to save profiles without a passkey.')) return;
              api('POST', 'settings', { verification: on ? 'off' : 'on' }).then(function (r2) { guard(r2, function () { loadSwitches(); }); });
            } })]),
            out
          );
        });
      });
    }
    loadSwitches();

    // Automatic passkeys (2.0.0): the Worker sends the passkey dmail and reads levels itself. Off = you or the agent script do it.
    function showSteps(out, steps, ok) {
      out.className = 'msg';
      out.replaceChildren.apply(out, steps.map(function (st) {
        return h('div', { class: st.ok ? 'good' : 'bad', text: (st.ok ? 'OK - ' : 'Failed - ') + st.name + ': ' + st.detail });
      }).concat([h('div', { class: ok ? 'good' : 'bad', text: ok ? 'The Worker can reach Danbooru and send dmails.' : 'Not ready.' })]));
    }
    function loadAuto(keepOut) {
      api('GET', 'auto').then(function (r) {
        guard(r, function () {
          var prev = keepOut ? keepOut : null;
          au.replaceChildren();
          if (!r.data || !r.data.ok) { au.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var d = r.data;
          var out = prev || h('div', { class: 'msg' });
          au.append(h('strong', { text: 'Automatic passkeys (the Worker sends them)' }));
          if (!d.available) { au.append(h('p', { class: 'muted', text: 'Not available in the old bot mode.' })); return; }
          au.append(h('p', {}, ['Right now: ', h('span', { class: 'badge ' + (d.on ? 'on' : 'off'), text: d.on ? 'ON - the Worker sends passkeys and reads levels' : 'OFF - manual (you or the agent script send passkeys)' })]));
          if (d.tripped) au.append(h('p', { class: 'warn', text: 'It switched itself back to manual ' + when(d.tripped.at) + ': ' + d.tripped.reason + (/[.!?]$/.test(d.tripped.reason) ? ' ' : '. ') + 'Requests are waiting for you or the agent script. Test the connection and switch it on again when it works.' }));
          if (!d.configured) au.append(h('p', { class: 'warn', text: 'The sending account is not set up yet: add the Worker secrets BOT_USERNAME (the Danbooru account the dmails come from) and BOT_API_KEY (an API key of that account that may create dmails). The setup guide shows how.' }));
          else au.append(h('p', { class: 'muted', text: 'Sending account: ' + d.sender + ' | the Worker identifies itself to Danbooru as: ' + d.user_agent }));
          au.append(h('p', { class: 'muted', text: 'When it is on, a passkey request is answered on the spot: the Worker makes the passkey, dmails it from the sending account (up to ' + d.per_hour + ' per hour), marks the person verified and reads their Danbooru level. Whenever Danbooru refuses (403 bot protection, 429 rate limit, a wrong key) or does not answer three times in a row, it switches itself back to manual, you get a push message, and the requests simply wait in the Requests tab as before. You can switch back to manual yourself at any time. Your agent script keeps working either way (it also downloads the backups).' }));
          var facts = [];
          facts.push(d.waiting + ' request' + (d.waiting === 1 ? '' : 's') + ' waiting');
          if (d.last_ok_at) facts.push('last passkey sent automatically ' + when(d.last_ok_at));
          if (d.tested) facts.push('last test ' + when(d.tested.at) + ': ' + (d.tested.ok ? 'passed' : 'failed (' + d.tested.message + ')'));
          if (d.last_error) facts.push('last problem ' + (d.last_error_at ? when(d.last_error_at) + ': ' : ': ') + d.last_error.replace(/[.!?]$/, ''));
          au.append(h('p', { class: 'muted', text: facts.join(' | ') }));
          var row = [];
          row.push(h('button', { text: 'Test: can the Worker reach Danbooru?', onclick: function () {
            msg(out, 'Testing...');
            api('POST', 'auto/test').then(function (r2) { guard(r2, function () {
              if (r2.data && r2.data.steps) { showSteps(out, r2.data.steps, r2.data.passed); loadAuto(out); }
              else msg(out, errText(r2), 'bad');
            }); });
          } }));
          if (d.on) {
            row.push(h('button', { class: 'danger', text: 'Back to manual', onclick: function () {
              api('POST', 'auto/switch', { on: false }).then(function (r2) { guard(r2, function () { if (r2.data && r2.data.ok) { msg(out, 'Switched back to manual. Requests wait for you or the agent script.', 'good'); loadAuto(out); loadSwitches(); } else msg(out, errText(r2), 'bad'); }); });
            } }));
            row.push(h('button', { text: 'Send waiting requests now', onclick: function () {
              msg(out, 'Working...');
              api('POST', 'auto/run').then(function (r2) { guard(r2, function () {
                if (r2.data && r2.data.ok) { msg(out, 'Sent ' + r2.data.sent + ', failed ' + r2.data.failed + ', still waiting ' + r2.data.deferred + ', levels read ' + r2.data.levels + (r2.data.tripped ? '. It switched back to manual meanwhile.' : '.'), r2.data.tripped ? 'bad' : 'good'); loadAuto(out); }
                else msg(out, errText(r2), 'bad');
              }); });
            } }));
          } else {
            row.push(h('button', { class: 'primary', text: 'Switch to automatic', disabled: !d.configured, onclick: function () {
              msg(out, 'Testing the connection first...');
              api('POST', 'auto/switch', { on: true }).then(function (r2) { guard(r2, function () {
                if (r2.data && r2.data.ok) { msg(out, 'Automatic passkeys are ON.' + (r2.data.waiting ? ' ' + r2.data.waiting + ' request(s) are waiting: use "Send waiting requests now".' : ''), 'good'); loadAuto(out); }
                else if (r2.data && r2.data.steps) { showSteps(out, r2.data.steps, false); }
                else msg(out, errText(r2), 'bad');
              }); });
            } }));
          }
          row.push(h('button', { text: 'Send a test dmail to me', disabled: !d.configured, onclick: function () {
            msg(out, 'Sending...');
            api('POST', 'test-dmail', {}).then(function (r2) { guard(r2, function () {
              if (r2.data && r2.data.ok) msg(out, 'Sent to user #' + r2.data.to_id + (r2.data.to_name ? ' (' + r2.data.to_name + ')' : '') + '. Check your dmails on Danbooru.', 'good');
              else msg(out, errText(r2), 'bad');
            }); });
          } }));
          au.append(h('div', { class: 'row', style: 'margin-top:10px' }, row), out);
        });
      });
    }
    loadAuto();

    // Pictures (2.1.0): which way of showing Danbooru's pictures on this site works in this browser.
    function tryImage(src, cors) {
      return new Promise(function (resolve) {
        var im = new Image();
        var done = false;
        function end(ok) { if (!done) { done = true; resolve(ok); } }
        im.referrerPolicy = 'no-referrer';
        if (cors) im.crossOrigin = 'anonymous';
        im.onload = function () { end(true); };
        im.onerror = function () { end(false); };
        setTimeout(function () { end(false); }, 15000);
        im.src = src;
      });
    }
    (function pictureCard() {
      var out = h('div', { class: 'msg' });
      ic.append(
        h('strong', { text: 'Pictures' }),
        h('p', { class: 'muted', text: 'Pictures come from Danbooru image server. If they do not show on this site, press the button: it tries the three ways (plain, with CORS, through the Worker) on one picture and tells you which one works in this browser. The site then uses the way that works by itself.' }),
        h('div', { class: 'row', style: 'margin-top:10px' }, [h('button', { text: 'Check pictures', onclick: function (ev) {
          ev.target.disabled = true;
          msg(out, 'Checking...');
          api('POST', 'image-check', {}).then(function (r) { guard(r, function () {
            if (!(r.data && r.data.ok)) { ev.target.disabled = false; msg(out, errText(r), 'bad'); return; }
            var d = r.data;
            var via = '/database/api/img?u=' + encodeURIComponent(d.sample);
            Promise.all([tryImage(d.sample, false), tryImage(d.sample, true), tryImage(via, false)]).then(function (res) {
              ev.target.disabled = false;
              var lines = [];
              function line(ok, text) { lines.push(h('div', { class: ok ? 'good' : 'bad', text: (ok ? 'OK - ' : 'Failed - ') + text })); }
              line(res[0], 'this browser, the plain address');
              line(res[1], 'this browser, with CORS');
              line(res[2], 'this browser, through the Worker');
              var w = d.worker || {};
              var hd = w.headers || {};
              var hs = Object.keys(hd).filter(function (k) { return k !== 'content-type' && k !== 'content-length'; }).map(function (k) { return k + ': ' + hd[k]; });
              line(!!w.ok, 'the Worker asking the image server itself: ' + (w.error ? w.error : 'HTTP ' + w.status + ', ' + (hd['content-type'] || 'no type') + ', ' + (w.bytes || 0) + ' bytes, ' + w.ms + ' ms') + (hs.length ? ' | the image server sends: ' + hs.join(', ') : ''));
              var verdict = res[0] ? 'Pictures show normally in this browser.' : res[1] ? 'The plain address is refused, but CORS works: the site uses that.' : res[2] ? 'The browser cannot load them directly, but through the Worker they work: the site uses that.' : 'None of the ways works right now: pictures show as "image not shown - open it" links. Send me this result.';
              out.className = 'msg';
              out.replaceChildren.apply(out, [h('div', { class: 'muted', text: 'Test picture: ' + d.sample + ' | the Worker introduces itself as ' + d.user_agent })].concat(lines, [h('div', { class: res[0] || res[1] || res[2] ? 'good' : 'bad', text: verdict })]));
            });
          }); });
        } })]),
        out
      );
    })();

    // The editor key (script 1.8.0): the hidden entrance to editing other people's profiles from the script. Only its hash is stored, so it is shown once.
    function loadKey(shownKey) {
      api('GET', 'editor-key').then(function (r) {
        guard(r, function () {
          ek.replaceChildren();
          if (!r.data || !r.data.ok) { ek.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var d = r.data;
          var out = h('div', { class: 'msg' });
          var state2 = d.exists
            ? 'key made ' + when(d.created_at) + ', ' + d.sessions + ' editor session' + (d.sessions === 1 ? '' : 's') + (d.last_used_at ? ', last used ' + when(d.last_used_at) : '')
            : 'no key: the entrance is closed';
          ek.append(
            h('strong', { text: 'Editor key (hidden entrance)' }),
            h('p', {}, ['Right now: ', h('span', { class: 'badge ' + (d.exists ? 'on' : 'off'), text: state2 })]),
            h('p', { class: 'muted', text: 'Type the key into the bio box of your own editor (Customize Profile) and press Preview bio. If the server accepts it, this browser gets an "Edit this profile" button in the nav bar on the profiles of other people, and the editor saves through the server as you (the History shows these edits as admin edits). Somebody who has not registered gets a temporary profile that only you can edit; their own first save replaces it. A new key logs every editor session out. Only the hash of the key is kept, so it is shown once: copy it now.' })
          );
          if (shownKey) {
            var box2 = h('code', { text: shownKey, style: 'display:block;padding:10px;margin:8px 0;word-break:break-all;user-select:all;font-size:13px' });
            ek.append(
              h('p', { class: 'good', text: 'Your new key (shown only now):' }),
              box2,
              h('div', { class: 'row' }, [h('button', { text: 'Copy the key', onclick: function () {
                try { navigator.clipboard.writeText(shownKey).then(function () { msg(out, 'Copied.', 'good'); }, function () { msg(out, 'Could not copy: select the key above and copy it.', 'bad'); }); }
                catch (e) { msg(out, 'Could not copy: select the key above and copy it.', 'bad'); }
              } })])
            );
          }
          ek.append(h('div', { class: 'row', style: 'margin-top:10px' }, [
            h('button', { class: d.exists ? 'danger' : 'primary', text: d.exists ? 'Make a new key (logs everybody out)' : 'Make the key', onclick: function () {
              if (d.exists && !confirm('Make a new key? The old key stops working and every editor session ends.')) return;
              api('POST', 'editor-key', { action: 'refresh' }).then(function (r2) {
                guard(r2, function () { if (r2.data && r2.data.ok) loadKey(r2.data.key); else msg(out, errText(r2), 'bad'); });
              });
            } }),
            d.exists ? h('button', { text: 'Close the entrance', onclick: function () {
              if (!confirm('Close the entrance? The key stops working and every editor session ends.')) return;
              api('POST', 'editor-key', { action: 'off' }).then(function (r2) { guard(r2, function () { loadKey(null); }); });
            } }) : ''
          ]), out);
        });
      });
    }
    loadKey(null);

    if (state.mode !== 'bot') return;
    var toId = h('input', { type: 'number', placeholder: 'User ID (blank = yourself)', style: 'max-width:220px' });
    var toName = h('input', { type: 'text', placeholder: 'or username', style: 'max-width:220px' });
    var out2 = h('div', { class: 'msg' });
    view.append(h('div', { class: 'card' }, [
      h('strong', { text: 'Send a test dmail' }),
      h('p', { class: 'muted', text: 'Uses the bot account to send a harmless dmail, so you can check that sending works. No passkey is created.' }),
      h('div', { class: 'row' }, [toId, toName, h('button', { class: 'primary', text: 'Send test dmail', onclick: function () {
        msg(out2, 'Sending...');
        var body = {};
        if (toName.value.trim()) body.to_name = toName.value.trim(); else if (toId.value) body.to_id = Number(toId.value);
        api('POST', 'test-dmail', body).then(function (r) {
          guard(r, function () {
            if (r.data && r.data.ok) msg(out2, 'Sent to user #' + r.data.to_id + (r.data.to_name ? ' (' + r.data.to_name + ')' : '') + '. Check the dmails on Danbooru.', 'good');
            else msg(out2, errText(r), 'bad');
          });
        });
      } })]),
      out2
    ]));
  }

  // ---------------------------------------------------------------- media toggle (shared)
  function mediaRow(id, grant, request) {
    var out = h('span', { class: 'muted' });
    var cb = h('input', { type: 'checkbox', checked: !!(grant && grant.media) });
    cb.addEventListener('change', function () {
      api('POST', 'grants/' + id, { media: cb.checked }).then(function (r) { guard(r, function () { out.textContent = r.data && r.data.ok ? 'Saved.' : errText(r); }); });
    });
    var info = [];
    if (grant && grant.level_string) info.push('Danbooru level: ' + grant.level_string + (grant.checked_at ? ' (checked ' + when(grant.checked_at) + ')' : ''));
    if (grant && grant.source === 'admin') info.push('set by you');
    if (request) info.push('request: ' + request.status);
    return h('div', { class: 'row', style: 'margin:8px 0' }, [
      h('label', { class: 'row', style: 'flex-wrap:nowrap' }, [cb, h('span', { text: 'May use GIFs and BGM' })]),
      h('span', { class: 'muted', text: info.join(' | ') }),
      out
    ]);
  }

  // ---------------------------------------------------------------- requests (admin)
  function viewRequests(view, go) {
    var summary = h('div', { class: 'card' }, [h('p', { class: 'muted', text: 'Loading...' })]);
    var panel = h('div', {});
    var list = h('div', {});
    var idIn = h('input', { type: 'number', placeholder: 'User ID', style: 'max-width:160px' });
    var nameIn = h('input', { type: 'text', placeholder: 'Name (optional)', style: 'max-width:200px' });
    var offset = 0;

    function loadSummary() {
      api('GET', 'stats').then(function (r) {
        guard(r, function () {
          summary.replaceChildren();
          if (!r.data || !r.data.ok) { summary.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var d = r.data;
          summary.append(h('div', { class: 'row' }, [
            h('span', { class: 'badge ' + (d.script_online ? 'on' : 'off'), text: d.script_online ? 'agent script: running' : 'agent script: not running' }),
            h('span', { class: 'badge ' + (d.auto ? 'on' : 'off'), text: d.auto ? 'automatic passkeys: ON' : 'automatic passkeys: off' }),
            h('span', { class: 'badge ' + (d.verification === 'on' ? 'on' : 'off'), text: 'verification: ' + d.verification }),
            h('span', { class: 'badge', text: d.requests_waiting + ' waiting' }),
            h('span', { class: 'muted', text: d.script_seen_at ? 'agent last seen ' + when(d.script_seen_at) : 'the agent script has not connected yet' })
          ]));
        });
      });
    }

    function showIssued(d) {
      panel.replaceChildren();
      var copyKey = h('button', { text: 'Copy passkey' });
      var copyTitle = h('button', { text: 'Copy title' });
      var copyBody = h('button', { text: 'Copy message' });
      copyKey.addEventListener('click', function () { copyText(d.passkey, copyKey); });
      copyTitle.addEventListener('click', function () { copyText(d.subject, copyTitle); });
      copyBody.addEventListener('click', function () { copyText(d.body, copyBody); });
      panel.append(h('div', { class: 'card' }, [
        h('strong', { text: 'Passkey for user #' + d.user_id + ' (shown only once)' }),
        h('pre', { class: 'big', text: d.passkey }),
        h('p', { class: 'muted', text: 'Send this dmail from your own Danbooru account, then press "Mark as sent".' }),
        h('div', { class: 'field' }, [h('label', { text: 'Title' }), h('pre', { text: d.subject })]),
        h('div', { class: 'field' }, [h('label', { text: 'Message' }), h('pre', { text: d.body })]),
        h('div', { class: 'row' }, [
          copyKey, copyTitle, copyBody,
          h('a', { href: d.compose_url, target: '_blank', rel: 'noopener noreferrer' }, [h('button', { class: 'primary', text: 'Open the dmail form on Danbooru' })]),
          h('button', { text: 'Mark as sent', onclick: function () {
            api('POST', 'requests/' + d.user_id + '/sent', {}).then(function (r) { guard(r, function () { panel.replaceChildren(); load(); loadSummary(); }); });
          } }),
          h('button', { text: 'Close', onclick: function () { panel.replaceChildren(); } })
        ])
      ]));
    }

    function issue(uid, name) {
      api('POST', 'requests/issue', { user_id: uid, user_name: name || undefined }).then(function (r) {
        guard(r, function () {
          if (r.data && r.data.ok) { showIssued(r.data); load(); loadSummary(); }
          else alert(errText(r));
        });
      });
    }

    function act(path, then) {
      api('POST', path, {}).then(function (r) { guard(r, function () { if (!(r.data && r.data.ok)) alert(errText(r)); load(); loadSummary(); if (then) then(); }); });
    }

    function load() {
      api('GET', 'requests?limit=' + perPage() + '&offset=' + offset).then(function (r) {
        guard(r, function () {
          list.replaceChildren();
          if (!r.data || !r.data.ok) { list.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var tbody = h('tbody', {});
          r.data.rows.forEach(function (q) {
            var cls = q.status === 'sent' ? 'good' : (q.status === 'failed' ? 'bad' : (q.status === 'dismissed' ? 'muted' : 'warn'));
            var acts = [];
            if (q.status === 'pending' || q.status === 'failed' || q.status === 'issued') {
              acts.push(h('button', { class: 'primary', text: q.status === 'issued' ? 'Issue a new one' : 'Issue by hand', onclick: function () { issue(q.user_id, q.user_name); } }));
            }
            if (q.status === 'issued' && q.issued_by === 'admin') acts.push(h('button', { text: 'Mark as sent', onclick: function () { act('requests/' + q.user_id + '/sent'); } }));
            if (q.status === 'failed' || q.status === 'dismissed') acts.push(h('button', { text: 'Requeue', onclick: function () { act('requests/' + q.user_id + '/requeue'); } }));
            if (q.status === 'pending' || q.status === 'failed' || q.status === 'issued') acts.push(h('button', { class: 'danger', text: 'Dismiss', onclick: function () { act('requests/' + q.user_id + '/dismiss'); } }));
            if (q.status === 'sent' && q.has_passkey) acts.push(h('button', { class: 'danger', text: 'Reset passkey', onclick: function () {
              if (!confirm('Reset the passkey of user #' + q.user_id + '? They will have to request a new one.')) return;
              api('DELETE', 'passkey/' + q.user_id).then(function (r2) { guard(r2, function () { load(); }); });
            } }));
            if (q.status === 'sent' && !q.has_passkey) acts.push(h('button', { text: 'Issue a new one', onclick: function () { issue(q.user_id, q.user_name); } }));
            var cb = h('input', { type: 'checkbox', checked: q.media });
            cb.addEventListener('change', function () {
              api('POST', 'grants/' + q.user_id, { media: cb.checked }).then(function (r2) { guard(r2, function () { if (!(r2.data && r2.data.ok)) alert(errText(r2)); }); });
            });
            var statusCell = [h('span', { class: 'badge ' + cls, text: q.status === 'sent' ? (q.has_passkey ? 'sent - verified' : 'sent') : q.status })];
            if (q.status === 'issued') statusCell.push(h('div', { class: 'muted', text: (q.issued_by === 'admin' ? 'waiting for you to send it' : q.issued_by === 'worker' ? 'the Worker is sending it' : 'waiting for the agent to send it') + ', not verified yet' }));
            if (q.status === 'sent') statusCell.push(h('div', { class: 'muted', text: (q.has_passkey ? '' : 'passkey was reset, ') + when(q.sent_at) }));
            if (q.last_error) statusCell.push(h('div', { class: 'bad', text: q.last_error }));
            tbody.append(h('tr', {}, [
              h('td', { text: q.member_no ? '#' + q.member_no : '-' }),
              h('td', {}, [h('b', { text: String(q.user_id) }), h('div', { class: 'muted', text: q.user_name || '' })]),
              h('td', {}, statusCell),
              h('td', { text: when(q.requested_at) }),
              h('td', {}, [cb, h('div', { class: 'muted', text: (q.real_level || 'level not read yet') + (q.media_source === 'admin' ? ' \u00b7 GIF/BGM set by you' : '') })]),
              h('td', { class: 'act' }, acts)
            ]));
          });
          list.append(h('div', { class: 'card' }, [
            h('div', { class: 'tw' }, [h('table', {}, [
              h('thead', {}, [h('tr', {}, ['#', 'User', 'Status', 'Requested', 'GIF/BGM', ''].map(function (t) { return h('th', { text: t }); }))]),
              tbody
            ])]),
            r.data.rows.length ? '' : h('p', { class: 'muted', text: 'No requests yet.' }),
            pagerRow(offset, r.data.rows.length, r.data.total, function (o) { offset = o; load(); })
          ]));
        });
      });
    }

    view.append(
      summary,
      h('div', { class: 'card' }, [
        h('strong', { text: 'Issue a passkey by hand' }),
        h('p', { class: 'muted', text: 'The agent script does this automatically while it is running (and the Worker itself when automatic passkeys are on). Use this when neither does, or for someone who asked you directly. "Sent - verified" means the dmail went out: that account is protected from impersonation from then on.' }),
        h('div', { class: 'row' }, [idIn, nameIn, h('button', { class: 'primary', text: 'Issue passkey', onclick: function () { if (idIn.value) issue(Number(idIn.value), nameIn.value.trim()); } })])
      ]),
      panel, list
    );
    loadSummary();
    load();
  }

  // ---------------------------------------------------------------- my profile (verified members)
  function viewMine(view) {
    var box = h('div', {});
    view.append(box);
    var out = h('div', { class: 'msg' });
    function load() {
      api('GET', 'mine').then(function (r) {
        guard(r, function () {
          box.replaceChildren();
          if (!r.data || !r.data.ok) { box.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var d = r.data, p = d.profile;
          var bio = h('textarea', { rows: '8' }); bio.value = p.bio || '';
          var pfp = h('input', { type: 'text', placeholder: 'https://cdn.donmai.us/...' }); pfp.value = p.pfp || '';
          var bl = h('input', { type: 'text', placeholder: 'https://cdn.donmai.us/...' }); bl.value = p.banner_left || '';
          var br = h('input', { type: 'text', placeholder: 'https://cdn.donmai.us/...' }); br.value = p.banner_right || '';
          var bt = h('input', { type: 'text', placeholder: 'https://cdn.donmai.us/...' }); bt.value = p.banner_top || '';
          var bgm = h('input', { type: 'text', placeholder: 'https://cdn.donmai.us/.../video.mp4' }); bgm.value = p.bgm || '';
          bgm.disabled = !d.can_bgm;
          // Since script 1.5.0 each picture is also linked to the post or asset it comes from.
          function refInput(src) { var i = h('input', { type: 'text', placeholder: 'post #123 or asset #123' }); i.value = refText(src); return i; }
          var pfpRef = refInput(p.pfp_src), blRef = refInput(p.banner_left_src), brRef = refInput(p.banner_right_src), btRef = refInput(p.banner_top_src), bgmRef = refInput(p.bgm_src);
          bgmRef.disabled = !d.can_bgm;
          var hl = [0, 1, 2, 3].map(function (i) {
            var cur = (p.highlights || [])[i] || {};
            var id = h('input', { type: 'number', placeholder: 'Post ID', style: 'max-width:130px' }); id.value = cur.post_id || '';
            var tx = h('input', { type: 'text', placeholder: 'Short description' }); tx.value = cur.text || '';
            return { id: id, tx: tx };
          });
          var save = h('button', { class: 'primary', text: 'Save my profile' });
          save.addEventListener('click', function () {
            var highlights = [];
            hl.forEach(function (x) { if (x.id.value) highlights.push({ post_id: Number(x.id.value), text: x.tx.value }); });
            var profile = { bio: bio.value, pfp: pfp.value.trim(), banner_left: bl.value.trim(), banner_right: br.value.trim(), banner_top: bt.value.trim(), highlights: highlights };
            if (d.can_bgm) profile.bgm = bgm.value.trim();
            var bad = '';
            [['pfp', pfpRef, 'profile picture'], ['banner_left', blRef, 'left banner'], ['banner_right', brRef, 'right banner'], ['banner_top', btRef, 'top banner'], ['bgm', bgmRef, 'background music']].forEach(function (x) {
              if (x[0] === 'bgm' && !d.can_bgm) return;
              var ref = parseRef(x[1].value);
              if (ref === null) bad = 'The post / asset of the ' + x[2] + ' is not readable (write post #123 or asset #123).';
              else profile[x[0] + '_src'] = ref;
            });
            if (bad) { msg(out, bad, 'bad'); return; }
            save.disabled = true; msg(out, 'Saving...');
            api('PUT', 'mine', { profile: profile }).then(function (r2) {
              save.disabled = false;
              guard(r2, function () {
                if (r2.data && r2.data.ok) msg(out, r2.data.changed ? 'Saved. Everybody sees the new version when they open your profile.' : 'Nothing changed.', 'good');
                else msg(out, errText(r2), 'bad');
              });
            });
          });
          function field(label, input, hint) { return h('div', { class: 'field' }, [h('label', { text: label }), input, hint ? h('div', { class: 'muted', text: hint }) : '']); }
          var thumbs = h('div', { class: 'thumbs' });
          [p.banner_top, p.banner_left, p.pfp, p.banner_right].forEach(function (u) { if (u) thumbs.append(cdnImg(u, { alt: '' })); });
          box.append(h('div', { class: 'card' }, [
            h('div', { class: 'row' }, [
              h('strong', { text: 'Your profile (user #' + d.user_id + (d.user_name ? ' - ' + d.user_name : '') + ')' }),
              h('span', { class: 'badge ' + (d.can_gif ? 'on' : ''), text: d.can_gif ? 'GIFs and music allowed' : 'GIFs and music not allowed' })
            ]),
            d.disabled ? h('p', { class: 'bad', text: 'The admin disabled your profile, so it cannot be edited.' }) : '',
            thumbs,
            imageLinks(p),
            field('Bio (DText, up to 4000 characters, 3 image embeds)', bio),
            field('Profile picture', pfp, 'Danbooru CDN link only (cdn.donmai.us). GIFs need the media permission.'),
            field('Profile picture comes from', pfpRef, 'The post or asset of that picture. Needed for a new picture. An asset must be tagged and rated first (button on its asset page, script 1.5.0).'),
            field('Left banner', bl), field('Left banner comes from', blRef),
            field('Right banner', br), field('Right banner comes from', brRef),
            field('Top banner (Discord layout)', bt), field('Top banner comes from', btRef),
            h('div', { class: 'field' }, [h('label', { text: 'Highlighted posts (up to 4)' })].concat(hl.map(function (x) { return h('div', { class: 'row', style: 'margin-bottom:6px' }, [x.id, h('div', { class: 'grow' }, [x.tx])]); }))),
            field('Background music', bgm, d.can_bgm ? 'A Danbooru mp4/webm link.' : 'Needs the GIF/BGM permission (Contributor level or above).'),
            field('Music comes from', bgmRef),
            h('div', { class: 'row' }, [save]),
            out,
            h('p', { class: 'muted', text: 'Anything else stored in your profile by newer versions of the userscript is kept untouched. Use the userscript window for all the extra options.' })
          ]));
        });
      });
    }
    load();
  }

  // ---------------------------------------------------------------- browse (read-only, for members)
  function viewBrowse(view) {
    var q = h('input', { type: 'text', placeholder: 'Search by user ID or name' });
    var list = h('div', {});
    var detail = h('div', {});
    var offset = 0;

    function openOne(id) {
      api('GET', 'browse/' + id).then(function (r) {
        guard(r, function () {
          detail.replaceChildren();
          if (!r.data || !r.data.ok) { detail.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var p = r.data.profile;
          var thumbs = h('div', { class: 'thumbs' });
          ['banner_top', 'banner_left', 'pfp', 'banner_right'].forEach(function (k) {
            if (p[k]) thumbs.append(cdnImg(p[k], { alt: k, title: k }));
          });
          var hl = (p.highlights || []).map(function (x) { return 'post #' + x.post_id + (x.text ? ': ' + x.text : ''); });
          var known = { bio: 1, pfp: 1, banner_left: 1, banner_right: 1, banner_top: 1, highlights: 1, bgm: 1, pfp_src: 1, banner_left_src: 1, banner_right_src: 1, banner_top_src: 1, bgm_src: 1 };
          var extra = {};
          Object.keys(p).forEach(function (k) { if (!known[k]) extra[k] = p[k]; });
          detail.append(h('div', { class: 'card' }, [
            h('div', { class: 'row' }, [
              h('strong', { text: 'User #' + id + (r.data.user_name ? ' - ' + r.data.user_name : '') }),
              h('span', { class: 'badge', text: 'v' + r.data.version }),
              h('span', { class: 'badge ' + (r.data.verified ? 'on' : ''), text: r.data.verified ? 'verified' : 'not verified' }),
              h('span', { class: 'muted', text: 'updated ' + when(r.data.updated_at) }),
              h('div', { class: 'grow' }),
              h('a', { href: 'https://danbooru.donmai.us/users/' + id, target: '_blank', rel: 'noopener noreferrer' }, [h('button', { text: 'Open on Danbooru' })]),
              h('button', { text: 'Close', onclick: function () { detail.replaceChildren(); } })
            ]),
            thumbs,
            imageLinks(p),
            h('div', { class: 'field' }, [h('label', { text: 'Bio (DText source)' }), h('pre', { text: p.bio || '(empty)' })]),
            h('div', { class: 'field' }, [h('label', { text: 'Highlighted posts' }), h('pre', { text: hl.length ? hl.join(String.fromCharCode(10)) : '(none)' })]),
            h('div', { class: 'field' }, [h('label', { text: 'Background music' }), h('pre', { text: p.bgm || '(none)' })]),
            Object.keys(extra).length ? h('div', { class: 'field' }, [h('label', { text: 'Other settings' }), h('pre', { text: JSON.stringify(extra, null, 2) })]) : ''
          ]));
          window.scrollTo(0, 0);
        });
      });
    }

    function load() {
      api('GET', 'browse?limit=' + perPage() + '&offset=' + offset + '&q=' + encodeURIComponent(q.value.trim())).then(function (r) {
        guard(r, function () {
          list.replaceChildren();
          if (!r.data || !r.data.ok) { list.append(h('p', { class: 'bad', text: errText(r) })); return; }
          var cards = h('div', { class: 'cards' }, []);
          r.data.rows.forEach(function (u) {
            var kids = [];
            if (u.pfp) kids.push(cdnImg(u.pfp, { class: 'pf', alt: '' }));
            kids.push(h('b', { text: u.user_name || ('user #' + u.user_id) }));
            kids.push(h('div', { class: 'muted', text: '#' + u.user_id + (u.has_bgm ? ' - has BGM' : '') + (u.verified ? ' - verified' : '') }));
            kids.push(h('div', { class: 'muted', style: 'clear:both;margin-top:6px', text: u.bio_preview || '(no bio)' }));
            cards.append(h('div', { class: 'card', onclick: function () { openOne(u.user_id); } }, kids));
          });
          list.append(
            h('p', { class: 'muted', text: r.data.total + ' customized profile' + (r.data.total === 1 ? '' : 's') }),
            cards,
            r.data.rows.length ? '' : h('p', { class: 'muted', text: 'Nobody found.' }),
            pagerRow(offset, r.data.rows.length, r.data.total, function (o) { offset = o; load(); })
          );
        });
      });
    }
    q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { offset = 0; load(); } });
    view.append(
      h('div', { class: 'card row' }, [h('div', { class: 'grow' }, [q]), h('button', { text: 'Search', onclick: function () { offset = 0; load(); } })]),
      detail, list
    );
    load();
  }

  // ---------------------------------------------------------------- start
  api('GET', 'me').then(function (r) {
    if (r.status === 200 && r.data && r.data.ok) {
      state.role = r.data.role || 'admin'; state.name = r.data.name || ''; state.mode = r.data.mode || state.mode;
      showApp();
    } else loadMode(function () { showLogin(); });
  });
})();
</script>
</body>
</html>`;
