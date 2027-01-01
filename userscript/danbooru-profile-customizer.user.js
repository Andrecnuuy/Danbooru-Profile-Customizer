// ==UserScript==
// @name         Danbooru Profile Customizer
// @namespace    https://danbooru.donmai.us/users/1371593
// @version      2.7.0
// @description  Server-backed profile customization for Danbooru: bio, profile picture, side banners, highlighted posts and background music that everyone running the script can see.
// @author       Andrecnuuy
// @match        https://*.donmai.us/*
// @exclude      https://cdn.donmai.us/*
// @exclude      https://testbooru.donmai.us/*
// @icon         https://danbooru.donmai.us/favicon.ico
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @connect      workers.dev
// @connect      github.com
// @connect      githubusercontent.com
// @updateURL    https://gist.githubusercontent.com/YOUR-GITHUB-NAME/YOUR-GIST-ID/raw/danbooru-profile-customizer.user.js
// @downloadURL  https://gist.githubusercontent.com/YOUR-GITHUB-NAME/YOUR-GIST-ID/raw/danbooru-profile-customizer.user.js
// ==/UserScript==

(function () {
  'use strict';

  // =====================================================================
  // CONFIG
  // =====================================================================

  const CONFIG = {
    SERVER: 'https://danbooru-profile-customizer.YOUR-SUBDOMAIN.workers.dev',
    UPDATE_URL: 'https://gist.githubusercontent.com/YOUR-GITHUB-NAME/YOUR-GIST-ID/raw/danbooru-profile-customizer.user.js',

    // Layout taken from "Danbooru Profile Picture Protocol 1.7.0"
    PFP_SIZE: 157.5,
    INSIGHTS_SCALE: 1.7,
    NAME_STYLE: {
      color: '#c797de', // set to null to keep Danbooru's own colour for the user's level
      fontFamily: "'Segoe UI', Roboto, sans-serif",
      textGlow: '2px 2px 2px rgba(199, 151, 222, 0.6)',
      letterSpacing: '1px',
      fontSize: '56px',
    },

    // Mirrors of the server rules, only used to give friendly messages before saving (the server decides).
    BIO_MAX: 4000,
    CAPTION_MAX: 300,
    MAX_EMBEDS: 3,
    MAX_HIGHLIGHTS: 4,
    CDN_HOST: 'cdn.donmai.us',

    // Birthday (2.2.0). The party hat sits on the top right corner of the picture: the middle of its brim is put at (X, Y) of the picture
    // (percent, from the top left). SIZE is its width in percent of the picture (SMALL_SIZE for small pictures), ANGLE turns it to the right, and
    // BRIM is how far the brim is above the bottom of the hat picture, as a share of that picture's width. The ROUND_ values are for round pictures.
    HAT: { URL: 'https://cdn.donmai.us/original/f6/24/f6243e4c8a126e45fb069ef3883b85d9.png', SIZE: 30, SMALL_SIZE: 44, BRIM: 0.186, ANGLE: 35, X: 89, Y: 11, ROUND_ANGLE: 42, ROUND_X: 84, ROUND_Y: 16 },
    // The confetti plays once, DELAY_MS after the page finished loading (it is skipped for people who asked their system for reduced motion).
    CONFETTI: { DELAY_MS: 1500, RESPECT_REDUCED_MOTION: true },
  };

  const VERSION = '2.7.0';

  const DEFAULT_SETTINGS = {
    enabled: true, // master switch: show other people's customizations
    bgmMode: 'ask', // 'always' | 'ask' | 'off'
    videoAudioMode: 'ask', // 'always' | 'ask' | 'never'   (audio of videos embedded in a bio / highlights)
    showCalendar: true, // show the Danbooru Insights calendar on customized profiles
    apiNav: true, // show an "API" link (your API keys page) in the navigation bar
    rounded: true, // rounded corners; unticked = square edges
    restyleOthers: true, // also use the profile layout (an empty one) on people who do not use the script
    showBadges: true, // the achievement medals and feedback badges above the statistics of a profile
    blacklistOwn: true, // the script's own blacklist: hides blacklisted pictures on profiles (also the ones Danbooru's own blacklist does not reach)
    blacklistText: '', // your blacklist typed in by hand (one rule per line). Empty = it is read from your Danbooru account
    blurRatings: ['q', 'e'], // pictures with these ratings are blurred until clicked: s = sensitive, q = questionable, e = explicit
    fullStats: false, // never cut the statistics short behind "Show all statistics"
    volume: 0.4,
    nameDefault: 'native', // names whose owner chose nothing: 'native' = Danbooru's own colours (the default again since 2.3.0), 'gradient' = the script's stronger level gradient (opt-in)
    nameStyles: true, // show the name styles people chose for themselves (level gradient or custom)
    nameAnimations: true, // animations of custom name styles; off shows their first step
  };

  // Danbooru, Safebooru and Betabooru all run the same site and the same database. Anything else under donmai.us
  // (the image server, the test site with its own database...) is NOT touched by this script.
  const EXCLUDED_HOSTS = ['cdn.donmai.us', 'static.donmai.us', 'testbooru.donmai.us'];
  /** The address alone (2.3.0): enough at document start, when the page is not there yet to look for its navigation bar. */
  function isDanbooruHost() {
    const host = location.hostname.toLowerCase();
    if (host !== 'donmai.us' && !host.endsWith('.donmai.us')) return false;
    return !EXCLUDED_HOSTS.includes(host);
  }
  function isDanbooruSite() {
    if (!isDanbooruHost()) return false;
    return !!document.getElementById('main-menu'); // Danbooru's own navigation bar: other pages on that domain do not have it
  }

  // =====================================================================
  // SMALL HELPERS
  // =====================================================================

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled') node[k] = v;
      else node.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return node;
  }

  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Number(n) || 0));
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // ---- storage (Tampermonkey storage, with a localStorage fallback) ----
  const Store = {
    get(key, def) {
      try {
        if (typeof GM_getValue === 'function') {
          const v = GM_getValue(key);
          return v === undefined ? def : v;
        }
      } catch (e) { /* fall through */ }
      try {
        const raw = localStorage.getItem('dpc.' + key);
        return raw === null ? def : JSON.parse(raw);
      } catch (e) {
        return def;
      }
    },
    set(key, value) {
      try {
        if (typeof GM_setValue === 'function') return GM_setValue(key, value);
      } catch (e) { /* fall through */ }
      try { localStorage.setItem('dpc.' + key, JSON.stringify(value)); } catch (e) { /* ignore */ }
    },
    del(key) {
      try {
        if (typeof GM_deleteValue === 'function') return GM_deleteValue(key);
      } catch (e) { /* fall through */ }
      try { localStorage.removeItem('dpc.' + key); } catch (e) { /* ignore */ }
    },
  };

  const Settings = {
    get() {
      const s = { ...DEFAULT_SETTINGS, ...(Store.get('settings', {}) || {}) };
      if (!['always', 'ask', 'off'].includes(s.bgmMode)) s.bgmMode = DEFAULT_SETTINGS.bgmMode;
      if (!['always', 'ask', 'never'].includes(s.videoAudioMode)) s.videoAudioMode = DEFAULT_SETTINGS.videoAudioMode;
      s.volume = clamp(s.volume, 0, 1);
      if (!['native', 'gradient'].includes(s.nameDefault)) s.nameDefault = DEFAULT_SETTINGS.nameDefault;
      // 2.3.0: Danbooru's own colours are the default again and the gradient is opt-in. A stored value that was never picked on purpose (2.1.0 and 2.2.x made the
      // gradient the default and saved every setting along) does not count; somebody who picked the gradient themselves keeps it (it is the stronger one now).
      if (s.nameDefaultChosen !== true) s.nameDefault = DEFAULT_SETTINGS.nameDefault;
      s.nameStyles = s.nameStyles !== false;
      s.nameAnimations = s.nameAnimations !== false;
      s.blacklistText = typeof s.blacklistText === 'string' ? s.blacklistText : '';
      s.blurRatings = Array.isArray(s.blurRatings) ? s.blurRatings.filter((r, i, a) => ['s', 'q', 'e'].includes(r) && a.indexOf(r) === i) : DEFAULT_SETTINGS.blurRatings.slice();
      return s;
    },
    set(patch) {
      Store.set('settings', { ...Settings.get(), ...patch });
    },
  };

  // ---- long lists: 20, 50 or 100 at a time (2.5.0) ----
  const PER_PAGE = { key: 'perPage', choices: [20, 50, 100] };
  const COMMENTS_PER_PAGE = { key: 'commentsPerPage', choices: [10, 20, 50, 100] }; // comments on a profile came 10 at a time, so that stays the usual size
  const Paging = {
    per(size = PER_PAGE) {
      const n = Number(Store.get(size.key, size.choices[0]));
      return size.choices.includes(n) ? n : size.choices[0];
    },

    /** The page buttons and the "per page" box under a list. `go(n)` shows page n. Returns { node, draw({ page, pages, total }) }. */
    bar(go, size = PER_PAGE) {
      const pager = el('div', { class: 'dpc-pager' });
      const pick = el('select', { class: 'dpc-select dpc-per', 'aria-label': 'Items per page' }, size.choices.map((n) => el('option', { value: String(n), text: `${n} per page` })));
      pick.addEventListener('change', () => { Store.set(size.key, Number(pick.value)); go(1); });
      const node = el('div', { class: 'dpc-paging', hidden: 'hidden' }, pager, pick);
      const draw = (d) => {
        pick.value = String(Paging.per(size));
        Social.drawPager(pager, d, go);
        node.hidden = d.pages <= 1 && !(Number(d.total) > size.choices[0]);
      };
      return { node, draw };
    },

    /** A list the script already has, one page at a time. `render(items, start)` makes the nodes of one page. */
    list(cls, render, tag = 'div') {
      const box = el(tag, { class: cls });
      let items = [];
      let page = 1;
      const draw = () => {
        const per = Paging.per();
        const pages = Math.max(1, Math.ceil(items.length / per));
        page = Math.min(page, pages);
        box.replaceChildren(...render(items.slice((page - 1) * per, page * per), (page - 1) * per));
        bar.draw({ page, pages, total: items.length });
        Levels.paintIn(box).catch(() => {});
      };
      const bar = Paging.bar((n) => { page = n; draw(); Paging.toTop(box); });
      return {
        box,
        node: bar.node,
        set(next, keepPage) { items = next; if (!keepPage) page = 1; draw(); },
        show(index) { page = Math.floor(index / Paging.per()) + 1; draw(); },
      };
    },

    /** Nodes that are made already, one page at a time: [the list, its page buttons]. */
    of(nodes, cls, tag) {
      const l = Paging.list(cls || '', (items) => items, tag);
      l.set(nodes);
      return [l.box, l.node];
    },

    /** `make`, but every item is made only once: what was opened or typed in it is still there after turning back. */
    once(make) {
      const made = new Map();
      return (item) => made.get(item) || made.set(item, make(item)).get(item);
    },

    /** After a page change: back to the start of the list when that is above what is on screen. */
    toTop(node) {
      if (node.isConnected && node.scrollIntoView && node.getBoundingClientRect().top < 0) node.scrollIntoView({ block: 'start' });
    },
  };

  /** Rounded corners are the default; with the setting off every corner of the script's own windows and profile parts is square. */
  function applyShape() {
    if (document.body) document.body.classList.toggle('dpc-square', Settings.get().rounded === false);
  }

  /** Danbooru's own hiding of thumbnails is only overruled on a customized profile while the script's own blacklist is on. */
  function applyGuardMode() {
    if (document.body) document.body.classList.toggle('dpc-own-bl', Settings.get().blacklistOwn !== false);
  }

  const Passkeys = {
    get: (uid) => Store.get('passkey.' + uid, null),
    set: (uid, key) => Store.set('passkey.' + uid, key),
    del: (uid) => Store.del('passkey.' + uid),
  };

  // =====================================================================
  // TALKING TO THE PROFILE SERVER
  // =====================================================================

  const serverConfigured = () => !/YOUR-SUBDOMAIN/.test(CONFIG.SERVER);

  function server(method, path, body) {
    const url = CONFIG.SERVER.replace(/\/+$/, '') + path;
    return new Promise((resolve) => {
      const done = (status, text) => {
        let data = null;
        try { data = JSON.parse(text); } catch (e) { /* not JSON */ }
        resolve({ status, data });
      };
      if (typeof GM_xmlhttpRequest === 'function') {
        GM_xmlhttpRequest({
          method,
          url,
          headers: body ? { 'Content-Type': 'application/json' } : {},
          data: body ? JSON.stringify(body) : undefined,
          timeout: 15000,
          onload: (r) => done(r.status, r.responseText),
          onerror: () => done(0, ''),
          ontimeout: () => done(0, ''),
        });
      } else {
        fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
          .then((r) => r.text().then((t) => done(r.status, t)))
          .catch(() => done(0, ''));
      }
    });
  }

  /** The server's free database quota is used up until 00:00 UTC: said with the viewer's own clock. */
  function limitText(data) {
    const at = data.resets_at ? `${new Date(data.resets_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} your time` : '00:00 UTC';
    const what = data.limit === 'write' ? 'nothing can be saved' : 'nothing can be loaded or saved';
    return `The profile server has used up its free database quota for today, so ${what} (this is not maintenance). It works again at ${at}.`;
  }

  function errMsg(res) {
    if (res.data && res.data.daily_limit) return limitText(res.data);
    if (res.data && res.data.message) return res.data.message;
    if (res.status === 0) return 'Could not reach the profile server. Check your connection and the server address in the script.';
    return `The server answered with an error (${res.status}).`;
  }

  // =====================================================================
  // ADMIN EDITOR MODE (1.8.0)
  // =====================================================================
  // The admin makes an "editor key" on the profile database site and types it into the bio box of his own editor, then presses
  // "Preview bio". Only text that has the shape of that key is ever sent to the server. If the server accepts it, it answers with a
  // session token: the token (never the key) is kept on this browser. While the server still confirms the token, somebody else's
  // profile page gets an "Edit this profile" button in the navigation bar. Without a confirmed token nothing of this is ever shown.

  const EDITOR_KEY_SHAPE = /dpce-[a-z2-9]{5}(?:-[a-z2-9]{5}){5}/i;

  const EditorMode = {
    target: null, // { id, name } of the profile page that is open (somebody else's), or null
    verified: null, // { token, ok }: the server's answer for the stored token during this page load

    token() {
      const t = Store.get('editorToken', null);
      return typeof t === 'string' && /^[0-9a-f]{64}$/.test(t) ? t : null;
    },

    /** Ends editor mode on this browser (the session on the server simply expires or is ended by the admin). */
    off() {
      Store.del('editorToken');
      this.verified = null;
      Nav.removeEdit();
    },

    /** The key-shaped piece of a text, or null. */
    find(text) {
      const m = EDITOR_KEY_SHAPE.exec(String(text || ''));
      return m ? m[0] : null;
    },

    /** The text without any key-shaped piece. */
    strip(text) {
      return String(text || '').replace(new RegExp(EDITOR_KEY_SHAPE.source, 'gi'), '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
    },

    async enter(key) {
      const res = await server('POST', '/api/editor/enter', { key });
      if (res.data && res.data.ok && typeof res.data.token === 'string') {
        Store.set('editorToken', res.data.token);
        this.verified = { token: res.data.token, ok: true };
        return { ok: true };
      }
      if (res.status === 429) return { ok: false, message: 'Too many tries. Wait a while and try again.' };
      if (res.status === 0) return { ok: false, message: errMsg(res) };
      return { ok: false, message: 'That key was not accepted.' };
    },

    /** True when the stored token is still good. A token the server refuses is thrown away; a server that cannot be reached changes nothing. */
    async confirm() {
      const token = this.token();
      if (!token) return false;
      if (this.verified && this.verified.token === token) return this.verified.ok;
      const res = await server('POST', '/api/editor/check', { token });
      if (res.data && res.data.ok) {
        this.verified = { token, ok: true };
        return true;
      }
      if (res.status === 401) this.off();
      return false;
    },

    /** Runs on every page: the button is in the menu bar on somebody else's profile, and nowhere else. */
    async sync() {
      const page = serverConfigured() ? detectProfilePage() : null;
      const me = currentUser();
      this.target = page && page.userId !== me.id ? { id: page.userId, name: (page.nameLink && page.nameLink.textContent.trim()) || '' } : null;
      if (!this.target) return Nav.removeEdit();
      if (!this.token() || $('.dpc-nav-edit')) return;
      const shownFor = this.target.id;
      if (!(await this.confirm())) return;
      if (!this.target || this.target.id !== shownFor || $('.dpc-nav-edit')) return;
      Nav.addEdit(() => openAdminEditor(this.target));
    },
  };

  // =====================================================================
  // DANBOORU HELPERS
  // =====================================================================

  const csrfToken = () => ($('meta[name="csrf-token"]') || {}).content || '';

  function currentUser() {
    const d = (document.body && document.body.dataset) || {};
    const id = Number(d.currentUserId) || null;
    return { id, name: d.currentUserName || null };
  }

  async function getJson(path) {
    const r = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  /** True for an animated WebP / PNG / AVIF. (A GIF is known by its extension alone.) Danbooru reports a duration for animated files. */
  async function isAnimatedImage(url) {
    const p = cdnParts(url);
    if (!p || !['png', 'webp', 'avif'].includes(p.ext)) return false;
    try {
      const list = await getJson(`/media_assets.json?search%5Bmd5%5D=${p.md5}&limit=1`);
      const asset = Array.isArray(list) ? list[0] : null;
      return !!(asset && Number(asset.duration) > 0);
    } catch (e) {
      return false;
    }
  }

  /** Reads your own flag count from your own profile page (only you and moderators can see it there). */
  async function readOwnFlagCount(userId) {
    try {
      const r = await fetch(`/users/${userId}`, { credentials: 'same-origin' });
      if (!r.ok) return null;
      const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
      for (const row of $$('table.user-statistics tr', doc)) {
        const th = row.cells && row.cells[0];
        const td = row.cells && row.cells[1];
        if (th && td && /^\s*flags\s*$/i.test(th.textContent) && /\d/.test(td.textContent)) return Number(td.textContent.replace(/[^\d]/g, ''));
      }
    } catch (e) { /* fall through */ }
    return null;
  }

  // ---- DText, rendered by Danbooru itself so it looks exactly like a native comment ----
  const dtextCache = new Map();

  async function renderDText(text, { inline = false, embeds = true, mentions = false } = {}) {
    const key = (inline ? 'i' : 'b') + (embeds ? 'e' : 'n') + (mentions ? 'm' : '') + '|' + text;
    if (dtextCache.has(key)) return dtextCache.get(key);
    try {
      const body = new URLSearchParams({ body: text, inline: String(inline), media_embeds: String(embeds), disable_mentions: String(!mentions) });
      const r = await fetch('/dtext_preview', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-CSRF-Token': csrfToken(), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html' },
        body,
      });
      if (!r.ok) return null;
      const html = await r.text();
      dtextCache.set(key, html);
      return html;
    } catch (e) {
      return null;
    }
  }

  // ---- what kind of media is a post/asset? ----
  const mediaCache = new Map();

  function mediaInfo(type, id) {
    const key = type + ':' + id;
    if (!mediaCache.has(key)) {
      const found = loadMediaInfo(type, id);
      mediaCache.set(key, found);
      found.then((info) => { if (!info) mediaCache.delete(key); }); // a failure is not kept, so it can be tried again
    }
    return mediaCache.get(key);
  }

  async function loadMediaInfo(type, id) {
    try {
      const j = await getJson(type === 'asset' ? `/media_assets/${id}.json` : `/posts/${id}.json`);
      const ma = type === 'asset' ? j : j.media_asset;
      if (!ma) return null;
      const variants = ma.variants || [];
      const variant = (t) => (variants.find((v) => v.type === t) || {}).url || null;
      const ext = String(ma.file_ext || j.file_ext || '').toLowerCase();
      const original = variant('original') || j.file_url || null;
      const info = {
        type,
        id,
        href: type === 'asset' ? `/media_assets/${id}` : `/posts/${id}`,
        ext,
        width: ma.image_width || j.image_width || null,
        height: ma.image_height || j.image_height || null,
        still: variant('720x720') || variant('sample') || j.large_file_url || j.preview_file_url || original,
        kind: 'still',
        src: null,
        // what the blacklist and the rating settings need (a post knows its tags and rating; an asset gets them from the server)
        md5: String(ma.md5 || j.md5 || '').toLowerCase() || null,
        original,
        thumb: variant('360x360') || variant('180x180') || null, // a small version, for icons
        size: Number(ma.file_size || j.file_size) || null, // bytes of the original file (2.3.0: decides whether an animated icon may keep its animation)
        tags: type === 'post' && typeof j.tag_string === 'string' ? j.tag_string.split(/\s+/).filter(Boolean) : null,
        rating: type === 'post' && /^[gsqe]$/.test(j.rating) ? j.rating : null,
        score: type === 'post' && Number.isFinite(Number(j.score)) ? Number(j.score) : null,
        favs: type === 'post' && Number.isFinite(Number(j.fav_count)) ? Number(j.fav_count) : null,
      };
      if (ext === 'mp4' || ext === 'webm') {
        info.kind = 'video';
        info.src = original;
      } else if (ext === 'zip') {
        // ugoira: Danbooru converts it to a video, which is the "sample" variant
        info.kind = 'video';
        info.src = variant('sample');
      } else if (ext === 'gif' || ((ext === 'png' || ext === 'webp' || ext === 'avif') && Number(ma.duration) > 0)) {
        info.kind = 'animated';
        info.src = original;
      }
      if (info.kind !== 'still' && !info.src) info.kind = 'still';
      return info;
    } catch (e) {
      return null; // not visible to this viewer, deleted, network error...
    }
  }

  // =====================================================================
  // PICTURES COME FROM A POST OR AN ASSET (1.5.0)
  //   Every picture is linked to the post or asset it comes from ("post #123", "asset #123"). The script reads the direct file address
  //   from Danbooru itself and sends both to the server, so a viewer's blacklist and rating settings can look at the tags and the rating
  //   of every picture. A post knows its own tags; an asset gets them from the "Tag asset" button on its page (kept on the server).
  // =====================================================================

  const RATING_NAMES = { g: 'General', s: 'Sensitive', q: 'Questionable', e: 'Explicit' };
  const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif'];
  const MEDIA_EXTS = ['mp4', 'webm'];

  /** "post #123", "post:123", "asset #123", or the address of a post / media asset page -> { type, id }, else null. */
  function parseSourceText(text) {
    const t = String(text || '').trim();
    if (!t) return null;
    let m = /^(post|asset)\s*[#:]?\s*(\d{1,12})$/i.exec(t);
    if (!m) {
      const u = /\/(posts|media_assets)\/(\d{1,12})(?:[/?#]|$)/i.exec(t);
      if (u) m = [u[0], u[1].toLowerCase() === 'posts' ? 'post' : 'asset', u[2]];
    }
    if (!m || !Number(m[2])) return null;
    return { type: m[1].toLowerCase(), id: Number(m[2]) };
  }
  const sourceLabel = (s) => `${s.type} #${s.id}`; // what people read and type
  const sourceKey = (s) => `${s.type}:${s.id}`; // what the server stores

  /**
   * Looks a source up on Danbooru. Returns { ok: true, src, url, md5, info } (url = the direct file address on the image server),
   * or { ok: false, message }. kind: 'image' (pictures) or 'media' (background music).
   */
  async function resolveSource(text, kind, what) {
    const src = parseSourceText(text);
    if (!src) return { ok: false, message: `${what}: write it as post #123 or asset #123 (or paste the address of the post / asset page).` };
    const info = await loadMediaInfo(src.type, src.id);
    if (!info) return { ok: false, message: `${what}: ${sourceLabel(src)} was not found, or Danbooru does not show it to you.` };
    const exts = kind === 'media' ? MEDIA_EXTS : IMAGE_EXTS;
    if (!exts.includes(info.ext)) {
      return { ok: false, message: `${what}: ${sourceLabel(src)} is a .${info.ext || '?'} file, but this needs ${kind === 'media' ? 'an mp4 or webm video' : 'an image (jpg, png, gif, webp or avif)'}.` };
    }
    if (!info.original || !isCdnLink(info.original) || !info.md5) return { ok: false, message: `${what}: Danbooru gave no direct file address for ${sourceLabel(src)}.` };
    return { ok: true, src, url: info.original, md5: info.md5, info };
  }

  // ---- the tag records of assets (kept on the server; they come with the profile, other ones are asked for)
  const Assets = {
    map: new Map(),
    seed(obj) {
      if (!obj || typeof obj !== 'object') return;
      for (const [id, rec] of Object.entries(obj)) if (rec && typeof rec === 'object') this.map.set(Number(id), rec);
    },
    get(id) {
      return this.map.get(Number(id)) || null;
    },
    async fetch(ids) {
      const need = [...new Set(ids.map(Number))].filter((n) => n > 0 && !this.map.has(n)).slice(0, 60);
      if (!need.length || !serverConfigured()) return;
      const res = await server('GET', '/api/assets?ids=' + need.join(','));
      if (res.data && res.data.ok) this.seed(res.data.assets);
    },
  };

  // =====================================================================
  // THE SCRIPT'S OWN BLACKLIST
  //   Reads the viewer's blacklist (from their Danbooru account, or the box in the script settings) and applies it to every picture on a
  //   profile: profile picture, banners, bio embeds, highlights and the uploads / favorites. Rules work like Danbooru's own:
  //     tag          the post has the tag                         -tag   the post does NOT have it
  //     ~tag         at least one of the ~ tags is on the post    tag*   wildcard
  //     rating:e     the rating (g, s, q, e)                      score:<0 / id:>5 / favcount:>9   numbers
  //   A rule is the whole line (1boy -1girl = a boy and no girl). Anything else (user:name, status:...) cannot be checked, so that rule is skipped.
  // =====================================================================

  const BLACKLIST_METATAGS = new Set(['user', 'uploader', 'approver', 'commenter', 'comm', 'noter', 'noteupdater', 'artcomm', 'commentaryupdater', 'pool', 'ordpool', 'favgroup', 'ordfavgroup', 'fav', 'ordfav', 'md5', 'status', 'source', 'parent', 'child', 'filetype', 'ext', 'age', 'tagcount', 'gentags', 'arttags', 'copytags', 'chartags', 'metatags', 'pixiv', 'search', 'order', 'limit', 'date', 'width', 'height', 'ratio', 'mpixels', 'filesize', 'duration', 'has', 'is', 'embedded', 'commentary', 'comments', 'notes', 'flags', 'replacements', 'downvotes', 'upvotes', 'votes', 'appealed', 'delreason']);
  const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function ratingOf(v) {
    const c = String(v || '').toLowerCase().charAt(0);
    return ['g', 's', 'q', 'e'].includes(c) ? c : null;
  }

  function numberTerm(field, raw) {
    let m = /^(<=|>=|<|>|=)?(-?\d+)$/.exec(raw);
    if (m) return { t: 'num', field, op: m[1] || '=', a: Number(m[2]) };
    m = /^(-?\d+)\.\.(-?\d+)$/.exec(raw);
    if (m) return { t: 'num', field, op: '..', a: Number(m[1]), b: Number(m[2]) };
    return null;
  }

  /** One word of a rule (without its - or ~) -> a term, or null when it is something this script cannot check. */
  function blacklistTerm(tok) {
    const colon = tok.indexOf(':');
    if (colon > 0) {
      const name = tok.slice(0, colon);
      const rest = tok.slice(colon + 1);
      if (name === 'rating') {
        const r = ratingOf(rest);
        return r ? { t: 'rating', v: r } : null;
      }
      if (name === 'score' || name === 'id') return numberTerm(name, rest);
      if (name === 'favcount') return numberTerm('favs', rest);
      if (BLACKLIST_METATAGS.has(name)) return null;
    }
    if (tok.includes('*')) return { t: 'tag', re: new RegExp('^' + tok.split('*').map(escapeRegExp).join('.*') + '$') };
    return { t: 'tag', v: tok };
  }

  function parseBlacklist(text) {
    const rules = [];
    const skipped = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      const raw = line.trim();
      if (!raw) continue;
      const rule = { raw, include: [], exclude: [], optional: [], skip: false };
      for (const word of raw.split(/\s+/)) {
        let tok = word.toLowerCase();
        let bucket = rule.include;
        if (tok.charAt(0) === '-') { bucket = rule.exclude; tok = tok.slice(1); }
        else if (tok.charAt(0) === '~') { bucket = rule.optional; tok = tok.slice(1); }
        if (!tok) continue;
        const term = blacklistTerm(tok);
        if (term) bucket.push(term);
        else rule.skip = true;
      }
      if (rule.skip) skipped.push(raw);
      if (rule.include.length || rule.exclude.length || rule.optional.length || rule.skip) rules.push(rule);
    }
    return { rules, skipped };
  }

  function numberHit(term, n) {
    if (n === null || n === undefined || !Number.isFinite(n)) return false;
    switch (term.op) {
      case '<': return n < term.a;
      case '<=': return n <= term.a;
      case '>': return n > term.a;
      case '>=': return n >= term.a;
      case '..': return n >= term.a && n <= term.b;
      default: return n === term.a;
    }
  }

  function termHit(term, ctx) {
    if (term.t === 'tag') return term.re ? ctx.tagList.some((t) => term.re.test(t)) : ctx.tags.has(term.v);
    if (term.t === 'rating') return ctx.rating === term.v;
    return numberHit(term, term.field === 'score' ? ctx.score : term.field === 'id' ? ctx.id : ctx.favs);
  }

  /** Danbooru's logic: every plain tag present, no "-" tag present, and (when there are "~" tags) at least one of them present. */
  function ruleMatches(rule, ctx) {
    if (rule.skip) return false;
    return rule.include.every((t) => termHit(t, ctx)) && !rule.exclude.some((t) => termHit(t, ctx)) && (!rule.optional.length || rule.optional.some((t) => termHit(t, ctx)));
  }

  /** What is known about one picture: its tags, rating and numbers. `known` is false when nothing is known (then it is shown normally). */
  function makeCtx(o) {
    const list = (Array.isArray(o.tags) ? o.tags : []).map((t) => String(t).toLowerCase());
    const ctx = {
      tags: new Set(list),
      tagList: list,
      rating: /^[gsqe]$/i.test(String(o.rating || '')) ? String(o.rating).toLowerCase() : null,
      id: Number.isFinite(o.id) ? o.id : null,
      score: Number.isFinite(o.score) ? o.score : null,
      favs: Number.isFinite(o.favs) ? o.favs : null,
      mismatch: false,
      unverified: false,
    };
    ctx.known = list.length > 0 || !!ctx.rating;
    return ctx;
  }

  // A picture or music that says where it comes from, while that post / asset could not be looked up.
  const UNVERIFIED_CTX = Object.freeze({ ...makeCtx({}), unverified: true });

  /** Is the file at this address the one of its post / asset? (no address: Danbooru picked the file itself, so there is nothing to compare) */
  function checkFile(ctx, url, md5) {
    if (!url) return ctx;
    const p = cdnParts(url);
    if (!p || !md5) ctx.unverified = true;
    else if (p.md5 !== String(md5).toLowerCase()) ctx.mismatch = true;
    return ctx;
  }

  function recordCtx(rec, url) {
    return checkFile(makeCtx({ tags: String(rec.tags || '').split(/\s+/).filter(Boolean), rating: rec.rating, id: null }), url, rec.md5);
  }

  function postCtx(info, url) {
    return checkFile(makeCtx({ tags: info.tags, rating: info.rating, id: info.id, score: info.score, favs: info.favs }), url, info.md5);
  }

  /** What is known about a picture of a profile, from its "post:123" / "asset:123" source. Returns a context (UNVERIFIED_CTX when it cannot be looked up) or a promise of one. */
  function pictureCtx(srcText, url) {
    const src = parseSourceText(srcText);
    if (!src) return UNVERIFIED_CTX;
    if (src.type === 'asset') {
      const rec = Assets.get(src.id);
      if (rec) return recordCtx(rec, url);
      return Assets.fetch([src.id]).then(() => {
        const r = Assets.get(src.id);
        return r ? recordCtx(r, url) : UNVERIFIED_CTX;
      });
    }
    return mediaInfo('post', src.id).then((info) => (info ? postCtx(info, url) : UNVERIFIED_CTX));
  }

  /**
   * Asks ctxFn (a context, a promise of one, or null) what is known, and gives every answer to onCtx. No answer in 6 seconds counts as
   * "could not be checked" until the answer comes. A failed lookup is tried again up to 3 times. Returns the last answer.
   */
  async function lookUp(ctxFn, onCtx = () => {}) {
    for (const pause of [10000, 20000, 30000, 0]) {
      const timer = setTimeout(() => onCtx(UNVERIFIED_CTX), 6000);
      let ctx = UNVERIFIED_CTX;
      try {
        const found = ctxFn();
        ctx = found && typeof found.then === 'function' ? await found : found; // an answer that is already there is used at once
      } catch (e) { /* could not be checked */ }
      clearTimeout(timer);
      onCtx(ctx);
      if (ctx !== UNVERIFIED_CTX || !pause) return ctx;
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }

  /** The thumbnails Danbooru makes (recent uploads, favorites) carry their tags and rating in data attributes. */
  function previewCtx(art) {
    const d = art.dataset;
    if (!d.tags && !d.rating) return null;
    const tags = (d.tags || '').split(/\s+/).filter(Boolean);
    const fromTags = tags.map((t) => /^rating:([gsqe])$/i.exec(t)).find(Boolean);
    return makeCtx({ tags, rating: d.rating || (fromTags ? fromTags[1] : null), id: Number(d.id), score: d.score === undefined ? NaN : Number(d.score), favs: d.favCount === undefined ? NaN : Number(d.favCount) });
  }

  const Blacklist = {
    rules: [],
    skipped: [],
    text: '',
    source: 'none', // 'settings' | 'cache' | 'page' | 'danbooru' | 'none'

    set(text, source) {
      const p = parseBlacklist(text);
      this.rules = p.rules;
      this.skipped = p.skipped;
      this.text = String(text || '');
      this.source = source;
    },

    hasRules() {
      return this.rules.some((r) => !r.skip);
    },

    firstMatch(ctx) {
      return this.rules.find((r) => !NativeBlacklist.ruleOff(r.raw) && !(Guard.ratingsShown && nsfwRule(r)) && ruleMatches(r, ctx)) || null;
    },

    clean(raw) {
      let t = String(raw || '').trim();
      if (t.charAt(0) === '[') {
        try {
          const a = JSON.parse(t);
          if (Array.isArray(a)) t = a.join('\n');
        } catch (e) { /* plain text after all */ }
      }
      return t;
    },

    // Danbooru may hand the blacklist over in the page itself (a data attribute or a meta tag).
    fromPage() {
      const d = (document.body && document.body.dataset) || {};
      for (const k of Object.keys(d)) if (/blacklist/i.test(k) && typeof d[k] === 'string') return this.clean(d[k]);
      for (const m of $$('meta[name]')) if (/blacklist/i.test(m.getAttribute('name') || '') && m.content) return this.clean(m.content);
      return null;
    },

    /** Right away: the box in the settings, else what was read from Danbooru last time, else whatever the page itself says. */
    init() {
      const s = Settings.get();
      if (s.blacklistText.trim()) return this.set(s.blacklistText, 'settings');
      const me = currentUser();
      const cached = me.id ? Store.get('blacklistCache.' + me.id, null) : null;
      if (cached && typeof cached.text === 'string') return this.set(cached.text, 'cache');
      const page = this.fromPage();
      return this.set(page === null ? '' : page, page === null ? 'none' : 'page');
    },

    /** In the background: reads the blacklist from the viewer's Danbooru account, and re-checks every picture when it changed. */
    async refresh() {
      if (Settings.get().blacklistText.trim()) return;
      const me = currentUser();
      if (!me.id) return;
      let text = null;
      for (const path of ['/profile.json?only=blacklisted_tags', '/profile.json']) {
        try {
          const j = await getJson(path);
          if (j && typeof j.blacklisted_tags === 'string') { text = j.blacklisted_tags; break; }
        } catch (e) { /* try the next way */ }
      }
      if (text === null) return;
      Store.set('blacklistCache.' + me.id, { text, at: Date.now() });
      const changed = text !== this.text;
      this.set(text, 'danbooru');
      if (changed) NativeBlacklist.reread();
    },

    /** Like refresh(), but at most once a minute and the caller can wait for the answer (pictures that are not under the Guard, like the ones beside forum names). */
    fresh() {
      if (!this.freshAt || Date.now() - this.freshAt > 60000) {
        this.freshAt = Date.now();
        this.freshing = this.refresh().catch(() => {});
      }
      return this.freshing;
    },
  };

  // =====================================================================
  // GUARD: blacklist + rating blur on every picture of a profile
  //   Each protected picture has a host element. Blacklisted: the picture is not shown, a cover with "Unblacklist" sits there instead.
  //   Rated as one of the blurred ratings: the picture is blurred, click it to show. Once you showed one, a hover button puts it back.
  //   An old picture without a post / asset link is unknown, so it is shown normally. One with a link that cannot be checked is blurred.
  // =====================================================================

  const Guard = {
    items: new Set(),
    active: Store.get('blacklistOff', false) !== true, // the blacklist switch (Danbooru's own or ours)
    ratingsShown: Store.get('ratingsShown', false) === true, // "Show NSFW" switch: the rating blur is paused
    listeners: [],
    timer: null,

    own() {
      return Settings.get().blacklistOwn !== false;
    },

    blurList(s = Settings.get()) {
      return this.ratingsShown ? [] : s.blurRatings;
    },

    setRatingsShown(on) {
      this.ratingsShown = !!on;
      Store.set('ratingsShown', this.ratingsShown);
      // blurring again also covers the pictures that were clicked open one by one
      if (!on) for (const item of this.items) if (this.decide(item.ctx).state === 'blur') item.user = false;
      this.reapplyAll();
    },

    /** False when nothing could be hidden or blurred anyway: pictures are then shown at once, without looking anything up. */
    mayHide() {
      const s = Settings.get();
      return (s.blacklistOwn !== false && this.active && Blacklist.hasRules()) || this.blurList(s).length > 0;
    },

    /** What should happen to a picture with this context: { state: 'ok' | 'blur' | 'blocked', rule, rating, reason }. */
    decide(ctx) {
      if (ctx && ctx.unrated) return { state: 'blur', reason: 'unrated', rating: null }; // an untagged asset in a comment: nobody can tell what it is
      if (!ctx || !(ctx.known || ctx.mismatch || ctx.unverified)) return { state: 'ok' };
      const s = Settings.get();
      if (s.blacklistOwn !== false && this.active) {
        if (ctx.mismatch) return { state: 'blocked', reason: 'mismatch', rating: ctx.rating };
        const rule = ctx.known ? Blacklist.firstMatch(ctx) : null;
        if (rule) return { state: 'blocked', rule: rule.raw, rating: ctx.rating };
      }
      if (ctx.mismatch) return s.blurRatings.length ? { state: 'blur', reason: 'mismatch', rating: null } : { state: 'ok' };
      if (ctx.rating && this.blurList(s).includes(ctx.rating)) return { state: 'blur', rating: ctx.rating };
      if (ctx.unverified && this.mayHide()) return { state: 'blur', reason: 'unverified', rating: null };
      return { state: 'ok', rating: ctx.rating };
    },

    /**
     * Puts something under the guard. host: the element that shows it. ctxFn: returns what is known about it (a context, a promise of one,
     * or null), or null itself when nothing can be known. handlers.show() / hide(): put the picture there / take it out again.
     */
    protect(host, ctxFn, handlers) {
      const h = handlers || {};
      const item = { host, ctxFn: ctxFn || null, force: !!h.force, show: h.show || (() => {}), hide: h.hide || (() => {}), ctx: null, loaded: false, loading: false, shown: false, user: false, flagged: false, state: 'ok', cover: null, toggle: null };
      host.classList.add('dpc-g');
      this.items.add(item);
      this.kick(item);
      return item;
    },

    kick(item) {
      if (item.loading) return;
      if (item.loaded || !item.ctxFn || (!this.mayHide() && !item.force)) {
        if (!item.ctxFn) item.loaded = true;
        return this.apply(item);
      }
      item.loading = true;
      if (!item.shown) item.host.classList.add('dpc-g-wait');
      lookUp(item.ctxFn, (ctx) => {
        item.ctx = ctx;
        item.loaded = true;
        item.loading = false;
        item.flagged = false;
        this.apply(item);
      });
    },

    apply(item) {
      const d = this.decide(item.ctx);
      if (d.state !== 'ok') item.flagged = true;
      const state = item.user ? 'ok' : d.state;
      item.state = state;
      item.host.classList.remove('dpc-g-wait');
      item.host.classList.toggle('dpc-g-shown', !!item.user);
      if (state === 'blocked') {
        if (item.shown) { item.hide(); item.shown = false; }
      } else if (!item.shown) {
        item.show();
        item.shown = true;
      }
      this.paint(item, state, d);
      this.changed();
    },

    paint(item, state, d) {
      const host = item.host;
      if (item.cover) { item.cover.remove(); item.cover = null; }
      if (item.toggle) { item.toggle.remove(); item.toggle = null; }
      host.classList.toggle('dpc-g-off', state === 'blocked');
      host.classList.toggle('dpc-g-blur', state === 'blur');
      if (state === 'blocked') {
        const why = d.reason === 'mismatch' ? 'This picture is not the file of the post / asset it says it comes from.' : d.rule ? 'Blacklisted: ' + d.rule : 'Blacklisted';
        item.cover = el(
          'div',
          { class: 'dpc-g-cover', title: why },
          el('div', { class: 'dpc-g-title', text: d.reason === 'mismatch' ? '🚫 Not verified' : '🚫 Blacklisted' }),
          el('div', { class: 'dpc-g-rule', text: d.reason === 'mismatch' ? 'It does not match its post / asset.' : d.rule || '' }),
          el('button', { type: 'button', class: 'dpc-btn', text: 'Unblacklist', onclick: (e) => this.reveal(e, item) })
        );
      } else if (state === 'blur') {
        const name = d.reason === 'mismatch' ? 'Not verified' : d.reason === 'unverified' ? 'Could not be checked' : d.reason === 'unrated' ? 'Not rated yet' : RATING_NAMES[d.rating] || 'Rated';
        item.cover = el('div', { class: 'dpc-g-veil', role: 'button', tabindex: '0', title: 'Click to show' }, el('span', { text: `${name} · click to show` }));
        item.cover.addEventListener('click', (e) => this.reveal(e, item));
        item.cover.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') this.reveal(e, item); });
      } else if (item.flagged && item.user && this.active) {
        item.toggle = el('button', { type: 'button', class: 'dpc-g-toggle', text: '🚫 Blacklist again', title: 'Hide this picture again', onclick: (e) => this.rehide(e, item) });
      }
      if (item.cover) host.append(item.cover);
      if (item.toggle) host.append(item.toggle);
    },

    reveal(e, item) {
      e.preventDefault();
      e.stopPropagation();
      item.user = true;
      this.apply(item);
    },

    rehide(e, item) {
      e.preventDefault();
      e.stopPropagation();
      item.user = false;
      this.apply(item);
    },

    setActive(on) {
      on = !!on;
      if (this.active === on) return;
      this.active = on;
      Store.set('blacklistOff', !on);
      this.reapplyAll();
    },

    reapplyAll() {
      for (const item of Array.from(this.items)) {
        if (!item.host.isConnected) { this.items.delete(item); continue; }
        this.kick(item);
      }
    },

    /** How many pictures are hidden / blurred right now (for the line at the bottom of the profile). */
    count() {
      let blocked = 0;
      let blurred = 0;
      for (const item of this.items) {
        if (!item.host.isConnected) continue;
        if (item.state === 'blocked') blocked += 1;
        else if (item.state === 'blur') blurred += 1;
      }
      return { blocked, blurred };
    },

    changed() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.listeners.forEach((f) => { try { f(); } catch (e) { /* ignore */ } }), 60);
    },

    /** Recent uploads and favorites (Danbooru's own thumbnails). Called again when new ones appear. */
    previews(root) {
      for (const art of $$('article.post-preview, article[data-tags][data-id]', root)) {
        if (art.dataset.dpcGuarded) continue;
        art.dataset.dpcGuarded = '1';
        const ctx = previewCtx(art);
        this.protect(art, ctx ? () => ctx : null, {});
      }
    },

    watchPreviews(root) {
      this.previews(root);
      if (typeof MutationObserver !== 'function') return;
      let queued = false;
      new MutationObserver(() => {
        if (queued) return;
        queued = true;
        setTimeout(() => { queued = false; this.previews(root); }, 150);
      }).observe(root, { childList: true, subtree: true });
    },
  };

  // Danbooru's own blacklist box: a "Blacklisted" switch and one switch per rule, both remembered in localStorage (same site, so the
  // script reads them too). The box moves to the bottom of a customized profile.
  const NativeBlacklist = {
    followed: false,

    key: (rule) => 'blacklist.enabled:' + String(rule).toLowerCase().replace(/(rating:\w)\w+/g, '$1'),

    stored(rule) {
      try { return localStorage.getItem(this.key(rule)); } catch (e) { return null; }
    },

    ruleOff(rule) {
      return this.stored(rule) === 'false';
    },

    box() {
      const direct = document.getElementById('blacklist-box');
      if (direct) return direct;
      const list = document.getElementById('blacklist-list');
      return list && list.closest ? list.closest('section, aside, div') : null;
    },

    master() {
      const box = this.box();
      return box ? box.querySelector('input[type="checkbox"][data-shortcut="b"]') : null;
    },

    /** Moves Danbooru's box into `slot`, and calls `changed` when it is there and whenever Danbooru shows or hides it. */
    adopt(slot, changed) {
      const move = () => {
        const box = this.box();
        if (!box) return false;
        if (!slot.contains(box)) {
          box.classList.add('dpc-native-bl');
          slot.append(box);
          if (typeof MutationObserver === 'function') new MutationObserver(changed).observe(box, { attributes: true, attributeFilter: ['style', 'x-cloak'] });
          changed();
        }
        return true;
      };
      if (move() || typeof MutationObserver !== 'function') return;
      const obs = new MutationObserver(() => { if (move()) obs.disconnect(); });
      obs.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => obs.disconnect(), 15000);
    },

    follow() {
      if (this.followed) return;
      this.followed = true;
      const later = (e) => {
        const t = e.target;
        if (!t || !t.closest || !t.closest('#blacklist-box')) return;
        const all = e.type === 'change' && t === this.master() ? t.checked : null;
        setTimeout(() => (all === null ? this.reread() : this.turn(all)), 0); // after Danbooru handled it
      };
      document.addEventListener('click', later, true);
      document.addEventListener('change', later, true);
      window.addEventListener('storage', (e) => { if (String(e.key).startsWith('blacklist.enabled:')) this.reread(); });
    },

    /** Danbooru's switches are the record: when they say something about your rules, that wins over what the script remembered. */
    reconcile() {
      if (!Blacklist.rules.some((r) => this.stored(r.raw) !== null)) return;
      Guard.setActive(Blacklist.rules.some((r) => !r.skip && !this.ruleOff(r.raw)));
    },

    reread() {
      this.reconcile();
      Guard.reapplyAll();
    },

    /** The main switch: every rule, also the ones typed into the script that Danbooru's box does not list. */
    turn(on) {
      for (const rule of Blacklist.rules) {
        try { localStorage.setItem(this.key(rule.raw), JSON.stringify(on)); } catch (e) { /* storage blocked */ }
      }
      Guard.setActive(on);
      Guard.reapplyAll();
    },
  };

  const BLACKLIST_SOURCES = { settings: 'your settings', cache: 'your Danbooru account', danbooru: 'your Danbooru account', page: 'your Danbooru account', none: '' };

  /** A rule that only hides by rating (and never general posts): "Show NSFW" lifts it together with the blur. */
  function nsfwRule(rule) {
    const terms = [...rule.include, ...rule.exclude, ...rule.optional];
    return !rule.skip && terms.length > 0 && terms.every((t) => t.t === 'rating') && !ruleMatches(rule, { rating: 'g' });
  }

  /**
   * The line at the bottom of a customized profile: Danbooru's own "Blacklisted" switch and "Show NSFW" beside it. Danbooru only shows its box
   * when one of its own thumbnails matches, so when just the profile's pictures do, a switch that looks and works the same takes its place.
   */
  function buildBlacklistBar() {
    const toggle = (cls, text) => {
      const input = el('input', { type: 'checkbox', class: 'toggle-switch' });
      return { input, node: el('label', { class: `${cls} flex items-center gap-1 font-header font-bold cursor-pointer select-none` }, input, ' ' + text) };
    };
    const own = toggle('dpc-bl-own', 'Blacklisted');
    const nsfw = toggle('dpc-nsfw', 'Show NSFW');
    const status = el('span', { class: 'dpc-blbar-status' });
    const more = el('button', { type: 'button', class: 'dpc-reveal', text: 'Blacklist settings', onclick: () => openSettings() });
    const slot = el('span', { class: 'dpc-blbar-native' });
    const bar = el('div', { class: 'dpc-blbar' }, slot, own.node, nsfw.node, status, more);
    const refresh = () => {
      const s = Settings.get();
      const rules = Blacklist.rules.filter((r) => !r.skip).length;
      const blacklisting = Guard.own() && Blacklist.hasRules();
      const rated = s.blurRatings.length > 0 || (blacklisting && Blacklist.rules.some(nsfwRule));
      const n = Guard.count();
      const box = slot.firstElementChild; // Danbooru's box, once it is moved in (the bar may not be on the page yet)
      const native = !!box && !box.hasAttribute('x-cloak') && box.style.display !== 'none';
      own.input.checked = Guard.active;
      own.node.style.display = !native && blacklisting ? '' : 'none';
      nsfw.input.checked = Guard.ratingsShown;
      nsfw.node.style.display = rated ? '' : 'none';
      const parts = [];
      if (blacklisting) parts.push(`Blacklist: ${rules} rule${rules === 1 ? '' : 's'} from ${BLACKLIST_SOURCES[Blacklist.source] || 'your settings'}${Guard.active ? '' : ' (switched off)'}`);
      if (s.blurRatings.length) parts.push((Guard.ratingsShown ? 'not blurring ' : 'blurring ') + s.blurRatings.map((r) => RATING_NAMES[r].toLowerCase()).join(', '));
      if (n.blocked || n.blurred) parts.push(`${n.blocked} hidden, ${n.blurred} blurred here`);
      status.textContent = parts.join(' · ');
      bar.style.display = blacklisting || rated ? '' : 'none';
    };
    own.input.addEventListener('change', () => NativeBlacklist.turn(own.input.checked));
    nsfw.input.addEventListener('change', () => {
      Guard.setRatingsShown(nsfw.input.checked);
      refresh();
    });
    Guard.listeners.push(refresh);
    NativeBlacklist.follow();
    NativeBlacklist.reconcile();
    refresh();
    NativeBlacklist.adopt(slot, refresh);
    return bar;
  }

  // =====================================================================
  // EMBEDDED VIDEOS: audio rules
  //   always -> sound on (if the browser allows it)
  //   ask    -> muted, and one question on the profile ("turn sound on?")
  //   never  -> muted, each video has its own button to unmute it manually
  //   A profile with background music always counts as "never".
  // =====================================================================

  const VideoAudio = {
    mode: 'never',
    items: [],
    observer: null,

    reset(mode) {
      this.mode = mode;
      this.items = [];
    },

    register(video, btn) {
      const item = { video, btn };
      this.items.push(item);
      const sync = () => {
        btn.textContent = video.muted ? '🔇' : '🔊';
        btn.title = video.muted ? 'Sound off (click to turn on)' : 'Sound on (click to turn off)';
      };
      video.addEventListener('volumechange', sync);
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        video.muted = !video.muted;
        if (!video.muted) video.play().catch(() => {});
      });
      video.muted = true;
      sync();
      if (this.mode === 'always') {
        video.muted = false;
        sync();
        this.start(video, () => {
          // The browser refused autoplay with sound: fall back to muted. The button still works.
          video.muted = true;
          sync();
          this.start(video);
        });
      } else {
        this.start(video);
      }
      this.watch(video);
    },

    start(video, onBlocked) {
      try {
        const p = video.play();
        if (p && typeof p.catch === 'function') p.catch(() => onBlocked && onBlocked());
      } catch (e) {
        if (onBlocked) onBlocked();
      }
    },

    // Only play videos that are on screen.
    watch(video) {
      if (typeof IntersectionObserver !== 'function') return;
      if (!this.observer) {
        this.observer = new IntersectionObserver(
          (entries) => {
            for (const e of entries) {
              if (e.isIntersecting) e.target.play().catch(() => {});
              else e.target.pause();
            }
          },
          { threshold: 0.2 }
        );
      }
      this.observer.observe(video);
    },

    unmuteAll() {
      for (const { video } of this.items) {
        video.muted = false;
        video.play().catch(() => {});
      }
    },

    /** Called once the profile is fully built. */
    finish(container) {
      if (this.mode !== 'ask' || !this.items.length) return;
      const bar = el(
        'div',
        { class: 'dpc-audio-prompt' },
        el('span', { text: '🔊 This profile has videos with sound. Turn the sound on?' }),
        el('button', { type: 'button', class: 'dpc-btn', text: 'Turn sound on', onclick: () => { this.unmuteAll(); bar.remove(); } }),
        el('button', { type: 'button', class: 'dpc-btn', text: 'Keep muted', onclick: () => bar.remove() }),
        el('button', { type: 'button', class: 'dpc-btn', text: 'Always on', title: 'Change this in Customizer setting', onclick: () => { Settings.set({ videoAudioMode: 'always' }); this.unmuteAll(); bar.remove(); } })
      );
      container.prepend(bar);
    },
  };

  /** A post/asset media element: click opens the post/asset in a new tab. */
  function buildMedia(info) {
    const a = el('a', { class: 'dpc-media-link', href: info.href, target: '_blank', rel: 'noopener', title: `Open ${info.type === 'asset' ? 'asset' : 'post'} #${info.id}` });
    if (info.kind === 'video') {
      const video = el('video', { class: 'dpc-video', src: info.src, preload: 'metadata', playsinline: '' });
      video.loop = true;
      if (info.width && info.height) video.style.aspectRatio = `${info.width} / ${info.height}`;
      a.append(video);
      const btn = el('button', { type: 'button', class: 'dpc-mute' });
      const wrap = el('div', { class: 'dpc-media' }, a, btn);
      VideoAudio.register(video, btn);
      return wrap;
    }
    const img = el('img', { src: info.kind === 'animated' ? info.src : info.still, alt: `${info.type} #${info.id}`, loading: 'lazy' });
    if (info.width && info.height) img.style.setProperty('--ar', `${info.width} / ${info.height}`); // highlight cards know their height before the picture arrives
    a.append(img);
    return el('div', { class: 'dpc-media' }, a);
  }

  // How each image / video embedded in a bio is laid out (the owner chooses it per embed, in order of appearance).
  const EMBED_CHOICES = [
    ['left', 'Natural size, on the left (default)'],
    ['center', 'Natural size, centered'],
    ['right', 'Natural size, on the right'],
    ['full', 'Full width of the bio'],
    ['half', 'Half width (two in a row)'],
  ];
  const EMBED_MODES = EMBED_CHOICES.map((c) => c[0]);

  // An asset nobody tagged has no rating and no tags: in a comment (where assets need no tags) it stays behind "Not rated yet - click to show".
  const UNRATED_CTX = Object.freeze({ unrated: true, known: false, mismatch: false, rating: null, tags: new Set(), tagList: [] });

  function findEmbeds(root) {
    return $$('article.dtext-media-embed, [data-type][data-id]', root).filter((n, i, all) => all.indexOf(n) === i);
  }

  function applyEmbedLayout(root, modes) {
    if (!Array.isArray(modes)) return;
    findEmbeds(root).forEach((art, i) => {
      EMBED_MODES.forEach((m) => art.classList.remove('dpc-emb-' + m));
      const mode = EMBED_MODES.includes(modes[i]) ? modes[i] : 'left';
      if (mode !== 'left') art.classList.add('dpc-emb-' + mode);
    });
  }

  /**
   * Post-processes DText that Danbooru rendered: embeds open the post/asset in a new tab, and videos / GIFs / ugoira
   * are swapped from their thumbnail to the real media (resized by CSS).
   */
  async function enhanceEmbeds(root, options = {}) {
    $$('a', root).forEach((a) => {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener');
    });
    const embeds = findEmbeds(root);
    await Promise.all(
      embeds.map(async (art) => {
        const type = art.dataset.type === 'asset' ? 'asset' : 'post';
        const id = Number(art.dataset.id);
        if (!id) return;
        const infoP = mediaInfo(type, id);
        let swapped = false;
        const swap = () =>
          infoP.then((info) => {
            if (swapped || !info || info.kind === 'still') return; // Danbooru's own picture stays
            swapped = true;
            const holder = $('.media-embed-image', art) || art;
            holder.replaceChildren(buildMedia(info));
          });
        if (options.guard) {
          // On a profile every embed is under the blacklist / rating guard: videos and GIFs are only swapped in when it may be shown.
          // (no address: Danbooru picked the file of the embed itself)
          const ctxFn = async () => {
            const ctx = await pictureCtx(sourceKey({ type, id }), null);
            return options.unrated && type === 'asset' && !ctx.known ? UNRATED_CTX : ctx;
          };
          Guard.protect(art, ctxFn, { show: swap, hide: () => $$('video', art).forEach((v) => v.pause()), force: !!options.unrated });
        } else swap();
        await infoP;
      })
    );
  }

  // =====================================================================
  // BACKGROUND MUSIC (the audio of a Danbooru mp4; the picture is never shown)
  // =====================================================================

  const Bgm = {
    audio: null,
    box: null,
    holder: null, // what sits in the page: the box itself, or the list item that wraps it in the navigation bar
    inNav: false,
    state: '',
    gate: null, // set when the music is blacklisted or has a rating the viewer wants a warning for: it only plays after "Play anyway"

    // ctxFn (optional) says what is known about the music (its post / asset tags and rating). Without it (an old link) it plays as before.
    init(url, ctxFn) {
      const settings = Settings.get();
      if (settings.bgmMode === 'off') return;
      this.audio = el('video', { src: url, preload: 'none', playsinline: '', style: { display: 'none' } });
      this.audio.loop = true;
      this.audio.volume = settings.volume;
      document.body.append(this.audio);
      this.audio.addEventListener('ended', () => this.setState('paused'));
      window.addEventListener('pagehide', () => this.audio && this.audio.pause());
      this.build();
      const start = () => {
        if (settings.bgmMode === 'always') this.play(true);
        else this.setState('ask');
      };
      if (!ctxFn || !Guard.mayHide()) return start();
      this.setState('check');
      lookUp(ctxFn, (ctx) => {
        if (!this.audio || (this.state !== 'check' && !this.gate)) return; // closed or started meanwhile
        const d = Guard.decide(ctx);
        this.gate = d.state === 'ok' ? null : d;
        if (this.gate) this.setState('warn');
        else start();
      });
    },

    build() {
      const vol = el('input', { type: 'range', min: '0', max: '1', step: '0.05', class: 'dpc-bgm-vol', title: 'Volume' });
      vol.value = String(this.audio.volume);
      vol.addEventListener('input', () => {
        this.audio.volume = clamp(vol.value, 0, 1);
        Settings.set({ volume: this.audio.volume });
      });
      this.box = el(
        'div',
        { id: 'dpc-bgm', 'data-state': '' },
        el('span', { class: 'dpc-bgm-msg', text: '🎵 This profile has background music.' }),
        el('button', { type: 'button', class: 'dpc-btn dpc-bgm-play', text: '▶ Play', onclick: () => this.play(false) }),
        el('button', { type: 'button', class: 'dpc-btn dpc-bgm-pause', text: '⏸ Pause', onclick: () => { this.audio.pause(); this.setState('paused'); } }),
        vol,
        el('button', { type: 'button', class: 'dpc-btn dpc-bgm-close', text: '✕', title: 'Close', onclick: () => this.close() })
      );
      applyTheme(this.box);
      // It lives in the navigation bar (it used to float over the right banner). When the bar is not visible (Danbooru's
      // phone layout hides it behind a menu button) or does not exist, it falls back to a small floating box.
      this.holder = Nav.addPlayer(this.box);
      this.inNav = !!this.holder && isShown(this.holder);
      if (this.inNav) this.box.classList.add('dpc-bgm-nav');
      else {
        if (this.holder) this.holder.remove();
        this.holder = this.box;
        document.body.append(this.box);
      }
    },

    setState(state) {
      this.state = state;
      if (this.box) {
        this.box.dataset.state = state;
        const msg = $('.dpc-bgm-msg', this.box);
        const short = this.inNav;
        const g = this.gate;
        const warn = g
          ? g.reason === 'mismatch'
            ? 'This music does not match its post / asset'
            : g.reason === 'unverified'
              ? 'This music could not be checked'
              : g.state === 'blocked'
                ? 'This music is blacklisted' + (g.rule ? ` (${g.rule})` : '')
                : `This music is rated ${RATING_NAMES[g.rating] || 'explicit'}`
          : '';
        const play = $('.dpc-bgm-play', this.box);
        if (play) play.textContent = state === 'warn' ? '▶ Play anyway' : '▶ Play';
        msg.title = state === 'warn' ? warn : '';
        msg.textContent =
          state === 'check'
            ? '🎵 Checking the music...'
            : state === 'warn'
              ? short ? '🎵 Music warning' : `🎵 ${warn}.`
              : state === 'playing'
            ? '🎵 Profile music'
            : state === 'paused'
              ? short ? '🎵 Music paused' : '🎵 Profile music (paused)'
              : state === 'blocked'
                ? short ? '🎵 Click anywhere to start' : '🎵 Click anywhere to start the profile music.'
                : short ? '🎵 Profile music' : '🎵 This profile has background music.';
      }
    },

    play(auto) {
      if (!auto) this.gate = null; // "Play anyway"
      let p;
      try { p = this.audio.play(); } catch (e) { p = Promise.reject(e); }
      Promise.resolve(p).then(
        () => this.setState('playing'),
        () => {
          this.setState(auto ? 'blocked' : 'paused');
          if (auto) this.armFirstGesture();
        }
      );
    },

    // Browsers block sound before the first click or key press. "Always on" starts as soon as there is one.
    armFirstGesture() {
      const go = () => {
        ['pointerdown', 'keydown'].forEach((ev) => document.removeEventListener(ev, go, true));
        if (this.state === 'blocked') this.play(false);
      };
      ['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, go, true));
    },

    close() {
      if (this.audio) { this.audio.pause(); this.audio.remove(); this.audio = null; }
      if (this.holder) { this.holder.remove(); this.holder = null; }
      if (this.box) { this.box.remove(); this.box = null; }
    },
  };

  // =====================================================================
  // STYLES
  // =====================================================================

  function injectStyles() {
    if ($('#dpc-style')) return;
    const css = `
.dpc-root { --dpc-line: color-mix(in srgb, currentColor 22%, transparent); --dpc-panel: color-mix(in srgb, currentColor 6%, transparent);
  display: block; margin: 10px 0 24px; box-sizing: border-box; }
/* A temporary profile (made by the admin for somebody who has not registered): a small plain label in the top left corner. It sits in a
   zero-height box, so it takes no room in the layout. */
.dpc-temp-mark { position: relative; height: 0; overflow: visible; z-index: 2; }
.dpc-temp-mark > span { position: absolute; top: -9px; left: 8px; font: 11px/1 sans-serif; opacity: .6; white-space: nowrap; pointer-events: none; }
/* The page is a row of three slots: left banner (1/5 of the width), the profile (3/5, bio 2/5 and statistics 1/5) and right banner (1/5).
   A missing banner leaves its slot empty, so the profile never moves. The "simple" layout keeps the profile at the left (3/5), then an
   empty slot, then the right banner. The banners are exactly as tall as the stage (picture, name, bio and statistics), so their bottom
   lines up with the bottom of the statistics. */
.dpc-stage { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 3fr) minmax(0, 1fr); gap: 0; align-items: stretch; }
.dpc-simple .dpc-stage { grid-template-columns: minmax(0, 3fr) minmax(0, 1fr) minmax(0, 1fr); }
.dpc-stage > .dpc-main { grid-column: 2; grid-row: 1; }
.dpc-simple .dpc-stage > .dpc-main { grid-column: 1; }
/* Simplistic with a left banner: the profile makes room for it in the middle. */
.dpc-simple.dpc-both .dpc-stage, .dpc-simple.dpc-only-left .dpc-stage { grid-template-columns: minmax(0, 1fr) minmax(0, 3fr) minmax(0, 1fr); }
.dpc-simple.dpc-both .dpc-stage > .dpc-main, .dpc-simple.dpc-only-left .dpc-stage > .dpc-main { grid-column: 2; }
/* The Discord layout: a wide banner over the profile, the picture half over its lower edge, the name below the picture. */
.dpc-topbanner { position: relative; z-index: 0; box-sizing: border-box; width: 100%; min-height: 110px; aspect-ratio: var(--dpc-tb-ratio, 4); overflow: hidden; border-radius: 12px; background: var(--dpc-tb-colour, color-mix(in srgb, currentColor 18%, transparent)); box-shadow: 0 6px 15px rgba(0,0,0,.45); }
.dpc-topbanner img { position: absolute; inset: 0; display: block; width: 100%; height: 100%; object-fit: cover; object-position: center var(--dpc-tb-y, 50%); }
.dpc-discord .dpc-header { flex-direction: column; align-items: flex-start; gap: 10px; }
.dpc-discord .dpc-header > .dpc-pfp { z-index: 1; margin: ${-CONFIG.PFP_SIZE / 2}px 0 0 24px; }
.dpc-discord .dpc-header > .dpc-pfp img:not(.dpc-hat), .dpc-discord .dpc-header > .dpc-pfp .dpc-pfp-ph { border-width: 6px; border-color: var(--dpc-ol, var(--dpc-bg)); background-color: var(--dpc-bg); }
.dpc-discord .dpc-header > .dpc-fx-ring img:not(.dpc-hat), .dpc-discord .dpc-header > .dpc-fx-ring .dpc-pfp-ph { border-color: transparent; }
.dpc-discord .dpc-info { min-height: 0; max-width: 100%; padding: 0 8px; }
.dpc-discord .dpc-name { transform: none; }
.dpc-discord .dpc-temp-mark > span { top: -13px; }
@media (max-width: 600px) { .dpc-discord .dpc-header > .dpc-pfp { width: 108px; height: 108px; margin: -54px 0 0 14px; } } /* a smaller picture on a phone, so most of the banner stays visible */
.dpc-stage > .dpc-banner-left { grid-column: 1; grid-row: 1; }
.dpc-stage > .dpc-banner-right { grid-column: 3; grid-row: 1; }
.dpc-main { min-width: 0; padding: 0 20px; }
.dpc-tail { margin: 18px 0; }
.dpc-banner { position: relative; overflow: hidden; background: var(--dpc-panel); box-shadow: 0 6px 15px rgba(0,0,0,.45); width: var(--dpc-bw, 100%); max-width: 100%; }
/* A banner hugs the profile; if its shape makes it narrower than its side of the page, the rest stays an empty gap at the page edge. */
.dpc-banner-left { justify-self: end; }
.dpc-banner-right { justify-self: start; }
.dpc-banner img { position: absolute; inset: 0; display: block; width: 100%; height: 100%; object-fit: cover; object-position: center top; }

.dpc-header { display: flex; align-items: center; gap: 25px; margin: 0 0 18px; }
.dpc-pfp { position: relative; width: ${CONFIG.PFP_SIZE}px; height: ${CONFIG.PFP_SIZE}px; flex-shrink: 0; margin-left: -1.5px; }
/* the shape is the owner's choice (2.7.0): --dpc-r for the picture itself, --dpc-r-out for the ring just outside it */
.dpc-pfp { --dpc-r: 50%; --dpc-r-out: 50%; border-radius: var(--dpc-r); }
.dpc-pfp.dpc-shape-rounded { --dpc-r: 15px; --dpc-r-out: 17px; }
.dpc-pfp.dpc-shape-square { --dpc-r: 0px; --dpc-r-out: 0px; }
.dpc-pfp img:not(.dpc-hat), .dpc-pfp-ph { box-sizing: border-box; width: 100%; height: 100%; object-fit: cover; border-radius: var(--dpc-r, 50%); border: 4px solid var(--dpc-ol, color-mix(in srgb, currentColor 30%, transparent)); box-shadow: 0 6px 15px rgba(0,0,0,.6); display: block; }
.dpc-pfp > .dpc-g-veil { border-radius: var(--dpc-r); }
.dpc-pfp-ph { display: flex; align-items: center; justify-content: center; font-size: 64px; font-weight: 900; background: var(--dpc-panel); }
/* the outline effects (2.5.0); they only move and fade, so phones stay smooth */
.dpc-pfp { --dpc-glow: var(--dpc-fxc, var(--dpc-ol, color-mix(in srgb, currentColor 70%, transparent))); }
.dpc-fx-glow img:not(.dpc-hat), .dpc-fx-glow .dpc-pfp-ph { box-shadow: 0 0 5px 1px var(--dpc-glow), 0 0 18px 4px var(--dpc-glow); }
.dpc-fx-halo { position: absolute; inset: 0; border-radius: var(--dpc-r); pointer-events: none; box-shadow: 0 0 6px 2px var(--dpc-glow), 0 0 24px 7px var(--dpc-glow); animation: dpc-pulse 2.8s ease-in-out infinite; }
.dpc-fx-spin { position: absolute; inset: -2px; overflow: hidden; border-radius: var(--dpc-r-out); pointer-events: none; }
.dpc-fx-spin > i { position: absolute; inset: -25%; background: conic-gradient(var(--dpc-glow), transparent 30%, var(--dpc-glow) 50%, transparent 80%, var(--dpc-glow)); animation: dpc-spin 3s linear infinite; }
.dpc-fx-ring img:not(.dpc-hat), .dpc-fx-ring .dpc-pfp-ph { position: relative; border-color: transparent; background: var(--body-background-color, #1e1e2c) padding-box; }
.dpc-spark { position: absolute; z-index: 3; line-height: 1; font-size: 15px; pointer-events: none; color: var(--dpc-fxc, var(--dpc-ol, #ffe58a)); text-shadow: 0 0 6px currentColor; opacity: 0; animation: dpc-twinkle 2.4s ease-in-out infinite; }
.dpc-spark:nth-of-type(6n+1) { left: -9px; top: 16%; }
.dpc-spark:nth-of-type(6n+2) { left: 30%; top: -10px; font-size: 11px; animation-delay: .9s; }
.dpc-spark:nth-of-type(6n+3) { right: -9px; top: 42%; animation-delay: 1.7s; }
.dpc-spark:nth-of-type(6n+4) { left: 74%; bottom: -9px; font-size: 12px; animation-delay: .4s; }
.dpc-spark:nth-of-type(6n+5) { left: 10%; bottom: -6px; font-size: 19px; animation-delay: 1.3s; }
.dpc-spark:nth-of-type(6n) { left: -7px; top: 68%; font-size: 10px; animation-delay: 2.1s; }
@keyframes dpc-pulse { 0%, 100% { opacity: .2; } 50% { opacity: 1; } }
@keyframes dpc-spin { to { transform: rotate(360deg); } }
@keyframes dpc-twinkle { 0%, 100% { opacity: 0; transform: scale(.3); } 50% { opacity: 1; transform: scale(1) rotate(30deg); } }
@media (prefers-reduced-motion: reduce) { .dpc-fx-halo, .dpc-fx-spin > i, .dpc-spark { animation: none; } .dpc-spark { opacity: .9; } }
.dpc-pfp.dpc-pfp-demo { width: 76px; height: 76px; margin: 10px 12px; }
.dpc-sub-label { font-weight: 600; font-size: .92em; margin: 8px 0 2px; }
.dpc-range { width: 220px; max-width: 60vw; vertical-align: middle; }
.dpc-offer { border: 1px solid color-mix(in srgb, currentColor 35%, transparent); border-radius: 8px; padding: 10px 12px; margin: 0 0 12px; display: flex; flex-direction: column; gap: 6px; }
.dpc-offer .dpc-actions { margin: 0; }
.dpc-offer-page { flex-direction: row; flex-wrap: wrap; align-items: center; justify-content: space-between; margin: 8px 0; }
.dpc-colour { margin: 2px 0 6px; }
.dpc-colour-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.dpc-colour .dpc-colour-chip { width: 34px; height: 34px; flex: none; padding: 0; cursor: pointer; border: 2px solid color-mix(in srgb, currentColor 45%, transparent); border-radius: 8px; }
.dpc-colour .dpc-colour-none { background-image: repeating-linear-gradient(45deg, transparent 0 5px, color-mix(in srgb, currentColor 25%, transparent) 5px 10px); }
.dpc-colour input.dpc-colour-code { flex: 1 1 120px; width: 120px; max-width: 220px; }
.dpc-colour-note:empty { display: none; }
.dpc-palette { display: flex; flex-direction: column; gap: 2px; margin-top: 8px; max-width: 360px; }
.dpc-palette-row { display: grid; grid-template-columns: repeat(10, 1fr); gap: 2px; }
.dpc-palette .dpc-palette-row > button { min-width: 0; width: 100%; height: 26px; margin: 0; padding: 0; border: 0; border-radius: 4px; cursor: pointer; }
.dpc-palette .dpc-palette-row > button.dpc-picked { box-shadow: inset 0 0 0 2px #fff, inset 0 0 0 4px #000; }
.dpc-outline-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dpc-info { display: flex; flex-direction: column; justify-content: center; min-width: 0; min-height: ${CONFIG.PFP_SIZE}px; }
.dpc-name { margin: 0; padding: 0; line-height: 1; font-weight: 900; text-decoration: none; transform: translateY(-8px); overflow-wrap: anywhere; }
.dpc-insights { margin-top: 15px; }

.dpc-stage { margin-bottom: 18px; }
.dpc-row { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 18px; align-items: start; }
/* The statistics panel always reaches the bottom of the bio side (bio + highlights), so the banners end where both end. */
.dpc-row > .dpc-stats { align-self: stretch; }
.dpc-stats-left .dpc-row { grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); }
.dpc-stats-left .dpc-row > .dpc-stats { order: -1; }
.dpc-bio-col { min-width: 0; }
.dpc-panel { box-sizing: border-box; min-width: 0; border: 1px solid var(--dpc-line); background: var(--dpc-panel); border-radius: 10px; padding: 14px 16px; }
.dpc-bio { overflow-wrap: anywhere; word-break: break-word; }
.dpc-bio-empty { opacity: .6; font-style: italic; }
.dpc-stats h2 { margin-top: 0; }
.dpc-stats { font-size: 75%; position: relative; }
/* When the statistics are a little taller than the left side, they are cut to its bottom; the button shows them all. */
.dpc-stats-more { display: none; box-sizing: border-box; width: 100%; height: 22px; margin-top: 6px; }
.dpc-stats.dpc-cut .dpc-stats-more, .dpc-stats.dpc-open .dpc-stats-more { display: block; }
.dpc-stats.dpc-cut:not(.dpc-open) .dpc-stats-inner { max-height: var(--dpc-cut, none); overflow: hidden; -webkit-mask-image: linear-gradient(#000 calc(100% - 26px), transparent); mask-image: linear-gradient(#000 calc(100% - 26px), transparent); }
.dpc-stats h2 { font-size: 1.3em; }
.dpc-stats table, .dpc-stats tbody { display: block !important; width: 100% !important; max-width: 100%; }
.dpc-stats tr { display: block !important; margin: 0 0 .3em; }
.dpc-stats th, .dpc-stats td { display: block !important; width: auto !important; padding: 0 !important; text-align: left !important; overflow-wrap: anywhere; word-break: normal; white-space: normal; }
.dpc-stats th { opacity: .65; font-weight: 600; }
.dpc-stats tr.user-email-address { display: none !important; }
.dpc-stats-inner, .dpc-stats-inner > div, .dpc-stats #danbooru-grass-wrapper { max-width: 100% !important; width: 100% !important; overflow: visible !important; }
.dpc-stats th { line-height: 1.25; }
.dpc-reveal { cursor: pointer; border: 1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius: 5px; padding: 0 8px; background: color-mix(in srgb, currentColor 8%, transparent); color: inherit; font: inherit; }
.dpc-reveal:hover { background: color-mix(in srgb, currentColor 16%, transparent); }
.dpc-flags-hidden { opacity: .55; font-style: italic; }

.dpc-section-title { margin: 0 0 8px; font-size: 1.1em; }
/* Highlights: under the bio, beside the statistics, when they fit in the free space there (card size adapts to the space and the count);
   otherwise below the banners in one row of up to 4, centred. */
.dpc-highlights { display: grid; gap: 14px; align-items: stretch; box-sizing: border-box; }
.dpc-highlights.dpc-hl-in { margin-top: 14px; grid-template-columns: repeat(var(--hl-c, 1), var(--hl-w, 240px)); justify-content: start; }
.dpc-highlights.dpc-hl-out { grid-template-columns: repeat(var(--hl-c, 3), minmax(0, 1fr)); max-width: calc(var(--hl-c, 3) * 380px + (var(--hl-c, 3) - 1) * 14px); margin: 0 auto; }
.dpc-hl-below { box-sizing: border-box; padding: 0 20px; margin: 0 20% 18px; } /* under the profile (the middle 3/5), like the bio and statistics */
.dpc-hl-below:empty { display: none; }
.dpc-hl-pending .dpc-highlights { visibility: hidden; }
.dpc-hl { display: flex; flex-direction: column; overflow: hidden; border: 1px solid var(--dpc-line); background: var(--dpc-panel); border-radius: 10px; min-width: 0; }
.dpc-hl-media { display: flex; flex: 1 1 auto; align-items: center; justify-content: center; min-height: 120px; background: rgba(0,0,0,.18); }
.dpc-hl-media .dpc-media { max-width: 100%; }
.dpc-hl .dpc-media { display: block; width: 100%; }
.dpc-hl .dpc-media-link { display: block; }
.dpc-hl .dpc-media img, .dpc-hl .dpc-media video { width: 100%; height: auto; max-height: 440px; }
.dpc-hl .dpc-media img { aspect-ratio: var(--ar, auto); }
.dpc-hl-media.dpc-g-off { aspect-ratio: var(--ar, auto); max-height: 440px; }
.dpc-hl-text { padding: 8px 10px; font-size: .95em; overflow-wrap: anywhere; }
.dpc-hl-text p { margin: 0; }
.dpc-hl-missing { opacity: .6; padding: 24px 10px; text-align: center; }

.dpc-media { position: relative; display: inline-block; max-width: 100%; line-height: 0; }
.dpc-media-link { display: inline-block; max-width: 100%; }
.dpc-media img, .dpc-media video { display: block; max-width: 100%; max-height: 720px; width: auto; height: auto; object-fit: contain; border-radius: 4px; }
.dpc-bio .dtext-media-embed { margin: 8px 0; }
/* Per-embed layout chosen by the owner (center / right / full / half); the default is Danbooru's own: natural size, on the left. */
.dpc-bio article.dpc-emb-center { text-align: center; }
.dpc-bio article.dpc-emb-right { text-align: right; }
.dpc-bio article.dpc-emb-full .media-embed-image, .dpc-bio article.dpc-emb-half .media-embed-image { display: block; }
.dpc-bio article.dpc-emb-full .media-embed-image > a, .dpc-bio article.dpc-emb-half .media-embed-image > a,
.dpc-bio article.dpc-emb-full .dpc-media, .dpc-bio article.dpc-emb-half .dpc-media,
.dpc-bio article.dpc-emb-full .dpc-media-link, .dpc-bio article.dpc-emb-half .dpc-media-link { display: block; width: 100%; max-width: 100%; }
.dpc-bio article.dpc-emb-full .media-embed-image img, .dpc-bio article.dpc-emb-full .media-embed-image video,
.dpc-bio article.dpc-emb-half .media-embed-image img, .dpc-bio article.dpc-emb-half .media-embed-image video { width: 100% !important; max-width: 100% !important; max-height: none !important; height: auto !important; }
.dpc-bio article.dpc-emb-half { display: inline-block; vertical-align: top; box-sizing: border-box; width: calc(50% - 6px); margin-right: 8px; }
.dpc-bio article.dpc-emb-half + article.dpc-emb-half { margin-right: 0; }
.dpc-bio media-gallery article.dpc-emb-half { display: block; width: 100%; margin-right: 0; }
.dpc-bio media-gallery article.dpc-emb-full { grid-column: 1 / -1; }
.dpc-mute { position: absolute; right: 6px; bottom: 6px; z-index: 2; border: 0; border-radius: 6px; padding: 3px 7px; font-size: 14px; line-height: 1.2; cursor: pointer; background: rgba(0,0,0,.65); color: #fff; }

.dpc-calendar #danbooru-grass-wrapper { display: block !important; width: 100% !important; max-width: 100% !important; }
.dpc-calendar #danbooru-grass-wrapper:empty { display: none !important; }
.dpc-calendar #danbooru-grass-container, .dpc-calendar #danbooru-grass-column { width: 100% !important; max-width: 100% !important; transform: none !important; margin-left: 0 !important; flex: 1 1 100% !important; }
.dpc-hide-calendar .dpc-calendar { display: none !important; }

.dpc-audio-prompt { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0 0 12px; padding: 8px 12px; border: 1px solid var(--dpc-line); border-radius: 8px; background: var(--dpc-panel); }
.dpc-audio-prompt span { flex: 1 1 220px; }

.dpc-btn { cursor: pointer; border: 1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius: 6px; padding: 4px 10px; background: color-mix(in srgb, currentColor 8%, transparent); color: inherit; font: inherit; }
.dpc-btn:hover { background: color-mix(in srgb, currentColor 16%, transparent); }
.dpc-btn:disabled { opacity: .5; cursor: default; }
.dpc-btn.dpc-primary { background: #4a7bd0; border-color: #4a7bd0; color: #fff; }

#dpc-bgm { position: fixed; right: 16px; bottom: 16px; z-index: 99990; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; max-width: min(420px, calc(100vw - 32px));
  padding: 10px 12px; border-radius: 10px; border: 1px solid color-mix(in srgb, var(--dpc-fg) 28%, transparent); background: var(--dpc-bg); color: var(--dpc-fg); box-shadow: 0 6px 20px rgba(0,0,0,.45); font-size: 14px; }
#dpc-bgm .dpc-bgm-msg { flex: 1 1 100%; }
/* In the navigation bar it is one compact line in the same colours as the other buttons. */
#dpc-bgm.dpc-bgm-nav { position: static; display: inline-flex; flex-wrap: nowrap; gap: 6px; max-width: none; padding: 0 8px; border: 0; border-radius: 0; background: none; box-shadow: none; color: inherit; font-size: inherit; }
#dpc-bgm.dpc-bgm-nav .dpc-bgm-msg { flex: 0 0 auto; white-space: nowrap; }
#dpc-bgm.dpc-bgm-nav .dpc-btn { padding: 0 8px; white-space: nowrap; }
#dpc-bgm.dpc-bgm-nav .dpc-bgm-vol { width: 70px; }
#dpc-bgm .dpc-bgm-vol { width: 90px; }
#dpc-bgm[data-state="ask"] .dpc-bgm-pause, #dpc-bgm[data-state="ask"] .dpc-bgm-vol,
#dpc-bgm[data-state="blocked"] .dpc-bgm-pause, #dpc-bgm[data-state="blocked"] .dpc-bgm-vol,
#dpc-bgm[data-state="playing"] .dpc-bgm-play, #dpc-bgm[data-state="paused"] .dpc-bgm-pause, #dpc-bgm[data-state=""] .dpc-bgm-pause { display: none; }
#dpc-bgm[data-state="blocked"] .dpc-bgm-play { display: none; }

.dpc-overlay { position: fixed; inset: 0; z-index: 99995; background: rgba(0,0,0,.6); display: flex; align-items: flex-start; justify-content: center; padding: 4vh 12px; overflow: auto; }
.dpc-overlay-top { z-index: 99996; }
.dpc-popup { width: min(520px, 100%) !important; }
.dpc-modal { box-sizing: border-box; width: min(760px, 100%); background: var(--dpc-bg); color: var(--dpc-fg); border-radius: 12px; border: 1px solid color-mix(in srgb, var(--dpc-fg) 25%, transparent);
  box-shadow: 0 12px 40px rgba(0,0,0,.55); --dpc-line: color-mix(in srgb, var(--dpc-fg) 22%, transparent); --dpc-panel: color-mix(in srgb, var(--dpc-fg) 6%, transparent); }
.dpc-modal-head { display: flex; align-items: center; gap: 10px; padding: 14px 18px; border-bottom: 1px solid var(--dpc-line); }
.dpc-modal-head h2 { margin: 0; flex: 1; font-size: 1.25em; }
.dpc-modal-body { padding: 16px 18px 20px; }
.dpc-modal-body p { margin: 0 0 10px; }
.dpc-field { margin: 0 0 14px; }
.dpc-field > label, .dpc-label { display: block; font-weight: 600; margin-bottom: 4px; }
.dpc-hint { font-size: .85em; opacity: .7; margin-top: 3px; }
.dpc-modal input[type=text], .dpc-modal input[type=number], .dpc-modal textarea { box-sizing: border-box; width: 100%; padding: 7px 9px; border-radius: 6px; font: inherit;
  border: 1px solid color-mix(in srgb, var(--dpc-fg) 30%, transparent); background: color-mix(in srgb, var(--dpc-fg) 7%, var(--dpc-bg)); color: var(--dpc-fg); }
.dpc-modal textarea { min-height: 150px; resize: vertical; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 13px; }
.dpc-modal input:disabled, .dpc-modal textarea:disabled { opacity: .5; }
.dpc-embed-row { display: flex; align-items: center; gap: 10px; margin: 0 0 6px; }
.dpc-embed-row span { flex: 0 0 70px; }
.dpc-select { max-width: 100%; padding: 6px 8px; border-radius: 6px; font: inherit; border: 1px solid color-mix(in srgb, var(--dpc-fg) 30%, transparent); background: color-mix(in srgb, var(--dpc-fg) 7%, var(--dpc-bg)); color: var(--dpc-fg); }
.dpc-hl-edit { display: grid; grid-template-columns: 110px minmax(0, 1fr); gap: 8px; margin-bottom: 8px; }
.dpc-hl-edit textarea { min-height: 38px; }
.dpc-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 16px; }
.dpc-status { margin-top: 10px; min-height: 1.3em; white-space: pre-wrap; }
.dpc-status.dpc-ok { color: #3fb950; } .dpc-status.dpc-bad { color: #f85149; } .dpc-status.dpc-warn { color: #d29922; }
.dpc-badge { display: inline-block; padding: 1px 8px; border-radius: 99px; font-size: .85em; border: 1px solid var(--dpc-line); background: var(--dpc-panel); }
.dpc-preview { margin-top: 8px; padding: 12px; border: 1px solid var(--dpc-line); border-radius: 8px; background: var(--dpc-panel); overflow-wrap: anywhere; max-height: 420px; overflow: auto; }
.dpc-radio { display: block; margin: 4px 0; cursor: pointer; }
.dpc-radio input { margin-right: 8px; }
.dpc-group { padding: 12px 14px; border: 1px solid var(--dpc-line); border-radius: 8px; margin-bottom: 14px; background: var(--dpc-panel); }

/* The gap under the bio, filled with the recent uploads / favorites (moved here from the bottom of the page): 6 in a row, small enough to fit. */
.dpc-fill { margin-top: 14px; display: flow-root; min-width: 0; }
.dpc-fill .recent-posts { margin: 0; }
.dpc-fill.dpc-fill-both .recent-posts + .recent-posts { margin-top: 10px; }
.dpc-fill .recent-posts-header { margin: 0 0 4px; font-size: 1em; }
.dpc-tabbed .recent-posts-header { display: none; } /* the switch above already says which one it is */
.dpc-fill .posts-container { display: grid !important; grid-template-columns: repeat(6, minmax(0, 1fr)) !important; gap: var(--dpc-cgap, 6px) !important; overflow: visible !important; white-space: normal !important; }
.dpc-fill .post-preview { width: 100% !important; min-width: 0; }
.dpc-fill .post-preview-container { height: var(--dpc-cell, 100px) !important; width: 100%; display: flex !important; align-items: center !important; justify-content: center !important; }
.dpc-fill .post-preview-image { max-width: 100% !important; max-height: var(--dpc-cell, 100px) !important; width: auto; height: auto; }
.dpc-fill .post-preview-score { margin-top: 2px !important; font-size: .8em; }
.dpc-tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 6px; }
.dpc-tabs .dpc-btn { padding: 1px 10px; }
.dpc-tabs .dpc-btn.dpc-on { background: #4a7bd0; border-color: #4a7bd0; color: #fff; }
.dpc-tabs a { margin-left: auto; font-size: .9em; }
.dpc-tab-off { display: none !important; }
.dpc-fav-private { opacity: .7; font-style: italic; }
.dpc-fav-private p { margin: 0; min-height: calc(var(--dpc-cell, 100px) + 22px); }

@media (max-width: 900px) { .dpc-root { display: block !important; width: auto !important; margin-left: 0 !important; } .dpc-stage { display: block !important; } .dpc-banner { display: none !important; } .dpc-root .dpc-main, .dpc-root .dpc-calendar, .dpc-hl-below { padding: 0 !important; } .dpc-hl-below { margin-left: 0 !important; margin-right: 0 !important; } }
@media (max-width: 800px) { .dpc-row, .dpc-stats-left .dpc-row { grid-template-columns: 1fr; } .dpc-stats-left .dpc-row > .dpc-stats { order: 0; } .dpc-highlights.dpc-hl-out { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; max-width: none; } .dpc-header { flex-direction: column; align-items: flex-start; } .dpc-name { font-size: 38px !important; } }
@media (max-width: 480px) { .dpc-highlights.dpc-hl-out { grid-template-columns: minmax(0, 1fr) !important; } }

/* Square edges (setting "Rounded corners" off) */
.dpc-square #dpc-root, .dpc-square #dpc-root *, .dpc-square .dpc-modal, .dpc-square .dpc-modal *, .dpc-square #dpc-bgm, .dpc-square #dpc-bgm *, .dpc-square .dpc-audio-prompt { border-radius: 0 !important; }

/* Recent uploads and favorites on a customized profile: 6 equal columns, every thumbnail centred in an equal cell, so both rows line up. */
@media (min-width: 1000px) {
  .dpc-customized .recent-posts .posts-container { grid-template-columns: repeat(6, minmax(0, 1fr)) !important; }
}
.dpc-customized .recent-posts .post-preview-container { place-items: center !important; justify-content: center !important; }
.dpc-customized .recent-posts .post-preview { width: 100% !important; min-width: 0; } /* Danbooru gives thumbnails a fixed width, which sticks out of narrow columns */

/* Blacklist and rating guard (1.5.0) */
.dpc-g { position: relative; }
.dpc-g-wait { visibility: hidden; }
.dpc-g-off > :not(.dpc-g-cover) { visibility: hidden !important; }
.dpc-g-blur { overflow: hidden; }
.dpc-g-blur img, .dpc-g-blur video, .dpc-g-blur picture { filter: blur(24px); }
.dpc-g-cover { position: absolute; inset: 0; z-index: 4; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 8px; text-align: center; overflow: hidden; border-radius: inherit; background: #1b1c20; color: #d8d8dc; font: 12px/1.3 sans-serif; visibility: visible; }
.dpc-g-title { font-weight: 700; }
.dpc-g-rule { max-width: 100%; max-height: 3.9em; overflow: hidden; overflow-wrap: anywhere; opacity: .7; }
.dpc-g-cover .dpc-btn { padding: 2px 8px; font-size: 12px; background: #3a3d46; color: #fff; border-color: #5a5e6a; }
.dpc-g-veil { position: absolute; inset: 0; z-index: 4; box-sizing: border-box; display: flex; align-items: center; justify-content: center; text-align: center; padding: 6px; cursor: pointer; border-radius: inherit; background: rgba(0,0,0,.18); color: #fff; font: 600 13px/1.3 sans-serif; text-shadow: 0 1px 3px #000, 0 0 8px #000; }
.dpc-g-toggle { position: absolute; top: 6px; right: 6px; z-index: 5; opacity: 0; transition: opacity .15s; cursor: pointer; border: 0; border-radius: 6px; padding: 3px 8px; background: rgba(0,0,0,.72); color: #fff; font: 12px sans-serif; }
.dpc-g:hover > .dpc-g-toggle, .dpc-g-toggle:focus { opacity: 1; }
@media (hover: none) { .dpc-g-toggle { opacity: .85; } }
/* With the script's own blacklist on, Danbooru's own hiding of thumbnails on a customized profile is not used (the script covers them itself). */
.dpc-own-bl.dpc-customized .post-preview.blacklisted-active, .dpc-own-bl.dpc-customized .post-preview.blacklisted { display: inline-block !important; }
.dpc-customized .post-preview.dpc-g-shown.blacklisted-blurred .post-preview-image { filter: none !important; }
.dpc-blbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 14px 0 0; padding: 6px 10px; border: 1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius: 8px; background: color-mix(in srgb, currentColor 6%, transparent); font-size: .9em; }
.dpc-blbar-status { flex: 1 1 200px; }
.dpc-blbar .dpc-btn { padding: 1px 8px; }
.dpc-blbar-native:empty { display: none; }
.dpc-blbar .dpc-native-bl { width: auto !important; margin: 0 !important; }
.dpc-square .dpc-blbar, .dpc-square .dpc-blbar *, .dpc-square .dpc-g-cover, .dpc-square .dpc-g-cover *, .dpc-square .dpc-g-veil, .dpc-square .dpc-g-toggle { border-radius: 0 !important; }
#dpc-bgm[data-state="warn"] .dpc-bgm-pause, #dpc-bgm[data-state="warn"] .dpc-bgm-vol, #dpc-bgm[data-state="check"] .dpc-bgm-pause, #dpc-bgm[data-state="check"] .dpc-bgm-vol, #dpc-bgm[data-state="check"] .dpc-bgm-play { display: none; }

/* Medals and badges (1.6.0) */
.dpc-badges { margin: 0 0 12px; }
.dpc-badges[hidden] { display: none; }
.dpc-bt { margin: 0 0 6px; font-size: 1.15em; font-weight: 700; }
.dpc-bn { font-weight: 400; opacity: .7; }
.dpc-bsec + .dpc-bsec { margin-top: 10px; }
.dpc-medals, .dpc-fbs { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.dpc-fbs { gap: 4px; }
.dpc-medal { position: relative; display: inline-block; width: 38px; height: 38px; outline-offset: 2px; cursor: default; }
.dpc-medal-face { position: relative; display: block; width: 100%; height: 100%; }
.dpc-medal-face img { display: block; width: 100%; height: 100%; object-fit: contain; }
.dpc-lv2 img { filter: grayscale(1) brightness(1.18) contrast(.95); }
.dpc-lv3 img { filter: sepia(1) saturate(3.2) hue-rotate(-6deg) brightness(1.08); }
.dpc-lv4 img { filter: sepia(1) saturate(4) hue-rotate(238deg); }
.dpc-shine::after { content: ''; position: absolute; inset: 0; pointer-events: none; background: linear-gradient(135deg, transparent 44%, rgba(255,255,255,.95) 50%, transparent 56%) 15% 15% / 300% 300% no-repeat; opacity: .5; animation: dpc-shine 3s linear infinite; }
.dpc-shine:not(.dpc-shine-masked) { overflow: hidden; border-radius: 22%; }
.dpc-shine-masked::after { opacity: 1; -webkit-mask-image: var(--dpc-mask); mask-image: var(--dpc-mask); -webkit-mask-size: contain; mask-size: contain; -webkit-mask-repeat: no-repeat; mask-repeat: no-repeat; -webkit-mask-position: center; mask-position: center; }
/* the band starts just outside the bottom right corner and leaves just outside the top left one (15% -> 85% of a 300% sized gradient): about 0.4 s on the icon, once per 3 s (2.1.0: it was twice per cycle, which looked odd) */
@keyframes dpc-shine { 0% { background-position: 15% 15%; } 13% { background-position: 85% 85%; } 13.1% { background-position: 15% 15%; } 100% { background-position: 15% 15%; } }
@media (prefers-reduced-motion: reduce) { .dpc-shine::after { animation: none; opacity: 0; } }
.dpc-tip { display: none; position: absolute; left: 50%; bottom: calc(100% + 6px); z-index: 30; box-sizing: border-box; width: max-content; max-width: min(240px, 80vw); padding: 5px 9px; border-radius: 7px; background: #15161a; color: #f1f1f4; border: 1px solid #3c3f49; font: 12px/1.35 sans-serif; text-align: center; pointer-events: none; transform: translateX(calc(-50% + var(--dx, 0px))); }
.dpc-tip strong { display: block; font-size: 13px; }
.dpc-tip span { display: block; opacity: .85; }
.dpc-tip .dpc-flavor { font-style: italic; opacity: .7; margin-top: 4px; }
.dpc-tip .dpc-contrib { opacity: .75; }
.dpc-prog-row { padding: 8px 0; border-top: 1px solid color-mix(in srgb, currentColor 16%, transparent); }
.dpc-prog-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dpc-prog-head .dpc-tb-icon { width: 28px; height: 28px; }
.dpc-prog-result { opacity: .8; font-size: .9em; }
.dpc-prog-bar { height: 7px; margin: 5px 0; border-radius: 4px; background: color-mix(in srgb, currentColor 16%, transparent); overflow: hidden; }
.dpc-prog-bar span { display: block; height: 100%; background: color-mix(in srgb, #48c774 80%, currentColor); }
.dpc-tip-open > .dpc-tip { display: block; }
.dpc-fb-item { position: relative; display: inline-block; width: 28px; height: 28px; border-radius: 50%; }
.dpc-fb-pic { display: block; width: 100%; height: 100%; border-radius: 50%; overflow: hidden; background: color-mix(in srgb, currentColor 12%, transparent); }
.dpc-fb-pic img { display: block; width: 100%; height: 100%; object-fit: cover; }
.dpc-fb-pic .dpc-g-cover { padding: 0; gap: 0; border-radius: 50%; }
.dpc-fb-pic .dpc-g-cover::before { content: '🚫'; font-size: 12px; }
.dpc-fb-pic .dpc-g-title, .dpc-fb-pic .dpc-g-rule, .dpc-fb-pic .dpc-g-veil span { display: none; }
.dpc-fb-pic .dpc-g-cover .dpc-btn { position: absolute; inset: 0; width: 100%; height: 100%; padding: 0; border: 0; border-radius: 50%; font-size: 0; background: transparent; cursor: pointer; }
.dpc-fb-pic .dpc-g-veil { padding: 0; border-radius: 50%; }
.dpc-fb-more { height: 28px; padding: 0 9px; }
.dpc-bnote { margin-top: 8px; font-size: .9em; opacity: .8; }
.dpc-badges .dpc-status { margin-top: 6px; min-height: 0; font-size: .9em; }
.dpc-badges .dpc-status:empty { display: none; }
.dpc-badges .dpc-bbar { margin-top: 6px; }
.dpc-badges .dpc-actions { margin-top: 8px; }
.dpc-bnote .dpc-reveal { padding: 0 6px; }
.dpc-square .dpc-medal-face, .dpc-square .dpc-tip, .dpc-square .dpc-fb-item, .dpc-square .dpc-fb-pic { border-radius: 0 !important; }

/* The group button in the navigation bar and the strip of buttons that rolls out of it (2.2.0) */
.dpc-limit-note { position: fixed; left: 12px; right: 12px; bottom: 12px; max-width: 480px; margin: 0 auto; z-index: 100000; padding: 10px 14px; border: 1px solid #e3a02f; border-radius: 6px; background: var(--dpc-bg); color: var(--dpc-fg); box-shadow: 0 4px 16px rgba(0,0,0,.35); cursor: pointer; }
.dpc-nav-group { cursor: pointer; user-select: none; }
.dpc-nav-group::after { content: ' \u25BE'; font-size: .8em; opacity: .7; }
.dpc-nav-group[aria-expanded="true"]::after { content: ' \u25B4'; }
/* the script's own row, under Danbooru's navigation bar */
.dpc-nav-fly { flex-wrap: wrap; align-items: center; background: rgba(199,151,222,.08); border-top: 1px solid rgba(199,151,222,.45); border-bottom: 1px solid rgba(199,151,222,.45); }
.dpc-nav-fly:not(.dpc-open) { display: none !important; }
.dpc-nav-fly.dpc-open { display: flex; animation: dpc-navdrop .2s ease; }
@keyframes dpc-navdrop { from { opacity: 0; transform: translateY(-6px); } }
@media (prefers-reduced-motion: reduce) { .dpc-nav-fly.dpc-open { animation: none; } }

/* The version button in the navigation bar and its little window (2.2.1) */
.dpc-nav-version { font-size: .85em; opacity: .75; white-space: nowrap; cursor: pointer; }
.dpc-nav-version.dpc-ver-old { opacity: 1; color: #e3a02f !important; font-weight: bold; }
.dpc-ver-pop { position: absolute; z-index: 99996; box-sizing: border-box; padding: 12px 14px; border-radius: 10px; font-size: 14px; line-height: 1.4; background: var(--dpc-bg); color: var(--dpc-fg);
  border: 1px solid color-mix(in srgb, var(--dpc-fg) 28%, transparent); box-shadow: 0 8px 26px rgba(0,0,0,.5); }
.dpc-ver-title { font-weight: bold; margin-bottom: 6px; }
.dpc-ver-row { display: flex; justify-content: space-between; gap: 12px; padding: 2px 0; }
.dpc-ver-note { margin-top: 6px; }
.dpc-ver-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.dpc-ver-actions .dpc-btn { text-decoration: none; display: inline-block; }
.dpc-ver-small { margin-top: 6px; font-size: .85em; opacity: .75; }

/* Tag badges, the editor part and the Badge Requests window (1.7.0) */
.dpc-tsec .dpc-medals { gap: 10px; }
.dpc-tier-top3 .dpc-medal-face img { filter: drop-shadow(0 0 1px #f4f6fa) drop-shadow(0 0 3px #cfd5df) drop-shadow(0 0 6px rgba(190,198,212,.95)); }
.dpc-tier-top1 .dpc-medal-face img { filter: drop-shadow(0 0 1px #fff2b0) drop-shadow(0 0 3px #ffd34d) drop-shadow(0 0 7px rgba(255,190,30,.95)); }
.dpc-honorary .dpc-medal-face { box-shadow: 0 0 0 2px rgba(255,205,90,.85), 0 0 10px rgba(255,190,30,.55); }
/* over a third of a tag AND the normal requirement (2.3.0): a normal badge in its normal section, with a purple glow instead of the gold one */
.dpc-overthird .dpc-medal-face { box-shadow: 0 0 0 2px rgba(190,120,255,.9), 0 0 10px rgba(160,80,240,.65); }
.dpc-tier-top5pct .dpc-medal-face img { filter: grayscale(1) brightness(1.15) contrast(.95); }
/* the birthday party hat (2.2.0): on the top right corner of the picture, turned to the right; the numbers come from CONFIG.HAT */
.dpc-hatbox { position: relative; display: inline-block; flex: none; line-height: 0; vertical-align: middle; }
.dpc-hat { position: absolute; z-index: 4; left: ${CONFIG.HAT.X}%; top: ${CONFIG.HAT.Y}%; width: ${CONFIG.HAT.SIZE}%; height: auto; max-width: none; transform-origin: 50% calc(100% - var(--dpc-brim, 13%)); transform: translate(-50%, calc(var(--dpc-brim, 13%) - 100%)) rotate(${CONFIG.HAT.ANGLE}deg); pointer-events: none; user-select: none; -webkit-user-drag: none; }
.dpc-hat-small { width: ${CONFIG.HAT.SMALL_SIZE}%; }
.dpc-hat-round { left: ${CONFIG.HAT.ROUND_X}%; top: ${CONFIG.HAT.ROUND_Y}%; transform: translate(-50%, calc(var(--dpc-brim, 13%) - 100%)) rotate(${CONFIG.HAT.ROUND_ANGLE}deg); }
.dpc-square .dpc-fb-item .dpc-hat-round { left: ${CONFIG.HAT.X}%; top: ${CONFIG.HAT.Y}%; transform: translate(-50%, calc(var(--dpc-brim, 13%) - 100%)) rotate(${CONFIG.HAT.ANGLE}deg); }
.dpc-tip-hatbox { grid-area: avatar; align-self: center; width: 32px; height: 32px; }
.dpc-tip-hatbox > img.dpc-tip-pfp { grid-area: auto; width: 100%; height: 100%; }
.dpc-tsec-honorary .dpc-bt { color: #e8b84a; }
.dpc-tb-row, .dpc-bur-row, .dpc-ord-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 7px 0; border-top: 1px solid color-mix(in srgb, currentColor 14%, transparent); }
.dpc-tb-list > .dpc-tb-head + .dpc-tb-row, .dpc-bur-list > .dpc-bur-item:first-child > .dpc-bur-row, .dpc-bur-list > .dpc-medal-item:first-child > .dpc-bur-row { border-top: 0; }
.dpc-tb-icon { display: inline-block; width: 36px; height: 36px; object-fit: contain; flex: 0 0 auto; }
.dpc-tb-none { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; border: 1px dashed color-mix(in srgb, currentColor 40%, transparent); border-radius: 8px; opacity: .65; font-weight: 700; }
.dpc-tb-main { flex: 1 1 220px; min-width: 0; }
.dpc-tb-act { flex: 0 0 auto; display: flex; gap: 6px; flex-wrap: wrap; }
.dpc-tb-off .dpc-tb-icon { opacity: .45; filter: grayscale(1); }
.dpc-tb-head { margin: 12px 0 2px; font-weight: 700; opacity: 1; }
.dpc-tb-form { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 6px 0 0; }
.dpc-tb-form input { flex: 1 1 200px; min-width: 0; width: auto !important; }
.dpc-tb-preview:empty { display: none; }
.dpc-tb .dpc-actions { margin-top: 8px; }
.dpc-tabs { margin: 10px 0; }
.dpc-btn.dpc-on { background: #4a7bd0; border-color: #4a7bd0; color: #fff; }
.dpc-bur-search { margin: 0 0 6px; }
.dpc-modal input[type=search] { box-sizing: border-box; width: 100%; padding: 7px 9px; border-radius: 6px; font: inherit; border: 1px solid color-mix(in srgb, var(--dpc-fg) 30%, transparent); background: color-mix(in srgb, var(--dpc-fg) 7%, var(--dpc-bg)); color: var(--dpc-fg); }
.dpc-bur-side { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }
.dpc-bur-row > .dpc-bur-side { flex: 1 1 200px; }
.dpc-bur-form { padding: 0 0 8px 46px; }
.dpc-bur-form[hidden] { display: none; }
.dpc-bur-card { margin: 0 0 10px; padding: 10px 12px; border: 1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius: 10px; background: color-mix(in srgb, currentColor 5%, transparent); }
.dpc-bur-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; margin: 0 0 6px; }
.dpc-bur-state { margin-left: auto; font-size: .85em; opacity: .85; }
.dpc-bur-change { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 0 0 4px; }
.dpc-bur-arrow { font-size: 1.4em; opacity: .7; }
.dpc-bur-votes { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0 0; }
.dpc-bur-count { padding: 2px 8px; border-radius: 99px; border: 1px solid color-mix(in srgb, currentColor 22%, transparent); font-size: .9em; }
.dpc-bur-votes .dpc-on { background: #4a7bd0; border-color: #4a7bd0; color: #fff; }
.dpc-bur-votes .dpc-vote-down.dpc-on { background: #c24848; border-color: #c24848; }
.dpc-bur-votes .dpc-vote-meh.dpc-on { background: #7a7f8c; border-color: #7a7f8c; }
.dpc-bur-h { margin: 16px 0 6px; font-size: 1em; }
.dpc-vote-icon { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; }
.dpc-vote-img { width: 22px; height: 22px; object-fit: contain; flex: none; }
.dpc-bur-count { display: inline-flex; align-items: center; gap: 5px; }
.dpc-bur-count .dpc-vote-img { width: 18px; height: 18px; }
.dpc-bur-voters { margin-left: auto; }
.dpc-voters-h { display: flex; align-items: center; gap: 4px; }
.dpc-voters-h .dpc-vote-img { width: 20px; height: 20px; }
.dpc-voters-list { margin: 0 0 8px; padding: 0 0 0 20px; columns: 2 180px; }
.dpc-medal-icons { display: inline-flex; gap: 3px; flex: none; }
.dpc-medal-icons .dpc-tb-icon { width: 28px; height: 28px; }
.dpc-medal-holders { margin: 4px 0 8px 12px; }
.dpc-medal-holders h4 { margin: 8px 0 2px; font-size: 0.95em; }
.dpc-bur-tie { border-color: #d29922; }
.dpc-sug-changes > div { margin: 0 0 3px; overflow-wrap: anywhere; }
.dpc-sug-text { white-space: pre-wrap; overflow-wrap: anywhere; }
details.dpc-sug-text { display: inline-block; vertical-align: top; max-width: 100%; }
details.dpc-sug-text > summary { cursor: pointer; }
.dpc-sug-card.dpc-focus { outline: 2px solid #4a7bd0; }
.dpc-sug-preview { border: 2px dashed #4a7bd0; border-radius: 10px; padding: 8px 12px; margin: 0 0 12px; }
.dpc-sug-preview .dpc-actions { margin-top: 6px; }
.dpc-sug-preview a.dpc-btn, .dpc-sug-card a.dpc-btn { display: inline-block; text-decoration: none; color: inherit; }
.dpc-square .dpc-sug-preview { border-radius: 0; }
.dpc-modal textarea.dpc-sug-reason { min-height: 60px; }
.dpc-square .dpc-bur-card, .dpc-square .dpc-bur-count, .dpc-square .dpc-tb-none { border-radius: 0 !important; }

/* Asset page: tag and history buttons, and the windows they open */
#dpc-asset-bar { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 8px; margin: 0 0 10px; }
#dpc-asset-bar .dpc-asset-status { margin-right: auto; font-size: .9em; opacity: .85; }
.dpc-rating-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 6px; }
.dpc-rating-grid .dpc-radio { margin: 0; padding: 6px 8px; border: 1px solid var(--dpc-line); border-radius: 8px; }
.dpc-suggest { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.dpc-suggest .dpc-btn { padding: 1px 8px; font-size: .9em; }
.dpc-asset-thumb { display: block; max-width: 100%; max-height: 180px; margin: 0 0 10px; border-radius: 6px; }
.dpc-hist { border: 1px solid var(--dpc-line); border-radius: 8px; padding: 8px 10px; margin: 0 0 10px; background: var(--dpc-panel); }
.dpc-hist-head { font-size: .9em; opacity: .85; margin-bottom: 4px; }
.dpc-hist-tags { overflow-wrap: anywhere; font-size: .95em; }
.dpc-tag-add { color: #3fb950; }
.dpc-tag-del { color: #f85149; text-decoration: line-through; }
.dpc-pic-note { margin-top: 4px; min-height: 0; }
.dpc-pic-note:empty { display: none; }
.dpc-square #dpc-asset-bar, .dpc-square .dpc-rating-grid *, .dpc-square .dpc-hist { border-radius: 0 !important; }
/* Names (1.9.0): the level gradient, and the pictures and text around names. A custom name style is drawn from rules the script writes
   into its own style element (dpc-name-rules), only for the people who chose one. */
a.dpc-nm.dpc-lv-member, a.dpc-nm.dpc-lv-gold, a.dpc-nm.dpc-lv-platinum, a.dpc-nm.dpc-lv-builder, a.dpc-nm.dpc-lv-contributor, a.dpc-nm.dpc-lv-approver, a.dpc-nm.dpc-lv-moderator, a.dpc-nm.dpc-lv-admin, a.dpc-nm.dpc-lv-owner {
  -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent; text-shadow: none !important; }
/* The rank gradient (opt-in). "Short": the first fifth in the start colour. "Long": a blend over the whole name. A light start colour is
   the rank colour with some white mixed in. The colours are Danbooru's own, read from the page into --dpc-c-* (RankColors); these are fallbacks. */
:root { --dpc-c-member: #0075f8; --dpc-c-gold: #e6b400; --dpc-c-platinum: #8d96a0; --dpc-c-builder: #a259f0; --dpc-c-contributor: #a259f0; --dpc-c-approver: #a259f0; --dpc-c-moderator: #1f9d55; --dpc-c-admin: #e02424; --dpc-c-owner: #e02424; }
a.dpc-nm.dpc-lv-member { background-image: linear-gradient(90deg, color-mix(in srgb, var(--dpc-c-member) 65%, #fff) 10%, var(--dpc-c-member) 30%); }
a.dpc-nm.dpc-lv-gold { background-image: linear-gradient(90deg, var(--dpc-c-member) 12%, var(--dpc-c-gold) 88%); }
a.dpc-nm.dpc-lv-platinum { background-image: linear-gradient(90deg, color-mix(in srgb, var(--dpc-c-platinum) 65%, #fff) 10%, var(--dpc-c-platinum) 30%); }
a.dpc-nm.dpc-lv-builder { background-image: linear-gradient(90deg, var(--dpc-c-member) 10%, var(--dpc-c-builder) 30%); }
a.dpc-nm.dpc-lv-contributor { background-image: linear-gradient(90deg, color-mix(in srgb, var(--dpc-c-contributor) 65%, #fff) 10%, var(--dpc-c-contributor) 30%); }
a.dpc-nm.dpc-lv-approver { background-image: linear-gradient(90deg, var(--dpc-c-approver) 12%, var(--dpc-c-moderator) 88%); }
a.dpc-nm.dpc-lv-moderator { background-image: linear-gradient(90deg, color-mix(in srgb, var(--dpc-c-moderator) 65%, #fff) 10%, var(--dpc-c-moderator) 30%); }
a.dpc-nm.dpc-lv-admin { background-image: linear-gradient(90deg, color-mix(in srgb, var(--dpc-c-admin) 65%, #fff) 10%, var(--dpc-c-admin) 30%); }
a.dpc-nm.dpc-lv-owner { display: inline-block; background-image: linear-gradient(90deg, color-mix(in srgb, var(--dpc-c-owner) 65%, #fff) 10%, var(--dpc-c-owner) 30%); filter: drop-shadow(0 0 1px var(--dpc-c-owner)) drop-shadow(0 0 5px var(--dpc-c-owner)); }
.dpc-fpfp { display: inline-block; vertical-align: middle; margin-right: 6px; line-height: 0; }
.dpc-av { display: inline-flex; align-items: center; justify-content: center; flex: none; overflow: hidden; border-radius: 50%; font-weight: 700; line-height: 1; background: color-mix(in srgb, currentColor 14%, transparent); }
.dpc-av img { display: block; width: 100%; height: 100%; object-fit: cover; }
/* the hover card of a user (2.1.0): their profile picture instead of Danbooru's grey placeholder */
.user-tooltip img.dpc-tip-pfp { display: block; width: 32px; height: 32px; border-radius: 50%; object-fit: cover; grid-area: avatar; align-self: center; }
.user-tooltip img.dpc-tip-pfp.dpc-shape-rounded { border-radius: 22%; }
.user-tooltip img.dpc-tip-pfp.dpc-shape-square { border-radius: 0; }
.dpc-name-sample { font-size: 1.3em; text-decoration: none; }
.dpc-name-big { display: inline-block; margin: 6px 0; font-size: 2.4em; font-weight: 700; }
.dpc-presets { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 6px; margin: 4px 0 10px; }
.dpc-preset { display: flex; min-width: 0; flex-direction: column; align-items: center; justify-content: space-between; gap: 6px; min-height: 64px; padding: 10px 6px 6px; font: inherit; color: inherit; cursor: pointer; border: 1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius: 8px; background: color-mix(in srgb, currentColor 6%, transparent); }
.dpc-preset:hover { border-color: color-mix(in srgb, currentColor 55%, transparent); }
.dpc-square .dpc-preset { border-radius: 0; }
.dpc-pv { max-width: 100%; font-size: 1.05em; text-align: center; overflow-wrap: anywhere; }
.dpc-side { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 6px; }
.dpc-side .dpc-label { min-width: 110px; margin: 0; }
.dpc-side input[type="search"] { flex: 1; width: auto; min-width: 150px; }
.dpc-side select { width: auto; }
.dpc-guide { margin: 8px 0; padding: 8px 12px; border: 1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius: 8px; background: color-mix(in srgb, currentColor 6%, transparent); }
.dpc-guide pre { margin: 4px 0 6px; padding: 8px; overflow-x: auto; white-space: pre; font-size: 12px; border-radius: 6px; background: color-mix(in srgb, currentColor 8%, transparent); }
.dpc-guide .dpc-actions { margin-top: 0; }

:root img.dpc-emoji { display: inline-block; width: auto; height: var(--max-emoji-size, 24px); min-width: 12px; max-width: calc(var(--max-emoji-size, 24px) * 3); max-height: none; margin: 0; object-fit: contain; vertical-align: text-bottom; }
.dpc-emoji-grey { filter: grayscale(1); opacity: .7; }
.dpc-emo-bar { display: flex; justify-content: flex-end; margin-bottom: 4px; }
.dpc-emo-search { box-sizing: border-box; width: 100%; margin-bottom: 8px; padding: 5px 8px; font: inherit; border-radius: 6px; }
.dpc-emo-grid { display: flex; flex-wrap: wrap; gap: 2px; max-height: 150px; overflow-y: auto; margin-bottom: 4px; }
.dpc-emo-section { margin-bottom: 10px; }
.dpc-emo-pick { cursor: pointer; background: none; border: 1px solid transparent; border-radius: 6px; padding: 3px; min-width: 34px; min-height: 34px; color: inherit; font: inherit; line-height: 1; }
.dpc-emo-pick:hover, .dpc-emo-pick:focus-visible { border-color: currentColor; }
.dpc-emo-pick img.dpc-emoji { vertical-align: middle; }
.dpc-emo-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; }
.dpc-emo-head .dpc-status { flex: 1 1 100px; margin: 0; }
.dpc-emo-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 0; }
.dpc-modal .dpc-emo-row input[type=text], .dpc-popup .dpc-emo-row input[type=text] { flex: 1 1 130px; width: auto; min-width: 0; margin: 0; font: inherit; padding: 4px 8px; border-radius: 6px; }
.dpc-emo-row > span.dpc-emoji { display: inline-block; width: 24px; height: 24px; }

/* Friends, report and comments (1.9.0) */
.dpc-name-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; }
.dpc-social { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; transform: translateY(-8px); }
.dpc-social .dpc-btn { padding: 2px 9px; font-size: 13px; line-height: 1.4; white-space: nowrap; }
.dpc-social .dpc-btn.dpc-on { background: #4a7bd0; border-color: #4a7bd0; color: #fff; }
.dpc-social .dpc-like:disabled { opacity: 1; cursor: default; }
.dpc-social .dpc-status { margin-top: 0; min-height: 0; font-size: 12px; }
.dpc-social .dpc-status:empty { display: none; }
.dpc-friend { display: flex; align-items: center; gap: 10px; padding: 6px 0; border-top: 1px solid color-mix(in srgb, currentColor 18%, transparent); }
.dpc-friend-main { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.dpc-friend-act { display: flex; flex-wrap: wrap; gap: 6px; }
.dpc-comments { margin: 22px 0; }
.dpc-comments[hidden] { display: none; }
.dpc-comments > h2 { margin: 0 0 8px; }
.dpc-cm-form textarea { box-sizing: border-box; width: 100%; min-height: 72px; padding: 6px 8px; font: inherit; border-radius: 6px; }
.dpc-cm { display: flex; gap: 10px; padding: 10px 0; border-top: 1px solid color-mix(in srgb, currentColor 18%, transparent); }
.dpc-cm-main { flex: 1 1 auto; min-width: 0; }
.dpc-cm-head { margin-bottom: 3px; }
.dpc-cm-body { white-space: pre-wrap; overflow-wrap: anywhere; }
.dpc-cm-previewbox { margin: 8px 0; padding: 8px 10px; border: 1px dashed color-mix(in srgb, currentColor 35%, transparent); border-radius: 8px; }
.dpc-cm-dtext { white-space: normal; }
.dpc-cm-dtext > :first-child { margin-top: 0; }
.dpc-cm-dtext > :last-child { margin-bottom: 0; }
.dpc-cm-dtext p { margin: 0 0 .5em; }
.dpc-cm-dtext ul, .dpc-cm-dtext ol { margin: .3em 0 .5em 1.4em; padding: 0; }
.dpc-cm-dtext blockquote { margin: .4em 0; padding: 2px 10px; border-left: 3px solid color-mix(in srgb, currentColor 35%, transparent); }
.dpc-cm-dtext h1, .dpc-cm-dtext h2, .dpc-cm-dtext h3, .dpc-cm-dtext h4, .dpc-cm-dtext h5, .dpc-cm-dtext h6 { font-size: 1.1em; margin: .5em 0 .3em; }
.dpc-cm-dtext img, .dpc-cm-dtext video { max-width: 100%; height: auto; }
.dpc-cm-embed { margin: 6px 0; max-width: 360px; }
.dpc-cm-embed article.dtext-media-embed, .dpc-cm-embed .dpc-g { max-width: 100%; }
.dpc-cm-embed img, .dpc-cm-embed video { max-width: 100%; height: auto; max-height: 360px; object-fit: contain; }
.dpc-cm-head .dpc-reveal { padding: 0 6px; }
.dpc-cm-quote { margin: 6px 0; padding: 6px 10px; border-left: 3px solid color-mix(in srgb, currentColor 35%, transparent); white-space: pre-wrap; overflow-wrap: anywhere; opacity: .85; }
.dpc-modal.dpc-modal-wide { width: min(980px, 100%); }
.dpc-nav-group.dpc-nav-dot::after { content: " •"; color: #f85149; }
.dpc-forum > * { margin-bottom: 8px; }
.dpc-forum-row { padding: 8px 0; border-top: 1px solid color-mix(in srgb, currentColor 18%, transparent); overflow-wrap: anywhere; }
.dpc-forum-title { font-weight: bold; }
.dpc-forum-mark { display: inline-block; margin-right: 6px; padding: 0 6px; border: 1px solid color-mix(in srgb, currentColor 40%, transparent); border-radius: 6px; font-size: 11px; }
.dpc-forum-excerpt { opacity: .85; }
.dpc-forum-head { margin: 4px 0 0; overflow-wrap: anywhere; }
.dpc-forum-post { scroll-margin-top: 12px; }
.dpc-forum-target { background: color-mix(in srgb, #e6b400 16%, transparent); border-radius: 8px; }
.dpc-forum-text img, .dpc-forum-text video { max-width: 100%; height: auto; max-height: 480px; object-fit: contain; }
.dpc-pager { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: 10px 0 0; }
.dpc-pager .dpc-btn { padding: 1px 9px; min-width: 30px; }
.dpc-pager .dpc-btn.dpc-on { background: #4a7bd0; border-color: #4a7bd0; color: #fff; }
.dpc-paging { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0 0; }
.dpc-paging[hidden] { display: none; }
.dpc-paging .dpc-pager { margin: 0; }
.dpc-paging .dpc-per { padding: 2px 6px; }
/* the shape of a profile picture is its owner's choice (2.7.0): the viewer's "square edges" setting leaves it alone */
.dpc-av.dpc-shape-rounded { border-radius: 22%; }
.dpc-av.dpc-shape-square { border-radius: 0; }
.dpc-square #dpc-root .dpc-av.dpc-shape-circle, .dpc-square .dpc-modal .dpc-av.dpc-shape-circle { border-radius: 50% !important; }
.dpc-square #dpc-root .dpc-av.dpc-shape-rounded, .dpc-square .dpc-modal .dpc-av.dpc-shape-rounded { border-radius: 22% !important; }
.dpc-square #dpc-root .dpc-pfp, .dpc-square #dpc-root .dpc-pfp img:not(.dpc-hat), .dpc-square #dpc-root .dpc-pfp-ph, .dpc-square #dpc-root .dpc-pfp > .dpc-g-veil, .dpc-square #dpc-root .dpc-fx-halo,
.dpc-square .dpc-modal .dpc-pfp, .dpc-square .dpc-modal .dpc-pfp img:not(.dpc-hat), .dpc-square .dpc-modal .dpc-pfp-ph, .dpc-square .dpc-modal .dpc-fx-halo { border-radius: var(--dpc-r) !important; }
.dpc-square #dpc-root .dpc-fx-spin, .dpc-square .dpc-modal .dpc-fx-spin { border-radius: var(--dpc-r-out) !important; }

`;
    (document.head || document.documentElement).append(el('style', { id: 'dpc-style', text: css })); // (2.3.0) no <head> yet at document start
  }

  /** Gives our windows the colours of the page, so they fit any Danbooru theme. */
  function applyTheme(node) {
    const isClear = (c) => !c || c === 'transparent' || /^rgba\([^)]*,\s*0\)$/.test(c);
    const cs = getComputedStyle(document.body);
    let bg = cs.backgroundColor;
    if (isClear(bg)) bg = getComputedStyle(document.documentElement).backgroundColor;
    const fg = cs.color || '#222';
    if (isClear(bg)) {
      const m = /(\d+)[^\d]+(\d+)[^\d]+(\d+)/.exec(fg);
      const light = m ? (Number(m[1]) + Number(m[2]) + Number(m[3])) / 3 > 128 : false; // light text means a dark page
      bg = light ? '#1f1f23' : '#ffffff';
    }
    node.style.setProperty('--dpc-bg', bg);
    node.style.setProperty('--dpc-fg', fg);
  }

  // =====================================================================
  // WINDOWS
  // =====================================================================

  const Modal = {
    overlay: null,
    onKey: null,

    open(title, ...content) {
      this.close();
      injectStyles();
      const box = el(
        'div',
        { class: 'dpc-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        el('div', { class: 'dpc-modal-head' }, el('h2', { text: title }), el('button', { type: 'button', class: 'dpc-btn', text: '✕', title: 'Close (Esc)', onclick: () => this.close() })),
        el('div', { class: 'dpc-modal-body' }, content)
      );
      applyTheme(box);
      this.overlay = el('div', { class: 'dpc-overlay', onmousedown: (e) => { if (e.target === this.overlay) this.close(); } }, box);
      this.onKey = (e) => { if (e.key === 'Escape') this.close(); };
      document.addEventListener('keydown', this.onKey);
      document.body.append(this.overlay);
      return $('.dpc-modal-body', box);
    },

    close() {
      this.closePopup();
      if (this.onKey) document.removeEventListener('keydown', this.onKey);
      this.onKey = null;
      if (this.overlay) this.overlay.remove();
      this.overlay = null;
    },

    /**
     * A small window ON TOP of the open window (2.3.0, the voters list): open() replaces the window that is open, a popup does not. It has its own overlay in front of
     * the first one, and Esc or a click outside closes only the popup. Returns the body of the popup.
     */
    popup(title, ...content) {
      this.closePopup();
      injectStyles();
      const box = el(
        'div',
        { class: 'dpc-modal dpc-popup', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        el('div', { class: 'dpc-modal-head' }, el('h2', { text: title }), el('button', { type: 'button', class: 'dpc-btn', text: '✕', title: 'Close (Esc)', onclick: () => this.closePopup() })),
        el('div', { class: 'dpc-modal-body' }, content)
      );
      applyTheme(box);
      this.popupOverlay = el('div', { class: 'dpc-overlay dpc-overlay-top', onmousedown: (e) => { if (e.target === this.popupOverlay) this.closePopup(); } }, box);
      // in the capture phase and stopped there: the window below must not see this Esc (it would close too)
      this.popupKey = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); this.closePopup(); } };
      document.addEventListener('keydown', this.popupKey, true);
      document.body.append(this.popupOverlay);
      return $('.dpc-modal-body', box);
    },

    closePopup() {
      if (this.popupKey) document.removeEventListener('keydown', this.popupKey, true);
      this.popupKey = null;
      if (this.popupOverlay) this.popupOverlay.remove();
      this.popupOverlay = null;
    },
  };

  function setStatus(node, text, kind) {
    node.textContent = text || '';
    node.className = 'dpc-status' + (kind ? ' dpc-' + kind : '');
  }

  const embedCount = (t) => (String(t).match(/(?:!(?:post|asset)\b[^\n]{0,12}|\bthumb\s+)#\d+/gi) || []).length;

  function isCdnLink(url) {
    try {
      return new URL(url).hostname.toLowerCase() === CONFIG.CDN_HOST;
    } catch (e) {
      return false;
    }
  }

  // ---------------------------------------------------------------- customization window

  function openCustomizer() {
    const user = currentUser();
    if (!user.id) {
      const body = Modal.open('Customize profile', el('p', { text: 'Log in to Danbooru first. Your profile is tied to your Danbooru account.' }));
      return body;
    }
    if (!serverConfigured()) {
      return Modal.open('Customize profile', el('p', { text: 'The script does not know its server yet. Open the script in Tampermonkey and put your server address in CONFIG.SERVER (see the setup guide).' }));
    }
    const body = Modal.open('Customize profile', el('p', { class: 'dpc-hint', text: 'Loading...' }));
    (async () => {
      // The server says whether passkeys are required right now (the admin can switch verification off) and how long a request takes.
      const status = await loadStatus();
      const key = Passkeys.get(user.id);
      if (key || (status && status.verification === 'off')) loadEditor(body, user, key, undefined, status);
      else showUnlock(body, user, undefined, status);
    })();
    return body;
  }

  async function loadStatus() {
    const res = await server('GET', '/api/status');
    return res.data && res.data.ok ? res.data : null;
  }

  const databaseUrl = () => CONFIG.SERVER.replace(/\/+$/, '') + '/database';

  /** `then(passkey)` (optional): what the passkey is for, when it is not the person's own editor. */
  function showUnlock(body, user, note, status, then) {
    body.replaceChildren();
    const manual = !!(status && status.mode === 'manual');
    const info = el('div', { class: 'dpc-status' });
    if (note) setStatus(info, note, 'warn');
    const keyInput = el('input', { type: 'text', placeholder: 'xxxxx-xxxxx-xxxxx-xxxxx', autocomplete: 'off', spellcheck: 'false' });
    const sendBtn = el('button', { type: 'button', class: 'dpc-btn', text: manual ? 'Request a passkey' : 'Send a passkey to my Danbooru dmails' });
    const unlockBtn = el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: 'Unlock' });
    const remember = el('input', { type: 'checkbox', checked: Store.get('rememberMe', true) !== false });

    sendBtn.addEventListener('click', async () => {
      sendBtn.disabled = true;
      setStatus(info, manual ? 'Sending your request...' : 'Sending the dmail...');
      const res = await server('POST', '/api/passkey/request', { user_id: user.id, user_name: user.name || undefined });
      sendBtn.disabled = false;
      if (res.data && res.data.ok) setStatus(info, res.data.message + (manual ? '\nWhen the dmail arrives, copy the passkey from it and paste it below.' : '\nCopy the passkey from that dmail and paste it below.'), 'ok');
      else setStatus(info, errMsg(res), 'bad');
    });

    const unlock = async () => {
      const passkey = keyInput.value.trim();
      if (!passkey) return setStatus(info, 'Paste your passkey first.', 'warn');
      unlockBtn.disabled = true;
      setStatus(info, 'Checking...');
      const res = await server('POST', '/api/me', { user_id: user.id, user_name: user.name || undefined, passkey });
      unlockBtn.disabled = false;
      if (res.data && res.data.ok) {
        // "Remember me": keep the passkey on this browser so it is filled in automatically next time.
        Store.set('rememberMe', remember.checked);
        if (remember.checked) Passkeys.set(user.id, passkey);
        else Passkeys.del(user.id);
        if (then) then(passkey);
        else loadEditor(body, user, passkey, res.data, status);
      } else setStatus(info, errMsg(res), 'bad');
    };
    unlockBtn.addEventListener('click', unlock);
    keyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') unlock(); });

    const todo = then ? 'suggest an edit' : 'change your profile';
    body.append(
      manual
        ? el('p', { text: `To ${todo}, the server has to know it is really you (${user.name || 'user #' + user.id}). Request a passkey and ${status.auto ? 'the server sends it to your Danbooru dmails right away' : 'the admin sends it to your Danbooru dmails'}.` })
        : el('p', { text: `To ${todo}, the server has to know it is really you (${user.name || 'user #' + user.id}). It sends a passkey to your Danbooru dmails.` }),
      manual && status.message ? el('p', { class: 'dpc-hint', text: status.message }) : '',
      el('p', { class: 'dpc-hint', text: manual ? 'Keep the passkey somewhere safe. If you lose it, the admin has to reset it before you can get a new one.' : 'Keep the passkey somewhere safe. It cannot be sent again: if you lose it, you lose access to your profile customization.' }),
      el('div', { class: 'dpc-actions' }, sendBtn, el('a', { href: '/dmails', target: '_blank', rel: 'noopener', text: 'Open my dmails' }), manual ? el('a', { href: databaseUrl(), target: '_blank', rel: 'noopener', text: 'Browse the profile database' }) : null),
      el('div', { class: 'dpc-field', style: { marginTop: '16px' } }, el('label', { text: 'I already have a passkey' }), keyInput),
      el('label', { class: 'dpc-radio' }, remember, 'Remember me on this browser (fills in the passkey next time)'),
      el('div', { class: 'dpc-actions' }, unlockBtn),
      info
    );
  }

  async function loadEditor(body, user, passkey, meData, status) {
    let me = meData;
    if (!me) {
      body.replaceChildren(el('p', { class: 'dpc-hint', text: 'Loading your profile...' }));
      const res = await server('POST', '/api/me', { user_id: user.id, user_name: user.name || undefined, passkey: passkey || undefined });
      if (res.status === 403 || res.status === 401) {
        if (passkey) Passkeys.del(user.id);
        return showUnlock(body, user, passkey ? 'The saved passkey is no longer valid. Enter it again.' : 'This profile already has a passkey, so it stays protected. Enter your passkey to continue.', status);
      }
      if (!res.data || !res.data.ok) {
        body.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) }));
        return;
      }
      me = res.data;
    }
    renderEditor(body, user, passkey, me, status);
  }

  /** Editor mode: the same editor for somebody else's profile, loaded and saved through the admin endpoints (the "Edit this profile" button). */
  async function openAdminEditor(target) {
    const token = EditorMode.token();
    if (!target || !target.id || !token) {
      EditorMode.off();
      return Modal.open('Edit this profile', el('p', { class: 'dpc-status dpc-warn', text: 'Editor mode is not on any more.' }));
    }
    const body = Modal.open('Edit this profile', el('p', { class: 'dpc-hint', text: 'Loading...' }));
    const res = await server('POST', '/api/editor/profile', { token, user_id: target.id, user_name: target.name || undefined });
    if (res.status === 401) {
      EditorMode.off();
      return body.replaceChildren(el('p', { class: 'dpc-status dpc-warn', text: 'The editor session has ended. Enter the key again (type it in the bio box of your own editor and press "Preview bio").' }));
    }
    if (!(res.data && res.data.ok)) return body.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) }));
    renderEditor(body, { id: target.id, name: res.data.user_name || target.name || null }, null, res.data, null, { token });
  }

  /**
   * The "Name style" part of the editor (1.9.0; 2.1.0: Gradient (the default) / Custom), with a live sample and a guide that pops out.
   * read() gives { style, css } to save (style is empty for Default) or { error }.
   */
  // Ready-made name styles for the editor. Choosing one writes its CSS into the box, where it can be changed like any other.
  const NAME_PRESETS = (() => {
    const lights = (c) => ({ color: c, 'text-shadow': `0 0 5px ${c}` });
    const casino = { 0: lights('#ff0000'), 25: lights('#ffd700'), 50: lights('#00ff00'), 75: lights('#00ffff'), 100: lights('#ff0000') };
    const move = (...list) => Object.fromEntries(list.map(([at, transform]) => [at, { transform }]));
    const shake = move(...['1px,1px) rotate(0deg', '-1px,-2px) rotate(-1deg', '-3px,0px) rotate(1deg', '3px,2px) rotate(0deg', '1px,-1px) rotate(1deg', '-1px,2px) rotate(-1deg',
      '-3px,1px) rotate(0deg', '3px,1px) rotate(-1deg', '-1px,-1px) rotate(1deg', '1px,2px) rotate(0deg', '1px,-2px) rotate(-1deg'].map((v, i) => [i * 10, `translate(${v})`]));
    const fill = (gradient, size) => ({ 'background-image': `linear-gradient(${gradient})`, ...(size ? { 'background-size': size } : {}), '-webkit-background-clip': 'text', 'background-clip': 'text', '-webkit-text-fill-color': 'transparent' });
    const slide = (from, to) => ({ 0: { 'background-position': from }, 100: { 'background-position': to } });
    const bold = { 'font-weight': 'bold' };
    const jackpot = { ...bold, 'text-decoration': 'none', display: 'inline-block', animation: 'casino-flash 1s infinite linear' };
    const flame = { content: '🔥', color: '#ffb000', animation: 'burn 0.9s ease-in-out infinite' };
    const star = { content: '✦', color: '#ffd54f', animation: 'spin 2.5s linear infinite' };
    return [
      ['Gambling Lights', { base: jackpot, after: { content: ' 🎰 ', 'font-size': '0.9em' }, keyframes: { 'casino-flash': casino } }],
      ['Jackpot Shake', { base: jackpot, hover: { animation: 'casino-flash 0.5s infinite linear, shake 0.5s' }, after: { content: ' 🎰', 'font-size': '0.9em' }, keyframes: { 'casino-flash': casino, shake } }],
      ['Rainbow Flow', { base: { ...bold, ...fill('90deg, #ff0044, #ff9900, #ffee00, #33dd55, #00ccff, #8855ff, #ff0044', '200% auto'), animation: 'flow 3s linear infinite' }, keyframes: { flow: slide('0% center', '200% center') } }],
      ['Neon Sign', { base: { ...bold, color: '#ff7ae0', 'text-shadow': '0 0 2px #fff, 0 0 8px #ff2fcf, 0 0 14px #ff2fcf', animation: 'flicker 3s linear infinite' }, keyframes: { flicker: Object.fromEntries([[0, '1'], [40, '1'], [45, '0.55'], [50, '1'], [70, '1'], [75, '0.75'], [80, '1'], [100, '1']].map(([at, opacity]) => [at, { opacity }])) } }],
      ['Glitch', {
        base: { ...bold, color: '#b9a8ff', 'text-transform': 'uppercase', 'letter-spacing': '1px', 'text-shadow': '1px 0 0 #00e5ff, -1px 0 0 #ff00c8', animation: 'glitch 1.6s linear infinite' },
        keyframes: { glitch: move([0, 'translate(0)'], [20, 'translate(-2px,1px) skewx(8deg)'], [23, 'translate(2px,-1px) skewx(-8deg)'], [26, 'translate(0)'], [60, 'translate(0)'], [63, 'translate(2px,0) skewx(12deg)'], [66, 'translate(0)'], [100, 'translate(0)']) },
      }],
      ['On Fire', {
        base: { 'font-weight': '900', ...fill('0deg, #ff2a00, #ff8a00, #ffe14a'), filter: 'drop-shadow(0 0 3px #ff5a00)' },
        before: { ...flame, 'margin-right': '0.15em' },
        after: { ...flame, animation: 'burn 0.9s ease-in-out infinite reverse', 'margin-left': '0.15em' },
        keyframes: { burn: move([0, 'scale(1) rotate(-6deg)'], [50, 'scale(1.25) rotate(6deg)'], [100, 'scale(1) rotate(-6deg)']) },
      }],
      ['Ocean Wave', {
        base: { ...bold, ...fill('90deg, #0a5bd6, #00c2d1, #8ef0ff, #00c2d1, #0a5bd6', '200% auto'), animation: 'wave 4s linear infinite' },
        after: { content: '🌊', color: '#00a8d0', animation: 'bob 1.4s ease-in-out infinite', 'margin-left': '0.2em' },
        keyframes: { wave: slide('0% center', '200% center'), bob: move([0, 'translatey(2px)'], [50, 'translatey(-3px)'], [100, 'translatey(2px)']) },
      }],
      ['Terminal', {
        base: { ...bold, color: '#00c853', 'font-family': '"Courier New", monospace' },
        before: { content: '> ', color: '#00c853' },
        after: { content: '_', color: '#00c853', animation: 'blink 1.2s steps(1) infinite' },
        keyframes: { blink: { 0: { opacity: '1' }, 50: { opacity: '0' }, 100: { opacity: '1' } } },
      }],
      ['Cute Bunny', {
        base: { ...bold, color: '#ff6fae', 'font-family': '"Comic Sans MS", "Chalkboard SE", cursive' },
        before: { content: '₍ᐢ. .ᐢ₎', color: '#ff6fae', 'margin-right': '0.3em', animation: 'hop 1.6s ease-in-out infinite' },
        after: { content: ' ₊˚⊹♡', color: '#c79bff' },
        keyframes: { hop: move([0, 'translatey(0)'], [20, 'translatey(-4px)'], [40, 'translatey(0)'], [100, 'translatey(0)']) },
      }],
      ['Royal Gold', {
        base: { ...bold, 'font-family': '"Georgia", "Times New Roman", serif', 'font-variant': 'small-caps', ...fill('100deg, #8a6d1d, #d4af37, #fff1a8, #d4af37, #8a6d1d', '200% auto'), filter: 'drop-shadow(0 0 1px #5a4300)', animation: 'shine 5s linear infinite' },
        before: { content: '♛', color: '#d4af37', 'margin-right': '0.2em' },
        keyframes: { shine: slide('200% center', '0% center') },
      }],
      ['Name Tag', {
        base: { ...bold, color: '#ffffff', 'background-color': '#5865f2', padding: '0 0.4em', border: '2px solid #aab3ff', 'border-radius': '1em', 'text-decoration': 'none', display: 'inline-block' },
        hover: { transform: 'scale(1.1) rotate(-2deg)' },
      }],
      ['Spinning Stars', {
        base: { ...bold, color: '#ffb300', 'text-shadow': '0 0 4px #ffd54f' },
        before: { ...star, 'margin-right': '0.2em' },
        after: { ...star, animation: 'spin 2.5s linear infinite reverse', 'margin-left': '0.2em' },
        keyframes: { spin: move([0, 'rotate(0deg)'], [100, 'rotate(360deg)']) },
      }],
      ['Logo Buddy', { base: { ...bold, color: '#0075f8' }, after: { content: '', image: '/packs/static/danbooru-logo-128x128-ea111b6658173e847734.png', width: '1.4em', height: '1.4em', 'margin-left': '0.2em' } }],
    ];
  })();

  /** The post or asset a file of Danbooru's image server belongs to (found by the file's checksum), or null. */
  async function sourceOfMd5(md5) {
    for (const [type, path] of [['post', `/posts.json?tags=md5%3A${md5}&limit=1&only=id`], ['asset', `/media_assets.json?search%5Bmd5%5D=${md5}&limit=1&only=id`]]) {
      try {
        const list = await getJson(path);
        const id = Array.isArray(list) && list[0] ? Number(list[0].id) : 0;
        if (id) return { type, id };
      } catch (e) { /* the next place */ }
    }
    return null;
  }

  /** What was typed for a picture next to a name (a post, an asset or a direct link) -> { url, src } to store, or { error }. */
  async function namePicture(text, canMedia) {
    const no = (message) => ({ error: `Picture next to the name: ${message}` });
    let src = parseSourceText(text);
    const link = src ? '' : String(text).trim().replace(/[?#].*$/, '');
    if (!src) {
      const md5 = isCdnLink(link) && (/([0-9a-f]{32})\.[a-z0-9]+$/i.exec(link) || [])[1];
      if (!md5) return no('only Danbooru pictures can be used: post #123, asset #123, a cdn.donmai.us link, or a file of the site like /packs/static/....png.');
      src = await sourceOfMd5(md5.toLowerCase());
      if (!src) return no('Danbooru shows you no post or asset with that file.');
    }
    const info = await loadMediaInfo(src.type, src.id);
    if (!info) return no(`${sourceLabel(src)} was not found, or Danbooru does not show it to you.`);
    if (!IMAGE_EXTS.includes(info.ext)) return no(`${sourceLabel(src)} is not a picture.`);
    let rating = info.rating;
    if (src.type === 'asset') {
      await Assets.fetch([src.id]);
      const record = Assets.get(src.id);
      if (!record) return no(`asset #${src.id} has not been tagged and rated yet: open its page and press "Tag asset" first.`);
      rating = record.rating;
    }
    if (rating !== 'g' && rating !== 's') return no('it must be rated general or sensitive.');
    // a small animated file is used as it is, anything else as Danbooru's small copy of it
    const keep = info.kind === 'animated' && info.size !== null && info.size <= ICON_ANIMATED_MAX;
    const url = link || (keep ? info.original : info.thumb || info.original);
    if (!url || !isCdnLink(url)) return no(`Danbooru gave no usable address for ${sourceLabel(src)}.`);
    if (/\.gif$/i.test(url) && !canMedia) return no('GIFs next to the name are only available to Contributor level and above.');
    return { url, src: sourceKey(src) };
  }

  function nameStyleSection(user, me, base) {
    // 2.3.0: "Default" is back (nothing stored: Danbooru's own colour, or the gradient for somebody who chose that in their settings), next to Gradient and Custom
    const kindNow = base.name_style === 'custom' ? 'custom' : base.name_style === 'gradient' ? 'gradient' : 'default';
    const sel = el('select', { class: 'dpc-select', 'aria-label': 'Name style' }, [['default', 'Default (Danbooru\'s colours)'], ['gradient', 'Gradient'], ['custom', 'Custom']].map(([v, t]) => el('option', { value: v, text: t })));
    sel.value = kindNow;
    const css = el('textarea', { spellcheck: 'false', placeholder: `a[href="/users/${user.id}"] {\n  color: #ff99cc;\n}`, 'aria-label': 'Your name style (CSS)', style: { minHeight: '150px', fontFamily: 'monospace' } });
    css.value = base.name_style === 'custom' && base.name_css ? NameCss.toText(base.name_css, user.id) : '';
    const hint = el('div', { class: 'dpc-hint' });
    const status = el('div', { class: 'dpc-status' });
    const sample = el('a', { class: 'dpc-name-sample', href: `/users/${user.id}`, text: user.name || 'Your name' });
    const bigSample = el('a', { class: 'dpc-name-sample dpc-name-big', href: `/users/${user.id}`, text: user.name || 'Your name', style: { fontFamily: CONFIG.NAME_STYLE.fontFamily } });
    const sampleRules = el('style');
    const level = String(me.level_string || '').toLowerCase();

    // pictures typed by hand are looked up on Danbooru; the ones stored already are known
    const pictures = new Map();
    for (const part of ['before', 'after']) {
      const p = base.name_css && base.name_css[part];
      if (p && p['image-src']) pictures.set(p.image, { url: p.image, src: p['image-src'] });
    }
    const typedPicture = (written) => {
      const r = NameCss.read(css.value, user.id);
      return !!r.input && ['before', 'after'].some((part) => r.input[part] && r.input[part].image === written);
    };
    const picture = (written) => {
      if (pictures.has(written)) return pictures.get(written);
      pictures.set(written, null);
      // a moment's wait: "post #1234" is typed through "post #1", "post #12" ..., and only what stays is looked up
      setTimeout(async () => {
        if (!typedPicture(written)) { pictures.delete(written); return; }
        const found = await namePicture(written, !!(me.can_gif && me.can_bgm));
        pictures.set(written, found);
        if (found.url) pictures.set(found.url, found);
        update();
      }, 500);
      return null;
    };
    const parsed = () => NameCss.parse(css.value, user.id, picture);

    // ---- text or a picture before and after the name, without writing the CSS by hand (they change the CSS in the box)
    const SIZES = { small: ['0.7em', '1em'], large: ['1.3em', '2em'] }; // [text size, picture size]
    const sides = [['before', 'Before the name'], ['after', 'After the name']].map(([part, label]) => {
      const kind = el('select', { class: 'dpc-select', 'aria-label': `${label}: what` }, [['none', 'Nothing'], ['text', 'Text or emoji'], ['image', 'Picture']].map(([v, t]) => el('option', { value: v, text: t })));
      const value = el('input', { type: 'search', 'aria-label': `${label}: text or picture` }); // "search" has a button to clear it
      const size = el('select', { class: 'dpc-select', 'aria-label': `${label}: size` }, [['', 'Usual size'], ['small', 'Small'], ['large', 'Large'], ['own', 'Size as written']].map(([v, t]) => el('option', { value: v, text: t })));
      return { part, kind, value, size, row: el('div', { class: 'dpc-side' }, el('span', { class: 'dpc-label', text: label }), kind, value, size) };
    });
    const dress = (s) => {
      const k = s.kind.value;
      s.value.style.display = s.size.style.display = k === 'none' ? 'none' : '';
      s.value.placeholder = k === 'image' ? 'post #123, asset #123 or a Danbooru image link' : 'for example ✿ (up to 16 characters)';
    };
    const sync = () => {
      const r = css.value.trim() ? NameCss.read(css.value, user.id) : { input: {} };
      if (r.error) return;
      for (const s of sides) {
        const p = r.input[s.part];
        const image = !!p && p.image !== undefined;
        s.kind.value = !p ? 'none' : image ? 'image' : 'text';
        s.value.value = !p ? '' : image ? p.image : p.content || '';
        const sizes = !p ? [] : image ? [p.width, p.height] : [p['font-size']];
        const named = Object.keys(SIZES).find((n) => sizes.length && sizes.every((v) => v === SIZES[n][image ? 1 : 0]));
        s.size.value = sizes.every((v) => v === undefined) ? '' : named || 'own';
        dress(s);
      }
    };
    const write = (s) => {
      dress(s);
      const r = css.value.trim() ? NameCss.read(css.value, user.id) : { input: {} };
      if (r.error) { setStatus(status, `Fix the CSS in the box first: ${r.error}`, 'warn'); return; }
      const input = r.input;
      const had = input[s.part];
      if (s.kind.value === 'none') delete input[s.part];
      else {
        const image = s.kind.value === 'image';
        const value = image ? s.value.value.replace(/["\\]/g, '').trim() : s.value.value.replace(/["\\]/g, '');
        if (!value && !had) return;
        const next = { ...had };
        if (image) { delete next.content; delete next['font-size']; next.image = value; } else { delete next.image; delete next.width; delete next.height; next.content = value; }
        if (!value) { delete next.image; next.content = ''; }
        if (s.size.value !== 'own') {
          for (const k of image ? ['width', 'height'] : ['font-size']) delete next[k];
          const set = SIZES[s.size.value];
          if (set && image) { next.width = set[1]; next.height = set[1]; } else if (set) next['font-size'] = set[0];
        }
        input[s.part] = next;
      }
      css.value = Object.keys(input).some((k) => k !== 'keyframes') ? NameCss.toText(input, user.id) : '';
      update();
    };
    for (const s of sides) {
      s.kind.addEventListener('change', () => { if (s.kind.value !== 'none') s.value.value = ''; write(s); });
      s.value.addEventListener('input', () => write(s));
      s.size.addEventListener('change', () => write(s));
    }

    // ---- the ready-made styles, each shown with the person's own name
    if (!$('#dpc-preset-rules')) (document.head || document.documentElement).append(el('style', { id: 'dpc-preset-rules', text: NAME_PRESETS.map(([, preset], i) => NameCss.rules(`.dpc-presets .dpc-pv-${i}`, preset, { id: `pv${i}` })).join('\n') }));
    const presets = el('div', { class: 'dpc-presets' }, NAME_PRESETS.map(([label, preset], i) => el('button', { type: 'button', class: 'dpc-preset', title: `Use "${label}"`, onclick: () => { css.value = NameCss.toText(preset, user.id); sync(); update(); } },
      el('span', { class: `dpc-pv dpc-pv-${i}`, text: user.name || 'Your name' }), el('span', { class: 'dpc-hint', text: label }))));

    const example = `/* my name */\na[href="/users/${user.id}"] {\n  color: #ff99cc;\n  text-decoration: none;\n  animation: glow 2s ease-in-out infinite;\n}\n\n/* text before the name */\na[href="/users/${user.id}"]::before {\n  content: "✧ ";\n  font-size: 0.8em;\n  color: #68b1ff;\n}\n\n/* a picture after the name */\na[href="/users/${user.id}"]::after {\n  background: url("/packs/static/danbooru-logo-128x128-ea111b6658173e847734.png");\n  width: 1.3em;\n  height: 1.3em;\n}\n\n@keyframes glow {\n  0% { text-shadow: 0 0 2px #ff99cc; }\n  50% { text-shadow: 0 0 10px #ff99cc; }\n  100% { text-shadow: 0 0 2px #ff99cc; }\n}`;
    const guide = el('div', { class: 'dpc-guide', hidden: 'hidden' },
      el('p', { text: 'Your name style is CSS, the same kind you may know from Danbooru\'s own custom CSS setting. You can only style your own name, so every rule starts with your own link:' }),
      el('pre', { text: `a[href="/users/${user.id}"]` }),
      el('p', { text: 'Add :hover for the look under the mouse, and ::before or ::after for something in front of or behind the name: text in content: "..." (up to 16 characters), or a Danbooru picture with background: url("post #123"). @keyframes and animation make it move; colours may change at most 8 times a second.' }),
      el('pre', { text: example }),
      el('div', { class: 'dpc-actions' }, el('button', { type: 'button', class: 'dpc-btn', text: 'Use this example', onclick: () => { css.value = example; sync(); update(); } })),
      el('p', { class: 'dpc-hint', text: `On the name: ${NameCss.baseNames.join(', ')}.` }),
      el('p', { class: 'dpc-hint', text: `In ::before and ::after: ${NameCss.aroundNames.join(', ')}.` }),
      el('p', { class: 'dpc-hint', text: `In @keyframes: ${NameCss.frameNames.join(', ')}.` })
    );
    const guideBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'How do I write this?' });
    guideBtn.addEventListener('click', () => { guide.hidden = !guide.hidden; });
    const customBox = el('div', {},
      el('div', { class: 'dpc-label', text: 'Presets' }), presets,
      sides.map((s) => s.row),
      css, el('div', { class: 'dpc-actions', style: { marginTop: '6px' } }, guideBtn), guide);

    const update = () => {
      customBox.style.display = sel.value === 'custom' ? '' : 'none';
      sample.className = 'dpc-name-sample';
      sampleRules.textContent = '';
      setStatus(status, '');
      const both = (...classes) => { sample.classList.add(...classes); bigSample.classList.add(...classes); };
      bigSample.className = 'dpc-name-sample dpc-name-big';
      if (sel.value === 'default') {
        hint.textContent = 'Your name keeps the colour Danbooru gives your level. (People who chose the rank gradient in their own settings see it in the gradient.)';
        if (NAME_LEVELS.includes(level)) both(`user-${level}`);
      } else if (sel.value === 'gradient') {
        hint.textContent = 'Everybody who runs the script sees your name in the gradient of your rank.';
        if (NAME_LEVELS.includes(level)) { RankColors.ensure(); both('dpc-nm', `dpc-lv-${level}`); }
        else setStatus(status, 'There is no gradient for your level, so your name stays as it is.', 'warn');
      } else {
        hint.textContent = 'Everybody who runs the script sees your name with this CSS. It is checked when you save: only harmless styling is accepted.';
        if (css.value.trim()) {
          const r = parsed();
          if (r.error) setStatus(status, r.error, 'warn');
          else {
            sampleRules.textContent = NameCss.rules('a.dpc-name-sample.dpc-nm-sample-x', r.css, { id: 'sample' });
            both('dpc-nm-sample-x');
            if (NAME_LEVELS.includes(level) && !NameCss.colours(r.css)) both(`user-${level}`); // the colour others see it in
          }
        }
      }
    };
    sel.addEventListener('change', update);
    css.addEventListener('input', () => { sync(); update(); });
    sync();
    update();

    const read = () => {
      // "Default" is what a name gets when nothing is stored, so nothing is stored for it
      if (sel.value === 'custom') {
        const r = parsed();
        if (r.pending) return { error: 'The picture next to the name is still being looked up. Press Save again in a moment.' };
        return r.error ? { error: r.error } : { style: 'custom', css: r.css };
      }
      return sel.value === 'gradient' ? { style: 'gradient' } : {};
    };
    const node = el('div', {},
      el('h3', { text: 'Name style', style: { margin: '16px 0 8px' } }),
      el('div', { class: 'dpc-field' }, el('label', { text: 'How your name looks everywhere on Danbooru' }), sel, hint),
      customBox,
      el('div', { class: 'dpc-hint', text: 'Sample:' }),
      el('div', {}, sample, sampleRules, el('div', {}, bigSample)),
      status,
      el('div', { class: 'dpc-status dpc-warn', text: 'If you use Danbooru\'s own custom CSS setting to style your username, remove that username CSS from your Danbooru settings, or it can clash with this style.' })
    );
    return { node, read };
  }

  /**
   * Editor mode (2.1.0): reading the medals and the tag badges of the person being edited from Danbooru, as a visitor does (it goes through the
   * passkey of the person who is editing). The medals are also read right after saving. Resolves nothing: it writes into its own status line.
   */
  function adminBadgeTools(user) {
    const visitor = currentUser();
    const target = { id: user.id, name: user.name || '' };
    const status = el('div', { class: 'dpc-status' });
    const tagBox = el('div', {});
    const medalBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Fetch medals' });
    let defs = [];
    let tags = [];
    let ready = null;
    const load = () => {
      if (!ready) {
        ready = server('GET', `/api/profile/${user.id}`).then((r) => {
          if (r.data && r.data.ok) {
            defs = Array.isArray(r.data.medal_defs) ? r.data.medal_defs : [];
            tags = Array.isArray(r.data.tag_badges) ? r.data.tag_badges : [];
          }
        }, () => {});
      }
      return ready;
    };
    const locked = (message) => { Passkeys.del(visitor.id); setStatus(status, `${message} Open "Customize Profile" to unlock it, then come back.`, 'warn'); };
    const fetchMedals = async (afterSave) => {
      if (!visitor.id) return setStatus(status, 'Log in to Danbooru first.', 'warn');
      medalBtn.disabled = true;
      await load();
      setStatus(status, 'Reading the medals from Danbooru...');
      const out = await BadgeData.fetchFor(target, defs, (text) => setStatus(status, text));
      medalBtn.disabled = false;
      if (out.state === 'ok') {
        const n = Array.isArray(out.badges && out.badges.feedback) ? out.badges.feedback.length : 0;
        setStatus(status, `Medals read from Danbooru just now (${n} feedback badge${n === 1 ? '' : 's'}). Reload the profile to see them.`, 'ok');
      } else if (out.state === 'recent') setStatus(status, 'The medals were read a short while ago, so they stay as they are. Try again later.', 'ok');
      else if (out.state === 'locked') { Passkeys.del(visitor.id); setStatus(status, out.message, 'warn'); }
      else setStatus(status, afterSave ? `The medals could not be read after saving: ${out.message}` : out.message, out.state === 'error' ? 'bad' : 'warn');
    };
    medalBtn.addEventListener('click', () => fetchMedals(false));
    load().then(() => {
      if (!visitor.id) return tagBox.replaceChildren(el('p', { class: 'dpc-hint', text: 'Log in to Danbooru to scan tag badges.' }));
      tagBox.replaceChildren(tagBadgeEditor(visitor, undefined, { tag_badges: tags }, locked, target));
    });
    const node = el('div', { class: 'dpc-admin-badges' },
      el('div', { class: 'dpc-hint', text: 'Reads this person\'s achievement medals and feedback badges from Danbooru, the way a visitor can (it uses your own passkey). They are read again by themselves when you save, unless the person already has their own numbers.' }),
      el('div', { class: 'dpc-actions' }, medalBtn),
      status,
      tagBox
    );
    return { node, status, afterSave: (profile) => (profile && profile.hide_medals === true && profile.hide_feedback === true ? null : fetchMedals(true)) };
  }

  /**
   * "Order of the badges" in the profile editor (2.2.2). The badges stay in their groups (medals, one group per kind of tag badge, feedback badges); inside a group
   * the person moves a badge up or down. Resolves into { node, read }: read() gives the profile.badge_order to save (or null for the usual order).
   */
  function badgeOrderEditor(user, base) {
    const saved = base.badge_order && typeof base.badge_order === 'object' ? base.badge_order : {};
    const order = {};
    for (const type of ['medals', 'tags', 'feedback']) order[type] = Array.isArray(saved[type]) ? saved[type].slice() : [];
    const box = el('div', { class: 'dpc-ord' }, el('div', { class: 'dpc-hint', text: 'Loading your badges...' }));
    let source = null; // { earned, tags, feedback }
    let groups = [];

    const build = () => {
      groups = [];
      const medals = BadgeOrder.apply(source.earned, (m) => m.def.id, order.medals).map((m) => ({ key: m.def.id, label: Medals.title(m, user.name || ''), icon: m.def.icons.length >= 4 ? m.def.icons[m.level - 1] : m.def.icons[0] }));
      if (medals.length) groups.push({ type: 'medals', title: 'Achievement medals', items: medals });
      for (const g of TagBadges.groups(source.tags.filter((b) => !b.hidden), order.tags)) groups.push({ type: 'tags', title: g.title, items: g.items.map((b) => ({ key: b.tag, label: b.name, icon: b.icon })) });
      const feedback = BadgeOrder.apply(source.feedback, (f) => f.id, order.feedback).map((f) => ({ key: f.id, label: f.name || `user #${f.id}` }));
      if (feedback.length) groups.push({ type: 'feedback', title: 'Feedback badges', items: feedback });
    };
    /** What the order of one kind is now: what is shown, in the shown order, then what was listed before but is not shown (a hidden badge keeps its place). */
    const compose = (type) => {
      const shown = groups.filter((g) => g.type === type).flatMap((g) => g.items.map((i) => i.key));
      const seen = new Set(shown.map(String));
      return shown.concat(order[type].filter((k) => !seen.has(String(k))));
    };
    const lists = new Map(); // group -> its paged rows (the page stays while the order changes)
    const orderRow = (g, item, i, paged) => {
      const move = (d) => {
        const j = i + d;
        if (j < 0 || j >= g.items.length) return;
        [g.items[i], g.items[j]] = [g.items[j], g.items[i]];
        order[g.type] = compose(g.type);
        draw();
        paged.show(j); // the page the badge moved to
      };
      const up = el('button', { type: 'button', class: 'dpc-btn', text: '\u25B2', 'aria-label': `Move ${item.label} up`, title: 'Move up' });
      const down = el('button', { type: 'button', class: 'dpc-btn', text: '\u25BC', 'aria-label': `Move ${item.label} down`, title: 'Move down' });
      up.disabled = i === 0;
      down.disabled = i === g.items.length - 1;
      up.addEventListener('click', () => move(-1));
      down.addEventListener('click', () => move(1));
      return el('div', { class: 'dpc-ord-row' }, item.icon ? Icons.img(item.icon, { class: 'dpc-tb-icon', alt: '' }) : null, el('div', { class: 'dpc-tb-main' }, el('strong', { text: item.label })), el('div', { class: 'dpc-tb-act' }, up, down));
    };
    const rowsOf = (g) => {
      const key = `${g.type}|${g.title}`;
      if (!lists.has(key)) {
        const entry = {};
        entry.paged = Paging.list('dpc-ord-list', (items, start) => items.map((item, k) => orderRow(entry.group, item, start + k, entry.paged)));
        lists.set(key, entry);
      }
      const entry = lists.get(key);
      entry.group = g;
      entry.paged.set(g.items, true);
      return [entry.paged.box, entry.paged.node];
    };
    const draw = () => {
      box.replaceChildren();
      if (!groups.length) return box.append(el('div', { class: 'dpc-hint', text: 'You have no badges to put in order yet.' }));
      let lastType = null;
      for (const g of groups) {
        if (g.type !== lastType) {
          lastType = g.type;
          const reset = el('button', { type: 'button', class: 'dpc-btn', text: 'Usual order', title: 'Put this kind of badge back in the usual order' });
          reset.addEventListener('click', () => { order[g.type] = []; build(); draw(); });
          if (order[g.type].length) box.append(el('div', { class: 'dpc-actions' }, reset));
        }
        box.append(el('div', { class: 'dpc-hint' }, el('strong', { text: g.title })), ...rowsOf(g));
      }
    };
    server('GET', `/api/profile/${user.id}`).then((r) => {
      if (!(r.data && r.data.ok)) throw new Error('no answer');
      const defs = Array.isArray(r.data.medal_defs) ? r.data.medal_defs : [];
      const birthday = base.birthday_public === true && typeof base.birthday === 'string' ? base.birthday : '';
      source = {
        earned: Medals.earned(defs, r.data.badges || {}, { birthday }),
        tags: Array.isArray(r.data.tag_badges) ? r.data.tag_badges : [],
        feedback: r.data.badges && Array.isArray(r.data.badges.feedback) ? r.data.badges.feedback : [],
      };
      build();
      draw();
    }).catch(() => {
      source = null;
      box.replaceChildren(el('div', { class: 'dpc-hint', text: 'Your badges could not be loaded just now. The order you saved before stays as it is.' }));
    });
    const node = el('div', {},
      el('h3', { text: 'Order of the badges', style: { margin: '16px 0 8px' } }),
      el('div', { class: 'dpc-hint', text: 'Badges stay grouped by type. Use the arrows to move a badge up or down inside its group; the order is saved with your profile and everybody sees it. Badges you earn later come after the ones you ordered.' }),
      box
    );
    const read = () => {
      const out = {};
      for (const type of ['medals', 'tags', 'feedback']) if (order[type].length) out[type] = order[type];
      return Object.keys(out).length ? out : null;
    };
    return { node, read };
  }

  /** `admin` is { token } when the admin edits somebody else's profile (editor mode): the same form, saved through the admin endpoint. */
  /** `admin`: { token } in editor mode, or { suggest: me } when `user` is somebody without the script and the result is sent as an update request. */
  function renderEditor(body, user, passkey, me, status, admin) {
    const suggest = (admin && admin.suggest) || null;
    body.replaceChildren();
    const base = me.profile && typeof me.profile === 'object' ? me.profile : {}; // kept as is, so fields from newer versions are not lost
    const hl = Array.isArray(base.highlights) ? base.highlights : [];
    const canMedia = !!(me.can_gif && me.can_bgm);

    const bio = el('textarea', { spellcheck: 'false', placeholder: `${suggest ? 'Write their bio' : 'Write about yourself'} using DText ([b]bold[/b], "links":/wiki_pages/help:dtext, !post #123: caption ...)` });
    bio.value = base.bio || '';
    const bioCount = el('span', { class: 'dpc-hint' });
    const updateCount = () => {
      const n = embedCount(bio.value);
      bioCount.textContent = `${bio.value.length}/${CONFIG.BIO_MAX} characters, ${n}/${CONFIG.MAX_EMBEDS} image embeds`;
      bioCount.style.color = bio.value.length > CONFIG.BIO_MAX || n > CONFIG.MAX_EMBEDS ? '#f85149' : '';
    };
    bio.addEventListener('input', updateCount);
    updateCount();
    const preview = el('div', { class: 'dpc-preview prose', style: { display: 'none' } });
    const previewBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Preview bio' });
    const entryNote = el('div', { class: 'dpc-status', style: { display: 'none' } });
    const entryNoteSay = (text, kind) => { setStatus(entryNote, text, kind); entryNote.style.display = text ? '' : 'none'; };
    previewBtn.addEventListener('click', async () => {
      // Text that has the shape of an editor key is sent to the server (only that piece, nothing else). If the server accepts it the
      // key is taken out of the box again and this browser is in editor mode. Anything else previews as usual.
      const keyText = admin ? null : EditorMode.find(bio.value);
      entryNoteSay('');
      if (keyText && serverConfigured()) {
        const r = await EditorMode.enter(keyText);
        if (r.ok) {
          bio.value = EditorMode.strip(bio.value);
          updateCount();
          updateEmbedRows();
          entryNoteSay('Editor mode is on for this browser. Open somebody else\'s profile and use "Edit this profile" in the menu bar.', 'ok');
          EditorMode.sync().catch(() => {});
        } else entryNoteSay(r.message, 'warn');
        if (!bio.value.trim()) { preview.style.display = 'none'; return; }
      }
      preview.style.display = 'block';
      preview.textContent = 'Rendering...';
      const html = await renderDText(bio.value, { embeds: true });
      if (html === null) { preview.textContent = 'Danbooru could not render the preview right now.'; return; }
      preview.innerHTML = html;
      applyEmbedLayout(preview, embedModes());
      VideoAudio.reset('never');
      await enhanceEmbeds(preview);
    });

    const field = (label, input, hint) => el('div', { class: 'dpc-field' }, el('label', { text: label }), input, hint ? el('div', { class: 'dpc-hint', text: hint }) : null);
    // Pictures are linked as a post or an asset (post #123, asset #123, or the address of its page). The script reads the direct file address
    // from Danbooru itself, and the server keeps both, so viewers can look up the tags and rating of every picture. An old direct link
    // keeps working until it is replaced.
    const pic = (key, what, kind, disabled) => {
      const saved = parseSourceText(base[key + '_src']);
      const legacy = !saved && typeof base[key] === 'string' ? base[key] : '';
      const input = el('input', { type: 'text', value: saved ? sourceLabel(saved) : '', placeholder: 'post #123, asset #123 or the address of its page', spellcheck: 'false', disabled });
      const note = el('div', { class: 'dpc-status dpc-pic-note' });
      const removeBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Remove the old link' });
      const say = (text, kindOf) => { setStatus(note, text, kindOf); note.classList.add('dpc-pic-note'); };
      const p = { key, what, kind, input, note, legacy, keepLegacy: !!legacy, node: null };
      const draw = async () => {
        const text = input.value.trim();
        if (!text) {
          removeBtn.style.display = p.legacy && p.keepLegacy ? '' : 'none';
          if (p.legacy && p.keepLegacy) say('An old direct link is in use. It still works. Link its post or asset above to update it.', 'warn');
          else if (p.legacy) say('The old link will be removed when you save.', 'warn');
          else say('');
          return;
        }
        removeBtn.style.display = 'none';
        const src = parseSourceText(text);
        if (!src) return say('Write it as post #123 or asset #123 (or paste the address of the post / asset page).', 'warn');
        say('Checking...');
        const info = await mediaInfo(src.type, src.id);
        if (input.value.trim() !== text) return; // changed meanwhile
        if (!info) return say(`${sourceLabel(src)} was not found, or Danbooru does not show it to you.`, 'bad');
        if (src.type === 'asset') {
          await Assets.fetch([src.id]);
          const rec = Assets.get(src.id);
          if (input.value.trim() !== text) return;
          if (!rec) {
            say('', 'warn');
            note.append(`${sourceLabel(src)} has not been tagged yet. `, el('a', { href: `/media_assets/${src.id}`, target: '_blank', rel: 'noopener', text: 'Open it and press "Tag asset"' }), ', then come back and save.');
            return;
          }
          return say(`${sourceLabel(src)}: ${RATING_NAMES[rec.rating]}, tagged${rec.updated_by_name ? ' by ' + rec.updated_by_name : ''}.`, 'ok');
        }
        say(`${sourceLabel(src)}: ${RATING_NAMES[info.rating] || 'rating unknown'}.`, 'ok');
      };
      input.addEventListener('change', draw);
      removeBtn.addEventListener('click', () => { p.keepLegacy = false; draw(); });
      // Heals an old link: the post that has the same file is found by its md5, so saving links it.
      const heal = async () => {
        const parts = cdnParts(p.legacy);
        if (!parts || input.value.trim()) return;
        try {
          const posts = await getJson(`/posts.json?tags=md5%3A${parts.md5}&limit=1&only=id`);
          if (Array.isArray(posts) && posts[0] && posts[0].id && !input.value.trim()) {
            input.value = `post #${posts[0].id}`;
            return draw();
          }
          const list = await getJson(`/media_assets.json?search%5Bmd5%5D=${parts.md5}&limit=1&only=id`);
          const asset = Array.isArray(list) ? list[0] : null;
          if (asset && asset.id && !input.value.trim()) {
            await Assets.fetch([asset.id]);
            if (Assets.get(asset.id)) { input.value = `asset #${asset.id}`; return draw(); }
            say('', 'warn');
            note.append('An old direct link is in use. It is ', el('a', { href: `/media_assets/${asset.id}`, target: '_blank', rel: 'noopener', text: `asset #${asset.id}` }), ': tag it there to link it.');
          }
        } catch (e) { /* the old link simply stays */ }
      };
      p.node = el('div', {}, input, note, el('div', { class: 'dpc-actions', style: { marginTop: '4px' } }, removeBtn));
      draw();
      if (legacy && !disabled) heal();
      return p;
    };
    const pics = [pic('pfp', 'Profile picture', 'image', false), pic('banner_left', 'Left banner', 'image', false), pic('banner_right', 'Right banner', 'image', false), pic('bgm', 'Background music', 'media', !me.can_bgm), pic('banner_top', 'Top banner', 'image', false)];
    const [pfpPic, bannerLPic, bannerRPic, bgmPic, bannerTPic] = pics;

    // how each image / video in the bio is laid out (one choice per embed, in the order they appear in the bio)
    const embedSelects = Array.from({ length: CONFIG.MAX_EMBEDS }, (_, i) => {
      const sel = el('select', { class: 'dpc-select', 'aria-label': `Layout of image embed ${i + 1}` }, EMBED_CHOICES.map(([v, t]) => el('option', { value: v, text: t })));
      const saved = Array.isArray(base.bio_embeds) ? base.bio_embeds[i] : null;
      sel.value = EMBED_MODES.includes(saved) ? saved : 'left';
      return sel;
    });
    const embedRows = embedSelects.map((sel, i) => el('div', { class: 'dpc-embed-row' }, el('span', { text: `Embed ${i + 1}` }), sel));
    const embedNone = el('div', { class: 'dpc-hint', text: `${suggest ? 'The' : 'Your'} bio has no image embeds yet (!post #123 or !asset #123).` });
    const embedModes = () => embedSelects.map((sel) => sel.value);
    const updateEmbedRows = () => {
      const n = Math.min(embedCount(bio.value), CONFIG.MAX_EMBEDS);
      embedRows.forEach((r, i) => { r.style.display = i < n ? '' : 'none'; });
      embedNone.style.display = n ? 'none' : '';
    };
    bio.addEventListener('input', updateEmbedRows);
    updateEmbedRows();

    const layoutSel = el('select', { class: 'dpc-select', 'aria-label': 'Profile layout' }, LAYOUT_CHOICES.map(([v, t]) => el('option', { value: v, text: t })));
    layoutSel.value = layoutOf(base);
    const sideSel = el('select', { class: 'dpc-select', 'aria-label': 'Statistics position' }, STATS_SIDE_CHOICES.map(([v, t]) => el('option', { value: v, text: t })));
    sideSel.value = base.stats_side === 'left' ? 'left' : 'right';
    const layoutNote = el('div', { class: 'dpc-hint' });
    const ratioSel = el('select', { class: 'dpc-select', 'aria-label': 'Banner shape' }, BANNER_RATIO_CHOICES.map(([v, t]) => el('option', { value: v, text: t })));
    ratioSel.value = BANNER_RATIOS[base.banner_ratio] ? base.banner_ratio : DEFAULT_BANNER_RATIO;
    // the top banner of the Discord layout: its shape, and which part of a taller picture shows
    const topRatioSel = el('select', { class: 'dpc-select', 'aria-label': 'Top banner shape' }, TOP_RATIO_CHOICES.map(([v, t]) => el('option', { value: v, text: t })));
    topRatioSel.value = TOP_RATIOS[base.banner_top_ratio] ? base.banner_top_ratio : DEFAULT_TOP_RATIO;
    const topYRange = el('input', { type: 'range', min: '0', max: '100', step: '1', value: String(topY(base.banner_top_y)), 'aria-label': 'Top banner position', class: 'dpc-range' });
    const topYText = el('span', { class: 'dpc-hint' });
    const updateTopY = () => { topYText.textContent = topYRange.value === '50' ? 'Middle' : topYRange.value === '0' ? 'Top' : topYRange.value === '100' ? 'Bottom' : `${topYRange.value}% down`; };
    topYRange.addEventListener('input', updateTopY);
    updateTopY();
    const shareFlags = el('input', { type: 'checkbox', checked: base.share_flag_count === true });
    // 2.2.0: the birthday. A private one is only remembered in this browser (nothing is sent to the server while it is not public).
    const bdayKept = Store.get('birthday.' + user.id, '');
    const bdayInput = el('input', { type: 'text', placeholder: 'dd/mm/yyyy', maxlength: '10', inputmode: 'numeric', autocomplete: 'off', 'aria-label': 'Birthday', style: { maxWidth: '140px' }, value: base.birthday ? Birthday.toText(base.birthday) : typeof bdayKept === 'string' ? bdayKept : '' });
    const bdayPublic = el('input', { type: 'checkbox', checked: base.birthday_public === true && !!base.birthday });
    const hideMedals = el('input', { type: 'checkbox', checked: base.hide_medals === true });
    const hideFeedback = el('input', { type: 'checkbox', checked: base.hide_feedback === true });
    const badgeOrder = suggest ? null : badgeOrderEditor(user, base);
    const adminTools = admin && !suggest ? adminBadgeTools(user) : null;
    const reason = suggest ? el('textarea', { class: 'dpc-sug-reason', maxlength: '300', 'aria-label': 'Reason for the edit', placeholder: 'Why should their profile look like this?' }) : null;
    const nameStyle = nameStyleSection(user, me, base);
    const outline = Outline.editor(base, me);
    // the banner fields follow the layout: one wide banner on top for the Discord profile, a banner on each side for the others
    const sideBanners = el('div', {});
    const topBanner = el('div', { class: 'dpc-top-fields' });
    const updateLayoutNote = () => {
      const layout = layoutSel.value;
      layoutNote.textContent = layout === 'simple'
        ? 'Simplistic: your profile sits in the left part of the page with the right banner beside it. A left banner moves it to the middle.'
        : layout === 'discord'
          ? 'Discord profile: one wide banner on top, your picture over its edge and your name below it. The side banners are not shown (they are kept for the other layouts).'
          : 'Steam profile: banners on both sides, highlighted posts under the bio. A banner you do not set leaves an empty space.';
      sideBanners.style.display = layout === 'discord' ? 'none' : '';
      topBanner.style.display = layout === 'discord' ? '' : 'none';
    };
    layoutSel.addEventListener('change', updateLayoutNote);

    const hlRows = Array.from({ length: CONFIG.MAX_HIGHLIGHTS }, (_, i) => {
      const id = el('input', { type: 'text', value: hl[i] && hl[i].post_id ? String(hl[i].post_id) : '', placeholder: 'Post ID', inputmode: 'numeric' });
      const text = el('textarea', { placeholder: 'Description (DText, no image embeds)', maxlength: String(CONFIG.CAPTION_MAX) });
      text.value = hl[i] ? hl[i].text || '' : '';
      return { id, text, node: el('div', { class: 'dpc-hl-edit' }, id, text) };
    });

    // 2.7.0: others may have put a look on this profile before its owner used the script. The owner starts from it or from nothing.
    const offered = !admin && me.community_profile && me.community_profile.profile ? me.community_profile : null;
    const offerBox = offered ? (() => {
      const what = offered.community ? 'a community profile' : 'a temporary profile';
      const choose = (choice) => renderEditor(body, user, passkey, { ...me, profile: choice === 'adopt' ? offered.profile : null, offer_choice: choice }, status);
      const button = (text, choice, primary) => el('button', { type: 'button', class: `dpc-btn${primary ? ' dpc-primary' : ''}`, text, onclick: () => choose(choice) });
      const leftOut = Array.isArray(offered.left_out) && offered.left_out.length ? ` Left out because it needs Contributor level or above: ${offered.left_out.join(', ')}.` : '';
      const [title, text, buttons] = me.offer_choice === 'adopt'
        ? ['Starting from what others made', `The fields below are filled in with it. Change what you like, then press Save to make it yours.${leftOut}`, [button('Start from scratch instead', 'scratch')]]
        : me.offer_choice === 'scratch'
          ? ['Starting from scratch', `Visitors still see ${what} until you press Save.`, [button('Use it after all', 'adopt')]]
          : ['People already made a profile for you', `Before you used the script, others gave your profile ${what} (open "View my profile" to see it). Do you want to start from it, or from scratch? Visitors keep seeing it until you press Save.`, [button('Start from it', 'adopt', true), button('Start from scratch', 'scratch')]];
      return el('div', { class: 'dpc-offer', role: 'note' }, el('strong', { text: title }), el('div', { text }), el('div', { class: 'dpc-actions' }, buttons));
    })() : null;

    const statusBox = el('div', { class: 'dpc-status' });
    const saveBtn = el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: suggest ? 'Send the suggestion' : 'Save' });
    const clearBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Remove my customization' });
    const forgetBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Forget passkey on this browser' });

    const gate = me.can_bgm
      ? el('span', { class: 'dpc-badge', text: `${me.level_string || 'Media allowed'}: GIFs and background music unlocked` })
      : el('span', { class: 'dpc-badge', text: `${me.level_string || (suggest ? 'Their level' : 'Your level')}: GIFs and background music need Contributor or above` });
    const openMode = !passkey && !admin && me.verified === false ? el('span', { class: 'dpc-badge', text: 'Passkey verification is switched off right now' }) : null;
    // Editor mode: who is being edited, and what saving does to them.
    const adminHead = suggest ? el('div', {},
      el('p', {}, gate, ' ', 'Suggesting an edit for ', el('b', { text: user.name || `user #${user.id}` }), ' ', el('a', { href: `/users/${user.id}`, text: 'View profile' })),
      el('p', { class: 'dpc-hint', text: `Change what you like and give a reason at the bottom. Everybody with a passkey can vote for ${TagRules.span(me.days || TagRules.votes.suggest_days)}; with a score of ${me.need || TagRules.votes.suggest_need} (upvotes minus downvotes) it goes on their profile. Pictures and posts must be rated general or sensitive. If they start using the script, their own profile takes over.` })
    ) : admin ? el('div', {},
      el('p', {}, el('span', { class: 'dpc-badge', text: 'Editor mode' }), ' ', el('b', { text: user.name || `user #${user.id}` }), ` (user #${user.id}) `, el('a', { href: `/users/${user.id}`, text: 'View profile' })),
      el('p', { class: 'dpc-hint', text: !me.exists
        ? 'This person has no profile yet. What you save becomes a temporary profile: only you can change it, and it steps aside as soon as the person makes a profile of their own.'
        : me.temp
          ? 'This is a temporary profile. Only you can change it, and it steps aside as soon as the person makes a profile of their own.'
          : 'This person has a profile of their own. What you save here replaces what is saved.' + (me.disabled ? ' It is switched off right now, so visitors do not see it.' : '') })
    ) : null;

    // A pause after a report (1.9.0): the admin stopped this profile's editing for some hours until a picture is fixed.
    const pausedUntil = Number(me.limited_until) || 0;
    const paused = !admin && pausedUntil * 1000 > Date.now();
    const pausedNote = paused ? el('p', { class: 'dpc-status dpc-warn', text: `Your profile editing is paused until ${when(pausedUntil)}${me.limit_reason ? ` (${me.limit_reason})` : ''}, because a picture of yours was reported (missing or wrong rating or tags). Fix the rating and tags of that post or asset, then come back after the pause.` }) : null;
    if (paused) saveBtn.disabled = true;

    saveBtn.addEventListener('click', async () => {
      const problems = [];
      const nameRead = nameStyle.read();
      if (nameRead.error) problems.push(`Name style: ${nameRead.error}`);
      if (bio.value.length > CONFIG.BIO_MAX) problems.push(`The bio is too long (max ${CONFIG.BIO_MAX} characters).`);
      if (embedCount(bio.value) > CONFIG.MAX_EMBEDS) problems.push(`The bio can have at most ${CONFIG.MAX_EMBEDS} image embeds.`);
      // an editor key must never end up in a saved profile (the server refuses it too)
      if (EditorMode.find([bio.value, ...hlRows.map((r) => r.text.value)].join('\n'))) problems.push('The text contains something that looks like an editor key. Remove it before saving.');
      for (const p of pics) {
        const v = p.input.value.trim();
        if (v && !parseSourceText(v)) problems.push(`${p.what}: write it as post #123 or asset #123 (or paste the address of the post / asset page).`);
      }
      let bday = null;
      if (!admin) {
        const bt = bdayInput.value.trim();
        if (bt) {
          bday = Birthday.parse(bt);
          if (!bday) problems.push('Birthday: write a real date as day/month/year, like 24/03/2001 (not in the future).');
        } else if (bdayPublic.checked) problems.push('Birthday: write your birthday, or untick "Show it publicly".');
      }
      if (reason && !reason.value.trim()) problems.push('Write a reason for the edit (at the bottom).');
      if (problems.length) return setStatus(statusBox, problems.join('\n'), 'bad');

      const highlights = hlRows
        .map((r) => ({ post_id: r.id.value.trim().replace(/^#/, ''), text: r.text.value.trim() }))
        .filter((h) => h.post_id !== '');

      saveBtn.disabled = true;
      // Each picture is looked up on Danbooru: that gives the direct file address (and checks that the post / asset can be used).
      setStatus(statusBox, 'Looking up your pictures on Danbooru...');
      const picked = {}; // key -> { url, src } | 'keep' | 'clear'
      for (const p of pics) {
        if (p.input.disabled) { picked[p.key] = 'keep'; continue; }
        const text = p.input.value.trim();
        if (text) {
          const r = await resolveSource(text, p.kind, p.what);
          if (!r.ok) problems.push(r.message);
          else picked[p.key] = { url: r.url, src: sourceKey(r.src) };
        } else picked[p.key] = p.legacy && p.keepLegacy ? 'keep' : 'clear';
      }
      if (problems.length) {
        saveBtn.disabled = false;
        return setStatus(statusBox, problems.join('\n'), 'bad');
      }
      const urlOf = (key) => (picked[key] && picked[key].url) || (picked[key] === 'keep' ? base[key] || '' : '');
      // Animated WebP / PNG look like normal pictures by their name: ask Danbooru, and remember the answer in the profile.
      setStatus(statusBox, 'Checking your pictures...');
      const animated = {};
      for (const [flag, key] of [['pfp_animated', 'pfp'], ['banner_left_animated', 'banner_left'], ['banner_right_animated', 'banner_right'], ['banner_top_animated', 'banner_top']]) {
        if (picked[key] !== 'keep' && await isAnimatedImage(urlOf(key))) animated[flag] = true;
        else if (picked[key] === 'keep' && base[flag] === true) animated[flag] = true;
      }
      let flagCount = null;
      if (!admin && shareFlags.checked) { // the flag count is the owner's own business: an admin edit keeps whatever is saved
        setStatus(statusBox, 'Reading your flag count...');
        flagCount = await readOwnFlagCount(user.id);
        if (flagCount === null) {
          saveBtn.disabled = false;
          return setStatus(statusBox, 'Could not read your flag count from your Danbooru profile, so nothing was saved. Untick "Show my flag count" or try again.', 'bad');
        }
      }

      const profile = {
        ...base,
        bio: bio.value.trim(),
        highlights,
        banner_ratio: ratioSel.value,
        layout: layoutSel.value,
        stats_side: sideSel.value,
      };
      delete profile.banner_top_ratio;
      delete profile.banner_top_y;
      if (topRatioSel.value !== DEFAULT_TOP_RATIO) profile.banner_top_ratio = topRatioSel.value;
      if (Number(topYRange.value) !== 50) profile.banner_top_y = Number(topYRange.value);
      for (const p of pics) {
        const r = picked[p.key];
        if (r === 'keep') continue; // untouched (an old link, or music you cannot change yet): stays exactly as it is
        if (r === 'clear') { profile[p.key] = ''; delete profile[p.key + '_src']; continue; }
        profile[p.key] = r.url;
        profile[p.key + '_src'] = r.src;
      }
      const modes = embedModes().slice(0, Math.min(embedCount(bio.value), CONFIG.MAX_EMBEDS));
      if (modes.some((m) => m !== 'left')) profile.bio_embeds = modes;
      else delete profile.bio_embeds;
      if (!profile.banner_top) delete profile.banner_top; // only there when one is set
      for (const flag of ['pfp_animated', 'banner_left_animated', 'banner_right_animated', 'banner_top_animated']) delete profile[flag];
      Object.assign(profile, animated);
      delete profile.name_style;
      delete profile.name_css;
      if (nameRead.style) profile.name_style = nameRead.style;
      if (nameRead.style === 'custom') profile.name_css = nameRead.css;
      delete profile.pfp_outline;
      delete profile.pfp_effect;
      delete profile.pfp_effect_color;
      delete profile.pfp_shape;
      const look = outline.read();
      if (look.colour) profile.pfp_outline = look.colour;
      if (look.effect) profile.pfp_effect = look.effect;
      if (look.effectColour) profile.pfp_effect_color = look.effectColour;
      if (look.shape !== 'circle') profile.pfp_shape = look.shape;
      delete profile.hide_medals;
      delete profile.hide_feedback;
      if (hideMedals.checked) profile.hide_medals = true;
      if (hideFeedback.checked) profile.hide_feedback = true;
      delete profile.badge_order;
      const orderRead = badgeOrder ? badgeOrder.read() : base.badge_order;
      if (orderRead) profile.badge_order = orderRead;
      if (!admin) {
        delete profile.birthday;
        delete profile.birthday_public;
        if (bday && bdayPublic.checked) Object.assign(profile, { birthday: bday.iso, birthday_public: true });
        Store.set('birthday.' + user.id, bday ? Birthday.toText(bday.iso) : ''); // remembered in this browser only
        delete profile.share_flag_count;
        delete profile.flag_count;
        if (flagCount !== null) Object.assign(profile, { share_flag_count: true, flag_count: flagCount });
      }
      setStatus(statusBox, suggest ? 'Sending...' : 'Saving...');
      if (suggest) {
        const sent = await TagBadges.ask(suggest, '/api/suggest/create', { target_id: user.id, target_name: user.name || undefined, profile, reason: reason.value.trim() }, passkey);
        saveBtn.disabled = false;
        if (sent.data && sent.data.ok) {
          saveBtn.disabled = true;
          Nav.refreshCount(true);
          setStatus(statusBox, `Sent. Everybody can vote on it for ${TagRules.span(sent.data.days || me.days || TagRules.votes.suggest_days)}.`, 'ok');
          statusBox.append(el('div', { class: 'dpc-actions' }, el('button', { type: 'button', class: 'dpc-btn', text: 'Open update requests', onclick: () => openProfileRequests(sent.data.id) })));
        } else if (sent.data && sent.data.errors) setStatus(statusBox, sent.data.errors.join('\n'), 'bad');
        else setStatus(statusBox, errMsg(sent), 'bad');
        return;
      }
      const res = admin
        ? await server('POST', '/api/editor/save', { token: admin.token, user_id: user.id, user_name: user.name || undefined, profile })
        : await server('POST', '/api/profile', { user_id: user.id, user_name: user.name || undefined, passkey: passkey || undefined, profile, ...(offered && me.offer_choice === 'adopt' ? { adopt: true } : {}) });
      saveBtn.disabled = false;
      if (res.data && res.data.ok) NameStyles.forget(user.id); // everybody's next look at this name asks the server again
      if (res.data && res.data.ok && admin) {
        setStatus(statusBox, res.data.changed ? 'Saved. Reload the profile page to see it.' : 'Nothing changed.', 'ok');
        Object.assign(me, { profile: res.data.profile, exists: true, temp: res.data.temp === true });
        if (adminTools) adminTools.afterSave(profile); // the person's medals are read from Danbooru right after the save
      } else if (res.data && res.data.ok) {
        setStatus(statusBox, res.data.changed ? 'Saved. Reload your profile page to see it.' : 'Nothing changed.', 'ok');
        const me2 = { ...me, profile: res.data.profile, can_gif: res.data.can_gif, can_bgm: res.data.can_bgm, community_profile: null };
        if (offerBox) offerBox.remove(); // it is their own profile now
        // the numbers for the medals go along with the profile update: always after a change of the flag count, otherwise only when they are old
        const flagsChanged = !!(me.profile && me.profile.share_flag_count) !== !!profile.share_flag_count || (me.profile || {}).flag_count !== profile.flag_count;
        BadgeData.refreshOwn({ profile, passkey: passkey || undefined, force: flagsChanged }).catch(() => {});
        Object.assign(me, me2);
      } else if (admin && res.status === 401) {
        EditorMode.off();
        setStatus(statusBox, 'The editor session has ended. Enter the key again (type it in the bio box of your own editor and press "Preview bio").', 'warn');
      } else if (res.data && (res.data.error === 'bad_passkey' || res.data.error === 'passkey_required')) {
        Passkeys.del(user.id);
        showUnlock(body, user, res.data.error === 'bad_passkey' ? 'That passkey is not valid any more. Enter it again.' : 'A passkey is needed now. Enter it again.', status);
      } else if (res.data && res.data.errors) {
        setStatus(statusBox, res.data.errors.join('\n'), 'bad');
      } else setStatus(statusBox, errMsg(res), 'bad');
    });

    clearBtn.addEventListener('click', async () => {
      if (!confirm('Remove your whole profile customization? (The site keeps a history, but you will start from nothing.)')) return;
      setStatus(statusBox, 'Removing...');
      const res = await server('POST', '/api/profile/delete', { user_id: user.id, passkey: passkey || undefined });
      if (res.data && res.data.ok) setStatus(statusBox, 'Your customization was removed.', 'ok');
      else setStatus(statusBox, errMsg(res), 'bad');
    });

    forgetBtn.addEventListener('click', () => {
      if (!confirm('Forget the passkey on this browser? You will need to paste it again (it cannot be sent again).')) return;
      Passkeys.del(user.id);
      showUnlock(body, user, undefined, status);
    });

    sideBanners.append(
      field('Left banner', bannerLPic.node, 'A post or asset too, tall and narrow. Shown in full quality.'),
      field('Right banner', bannerRPic.node),
      field('Banner shape', ratioSel, 'Width : height of the banners. They are as tall as your profile and never wider than their side of the page, so they keep their shape when the page is zoomed out.')
    );
    topBanner.append(
      field('Top banner', bannerTPic.node, 'A post or asset too, wide. Shown in full quality. Without one, a plain band in your outline colour is shown.'),
      field('Top banner shape', topRatioSel, 'Width : height.'),
      field('Banner position', el('div', { class: 'dpc-outline-row' }, topYRange, topYText), 'Which part of the picture shows when it is taller than the banner.')
    );
    updateLayoutNote();

    body.append(
      ...(offerBox ? [offerBox] : []),
      ...(pausedNote ? [pausedNote] : []),
      adminHead || el('p', {}, gate, ' ', openMode, openMode ? ' ' : null, el('a', { href: `/users/${user.id}`, text: 'View my profile' }), status && status.mode === 'manual' ? ' ' : null, status && status.mode === 'manual' ? el('a', { href: databaseUrl(), target: '_blank', rel: 'noopener', text: 'Profile database' }) : null),
      field('Bio (DText)', el('div', {}, bio, bioCount, el('div', { class: 'dpc-actions', style: { marginTop: '6px' } }, previewBtn), entryNote), 'Written in DText, rendered by Danbooru. Embed posts with !post #123 or !asset #123 (up to 3). Assets must be tagged first.'),
      preview,
      el('div', { class: 'dpc-field' }, el('label', { text: 'Image embeds in the bio' }), embedNone, ...embedRows, el('div', { class: 'dpc-hint', text: 'Embed 1 is the first !post / !asset in your bio, embed 2 the second... "Half width" embeds that follow each other sit side by side. Use Preview bio to see it.' })),
      el('h3', { text: 'Layout', style: { margin: '16px 0 8px' } }),
      field('Profile layout', layoutSel),
      layoutNote,
      field('Statistics position', sideSel, 'Which side of the bio the statistics are on.'),
      nameStyle.node,
      el('h3', { text: 'Pictures', style: { margin: '16px 0 8px' } }),
      field('Profile picture', pfpPic.node, 'Link a Danbooru post or asset: post #123, asset #123, or the address of its page. The script finds the picture by itself. An asset must be tagged first (open its page and press "Tag asset"). Shown as a small 360x360 version to save bandwidth (GIFs and animated WebP/PNG stay animated for Contributors and above).'),
      outline.node,
      sideBanners,
      topBanner,
      ...(admin ? [] : [
        el('h3', { text: 'Statistics', style: { margin: '16px 0 8px' } }),
        el('label', { class: 'dpc-radio' }, shareFlags, 'Show my flag count on my profile'),
        el('div', { class: 'dpc-hint', text: 'Your flag count is hidden on your profile by default (people who cannot see it natively see "hidden"). Ticking this shows just the number, without a link. It is read from your Danbooru profile each time you save.' }),
        field('Birthday', bdayInput, 'Written as day/month/year, like 24/03/2001.'),
        el('label', { class: 'dpc-radio' }, bdayPublic, 'Show it publicly'),
        el('div', { class: 'dpc-hint', text: 'Public: it is shown under your join date, you get the "Unc" medal for your age (20, 30, 40, 50), and on your birthday (and the day after) your profile picture wears a party hat everywhere and your profile throws confetti. The year is part of it, so people can work out your age. Not public: it stays in this browser only and is never sent anywhere.' }),
      ]),
      ...(suggest ? [] : [
        el('h3', { text: 'Medals and badges', style: { margin: '16px 0 8px' } }),
        el('label', { class: 'dpc-radio' }, hideMedals, admin ? 'Do not show their achievement medals on the profile' : 'Do not show my achievement medals on my profile'),
        el('label', { class: 'dpc-radio' }, hideFeedback, admin ? 'Do not show their feedback badges on the profile' : 'Do not show my feedback badges on my profile'),
        el('div', { class: 'dpc-hint', text: 'Medals and feedback badges are read from Danbooru by the script and shown above the statistics. Tag badges are hidden one by one in the "Tag badges" list further down.' }),
        badgeOrder.node,
      ]),
      el('h3', { text: 'Highlighted posts', style: { margin: '16px 0 8px' } }),
      el('div', { class: 'dpc-hint', style: { marginBottom: '6px' }, text: `Up to ${CONFIG.MAX_HIGHLIGHTS} posts, by post ID. Each can have a short description.` }),
      ...hlRows.map((r) => r.node),
      el('h3', { text: 'Background music', style: { margin: '16px 0 8px' } }),
      field('Music (a post or asset that is an mp4/webm)', bgmPic.node, me.can_bgm ? 'Only the sound is played. Visitors choose in their settings whether it plays automatically, asks first, or never plays. If its rating is one a visitor blurs, they get a warning before it plays.' : suggest ? 'Music needs the person to be Contributor or above.' : 'Locked until you reach Contributor level. If you were promoted recently, use "Level refresh" in Customizer setting.'),
      ...(suggest ? [
        el('h3', { text: 'Reason for the edit', style: { margin: '16px 0 8px' } }),
        reason,
      ] : admin ? [
        el('h3', { text: 'Medals and tag badges (read from Danbooru)', style: { margin: '16px 0 8px' } }),
        adminTools.node,
      ] : [
        el('h3', { text: 'Tag badges', style: { margin: '16px 0 8px' } }),
        tagBadgeEditor(user, passkey, me, (message) => { Passkeys.del(user.id); showUnlock(body, user, message, status); }),
      ]),
      el('div', { class: 'dpc-actions' }, saveBtn, admin ? null : clearBtn, !admin && Passkeys.get(user.id) ? forgetBtn : null),
      statusBox
    );
  }

  // =====================================================================
  // PROFILE UPDATE REQUESTS (suggested edits for people without the script)
  // =====================================================================

  const SUGGEST_PARAM = 'dpc_suggestion';
  const suggestPreviewUrl = (userId, id) => `/users/${Number(userId)}?${SUGGEST_PARAM}=${Number(id)}`;

  /** The menu buttons of a profile: "Suggest an edit" (people without the script) and "Show diff" (suggestions waiting). */
  function suggestNav(page, data) {
    const me = currentUser();
    const target = { id: page.userId, name: (page.nameLink && page.nameLink.textContent.trim()) || data.user_name || '' };
    if (data.suggest === true && me.id && me.id !== page.userId) Nav.addNamed('dpc-nav-suggest-edit', 'Suggest an edit', 'Propose a change to this profile: people vote on it', () => openSuggest(target));
    const n = Number(data.suggestions) || 0;
    if (n > 0) Nav.addNamed('dpc-nav-diff', n > 1 ? `Show diff (${n})` : 'Show diff', 'See this profile as it would look with the suggested edit', () => showSuggestions(target.id));
  }

  /** "Suggest an edit": the profile editor for somebody without the script, with a reason at the bottom. */
  function openSuggest(target) {
    const user = currentUser();
    if (!user.id) return Modal.open('Suggest an edit', el('p', { text: 'Log in to Danbooru first.' }));
    const body = Modal.open('Suggest an edit', el('p', { class: 'dpc-hint', text: 'Loading...' }));
    (async () => {
      const status = await loadStatus();
      const start = async (passkey) => {
        body.replaceChildren(el('p', { class: 'dpc-hint', text: 'Loading...' }));
        const res = await TagBadges.ask(user, '/api/suggest/draft', { target_id: target.id, target_name: target.name || undefined }, passkey);
        const d = res.data;
        if (burPasskeyProblem(res) || (d && d.error === 'verification_required')) {
          if (d.error === 'bad_passkey') Passkeys.del(user.id);
          return showUnlock(body, user, d.error === 'bad_passkey' ? 'That passkey is not valid any more. Enter it again.' : 'Suggesting an edit needs your passkey.', status, start);
        }
        if (!(d && d.ok)) return body.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) }));
        if (d.open_by_you) {
          return body.replaceChildren(el('p', { text: 'You already have a suggestion waiting on this profile. To make a new one, cancel it in the update requests.' }),
            el('div', { class: 'dpc-actions' }, el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: 'Open update requests', onclick: () => openProfileRequests(d.open_by_you) })));
        }
        Assets.seed(d.assets);
        renderEditor(body, { id: target.id, name: d.user_name || target.name || null }, passkey,
          { profile: d.profile || {}, can_gif: d.can_gif, can_bgm: d.can_bgm, level_string: d.level_string, exists: !!d.profile, need: d.need, days: d.days }, status, { suggest: user });
      };
      const key = Passkeys.get(user.id);
      if (key || (status && status.verification === 'off')) start(key);
      else showUnlock(body, user, 'Suggesting an edit needs your passkey.', status, start);
    })();
    return body;
  }

  /** Text that may be long: its first line, with the rest one click away. */
  function suggestText(text) {
    const t = String(text || '');
    if (!t) return 'none';
    if (t.length <= 90 && !t.includes('\n')) return el('span', { class: 'dpc-sug-text', text: t });
    return el('details', { class: 'dpc-sug-text' }, el('summary', { text: `${t.split('\n')[0].slice(0, 70)}...` }), el('div', { text: t }));
  }

  /** A picture or the music: a link to its post or asset (or to the file, for an old direct link). */
  function suggestFile(profile, key) {
    const url = profile[key];
    if (!url) return 'none';
    const src = parseSourceText(profile[key + '_src']);
    return el('a', { href: src ? `/${src.type === 'post' ? 'posts' : 'media_assets'}/${src.id}` : url, target: '_blank', rel: 'noopener', text: src ? sourceLabel(src) : 'the file' });
  }

  const SUGGEST_GROUPS = [
    ['Bio', ['bio'], (p) => suggestText(p.bio)],
    ['Image layout in the bio', ['bio_embeds'], (p) => (p.bio_embeds || []).join(', ') || 'default'],
    ['Profile picture', ['pfp', 'pfp_src'], (p) => suggestFile(p, 'pfp')],
    ['Left banner', ['banner_left', 'banner_left_src'], (p) => suggestFile(p, 'banner_left')],
    ['Right banner', ['banner_right', 'banner_right_src'], (p) => suggestFile(p, 'banner_right')],
    ['Banner shape', ['banner_ratio'], (p) => p.banner_ratio || DEFAULT_BANNER_RATIO],
    ['Top banner', ['banner_top', 'banner_top_src'], (p) => suggestFile(p, 'banner_top')],
    ['Top banner shape and position', ['banner_top_ratio', 'banner_top_y'], (p) => `${p.banner_top_ratio || DEFAULT_TOP_RATIO}, ${topY(p.banner_top_y)}% down`],
    ['Background music', ['bgm', 'bgm_src'], (p) => suggestFile(p, 'bgm')],
    ['Highlighted posts', ['highlights'], (p) => {
      const list = Array.isArray(p.highlights) ? p.highlights : [];
      if (!list.length) return 'none';
      return el('span', {}, list.flatMap((h, i) => [i ? ', ' : null, el('a', { href: `/posts/${Number(h.post_id)}`, target: '_blank', rel: 'noopener', text: `post #${Number(h.post_id)}` }), h.text ? ` (${h.text})` : null]));
    }],
    ['Layout', ['layout'], (p) => ({ simple: 'Simplistic', discord: 'Discord profile', steam: 'Steam profile' })[layoutOf(p)]],
    ['Statistics position', ['stats_side'], (p) => (p.stats_side === 'left' ? 'left of the bio' : 'right of the bio')],
    ['Picture shape', ['pfp_shape'], (p) => Outline.SHAPES.find(([v]) => v === Outline.shape(p.pfp_shape))[1]],
    ['Picture outline', ['pfp_outline', 'pfp_effect', 'pfp_effect_color'], (p) => [p.pfp_outline, p.pfp_effect, p.pfp_effect_color && `effect in ${p.pfp_effect_color}`].filter(Boolean).join(', ') || 'none'],
    ['Name style', ['name_style', 'name_css'], (p, userId) => {
      if (p.name_style === 'custom' && p.name_css) return suggestText(NameCss.toText(p.name_css, userId));
      return p.name_style === 'gradient' ? 'Gradient' : 'Default';
    }],
  ];

  /** "Profile picture: none → post #1", one line for everything a suggestion changes. */
  function suggestChanges(s) {
    const before = s.before || {};
    const after = { ...before, ...s.changes };
    return SUGGEST_GROUPS
      .filter(([, fields]) => fields.some((f) => f in s.changes && JSON.stringify(s.changes[f] ?? null) !== JSON.stringify(before[f] ?? null)))
      .map(([label, , show]) => el('div', {}, el('strong', { text: `${label}: ` }), show(before, s.target_id), el('span', { class: 'dpc-bur-arrow', 'aria-label': 'becomes', text: ' → ' }), show(after, s.target_id)));
  }

  /** The profile data of a page with a suggestion applied, for looking at it. */
  function suggestedData(data, s, userId) {
    const profile = { ...(data.profile || {}) };
    for (const [field, value] of Object.entries(s.changes || {})) {
      if (value === null) delete profile[field];
      else profile[field] = value;
    }
    const base = data.profile ? data : { ok: true, user_id: userId, badges: data.badges || null, medal_defs: data.medal_defs || [], tag_badges: data.tag_badges || [], has_progress: data.has_progress === true };
    // `empty`: it is nobody's real profile, so there are no comments or friend buttons on it
    return { ...base, profile, can_gif: true, can_bgm: true, temp: false, empty: true, preview: s };
  }

  /** The note at the top of a previewed profile. */
  function suggestPreviewBar(s, userId) {
    return el('div', { class: 'dpc-sug-preview' },
      el('strong', { text: 'Preview of a suggested edit' }),
      el('span', {}, ' by ', nameLink(s.author_id, s.author_name), ` · score ${s.score}, needs ${s.need} · ${burTimeLeft(s.ends_at)}`),
      el('div', { class: 'dpc-hint', text: `Reason: ${s.reason}` }),
      el('div', { class: 'dpc-sug-changes' }, suggestChanges(s)),
      el('div', { class: 'dpc-actions' },
        el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: 'Vote', onclick: () => openProfileRequests(s.id) }),
        el('a', { class: 'dpc-btn', href: `/users/${Number(userId)}`, text: 'Stop preview' })));
  }

  /** "Show diff": one suggestion is previewed at once, several are listed to choose from. */
  async function showSuggestions(userId) {
    const res = await server('GET', `/api/suggest?target=${Number(userId)}`);
    const open = res.data && res.data.ok ? res.data.open : null;
    if (open && open.length === 1) return location.assign(suggestPreviewUrl(userId, open[0].id));
    if (!open || !open.length) return Modal.open('Suggested edits', el('p', { class: open ? 'dpc-hint' : 'dpc-status dpc-bad', text: open ? 'No suggestion is waiting on this profile any more.' : errMsg(res) }));
    return Modal.open('Suggested edits', el('p', { class: 'dpc-hint', text: 'Pick one to see the profile with it.' }),
      ...Paging.of(open.map((s) => el('div', { class: 'dpc-bur-card dpc-sug-card' },
        el('div', { class: 'dpc-bur-head' }, el('span', {}, 'By ', nameLink(s.author_id, s.author_name)), el('span', { class: 'dpc-bur-state', text: `score ${s.score} · ${burTimeLeft(s.ends_at)}` })),
        el('div', { class: 'dpc-sug-changes' }, suggestChanges(s)),
        el('div', { class: 'dpc-hint', text: `Reason: ${s.reason}` }),
        el('div', { class: 'dpc-actions' }, el('a', { class: 'dpc-btn', href: suggestPreviewUrl(userId, s.id), text: 'Preview on the profile' })))), 'dpc-bur-cards'));
  }

  /** The "Profile Update Requests" window. `focus`: the number of a suggestion to show. */
  function openProfileRequests(focus) {
    const user = currentUser();
    if (!user.id) return Modal.open('Profile update requests', el('p', { text: 'Log in to Danbooru first.' }));
    if (!serverConfigured()) return Modal.open('Profile update requests', el('p', { text: 'The script does not know its server yet. Put your server address in CONFIG.SERVER (see the setup guide).' }));
    let content = el('div', { class: 'dpc-bur-content' });
    const listTab = el('button', { type: 'button', class: 'dpc-btn', text: 'Customized profiles' });
    const askTab = el('button', { type: 'button', class: 'dpc-btn', text: 'Update requests' });
    const go = (which) => {
      listTab.classList.toggle('dpc-on', which === 'list');
      askTab.classList.toggle('dpc-on', which === 'requests');
      const box = el('div', { class: 'dpc-bur-content' });
      content.replaceWith(box);
      content = box;
      if (which === 'list') suggestProfileList(content);
      else suggestRequests(content, user, focus);
    };
    listTab.addEventListener('click', () => go('list'));
    askTab.addEventListener('click', () => go('requests'));
    const intro = el('div', { class: 'dpc-hint' });
    const writeIntro = () => {
      TagRules.get(); // the owner's numbers
      intro.textContent = `For people who do not use the script: open their profile and press "Suggest an edit". Everybody with a passkey votes for ${TagRules.span(TagRules.votes.suggest_days)}, and with a score of ${TagRules.votes.suggest_need} (upvotes minus downvotes) it goes on the profile.`;
    };
    writeIntro();
    TagRules.load().then(writeIntro);
    const body = Modal.open('Profile update requests', intro,
      el('div', { class: 'dpc-actions dpc-tabs' }, listTab, askTab), content);
    Nav.refreshCount(true);
    go('requests');
    return body;
  }

  /** The profiles of people without the script that were customized. */
  function suggestProfileList(box) {
    const rows = el('div', { class: 'dpc-bur-list' });
    const note = el('div', { class: 'dpc-status' });
    const load = async (n) => {
      const per = Paging.per();
      setStatus(note, 'Loading...');
      const res = await server('GET', `/api/suggest/profiles?offset=${(n - 1) * per}&per=${per}`);
      if (!(res.data && res.data.ok)) return setStatus(note, errMsg(res), 'bad');
      setStatus(note, res.data.total ? '' : 'Nobody without the script has a customized profile yet.');
      rows.replaceChildren(...res.data.profiles.map((p) => el('div', { class: 'dpc-bur-item' }, el('div', { class: 'dpc-bur-row' },
        el('span', { class: 'dpc-bur-side' }, nameLink(p.user_id, p.user_name)),
        el('span', { class: 'dpc-hint', text: `${p.community ? 'Community profile' : 'Temporary profile'}${p.open ? ` · ${p.open} request${p.open === 1 ? '' : 's'} open` : ''} · changed ${when(p.updated_at)}` })))));
      bar.draw({ page: n, pages: Math.max(1, Math.ceil(res.data.total / per)), total: res.data.total });
      Levels.paintIn(rows).catch(() => {});
    };
    const bar = Paging.bar(load);
    box.replaceChildren(rows, note, bar.node);
    load(1);
  }

  async function suggestRequests(box, user, focus) {
    box.replaceChildren(el('p', { class: 'dpc-hint', text: 'Loading the requests...' }));
    let res = await TagBadges.ask(user, '/api/suggest/list', {});
    let canVote = true;
    let notice = null;
    if (!(res.data && res.data.ok) && burPasskeyProblem(res)) {
      canVote = false;
      notice = el('p', { class: 'dpc-status dpc-warn', text: `${BUR_UNLOCK_TEXT} Until then you can only look.` });
      res = await server('GET', '/api/suggest');
    }
    if (!(res.data && res.data.ok)) return box.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) }));
    const card = (s) => {
      const node = el('div', { class: `dpc-bur-card dpc-sug-card dpc-bur-${s.status}${s.id === focus ? ' dpc-focus' : ''}`, 'data-suggestion': String(s.id) });
      const msg = el('div', { class: 'dpc-status' });
      const draw = () => {
        const open = s.status === 'open';
        const bar = el('div', { class: 'dpc-bur-votes' });
        for (const key of ['up', 'meh', 'down']) {
          const word = BUR_VOTE_WORDS[key];
          if (!open || !canVote) { bar.append(el('span', { class: 'dpc-bur-count', title: word, 'aria-label': `${word} ${s[key]}` }, burVoteIcon(key), el('span', { text: String(s[key]) }))); continue; }
          const b = el('button', { type: 'button', class: `dpc-btn dpc-vote-icon dpc-vote-${key}${s.my_vote === key ? ' dpc-on' : ''}`, title: word, 'aria-label': `${word} (${s[key]})`, 'aria-pressed': s.my_vote === key ? 'true' : 'false' }, burVoteIcon(key), el('span', { text: String(s[key]) }));
          b.addEventListener('click', async () => {
            bar.querySelectorAll('button').forEach((x) => { x.disabled = true; });
            const r = await TagBadges.ask(user, '/api/suggest/vote', { id: s.id, vote: key });
            draw();
            if (r.data && r.data.ok) { Object.assign(s, r.data); draw(); }
            else if (burPasskeyProblem(r) || (r.data && r.data.error === 'verification_required')) setStatus(msg, BUR_UNLOCK_TEXT, 'warn');
            else setStatus(msg, errMsg(r), 'bad');
          });
          bar.append(b);
        }
        bar.append(el('button', { type: 'button', class: 'dpc-btn dpc-bur-voters', text: 'Who voted', title: 'The names of the people who voted', onclick: () => burVoters(s, `Who voted on the edit for ${s.target_name || 'user #' + s.target_id}`, `/api/suggest/${Number(s.id)}/voters`) }));
        const cancel = open && s.mine ? el('button', { type: 'button', class: 'dpc-btn', text: 'Cancel my suggestion' }) : null;
        if (cancel) {
          cancel.addEventListener('click', async () => {
            if (!confirm('Cancel your suggestion? Its votes are dropped with it.')) return;
            cancel.disabled = true;
            const r = await TagBadges.ask(user, '/api/suggest/cancel', { id: s.id });
            if (r.data && r.data.ok) { Nav.refreshCount(true); suggestRequests(box, user); }
            else { cancel.disabled = false; setStatus(msg, errMsg(r), 'bad'); }
          });
        }
        node.replaceChildren(...[
          el('div', { class: 'dpc-bur-head' }, el('strong', {}, nameLink(s.target_id, s.target_name)), el('span', { class: 'dpc-bur-state', text: open ? `Voting open, ${burTimeLeft(s.ends_at)}` : s.status === 'applied' ? 'Accepted: it is on the profile' : `Not accepted (score under ${s.need})` })),
          el('div', { class: 'dpc-sug-changes' }, suggestChanges(s)),
          el('div', { class: 'dpc-hint', text: `Reason: ${s.reason}` }),
          el('div', { class: 'dpc-hint' }, 'Suggested by ', nameLink(s.author_id, s.author_name)),
          el('div', { class: 'dpc-hint', text: open ? `Score ${s.score}; it needs ${s.need} when the week ends (upvotes minus downvotes).` : `Final score ${s.score}.` }),
          bar,
          open ? el('div', { class: 'dpc-actions' }, el('a', { class: 'dpc-btn', href: suggestPreviewUrl(s.target_id, s.id), text: 'Preview on their profile' }), cancel) : null,
          msg,
        ].filter(Boolean));
      };
      draw();
      return node;
    };
    const cardOf = Paging.once(card);
    const paged = (items) => {
      const list = Paging.list('dpc-bur-cards', (page) => page.map(cardOf));
      list.set(items);
      const at = items.findIndex((s) => s.id === focus);
      if (at > 0) list.show(at);
      return items.length ? [list.box, list.node] : [];
    };
    const { open, decided } = res.data;
    box.replaceChildren(...[
      notice,
      open.length ? null : el('p', { class: 'dpc-hint', text: 'No update request is waiting. Open the profile of somebody without the script and press "Suggest an edit".' }),
      ...paged(open),
      decided.length ? el('h3', { class: 'dpc-bur-h', text: 'Decided in the last 7 days' }) : null,
      ...paged(decided),
    ].filter(Boolean));
    Levels.paintIn(box).catch(() => {});
    const focused = $('.dpc-sug-card.dpc-focus', box);
    if (focused && focused.scrollIntoView) focused.scrollIntoView({ block: 'nearest' });
  }

  // ---------------------------------------------------------------- settings window

  function openSettings() {
    const s = Settings.get();
    const user = currentUser();
    const group = (title, ...kids) => el('div', { class: 'dpc-group' }, el('div', { class: 'dpc-label', text: title }), kids);
    const radio = (name, value, label, current, onPick) => {
      const input = el('input', { type: 'radio', name, value, checked: current === value });
      input.addEventListener('change', () => onPick(value));
      return el('label', { class: 'dpc-radio' }, input, label);
    };

    const enabled = el('input', { type: 'checkbox', checked: s.enabled });
    enabled.addEventListener('change', () => Settings.set({ enabled: enabled.checked }));

    const apiNav = el('input', { type: 'checkbox', checked: s.apiNav });
    apiNav.addEventListener('change', () => Settings.set({ apiNav: apiNav.checked }));

    const calendar = el('input', { type: 'checkbox', checked: s.showCalendar });
    calendar.addEventListener('change', () => {
      Settings.set({ showCalendar: calendar.checked });
      const root = $('#dpc-root');
      if (root) root.classList.toggle('dpc-hide-calendar', !calendar.checked);
      const tail = $('.dpc-tail');
      if (tail) tail.classList.toggle('dpc-hide-calendar', !calendar.checked);
    });

    const fullStats = el('input', { type: 'checkbox', checked: s.fullStats === true });
    fullStats.addEventListener('change', () => { Settings.set({ fullStats: fullStats.checked }); window.dispatchEvent(new Event('resize')); }); // the layout is worked out again

    const rounded = el('input', { type: 'checkbox', checked: s.rounded !== false });
    rounded.addEventListener('change', () => { Settings.set({ rounded: rounded.checked }); applyShape(); });
    const others = el('input', { type: 'checkbox', checked: s.restyleOthers !== false });
    others.addEventListener('change', () => Settings.set({ restyleOthers: others.checked }));
    const badgesBox = el('input', { type: 'checkbox', checked: s.showBadges !== false });
    badgesBox.addEventListener('change', () => Settings.set({ showBadges: badgesBox.checked }));
    const nameStylesBox = el('input', { type: 'checkbox', checked: s.nameStyles !== false });
    nameStylesBox.addEventListener('change', () => { Settings.set({ nameStyles: nameStylesBox.checked }); NameStyles.refresh(); });
    const nameMotionBox = el('input', { type: 'checkbox', checked: s.nameAnimations !== false });
    nameMotionBox.addEventListener('change', () => { Settings.set({ nameAnimations: nameMotionBox.checked }); NameStyles.refresh(); });

    // ---- medals
    const medalStatus = el('div', { class: 'dpc-status' });
    const medalBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Refresh my medals now' });
    medalBtn.addEventListener('click', async () => {
      if (!user.id) return setStatus(medalStatus, 'Log in to Danbooru first.', 'warn');
      medalBtn.disabled = true;
      setStatus(medalStatus, 'Reading your numbers from Danbooru...');
      try {
        const b = await BadgeData.refreshOwn({ force: true });
        if (BadgeUI.current && BadgeUI.current.own && b) BadgeUI.current.render(b);
        setStatus(medalStatus, b ? 'Done. Your medals and feedback badges were updated.' : 'Nothing was sent.', b ? 'ok' : 'warn');
      } catch (e) {
        setStatus(medalStatus, e && e.message ? e.message : 'Could not update your medals.', 'bad');
      }
      medalBtn.disabled = false;
    });

    // ---- blacklist and ratings
    const blOwn = el('input', { type: 'checkbox', checked: s.blacklistOwn !== false });
    blOwn.addEventListener('change', () => { Settings.set({ blacklistOwn: blOwn.checked }); applyGuardMode(); Guard.reapplyAll(); });
    const blText = el('textarea', { spellcheck: 'false', placeholder: '1boy -1girl\nproject_moon rating:e\ntrap ~rating:q ~rating:e', style: { minHeight: '90px' } });
    blText.value = s.blacklistText;
    const blStatus = el('div', { class: 'dpc-hint' });
    const blInfo = () => {
      const rules = Blacklist.rules.filter((r) => !r.skip).length;
      const own = Settings.get().blacklistText.trim() !== '';
      const from = own ? 'the box above' : Blacklist.source === 'none' ? '' : BLACKLIST_SOURCES[Blacklist.source] || '';
      let t = from ? `Using ${rules} rule${rules === 1 ? '' : 's'} from ${from}.` : user.id ? 'Your Danbooru blacklist has not been read yet (it is read when a profile opens).' : 'You are not logged in, so there is no Danbooru blacklist to read. Type one in the box above.';
      if (Blacklist.skipped.length) t += ` ${Blacklist.skipped.length} rule${Blacklist.skipped.length === 1 ? '' : 's'} use something the script cannot check (like user: or status:) and ${Blacklist.skipped.length === 1 ? 'is' : 'are'} skipped: ${Blacklist.skipped.slice(0, 3).join(' | ')}`;
      blStatus.textContent = t;
    };
    let blTimer = null;
    blText.addEventListener('input', () => {
      clearTimeout(blTimer);
      blTimer = setTimeout(() => {
        Settings.set({ blacklistText: blText.value });
        Blacklist.init();
        if (!blText.value.trim()) Blacklist.refresh().then(blInfo);
        blInfo();
        Guard.reapplyAll();
      }, 400);
    });
    if (Blacklist.source === 'none') { Blacklist.init(); Blacklist.refresh().then(blInfo); }
    blInfo();
    const blurBox = (rating) => {
      const input = el('input', { type: 'checkbox', checked: s.blurRatings.includes(rating) });
      input.addEventListener('change', () => {
        const now = Settings.get().blurRatings.filter((r) => r !== rating);
        if (input.checked) now.push(rating);
        Settings.set({ blurRatings: now });
        Guard.reapplyAll();
      });
      return el('label', { class: 'dpc-radio' }, input, `Blur ${RATING_NAMES[rating].toLowerCase()} pictures`);
    };

    const refreshStatus = el('div', { class: 'dpc-status' });
    const refreshBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Refresh my level now' });
    refreshBtn.addEventListener('click', async () => {
      const key = user.id ? Passkeys.get(user.id) : null;
      if (!user.id) return setStatus(refreshStatus, 'Log in to Danbooru first.', 'warn');
      refreshBtn.disabled = true;
      setStatus(refreshStatus, 'Checking your level on Danbooru...');
      // Without a saved passkey the server decides: it only asks for one while verification is on.
      const res = await server('POST', '/api/level/refresh', { user_id: user.id, passkey: key || undefined });
      refreshBtn.disabled = false;
      if (res.status === 401) return setStatus(refreshStatus, 'Open "Customize Profile" and unlock it with your passkey first.', 'warn');
      if (res.data && res.data.ok && res.data.queued) {
        setStatus(refreshStatus, res.data.message, res.data.can_bgm ? 'ok' : 'warn');
      } else if (res.data && res.data.ok) {
        setStatus(refreshStatus, `Your level is ${res.data.level_string || res.data.level}. ` + (res.data.can_bgm ? 'GIFs and background music are unlocked.' : 'GIFs and background music need Contributor or above.'), res.data.can_bgm ? 'ok' : 'warn');
      } else setStatus(refreshStatus, errMsg(res), 'bad');
    });

    const serverStatus = el('div', { class: 'dpc-status' });
    const pingBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Test connection' });
    pingBtn.addEventListener('click', async () => {
      if (!serverConfigured()) return setStatus(serverStatus, 'CONFIG.SERVER in the script is not set yet.', 'warn');
      setStatus(serverStatus, 'Connecting...');
      const res = await server('GET', '/api/health');
      if (!(res.data && res.data.ok)) return setStatus(serverStatus, errMsg(res), 'bad');
      const st = await loadStatus();
      const extra = st && st.mode === 'manual'
        ? `\nPasskey verification is ${st.verification}. Passkeys are sent ${st.auto ? 'automatically (within a minute or two)' : st.script_online ? 'automatically right now (about 5-15 minutes)' : 'by hand (1-3 business days)'}.`
        : '';
      setStatus(serverStatus, 'The profile server is reachable.' + extra, 'ok');
    });

    // ---- editor mode (shown only while this browser has an editor session)
    let editorGroup = null;
    if (EditorMode.token()) {
      const offStatus = el('div', { class: 'dpc-status' });
      const offBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Turn off editor mode on this browser' });
      offBtn.addEventListener('click', () => {
        EditorMode.off();
        offBtn.disabled = true;
        setStatus(offStatus, 'Editor mode is off on this browser.', 'ok');
      });
      editorGroup = group('Editor mode', el('div', { class: 'dpc-hint', text: 'Editor mode is on for this browser: other people\'s profiles have an "Edit this profile" button in the menu bar. It ends by itself after 30 days, or when the key is renewed.' }), el('div', { class: 'dpc-actions' }, offBtn), offStatus);
    }

    // ---- privacy (2.5.0): kept on the server, because it also decides what other people's visits to you record
    const anon = el('input', { type: 'checkbox', class: 'dpc-anon-box', disabled: true });
    const anonStatus = el('div', { class: 'dpc-status' });
    if (user.id && Social.key()) {
      Social.call('settings-read', {}).then((res) => {
        if (!(res.data && res.data.ok)) return Social.fail(anonStatus, res);
        anon.checked = res.data.settings.visit_private === true;
        anon.disabled = false;
      });
    } else setStatus(anonStatus, user.id ? 'Unlock your passkey in "Customize Profile" to use this. Without one your visits are anonymous anyway.' : 'Log in to Danbooru first.', 'warn');
    anon.addEventListener('change', async () => {
      anon.disabled = true;
      const res = await Social.call('settings', { visit_private: anon.checked });
      anon.disabled = false;
      if (res.data && res.data.ok) setStatus(anonStatus, 'Saved.', 'ok');
      else { anon.checked = !anon.checked; Social.fail(anonStatus, res); }
    });

    Modal.open(
      'Customizer setting',
      group('Profiles', el('label', { class: 'dpc-radio' }, enabled, 'Show other people\'s profile customizations'),
        el('label', { class: 'dpc-radio' }, calendar, 'Show the Danbooru Insights calendar on customized profiles'),
        el('label', { class: 'dpc-radio' }, apiNav, 'Show an "API" link (your API keys page) in the navigation bar'),
        el('label', { class: 'dpc-radio' }, rounded, 'Rounded corners (untick for square edges; profile pictures keep the shape their owner picked)'),
        el('label', { class: 'dpc-radio' }, others, 'Also use this profile layout (an empty one) on people who do not use the script'),
        el('label', { class: 'dpc-radio' }, badgesBox, 'Show achievement medals and feedback badges above the statistics'),
        el('label', { class: 'dpc-radio' }, fullStats, 'Always show all statistics (no "Show all statistics" button)')),
      group(
        'Names',
        el('div', { class: 'dpc-hint', text: 'How names look on Danbooru, everywhere they appear (posts, comments, forum, history ...). People pick a look for their own name in "Customize Profile".' }),
        el('div', { class: 'dpc-label', text: 'Names that have no look of their own', style: { marginTop: '8px' } }),
        radio('dpc-nmd', 'native', 'Danbooru\'s own colours, the default', s.nameDefault, (v) => { Settings.set({ nameDefault: v, nameDefaultChosen: true }); NameStyles.refresh(); }),
        radio('dpc-nmd', 'gradient', 'Rank gradient: every name in the two-colour gradient of its rank', s.nameDefault, (v) => { Settings.set({ nameDefault: v, nameDefaultChosen: true }); NameStyles.refresh(); }),
        el('div', { class: 'dpc-hint', text: 'This also applies to people who do not use the script.' }),
        el('label', { class: 'dpc-radio', style: { marginTop: '8px' } }, nameStylesBox, 'Show the custom name styles people chose for themselves'),
        el('label', { class: 'dpc-radio' }, nameMotionBox, 'Animations in names (flashing, moving and shaking)'),
        el('div', { class: 'dpc-status dpc-warn', text: 'If you use Danbooru\'s own custom CSS setting to style usernames, remove that username CSS from your Danbooru settings, or it can clash with these name styles.' })
      ),
      group(
        'Blacklist and ratings',
        el('label', { class: 'dpc-radio' }, blOwn, 'Use the script\'s own blacklist on profile pictures, banners, bio images, highlights, uploads and favorites'),
        el('div', { class: 'dpc-hint', text: 'Blacklisted pictures are not shown: a cover with an "Unblacklist" button sits there (and "Blacklist again" when you hover a picture you showed). Danbooru\'s own blacklist switches move to the bottom of the profile and the script follows them. Pictures without a post / asset link (old ones) are shown normally.' }),
        el('div', { class: 'dpc-label', text: 'My blacklist (optional)', style: { marginTop: '10px' } }),
        blText,
        el('div', { class: 'dpc-hint', text: 'Leave it empty to use your Danbooru blacklist (read from your account). Or type your own rules here, one per line: tags, -tag, ~tag, rating:e, wildcards like *_hair.' }),
        blStatus,
        el('div', { class: 'dpc-label', text: 'Rating blur', style: { marginTop: '10px' } }),
        blurBox('s'),
        blurBox('q'),
        blurBox('e'),
        el('div', { class: 'dpc-hint', text: 'Blurred pictures show their rating; click one to show it, or use "Show NSFW" at the bottom of a profile. Background music with a blurred rating asks before it plays.' })
      ),
      group(
        'Background music',
        radio('dpc-bgm', 'always', 'Always on (starts by itself)', s.bgmMode, (v) => Settings.set({ bgmMode: v })),
        radio('dpc-bgm', 'ask', 'Ask first (default)', s.bgmMode, (v) => Settings.set({ bgmMode: v })),
        radio('dpc-bgm', 'off', 'Always off', s.bgmMode, (v) => { Settings.set({ bgmMode: v }); if (v === 'off') Bgm.close(); })
      ),
      group(
        'Audio of videos in bios and highlights',
        radio('dpc-vid', 'always', 'Always on', s.videoAudioMode, (v) => Settings.set({ videoAudioMode: v })),
        radio('dpc-vid', 'ask', 'Ask first (default)', s.videoAudioMode, (v) => Settings.set({ videoAudioMode: v })),
        radio('dpc-vid', 'never', 'Never (each video has its own button to unmute it)', s.videoAudioMode, (v) => Settings.set({ videoAudioMode: v })),
        el('div', { class: 'dpc-hint', text: 'On a profile that has background music, videos always stay muted until you click their sound button.' })
      ),
      group('Privacy', el('label', { class: 'dpc-radio' }, anon, 'Browse profiles anonymously'),
        el('div', { class: 'dpc-hint', text: 'Your visits still count, but show as "Anonymous" in the other person\'s visitor list. In turn you do not see who visits you while this is on, and switching it off later reveals nothing from that time. Saved at once.' }), anonStatus),
      group('Medals', el('div', { class: 'dpc-hint', text: 'Your medals are worked out from the numbers on your Danbooru profile (uploads, approvals, post changes, ...). They are sent along when you save your profile and refreshed by themselves about twice a day when you open your own profile. The flag count is only used when you chose to share it in your profile.' }), el('div', { class: 'dpc-actions' }, medalBtn), medalStatus),
      group('Level refresh', el('div', { class: 'dpc-hint', text: 'GIFs and animated WebP/PNG (profile picture, banners) and background music are for Contributors and above. If you were promoted recently, refresh your level here.' }), el('div', { class: 'dpc-actions' }, refreshBtn), refreshStatus),
      group('Server', el('div', { class: 'dpc-hint', text: `Script version ${VERSION}. Server: ${serverConfigured() ? CONFIG.SERVER : 'not set up yet'}` }), el('div', { class: 'dpc-actions' }, pingBtn), serverStatus),
      editorGroup,
      el('div', { class: 'dpc-hint', text: 'Settings apply the next time a page or profile is opened (the calendar and corner switches apply right away).' })
    );
  }

  // =====================================================================
  // NAV BAR BUTTONS
  // =====================================================================

  // True when the element (and everything around it) is actually displayed, for example not hidden behind a phone menu button.
  function isShown(node) {
    for (let n = node; n && n !== document.documentElement; n = n.parentElement) {
      let display = '';
      try { display = getComputedStyle(n).display; } catch (e) { return true; }
      if (display === 'none') return false;
    }
    return true;
  }

  // Our items in Danbooru's navigation bar (2.2.0): one group button, "Profile Customizer", that rolls the script's buttons out to its side
  // (Customize Profile, Customizer setting, Badge Requests, Comments, Report, Edit this profile). The API link stays outside, and so does the
  // music player of a profile (a play / pause button is no use inside a closed menu).
  const Nav = {
    fly: null, // the strip that rolls out (a <span>): the group's buttons are inside it
    tail: null, // the last item of ours in the bar; the music player goes behind it
    group: null,
    inList: false,
    itemClass: '',
    base: '', // the class of Danbooru's own links, so ours look the same
    count: 0, // open votes in "Badge Requests (N)"
    suggestions: 0, // open ones in "Profile Update Requests (N)"

    /** A button inside the group. */
    add(node) {
      if (!this.fly || !this.fly.parentNode) return null;
      this.fly.append(node);
      return node;
    },
    /** An item that stays visible next to the group (the music player). */
    addPlayer(node) {
      if (!this.tail || !this.tail.parentNode) return null;
      const item = this.inList ? el('li', { class: this.itemClass }, node) : node;
      this.tail.after(item);
      this.tail = item;
      return item;
    },
    /** Opens or closes the strip (no argument = the other way). */
    toggle(open) {
      if (!this.fly || !this.group) return;
      const on = open === undefined ? !this.fly.classList.contains('dpc-open') : !!open;
      this.fly.classList.toggle('dpc-open', on);
      this.group.setAttribute('aria-expanded', on ? 'true' : 'false');
    },
    /** The "Edit this profile" item (admin editor mode only). */
    addEdit(fn) {
      if ($('.dpc-nav-edit')) return null;
      const a = el('a', { href: '#', class: `${this.base} dpc-nav dpc-nav-edit`.trim(), title: 'Edit this profile', text: 'Edit this profile', onclick: (e) => { e.preventDefault(); fn(); } });
      return this.add(a);
    },
    removeEdit() {
      $$('.dpc-nav-edit').forEach((a) => a.remove());
    },
    /** An item of ours with its own class (the "Report" button on somebody's profile). */
    addNamed(cls, label, title, fn) {
      if ($(`.${cls}`)) return null;
      const a = el('a', { href: '#', class: `${this.base} dpc-nav ${cls}`.trim(), title, text: label, onclick: (e) => { e.preventDefault(); fn(); } });
      return this.add(a);
    },
    removeNamed(cls) {
      $$(`.${cls}`).forEach((a) => a.remove());
    },

    /** Writes the number of open votes on "Badge Requests" and on the group button (nothing when there are none). */
    setCount(n) {
      this.count = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
      $$('.dpc-nav-bur').forEach((a) => { a.textContent = this.count ? `Badge Requests (${this.count})` : 'Badge Requests'; });
      $$('.dpc-nav-count').forEach((sp) => { sp.textContent = this.count ? ` (${this.count})` : ''; });
      $$('.dpc-bur-updates-tab').forEach((b) => { b.textContent = this.count ? `Update requests (${this.count})` : 'Update requests'; }); // the tab of the open window follows
    },
    setSuggestCount(n) {
      this.suggestions = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
      $$('.dpc-nav-suggest').forEach((a) => { a.textContent = this.suggestions ? `Profile Update Requests (${this.suggestions})` : 'Profile Update Requests'; });
    },
    /** Asks the server how many votes are open (at most every 5 minutes, unless `force`). */
    async refreshCount(force) {
      if (!serverConfigured() || !Settings.get().enabled) return; // switched off: no contact with the server at all
      const t = Math.floor(Date.now() / 1000);
      const saved = Store.get('burCount', null);
      if (saved && Number.isFinite(saved.n)) this.setCount(saved.n);
      if (saved && Number.isFinite(saved.s)) this.setSuggestCount(saved.s);
      if (!force && saved && t - (Number(saved.at) || 0) < 300) return;
      try {
        const res = await server('GET', '/api/bur/count?badges=1');
        if (res && res.data && res.data.ok && Number.isFinite(res.data.open)) {
          Store.set('burCount', { at: t, n: res.data.open, s: res.data.suggestions });
          this.setCount(res.data.open);
          this.setSuggestCount(res.data.suggestions);
        }
      } catch (e) { /* the number is a nicety */ }
    },
  };

  // The version button in the navigation bar (2.2.1): the version you run, the newest one, and an Update button when you are behind. The newest version is read
  // from the first lines of the script at the update address (a request to GitHub, at most every 6 hours; "Check again" asks at once). The Update button is a plain
  // link to that address, which has no commit code in it, so it always gives the newest copy; your userscript manager shows its install page.
  const SCRIPT_VERSION = VERSION; // the same number as @version in the header (a test keeps them equal); used when the manager does not tell
  const Version = {
    CACHE_SECONDS: 6 * 3600,
    OPEN_SECONDS: 5 * 60,
    latest: null, // the newest version found (text) or null
    state: 'idle', // idle | checking | ok | failed
    button: null, // the item in the navigation bar
    pop: null, // the little window
    onDoc: null,
    running: null,

    /** The version of this copy of the script. */
    mine() {
      try {
        const v = GM_info && GM_info.script && GM_info.script.version;
        if (v && /^\d+(\.\d+){0,3}$/.test(String(v))) return String(v);
      } catch (e) { /* not provided */ }
      return SCRIPT_VERSION;
    },

    /** The address of the newest copy ('' when this copy was not given one). */
    url() {
      const ok = (u) => typeof u === 'string' && /^https:\/\/\S+$/.test(u) && !/YOUR-/.test(u);
      if (ok(CONFIG.UPDATE_URL)) return CONFIG.UPDATE_URL;
      try {
        const s = GM_info.script;
        for (const u of [s.downloadURL, s.updateURL]) if (ok(u)) return u;
      } catch (e) { /* not provided */ }
      return '';
    },

    /** 1 when version a is newer than b, -1 when older, 0 when the same (numbers separated by dots). */
    compare(a, b) {
      const x = String(a).split('.').map((n) => parseInt(n, 10) || 0);
      const y = String(b).split('.').map((n) => parseInt(n, 10) || 0);
      for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const d = (x[i] || 0) - (y[i] || 0);
        if (d) return d > 0 ? 1 : -1;
      }
      return 0;
    },

    /** The @version in the header of a script text, or null. */
    parse(text) {
      const m = /\/\/\s*@version\s+(\d+(?:\.\d+){0,3})/.exec(String(text || '').slice(0, 8000));
      return m ? m[1] : null;
    },

    outdated() {
      return !!this.latest && this.compare(this.latest, this.mine()) > 0;
    },

    /** The first part of the script text at the update address, or null. */
    fetchHead(url) {
      return new Promise((resolve) => {
        const done = (status, text) => resolve(status >= 200 && status < 300 ? String(text || '') : null);
        try {
          if (typeof GM_xmlhttpRequest === 'function') {
            GM_xmlhttpRequest({ method: 'GET', url, headers: { Range: 'bytes=0-4095' }, timeout: 15000, onload: (r) => done(r.status, r.responseText), onerror: () => done(0, ''), ontimeout: () => done(0, '') });
          } else {
            fetch(url, { headers: { Range: 'bytes=0-4095' } }).then((r) => r.text().then((t) => done(r.status, t))).catch(() => done(0, ''));
          }
        } catch (e) {
          resolve(null);
        }
      });
    },

    /** Finds out the newest version (from the saved answer when it is fresh, unless `force`) and redraws the button. Resolves to the newest version or null. */
    check(force) {
      if (this.running) return this.running;
      const url = this.url();
      const t = Math.floor(Date.now() / 1000);
      const saved = Store.get('latestVersion', null);
      if (saved && typeof saved.v === 'string' && this.parse(`// @version ${saved.v}`)) this.latest = saved.v;
      if (!url) { this.state = 'failed'; this.render(); return Promise.resolve(null); }
      if (!force && saved && this.latest && t - (Number(saved.at) || 0) < this.CACHE_SECONDS) { this.state = 'ok'; this.render(); return Promise.resolve(this.latest); }
      this.state = 'checking';
      this.render();
      // an address with an encoded percent sign (%2520, a space encoded twice) that gets no answer is tried once more with it decoded (%20)
      this.running = this.fetchHead(url).then((text) => (text === null && /%25/.test(url) ? this.fetchHead(url.replace(/%25/g, '%')) : text)).then((text) => {
        const v = text === null ? null : this.parse(text);
        if (v) {
          this.latest = v;
          this.state = 'ok';
          Store.set('latestVersion', { at: t, v });
        } else {
          this.state = 'failed';
        }
        return v;
      }).catch(() => { this.state = 'failed'; return null; }).then((v) => { this.running = null; this.render(); return v; });
      return this.running;
    },

    label() {
      return this.outdated() ? `v${this.mine()} → ${this.latest}` : `v${this.mine()}`;
    },

    /** The words in the little window and on the button follow the state. */
    render() {
      if (this.button && this.button.isConnected !== false) {
        this.button.textContent = this.label();
        this.button.classList.toggle('dpc-ver-old', this.outdated());
        this.button.setAttribute('title', this.outdated() ? `A newer version of the Profile Customizer is available (${this.latest}). You run ${this.mine()}.` : `Profile Customizer ${this.mine()}`);
      }
      if (this.pop) this.fill();
    },

    fill() {
      const pop = this.pop;
      const url = this.url();
      const mine = this.mine();
      const newest = this.state === 'checking' && !this.latest ? 'checking...' : this.latest || (this.state === 'failed' ? 'could not check' : '?');
      const note = !url ? 'This copy of the script has no update address, so the newest version cannot be looked up.'
        : this.state === 'failed' && !this.latest ? 'The newest version could not be looked up right now. Try again later.'
          : this.outdated() ? 'A newer version is available.'
            : this.latest ? 'You have the newest version.' : '';
      pop.textContent = '';
      pop.append(
        el('div', { class: 'dpc-ver-title' }, 'Profile Customizer'),
        el('div', { class: 'dpc-ver-row' }, el('span', {}, 'Your version'), el('b', { class: 'dpc-ver-mine' }, mine)),
        el('div', { class: 'dpc-ver-row' }, el('span', {}, 'Newest version'), el('b', { class: 'dpc-ver-new' }, newest)),
        note ? el('div', { class: 'dpc-ver-note' }, note) : '',
        el('div', { class: 'dpc-ver-actions' },
          this.outdated() && url ? el('a', { class: 'dpc-btn dpc-primary dpc-ver-update', href: url, target: '_blank', rel: 'noopener noreferrer', title: 'Opens the newest copy of the script; your userscript manager asks you to confirm the update' }, `Update to ${this.latest}`) : null,
          url ? el('button', { type: 'button', class: 'dpc-btn dpc-ver-again', disabled: this.state === 'checking', onclick: () => this.check(true) }, 'Check again') : null
        ),
        this.outdated() && url ? el('div', { class: 'dpc-ver-small' }, 'The update link always gives the newest copy.') : ''
      );
    },

    close() {
      if (this.pop) this.pop.remove();
      this.pop = null;
      if (this.onDoc) {
        document.removeEventListener('pointerdown', this.onDoc, true);
        document.removeEventListener('keydown', this.onDoc, true);
        this.onDoc = null;
      }
    },

    open() {
      if (!this.button) return;
      this.close();
      const pop = el('div', { class: 'dpc-ver-pop', role: 'dialog', 'aria-label': 'Script version' });
      applyTheme(pop);
      this.pop = pop;
      this.fill();
      document.body.append(pop);
      const r = this.button.getBoundingClientRect();
      const width = Math.min(300, document.documentElement.clientWidth - 24);
      pop.style.width = `${width}px`;
      const left = Math.max(12, Math.min(r.left + window.pageXOffset, window.pageXOffset + document.documentElement.clientWidth - width - 12));
      pop.style.left = `${left}px`;
      pop.style.top = `${r.bottom + window.pageYOffset + 4}px`;
      this.onDoc = (e) => {
        if (e.type === 'keydown') { if (e.key === 'Escape') this.close(); return; }
        if (this.pop && !this.pop.contains(e.target) && !(this.button && this.button.contains(e.target))) this.close();
      };
      document.addEventListener('pointerdown', this.onDoc, true);
      document.addEventListener('keydown', this.onDoc, true);
      const saved = Store.get('latestVersion', null); // somebody who opens this wants to know now: ask again once the answer is some minutes old
      this.check(!saved || Date.now() / 1000 - (Number(saved.at) || 0) > this.OPEN_SECONDS);
    },

    toggle() {
      if (this.pop) this.close(); else this.open();
    },
  };

  function installNav() {
    const menu = $('#main-menu');
    if (!menu || $('.dpc-nav', menu)) return;
    const links = $$('a', menu);
    const ref = links.find((a) => !/current|active/.test(a.className)) || links[0];
    const base = ref ? ref.className.replace(/\b(current|active)\b/g, '').trim() : '';
    const inList = !!(ref && ref.parentElement && ref.parentElement.tagName === 'LI'); // some layouts wrap each link in <li>
    const itemClass = inList ? ref.parentElement.className : '';
    const wrap = (node) => (inList ? el('li', { class: itemClass }, node) : node);
    const link = (label, title, fn, href, cls) => el('a', { href: href || '#', class: `${base} dpc-nav ${cls || ''}`.trim(), title, text: label, onclick: fn ? (e) => { e.preventDefault(); fn(); } : null });

    const group = el('a', { href: '#', class: `${base} dpc-nav dpc-nav-group`.trim(), role: 'button', 'aria-expanded': 'false', title: 'The buttons of the profile customization script', onclick: (e) => { e.preventDefault(); Nav.toggle(); } }, 'Profile Customizer', el('span', { class: 'dpc-nav-count' }));
    const fly = el('div', { id: 'dpc-nav-row', class: `${menu.className} dpc-nav-fly`.trim() },
      link('Customize Profile', 'Customize your Danbooru profile', openCustomizer),
      link('Customizer setting', 'The settings of the profile customization script', openSettings),
      link('Badge Requests', 'Request changes to tag badges, vote on tags that should not be badges, and vote on the open requests', openBadgeRequests, null, 'dpc-nav-bur'),
      link('Profile Update Requests', 'Suggested edits for the profiles of people without the script, and voting on them', () => openProfileRequests(), null, 'dpc-nav-suggest'),
      link('Comments', 'The newest comments on every profile', openCommentFeed, null, 'dpc-nav-comments'),
      link('Forum', 'The members\' forum', () => Forum.open(), null, 'dpc-nav-forum'),
      link('Emojis', 'Your own emojis for comments and the forum', () => Emojis.manage(), null, 'dpc-nav-emojis')
    );
    fly.addEventListener('click', (e) => { if (e.target && e.target.closest && e.target.closest('a')) Nav.toggle(false); });
    const versionLink = link(`v${Version.mine()}`, `Profile Customizer ${Version.mine()}`, () => Version.toggle(), null, 'dpc-nav-version');
    const me = currentUser();
    const more = links.find((a) => /more/i.test(a.textContent));
    const anchor = more ? (inList ? more.closest('li') : more) : null;
    const parent = anchor ? anchor.parentNode : (inList ? ref.closest('ul') || menu : menu);
    // The API keys page used to hide at the bottom of your own statistics; it is a plain link next to Danbooru's own (same address Danbooru uses).
    if (me.id && Settings.get().apiNav) parent.insertBefore(wrap(link('API', 'Your Danbooru API keys', null, `/users/${me.id}/api_keys`)), anchor);
    // Our own items come last: the button that opens our row, then the version (the music player goes behind it).
    const items = [wrap(group), wrap(versionLink)];
    parent.append(...items);
    menu.after(fly);
    Nav.fly = fly;
    Nav.group = group;
    Nav.tail = items[items.length - 1];
    Nav.inList = inList;
    Nav.itemClass = itemClass;
    Nav.base = base;
    Version.button = versionLink;
    if (Settings.get().enabled) Version.check(false); // switched off: no contact with anybody at all
    Nav.refreshCount();
    Forum.refreshUnread();
  }

  // =====================================================================
  // PROFILE PAGE
  // =====================================================================

  function detectProfilePage() {
    const path = location.pathname.replace(/\/+$/, '');
    const isUser = /^\/users\/\d+$/.test(path);
    if (!isUser && path !== '/profile') return null;
    const root = $('#a-show > div') || $('#a-show');
    if (!root) return null;
    const h1 = $('h1', root);
    const table = $('table.user-statistics', root);
    const statsBlock = table ? table.parentElement : $('div.user-statistics', root);

    let userId = null;
    if (table) {
      for (const row of Array.from(table.rows || [])) {
        const th = row.cells && row.cells[0];
        if (th && /^\s*user id\s*$/i.test(th.textContent)) userId = Number(row.cells[1] && row.cells[1].textContent.replace(/\D/g, '')) || null;
      }
    }
    if (!userId && isUser) userId = Number(path.split('/')[2]);
    if (!userId && path === '/profile') userId = currentUser().id;
    if (!userId || !h1) return null;
    return { userId, root, h1, statsBlock, nameLink: $('a', h1) };
  }

  // The last good answer for each profile opened lately: shown, and said so, when the server cannot be reached.
  const ProfileCache = {
    MAX: 20,
    MAX_CHARS: 200000,

    all() {
      const v = Store.get('profileCache', null);
      return v && typeof v === 'object' ? v : {};
    },

    save(userId, data) {
      if (JSON.stringify(data).length > this.MAX_CHARS) return;
      const all = this.all();
      all[userId] = { at: Date.now(), data };
      for (const id of Object.keys(all).sort((a, b) => all[b].at - all[a].at).slice(this.MAX)) delete all[id];
      Store.set('profileCache', all);
    },

    get(userId) {
      const hit = this.all()[userId];
      return hit && hit.data && hit.data.ok ? hit : null;
    },
  };

  async function initProfilePage() {
    const settings = Settings.get();
    if (!settings.enabled || $('#dpc-root')) return;
    Nav.removeNamed('dpc-nav-suggest-edit');
    Nav.removeNamed('dpc-nav-diff');
    const page = detectProfilePage();
    if (!page) return;
    if (!serverConfigured()) {
      console.warn('[Profile Customizer] CONFIG.SERVER is not set, so no profiles are loaded.');
      return;
    }
    // Every profile that is opened (yours or someone else's) asks the server for that user's customization.
    Blacklist.init();
    NativeBlacklist.reconcile();
    const res = await server('GET', `/api/profile/${page.userId}`);
    let saved = null;
    if (res.data && res.data.ok) ProfileCache.save(page.userId, res.data);
    else {
      const limit = !!(res.data && res.data.daily_limit);
      if (limit || res.status === 0 || res.status >= 500) saved = ProfileCache.get(page.userId); // the server is away, not saying no
      if (saved) {
        const when = `This is the copy saved on this device, last updated ${new Date(saved.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.`;
        limitNote(`${limit ? limitText(res.data) : 'The profile server cannot be reached right now.'} ${when}`);
      } else if (limit) limitNote(limitText(res.data));
      if (!saved) return;
      res.data = { ...saved.data, from_saved: true };
    }
    if ($('#dpc-root')) return;
    Assets.seed(res.data.assets);
    // Your own blacklist is read from your Danbooru account. Known from last time: refreshed quietly. Never read before: wait a moment for it,
    // so the first profile you open does not flash blacklisted pictures.
    if (Blacklist.source === 'cache' || Blacklist.source === 'settings') Blacklist.refresh();
    else await Promise.race([Blacklist.refresh(), new Promise((resolve) => setTimeout(resolve, 1500))]);
    if ($('#dpc-root')) return;
    if (!res.data.disabled) suggestNav(page, res.data);
    // ?dpc_suggestion=N: the profile as it would look with that suggestion ("Show diff" and the update requests link here).
    const wanted = Number(new URLSearchParams(location.search).get(SUGGEST_PARAM)) || 0;
    if (wanted && !res.data.disabled && !res.data.from_saved) {
      const list = await server('GET', `/api/suggest?target=${page.userId}`);
      const found = list.data && list.data.ok ? list.data.open.find((x) => x.id === wanted) : null;
      if ($('#dpc-root')) return;
      if (found) {
        Assets.seed(list.data.assets);
        return buildProfile(page, suggestedData(res.data, found, page.userId));
      }
      limitNote('That suggestion is not open any more, so the profile is shown as it is now.');
    }
    if (res.data.profile) return buildProfile(page, res.data);
    // Somebody who does not use the script (and whose profile was not switched off by the admin): the same layout with nothing in it,
    // unless the viewer turned that off. `empty` is what the badge section will use later to offer a "scan this user" button.
    if (res.data.disabled || settings.restyleOthers === false) return;
    buildProfile(page, { ok: true, user_id: page.userId, profile: {}, can_gif: false, can_bgm: false, empty: true, badges: res.data.badges || null, medal_defs: res.data.medal_defs || [], tag_badges: res.data.tag_badges || [], has_progress: res.data.has_progress === true });
  }

  function limitNote(text) {
    if ($('.dpc-limit-note')) return;
    const note = el('div', { class: 'dpc-limit-note', text, title: 'Click to close' });
    note.addEventListener('click', () => note.remove());
    injectStyles();
    applyTheme(note);
    document.body.append(note);
  }

  // Candidates for the profile picture: a small 360x360 version first (saves bandwidth), then the original.
  function cdnParts(url) {
    const m = /\/([0-9a-f]{32})\.([a-z0-9]+)(?:$|[?#])/i.exec(url || '');
    return m ? { md5: m[1].toLowerCase(), ext: m[2].toLowerCase() } : null;
  }
  const variantUrl = (md5, variant, ext) => `https://${CONFIG.CDN_HOST}/${variant}/${md5.slice(0, 2)}/${md5.slice(2, 4)}/${md5}.${ext}`;

  // An animated picture (a GIF, or an animated WebP / PNG that the owner's script marked as animated when saving) is shown
  // animated to everybody the owner may share it with; everyone else sees a still.
  function pfpCandidates(url, canGif, animated) {
    const p = cdnParts(url);
    if (!p) return [url];
    if (p.ext === 'gif' || animated) return canGif ? [url] : [variantUrl(p.md5, '360x360', 'jpg')];
    return [variantUrl(p.md5, '360x360', 'jpg'), url];
  }

  function bannerCandidates(url, canGif, animated) {
    const p = cdnParts(url);
    if (p && (p.ext === 'gif' || animated) && !canGif) return [variantUrl(p.md5, '720x720', 'webp')];
    return [url];
  }

  // Banner shape (width : height). A banner is as tall as the profile and as wide as this shape allows, but never wider than its
  // side of the page, so zooming the page out cannot stretch it.
  const BANNER_RATIOS = { '1:4': 0.25, '1:3': 1 / 3, '1:2': 0.5, '2:3': 2 / 3, '1:1': 1 };
  const BANNER_RATIO_CHOICES = [
    ['1:4', 'Very narrow (1:4)'],
    ['1:3', 'Narrow (1:3)'],
    ['1:2', 'Standard (1:2, default)'],
    ['2:3', 'Wide (2:3)'],
    ['1:1', 'Square (1:1)'],
  ];
  const DEFAULT_BANNER_RATIO = '1:2';

  // Page layout: "steam" = a banner on each side (the default); "simple" = the profile in the left part of the page with a banner on the right
  // (a left banner moves it to the middle); "discord" = one wide banner on top, the picture over its edge and the name below it. All three have
  // highlighted posts and bio embeds. The statistics sit on the right of the bio, or on its left.
  const LAYOUT_CHOICES = [['steam', 'Steam profile (default)'], ['simple', 'Simplistic'], ['discord', 'Discord profile']];
  const layoutOf = (profile) => (profile.layout === 'simple' || profile.layout === 'discord' ? profile.layout : 'steam');
  // The top banner of the Discord layout: its shape (width : height) and which part of the picture shows.
  const TOP_RATIOS = { '5:2': 2.5, '3:1': 3, '4:1': 4, '6:1': 6 };
  const TOP_RATIO_CHOICES = [['5:2', 'Tall (5:2, like Discord)'], ['3:1', 'Fairly tall (3:1)'], ['4:1', 'Standard (4:1, default)'], ['6:1', 'Slim (6:1)']];
  const DEFAULT_TOP_RATIO = '4:1';
  const topY = (v) => (Number.isInteger(v) && v >= 0 && v <= 100 ? v : 50);
  const STATS_SIDE_CHOICES = [['right', 'Right of the bio (default)'], ['left', 'Left of the bio']];

  // The picture is only loaded when dpcShow() is called (the blacklist guard decides), and unloaded again by dpcHide().
  function imgWithFallback(candidates, props, defer) {
    const img = el('img', { ...props, referrerpolicy: 'no-referrer' });
    let i = 0;
    img.addEventListener('error', () => {
      if (!img.getAttribute('src')) return;
      i += 1;
      if (i < candidates.length) img.src = candidates[i];
      else img.dispatchEvent(new CustomEvent('dpc-failed'));
    });
    img.dpcShow = () => {
      if (img.getAttribute('src')) return;
      i = 0;
      img.src = candidates[0];
    };
    img.dpcHide = () => img.removeAttribute('src');
    if (!defer) img.dpcShow();
    return img;
  }

  function buildProfile(page, data) {
    injectStyles();
    const { profile } = data;
    const canGif = !!data.can_gif;
    const bgmActive = !!(profile.bgm && data.can_bgm);
    const settings = Settings.get();

    VideoAudio.reset(bgmActive ? 'never' : settings.videoAudioMode);

    const name = (page.nameLink && page.nameLink.textContent.trim()) || data.user_name || `user ${page.userId}`;
    const preset = layoutOf(profile);
    const discord = preset === 'discord'; // the top banner instead of the side banners
    const statsLeft = profile.stats_side === 'left';
    const hasLeft = !discord && !!profile.banner_left;
    const hasRight = !discord && !!profile.banner_right;
    const layout = hasLeft && hasRight ? 'dpc-both' : hasLeft ? 'dpc-only-left' : hasRight ? 'dpc-only-right' : 'dpc-no-banner';
    const rootEl = el('div', { id: 'dpc-root', class: `dpc-root ${layout} dpc-${preset}${statsLeft ? ' dpc-stats-left' : ''} dpc-hl-pending` + (settings.showCalendar ? '' : ' dpc-hide-calendar') });
    if (discord) applyTheme(rootEl); // the ring around the picture is painted in the page's own background colour

    // ---- header: profile picture + name + Insights buttons
    const pfpBox = el('div', { class: 'dpc-pfp' });
    const shape = Outline.shape(profile.pfp_shape); // the owner's choice: circle (the default), square, or square with round corners
    Outline.shapeBox(pfpBox, shape);
    const pfpHat = profile.birthday_public === true ? Birthday.hat(profile.birthday, shape === 'circle', false) : null; // the party hat (2.2.0)
    const dress = () => {
      Outline.apply(pfpBox, profile.pfp_outline, canGif ? profile.pfp_effect : '', profile.pfp_effect_color);
      if (pfpHat) pfpBox.append(pfpHat);
    };
    const placeholder = () => {
      pfpBox.replaceChildren(el('div', { class: 'dpc-pfp-ph', text: name.slice(0, 1).toUpperCase() }));
      dress();
    };
    if (profile.pfp) {
      const img = imgWithFallback(pfpCandidates(profile.pfp, canGif, profile.pfp_animated === true), { alt: name }, true);
      img.addEventListener('dpc-failed', placeholder);
      pfpBox.append(img);
      dress();
      Guard.protect(pfpBox, profile.pfp_src ? () => pictureCtx(profile.pfp_src, profile.pfp) : null, { show: img.dpcShow, hide: img.dpcHide });
    } else placeholder();

    const ns = CONFIG.NAME_STYLE;
    const nameEl = el('a', { class: 'dpc-name', href: page.nameLink ? page.nameLink.getAttribute('href') : `/users/${page.userId}`, text: name });
    Object.assign(nameEl.style, {
      fontSize: ns.fontSize,
      color: ns.color || 'inherit',
      textShadow: ns.color ? ns.textGlow : 'none',
      fontFamily: ns.fontFamily,
      letterSpacing: ns.letterSpacing,
    });
    // How the owner wants the name to look (1.9.0): their own choice, or what the viewer chose for names without one. The friend buttons sit beside it.
    NameStyles.paint(nameEl, page.userId, profile.name_style ? { style: profile.name_style, css: profile.name_css } : null, page.nameLink);
    const nameRow = el('div', { class: 'dpc-name-row' }, nameEl);
    const insightsSlot = el('div', { class: 'dpc-insights' });
    const info = el('div', { class: 'dpc-info' }, nameRow, insightsSlot);
    const header = el('div', { class: 'dpc-header' }, pfpBox, info);

    // ---- bio + statistics
    const bioPanel = el('div', { class: 'dpc-panel dpc-bio' });
    const bioBody = el('div', { class: 'prose' });
    bioPanel.append(bioBody);
    const statsInner = el('div', { class: 'dpc-stats-inner' }); // the statistics themselves; the panel around it stretches to the bio side
    const statsMore = el('button', { type: 'button', class: 'dpc-reveal dpc-stats-more', text: 'Show all statistics' }); // only shown while the statistics are cut
    const statsPanel = el('div', { class: 'dpc-panel dpc-stats' }, statsInner, statsMore);
    const bioCol = el('div', { class: 'dpc-bio-col' }, bioPanel);
    const row = el('div', { class: 'dpc-row' }, bioCol, statsPanel);

    // ---- highlights (up to 4): under the bio when they fit beside the statistics, otherwise in the strip below the banners
    const highlights = Array.isArray(profile.highlights) ? profile.highlights.slice(0, CONFIG.MAX_HIGHLIGHTS) : [];
    const hlSection = highlights.length ? el('div', { class: 'dpc-highlights' }) : null;
    const hlBelow = el('div', { class: 'dpc-hl-below' });

    // ---- calendar slot (Danbooru Insights fills it)
    const calendar = el('div', { class: 'dpc-calendar' });

    const main = el('div', { class: 'dpc-main' }, header, row);
    const makeBanner = (cls, url, src, animated) => {
      const img = imgWithFallback(bannerCandidates(url, canGif, animated === true), { alt: '' }, true);
      const box = el('div', { class: cls }, img);
      Guard.protect(box, src ? () => pictureCtx(src, url) : null, { show: img.dpcShow, hide: img.dpcHide });
      return box;
    };
    const left = hasLeft ? makeBanner('dpc-banner dpc-banner-left', profile.banner_left, profile.banner_left_src, profile.banner_left_animated) : null;
    const right = hasRight ? makeBanner('dpc-banner dpc-banner-right', profile.banner_right, profile.banner_right_src, profile.banner_right_animated) : null;
    [left, right].forEach((b) => b && $('img', b).addEventListener('dpc-failed', () => b.remove()));
    if (discord) {
      // The band is always there, like on Discord: without a picture (or when it cannot be loaded) it is a plain colour.
      const top = profile.banner_top
        ? makeBanner('dpc-topbanner', profile.banner_top, profile.banner_top_src, profile.banner_top_animated)
        : el('div', { class: 'dpc-topbanner' });
      top.style.setProperty('--dpc-tb-ratio', String(TOP_RATIOS[profile.banner_top_ratio] || TOP_RATIOS[DEFAULT_TOP_RATIO]));
      top.style.setProperty('--dpc-tb-y', `${topY(profile.banner_top_y)}%`);
      const colour = Outline.colour(profile.pfp_outline);
      if (colour) top.style.setProperty('--dpc-tb-colour', colour);
      const img = $('img', top);
      if (img) img.addEventListener('dpc-failed', () => img.remove());
      main.prepend(top);
    }
    const stage = el('div', { class: 'dpc-stage' }, ...[left, main, right].filter(Boolean));
    // The Insights calendar goes to the very bottom of the page (after the recent uploads / favorites), so it is not inside the layout.
    const tail = el('div', { class: 'dpc-tail' + (settings.showCalendar ? '' : ' dpc-hide-calendar') }, calendar);
    rootEl.append(stage, hlBelow);
    // A profile the admin made for somebody who has not registered: only a small plain label in the top left corner, no explanation.
    if (data.temp === true && !data.preview && currentUser().id === page.userId) {
      // your own page, still showing what others made: say so, with the way to keep it or replace it (2.7.0)
      rootEl.prepend(el('div', { class: 'dpc-offer dpc-offer-page', role: 'note' },
        el('span', { text: 'Others made this look for your profile before you used the script. Start from it, or from scratch.' }),
        el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: 'Customize my profile', onclick: () => openCustomizer() })));
    }
    if (data.temp === true) rootEl.prepend(el('div', { class: 'dpc-temp-mark' }, el('span', { text: data.community === true ? 'Community profile' : 'Temporary profile' })));
    if (data.preview) rootEl.prepend(suggestPreviewBar(data.preview, page.userId));
    document.body.classList.add('dpc-customized');

    // ---- move the native pieces into place
    // Danbooru Insights may already have wrapped the statistics and added the calendar: take the statistics out of its
    // wrapper and move the wrapper (with the calendar in it) to the calendar slot. If it has not run yet, give it an empty wrapper.
    let wrapper = document.getElementById('danbooru-grass-wrapper');
    if (page.statsBlock) {
      statsInner.append(page.statsBlock);
      tuneStats(page.statsBlock, profile);
      if (profile.birthday_public === true) addBirthdayRow(page.statsBlock, profile.birthday);
    } else statsPanel.style.display = 'none';
    if (!wrapper) wrapper = el('div', { id: 'danbooru-grass-wrapper' });
    calendar.append(wrapper);

    // ---- medals and feedback badges: a block above the native statistics (inside the statistics panel, so the layout planner measures it too)
    if (settings.showBadges !== false && page.statsBlock) {
      const ui = BadgeUI.create({ page, data, name, relayout: () => { try { window.dispatchEvent(new Event('resize')); } catch (e) { /* ignore */ } } });
      statsPanel.insertBefore(ui.node, statsInner);
      // the person's own page: their script collects the numbers (when the saved ones are old) and sends them
      if (ui.own) {
        BadgeData.refreshOwn({ page, profile, badges: data.badges, defs: data.medal_defs }).then((b) => { if (b) ui.render(b); }).catch(() => {});
        // the tag badges are checked again about twice a day (a badge is only taken away by a full check that says "no longer qualifies")
        TagBadges.recheckOwn({ userId: page.userId, name, tags: data.tag_badges }).then((list) => { if (list) ui.setTags(list.filter((b) => !b.hidden)); }).catch(() => {});
      } else {
        // somebody else's page (2.1.0): their medals are read by themselves when there are none yet, or only old temporary ones
        ui.autoFetch();
      }
    }

    page.h1.before(rootEl);
    page.h1.style.display = 'none';
    if (profile.birthday_public === true && Birthday.active(profile.birthday)) Confetti.later(); // once, a moment after the page finished loading

    // The gap under the bio is filled with the recent uploads / favorites when the statistics are taller (the planner needs the native
    // sections where Danbooru put them, so it is created before the calendar is put at the very bottom).
    let planner = null;
    const ratio = BANNER_RATIOS[profile.banner_ratio] || BANNER_RATIOS[DEFAULT_BANNER_RATIO];
    const refit = () => { shapeBanners(stage, ratio); keepRecentInside(rootEl, main, page.root); };
    planner = FillPlanner.create({ rootEl, container: page.root, bioCol, bioPanel, statsPanel, statsInner, statsMore, hlSection, onChange: refit });
    tail.append(buildBlacklistBar());
    page.root.append(tail);
    // Friend buttons beside the name, the Report button in the menu bar, and the comments at the very bottom (a profile that really belongs to somebody).
    const counts = data.from_saved ? Promise.resolve(null) : countVisit(page.userId);
    counts.then((c) => { if (c && rootEl.isConnected) { addVisitsRow(page.statsBlock, c.visits, currentUser().id === page.userId); planner.schedule(); } });
    if (!data.empty && !data.temp) Social.attach({ page, data, name, nameRow, tail, counts });
    Guard.watchPreviews(page.root); // recent uploads and favorites
    fitToPageEdges(rootEl, refit);
    if (typeof ResizeObserver === 'function') new ResizeObserver(refit).observe(main); // the profile's height decides the banners' width

    // ---- the Insights buttons ("Synced: ..", gear, clipboard) move next to the name, scaled like in the Picture Protocol script
    adoptInsights(page.h1, insightsSlot);

    // ---- fill in the content
    const placer = hlSection ? HighlightPlacer.create({ rootEl, section: hlSection, bioCol, bioPanel, statsPanel, statsInner, below: hlBelow, after: () => planner.schedule() }) : null;
    fillBio(bioBody, profile.bio, profile.bio_embeds)
      .then(() => fillHighlights(hlSection, highlights))
      .then(() => { if (placer) placer.start(); })
      .catch((e) => { console.error('[Profile Customizer]', e); rootEl.classList.remove('dpc-hl-pending'); if (placer) placer.run(); })
      .then(() => planner.start())
      .then(() => VideoAudio.finish(main));
    if (bgmActive) Bgm.init(profile.bgm, profile.bgm_src ? () => pictureCtx(profile.bgm_src, profile.bgm) : null);
  }

  /**
   * Decides where the highlights go.
   *  - Under the bio, beside the statistics. All of them in ONE row when that is possible (the cards shrink to fit), otherwise 2 by 2,
   *    otherwise stacked. They use the free height there (statistics bottom minus bio bottom).
   *  - If they do not fit in that free height but the bio is still shorter than the statistics, they stay under the bio anyway and the
   *    statistics panel stretches down to the bottom of them (CSS: the panel always stretches to the height of the bio side).
   *  - If the bio alone is already taller than the statistics (a big embed, a zoomed-out page), they go below the stage (so below the
   *    banners), centred, up to 4 in a row.
   * It measures the real page, so it re-runs when the window is resized or the bio / statistics change height.
   */
  const HighlightPlacer = {
    GAP: 14,
    MIN_W: 150, // smallest card that is still worth showing beside the bio when they sit in several rows
    ROW_MIN_W: 120, // smallest card when all of them sit in one row
    OVERFLOW_W: 240, // card width when they are allowed to run past the bottom of the statistics
    MAX_W: 380,

    create(ctx) {
      const self = Object.create(this);
      self.ctx = ctx;
      self.n = ctx.section.children.length;
      self.queued = false;
      self.runs = [];
      return self;
    },

    start() {
      const { rootEl, section, bioPanel, statsInner, statsPanel } = this.ctx;
      this.n = section.children.length;
      if (!this.n) return;
      const again = () => this.schedule();
      window.addEventListener('resize', again);
      section.addEventListener('load', again, true); // images / videos that finish loading change the card height
      section.addEventListener('loadedmetadata', again, true);
      section.addEventListener('error', again, true);
      if (typeof ResizeObserver === 'function') {
        // Only the bio and the content of the statistics are watched (not the stretched panel, not the highlights): moving the
        // highlights never changes what is watched, so there is no feedback loop.
        this.ro = new ResizeObserver(again);
        this.ro.observe(bioPanel);
        this.ro.observe((statsInner && statsInner.firstElementChild) || statsInner || statsPanel);
      }
      this.run();
      rootEl.classList.remove('dpc-hl-pending');
      setTimeout(again, 700); // fonts / late images
      setTimeout(again, 2500);
    },

    schedule() {
      if (this.queued) return;
      this.queued = true;
      requestAnimationFrame(() => { this.queued = false; this.run(); });
    },

    run() {
      const { rootEl, section } = this.ctx;
      if (!rootEl.isConnected) return;
      const spot = this.choose();
      const key = spot ? `${spot.c}x${spot.w}` : 'below';
      if (key !== this.lastKey) {
        // A safety valve against a resize loop on a borderline case: after 8 changes within 3 seconds it stays where it is.
        const t = Date.now();
        this.flips = (this.flips || []).filter((x) => t - x < 3000);
        if (this.flips.length >= 8) {
          if (this.lastKey === 'below' || !this.lastSpot) this.underneath(); else this.beside(this.lastSpot);
          return;
        }
        this.flips.push(t);
        this.lastKey = key;
        this.lastSpot = spot;
      }
      if (spot) this.beside(spot); else this.underneath();
      section.dataset.dpcPlace = spot ? (spot.overflow ? 'beside-stretch' : 'beside') : 'below';
      if (this.ctx.after) this.ctx.after(); // the fill planner works on top of this placement
    },

    underneath() {
      const { section, below } = this.ctx;
      section.classList.remove('dpc-hl-in');
      section.classList.add('dpc-hl-out');
      section.style.setProperty('--hl-c', String(this.n));
      section.style.removeProperty('--hl-w');
      if (section.parentNode !== below) below.append(section);
    },

    beside({ c, w }) {
      const { section, bioCol } = this.ctx;
      section.classList.remove('dpc-hl-out');
      section.classList.add('dpc-hl-in');
      section.style.setProperty('--hl-c', String(c));
      section.style.setProperty('--hl-w', `${w}px`);
      if (section.parentNode !== bioCol) bioCol.append(section);
    },

    /** Returns { c, w, overflow? } (columns, card width in px) for the "under the bio" spot, or null for "below everything". */
    choose() {
      const { section, bioCol, bioPanel, statsPanel, statsInner } = this.ctx;
      const stats = statsPanel.getBoundingClientRect();
      if (!statsPanel.offsetParent || !stats.height) return null; // no statistics to line up with
      // Put the section in place for measuring.
      section.classList.remove('dpc-hl-out');
      section.classList.add('dpc-hl-in');
      if (section.parentNode !== bioCol) bioCol.append(section);
      const bio = bioPanel.getBoundingClientRect();
      if (stats.top >= bio.bottom - 1) return null; // narrow window: the statistics sit below the bio
      // The statistics panel stretches to the bottom of the bio side (or is cut to it), so its natural bottom is the bottom of its full content.
      const natural = statsNaturalBottom(statsPanel, statsInner);
      const free = natural - bio.bottom - this.GAP;
      const colW = bio.width;
      const n = this.n;
      const fits = (c, w) => {
        section.style.setProperty('--hl-c', String(c));
        section.style.setProperty('--hl-w', `${w}px`);
        return section.getBoundingClientRect().height <= free + 0.5;
      };
      const layouts = []; // all in a row first, then fewer columns; no lonely card on the last row
      for (let c = n; c >= 1; c--) if (n % c === 0) layouts.push(c);
      const bounds = (c) => ({ hi: Math.floor(Math.min(this.MAX_W, (colW - (c - 1) * this.GAP) / c)), lo: c === n ? this.ROW_MIN_W : this.MIN_W });

      for (const c of layouts) {
        const { hi, lo } = bounds(c);
        if (hi < lo) continue;
        if (fits(c, hi)) return { c, w: hi };
        if (fits(c, lo)) {
          let a = lo;
          let z = hi;
          while (z - a > 1) {
            const mid = (a + z) >> 1;
            if (fits(c, mid)) a = mid; else z = mid;
          }
          return { c, w: a };
        }
      }
      // Not enough free height. If the bio is still shorter than the statistics the highlights stay under it, and the statistics stretch.
      if (bio.bottom <= natural + 1) {
        for (const c of layouts) {
          const { hi, lo } = bounds(c);
          if (hi >= lo) return { c, w: Math.min(hi, this.OVERFLOW_W), overflow: true };
        }
      }
      return null;
    },
  };

  /** Where the bottom of the statistics would be if nothing cut them: the full height of their content plus the panel's padding. */
  function statsNaturalBottom(statsPanel, statsInner) {
    const inner = statsInner || statsPanel;
    const cs = getComputedStyle(statsPanel);
    return inner.getBoundingClientRect().top + inner.scrollHeight + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
  }

  /**
   * What happens in the gap between the bottom of the left side (bio + highlights) and the bottom of the statistics.
   * Measured on the real page, in this order (the six situations from the feedback document):
   *  - the statistics are taller than the left side and the gap is big enough: the recent uploads (and favorites) move up into the gap,
   *    6 in a row, sized to fit. Two rows of space = uploads and favorites both; one row of space = a switch between them. If the favorites
   *    are private the favorites row says so. Whatever is still left of the statistics is cut (a button shows all of them);
   *  - the gap is small: the statistics are cut to the bottom of the left side and the uploads / favorites stay at the bottom of the page;
   *  - the left side is taller than the statistics: the statistics stretch (CSS), uploads / favorites stay at the bottom of the page;
   *  - the bio alone is taller than the statistics (highlights were moved below the profile by the highlight placer): uploads and
   *    favorites become a switch at the bottom of the page instead of two rows.
   * Nothing here changes what the highlight placer measures (it uses the content height of the statistics), so the two cannot chase each other.
   */
  const FillPlanner = {
    GAP: 14,
    CELL_CAP: 160, // biggest thumbnail cell in the gap
    CELL_MIN: 64, // smallest worth showing
    CELL_PREF: 100, // two rows are only used when each can have cells this big
    CELL_GAP: 6,
    SMALL_GAP: 120, // a gap smaller than this (and not fillable) is cut away from the statistics instead
    CUT_MIN: 10, // a leftover smaller than this is not worth a cut
    MORE_H: 28, // height of the "show all statistics" button plus its margin

    create(ctx) {
      const self = Object.create(this);
      self.ctx = ctx;
      const { container, statsInner } = ctx;
      self.uploads = $('.user-uploads', container);
      self.favs = $('.user-favorites', container);
      // Markers remember where Danbooru put the sections, so they can go back there.
      self.uMark = document.createComment('dpc-uploads');
      self.fMark = document.createComment('dpc-favorites');
      if (self.uploads) self.uploads.before(self.uMark); else container.append(self.uMark);
      if (self.favs) self.favs.before(self.fMark); else container.append(self.fMark);
      // A favorites section that is missing although the user has favorites means they are private.
      self.favPrivate = null;
      if (!self.favs) {
        const row = $$('tr', statsInner).find((r) => ((r.cells && r.cells[0] && r.cells[0].textContent) || '').trim().toLowerCase() === 'favorites');
        const count = row && row.cells[1] ? Number(row.cells[1].textContent.replace(/\D/g, '')) : 0;
        if (count > 0) self.favPrivate = el('div', { class: 'recent-posts dpc-fav-private' }, el('h2', { class: 'recent-posts-header', text: 'Favorites' }), el('p', { text: 'Favorited posts are private.' }));
      }
      self.fill = el('div', { class: 'dpc-fill' });
      self.active = 'uploads';
      self.open = false;
      self.queued = false;
      self.started = false;
      self.flips = [];
      self.lastKey = null;
      const tab = (key, text) => { const b = el('button', { type: 'button', class: 'dpc-btn', text }); b.addEventListener('click', () => { self.active = key; self.schedule(); }); return b; };
      self.tabUp = tab('uploads', 'Uploads');
      self.tabFav = tab('favs', 'Favorites');
      self.tabLink = el('a', { href: '#', text: 'View all »' });
      self.tabs = el('div', { class: 'dpc-tabs' }, self.tabUp, self.tabFav, self.tabLink);
      ctx.statsMore.addEventListener('click', () => { self.open = !self.open; self.schedule(); });
      return self;
    },

    sections() {
      const list = [];
      if (this.uploads) list.push({ key: 'uploads', node: this.uploads });
      if (this.favs) list.push({ key: 'favs', node: this.favs });
      else if (this.favPrivate) list.push({ key: 'favs', node: this.favPrivate });
      return list;
    },

    start() {
      if (this.started) return;
      this.started = true;
      const { bioPanel, statsInner, statsPanel } = this.ctx;
      const again = () => this.schedule();
      window.addEventListener('resize', again);
      this.fill.addEventListener('load', again, true);
      if (typeof ResizeObserver === 'function') {
        this.ro = new ResizeObserver(again);
        this.ro.observe(bioPanel);
        this.ro.observe((statsInner && statsInner.firstElementChild) || statsInner || statsPanel);
      }
      this.run();
      setTimeout(again, 700);
      setTimeout(again, 2500);
    },

    schedule() {
      if (this.queued) return;
      this.queued = true;
      requestAnimationFrame(() => { this.queued = false; this.run(); });
    },

    run() {
      const { rootEl } = this.ctx;
      if (!this.started || !rootEl.isConnected) return;
      const plan = this.decide();
      if (!plan) return; // the highlights are not placed yet
      const key = JSON.stringify([plan.mode, plan.config || '', plan.cell || 0, plan.cut || 0, this.active, this.open]);
      if (key !== this.lastKey) {
        // A safety valve against a loop on a borderline case: after 8 changes within 3 seconds it stays as it is.
        const t = Date.now();
        this.flips = this.flips.filter((x) => t - x < 3000);
        if (this.flips.length >= 8) {
          if (this.lastPlan) this.apply(this.lastPlan); // measuring may have left the block in a trial shape: put it back
          return;
        }
        this.flips.push(t);
        this.lastKey = key;
      }
      this.lastPlan = plan;
      this.apply(plan);
    },

    /** Works out what to do (it may leave the fill block in place from measuring); it returns { mode, config?, cell?, cut? } or null. */
    decide() {
      const { bioCol, bioPanel, statsPanel, statsInner, hlSection } = this.ctx;
      const place = hlSection ? hlSection.dataset.dpcPlace || null : undefined; // undefined: this profile has no highlights
      if (place === null) return null;
      const wide = document.documentElement.clientWidth > 900;
      const stats = statsPanel.getBoundingClientRect();
      const bio = bioPanel.getBoundingClientRect();
      if (!wide || !statsPanel.offsetParent || !stats.height || stats.top >= bio.bottom - 1) return { mode: 'plain' }; // narrow window: one column
      const natural = statsNaturalBottom(statsPanel, statsInner);
      const secs = this.sections();
      if (secs.length === 2 && (place === 'below' || (place === undefined && bio.bottom > natural + 1))) return { mode: 'tabs' }; // the bio alone is taller than the statistics
      if (place === 'beside-stretch') return { mode: 'plain' }; // the left side is taller, the statistics stretch
      const leftBottom = place ? hlSection.getBoundingClientRect().bottom : bio.bottom;
      const gap = natural - leftBottom;
      if (gap <= this.CUT_MIN) return { mode: 'plain' };
      if (secs.length) {
        const fit = this.fit(secs, gap - this.GAP, bioCol.getBoundingClientRect().width);
        if (fit) {
          const bottom = this.fill.getBoundingClientRect().bottom;
          return { mode: 'fill', config: fit.config, cell: fit.cell, cut: this.cutHeight(bottom, natural) };
        }
      }
      return { mode: 'plain', cut: gap <= this.SMALL_GAP ? this.cutHeight(leftBottom, natural) : 0 };
    },

    /** Finds the way to fill `avail` px: both rows, else a switch, else a single row. Leaves the fill block in the winning shape. */
    fit(secs, avail, colW) {
      const cellMax = Math.min(this.CELL_CAP, Math.floor((colW - 5 * this.CELL_GAP) / 6));
      if (cellMax < this.CELL_MIN || avail <= 0) return null;
      const configs = secs.length === 1 ? ['one'] : ['both', 'tabs'];
      for (const config of configs) {
        this.place(config, secs);
        const height = (cell) => { this.fill.style.setProperty('--dpc-cell', `${cell}px`); return this.fill.getBoundingClientRect().height; };
        const lo = config === 'both' ? Math.min(this.CELL_PREF, cellMax) : this.CELL_MIN;
        if (height(lo) > avail + 0.5) continue;
        let a = lo;
        if (height(cellMax) <= avail + 0.5) a = cellMax;
        else {
          let z = cellMax;
          while (z - a > 1) {
            const mid = (a + z) >> 1;
            if (height(mid) <= avail + 0.5) a = mid; else z = mid;
          }
        }
        height(a);
        return { config, cell: a };
      }
      return null;
    },

    /** Height the statistics content may have so that the panel (with its button) ends at `bottom`; 0 when no cut is needed or possible. */
    cutHeight(bottom, natural) {
      if (natural - bottom <= this.CUT_MIN) return 0;
      const { statsPanel, statsInner } = this.ctx;
      const cs = getComputedStyle(statsPanel);
      const h = Math.floor(bottom - statsInner.getBoundingClientRect().top - (parseFloat(cs.paddingBottom) || 0) - (parseFloat(cs.borderBottomWidth) || 0) - this.MORE_H);
      // A tall medals / badges block above the statistics eats the room: the statistics are still cut (down to a smaller readable part), because
      // leaving them whole would leave a big empty space under the left side.
      const badges = statsPanel.querySelector(':scope > .dpc-badges');
      const crowded = !!badges && !badges.hidden && badges.offsetHeight > 0;
      const floor = crowded ? 90 : 120;
      if (h >= floor) return h;
      return crowded && statsInner.scrollHeight > floor + this.MORE_H + this.CUT_MIN ? floor : 0;
    },

    /** Moves the sections into the fill block (config: both / tabs / one) inside the bio column. */
    place(config, secs) {
      const { bioCol } = this.ctx;
      const list = secs || this.sections();
      this.fill.className = `dpc-fill dpc-fill-${config}`;
      if (bioCol.lastElementChild !== this.fill) bioCol.append(this.fill);
      this.tabs.remove();
      if (config === 'tabs') this.fill.append(this.tabs);
      list.forEach((s) => {
        s.node.style.marginLeft = ''; // the page-alignment margins only belong to the sections at the bottom of the page
        s.node.style.marginRight = '';
        this.fill.append(s.node); // in the order uploads, favorites
      });
      this.showTab(config === 'tabs', list);
    },

    /** Back to where Danbooru put the sections. */
    home() {
      this.fill.remove();
      this.fill.className = 'dpc-fill';
      if (this.uploads && this.uploads.previousSibling !== this.uMark) this.uMark.after(this.uploads);
      if (this.favs && this.favs.previousSibling !== this.fMark) this.fMark.after(this.favs);
      if (this.favPrivate) this.favPrivate.remove();
    },

    /** Marks the visible tab (when there is a switch) and updates the switch buttons. */
    showTab(on, list) {
      const secs = list || this.sections();
      secs.forEach((s) => { s.node.classList.toggle('dpc-tab-off', on && s.key !== this.active); s.node.classList.toggle('dpc-tabbed', on); });
      this.tabUp.classList.toggle('dpc-on', this.active === 'uploads');
      this.tabFav.classList.toggle('dpc-on', this.active === 'favs');
      const cur = secs.find((s) => s.key === this.active);
      const a = cur && cur.node.querySelector && cur.node.querySelector('.recent-posts-header a');
      this.tabLink.style.display = a ? '' : 'none';
      if (a) this.tabLink.setAttribute('href', a.getAttribute('href') || '#');
    },

    apply(plan) {
      const { rootEl, statsPanel, statsInner, statsMore } = this.ctx;
      const secs = this.sections();
      if (plan.mode === 'fill') {
        this.place(plan.config, secs);
        this.fill.style.setProperty('--dpc-cell', `${plan.cell}px`);
      } else {
        this.tabs.remove();
        this.home();
        secs.forEach((s) => s.node.classList.remove('dpc-tab-off', 'dpc-tabbed'));
        if (plan.mode === 'tabs') {
          const anchor = this.uploads ? this.uMark : this.fMark;
          anchor.after(this.tabs);
          if (this.favPrivate) this.fMark.after(this.favPrivate);
          this.showTab(true, secs);
        }
      }
      // the statistics: cut to the bottom of the left side (with a button to see everything), or left to stretch
      const cut = Settings.get().fullStats ? 0 : plan.cut || 0;
      statsPanel.classList.toggle('dpc-cut', cut > 0);
      statsPanel.classList.toggle('dpc-open', cut > 0 && this.open);
      if (cut > 0) statsInner.style.setProperty('--dpc-cut', `${cut}px`); else statsInner.style.removeProperty('--dpc-cut');
      statsMore.textContent = this.open ? 'Show less' : 'Show all statistics';
      rootEl.dataset.dpcPlan = plan.mode === 'fill' ? `fill-${plan.config}` : plan.mode;
      statsPanel.dataset.dpcCut = cut > 0 ? String(cut) : '';
      if (this.ctx.onChange) this.ctx.onChange();
    },
  };

  /** Makes the layout as wide as the page so the banners touch the left and right edges of the window. `after` runs after every re-fit. */
  function fitToPageEdges(rootEl, after) {
    const apply = () => {
      if (!rootEl.isConnected) return;
      rootEl.style.marginLeft = '';
      rootEl.style.width = '';
      const vw = document.documentElement.clientWidth;
      if (vw && vw > 900) { // narrow windows use the normal width and hide the banners
        const left = rootEl.getBoundingClientRect().left;
        rootEl.style.marginLeft = `${-left}px`;
        rootEl.style.width = `${vw}px`;
      }
      if (after) after();
    };
    apply();
    window.addEventListener('resize', apply);
    window.addEventListener('load', apply);
    setTimeout(apply, 500);
    setTimeout(apply, 2500);
  }

  /**
   * Banner boxes: as tall as the stage, as wide as their shape allows (height x ratio), but never wider than the side of the
   * page they sit in. The box hugs the profile; whatever is left over stays an empty gap at the edge of the page.
   */
  function shapeBanners(stage, ratio) {
    if (!stage.isConnected) return;
    const banners = $$('.dpc-banner', stage);
    banners.forEach((b) => b.style.removeProperty('--dpc-bw'));
    if (!banners.length || document.documentElement.clientWidth <= 900) return;
    const height = stage.getBoundingClientRect().height;
    if (!height) return;
    banners.forEach((b) => {
      const slot = b.getBoundingClientRect().width; // measured while the box fills its side
      if (slot) b.style.setProperty('--dpc-bw', `${Math.round(Math.min(slot, height * ratio))}px`);
    });
  }

  /** Recent uploads / favorites, their switch, Danbooru's blacklist box and the calendar line up with the profile instead of spanning the whole page. */
  function keepRecentInside(rootEl, main, container) {
    if (!rootEl.isConnected || !container) return;
    const parts = $$('.recent-posts, #blacklist-box, .dpc-tabs, .dpc-tail, .dpc-comments', container).filter((n) => !rootEl.contains(n));
    parts.forEach((n) => { n.style.marginLeft = ''; n.style.marginRight = ''; });
    if (document.documentElement.clientWidth <= 900) return;
    const m = main.getBoundingClientRect();
    if (!m.width) return;
    const mcs = getComputedStyle(main);
    const left = m.left + (parseFloat(mcs.paddingLeft) || 0);
    const right = m.right - (parseFloat(mcs.paddingRight) || 0);
    parts.forEach((n) => {
      const parent = n.parentElement || container;
      const pr = parent.getBoundingClientRect();
      const pcs = getComputedStyle(parent);
      const parentLeft = pr.left + (parseFloat(pcs.paddingLeft) || 0) + (parseFloat(pcs.borderLeftWidth) || 0);
      const parentRight = pr.right - (parseFloat(pcs.paddingRight) || 0) - (parseFloat(pcs.borderRightWidth) || 0);
      // (negative is fine: the "simple" layout starts further left than the page's own padding)
      n.style.marginLeft = `${Math.max(-120, Math.round(left - parentLeft))}px`;
      n.style.marginRight = `${Math.max(-120, Math.round(parentRight - right))}px`;
    });
  }

  /**
   * Small changes to Danbooru's own statistics table on a customized profile:
   *  - the "API Key" row is gone (the link is in the navigation bar now);
   *  - the "Flags" count is hidden behind a Reveal button; people who cannot see it natively get the number the owner chose to
   *    share (a plain number, no link), or "hidden".
   */
  function tuneStats(block, profile) {
    const rows = $$('tr', block);
    const labelOf = (r) => ((r.cells && r.cells[0] && r.cells[0].textContent) || '').trim().toLowerCase();
    const api = rows.find((r) => labelOf(r) === 'api key');
    if (api) api.remove();

    const flags = rows.find((r) => labelOf(r) === 'flags');
    if (flags && flags.cells[1]) {
      const td = flags.cells[1];
      const real = el('span', { class: 'dpc-flags-real', style: { display: 'none' } }, Array.from(td.childNodes));
      const button = el('button', { type: 'button', class: 'dpc-reveal', title: 'Show the flag count', text: 'Reveal count' });
      button.addEventListener('click', () => { button.remove(); real.style.display = ''; });
      td.replaceChildren(button, real);
      return;
    }
    const shared = profile.share_flag_count === true && Number.isInteger(profile.flag_count) && profile.flag_count >= 0 ? profile.flag_count : null;
    const value = shared !== null ? el('span', { class: 'dpc-flags-shared', text: String(shared) }) : el('span', { class: 'dpc-flags-hidden', text: 'hidden' });
    const row = el('tr', { class: 'dpc-flags-row' }, el('th', { text: 'Flags' }), el('td', {}, value));
    const feedback = rows.find((r) => labelOf(r) === 'feedback');
    if (feedback) feedback.before(row);
    else (block.querySelector('tbody') || block.querySelector('table') || block).append(row);
  }

  /** The birthday of a person who made it public: a row right below Danbooru's "Join Date" (2.2.0). */
  function addBirthdayRow(block, iso) {
    if (!block || !Birthday.parse(iso)) return;
    const labelOf = (r) => ((r.cells && r.cells[0] && r.cells[0].textContent) || '').trim().toLowerCase();
    const joined = $$('tr', block).find((r) => labelOf(r) === 'join date');
    const row = el('tr', { class: 'dpc-bday-row' }, el('th', { text: 'Birthday' }), el('td', {}, Birthday.longText(iso), Birthday.active(iso) ? ' \u{1F389}' : ''));
    if (joined) joined.after(row);
    else (block.querySelector('tbody') || block.querySelector('table') || block).append(row);
  }

  /** 2.5.0: this opening of a profile is counted. Resolves to { visits, likes, liked } or null. The passkey only puts your name to it. */
  function countVisit(profileId) {
    const me = currentUser();
    return server('POST', '/api/visit', { profile_id: profileId, user_id: me.id || undefined, user_name: me.name || undefined, passkey: (me.id && Passkeys.get(me.id)) || undefined })
      .then((res) => {
        if (!(res.data && res.data.ok)) return null;
        if (res.data.bad_passkey && me.id) Passkeys.del(me.id);
        return res.data;
      });
  }

  /** "Profile visits" at the very bottom of Danbooru's statistics table; its owner can open who came. */
  function addVisitsRow(block, visits, own) {
    if (!block || !Number.isFinite(visits)) return;
    const value = own
      ? el('a', { href: '#', class: 'dpc-visits', title: 'Who visited your profile', text: String(visits), onclick: (e) => { e.preventDefault(); Social.openVisitors(); } })
      : el('span', { class: 'dpc-visits', text: String(visits) });
    const row = el('tr', { class: 'dpc-visits-row' }, el('th', { text: 'Profile visits' }), el('td', {}, value));
    (block.querySelector('tbody') || block.querySelector('table') || block).append(row);
  }

  async function fillBio(container, text, embedModes, embeds = true) {
    if (!text || !text.trim()) {
      container.classList.add('dpc-bio-empty');
      container.textContent = 'No bio yet.';
      return;
    }
    const html = await renderDText(text, { embeds });
    if (html === null) {
      container.style.whiteSpace = 'pre-wrap';
      container.textContent = text;
      return;
    }
    container.innerHTML = html;
    applyEmbedLayout(container, embedModes);
    await enhanceEmbeds(container, { guard: true });
  }

  async function fillHighlights(section, items) {
    if (!section) return;
    // The cards are created in order first, then filled in as the data arrives.
    const cards = items.map((h) => {
      const media = el('div', { class: 'dpc-hl-media' });
      const card = el('div', { class: 'dpc-hl', 'data-post-id': String(h.post_id) }, media);
      section.append(card);
      return { h, card, media };
    });
    await Promise.all(
      cards.map(async ({ h, card, media }) => {
        const infoP = mediaInfo('post', h.post_id);
        let node = null;
        // A hidden picture keeps the size it would have (so nothing jumps when it is shown or hidden again).
        infoP.then((i) => { if (i && i.width && i.height) media.style.setProperty('--ar', `${i.width} / ${i.height}`); });
        // Highlights are posts, so they know their tags and rating: the blacklist and rating guard decide whether the picture is shown.
        Guard.protect(media, () => infoP.then((i) => (i ? postCtx(i, null) : null)), {
          show: () =>
            infoP.then((i) => {
              if (node || !i || !(i.still || i.src)) return;
              node = buildMedia(i);
              media.append(node);
            }),
          hide: () => { if (node) $$('video', node).forEach((v) => v.pause()); },
        });
        const info = await infoP;
        if (!(info && (info.still || info.src))) media.append(el('div', { class: 'dpc-hl-missing' }, el('a', { href: `/posts/${h.post_id}`, target: '_blank', rel: 'noopener', text: `post #${h.post_id}` }), ' is not available'));
        if (!h.text) return;
        const caption = el('div', { class: 'dpc-hl-text prose' });
        card.append(caption);
        const html = await renderDText(h.text, { inline: true, embeds: false });
        if (html === null) {
          caption.textContent = h.text;
        } else {
          caption.innerHTML = html;
          $$('a', caption).forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
        }
      })
    );
  }

  function adoptInsights(h1, slot) {
    const find = () => $('span[style*="inline-flex"]', h1) || (($('[class*="analytics-entry-btn"]') || {}).parentElement || null);
    const adopt = () => {
      const stats = find();
      if (!stats) return false;
      if (stats.parentElement !== slot) {
        slot.style.fontSize = getComputedStyle(h1).fontSize; // the controls were sized for the heading they came from
        Object.assign(stats.style, {
          margin: '0',
          order: 'unset',
          transformOrigin: 'left top',
          transform: `scale(${CONFIG.INSIGHTS_SCALE})`,
          display: 'inline-flex',
        });
        slot.append(stats);
      }
      return true;
    };
    if (adopt()) return;
    // Insights adds its controls a little after the page loads: watch for them for a while.
    const obs = new MutationObserver(() => { if (adopt()) obs.disconnect(); });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => obs.disconnect(), 60000);
  }

  // =====================================================================
  // ASSET PAGE: "Tag asset" and "History" (1.5.0)
  //   An asset has no tags and no rating on Danbooru. Anybody running the script can give it both here (like a wiki: every change is kept in
  //   the history with before and after, and the site admin can undo or lock). The record is stored on the profile server, and everybody's
  //   blacklist and rating settings use it. Tagging an asset is also what lets people use it as a picture, banner or bio embed.
  // =====================================================================

  const RATING_HINTS = {
    g: 'Safe for everyone',
    s: 'Suggestive, but not sexual',
    q: 'Sexually suggestive or partial nudity',
    e: 'Explicit sexual content',
  };

  /** Autocomplete for the tag box: asks Danbooru, which knows every tag. Quietly returns nothing when that does not work. */
  async function tagSuggestions(word) {
    try {
      const list = await getJson(`/autocomplete.json?search%5Bquery%5D=${encodeURIComponent(word)}&search%5Btype%5D=tag_query&limit=8`);
      if (!Array.isArray(list)) return [];
      return list
        .map((it) => ({ name: String(it.value || it.label || it.name || '').trim().replace(/ /g, '_').toLowerCase(), count: it.post_count }))
        .filter((it) => it.name && !/^[-~]/.test(it.name))
        .slice(0, 8);
    } catch (e) {
      return [];
    }
  }

  const when = (seconds) => {
    const d = new Date(Number(seconds) * 1000);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
  };

  const tagWords = (text) => String(text || '').split(/\s+/).filter(Boolean);

  // =====================================================================
  // MEDALS AND BADGES (1.6.0)
  //   achievement medals: numbers from a person's Danbooru profile page (and a few searches) + the list of medals the server keeps;
  //   feedback badges: the people who gave positive feedback, as small profile pictures;
  //   temporary profiles: a visitor can "Fetch badges" of somebody who does not use the script.
  // The script of the person themselves collects and sends their numbers; the medal LEVELS are worked out here from those numbers and the
  // definitions (so a changed threshold on the /database site changes every profile at once).
  // =====================================================================

  const DEFAULT_FACE = 'https://cdn.donmai.us/original/90/2c/902c80730ace84ab81e87c1ff5c348c3.png'; // for a feedback giver without a picture
  const BADGE_REFRESH_SECONDS = 12 * 3600; // an own profile refreshes its numbers when they are older than this
  const BADGE_RETRY_SECONDS = 30 * 60; // after a failed try, wait this long
  const BADGE_TEMP_REFRESH_SECONDS = 24 * 3600; // 2.1.0: medals read for somebody else are read again by a visitor when they are older than this
  const FEEDBACK_SHOWN = 36;

  const nameForSearch = (name) => String(name || '').trim().replace(/ /g, '_');
  const numbersIn = (text) => (String(text || '').match(/\d[\d,]*/g) || []).map((n) => Number(n.replace(/,/g, '')));

  const BadgeData = {
    /** The statistics table of somebody's Danbooru profile page: { 'post changes': '1234', ... } (lower-case labels). */
    async readRows(userId) {
      const r = await fetch(`/users/${userId}`, { credentials: 'same-origin' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
      const rows = {};
      for (const row of $$('table.user-statistics tr', doc)) {
        const th = row.cells && row.cells[0];
        const td = row.cells && row.cells[1];
        if (th && td) {
          const label = th.textContent.replace(/\s+/g, ' ').trim().toLowerCase();
          rows[label] = td.textContent.replace(/\s+/g, ' ').trim();
          // the earlier names of a person are links: how many of them is the count (2.2.2)
          if (/^(previous|past|old|former) (user ?)?names?$|^name (history|changes)$/.test(label)) rows[label + ' [links]'] = String(td.querySelectorAll('a').length);
        }
      }
      return rows;
    },

    /** How many earlier names a member has had, from Danbooru's name change requests (members can read them); null when that cannot be read. */
    async pastNames(userId) {
      try {
        const list = await getJson(`/user_name_change_requests.json?search%5Buser_id%5D=${userId}&limit=100`);
        if (!Array.isArray(list)) return null;
        // (only this person's approved changes: a list that is not narrowed down to one person must never count for them)
        return list.filter((r) => r && Number(r.user_id) === Number(userId) && (!r.status || r.status === 'approved')).length;
      } catch (e) {
        return null;
      }
    },

    /** How many posts a search finds (null when Danbooru refuses it: too many tags for the viewer's level, a rate limit...). */
    async count(tags) {
      try {
        const j = await getJson(`/counts/posts.json?tags=${encodeURIComponent(tags)}`);
        const n = j && j.counts ? j.counts.posts : j && j.posts;
        return Number.isFinite(n) ? n : null;
      } catch (e) {
        return null;
      }
    },

    /** The people who gave this user positive feedback: [{ id, name }]. */
    async feedback(userId) {
      const out = [];
      const seen = new Set();
      for (let page = 1; page <= 5; page += 1) {
        let rows;
        try {
          rows = await getJson(`/user_feedbacks.json?search%5Buser_id%5D=${userId}&search%5Bcategory%5D=positive&only=creator_id&limit=200&page=${page}`);
        } catch (e) {
          break;
        }
        if (!Array.isArray(rows) || !rows.length) break;
        for (const f of rows) {
          const id = Number(f && f.creator_id);
          if (id > 0 && !seen.has(id)) { seen.add(id); out.push({ id, name: '' }); }
        }
        if (rows.length < 200) break;
      }
      for (let i = 0; i < out.length; i += 100) {
        const part = out.slice(i, i + 100);
        try {
          const users = await getJson(`/users.json?search%5Bid%5D=${part.map((f) => f.id).join(',')}&only=id,name&limit=100`);
          const byId = new Map((Array.isArray(users) ? users : []).map((u) => [Number(u.id), String(u.name || '').replace(/_/g, ' ')]));
          part.forEach((f) => { f.name = byId.get(f.id) || ''; });
        } catch (e) {
          break;
        }
      }
      return out.slice(0, 300);
    },

    /**
     * Collects everything for one person. `own`: it is the person's own profile (flags are only sent when they chose to share the flag count).
     * Throws when the profile page cannot be read.
     */
    async collect({ userId, name, defs, own, shareFlags, flagFallback }) {
      const rows = await this.readRows(userId);
      const first = (...labels) => {
        for (const label of labels) {
          const n = numbersIn(rows[label])[0];
          if (Number.isFinite(n)) return n;
        }
        return null;
      };
      const nm = nameForSearch(name);
      const note = numbersIn(rows['note changes']);
      const inPosts = /\bin\s+(\d[\d,]*)\s+posts?\b/i.exec(rows['note changes'] || '');
      const joined = /(\d{4}-\d{2}-\d{2})/.exec(rows['join date'] || '');
      const stats = {
        uploads: first('uploads', 'post uploads', 'posts'),
        approvals: first('approvals'),
        post_changes: first('post changes'),
        note_changes: note.length ? note[0] : null,
        translated_posts: inPosts ? Number(inPosts[1].replace(/,/g, '')) : null,
        flags: own && shareFlags ? first('flags', 'post flags') ?? (Number.isInteger(flagFallback) ? flagFallback : null) : null,
      };
      if (joined) stats.joined = joined[1];
      // the other numbers of the statistics table, for the medals the admin makes (2.2.2): only the ones that could be read are sent
      const addNum = (key, n) => { if (Number.isFinite(n)) stats[key] = n; };
      const part = (re, text) => { const m = re.exec(text || ''); return m ? Number(m[1].replace(/,/g, '')) : null; };
      addNum('deleted_posts', first('deleted posts'));
      addNum('favorites', first('favorites'));
      addNum('votes_posts', part(/(\d[\d,]*)\s+posts?\b/i, rows.votes));
      addNum('votes_comments', part(/(\d[\d,]*)\s+comments?\b/i, rows.votes));
      addNum('votes_forum_posts', part(/(\d[\d,]*)\s+forum\s+posts?\b/i, rows.votes));
      addNum('favorite_groups', first('favorite groups'));
      addNum('wiki_changes', first('wiki page changes', 'wiki changes'));
      addNum('artist_changes', first('artist changes'));
      addNum('commentary_changes', first('commentary changes', 'artist commentary changes'));
      addNum('pool_changes', first('pool changes'));
      addNum('forum_posts', first('forum posts'));
      addNum('comments', first('comments'));
      addNum('commented_posts', part(/\bin\s+(\d[\d,]*)\s+posts?\b/i, rows.comments));
      addNum('appeals', first('appeals', 'post appeals'));
      addNum('feedback_positive', part(/positive:\s*(\d[\d,]*)/i, rows.feedback));
      addNum('feedback_neutral', part(/neutral:\s*(\d[\d,]*)/i, rows.feedback));
      addNum('feedback_negative', part(/negative:\s*(\d[\d,]*)/i, rows.feedback));
      const levelAt = ['member', 'gold', 'platinum', 'builder', 'contributor', 'approver', 'moderator', 'admin', 'owner'].indexOf(String(rows.level || '').trim().toLowerCase());
      if (levelAt >= 0) stats.level_rank = levelAt + 1;
      const pastLabel = Object.keys(rows).find((k) => /^(previous|past|old|former) (user ?)?names?$|^name (history|changes)$/.test(k));
      if (pastLabel) {
        const links = Number(rows[pastLabel + ' [links]']);
        const text = String(rows[pastLabel] || '').trim();
        stats.past_names = links > 0 ? links : !text || /^(none|n\/a|-+)$/i.test(text) ? 0 : text.split(/\s*,\s*/).filter(Boolean).length;
      } else {
        const n = await this.pastNames(userId);
        if (n !== null) stats.past_names = n;
      }
      // Danbooru's page does not say how many posts the notes are on: ask for the posts the person noted.
      if (stats.translated_posts === null && nm) stats.translated_posts = await this.count(`noter:${nm}`);

      const extra = {};
      for (const def of defs || []) {
        if (def.source === 'stat' || !nm) continue;
        const search = def.source === 'tag' ? `user:${nm} ${def.req}` : String(def.req || '').replace(/\{name\}/g, nm);
        const n = await this.count(search);
        if (n !== null) extra[def.id] = n;
      }
      const feedback = await this.feedback(userId);
      return { stats, extra, feedback };
    },

    sendOwn(user, data, passkey) {
      return server('POST', '/api/badges', { user_id: user.id, user_name: user.name || undefined, passkey: passkey || Passkeys.get(user.id) || undefined, ...data });
    },

    scan(user, target, data) {
      return server('POST', '/api/scan', { user_id: user.id, user_name: user.name || undefined, passkey: Passkeys.get(user.id) || undefined, target_id: target.id, target_name: target.name || undefined, ...data });
    },

    /**
     * Reads somebody else's medal numbers and feedback from Danbooru and sends them as a visitor (2.1.0). Never throws. Resolves to
     * { state, badges, message }: 'ok' (saved), 'recent' (somebody read them a short while ago: those are shown), 'own' (the person uses the
     * script and has their own numbers), 'locked' (a passkey is needed), 'login', 'config' or 'error'.
     */
    async fetchFor(target, defs, onStep) {
      const me = currentUser();
      if (!me.id) return { state: 'login', message: 'Log in to Danbooru first.' };
      if (!serverConfigured()) return { state: 'config', message: 'CONFIG.SERVER in the script is not set yet.' };
      // no passkey on this browser while the server asks for one: say so before anything is read from Danbooru
      if (!Passkeys.get(me.id)) {
        const st = await loadStatus();
        if (st && st.verification !== 'off') return { state: 'locked', message: 'Open "Customize Profile" and unlock it with your passkey first.' };
      }
      try {
        if (onStep) onStep('Reading the profile, the feedback and the medal numbers...');
        const data = await this.collect({ userId: target.id, name: target.name, defs: defs || [], own: false });
        const res = await this.scan(me, target, data);
        const d = res.data;
        if (d && d.ok) return { state: 'ok', badges: d.badges };
        if (d && d.error === 'recent' && d.badges) return { state: 'recent', badges: d.badges };
        if (d && (d.error === 'passkey_required' || d.error === 'bad_passkey')) return { state: 'locked', message: 'Open "Customize Profile" and unlock it with your passkey first.' };
        if (d && d.error === 'has_profile') return { state: 'own', message: 'This person uses the script now and has their own numbers. Reload the page.' };
        return { state: 'error', message: errMsg(res) };
      } catch (e) {
        return { state: 'error', message: 'Could not read that profile from Danbooru (' + (e && e.message ? e.message : 'error') + ').' };
      }
    },

    /**
     * Collects and sends the numbers of the logged-in user's own profile. Without `force` it does nothing while the saved numbers are
     * fresh, or after a recent failed try. Resolves to the badges the server saved (or null); with `force` a failure throws a readable error.
     * `page` / `defs` / `profile` are optional (the settings window and the profile editor do not have them): the definitions and the
     * profile are then asked from the server.
     */
    async refreshOwn({ page, profile, badges, defs, force, passkey } = {}) {
      const user = currentUser();
      if (!user.id) { if (force) throw new Error('Log in to Danbooru first.'); return null; }
      if (page && user.id !== page.userId) return null;
      if (!serverConfigured()) { if (force) throw new Error('CONFIG.SERVER in the script is not set yet.'); return null; }
      const t = Math.floor(Date.now() / 1000);
      if (!force) {
        if (badges && badges.kind === 'own' && t - (badges.updated_at || 0) < BADGE_REFRESH_SECONDS) return null;
        if (t - (Number(Store.get('badgeTry.' + user.id, 0)) || 0) < BADGE_RETRY_SECONDS) return null;
      }
      Store.set('badgeTry.' + user.id, t);
      try {
        if (!defs || !profile) {
          const r = await server('GET', `/api/profile/${user.id}`);
          if (r.data && r.data.ok) {
            if (!defs) defs = r.data.medal_defs || [];
            if (!profile) profile = r.data.profile || {};
          }
        }
        const name = (page && page.nameLink && page.nameLink.textContent.trim()) || user.name;
        const data = await this.collect({ userId: user.id, name, defs: defs || [], own: true, shareFlags: !!(profile && profile.share_flag_count === true), flagFallback: profile && profile.flag_count });
        const res = await this.sendOwn({ ...user, name }, data, passkey);
        if (res.data && res.data.ok) { Store.set('badgeTry.' + user.id, 0); return res.data.badges; }
        if (force) {
          if (res.data && (res.data.error === 'passkey_required' || res.data.error === 'bad_passkey')) throw new Error('Open "Customize Profile" and unlock it with your passkey first.');
          throw new Error(errMsg(res));
        }
      } catch (e) {
        if (force) throw e;
      }
      return null;
    },
  };

  /**
   * Hover / focus box under a medal or a badge. It only exists in the layout while it is shown (a hidden box that sticks out of the window would
   * still make the page scroll sideways), is centred on its owner and nudged back in at the edges of the window.
   */
  function attachTip(owner, tip) {
    const open = () => {
      owner.classList.add('dpc-tip-open');
      tip.style.setProperty('--dx', '0px');
      const r = tip.getBoundingClientRect();
      const vw = document.documentElement.clientWidth || window.innerWidth || 0;
      let dx = 0;
      if (vw && r.left < 6) dx = 6 - r.left;
      else if (vw && r.right > vw - 6) dx = vw - 6 - r.right;
      if (dx) tip.style.setProperty('--dx', `${Math.round(dx)}px`);
    };
    const close = () => owner.classList.remove('dpc-tip-open');
    owner.addEventListener('mouseenter', open);
    owner.addEventListener('mouseleave', close);
    owner.addEventListener('focus', open);
    owner.addEventListener('blur', close);
  }

  // =====================================================================
  // BIRTHDAYS (2.2.0)
  //   A person can write their birthday (day/month/year) in the profile editor. Only a public one is sent to the server; a private one stays in
  //   this browser. A public birthday is shown under the join date, gives the "Unc" medal, and on the birthday (and the day after, because of the
  //   time zones: it is counted in the viewer's own time) the person's profile picture wears a party hat everywhere and their profile plays confetti once.
  // =====================================================================
  const Birthday = {
    MONTHS: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],

    /** "24/03/2001" (also 24.3.2001 or 2001-03-24) -> { y, m, d, iso } for a real date that is not in the future and not before 1900, else null. */
    parse(text, now = new Date()) {
      const t = String(text === null || text === undefined ? '' : text).trim();
      let y, m, d;
      let x = /^(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{4})$/.exec(t);
      if (x) { d = Number(x[1]); m = Number(x[2]); y = Number(x[3]); }
      else if ((x = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t))) { y = Number(x[1]); m = Number(x[2]); d = Number(x[3]); }
      else return null;
      if (y < 1900 || m < 1 || m > 12 || d < 1) return null;
      const dt = new Date(Date.UTC(y, m - 1, d));
      if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
      if (dt.getTime() > now.getTime() + 14 * 3600 * 1000) return null;
      const p2 = (n) => String(n).padStart(2, '0');
      return { y, m, d, iso: `${y}-${p2(m)}-${p2(d)}` };
    },

    toText(iso) {
      const b = this.parse(iso);
      return b ? `${String(b.d).padStart(2, '0')}/${String(b.m).padStart(2, '0')}/${b.y}` : '';
    },

    longText(iso) {
      const b = this.parse(iso);
      return b ? `${b.d} ${this.MONTHS[b.m - 1]} ${b.y}` : '';
    },

    /** Age in whole years on the viewer's date, or null. */
    age(iso, now = new Date()) {
      const b = this.parse(iso, now);
      if (!b) return null;
      let a = now.getFullYear() - b.y;
      const m = now.getMonth() + 1;
      if (m < b.m || (m === b.m && now.getDate() < b.d)) a -= 1;
      return a >= 0 ? a : null;
    },

    /** Is that calendar day the birthday? (29 February is celebrated on 28 February in years without a 29 February) */
    matches(b, date) {
      const m = date.getMonth() + 1;
      const d = date.getDate();
      if (b.m === m && b.d === d) return true;
      if (b.m === 2 && b.d === 29 && m === 2 && d === 28) {
        const y = date.getFullYear();
        return !((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0);
      }
      return false;
    },

    /** Is it the person's birthday on the viewer's date, or was it yesterday? (the extra day covers the time zones) */
    active(iso, now = new Date()) {
      const b = this.parse(iso, now);
      if (!b) return false;
      return this.matches(b, now) || this.matches(b, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    },

    /** The party hat for a picture box (the box must be position: relative), or null when it is not the person's birthday. `round`: the picture is a circle. */
    hat(iso, round, small) {
      if (!iso || !this.active(iso)) return null;
      const img = el('img', { class: `dpc-hat${round ? ' dpc-hat-round' : ''}${small ? ' dpc-hat-small' : ''}`, src: CONFIG.HAT.URL, alt: '', referrerpolicy: 'no-referrer', decoding: 'async', draggable: 'false' });
      img.addEventListener('error', () => img.remove());
      img.addEventListener('load', () => {
        if (img.naturalHeight) img.style.setProperty('--dpc-brim', `${((CONFIG.HAT.BRIM * img.naturalWidth * 100) / img.naturalHeight).toFixed(2)}%`);
      });
      return img;
    },
  };

  /* <confetti> */
  const Confetti = {
    armed: false,
    PALETTE: ['#ff3b5c', '#ff7a2f', '#ffc928', '#7bdc3c', '#21c98a', '#27b4ff', '#3d6bff', '#9a5cff', '#ff4fd0', '#f5f5f5'],

    /** Plays once, CONFIG.CONFETTI.DELAY_MS after the page finished loading. */
    later() {
      if (this.armed) return;
      this.armed = true;
      const go = () => setTimeout(() => { try { this.play(); } catch (e) { console.error('[Profile Customizer] confetti', e); } }, CONFIG.CONFETTI.DELAY_MS);
      if (document.readyState === 'complete') go();
      else window.addEventListener('load', go, { once: true });
    },

    /**
     * Two bursts, one from the bottom left and one from the bottom right corner, toward the middle. Every piece flies out fast, the air slows it
     * down quickly (that is the drag), and then it tumbles and sways slowly down. It is drawn on one canvas that covers the page and is removed
     * when the last piece has left, or after 12 seconds.
     */
    play() {
      if (document.getElementById('dpc-confetti')) return;
      try { if (CONFIG.CONFETTI.RESPECT_REDUCED_MOTION && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return; } catch (e) { /* ignore */ }
      const W = window.innerWidth;
      const H = window.innerHeight;
      if (!(W > 80 && H > 80)) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const canvas = el('canvas', { id: 'dpc-confetti', 'aria-hidden': 'true', style: { position: 'fixed', left: '0', top: '0', width: `${W}px`, height: `${H}px`, pointerEvents: 'none', zIndex: '2147483000' } });
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      const rnd = (a, b) => a + Math.random() * (b - a);
      const piece = Math.max(5, Math.min(13, W * 0.0085)); // the size of a piece follows the screen
      const perSide = Math.round(Math.min(220, Math.max(80, W / 4))); // pieces per cannon
      const parts = [];
      for (let side = 0; side < 2; side += 1) {
        const dir = side === 0 ? 1 : -1; // 1: flies to the right (from the left corner)
        for (let i = 0; i < perSide; i += 1) {
          const k = rnd(1.8, 3.2); // drag: how quickly the burst dies down
          const dx = rnd(0.1, 0.56) * W; // how far toward the middle it gets
          const dy = rnd(0.3, 0.95) * H; // how high it gets
          const size = piece * rnd(0.7, 1.35);
          const color = this.PALETTE[Math.floor(Math.random() * this.PALETTE.length)];
          parts.push({
            x: side === 0 ? rnd(-4, 12) : W - rnd(-4, 12), y: H + rnd(-8, 6),
            vx: dir * dx * k, vy: -dy * k, k,
            vt: rnd(0.09, 0.18) * H, // the slow fall
            swayA: rnd(10, 45), swayF: rnd(1.4, 3.2), swayP: rnd(0, 6.3),
            rot: rnd(0, 6.3), spin: rnd(-8, 8), flip: rnd(0, 6.3), flipV: rnd(5, 13),
            w: size, h: size * rnd(0.45, 0.65), color,
            delay: rnd(0, 0.35), t: 0, done: false,
          });
        }
      }
      document.body.append(canvas);
      let last = null;
      let start = null;
      const finish = () => canvas.remove();
      const frame = (now) => {
        if (!canvas.isConnected) return;
        if (start === null) start = now;
        const dt = last === null ? 0 : Math.min(0.05, (now - last) / 1000);
        last = now;
        const elapsed = (now - start) / 1000;
        ctx.clearRect(0, 0, W, H);
        ctx.globalAlpha = elapsed > 10.5 ? Math.max(0, 1 - (elapsed - 10.5) / 1.5) : 1;
        let alive = 0;
        for (const p of parts) {
          if (p.done) continue;
          if (p.delay > 0) { p.delay -= dt; alive += 1; continue; }
          p.t += dt;
          const sway = Math.sin(p.t * p.swayF + p.swayP) * p.swayA;
          p.vx += (sway - p.vx) * p.k * dt;
          p.vy += (p.vt - p.vy) * p.k * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.rot += p.spin * dt;
          p.flip += p.flipV * dt;
          if (p.y > H + 24 || p.x < -60 || p.x > W + 60) { p.done = true; continue; }
          alive += 1;
          const c = Math.cos(p.flip);
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.scale(1, c);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
          if (c < 0) { ctx.fillStyle = 'rgba(0,0,0,.18)'; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); } // the back of the paper is a bit darker
          ctx.restore();
        }
        if (!alive || elapsed > 12) return finish();
        window.requestAnimationFrame(frame);
      };
      window.requestAnimationFrame(frame);
    },
  };
  /* </confetti> */

  /* A colour chooser (2.7.0): a palette that opens under the field, and a box for a colour code. The browser's own chooser is only a handful of colours on some phones. */
  const Colours = {
    /* the hues of the palette, one row of shades each: [name, hue, saturation] */
    ROWS: [['Red', 0, 85], ['Vermilion', 14, 88], ['Orange', 28, 92], ['Amber', 42, 95], ['Yellow', 54, 95], ['Lime', 80, 72], ['Green', 115, 60], ['Emerald', 145, 65], ['Teal', 170, 70], ['Cyan', 188, 80],
      ['Sky', 203, 85], ['Blue', 218, 85], ['Indigo', 240, 70], ['Violet', 260, 75], ['Purple', 280, 68], ['Magenta', 305, 72], ['Pink', 328, 80], ['Rose', 346, 82], ['Brown', 24, 45], ['Grey', 0, 0]],
    SHADES: [92, 84, 76, 68, 60, 52, 44, 36, 27, 18], // lightness, light to dark
    GREYS: ['#ffffff', '#e6e6e6', '#cccccc', '#b3b3b3', '#999999', '#808080', '#666666', '#4d4d4d', '#262626', '#000000'],

    grid() {
      return this.ROWS.map(([name, hue, sat]) => ({ name, colours: name === 'Grey' ? this.GREYS : this.SHADES.map((light) => this.fromHsl(hue, sat, light)) }));
    },

    hex(r, g, b) {
      return '#' + [r, g, b].map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0')).join('');
    },

    fromHsl(h, s, l) {
      const light = l / 100;
      const a = (s / 100) * Math.min(light, 1 - light);
      const part = (n) => { const k = (n + h / 30) % 12; return 255 * (light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))); };
      return this.hex(part(0), part(8), part(4));
    },

    /** A colour code as people type it ("#fff", "c797de", "rgb(199, 151, 222)", "199 151 222", "hsl(280, 50%, 73%)", "tomato") as "#rrggbb", or ''. */
    parse(text) {
      const s = String(text || '').trim().toLowerCase().replace(/\s*;$/, '');
      if (!s) return '';
      let m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
      if (m) return '#' + (m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1].slice(0, 6));
      m = /^hsla?\(\s*([\d.]+)(?:deg)?\s*[,\s]\s*([\d.]+)%?\s*[,\s]\s*([\d.]+)%?\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/.exec(s);
      if (m) {
        const [h, sat, light] = [Number(m[1]), Number(m[2]), Number(m[3])];
        return Number.isFinite(h) && sat <= 100 && light <= 100 ? this.fromHsl(h % 360, sat, light) : '';
      }
      m = /^(?:rgba?\(\s*)?(\d{1,3}(?:\.\d+)?%?)(?:\s*,\s*|\s+)(\d{1,3}(?:\.\d+)?%?)(?:\s*,\s*|\s+)(\d{1,3}(?:\.\d+)?%?)(?:\s*[,/]\s*[\d.]+%?)?\s*\)?$/.exec(s);
      if (m) {
        const n = m.slice(1, 4).map((v) => (v.endsWith('%') ? Number(v.slice(0, -1)) * 2.55 : Number(v)));
        return n.every((v) => v >= 0 && v <= 255) ? this.hex(n[0], n[1], n[2]) : '';
      }
      // a colour by name: the browser knows them all
      if (!/^[a-z]{3,30}$/.test(s) || ['inherit', 'initial', 'unset', 'revert', 'transparent', 'currentcolor'].includes(s) || !document.body) return '';
      const probe = el('span', { style: { display: 'none' } });
      probe.style.color = s;
      if (!probe.style.color) return '';
      document.body.append(probe);
      const got = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(window.getComputedStyle(probe).color);
      probe.remove();
      return got ? this.hex(Number(got[1]), Number(got[2]), Number(got[3])) : '';
    },

    /**
     * The colour field of a form: a chip that opens the palette, the code box, and a button back to the usual colour.
     * read() -> "#rrggbb", or '' for the usual colour.
     */
    field({ value, label, usual, onChange }) {
      let now = /^#[0-9a-f]{6}$/i.test(value || '') ? value.toLowerCase() : '';
      const chip = el('button', { type: 'button', class: 'dpc-colour-chip', 'aria-label': `${label}: open the palette`, 'aria-expanded': 'false', title: 'Open the palette' });
      const code = el('input', { type: 'text', class: 'dpc-input dpc-colour-code', maxlength: '40', placeholder: '#c797de or rgb(...)', 'aria-label': `${label}: colour code`, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
      const back = el('button', { type: 'button', class: 'dpc-btn dpc-colour-usual', text: usual });
      const note = el('div', { class: 'dpc-hint dpc-colour-note' });
      const palette = el('div', { class: 'dpc-palette', style: { display: 'none' } });
      const paint = (typing) => {
        chip.style.backgroundColor = now;
        chip.classList.toggle('dpc-colour-none', !now);
        if (!typing) code.value = now;
        back.disabled = !now;
        for (const b of palette.querySelectorAll('button')) b.classList.toggle('dpc-picked', b.dataset.colour === now);
      };
      const set = (colour, typing) => {
        now = colour;
        note.textContent = '';
        paint(typing);
        if (onChange) onChange(now);
      };
      chip.addEventListener('click', () => {
        const open = palette.style.display === 'none';
        if (open && !palette.childElementCount) {
          palette.append(...this.grid().map((row) => el('div', { class: 'dpc-palette-row', role: 'group', 'aria-label': row.name },
            row.colours.map((c) => el('button', { type: 'button', 'data-colour': c, style: { backgroundColor: c }, title: c, 'aria-label': `${row.name} ${c}` })))));
          paint();
        }
        palette.style.display = open ? '' : 'none';
        chip.setAttribute('aria-expanded', String(open));
      });
      palette.addEventListener('click', (ev) => {
        const b = ev.target.closest('button[data-colour]');
        if (b) set(b.dataset.colour);
      });
      code.addEventListener('input', () => {
        const typed = code.value.trim();
        const colour = this.parse(typed);
        if (colour || !typed) set(colour, true);
        else note.textContent = 'Not a colour code yet. Try #fff, #c797de or rgb(199, 151, 222).';
      });
      code.addEventListener('change', () => { if (this.parse(code.value)) paint(); }); // tidied up into #rrggbb
      back.addEventListener('click', () => set(''));
      paint();
      return { node: el('div', { class: 'dpc-colour' }, el('div', { class: 'dpc-colour-row' }, chip, code, back), note, palette), read: () => now };
    },
  };

  /*
   * The outline of the profile picture (2.5.0: profile.pfp_outline = "#rrggbb", profile.pfp_effect; 2.7.0: profile.pfp_effect_color, profile.pfp_shape).
   * The colours and the shape are for everybody, the effects need Contributor.
   */
  const Outline = {
    EFFECTS: [['', 'None'], ['glow', 'Glow'], ['pulse', 'Pulse'], ['ring', 'Spinning ring'], ['sparkle', 'Sparkles']],
    SHAPES: [['circle', 'Circle (default)'], ['square', 'Square'], ['rounded', 'Square with round corners']],

    shape(v) {
      return this.SHAPES.some(([key]) => key === v) ? v : 'circle';
    },

    /** Puts the owner's shape on a picture box. */
    shapeBox(box, v) {
      for (const [key] of this.SHAPES) box.classList.remove('dpc-shape-' + key);
      box.classList.add('dpc-shape-' + this.shape(v));
      return box;
    },

    colour(v) {
      return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : '';
    },

    effect(v) {
      return this.EFFECTS.some(([key]) => key && key === v) ? v : '';
    },

    /** Puts the colour and the effect on a picture box (.dpc-pfp), taking away what an earlier call put there. */
    apply(box, colour, effect, effectColour) {
      for (const n of [...box.children]) if (n.classList.contains('dpc-fx')) n.remove();
      for (const [key] of this.EFFECTS) if (key) box.classList.remove('dpc-fx-' + key);
      const c = this.colour(colour);
      if (c) box.style.setProperty('--dpc-ol', c);
      else box.style.removeProperty('--dpc-ol');
      const own = this.colour(effectColour); // without one the effect follows the outline, as before
      if (own) box.style.setProperty('--dpc-fxc', own);
      else box.style.removeProperty('--dpc-fxc');
      const fx = this.effect(effect);
      if (!fx) return;
      box.classList.add('dpc-fx-' + fx);
      if (fx === 'pulse') box.append(el('span', { class: 'dpc-fx dpc-fx-halo' }));
      if (fx === 'ring') box.prepend(el('span', { class: 'dpc-fx dpc-fx-spin' }, el('i')));
      if (fx === 'sparkle') for (let i = 0; i < 6; i += 1) box.append(el('span', { class: 'dpc-fx dpc-spark', text: '\u2726', 'aria-hidden': 'true' }));
    },

    /** The fields of the profile editor, with a small preview. read() -> { shape, colour, effect, effectColour } */
    editor(base, me) {
      const shape = el('select', { class: 'dpc-select', 'aria-label': 'Picture shape' }, this.SHAPES.map(([v, t]) => el('option', { value: v, text: t })));
      shape.value = this.shape(base.pfp_shape);
      const fx = el('select', { class: 'dpc-select', 'aria-label': 'Outline effect' }, this.EFFECTS.map(([v, t]) => el('option', { value: v, text: t })));
      fx.value = this.effect(base.pfp_effect);
      fx.disabled = !me.can_bgm;
      const demo = el('div', { class: 'dpc-pfp dpc-pfp-demo' }, el('div', { class: 'dpc-pfp-ph' }));
      let draw = () => {};
      const line = Colours.field({ value: base.pfp_outline, label: 'Outline colour', usual: 'Usual colour', onChange: () => draw() });
      const glint = Colours.field({ value: base.pfp_effect_color, label: 'Effect colour', usual: 'Same as outline', onChange: () => draw() });
      const glintField = el('div', { class: 'dpc-sub-field' }, el('div', { class: 'dpc-sub-label', text: 'Effect colour' }), glint.node);
      const read = () => ({
        shape: this.shape(shape.value),
        colour: line.read(),
        effect: fx.disabled ? '' : this.effect(fx.value),
        // kept while the effect cannot be changed (no Contributor level right now): it is not thrown away
        effectColour: fx.disabled ? this.colour(base.pfp_effect_color) : (this.effect(fx.value) ? glint.read() : ''),
      });
      draw = () => {
        const v = read();
        this.shapeBox(demo, v.shape);
        this.apply(demo, v.colour, v.effect, v.effectColour);
        glintField.style.display = v.effect ? '' : 'none';
      };
      shape.addEventListener('change', draw);
      fx.addEventListener('change', draw);
      draw();
      const node = el('div', { class: 'dpc-field dpc-outline' },
        el('label', { text: 'Picture shape and outline' }),
        el('div', { class: 'dpc-outline-row' },
          demo,
          el('div', {},
            el('div', { class: 'dpc-outline-row' }, el('span', { text: 'Shape' }), shape),
            el('div', { class: 'dpc-outline-row' }, el('span', { text: 'Effect' }), fx))),
        el('div', { class: 'dpc-sub-label', text: 'Outline colour' }),
        line.node,
        glintField,
        el('div', { class: 'dpc-hint', text: me.can_bgm ? 'Shown around your profile picture. The shape is also used for your small pictures (comments, forum, friends).' : 'The shape and colour are for everybody. Effects need Contributor level or above.' }));
      return { node, read };
    },
  };

  /**
   * The order a person put their badges in (2.2.2, profile.badge_order = { medals: [medal ids], tags: [tags], feedback: [Danbooru ids] }). The badges stay in
   * their groups; inside a group the ones the person listed come first, in their order, and the others follow in the usual order.
   */
  const BadgeOrder = {
    apply(items, keyOf, order) {
      if (!Array.isArray(order) || !order.length) return items;
      const at = new Map(order.map((k, i) => [String(k), i]));
      return items
        .map((x, i) => ({ x, i, at: at.has(String(keyOf(x))) ? at.get(String(keyOf(x))) : Infinity }))
        .sort((a, b) => (a.at === b.at ? a.i - b.i : a.at - b.at))
        .map((e) => e.x);
    },
  };

  /*
   * Medal and badge pictures are shown tiny (38px), so they are loaded small whatever the picture settings say (2.7.0).
   * Danbooru's small copies are JPEG, with see-through parts turned white. A JPEG, or a picture that is already one of the site's copies,
   * loses nothing and the small copy is taken. A PNG / WebP / GIF original can be a cut-out: it stays as it is while the file is light.
   */
  const Icons = {
    CDN_RE: /^https:\/\/cdn\.donmai\.us\/(original|sample|1280x720|720x720|360x360|180x180)\/([0-9a-f]{2})\/([0-9a-f]{2})\/(?:sample-)?([0-9a-f]{32})\.(jpe?g|png|gif|webp|avif)$/i,
    LIGHT: 200 * 1024, // bytes
    KEPT: 600, // how many looked-at files are remembered
    looking: new Map(),

    /** The address to load for an icon link: a string, or a promise of one when the file has to be looked at first (once, then remembered). */
    pick(url) {
      const m = this.CDN_RE.exec(String(url || ''));
      if (!m || m[1] === '180x180') return url;
      const [, size, a, b, hash, ext] = m;
      const md5 = hash.toLowerCase();
      const small = `https://cdn.donmai.us/180x180/${a}/${b}/${md5}.jpg`;
      if (size !== 'original' || /^jpe?g$/i.test(ext)) return small;
      const seen = Store.get('iconLight', {});
      if (seen && typeof seen[md5] === 'number') return seen[md5] ? url : small;
      if (!this.looking.has(md5)) {
        this.looking.set(md5, getJson(`/media_assets.json?search%5Bmd5%5D=${md5}&limit=1&only=file_size,duration`).then((list) => {
          const asset = Array.isArray(list) ? list[0] : null;
          if (!asset || !Number.isFinite(asset.file_size)) return false;
          // an animated picture keeps its animation up to the size an animated icon may have
          const light = asset.file_size <= (Number(asset.duration) > 0 ? ICON_ANIMATED_MAX : this.LIGHT);
          const now = Object.entries(Store.get('iconLight', {}) || {}).slice(-(this.KEPT - 1));
          Store.set('iconLight', { ...Object.fromEntries(now), [md5]: light ? 1 : 0 });
          return light;
        }).catch(() => false).then((light) => { this.looking.delete(md5); return light; }));
      }
      return this.looking.get(md5).then((light) => (light ? url : small));
    },

    /** The <img> of a medal or badge icon. `loaded(address)` hears which address it got (the shine follows the shape of that one). */
    img(url, attrs, loaded) {
      const img = el('img', { referrerpolicy: 'no-referrer', decoding: 'async', ...attrs });
      const show = (address) => {
        if (address !== url) {
          img.addEventListener('error', () => { img.src = url; if (loaded) loaded(url); }, { once: true }); // no small copy: the picture itself
        }
        img.src = address;
        if (loaded) loaded(address);
      };
      const address = this.pick(url);
      if (typeof address === 'string') show(address);
      else address.then(show);
      return img;
    },
  };

  const Medals = {
    /** Years since a join date (YYYY-MM-DD), as a number with decimals, or null. */
    years(joined, nowMs = Date.now()) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(joined || '');
      if (!m) return null;
      const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      return Number.isFinite(t) ? Math.max(0, (nowMs - t) / (365.25 * 86400000)) : null;
    },

    value(def, badges, ctx) {
      const s = (badges && badges.stats) || {};
      if (def.source === 'stat') {
        if (def.req === 'age_years') return Birthday.age(ctx && ctx.birthday); // from the person's public birthday (2.2.0)
        if (def.req === 'account_years') {
          const y = this.years(s.joined);
          return y === null ? null : Math.floor(y);
        }
        return Number.isFinite(s[def.req]) ? s[def.req] : null;
      }
      const v = ((badges && badges.extra) || {})[def.id];
      return Number.isFinite(v) ? v : null;
    },

    /** Every medal the person has earned, in the order of the definitions: [{ def, value, level (1-4), need }]. */
    earned(defs, badges, ctx) {
      const list = [];
      for (const def of Array.isArray(defs) ? defs : []) {
        if (!def || !Array.isArray(def.levels) || !def.levels.length || !Array.isArray(def.icons) || !def.icons.length) continue;
        const value = this.value(def, badges, ctx);
        if (value === null) continue;
        const level = def.levels.filter((n) => value >= n).length;
        if (level < 1) continue;
        list.push({ def, value, level: Math.min(level, 4), need: def.levels[Math.min(level, 4) - 1] });
      }
      return list;
    },

    /** The words {n} {v} {unit} {name} of a medal's name, description or flavor text, replaced for this person (2.3.0: the name and the flavor text too). */
    fill(text, m, name) {
      return String(text || '').replace(/\{n\}/g, String(m.need)).replace(/\{v\}/g, String(m.value)).replace(/\{unit\}/g, m.def.unit || '').replace(/\{name\}/g, name || '');
    },
    /** 2.7.0: a progression medal can have a name of its own for each level; a level without one uses the name of the medal. */
    levelName(def, level) {
      const own = Array.isArray(def.level_names) ? def.level_names[level - 1] : '';
      return typeof own === 'string' && own.trim() ? own : def.name;
    },
    title(m, name) { return this.fill(this.levelName(m.def, m.level), m, name); },

    /** The words in the hover box under the medal's name: "5000+ posts (5323)", or the custom description. */
    describe(m, name) {
      const fmt = (n) => String(n); // plain numbers, as in his example: "5000+ posts (5323)"
      const unit = m.def.unit ? ` ${m.def.unit}` : '';
      if (m.def.description) return this.fill(m.def.description, m, name);
      return m.def.kind === 'once' ? '' : `${fmt(m.need)}+${unit} (${fmt(m.value)})`;
    },

    corsOk: new Map(),
    /** A shine that follows the shape of the icon needs the image with CORS; without it the shine covers the whole square. */
    maskable(url) {
      if (!this.corsOk.has(url)) {
        this.corsOk.set(url, new Promise((resolve) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.referrerPolicy = 'no-referrer';
          img.onload = () => resolve(true);
          img.onerror = () => resolve(false);
          img.src = url;
        }));
      }
      return this.corsOk.get(url);
    },

    /** Lets the shine of a face follow the shape of its picture, where that picture can be used as a mask. */
    shineMask(face, address) {
      this.maskable(address).then((ok) => {
        if (!ok) return;
        face.style.setProperty('--dpc-mask', `url("${address}")`);
        face.classList.add('dpc-shine-masked');
      });
    },

    node(m, name) {
      const many = m.def.icons.length >= 4;
      const icon = many ? m.def.icons[m.level - 1] : m.def.icons[0];
      const title = this.title(m, name);
      const shine = m.level >= 3;
      // a medal with the "tiers" look (2.2.0, the Unc medal) has no tint: level 1 greyscale, 2 normal, 3 white glow, 4 gold glow, like the tag badge tiers.
      // 2.7.0: a one-time medal has nothing to work up to, so it glows gold.
      const tiers = m.def.effect === 'tiers';
      const tierName = tiers ? (m.def.kind === 'once' ? 'top1' : ['top5pct', '', 'top3', 'top1'][m.level - 1]) : '';
      const face = el('span', { class: `dpc-medal-face${many || tiers ? '' : ` dpc-lv${m.level}`}${shine ? ' dpc-shine' : ''}` });
      face.append(Icons.img(icon, { alt: title }, shine ? (address) => this.shineMask(face, address) : null));
      const words = this.describe(m, name);
      const flavor = typeof m.def.flavor === 'string' ? this.fill(m.def.flavor, m, name).trim() : '';
      const tip = el('span', { class: 'dpc-tip', role: 'tooltip' }, el('strong', { text: title }), words ? el('span', { text: words }) : null, flavor ? el('span', { class: 'dpc-flavor', text: flavor }) : null);
      const medal = el('span', { class: `dpc-medal${tierName ? ` dpc-tier-${tierName}` : ''}`, tabindex: '0', 'aria-label': `${title}${words ? ': ' + words : ''}`, 'data-level': String(m.level) }, face, tip);
      attachTip(medal, tip);
      return medal;
    },
  };

  // =====================================================================
  // TAG BADGES (1.7.0; the rules and the way tags are checked were reworked in 2.2.0)
  //   A badge for a tag a person uploads a lot: a normal one needs the numbers of its category (artist 100, copyright 1000, character 150,
  //   general 200 plus 0.1% of the tag (2.3.0; before: the bigger of 300 and 0.2%), meta 500 uploads) AND a place in the top 5% of the uploaders of the tag (top 1%, top 10, top 3 and top 1 are
  //   stronger; top 10, top 3 and top 1 get an effect; the weakest, top 5%, shows greyscale). An honorary badge is for somebody who made more than 33% of a tag (it is shown in front of the others).
  //   The first person who qualifies names the badge and picks its icon; later holders just get it. A badge is kept up to date by the
  //   person's own script (about twice a day) and is only taken away when a full check says they no longer qualify.
  //   Finding the tags: Danbooru's related tags of user:NAME give how often each tag is used among the person's posts, so frequency x uploads
  //   estimates the count and only plausible tags are counted exactly. The place among the uploaders comes from Danbooru's uploader report,
  //   asked for 100 rows and, for a place between 11 and 100, for exactly 100 x that place rows (at most 10000) to learn the number of
  //   uploaders. Top 1% is only given when it is PROVEN; when it cannot be verified nothing is given and nothing is taken away.
  //   The shapes of Danbooru's related-tag and uploader-report answers are read tolerantly; they could not be tried against the live site
  //   while this was written.
  // =====================================================================

  const TAG_RECHECK_SECONDS = 12 * 3600; // the held badges of a person are re-checked when the last full check is older than this
  const TAG_RETRY_SECONDS = 30 * 60; // after a check that could not finish
  const TAG_CATEGORY_IDS = { 0: 'general', 1: 'artist', 3: 'copyright', 4: 'character', 5: 'meta' };
  const TAG_CATEGORY_NAMES = { artist: 'Artist', copyright: 'Copyright', character: 'Character', general: 'General', meta: 'Meta', advanced: 'Advanced' };
  const TAG_CATEGORY_ORDER = ['artist', 'copyright', 'character', 'general', 'meta']; // how the badges are sorted on a profile
  const TAG_CATEGORY_NUM = { artist: 1, copyright: 3, character: 4, general: 0, meta: 5 };
  const TAG_RELATED_LIMIT = { artist: 100, copyright: 100, character: 100, general: 200, meta: 100 };
  const REPORT_ROWS = 100; // the uploader report is asked for this many rows (the top uploaders of the tag)
  const REPORT_MAX_POSTS = 1000000; // Danbooru cannot make the uploader report of a tag with more posts within its time limit
  const TOP_CHECK = 15; // 2.3.0: a place this good or better (by the bot's census) is looked up again in Danbooru's uploader report before it is trusted
  const REPORT_EXCLUDE = 50; // ... and, for a place beyond them, once more with the first 50 uploaders left out (Danbooru allows about 50 left-out users): places 101 to 150
  const REPORT_REACH_RETRY_SECONDS = 24 * 3600; // after Danbooru refused that second request (a free member has fewer tags per search) it is not tried again for a day
  const TAG_MAX_VERIFY = 60; // tags counted exactly per person
  const IMAGE_LINK_RE = /^https:\/\/([a-z0-9-]+\.)*donmai\.us\/[^\s"'<>\\]{1,300}$/i;
  const ICON_ANIMATED_MAX = 2 * 1048576; // 2.3.0: the biggest animated file (bytes) that may be an icon taken from a post or asset; a pasted direct link is not checked
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const isoToday = () => new Date().toISOString().slice(0, 10);

  // ---- the rules: what a tag needs to become a badge. The same numbers and the same decisions as the Worker (tagrules.js) and the Python scripts.
  const TagRules = {
    DEFAULTS: {
      artist: { min: 100, honorary: 100, pct: 0, plus: false },
      copyright: { min: 1000, honorary: 500, pct: 0, plus: false },
      character: { min: 150, honorary: 75, pct: 0, plus: false },
      general: { min: 200, honorary: 250, pct: 0.1, plus: true },
      meta: { min: 500, honorary: 100, pct: 0, plus: false },
    },
    HONORARY_PERCENT: 33,
    // 2.7.0: these numbers are set by the owner on the /database site ("Rules" tab) and come with the tag rules; what is written here is what applies without them.
    ranks: { pct4: 1, pct5: 5 }, // the two percentage tiers ("top 1%" and "top 5%"; their ids stay top1pct and top5pct)
    votes: { suggest_need: 10, suggest_days: 7, rename_need: 1, rename_days: 3, exclude_days: 3 },
    CACHE_SECONDS: 6 * 3600,
    rules: null,
    excluded: new Set(), // tags the people voted out: never counted, never offered
    minScore: 2,
    badge: null, // 2.3.0: the rules of the "request to be made a badge" vote { freeBelow, mid, high, highFrom, days, categories }; null = the server does not know them (older server)
    adminRestore: null, // 2.3.0: what bringing back a tag that the ADMIN took out takes { need, days }
    loading: null,

    isBlocked(tag) {
      return /commentary/.test(String(tag || ''));
    },

    /** The rules with anything missing or silly replaced by the defaults. */
    clean(input) {
      const src = input && typeof input === 'object' ? input : {};
      const out = {};
      for (const c of TAG_CATEGORY_ORDER) {
        const r = src[c] && typeof src[c] === 'object' ? src[c] : {};
        const ok = (n) => Number.isSafeInteger(n) && n >= 1 && n <= 1e7;
        const pctOk = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 50;
        out[c] = { min: ok(r.min) ? r.min : this.DEFAULTS[c].min, honorary: ok(r.honorary) ? r.honorary : this.DEFAULTS[c].honorary, pct: pctOk(r.pct) ? Math.round(r.pct * 1000) / 1000 : this.DEFAULTS[c].pct, plus: typeof r.plus === 'boolean' ? r.plus : (src[c] && typeof src[c] === 'object' ? false : this.DEFAULTS[c].plus) };
      }
      return out;
    },

    /** The rules right now: what the server said last (kept for a few hours), else the defaults. */
    get() {
      if (!this.rules) {
        const saved = Store.get('tagRules', null);
        this.rules = this.clean(saved && saved.rules);
        if (saved && Array.isArray(saved.excluded)) this.excluded = new Set(saved.excluded.filter((t) => typeof t === 'string'));
        if (saved && Number.isFinite(saved.min_score)) this.minScore = saved.min_score;
        if (saved) { this.badge = this.cleanBadge(saved.badge_rules); this.adminRestore = this.cleanRestore(saved.admin_restore); this.useNumbers(saved); }
      }
      return this.rules;
    },

    /** The owner's numbers from an answer of the server (or the kept copy of one); anything missing or silly is the usual value. */
    useNumbers(d) {
      const pct = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 50;
      const ranks = d && d.ranks;
      this.ranks = ranks && pct(ranks.pct4) && pct(ranks.pct5) && ranks.pct4 < ranks.pct5 ? { pct4: ranks.pct4, pct5: ranks.pct5 } : { pct4: 1, pct5: 5 };
      const share = d && d.honorary_percent;
      this.HONORARY_PERCENT = pct(share) || (share > 50 && share <= 95) ? share : 33;
      const votes = (d && d.votes) || {};
      const usual = { suggest_need: 10, suggest_days: 7, rename_need: 1, rename_days: 3, exclude_days: 3 };
      this.votes = Object.fromEntries(Object.entries(usual).map(([k, v]) => [k, Number.isSafeInteger(votes[k]) && votes[k] >= 1 ? votes[k] : v]));
    },

    /** Is the person ranked `rank` within the top `pct` percent of `uploaders` people? (in tenths of a percent, so there is no rounding trouble) */
    within(rank, uploaders, pct) {
      return rank * 1000 <= uploaders * Math.round(pct * 10);
    },

    /** "1 day", "3 days" */
    days(n) {
      return `${n} day${n === 1 ? '' : 's'}`;
    },

    /** How long a vote runs, in words that follow "for": "a week", "3 days". */
    span(n) {
      return n === 7 ? 'a week' : this.days(n);
    },

    /** The "make it a badge" rules from the server, or null when something is missing or silly. */
    cleanBadge(b) {
      if (!b || typeof b !== 'object') return null;
      const n = (v) => Number.isFinite(v) && v >= 1 && v <= 1e9;
      const cats = Array.isArray(b.categories) ? b.categories.filter((c) => typeof c === 'string' && TAG_CATEGORY_ORDER.includes(c)) : [];
      if (![b.free_below, b.mid, b.high, b.high_from, b.days].every(n) || !cats.length) return null;
      return { freeBelow: b.free_below, mid: b.mid, high: b.high, highFrom: b.high_from, days: b.days, categories: cats };
    },

    cleanRestore(r) {
      return r && typeof r === 'object' && Number.isFinite(r.need) && r.need >= 1 && Number.isFinite(r.days) && r.days >= 1 ? { need: r.need, days: r.days } : null;
    },

    /** The score a "make it a badge" vote needs for a tag of `total` posts; null when the rules are not known or the tag is too small to need one. */
    badgeNeed(total) {
      const b = this.badge;
      if (!b || !Number.isFinite(total) || total < b.freeBelow) return null;
      return total >= b.highFrom ? b.high : b.mid;
    },

    /** Asks the server for the rules and the voted-out tags (at most every few hours). Always resolves to the rules (the defaults when the server cannot be asked). */
    load(force) {
      if (this.loading) return this.loading;
      this.get();
      const saved = Store.get('tagRules', null);
      const t = Math.floor(Date.now() / 1000);
      if (!force && saved && t - (Number(saved.at) || 0) < this.CACHE_SECONDS) return Promise.resolve(this.rules);
      if (!serverConfigured()) return Promise.resolve(this.rules);
      this.loading = server('GET', '/api/tag-rules').then((res) => {
        const d = res && res.data;
        if (d && d.ok && d.rules) {
          this.rules = this.clean(d.rules);
          this.excluded = new Set((Array.isArray(d.excluded) ? d.excluded : []).map((e) => String(e && e.tag || '')).filter(Boolean));
          if (Number.isFinite(d.min_score)) this.minScore = d.min_score;
          this.badge = this.cleanBadge(d.badge_rules);
          this.adminRestore = this.cleanRestore(d.admin_restore);
          this.useNumbers(d);
          Store.set('tagRules', { at: t, rules: this.rules, excluded: Array.from(this.excluded).slice(0, 2000), min_score: this.minScore, badge_rules: d.badge_rules || null, admin_restore: d.admin_restore || null, ranks: this.ranks, votes: this.votes, honorary_percent: this.HONORARY_PERCENT });
        }
        return this.rules;
      }).catch(() => this.rules).then((r) => { this.loading = null; return r; });
      return this.loading;
    },

    /** More than the honorary share (usually 33%, a third) of the posts of the tag. */
    overHonoraryShare(count, total) {
      return Number.isFinite(count) && Number.isFinite(total) && total > 0 && count * 100 > total * this.HONORARY_PERCENT;
    },

    honoraryFor(rules, category, count, total) {
      const r = rules[category];
      return !!r && Number.isFinite(count) && count >= r.honorary && this.overHonoraryShare(count, total);
    },

    /** The lowest number of uploads that can matter for a category: below it nothing more has to be read from Danbooru. */
    lowestFor(rules, category) {
      return Math.min(rules[category].min, rules[category].honorary);
    },

    /** Uploads a normal badge of this tag needs: the bigger of `min` and `pct` percent of the posts of the tag, or (`plus`, 2.3.0) `min` plus that percentage. null = the total is needed and not known. */
    needFor(rules, category, total) {
      const r = rules[category];
      if (!r.pct) return r.min;
      if (!Number.isFinite(total) || total <= 0) return null;
      const share = Math.ceil((total * r.pct) / 100);
      return r.plus ? r.min + share : Math.max(r.min, share);
    },

    /**
     * What the server's tag census row (GET /api/tag-census, see Census below) says about the number of uploaders: { min, max } like uploaderBounds().
     * A finished ranking: exactly `of` uploaders, at most that many plus the posts made since it was counted. Otherwise what the bot has seen so far is
     * a lower bound ('big' = it stopped at its cap, so the tag has at least that many).
     */
    censusBounds(c, totalNow) {
      if (!c) return { min: null, max: null };
      if (c.usable && Number.isFinite(c.of)) {
        const grown = Number.isFinite(totalNow) && Number.isFinite(c.snap_posts) ? Math.max(0, totalNow - c.snap_posts) : null;
        return { min: c.of, max: grown === null ? null : c.of + grown };
      }
      if (!Number.isFinite(c.uploaders) || c.uploaders < 1) return { min: null, max: null };
      if (c.state === 'big' || !Number.isFinite(c.scanned) || !Number.isFinite(totalNow)) return { min: c.uploaders, max: null };
      return { min: c.uploaders, max: c.uploaders + Math.max(0, totalNow - c.scanned) };
    },

    /** Two answers about the same number: the bigger lower bound and the smaller upper bound (when they contradict each other only `a` counts). */
    mergeBounds(a, b) {
      const lows = [a && a.min, b && b.min].filter(Number.isFinite);
      const highs = [a && a.max, b && b.max].filter(Number.isFinite);
      const min = lows.length ? Math.max(...lows) : 0;
      const max = highs.length ? Math.min(...highs) : null;
      if (max !== null && min > max) return { min: a && Number.isFinite(a.min) ? a.min : 0, max: a && Number.isFinite(a.max) ? a.max : null };
      return { min, max };
    },

    /** What the uploader report says about the number of uploaders: { min: listed rows, max: at most this many, or null = unknown }. */
    uploaderBounds(counts, total) {
      const list = Array.isArray(counts) ? counts.filter((n) => Number.isFinite(n) && n >= 0) : [];
      const n = list.length;
      let max = null;
      if (n < REPORT_ROWS) max = n;
      else if (Number.isFinite(total) && total > 0) max = n + Math.max(0, total - list.reduce((a, b) => a + b, 0));
      return { min: n, max };
    },

    /**
     * The worst place that the share alone proves (2.3.0; the same as the server's provableRank). Somebody with `count` of a tag's `total` posts has at most this
     * place whatever the others did: if j others each made more than `count`, then total >= count + j x (count + 1). So count x 2 >= total proves place 1,
     * count x 4 >= total place 3 and count x 11 >= total place 10. null when there is nothing to prove with.
     */
    provableRank(count, total) {
      if (!Number.isSafeInteger(count) || !Number.isSafeInteger(total) || count < 1 || count > total) return null;
      return Math.max(1, Math.ceil(total / count) - 1);
    },

    /**
     * The regular tier (top1 / top3 / top10 / top1pct / top5pct) that the numbers give, and whether "none" is a final answer: { tier, exact }.
     * Top 1% means rank x 100 <= the number of uploaders, top 5% means rank x 20 <= the number of uploaders (a badge needs at least the top 5%);
     * the owner can change both percentages (`ranks`), the ids of the tiers stay.
     * With only a lower bound of the uploaders that is certain when it holds, impossible when even the upper bound is too small, and otherwise
     * unknown (exact false): "could not be verified", never a guess.
     */
    regularVerdict(rules, category, { count, total, rank, uploaders, uploadersMax, outside }) {
      const r = rules[category];
      if (!r || !Number.isFinite(count)) return { tier: null, exact: false };
      if (count < r.min) return { tier: null, exact: true };
      const need = this.needFor(rules, category, total);
      if (need === null) return { tier: null, exact: false };
      if (count < need) return { tier: null, exact: true };
      // 2.3.0: the share alone can prove a place (provableRank); a listed place worse than that is out of date. A place that only the share gives is an
      // upper bound, so a failed percentage test with it says nothing final.
      let bound = false;
      const proven = outside ? null : this.provableRank(count, total);
      if (proven !== null && (rank == null || proven < rank)) { rank = proven; bound = true; }
      if (rank === 1) return { tier: 'top1', exact: true };
      if (rank != null && rank <= 3) return { tier: 'top3', exact: true };
      if (rank != null && rank <= 10) return { tier: 'top10', exact: true };
      const most = Number.isFinite(uploadersMax) ? uploadersMax : null;
      const { pct4, pct5 } = this.ranks;
      if (rank != null) {
        if (Number.isFinite(uploaders) && this.within(rank, uploaders, pct4)) return { tier: 'top1pct', exact: true };
        if (Number.isFinite(uploaders) && this.within(rank, uploaders, pct5)) return { tier: 'top5pct', exact: true };
        return { tier: null, exact: !bound && most !== null && !this.within(rank, most, pct5) };
      }
      // 2.2.1: not among the report's rows (100, or 150 with the second request): the top 1% / 5% is inside those places for most tags, so beyond them there is none
      // (only true while the wider percentage is at most 5)
      if (outside && pct5 <= 5 && Number.isFinite(uploaders) && uploaders >= REPORT_ROWS) return { tier: null, exact: true };
      return { tier: null, exact: false };
    },

    /** What the numbers earn: { tier, honorary, exact }. Honorary is a flag of its own; a person with a regular tier keeps it. */
    judge(rules, category, nums) {
      const honorary = this.honoraryFor(rules, category, nums.count, nums.total);
      const v = this.regularVerdict(rules, category, nums);
      const tier = v.tier || (honorary ? 'honorary' : null);
      return { tier, honorary, exact: !!tier || v.exact };
    },

    /** Danbooru's related-tag answer as [{ tag, total, frequency }] (frequency 0..1 or null; a value over 1 is read as a percentage). */
    relatedItems(j) {
      const list = Array.isArray(j) ? j : (j && (j.related_tags || j.tags)) || [];
      const out = [];
      for (const it of Array.isArray(list) ? list : []) {
        let tag;
        let total = null;
        let frequency = null;
        if (Array.isArray(it)) {
          tag = String(it[0] || '');
        } else if (it && typeof it === 'object') {
          const t = it.tag && typeof it.tag === 'object' ? it.tag : it;
          tag = String(t.name || '');
          const posts = Number(t.post_count);
          if (Number.isFinite(posts) && posts > 0) total = posts;
          const f = Number(it.frequency);
          if (it.frequency !== null && it.frequency !== undefined && it.frequency !== '' && Number.isFinite(f) && f >= 0) frequency = f > 1 ? f / 100 : f;
        }
        tag = tag.trim().toLowerCase().replace(/\s+/g, '_');
        if (tag) out.push({ tag, total, frequency });
      }
      return out;
    },

    /**
     * The fast scan: from the related tags of user:NAME pick the tags that could earn a badge, so only those need an exact count.
     * estimate = frequency x uploads; a tag stays in when the estimate is at least `slack` (half) of what it needs. Without a frequency
     * the tag is kept, but only the first `maxUnknown`. Returns [{ tag, category, total, estimate }], most likely first.
     */
    pickCandidates(rules, category, items, uploads, { max = 30, slack = 0.5, maxUnknown = 40 } = {}) {
      const r = rules[category];
      const known = [];
      const unknown = [];
      const seen = new Set();
      for (const it of Array.isArray(items) ? items : []) {
        const tag = it && typeof it.tag === 'string' ? it.tag : '';
        if (!tag || seen.has(tag) || this.isBlocked(tag) || this.excluded.has(tag)) continue;
        seen.add(tag);
        const total = Number.isFinite(it.total) && it.total > 0 ? it.total : null;
        if (total !== null && total < this.lowestFor(rules, category)) continue; // the whole tag is smaller than any badge needs
        if (Number.isFinite(it.frequency) && Number.isFinite(uploads) && uploads > 0) {
          const estimate = Math.round(it.frequency * uploads);
          const need = this.needFor(rules, category, total);
          const regular = estimate >= (need === null ? r.min : need) * slack;
          const honorary = estimate >= r.honorary * slack && (total === null || estimate >= (total * this.HONORARY_PERCENT * slack) / 100);
          if (regular || honorary) known.push({ tag, category, total, estimate });
        } else {
          unknown.push({ tag, category, total, estimate: null });
        }
      }
      known.sort((a, b) => b.estimate - a.estimate);
      return known.slice(0, max).concat(unknown.slice(0, maxUnknown));
    },
  };

  // The server's tag census (2.2.1): the bot reads the posts of the tags and counts every uploader, so the place of anybody and the number of uploaders of a
  // tag are known. Public data (GET); asking the bot to count a tag needs the passkey (once per tag and page view).
  const Census = {
    asked: new Set(),
    /**
     * What the server knows about a tag and about the place `count` posts has in it: { state, usable, uploaders, at_least, snap_posts, rank, of, ... },
     * { state: 'none' } when the bot has not seen the tag, null when the server cannot say (not set up, an older server, no answer).
     */
    async lookup(tag, count, userId) {
      if (!serverConfigured()) return null;
      try {
        // `uid` (2.3.0): whose number it is, so the person's own older entry in the ranking is not counted as somebody ahead of them
        const res = await server('GET', `/api/tag-census?tags=${encodeURIComponent(tag)}&counts=${encodeURIComponent(`${tag}:${Math.max(0, Math.floor(count))}`)}${userId ? `&uid=${Math.floor(userId)}` : ''}`);
        if (!(res.data && res.data.ok && res.data.tags)) return null;
        return res.data.tags[tag] || { state: 'none' };
      } catch (e) {
        return null;
      }
    },
    /** Asks the bot to count the uploaders of a tag (silently: it is a favor to everybody, nothing depends on the answer). */
    want(tag) {
      const user = currentUser();
      if (!user.id || !serverConfigured() || this.asked.has(tag)) return;
      this.asked.add(tag);
      try { TagBadges.ask(user, '/api/tag-census/want', { tags: [tag] }).catch(() => {}); } catch (e) { /* not important */ }
    },
  };

  const TagBadges = {
    pace: 120, // ms between two requests to Danbooru (its API is rate limited)
    busy: false,

    /** A tag the way Danbooru writes it: lower case, underscores. */
    clean(text) {
      return String(text || '').trim().replace(/\s+/g, '_').toLowerCase();
    },

    /** The words before "uploader" in a tooltip. */
    tierName(tier) {
      TagRules.get(); // the kept numbers
      return tier === 'top1' ? 'Top 1' : tier === 'top3' ? 'Top 3' : tier === 'top10' ? 'Top 10' : tier === 'honorary' ? 'Honorary' : `Top ${tier === 'top5pct' ? TagRules.ranks.pct5 : TagRules.ranks.pct4}%`;
    },

    /** "Contributed 2.6% of the posts" (informational: what share of the tag's posts the person uploaded), or '' when the size of the tag is not known. */
    contribution(b) {
      const count = Number(b && b.count);
      const total = Number(b && b.total);
      if (!(count > 0) || !(total > 0)) return '';
      const p = Math.min(100, (count / total) * 100);
      const text = p >= 10 ? String(Math.round(p)) : p >= 0.1 ? String(Math.round(p * 10) / 10) : '<0.1';
      return `Contributed ${text}% of the posts`;
    },

    /** How a badge was earned, for the hover box and the editor: "Top 3 uploader of blue_archive (2600 uploads of 100000 posts)". */
    describe(b) {
      const fmt = (n) => Number(n).toLocaleString('en-US');
      const nums = `${fmt(b.count)} upload${b.count === 1 ? '' : 's'}${b.total ? ` of ${fmt(b.total)} posts` : ''}`;
      const what = b.query || b.tag; // an advanced badge: its tag is only a key
      const whole = b.query ? 'search' : 'tag';
      TagRules.get();
      if (b.tier === 'honorary') return `Honorary: ${nums} of ${what}, more than ${TagRules.HONORARY_PERCENT}% of the ${whole}`;
      // the saved number of uploaders is a floor ("at least this many"): the "+" says so
      const rank = (b.tier === 'top1pct' || b.tier === 'top5pct') && b.rank ? `, ranked ${fmt(b.rank)}${b.uploaders ? ` out of ${fmt(b.uploaders)}+ uploaders` : ''}` : '';
      const also = b.honorary ? `, and more than ${TagRules.HONORARY_PERCENT}% of the ${whole}` : '';
      return `${this.tierName(b.tier)} uploader of ${what}${rank} (${nums})${also}`;
    },

    // ---- reading Danbooru

    /** The category of a tag ('copyright', 'character', ...), or null when Danbooru has no such tag. */
    async lookup(tag) {
      try {
        const rows = await getJson(`/tags.json?search%5Bname%5D=${encodeURIComponent(tag)}&only=name,category,post_count&limit=1`);
        const row = Array.isArray(rows) ? rows[0] : null;
        if (!row || String(row.name || '').toLowerCase() !== tag) return null;
        const category = TAG_CATEGORY_IDS[Number(row.category)];
        return category ? { tag, category, posts: Number(row.post_count) || null } : null;
      } catch (e) {
        return null;
      }
    },

    /**
     * The tags a person uses most, found the fast way (2.2.0): Danbooru's related tags of user:NAME for each of the five categories say how
     * often every tag is used among the person's posts; frequency x uploads estimates the count and only the plausible tags are kept.
     * Every kept tag is still counted exactly afterwards. Resolves to { list: [{ tag, category, total, estimate }], failed, uploads }.
     */
    async candidates(name, rules) {
      const nm = nameForSearch(name);
      const uploads = await BadgeData.count(`user:${nm}`); // null = not readable: the tags are then kept without an estimate (the first few of each list)
      const out = [];
      let failed = 0;
      for (const category of TAG_CATEGORY_ORDER) {
        try {
          const j = await getJson(`/related_tag.json?search%5Bquery%5D=${encodeURIComponent('user:' + nm)}&search%5Bcategory%5D=${TAG_CATEGORY_NUM[category]}&search%5Border%5D=Frequency&limit=${TAG_RELATED_LIMIT[category]}`);
          for (const c of TagRules.pickCandidates(rules, category, TagRules.relatedItems(j), uploads)) if (!out.some((o) => o.tag === c.tag)) out.push(c);
        } catch (e) {
          failed += 1;
        }
        await pause(this.pace);
      }
      // the likeliest first, whatever the category (a tag that is far above what it needs before one that barely reaches it)
      const ratio = (c) => {
        if (c.estimate === null) return 0.1;
        const need = TagRules.needFor(rules, c.category, c.total);
        return c.estimate / (need === null ? rules[c.category].min : need);
      };
      out.sort((a, b) => ratio(b) - ratio(a));
      return { list: out.slice(0, TAG_MAX_VERIFY), failed, uploads };
    },

    /** One row of the uploader report, whatever it is called: { id, name, count } or null. */
    reportRow(r) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
      const u = r.uploader && typeof r.uploader === 'object' ? r.uploader : null;
      const name = String(u ? u.name || '' : typeof r.uploader === 'string' ? r.uploader : r.name || r.uploader_name || r.user || '').trim().replace(/ /g, '_').toLowerCase();
      const id = Number(u ? u.id : r.uploader_id !== undefined ? r.uploader_id : r.user_id) || null;
      let count = [r.posts, r.count, r.post_count, r.value].map(Number).find((n) => Number.isFinite(n));
      if (count === undefined) {
        count = Object.entries(r).filter(([k, v]) => !/id$/i.test(k) && typeof v !== 'object' && v !== '' && v !== null && Number.isFinite(Number(v))).map(([, v]) => Number(v))[0];
      }
      return (name || id) && Number.isFinite(count) ? { id, name, count } : null;
    },

    parseReportJson(j) {
      const list = Array.isArray(j) ? j : j && Array.isArray(j.rows) ? j.rows : j && Array.isArray(j.report) ? j.report : null;
      if (!list) return null;
      const rows = list.map((r) => this.reportRow(r)).filter(Boolean);
      return rows.length || !list.length ? rows : null;
    },

    parseReportHtml(html) {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const rows = [];
      for (const tr of $$('table tbody tr', doc)) {
        const link = $('a[href*="/users/"]', tr);
        const id = link ? Number((/\/users\/(\d+)/.exec(link.getAttribute('href')) || [])[1]) || null : null;
        const cells = Array.from(tr.cells || []);
        const name = (link ? link.textContent : cells[0] ? cells[0].textContent : '').trim().replace(/ /g, '_').toLowerCase();
        const nums = cells.slice(link ? 1 : 1).map((c) => numbersIn(c.textContent)[0]).filter((n) => Number.isFinite(n));
        if ((name || id) && nums.length) rows.push({ id, name, count: nums[0] });
      }
      return rows.length ? rows : null;
    },

    /**
     * The top `asked` uploaders of a tag from Danbooru's report: [{ id, name, count }] sorted, or null when it cannot be read.
     * `leaveOut` = rows (of an earlier answer) whose uploaders are left out of the search ("-user:name"): the report then lists the places after them.
     */
    async report(tag, asked, leaveOut) {
      const out = (leaveOut || []).map((r) => (r.name ? `-user:${r.name}` : r.id ? `-user:!${r.id}` : '')).filter(Boolean);
      const q = `search%5Bgroup%5D=uploader&search%5Bgroup_limit%5D=${asked}&search%5Btags%5D=${encodeURIComponent([tag, ...out].join(' '))}&search%5Bfrom%5D=2005-05-24&search%5Bto%5D=${isoToday()}`;
      let rows = null;
      try { rows = this.parseReportJson(await getJson(`/reports/posts.json?${q}`)); } catch (e) {
        if (e && e.message === 'HTTP 500') return null; // the query ran out of time; the page runs the same one
      }
      if (!rows) {
        try {
          const r = await fetch(`/reports/posts?commit=Search&id=posts&${q}`, { credentials: 'same-origin' });
          if (r.ok) rows = this.parseReportHtml(await r.text());
        } catch (e) { /* not readable */ }
      }
      if (!rows) return null;
      rows.sort((a, b) => b.count - a.count);
      return rows;
    },

    /**
     * The report's rows after place 100 (101 to 150): the same report with the first 50 uploaders left out. Only a logged-in member with enough tags per
     * search (Gold and up) gets an answer; when Danbooru refuses, this resolves to null and is not tried again for a day. Rows: [{ id, name, count }].
     */
    async reportBeyond(tag, rows) {
      const t = Math.floor(Date.now() / 1000);
      if (t - (Number(Store.get('reportReachFail', 0)) || 0) < REPORT_REACH_RETRY_SECONDS) return null;
      if (rows.length < REPORT_ROWS) return null;
      const more = await this.report(tag, REPORT_ROWS, rows.slice(0, REPORT_EXCLUDE));
      if (!more) { Store.set('reportReachFail', t); return null; }
      const have = new Set(rows.slice(0, REPORT_EXCLUDE).map((r) => r.name || `#${r.id}`));
      return more.filter((r) => !have.has(r.name || `#${r.id}`));
    },

    /** Where the person stands in a list of uploaders: { rank (1 = most uploads, or null), outside (fewer posts than every listed uploader) }. */
    placeIn(rows, userId, nm, count) {
      const mine = nm.toLowerCase();
      const at = rows.findIndex((r) => (r.id && r.id === userId) || (r.name && r.name === mine));
      // ties share the better place (2.3.0): 1 + the OTHER uploaders who made more, not the row number
      if (at >= 0) return { rank: 1 + rows.reduce((n, r, i) => n + (i !== at && r.count > rows[at].count ? 1 : 0), 0), outside: false };
      return { rank: null, outside: rows.length > 0 && count < rows[rows.length - 1].count };
    },

    /**
     * Checks one tag for one person with exact numbers (2.2.0, census 2.2.1). Resolves to
     *   { ok: true, tag, category, count, total, rank, uploaders, uploadersMax, outside, tier, honorary, exact, source }
     *       tier null = does not qualify (a final answer); `honorary` = more than 33% of the tag (a flag of its own)
     *   { ok: false, tag, ... , unverified }   Danbooru did not give enough to decide (never a reason to take a badge away);
     *       `unverified` = the numbers are there but the place among the uploaders cannot be proven (top 1% unknown)
     * The place and the number of uploaders come from the server's tag census (the bot counted every uploader of the tag) when it has the tag; the place
     * is exact as of the day the bot counted. Without it (or with `fresh`: the "Refresh rank" button) the place comes from Danbooru's uploader report:
     * the top 100, and for somebody below them the report again with the first 50 uploaders left out (places 101 to 150, only where Danbooru allows it).
     * A tag the census does not have yet is put in the bot's queue. The numbers only ever say "at least" / "at most", so nobody gets a badge by mistake.
     */
    async evaluate({ userId, name, tag, category, total, fresh }) {
      const rules = await TagRules.load();
      let cat = category;
      if (!cat) {
        const info = await this.lookup(tag);
        cat = info ? info.category : null;
        if (!cat) return { ok: false, tag };
      }
      const base = { tag, category: cat, count: null, total: total ?? null, rank: null, uploaders: null, uploadersMax: null, outside: false, tier: null, honorary: false, exact: true, source: null, census: null };
      if (TagRules.isBlocked(tag)) return { ok: true, ...base, count: 0, blocked: true };
      if (TagRules.excluded.has(tag)) return { ok: true, ...base, count: 0, voted_out: true };
      const nm = nameForSearch(name);
      const count = await BadgeData.count(`user:${nm} ${tag}`);
      if (count === null) return { ok: false, ...base, exact: false };
      base.count = count;
      if (count < TagRules.lowestFor(rules, cat)) return { ok: true, ...base };
      let tot = base.total;
      if (tot === null) {
        await pause(this.pace);
        tot = await BadgeData.count(tag);
      }
      if (tot === null) return { ok: false, ...base, exact: false };
      base.total = tot;
      const need = TagRules.needFor(rules, cat, tot);
      if (need !== null && count >= need) {
        await pause(this.pace);
        const cen = await Census.lookup(tag, count, userId); // null = the server cannot say; { state: 'none' } = not counted yet
        if (cen) base.census = { state: cen.state, approval: cen.approval || null }; // 2.3.0: the whitelist state of the tag (see requestable)
        const huge = tot > REPORT_MAX_POSTS;
        if ((!fresh || huge) && cen && cen.usable && Number.isFinite(cen.rank)) {
          const b = TagRules.censusBounds(cen, tot);
          Object.assign(base, { rank: cen.rank, outside: false, uploaders: b.min, uploadersMax: b.max, source: 'census' });
          // 2.3.0: a place in the top 15 is looked up again in Danbooru's uploader report (live numbers; the census can be weeks old). The report's place wins
          // when the person is in its rows; a report that cannot be read changes nothing.
          if (base.rank <= TOP_CHECK && !huge) {
            await pause(this.pace);
            const top = await this.report(tag, REPORT_ROWS);
            const place = top ? this.placeIn(top, userId, nm, count) : null;
            if (place && place.rank !== null) { base.rank = place.rank; base.source = 'census+report'; }
          }
        } else {
          let rows = huge ? null : await this.report(tag, REPORT_ROWS);
          if (rows) {
            let place = this.placeIn(rows, userId, nm, count);
            if (place.rank === null && place.outside && rows.length >= REPORT_ROWS) {
              await pause(this.pace);
              const more = await this.reportBeyond(tag, rows);
              if (more && more.length) {
                const wider = rows.slice(0, REPORT_EXCLUDE).concat(more);
                const again = this.placeIn(wider, userId, nm, count);
                if (again.rank !== null || again.outside) { rows = wider; place = again; }
              }
            }
            const bounds = TagRules.mergeBounds(TagRules.uploaderBounds(rows.map((r) => r.count), tot), TagRules.censusBounds(cen, tot));
            Object.assign(base, { rank: place.rank, outside: place.outside, uploaders: bounds.min, uploadersMax: bounds.max, source: 'report' });
            // below the report's places but inside a finished census ranking: that place counts
            if (base.rank === null && base.outside && cen && cen.usable && Number.isFinite(cen.rank)) {
              const b = TagRules.censusBounds(cen, tot);
              Object.assign(base, { rank: cen.rank, outside: false, uploaders: b.min, uploadersMax: b.max, source: 'census' });
            }
          }
          if (cen && cen.state === 'none') Census.want(tag); // the bot has not seen this tag: it gets it in its queue
        }
      }
      const j = TagRules.judge(rules, cat, base);
      const ok = !!j.tier || j.exact;
      return { ...base, ok, tier: j.tier, honorary: j.honorary, exact: j.exact, unverified: !ok };
    },

    /**
     * Can the person ask everybody to vote for this tag to be made a badge? (2.3.0) Yes for a general / meta tag of 20,000 posts or more (the numbers come from the server)
     * that the person qualifies for by posts but whose place could not be proven, and that the admin has not approved yet. An older server does not know the vote (TagRules.badge is null).
     */
    requestable(r) {
      const b = TagRules.badge;
      if (!b || !r || r.ok || !r.unverified || r.tier) return false;
      if (!b.categories.includes(r.category)) return false;
      if (!Number.isFinite(r.total) || r.total < b.freeBelow) return false;
      return !(r.census && r.census.approval === 'approved');
    },

    /** Why a tag does not qualify (or could not be verified), in words. */
    why(r) {
      const rules = TagRules.get();
      const cat = r.category;
      const rule = rules[cat];
      const fmt = (n) => Number(n).toLocaleString('en-US');
      const uploads = `${fmt(r.count)} upload${r.count === 1 ? '' : 's'}`;
      if (r.blocked) return `${r.tag}: tags with "commentary" in the name can never be badges.`;
      if (r.voted_out) return `${r.tag}: this tag was voted out of the badges. A "restore" vote in Badge Requests can bring it back.`;
      if (!rule) return `${r.tag}: ${uploads}.`;
      if (r.count < TagRules.lowestFor(rules, cat)) return `${r.tag}: ${uploads} so far. A ${cat} badge needs ${fmt(rule.min)} (or ${fmt(rule.honorary)} when you made more than ${TagRules.HONORARY_PERCENT}% of all the posts of the tag).`;
      const need = TagRules.needFor(rules, cat, r.total);
      if (need !== null && r.count < need) return `${r.tag}: ${uploads}${r.total ? ` of ${fmt(r.total)} posts` : ''}. ${r.count < rule.min ? `A normal ${cat} badge needs ${fmt(rule.min)}` : `A normal ${cat} badge of a tag this big needs ${fmt(need)}`}, and an honorary one needs more than ${TagRules.HONORARY_PERCENT}% of the tag.`;
      if (r.unverified && this.requestable(r)) {
        const where = r.rank ? `You are ranked ${fmt(r.rank)}` : r.outside ? 'You are below the biggest uploaders' : 'Your rank could not be read';
        return `${r.tag}: ${uploads} of ${fmt(r.total)} posts. ${where}, but ${r.category} tags with ${fmt(TagRules.badge.freeBelow)} posts or more are only counted by the bot after the admin approves them, so your rank cannot be proven yet: nothing is given and nothing is taken away. You can ask everybody to vote for it to be a badge ("Request to be made a badge" below).`;
      }
      if (r.unverified && r.census && r.census.approval === 'pending') return `${r.tag}: ${uploads}. A tag this big is only counted after the admin approves it (it is on the list now), so your rank cannot be proven yet: nothing is given and nothing is taken away.`;
      if (r.unverified) {
        const where = r.rank ? `You are ranked ${fmt(r.rank)}` : r.outside ? 'You are below the biggest uploaders' : 'Your rank could not be read';
        return `${r.tag}: ${uploads}. ${where}, but the number of uploaders of this tag is not known yet, so the top ${TagRules.ranks.pct5}% cannot be proven: nothing is given and nothing is taken away. The bot counts the uploaders of tags like this one (see the Uploaders page of the server); check again later.`;
      }
      const wide = TagRules.ranks.pct5;
      if (r.rank) {
        const last = Math.max(10, Math.floor(((r.uploaders || 0) * Math.round(wide * 10)) / 1000));
        return `${r.tag}: ${uploads}, ranked ${fmt(r.rank)} out of ${fmt(r.uploaders || 0)}+ uploaders. A badge needs the top 10 or the top ${wide}% of the uploaders, which is rank ${fmt(last)} or better here.`;
      }
      return `${r.tag}: ${uploads}${r.total ? ` of ${fmt(r.total)} posts` : ''}. A badge needs the top 10 or the top ${wide}% of the uploaders of the tag.`;
    },

    // ---- talking to the server

    ask(user, path, extra, passkey) {
      return server('POST', path, { user_id: user.id, user_name: user.name || undefined, passkey: passkey || Passkeys.get(user.id) || undefined, ...extra });
    },

    /** `target` ({ id, name }, 2.1.0): the badge is for somebody else, read from Danbooru by this visitor. */
    claim(user, found, category, naming, passkey, target) {
      this.released.delete(found.tag); // taken again on purpose
      return this.ask(user, '/api/tag-badge/claim', { tag: found.tag, category, count: found.count, total: found.total, rank: found.rank, uploaders: found.uploaders ?? null, tier: found.tier, honorary: !!found.honorary, ...(naming || {}), ...(target ? { target_id: target.id } : {}) }, passkey);
    },

    /** Tags the person removed during this page view: a check that is still running must not put them back. */
    released: new Set(),

    async release(user, tag, passkey) {
      this.released.add(tag);
      try {
        // rules: 2 = this script knows the owner's rank percentages, so its "no longer qualifies" can be believed
        const res = await this.ask(user, '/api/tag-badge/release', { tag, rules: 2 }, passkey);
        if (!(res.data && res.data.ok)) this.released.delete(tag);
        return res;
      } catch (e) {
        this.released.delete(tag);
        throw e;
      }
    },

    /** Show or hide one of your own badges on your profile (2.0.0). A hidden badge is kept and still re-checked, nobody else sees it. */
    setVisibility(user, tag, hidden, passkey) {
      return this.ask(user, '/api/tag-badge/visibility', { tag, hidden: !!hidden }, passkey);
    },

    /** Everything the person holds, hidden badges included (the public list leaves those out). Falls back to the list it was given. */
    async ownList(user, shown, passkey) {
      if (!passkey && !Passkeys.get(user.id)) return shown;
      try {
        const res = await this.ask(user, '/api/tag-badge/mine', { adv: true }, passkey); // adv: this script knows advanced badges
        return res.data && res.data.ok && Array.isArray(res.data.badges) ? res.data.badges : shown;
      } catch (e) {
        return shown;
      }
    },

    /** Which of these tags already have a badge: Map tag -> { name, icon, ... }. null when the server cannot be asked. */
    async existing(tags) {
      if (!tags.length) return new Map();
      const res = await server('GET', `/api/tag-badges?tags=${encodeURIComponent(tags.join(','))}`);
      if (!res.data || !res.data.ok) return null;
      return new Map((res.data.badges || []).map((b) => [b.tag, b]));
    },

    /**
     * Goes through the candidates and returns the ones that qualify:
     * { found: [{ tag, category, count, total, rank, uploaders, tier, honorary }], checked, failed (could not be read), unverified (could not be proven),
     *   skipped (categories Danbooru did not answer) }
     */
    async scan({ userId, name, onProgress }) {
      const rules = await TagRules.load();
      const { list, failed: skipped } = await this.candidates(name, rules);
      const found = [];
      const unverified = [];
      let failed = 0;
      for (let i = 0; i < list.length; i += 1) {
        const c = list[i];
        if (onProgress) onProgress(i + 1, list.length, c.tag);
        const r = await this.evaluate({ userId, name, tag: c.tag, category: c.category, total: c.total });
        if (r.ok && r.tier) found.push(r);
        else if (!r.ok && r.unverified) unverified.push(r);
        else if (!r.ok) failed += 1;
        await pause(this.pace);
      }
      return { found, checked: list.length, failed, unverified, skipped };
    },

    /** An icon typed by a person: a direct link on donmai.us, or post #123 / asset #123 / the address of its page. { ok, url } or { ok: false, message }. */
    async iconFrom(text) {
      const t = String(text || '').trim();
      if (!t) return { ok: false, message: 'Give the badge an icon: a Danbooru image link, or post #123.' };
      const src = parseSourceText(t);
      if (src) {
        const info = await loadMediaInfo(src.type, src.id);
        if (!info) return { ok: false, message: `${sourceLabel(src)} was not found, or Danbooru does not show it to you.` };
        if (!IMAGE_EXTS.includes(info.ext)) return { ok: false, message: `${sourceLabel(src)} is a .${info.ext || '?'} file, an icon must be an image.` };
        // 2.3.0: an animated post (GIF, animated PNG or WebP) keeps its animation as the icon when the file is small enough; a bigger one is shown as a still picture
        const animated = info.kind === 'animated';
        const keep = animated && !!info.original && IMAGE_LINK_RE.test(info.original) && info.size !== null && info.size <= ICON_ANIMATED_MAX;
        const url = keep ? info.original : animated ? info.thumb || info.still || info.original : info.thumb || info.original;
        if (!url || !IMAGE_LINK_RE.test(url)) return { ok: false, message: `Danbooru gave no usable image address for ${sourceLabel(src)}.` };
        if (animated && !keep) return { ok: true, url, note: `${sourceLabel(src)} is animated, but ${info.size ? `its file is ${(info.size / 1048576).toFixed(1)} MB` : 'Danbooru did not say how big its file is'} (an animated icon can be up to ${ICON_ANIMATED_MAX / 1048576} MB), so a still picture is used. A smaller file keeps the animation.` };
        return { ok: true, url, ...(keep ? { animated: true } : {}) };
      }
      if (IMAGE_LINK_RE.test(t) && /\.(jpe?g|png|gif|webp|avif)(\?[^\s]*)?$/i.test(t)) return { ok: true, url: t };
      return { ok: false, message: 'The icon must be an image link on donmai.us (like https://cdn.donmai.us/original/ab/cd/abcd....png) or post #123.' };
    },

    // ---- keeping the held badges up to date

    /**
     * The person's own script, about twice a day: every held badge is checked again. A badge whose full check says "no longer qualifies" is
     * released; one whose check could not finish is left alone; changed numbers or tiers are sent. Resolves to the new list, or null when
     * nothing was (or could be) done.
     */
    async recheckOwn({ userId, name, tags, passkey, force }) {
      const user = currentUser();
      if (!user.id || user.id !== userId || !serverConfigured() || !Array.isArray(tags) || this.busy) return null;
      if (!tags.length && !passkey && !Passkeys.get(user.id)) return null; // nothing shown and no way to ask for the hidden ones
      const t = Math.floor(Date.now() / 1000);
      if (!force) {
        if (t - (Number(Store.get('tagCheck.' + userId, 0)) || 0) < TAG_RECHECK_SECONDS) return null;
        if (t - (Number(Store.get('tagTry.' + userId, 0)) || 0) < TAG_RETRY_SECONDS) return null;
      }
      this.busy = true;
      Store.set('tagTry.' + userId, t);
      try {
        const next = [];
        let complete = true;
        let changed = false;
        const all = await this.ownList(user, tags, passkey); // the badges the owner hid are checked too
        if (!all.length) { Store.set('tagCheck.' + userId, t); Store.set('tagTry.' + userId, 0); return null; }
        for (const b of all) {
          if (this.released.has(b.tag)) continue; // removed by the person while this check was running
          if (b.category === 'advanced') { next.push(b); continue; } // the server counts and checks those
          const r = await this.evaluate({ userId, name: name || user.name, tag: b.tag, category: b.category });
          await pause(this.pace);
          if (this.released.has(b.tag)) { changed = true; continue; }
          if (!r.ok) { complete = false; next.push(b); continue; } // not decided (or top 1% not provable): the badge stays as it is
          if (!r.tier) {
            const res = await this.release({ ...user, name: name || user.name }, b.tag, passkey);
            if (res.data && res.data.ok) { changed = true; continue; } // gone
            complete = false; // could not remove it now: it stays, and the next check tries again
            next.push(b);
            continue;
          }
          if (r.tier !== b.tier || r.count !== b.count || (r.total ?? null) !== (b.total ?? null) || (r.rank ?? null) !== (b.rank ?? null) || (r.uploaders ?? null) !== (b.uploaders ?? null) || !!r.honorary !== !!b.honorary) {
            const res = await this.claim({ ...user, name: name || user.name }, r, b.category, null, passkey);
            if (res.data && res.data.ok) { changed = true; next.push({ ...b, ...res.data.holder }); continue; }
            if (res.data && (res.data.error === 'passkey_required' || res.data.error === 'bad_passkey')) return null; // not unlocked: nothing more to do
            complete = false;
          }
          next.push(b);
        }
        if (complete) { Store.set('tagCheck.' + userId, t); Store.set('tagTry.' + userId, 0); }
        return changed ? next : null;
      } catch (e) {
        return null;
      } finally {
        this.busy = false;
      }
    },

    // ---- showing badges on a profile

    /**
     * Does a badge belong in the "Honorary badges" section? (2.3.0) Only a real honorary badge does: the tier is honorary (no regular tier) and the person is BELOW the normal
     * requirement of the category. Somebody who has the normal requirement as well (over a third of a tag with 2,000 of 6,000 posts, say) stays in the normal section of
     * their category with a purple glow (the `honorary` mark still says "more than 33% of the tag").
     */
    inHonorarySection(b) {
      if (!b || !b.honorary || b.tier !== 'honorary') return false;
      const rules = TagRules.get();
      const need = b.category === 'advanced' ? Number(b.need) || null
        : rules && rules[b.category] ? TagRules.needFor(rules, b.category, Number.isFinite(Number(b.total)) ? Number(b.total) : null) : null;
      return need === null || !(Number(b.count) >= need);
    },

    node(b, name) {
      const shine = ['top10', 'top3', 'top1'].includes(b.tier);
      const face = el('span', { class: `dpc-medal-face${shine ? ' dpc-shine' : ''}` });
      face.append(Icons.img(b.icon, { alt: b.name }, shine ? (address) => Medals.shineMask(face, address) : null));
      const words = this.describe(b);
      const share = this.contribution(b);
      const flavor = typeof b.flavor === 'string' ? b.flavor.trim() : '';
      const tip = el('span', { class: 'dpc-tip', role: 'tooltip' }, el('strong', { text: b.name }), el('span', { text: words }), share ? el('span', { class: 'dpc-contrib', text: share }) : null, flavor ? el('span', { class: 'dpc-flavor', text: flavor }) : null);
      const item = el('span', { class: `dpc-medal dpc-tbadge dpc-tier-${b.tier}${this.inHonorarySection(b) ? ' dpc-honorary' : b.honorary ? ' dpc-overthird' : ''}`, tabindex: '0', 'aria-label': `${b.name}: ${words}${share ? '. ' + share : ''}${flavor ? '. ' + flavor : ''}`, 'data-tier': b.tier, 'data-tag': b.tag }, face, tip);
      attachTip(item, tip);
      return item;
    },

    /** The groups the badges are shown in, strongest tier first and then the person's own order (2.2.2): [{ title, items }], empty groups left out. */
    groups(list, order) {
      const strength = { top1: 0, top3: 1, top10: 2, top1pct: 3, top5pct: 4, honorary: 5 };
      const defs = [
        ['Honorary badges', (b) => this.inHonorarySection(b)],
        ...TAG_CATEGORY_ORDER.map((c) => [`${TAG_CATEGORY_NAMES[c]} badges`, (b) => !this.inHonorarySection(b) && b.category === c]),
        ['Advanced badges', (b) => !this.inHonorarySection(b) && b.category === 'advanced'],
        ['Other badges', (b) => !this.inHonorarySection(b) && b.category !== 'advanced' && !TAG_CATEGORY_ORDER.includes(b.category)],
      ];
      const out = [];
      for (const [title, pick] of defs) {
        const items = BadgeOrder.apply((Array.isArray(list) ? list : [])
          .filter((b) => b && b.icon && b.name && pick(b))
          .map((b, i) => ({ b, i }))
          .sort((x, y) => (strength[x.b.tier] ?? 9) - (strength[y.b.tier] ?? 9) || x.i - y.i)
          .map((x) => x.b), (b) => b.tag, order);
        if (items.length) out.push({ title, items });
      }
      return out;
    },

    /**
     * The sections under the medals: the honorary badges first (more than 33% of a tag, below the normal requirement), then one section per tag category in the order
     * artist, copyright, character, general, meta. Inside a section the stronger tiers come first. Empty sections are left out.
     */
    sections(list, name, order) {
      const out = [];
      for (const { title, items } of this.groups(list, order)) {
        out.push(el('div', { class: `dpc-bsec dpc-tsec${title === 'Honorary badges' ? ' dpc-tsec-honorary' : ''}` }, el('h3', { class: 'dpc-bt' }, title, el('span', { class: 'dpc-bn', text: ` (${items.length})` })), el('div', { class: 'dpc-medals' }, ...items.map((b) => this.node(b, name)))));
      }
      return out;
    },
  };

  // Advanced badges (2.5.0): a badge for a search of several terms. The server counts and gives them out (key adv:<id>); the script only counts your own posts first.
  const AdvBadges = {
    MAX_PAGES: 100,

    /** The words of a search the server accepted: the tags asked for, the tags left out and the rating: / is: words. */
    parts(terms) {
      const out = { tags: [], nots: [], metas: [] };
      for (const w of String(terms || '').split(' ').filter(Boolean)) {
        if (/^-?(rating|is):/.test(w)) out.metas.push(w);
        else if (w.startsWith('-')) out.nots.push(w.slice(1));
        else out.tags.push(w);
      }
      return out;
    },

    /**
     * How many posts of this person match the search: { count, more } (more = at least that many, counting stopped at `enough`), or null when
     * Danbooru did not answer. Danbooru is asked for the whole search first; when the account may not search that many tags, it is asked for
     * the rarest tag (plus the free words) and the other terms are checked here, 200 posts at a time.
     */
    async countMine(name, terms, enough, onProgress) {
      const nm = nameForSearch(name);
      const whole = await BadgeData.count(`user:${nm} ${terms}`);
      if (whole !== null) return { count: whole, more: false };
      const q = this.parts(terms);
      try {
        const rows = await getJson(`/tags.json?search%5Bname_comma%5D=${encodeURIComponent(q.tags.join(','))}&only=name,post_count&limit=50`);
        const size = new Map((Array.isArray(rows) ? rows : []).map((r) => [String(r.name), Number(r.post_count) || 0]));
        const rare = [...q.tags].sort((a, b) => (size.get(a) || 0) - (size.get(b) || 0))[0];
        const need = q.tags.filter((t) => t !== rare);
        const search = encodeURIComponent([`user:${nm}`, rare, ...q.metas].join(' '));
        let count = 0;
        let last = 0;
        for (let page = 1; page <= this.MAX_PAGES; page += 1) {
          const posts = await getJson(`/posts.json?tags=${search}&only=id,tag_string&limit=200${last ? `&page=b${last}` : ''}`);
          if (!Array.isArray(posts)) return null;
          for (const post of posts) {
            const have = new Set(String(post.tag_string || '').split(' '));
            if (need.every((t) => have.has(t)) && !q.nots.some((t) => have.has(t))) count += 1;
          }
          if (posts.length < 200) return { count, more: false };
          if (count >= enough) return { count, more: true };
          last = Math.min(...posts.map((post) => Number(post.id)));
          if (onProgress) onProgress(page * 200, count);
          await pause(TagBadges.pace);
        }
        return { count, more: true };
      } catch (e) {
        return null;
      }
    },

    /** Is that many posts enough to ask? The bot checks it again. `preview.posts` = the posts of the two searched tags, so a third is only certain without other terms. */
    eligible(count, preview) {
      if (count >= preview.need) return true;
      if (count < preview.honorary) return false;
      const q = this.parts(preview.terms);
      const checkedLater = q.tags.length > 2 || q.nots.length > Math.max(0, 2 - q.tags.length);
      return checkedLater || count * 100 > preview.posts * TagRules.HONORARY_PERCENT;
    },

    short(count, need, honorary) {
      const fmt = (n) => Number(n).toLocaleString('en-US');
      return `You have ${fmt(count)} of the needed ${fmt(need)} uploads (or ${fmt(honorary)} with more than a third of the matching posts).`;
    },

    /** "Check me": the server judges you from the bot's count and gives or takes the badge. Writes the outcome into `status`. */
    async checkMe(user, key, status, passkey) {
      setStatus(status, 'Checking...');
      const res = await TagBadges.ask(user, '/api/adv-badges/check', { key }, passkey);
      const d = res.data;
      if (!(d && d.ok)) {
        setStatus(status, burPasskeyProblem(res) ? BUR_UNLOCK_TEXT : errMsg(res), 'warn');
        return null;
      }
      TagBadges.released.delete(key); // taken again on purpose
      if (d.tier) setStatus(status, `It is yours: ${TagBadges.tierName(d.tier)}, ${d.count.toLocaleString('en-US')} uploads of ${d.total.toLocaleString('en-US')} matching posts. Reload your profile to see it.`, 'ok');
      else setStatus(status, `${this.short(d.count, d.need, d.honorary_need)} That is the bot's last count.`, 'warn');
      return d;
    },
  };

  // ---------------------------------------------------------------- the "Tag badges" part of the profile editor (1.7.0)

  /**
   * `target` ({ id, name }, 2.1.0) is somebody else: the same window reads THEIR uploads and adds the badges they qualify for, as a visitor.
   * Those rows have no Remove / Hide (the person does that in their own editor). `onChange(list)` is called with the badges they now hold.
   */
  function tagBadgeEditor(user, passkey, me, locked, target, onChange) {
    const other = target && target.id && target.id !== user.id ? target : null;
    const T = (mine, theirs) => (other ? theirs : mine); // the wording for "you" or for the other person
    const subject = other ? other.id : user.id;
    const name = other ? other.name || '' : me.user_name || user.name || '';
    const held = new Map((Array.isArray(me.tag_badges) ? me.tag_badges : []).map((b) => [b.tag, b]));
    const found = new Map(); // tag -> { ...evaluate result, category }: qualifies, not claimed yet
    let known = new Map(); // tag -> badge that already exists on the server
    let working = false;

    let rows = new Map(); // the rows of this drawing, so that what was typed stays when the page is turned
    const paged = Paging.list('dpc-tb-list', (items) => {
      if (!items.length) return [el('div', { class: 'dpc-hint', text: 'No tag badges yet.' })];
      let mine = null;
      return items.flatMap((it) => {
        if (!rows.has(it.value)) rows.set(it.value, it.mine ? heldRow(it.value) : foundRow(it.value));
        if (it.mine === mine) return [rows.get(it.value)];
        mine = it.mine;
        return [el('div', { class: 'dpc-hint dpc-tb-head', text: mine ? T('Your tag badges', 'Their tag badges') : T('You qualify for', 'They qualify for') }), rows.get(it.value)];
      });
    });
    const list = paged.box;
    const status = el('div', { class: 'dpc-status' });
    const requestBox = el('div', { class: 'dpc-tb-request' }); // 2.3.0: "Request to be made a badge" for tags that wait for the admin
    const scanBtn = el('button', { type: 'button', class: 'dpc-btn', text: T('Scan my uploads', 'Scan their uploads') });
    const manualInput = el('input', { type: 'text', placeholder: 'a tag, e.g. blue_archive', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'A tag to check' });
    const manualBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Check this tag' });
    const say = (text, kind) => setStatus(status, text, kind);
    /** The numbers a badge needs right now, in one sentence. */
    const rulesText = () => {
      const r = TagRules.get();
      const one = (c) => `${c} ${Number(r[c].min).toLocaleString('en-US')}${r[c].pct ? (r[c].plus ? ` plus ${r[c].pct}% of the tag` : ` (or ${r[c].pct}% of the tag, whichever is more)`) : ''}`;
      return `A badge needs uploads of the tag (${TAG_CATEGORY_ORDER.map(one).join(', ')}) and the top ${TagRules.ranks.pct5}% of its uploaders (or a rank in the top 10; the top ${TagRules.ranks.pct4}% shows stronger). Over ${TagRules.HONORARY_PERCENT}% of a small tag earns an honorary badge from ${TAG_CATEGORY_ORDER.map((c) => `${c} ${Number(r[c].honorary).toLocaleString('en-US')}`).join(', ')} uploads.`;
    };

    /** What went wrong with a call to the server, in words. Returns true when the passkey is the problem (the editor then asks for it again). */
    const serverProblem = (res) => {
      if (res.data && (res.data.error === 'passkey_required' || res.data.error === 'bad_passkey')) {
        locked(res.data.error === 'bad_passkey' ? 'That passkey is not valid any more. Enter it again.' : 'A passkey is needed now. Enter it again.');
        return true;
      }
      say(errMsg(res), 'bad');
      return false;
    };

    const iconImg = (url) => Icons.img(url, { class: 'dpc-tb-icon', alt: '' });

    /** The tags the person qualifies for by posts but that wait for the admin: each gets a "Request to be made a badge" button (a vote, see Badge Requests). */
    const offerRequests = (results) => {
      requestBox.replaceChildren();
      const fmt = (n) => Number(n).toLocaleString('en-US');
      const asks = (results || []).filter((r) => TagBadges.requestable(r)).slice(0, 8);
      if (!asks.length) return;
      requestBox.append(el('div', { class: 'dpc-hint dpc-tb-head', text: 'Waiting for the admin' }));
      for (const r of asks) {
        const need = TagRules.badgeNeed(r.total);
        const form = el('div', { class: 'dpc-bur-form', hidden: 'hidden' });
        const ask = el('button', { type: 'button', class: 'dpc-btn', text: 'Request to be made a badge', title: `Everybody votes for ${TagRules.badge.days} days${need ? `; it needs a score of ${need}` : ''}` });
        ask.addEventListener('click', () => {
          form.hidden = !form.hidden;
          if (!form.hidden && !form.childNodes.length) form.append(burExclusionForm({ user, passkey, kind: 'badge', tag: r.tag, category: r.category, total: r.total, onSent: () => { ask.disabled = true; } }));
        });
        requestBox.append(
          el('div', { class: 'dpc-tb-row' }, el('div', { class: 'dpc-tb-main' }, el('div', { class: 'dpc-tb-name' }, el('strong', { text: r.tag }), el('span', { class: 'dpc-hint', text: ` ${TAG_CATEGORY_NAMES[r.category] || r.category} · ${fmt(r.count)} uploads of ${fmt(r.total)} posts` })), el('div', { class: 'dpc-hint', text: `The bot does not count this tag until the admin approves it${need ? `; a vote needs a score of ${need}` : ''}.` })), el('div', { class: 'dpc-tb-act' }, ask)),
          form
        );
      }
    };

    const heldRow = (b) => {
      const remove = el('button', { type: 'button', class: 'dpc-btn', text: 'Remove' });
      remove.addEventListener('click', async () => {
        if (!confirm(`Remove your "${b.name}" badge? Scanning again gives it back if you still qualify.`)) return;
        remove.disabled = true;
        const res = await TagBadges.release(user, b.tag, passkey);
        if (res.data && res.data.ok) { held.delete(b.tag); draw(); say(`The "${b.name}" badge was removed.`, 'ok'); } else { remove.disabled = false; serverProblem(res); }
      });
      // Hide / Show: the badge stays yours (and is still checked), but nobody sees it on your profile while it is hidden.
      const vis = el('button', { type: 'button', class: 'dpc-btn', text: b.hidden ? 'Show' : 'Hide', title: b.hidden ? 'Show this badge on your profile again' : 'Do not show this badge on your profile' });
      vis.addEventListener('click', async () => {
        vis.disabled = true;
        const res = await TagBadges.setVisibility(user, b.tag, !b.hidden, passkey);
        if (res.data && res.data.ok) {
          held.set(b.tag, { ...b, hidden: !!res.data.hidden });
          draw();
          say(res.data.hidden ? `The "${b.name}" badge is hidden: nobody sees it on your profile. Reload your profile to see the change.` : `The "${b.name}" badge is shown on your profile again. Reload your profile to see the change.`, 'ok');
        } else { vis.disabled = false; serverProblem(res); }
      });
      // Refresh rank (2.2.1): the place is read again straight from Danbooru's uploader report (the top 100, 150 where Danbooru allows it), without waiting for the
      // bot's next count of the tag. Somebody who was at place 10 and made many more posts can see the new place at once.
      const refresh = el('button', { type: 'button', class: 'dpc-btn', text: 'Refresh rank', title: "Read your rank in this tag again straight from Danbooru's uploader report (the top 100, or 150 for Gold members and up), instead of the bot's last count" });
      if (b.category === 'advanced') {
        refresh.textContent = 'Check me';
        refresh.title = "Judge this badge again from the bot's last count";
      }
      refresh.addEventListener('click', async () => {
        if (b.category === 'advanced') {
          refresh.disabled = true;
          const d = await AdvBadges.checkMe(user, b.tag, status, passkey);
          refresh.disabled = false;
          if (d && !d.tier) { held.delete(b.tag); draw(); if (onChange) onChange(Array.from(held.values())); }
          return;
        }
        if (working) return say('Wait until the check that is running has finished.', 'warn');
        working = true;
        refresh.disabled = true;
        try {
          say(`Reading your rank in ${b.tag} from Danbooru's uploader report...`);
          await TagRules.load();
          const r = await TagBadges.evaluate({ userId: subject, name, tag: b.tag, category: b.category, fresh: true });
          if (!r.ok && !r.unverified) say(`Could not decide for ${b.tag}: Danbooru did not give the numbers. Try again later.`, 'warn');
          else if (!r.ok) say(TagBadges.why(r), 'warn');
          else if (!r.tier) say(`${TagBadges.why(r)} The badge stays for now; the automatic check (about twice a day) decides.`, 'warn');
          else if (r.tier !== b.tier || r.count !== b.count || (r.total ?? null) !== (b.total ?? null) || (r.rank ?? null) !== (b.rank ?? null) || (r.uploaders ?? null) !== (b.uploaders ?? null) || !!r.honorary !== !!b.honorary) {
            const res = await TagBadges.claim(user, r, b.category, null, passkey, other);
            if (res.data && res.data.ok) {
              held.set(b.tag, res.data.holder);
              draw();
              if (onChange) onChange(Array.from(held.values()));
              say(`Your "${b.name}" badge is up to date: ${TagBadges.describe(res.data.holder)} Reload your profile to see it.`, 'ok');
            } else serverProblem(res);
          } else say(`Nothing changed for "${b.name}": ${TagBadges.describe(r)}`, 'ok');
        } catch (e) {
          say('That check stopped: ' + (e && e.message ? e.message : 'error'), 'bad');
        }
        working = false;
        refresh.disabled = false;
      });
      return el('div', { class: b.hidden ? 'dpc-tb-row dpc-tb-off' : 'dpc-tb-row' }, iconImg(b.icon), el('div', { class: 'dpc-tb-main' }, el('div', { class: 'dpc-tb-name' }, el('strong', { text: b.name }), el('span', { class: 'dpc-hint', text: ` ${b.query || b.tag} · ${TAG_CATEGORY_NAMES[b.category] || b.category}${b.hidden ? ' · hidden' : ''}` })), el('div', { class: 'dpc-hint', text: TagBadges.describe(b) })), other ? null : el('div', { class: 'dpc-tb-act' }, refresh, vis, remove));
    };

    const foundRow = (f) => {
      const badge = known.get(f.tag) || null;
      const main = el('div', { class: 'dpc-tb-main' });
      const act = el('div', { class: 'dpc-tb-act' });
      const row = el('div', { class: 'dpc-tb-row' }, badge ? iconImg(badge.icon) : el('span', { class: 'dpc-tb-icon dpc-tb-none', text: '?' }), main, act);
      main.append(el('div', { class: 'dpc-tb-name' }, el('strong', { text: badge ? badge.name : f.tag }), el('span', { class: 'dpc-hint', text: ` ${badge ? f.tag + ' · ' : ''}${TAG_CATEGORY_NAMES[f.category] || f.category}` })), el('div', { class: 'dpc-hint', text: TagBadges.describe(f) + (f.fromBot ? ' (found by the scan bot)' : '') }));

      const done = (res) => {
        if (!(res.data && res.data.ok)) return serverProblem(res);
        held.set(f.tag, res.data.holder);
        found.delete(f.tag);
        draw();
        if (onChange) onChange(Array.from(held.values()));
        if (other) say(`${name || 'They'} now ${name ? 'has' : 'have'} the "${res.data.badge.name}" badge${res.data.created ? ' (you named it, thank you)' : ''}.${res.data.kept ? ' (They had claimed it themselves, so their own numbers stay.)' : ''}`, 'ok');
        else say(`You now have the "${res.data.badge.name}" badge${res.data.created ? ' (you named it, thank you)' : ''}. Reload your profile to see it.`, 'ok');
      };

      if (badge) {
        const claim = el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: T('Claim this badge', 'Add this badge') });
        claim.addEventListener('click', async () => {
          claim.disabled = true;
          done(await TagBadges.claim(user, f, f.category, null, passkey, other));
          claim.disabled = false;
        });
        act.append(claim);
        return row;
      }
      // Nobody has this badge yet: the first person who qualifies names it and picks its icon.
      const nameInput = el('input', { type: 'text', maxlength: '48', placeholder: 'Name of the badge', 'aria-label': 'Badge name' });
      const iconInput = el('input', { type: 'text', placeholder: 'Icon: an image link on donmai.us, or post #123', spellcheck: 'false', 'aria-label': 'Badge icon' });
      const flavorInput = el('input', { type: 'text', maxlength: '160', placeholder: 'Flavor text (optional): a short line of lore shown in the badge box', 'aria-label': 'Flavor text' });
      const preview = el('span', { class: 'dpc-tb-preview' });
      const note = el('div', { class: 'dpc-status' });
      const create = el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: 'Create badge and claim' });
      // a tag that is too common (or simply no good as a badge) can be voted out before anybody creates its badge
      const outBox = el('div', {});
      const outBtn = el('button', { type: 'button', class: 'dpc-reveal', text: 'Not a good badge? Vote to exclude this tag' });
      outBtn.addEventListener('click', () => {
        if (outBox.childNodes.length) return outBox.replaceChildren();
        outBox.append(burExclusionForm({ user, passkey, kind: 'exclude', tag: f.tag, category: f.category }));
      });
      iconInput.addEventListener('change', async () => {
        preview.replaceChildren();
        if (!iconInput.value.trim()) return setStatus(note, '');
        const r = await TagBadges.iconFrom(iconInput.value);
        if (!r.ok) return setStatus(note, r.message, 'warn');
        setStatus(note, r.note || '', r.note ? 'warn' : undefined);
        preview.replaceChildren(iconImg(r.url));
      });
      create.addEventListener('click', async () => {
        const nm = nameInput.value.trim();
        if (!nm) return setStatus(note, 'Give the badge a name.', 'warn');
        create.disabled = true;
        const icon = await TagBadges.iconFrom(iconInput.value);
        if (!icon.ok) { create.disabled = false; return setStatus(note, icon.message, 'warn'); }
        const res = await TagBadges.claim(user, f, f.category, { name: nm, icon: icon.url, flavor: flavorInput.value.trim() }, passkey, other);
        create.disabled = false;
        if (res.data && res.data.error === 'bad_naming') return setStatus(note, errMsg(res), 'warn');
        done(res);
      });
      main.append(
        el('div', { class: 'dpc-hint', text: T(`Nobody has a badge for ${f.tag} yet. You are the first: you give it its name and icon, for everybody. (Later changes need a vote in "Badge Requests".)`, `Nobody has a badge for ${f.tag} yet. You give it its name and icon, for everybody. (Later changes need a vote in "Badge Requests".)`) }),
        el('div', { class: 'dpc-tb-form' }, nameInput, iconInput, preview),
        flavorInput,
        el('div', { class: 'dpc-actions' }, create),
        note,
        outBtn,
        outBox
      );
      if (other) create.textContent = 'Create badge and add it';
      return row;
    };

    function draw() {
      rows = new Map();
      const open = Array.from(found.values()).filter((f) => !held.has(f.tag));
      paged.set([...Array.from(held.values(), (value) => ({ mine: true, value })), ...open.map((value) => ({ mine: false, value }))], true);
    }

    /** Looks up which of the found tags already have a badge, then shows them. */
    async function show(tags) {
      const ask = tags.filter((t) => !known.has(t));
      const map = await TagBadges.existing(ask);
      if (map === null) { say('Could not ask the server which badges exist. Try again in a moment.', 'bad'); return false; }
      known = new Map([...known, ...map]);
      draw();
      return true;
    }

    /** Tags the scan bot found that have no badge yet (or whose badge was created since): offered here, nothing is created without the person. */
    async function loadBotFinds() {
      if (!serverConfigured()) return;
      try {
        const res = await server('GET', `/api/tag-candidates/${subject}`);
        const list = res && res.data && res.data.ok && Array.isArray(res.data.candidates) ? res.data.candidates : [];
        let added = 0;
        for (const c of list) {
          if (held.has(c.tag) || found.has(c.tag) || TagRules.isBlocked(c.tag)) continue;
          found.set(c.tag, { ...c, fromBot: true });
          if (c.exists && c.icon && c.name) known.set(c.tag, { tag: c.tag, name: c.name, icon: c.icon, category: c.category });
          added += 1;
        }
        if (added) {
          draw();
          say(`The scan bot already found ${added} tag${added === 1 ? '' : 's'} ${T('you qualify for', 'they qualify for')} ${added === 1 ? 'that is' : 'that are'} ready to claim below (no scan needed).`, 'ok');
        }
      } catch (e) { /* the bot's finds are a bonus */ }
    }

    scanBtn.addEventListener('click', async () => {
      if (working) return;
      working = true;
      scanBtn.disabled = true;
      manualBtn.disabled = true;
      say(T('Looking for the tags you upload most (artist, copyright, character, general and meta)...', 'Looking for the tags they upload most (artist, copyright, character, general and meta)...'));
      requestBox.replaceChildren();
      try {
        await TagRules.load(true); // the newest numbers and the list of voted-out tags
        const out = await TagBadges.scan({ userId: subject, name, onProgress: (i, n, tag) => say(`Checking ${tag} (${i}/${n})...`) });
        // a badge you already hold whose numbers or tier changed is brought up to date quietly
        for (const f of out.found) {
          const h = held.get(f.tag);
          if (h && (h.tier !== f.tier || h.count !== f.count || (h.total ?? null) !== (f.total ?? null) || (h.rank ?? null) !== (f.rank ?? null) || (h.uploaders ?? null) !== (f.uploaders ?? null) || !!h.honorary !== !!f.honorary)) {
            const res = await TagBadges.claim(user, f, h.category, null, passkey, other);
            if (res.data && res.data.ok) held.set(f.tag, res.data.holder);
            else if (other && serverProblem(res)) { working = false; scanBtn.disabled = false; manualBtn.disabled = false; return; }
          }
        }
        if (onChange) onChange(Array.from(held.values()));
        found.clear();
        out.found.filter((f) => !held.has(f.tag)).forEach((f) => found.set(f.tag, f));
        const shown = await show(Array.from(found.keys()));
        if (shown) {
          const bits = [];
          if (found.size) bits.push(`${T('You qualify', 'They qualify')} for ${found.size} new tag badge${found.size === 1 ? '' : 's'}.`);
          else bits.push(`No new tag badges. ${rulesText()}`);
          if (!out.checked) bits.push('Danbooru did not list any tags to check right now.');
          if (out.skipped) bits.push('Part of the tag list could not be read.');
          if (out.unverified.length) bits.push(`${out.unverified.length} tag${out.unverified.length === 1 ? '' : 's'} (${out.unverified.slice(0, 3).map((u) => u.tag).join(', ')}${out.unverified.length > 3 ? ', ...' : ''}) could not be verified yet: the number of uploaders of ${out.unverified.length === 1 ? 'this tag' : 'these tags'} is not known (the bot counts them in the background) or Danbooru's report could not be read, so the top ${TagRules.ranks.pct5}% cannot be proven. Nothing was given or taken away for them.`);
          if (out.failed) bits.push(`${out.failed} tag${out.failed === 1 ? '' : 's'} could not be decided (Danbooru did not answer), try again later.`);
          say(bits.join(' '), found.size ? 'ok' : out.failed || out.skipped || out.unverified.length ? 'warn' : '');
          offerRequests(out.unverified);
        }
      } catch (e) {
        say('The scan stopped: ' + (e && e.message ? e.message : 'error'), 'bad');
      }
      working = false;
      scanBtn.disabled = false;
      manualBtn.disabled = false;
    });

    manualBtn.addEventListener('click', async () => {
      if (working) return;
      const tag = TagBadges.clean(manualInput.value);
      if (!tag) return say('Type the tag first.', 'warn');
      if (held.has(tag)) return say(T('You already have a badge for that tag.', 'They already have a badge for that tag.'), 'warn');
      working = true;
      scanBtn.disabled = true;
      manualBtn.disabled = true;
      requestBox.replaceChildren();
      try {
        say(`Looking up ${tag}...`);
        const info = await TagBadges.lookup(tag);
        if (!info) say(`Danbooru has no tag called ${tag}.`, 'bad');
        else {
          say(T(`Counting your uploads of ${tag}...`, `Counting their uploads of ${tag}...`));
          await TagRules.load();
          const r = await TagBadges.evaluate({ userId: subject, name, tag, category: info.category });
          if (!r.ok && r.unverified) { say(TagBadges.why(r), 'warn'); offerRequests([r]); }
          else if (!r.ok) say(`Could not decide for ${tag}: Danbooru did not give the numbers. Try again later.`, 'warn');
          else if (!r.tier) say(TagBadges.why(r), 'warn');
          else {
            found.set(tag, r);
            if (await show([tag])) say(`${T('You qualify', 'They qualify')} for ${tag}.`, 'ok');
          }
        }
      } catch (e) {
        say('That check stopped: ' + (e && e.message ? e.message : 'error'), 'bad');
      }
      working = false;
      scanBtn.disabled = false;
      manualBtn.disabled = false;
    });
    manualInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); manualBtn.click(); } });

    const introText = el('div', { class: 'dpc-hint' });
    const writeIntro = () => {
      introText.textContent = other
        ? `A badge for a tag ${name || 'this person'} uploads a lot, in any category. ${rulesText()} Danbooru's own pages are read for you and the badges they qualify for are added to their profile. A badge they claimed themselves is never changed from here, and they can hide or remove any of them in "Customize Profile".`
        : `A badge for a tag you upload a lot, in any category. ${rulesText()} The top 10, top 3 and top 1 uploaders of a tag get a special effect. The first person to qualify names the badge and picks its icon. Your script checks your badges again about twice a day and takes one away only when a full check says you no longer qualify. "Hide" keeps a badge but stops it from showing on your profile (you can show it again any time).`;
    };
    writeIntro();
    TagRules.load().then(writeIntro);

    draw();
    loadBotFinds();
    return el(
      'div',
      { class: 'dpc-tb' },
      introText,
      el('div', { class: 'dpc-actions' }, scanBtn),
      el('div', { class: 'dpc-field dpc-tb-manual' }, el('label', { text: 'Check one tag' }), el('div', { class: 'dpc-actions' }, manualInput, manualBtn), el('div', { class: 'dpc-hint', text: 'The scan looks at the tags used most. Type any tag (any category) to check it by hand.' })),
      status,
      requestBox,
      list
    );
  }

  // ---------------------------------------------------------------- "Badge Requests" (BUR): the window with the badge list and the votes (1.7.0)

  /** How a request ended, in words (the three kinds of request: change a badge, take a tag out, bring it back). */
  function burStatusText(q) {
    const out = q.kind === 'exclude';
    const back = q.kind === 'restore';
    const ask = q.kind === 'badge';
    if (q.status === 'applied') return ask ? 'Accepted: the bot counts the tag now' : out ? 'Accepted: the tag is out of the badges' : back ? 'Accepted: the tag is a badge again' : 'Accepted: the badge was changed';
    if (q.status === 'rejected') return out || back || ask ? 'Not accepted (not enough upvotes)' : 'Not accepted (not mostly upvotes, or another request won)';
    if (q.status === 'tie') return 'Tied: the admin decides';
    if (q.status === 'expired') return 'Expired: tied, and nobody decided';
    return q.status;
  }

  /** "2d 4h left" for the time until a unix time. */
  function burTimeLeft(endsAt) {
    const s = Math.max(0, Number(endsAt) - Math.floor(Date.now() / 1000));
    if (s < 60) return 'ending now';
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return d ? `${d}d ${h}h left` : h ? `${h}h ${m}m left` : `${m}m left`;
  }

  const burPasskeyProblem = (res) => !!(res.data && (res.data.error === 'passkey_required' || res.data.error === 'bad_passkey'));
  const BUR_UNLOCK_TEXT = 'Open "Customize Profile" and unlock it with your passkey first.';

  /** One badge: icon, name, tag. `after` (optional) is a node put behind the name. */
  function burSide(icon, label, tag) {
    return el('span', { class: 'dpc-bur-side' }, icon ? Icons.img(icon, { class: 'dpc-tb-icon', alt: '' }) : el('span', { class: 'dpc-tb-icon dpc-tb-none', text: '?' }), el('span', {}, el('strong', { text: label }), tag ? el('span', { class: 'dpc-hint', text: ` ${tag}` }) : null));
  }

  /**
   * A small form to ask for a vote: "take this tag out of the badges" (kind 'exclude'), "bring it back" (kind 'restore') or, 2.3.0, "make this tag a badge" (kind 'badge';
   * `total` = the number of posts of the tag when the script knows it, a hint for the server). `category` is only needed for a tag that has no badge yet.
   * `onSent(request)` is called when the server took it.
   */
  function burExclusionForm({ user, passkey, kind, tag, category, total, onSent }) {
    const out = kind === 'exclude';
    const ask = kind === 'badge';
    const reason = el('input', { type: 'text', maxlength: '200', placeholder: out ? 'Why is this tag no good as a badge? (for example: a very common tag)' : ask ? 'Why should this tag be a badge? (optional)' : 'Why should this tag be a badge again?', 'aria-label': 'Reason' });
    const note = el('div', { class: 'dpc-status' });
    const send = el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: out ? 'Ask to take it out' : ask ? 'Ask for it to be a badge' : 'Ask to bring it back' });
    send.addEventListener('click', async () => {
      send.disabled = true;
      setStatus(note, 'Sending...');
      const res = await TagBadges.ask(user, '/api/bur/request', { kind, tag, category: category || undefined, reason: reason.value.trim() || undefined, ...(ask && Number.isSafeInteger(total) && total > 0 ? { total } : {}) }, passkey);
      send.disabled = false;
      if (res.data && res.data.ok) {
        // what the vote takes comes from the server's answer (it differs by kind and by tag size): the score and the time it runs
        const sent = res.data.request || {};
        const need = Number.isFinite(sent.min_score) ? sent.min_score : TagRules.minScore;
        const span = Number(sent.ends_at) - (Number(sent.created_at) > 0 ? Number(sent.created_at) : Math.floor(Date.now() / 1000));
        const days = Math.round(span / 86400);
        const runs = !(span > 0) ? TagRules.days(TagRules.votes.rename_days) : days >= 1 ? TagRules.days(days) : `${Math.max(1, Math.round(span / 3600))} hours`;
        setStatus(note, `Sent. Everybody can vote for ${runs}. It needs a score of at least ${need} (upvotes minus downvotes) and mostly upvotes.`, 'ok');
        send.disabled = true;
        Nav.refreshCount(true);
        if (onSent) onSent(res.data.request);
      } else if (burPasskeyProblem(res)) setStatus(note, BUR_UNLOCK_TEXT, 'warn');
      else setStatus(note, errMsg(res), 'bad');
    });
    return el('div', { class: 'dpc-bur-form' }, el('div', { class: 'dpc-tb-form' }, reason), el('div', { class: 'dpc-actions' }, send), note);
  }

  function openBadgeRequests() {
    const user = currentUser();
    if (!user.id) return Modal.open('Badge requests', el('p', { text: 'Log in to Danbooru first.' }));
    if (!serverConfigured()) return Modal.open('Badge requests', el('p', { text: 'The script does not know its server yet. Put your server address in CONFIG.SERVER (see the setup guide).' }));
    let content = el('div', { class: 'dpc-bur-content' });
    const viewTab = el('button', { type: 'button', class: 'dpc-btn dpc-on', text: 'View' });
    const updatesTab = el('button', { type: 'button', class: 'dpc-btn dpc-bur-updates-tab', text: 'Update requests' });
    const outTab = el('button', { type: 'button', class: 'dpc-btn', text: 'Excluded tags' });
    const advTab = el('button', { type: 'button', class: 'dpc-btn dpc-bur-adv-tab', text: 'Advanced badges' });
    const go = (which) => {
      advTab.classList.toggle('dpc-on', which === 'adv');
      viewTab.classList.toggle('dpc-on', which === 'view');
      updatesTab.classList.toggle('dpc-on', which === 'updates');
      outTab.classList.toggle('dpc-on', which === 'out');
      // a new box for every tab: a slower tab that answers late then writes into the old one, not over the tab being looked at
      const box = el('div', { class: 'dpc-bur-content' });
      content.replaceWith(box);
      content = box;
      if (which === 'view') burView(content, user, () => go('updates'));
      else if (which === 'out') burExcluded(content, user, () => go('updates'));
      else if (which === 'adv') burAdvanced(content, user, () => go('updates'));
      else burUpdates(content, user);
    };
    viewTab.addEventListener('click', () => go('view'));
    updatesTab.addEventListener('click', () => go('updates'));
    outTab.addEventListener('click', () => go('out'));
    advTab.addEventListener('click', () => go('adv'));
    const intro = el('div', { class: 'dpc-hint' });
    const writeIntro = () => {
      TagRules.get(); // the owner's numbers
      intro.textContent = `Every tag badge has the name and icon its first holder chose. Ask for a change here; everybody votes for ${TagRules.days(TagRules.votes.rename_days)}. If the request is mostly upvotes the badge changes, otherwise it stays. A tag that makes a bad badge (a very common one) can be voted out of the badges, and brought back by another vote.`;
    };
    writeIntro();
    const body = Modal.open('Badge requests', intro, el('div', { class: 'dpc-actions dpc-tabs' }, viewTab, updatesTab, outTab, advTab), content);
    TagRules.load(true).then(writeIntro);
    Nav.refreshCount(true); // (setCount puts the number on the tab)
    go('view');
    return body;
  }

  /**
   * 2.3.0: the public medal board, shown above the tag badges in the "View" tab. Medals are made and changed by the admin only, so there is no button to ask for a change;
   * "Reveal holders" names the people who reached each level (people with a switched-on profile who did not hide their medals). Returns null when the server does not
   * know the board yet (an older server), so nothing is shown then.
   */
  async function burMedals() {
    const res = await server('GET', '/api/medals');
    const medals = res.data && res.data.ok && Array.isArray(res.data.medals) ? res.data.medals.filter((m) => m && typeof m.id === 'string' && Array.isArray(m.levels) && m.levels.length && Array.isArray(m.icons) && m.icons.length) : null;
    if (!medals) return null;
    const plain = (text, m, need = m.levels[0]) => Medals.fill(text, { need, value: need, def: m }, '(name)');
    const rows = medals.map((m) => {
      const once = m.kind === 'once';
      const reached = Array.isArray(m.reached) ? m.reached : [];
      const people = Number(reached[0]) || 0;
      const levelWords = once ? '' : `${m.levels.join(' · ')}${m.unit ? ' ' + m.unit : ''}`;
      const counts = !once && people ? ` · reached by level: ${reached.map((n, i) => `${i + 1}: ${n}`).join(', ')}` : '';
      const words = (m.description ? plain(m.description, m) : '') || levelWords;
      const hint = el('span', { class: 'dpc-hint', text: `${words ? words + ' · ' : ''}${people} ${people === 1 ? 'person' : 'people'}${counts}` });
      // 2.7.0: the names of the levels, where a medal has its own
      const named = !once && Array.isArray(m.level_names) && m.level_names.some((n) => n);
      const levelTitle = (level) => plain(Medals.levelName(m, level), m, m.levels[Math.min(level, m.levels.length) - 1]);
      const names = named ? el('span', { class: 'dpc-hint dpc-level-names', text: m.levels.map((_, i) => `${i + 1}: ${levelTitle(i + 1)}`).join(' · ') }) : null;
      /** The people of one page, best first; a new heading and list start when the level changes (a one-time medal has just one list). */
      const write = (list) => {
        const out = [];
        let level = null;
        let items = null;
        list.forEach((h) => {
          if (!items || (!once && h.level !== level)) {
            if (!once) out.push(el('h4', { text: `Level ${h.level}${named ? `: ${levelTitle(h.level)}` : ''} (${m.levels[Math.min(h.level, m.levels.length) - 1]}+${m.unit ? ' ' + m.unit : ''})` }));
            items = el('ul', { class: 'dpc-voters-list' });
            out.push(items);
            level = h.level;
          }
          items.append(el('li', {}, el('a', { class: 'user dpc-ulink', 'data-user-id': String(Number(h.id)), href: `/users/${Number(h.id)}`, target: '_blank', rel: 'noopener', text: h.name || `user #${h.id}` }), once ? null : el('span', { class: 'dpc-hint', text: ` ${h.value}` })));
        });
        return out;
      };
      const [reveal, holders] = burReveal({
        cls: 'dpc-medal-holders',
        url: (offset, per) => `/api/medals/${encodeURIComponent(m.id)}/holders?offset=${offset}&per=${per}`,
        write,
        note: (d) => (Number(d.total) ? '' : 'Nobody has this medal yet.'),
      });
      const icons = el('span', { class: 'dpc-medal-icons' }, ...m.icons.slice(0, 4).map((u) => Icons.img(u, { class: 'dpc-tb-icon', alt: '' })));
      return el('div', { class: 'dpc-medal-item', 'data-medal': m.id }, el('div', { class: 'dpc-bur-row' }, icons, el('span', { class: 'dpc-bur-side' }, el('span', {}, el('strong', { text: plain(m.name, m) }), el('br'), hint, names ? el('br') : null, names)), reveal), holders);
    });
    return el('div', { class: 'dpc-medal-board' },
      el('h3', { class: 'dpc-bur-h', text: `Medals (${medals.length})` }),
      el('p', { class: 'dpc-hint', text: 'Medals are made and changed by the admin only, so nobody can ask for a change here. "Reveal holders" names the people who reached each level (only people with a switched-on profile who did not hide their medals).' }),
      ...Paging.of(rows, 'dpc-bur-list'));
  }

  /**
   * "Reveal holders": [button, the list it opens], one page of people at a time. `url(offset, per)` = what to ask, `write(people)` = the nodes of one page,
   * `note(answer)` = the line under them.
   */
  function burReveal({ cls, button, url, write, note }) {
    const holders = el('div', { class: cls, hidden: 'hidden' });
    const groups = el('div', {});
    const reveal = el('button', { type: 'button', class: `dpc-btn${button ? ' ' + button : ''}`, text: 'Reveal holders', 'aria-expanded': 'false' });
    const status = el('div', { class: 'dpc-hint' });
    let size = 0; // what the server cuts a page to (a server older than 2.5.0 says 50 whatever was asked)
    let started = false;
    const load = async (n) => {
      const per = Paging.per();
      setStatus(status, 'Loading...');
      const r = await server('GET', url((n - 1) * (n > 1 && size ? size : per), per));
      if (!r.data || !r.data.ok) return setStatus(status, errMsg(r), 'bad');
      size = Number(r.data.limit) || per;
      const total = Number(r.data.total) || 0;
      groups.replaceChildren(...write(Array.isArray(r.data.holders) ? r.data.holders : []));
      bar.draw({ page: n, pages: Math.max(1, Math.ceil(total / size)), total });
      setStatus(status, note(r.data));
      Levels.paintIn(holders).catch(() => {});
      if (n > 1) Paging.toTop(holders);
    };
    const bar = Paging.bar(load);
    holders.append(groups, status, bar.node);
    reveal.addEventListener('click', () => {
      const show = holders.hidden;
      holders.hidden = !show;
      reveal.textContent = show ? 'Hide holders' : 'Reveal holders';
      reveal.setAttribute('aria-expanded', show ? 'true' : 'false');
      if (show && !started) { started = true; load(1); }
    });
    return [reveal, holders];
  }

  /** "Reveal holders" of a tag badge. Only people with a switched-on profile who show the badge are named. */
  function burTagHolders(tag) {
    TagRules.get();
    const words = Object.fromEntries(['top1', 'top3', 'top10', 'top1pct', 'top5pct', 'honorary'].map((t) => [t, TagBadges.tierName(t)]));
    return burReveal({
      cls: 'dpc-medal-holders dpc-tag-holders',
      button: 'dpc-tag-reveal',
      url: (offset, per) => `/api/tag-badges/holders?tag=${encodeURIComponent(tag)}&offset=${offset}&per=${per}`,
      write: (list) => {
        const out = [];
        let tier = null;
        let items = null;
        list.forEach((h) => {
          if (h.tier !== tier) {
            tier = h.tier;
            items = el('ul', { class: 'dpc-voters-list' });
            out.push(el('h4', { text: words[tier] || 'Holders' }), items);
          }
          items.append(el('li', {}, el('a', { class: 'user dpc-ulink', 'data-user-id': String(Number(h.id)), href: `/users/${Number(h.id)}`, target: '_blank', rel: 'noopener', text: h.name || `user #${h.id}` }), el('span', { class: 'dpc-hint', text: ` ${h.count}` })));
        });
        return out;
      },
      note: (d) => [!d.total ? 'Nobody to name here yet.' : '', d.all - d.total > 0 ? `${d.all - d.total} more without a profile here, or with this badge hidden.` : ''].filter(Boolean).join(' '),
    });
  }

  async function burView(box, user, goUpdates) {
    box.replaceChildren(el('p', { class: 'dpc-hint', text: 'Loading the badges...' }));
    const [res, medalBoard] = await Promise.all([server('GET', '/api/tag-badges'), burMedals().catch(() => null)]); // 2.3.0: the medals come first (null on an older server)
    if (!res.data || !res.data.ok) return box.replaceChildren(...[medalBoard, el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) })].filter(Boolean));
    const badges = (res.data.badges || []).slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.tag.localeCompare(b.tag));
    if (!badges.length) return box.replaceChildren(...[medalBoard, el('p', { class: 'dpc-hint', text: 'There are no tag badges yet. The first person who qualifies for a tag creates its badge in "Customize Profile".' })].filter(Boolean));
    const search = el('input', { type: 'search', class: 'dpc-bur-search', placeholder: 'Search by name or tag', 'aria-label': 'Search badges', spellcheck: 'false' });
    const row = Paging.once((b) => burBadgeRow(b, user, goUpdates));
    const list = Paging.list('dpc-bur-list', (items) => (items.length ? items.map(row) : [el('p', { class: 'dpc-hint', text: 'No badge matches that.' })]));

    const draw = () => {
      const q = search.value.trim().toLowerCase();
      list.set(badges.filter((b) => !q || b.name.toLowerCase().includes(q) || b.tag.includes(q)));
    };
    search.addEventListener('input', draw);
    draw();
    box.replaceChildren(...[medalBoard, medalBoard ? el('h3', { class: 'dpc-bur-h', text: `Tag badges (${badges.length})` }) : null, search, list.box, list.node].filter(Boolean));
  }

  /** One badge with "Reveal holders", "Request change" and "Vote to remove". `opts` (advanced badges): { tagText, hint, extra: [buttons], below: [nodes] }. */
  function burBadgeRow(b, user, goUpdates, opts = {}) {
    const form = el('div', { class: 'dpc-bur-form', hidden: 'hidden' });
    const ask = el('button', { type: 'button', class: 'dpc-btn', text: 'Request change' });
    const takeOut = el('button', { type: 'button', class: 'dpc-btn', text: 'Vote to remove', title: 'Ask everybody to take this tag out of the badges' });
    const outForm = el('div', { class: 'dpc-bur-form', hidden: 'hidden' });
    const [reveal, holders] = b.excluded ? [null, null] : burTagHolders(b.tag);
    takeOut.addEventListener('click', () => {
      if (!outForm.hidden) { outForm.hidden = true; return; }
      form.hidden = true;
      outForm.hidden = false;
      if (!outForm.childNodes.length) outForm.append(burExclusionForm({ user, kind: 'exclude', tag: b.tag, category: b.category, onSent: () => { takeOut.disabled = true; } }));
    });
    const head = el('div', { class: 'dpc-bur-row' }, burSide(b.icon, b.name, opts.tagText || b.tag), el('span', { class: 'dpc-hint', text: opts.hint || `${TAG_CATEGORY_NAMES[b.category] || b.category} · ${b.holders} holder${b.holders === 1 ? '' : 's'}${b.pending ? ' · a vote is open' : ''}${b.excluded ? ' · voted out' : ''}` }), ...(opts.extra || []), reveal, ask, b.excluded ? null : takeOut);
    ask.addEventListener('click', () => {
      if (!form.hidden) { form.hidden = true; return; }
      outForm.hidden = true;
      form.hidden = false;
      if (form.childNodes.length) return;
      const nameInput = el('input', { type: 'text', maxlength: '48', value: b.name, 'aria-label': 'New name' });
      const iconInput = el('input', { type: 'text', placeholder: 'New icon: an image link on donmai.us, or post #123 (empty = keep the icon)', spellcheck: 'false', 'aria-label': 'New icon' });
      const flavorInput = el('input', { type: 'text', maxlength: '160', value: b.flavor || '', placeholder: 'Flavor text: a short line of lore shown in the badge box (empty = none)', 'aria-label': 'New flavor text' });
      const preview = el('span', { class: 'dpc-tb-preview' });
      const note = el('div', { class: 'dpc-status' });
      const send = el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: 'Send request' });
      const cancel = el('button', { type: 'button', class: 'dpc-btn', text: 'Cancel' });
      iconInput.addEventListener('change', async () => {
        preview.replaceChildren();
        if (!iconInput.value.trim()) return setStatus(note, '');
        const r = await TagBadges.iconFrom(iconInput.value);
        if (!r.ok) return setStatus(note, r.message, 'warn');
        setStatus(note, r.note || '', r.note ? 'warn' : undefined);
        preview.replaceChildren(Icons.img(r.url, { class: 'dpc-tb-icon', alt: '' }));
      });
      cancel.addEventListener('click', () => { form.hidden = true; });
      send.addEventListener('click', async () => {
        const name = nameInput.value.trim();
        if (!name) return setStatus(note, 'Give the badge a name.', 'warn');
        let icon = b.icon;
        if (iconInput.value.trim()) {
          const r = await TagBadges.iconFrom(iconInput.value);
          if (!r.ok) return setStatus(note, r.message, 'warn');
          icon = r.url;
        }
        const flavor = flavorInput.value.trim();
        const flavorChanged = flavor !== String(b.flavor || '').trim();
        if (name === b.name && icon === b.icon && !flavorChanged) return setStatus(note, 'Change the name, the icon or the flavor text first.', 'warn');
        send.disabled = true;
        setStatus(note, 'Sending...');
        const res2 = await TagBadges.ask(user, '/api/bur/request', { tag: b.tag, name, icon, ...(flavorChanged ? { flavor } : {}) });
        send.disabled = false;
        if (res2.data && res2.data.ok) {
          setStatus(note, res2.data.joined_round ? 'Sent. A vote on this badge was already open, so yours is voted on together with it and ends at the same time.' : `Sent. Voting runs for ${TagRules.days(TagRules.votes.rename_days)}.`, 'ok');
          Nav.refreshCount(true);
          note.append(' ', el('button', { type: 'button', class: 'dpc-reveal', text: 'Go to the votes', onclick: goUpdates }));
        } else if (burPasskeyProblem(res2)) setStatus(note, BUR_UNLOCK_TEXT, 'warn');
        else setStatus(note, errMsg(res2), 'bad');
      });
      form.append(el('div', { class: 'dpc-tb-form' }, nameInput, iconInput, preview), flavorInput, el('div', { class: 'dpc-actions' }, send, cancel), note);
    });
    return el('div', { class: 'dpc-bur-item' }, head, ...(opts.below || []), holders, form, outForm);
  }

  /** "Advanced badges" (2.5.0): make a badge for a search of several terms, check yourself for one, and the usual requests. */
  async function burAdvanced(box, user, goUpdates) {
    box.replaceChildren(el('p', { class: 'dpc-hint', text: 'Loading the badges...' }));
    const res = await server('GET', '/api/adv-badges');
    if (!res.data || !res.data.ok) return box.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: res.status === 404 ? 'The server does not know advanced badges yet.' : errMsg(res) }));
    const fmt = (n) => Number(n).toLocaleString('en-US');
    const stateText = (b) => (b.state === 'live' ? `${b.holders} holder${b.holders === 1 ? '' : 's'}`
      : b.state === 'counted' ? 'counted, being given out'
        : b.state === 'rejected' ? `rejected: ${b.note || 'no reason given'}`
          : b.read ? `being counted: ${fmt(b.read)}${b.to_read ? ` of ${fmt(b.to_read)}` : ''} posts read` : 'waiting for the bot to count it');

    // ---- your own
    const mineBox = el('div', {});
    const loadMine = async () => {
      const r = await TagBadges.ask(user, '/api/adv-badges/mine', {});
      if (!(r.data && r.data.ok)) return mineBox.replaceChildren(el('p', { class: 'dpc-hint', text: burPasskeyProblem(r) ? BUR_UNLOCK_TEXT : errMsg(r) }));
      if (!r.data.badges.length) return mineBox.replaceChildren();
      mineBox.replaceChildren(el('h3', { class: 'dpc-bur-h', text: `Made by you (${r.data.badges.filter((b) => b.state !== 'rejected').length} of ${r.data.max})` }), ...r.data.badges.map((b) => {
        const note = el('div', { class: 'dpc-status' });
        const del = el('button', { type: 'button', class: 'dpc-btn', text: 'Delete', title: 'Only while nobody else holds it' });
        del.addEventListener('click', async () => {
          if (!confirm(`Delete the advanced badge "${b.name}"?`)) return;
          del.disabled = true;
          const d = await TagBadges.ask(user, '/api/adv-badges/delete', { key: b.key });
          if (d.data && d.data.ok) return burAdvanced(box, user, goUpdates);
          del.disabled = false;
          setStatus(note, errMsg(d), 'warn');
        });
        return el('div', { class: 'dpc-bur-item dpc-adv-mine' }, el('div', { class: 'dpc-bur-row' }, burSide(b.icon, b.name, b.terms), el('span', { class: 'dpc-hint', text: `:${b.emoji}: · ${stateText(b)}` }), del), note);
      }));
    };

    // ---- a new one: check your posts first, then name it
    const termsInput = el('input', { type: 'text', maxlength: '600', placeholder: 'e.g. blue_archive project_moon, or project_moon is:sfw', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Search terms' });
    const checkBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Check eligibility' });
    const status = el('div', { class: 'dpc-status' });
    const nameInput = el('input', { type: 'text', maxlength: '48', placeholder: 'Name of the badge', 'aria-label': 'Badge name' });
    const emojiInput = el('input', { type: 'text', maxlength: '34', placeholder: 'Emoji name, e.g. moon_archive', spellcheck: 'false', 'aria-label': 'Emoji name' });
    const iconInput = el('input', { type: 'text', placeholder: 'Icon: an image link on donmai.us, or post #123', spellcheck: 'false', 'aria-label': 'Badge icon' });
    const flavorInput = el('input', { type: 'text', maxlength: '160', placeholder: 'Flavor text (optional)', 'aria-label': 'Flavor text' });
    const preview = el('span', { class: 'dpc-tb-preview' });
    const createBtn = el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: 'Create badge' });
    const naming = el('div', { class: 'dpc-adv-naming', hidden: 'hidden' }, el('div', { class: 'dpc-tb-form' }, nameInput, emojiInput), el('div', { class: 'dpc-tb-form' }, iconInput, preview), el('div', { class: 'dpc-tb-form' }, flavorInput), el('div', { class: 'dpc-actions' }, createBtn));
    let checked = null; // { terms, count } of the search that was found eligible
    termsInput.addEventListener('input', () => { checked = null; naming.hidden = true; });
    termsInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); checkBtn.click(); } });
    checkBtn.addEventListener('click', async () => {
      const asked = termsInput.value.trim();
      checked = null;
      naming.hidden = true;
      if (!asked) return setStatus(status, 'Type the search terms first.', 'warn');
      checkBtn.disabled = true;
      termsInput.disabled = true;
      try {
        setStatus(status, 'Checking the search...');
        const r = await TagBadges.ask(user, '/api/adv-badges/preview', { query: asked });
        const p = r.data;
        if (!(p && p.ok)) return setStatus(status, burPasskeyProblem(r) ? BUR_UNLOCK_TEXT : errMsg(r), 'warn');
        if (p.exists) return setStatus(status, `"${p.exists.name}" already is the badge for this search. Use "Check me" on it below.`, 'warn');
        const wanted = `It needs ${fmt(p.need)} uploads (${fmt(p.honorary)} for an honorary badge).`;
        setStatus(status, `${wanted} Counting yours...`);
        const mine = await AdvBadges.countMine(user.name, p.terms, p.need, (read, found) => setStatus(status, `${wanted} Counting yours: ${fmt(found)} found in ${fmt(read)} posts...`));
        if (!mine) return setStatus(status, `${wanted} Danbooru did not give the number of your uploads, try again later.`, 'warn');
        if (!AdvBadges.eligible(mine.count, p)) return setStatus(status, AdvBadges.short(mine.count, p.need, p.honorary), 'warn');
        checked = { terms: p.terms, count: mine.count };
        naming.hidden = false;
        setStatus(status, `You have ${mine.more ? 'at least ' : ''}${fmt(mine.count)} matching uploads: enough to ask for it.`, 'ok');
      } finally {
        checkBtn.disabled = false;
        termsInput.disabled = false;
      }
    });
    iconInput.addEventListener('change', async () => {
      preview.replaceChildren();
      if (!iconInput.value.trim()) return;
      const r = await TagBadges.iconFrom(iconInput.value);
      if (!r.ok) return setStatus(status, r.message, 'warn');
      if (r.note) setStatus(status, r.note, 'warn');
      preview.replaceChildren(Icons.img(r.url, { class: 'dpc-tb-icon', alt: '' }));
    });
    createBtn.addEventListener('click', async () => {
      if (!checked) return;
      const name = nameInput.value.trim();
      const emoji = emojiInput.value.trim().replace(/^:|:$/g, '').toLowerCase();
      if (!name) return setStatus(status, 'Give the badge a name.', 'warn');
      if (!emoji) return setStatus(status, 'Give its emoji a name.', 'warn');
      createBtn.disabled = true;
      const icon = await TagBadges.iconFrom(iconInput.value);
      if (!icon.ok) { createBtn.disabled = false; return setStatus(status, icon.message, 'warn'); }
      setStatus(status, 'Sending...');
      const r = await TagBadges.ask(user, '/api/adv-badges/create', { query: checked.terms, count: checked.count, name, emoji, icon: icon.url, flavor: flavorInput.value.trim() });
      createBtn.disabled = false;
      if (!(r.data && r.data.ok)) return setStatus(status, burPasskeyProblem(r) ? BUR_UNLOCK_TEXT : errMsg(r), 'warn');
      checked = null;
      naming.hidden = true;
      setStatus(status, `Sent. The bot now counts who uploaded the posts of this search; "${r.data.badge.name}" is given out when it is done.`, 'ok');
      loadMine();
    });

    // ---- all of them
    const badges = res.data.badges || [];
    const search = el('input', { type: 'search', class: 'dpc-bur-search', placeholder: 'Search by name, term or emoji', 'aria-label': 'Search advanced badges', spellcheck: 'false' });
    const row = (b) => {
      const note = el('div', { class: 'dpc-status' });
      const check = el('button', { type: 'button', class: 'dpc-btn dpc-adv-check', text: 'Check me', title: "Get this badge if the bot's count says you earned it" });
      check.addEventListener('click', async () => {
        check.disabled = true;
        await AdvBadges.checkMe(user, b.key, note);
        check.disabled = false;
      });
      return burBadgeRow({ tag: b.key, category: 'advanced', name: b.name, icon: b.icon, flavor: b.flavor, holders: b.holders }, user, goUpdates, {
        tagText: b.terms,
        hint: `:${b.emoji}: · needs ${fmt(b.need)} (honorary ${fmt(b.honorary)}) · ${stateText(b)}`,
        extra: b.state === 'live' ? [check] : [],
        below: [note],
      });
    };
    const made = Paging.once(row);
    const list = Paging.list('dpc-bur-list', (items) => (items.length ? items.map(made) : [el('p', { class: 'dpc-hint', text: badges.length ? 'No badge matches that.' : 'There are no advanced badges yet.' })]));
    const draw = () => {
      const q = search.value.trim().toLowerCase().replace(/^:|:$/g, '');
      list.set(badges.filter((b) => !q || `${b.name} ${b.terms} ${b.emoji}`.toLowerCase().includes(q)));
    };
    search.addEventListener('input', draw);
    draw();
    box.replaceChildren(
      el('p', { class: 'dpc-hint', text: `A badge for a search of 2 to ${res.data.max_terms || 20} terms: tags, -tags, rating: and is:sfw / is:nsfw. It takes half of the lowest minimum among its tags, or a quarter and more than a third of the matching posts for an honorary one. You can make ${res.data.max || 5}.` }),
      el('div', { class: 'dpc-field' }, el('label', { text: 'New advanced badge' }), el('div', { class: 'dpc-tb-form' }, termsInput, checkBtn), status, naming),
      mineBox,
      el('h3', { class: 'dpc-bur-h', text: `Advanced badges (${badges.length})` }),
      search,
      list.box,
      list.node
    );
    loadMine();
  }

  /** "Excluded tags" (2.2.0): the tags that were voted out of the badges, and a form to ask for a tag (even one with no badge yet) to be taken out. */
  async function burExcluded(box, user, goUpdates) {
    box.replaceChildren(el('p', { class: 'dpc-hint', text: 'Loading...' }));
    const res = await server('GET', '/api/tag-rules');
    if (!res.data || !res.data.ok) return box.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) }));
    const d = res.data;
    const minScore = Number.isFinite(d.min_score) ? d.min_score : TagRules.minScore;
    const ad = TagRules.cleanRestore(d.admin_restore);
    const tagInput = el('input', { type: 'text', placeholder: 'a tag that should not be a badge, e.g. 1girl', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Tag to take out' });
    const catSelect = el('select', { class: 'dpc-select', 'aria-label': 'Category of the tag' }, TAG_CATEGORY_ORDER.map((c) => el('option', { value: c, text: TAG_CATEGORY_NAMES[c] })));
    catSelect.value = 'general';
    const holder = el('div', {});
    const startBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Next' });
    startBtn.addEventListener('click', () => {
      const tag = TagBadges.clean(tagInput.value);
      holder.replaceChildren();
      if (!tag) return holder.append(el('div', { class: 'dpc-status dpc-warn', text: 'Type the tag first.' }));
      if (TagRules.isBlocked(tag)) return holder.append(el('div', { class: 'dpc-status dpc-warn', text: 'Tags with "commentary" in the name can never be badges, no vote is needed.' }));
      holder.append(burExclusionForm({ user, kind: 'exclude', tag, category: catSelect.value, onSent: () => { startBtn.disabled = true; } }));
    });
    const list = (Array.isArray(d.excluded) ? d.excluded : []).map((e) => {
      const form = el('div', { class: 'dpc-bur-form', hidden: 'hidden' });
      const back = el('button', { type: 'button', class: 'dpc-btn', text: 'Vote to bring back' });
      back.addEventListener('click', () => {
        form.hidden = !form.hidden;
        if (!form.hidden && !form.childNodes.length) form.append(burExclusionForm({ user, kind: 'restore', tag: e.tag, onSent: () => { back.disabled = true; } }));
      });
      // 2.3.0: a tag the admin took out needs a bigger vote to come back (older servers do not say: nothing is added then)
      const rule = Number.isFinite(e.restore_need) && Number.isFinite(e.restore_days) ? ` · to bring it back: a score of ${e.restore_need} within ${e.restore_days} days` : '';
      return el('div', { class: 'dpc-bur-item' }, el('div', { class: 'dpc-bur-row' }, burSide(e.icon, e.name || e.tag, e.category === 'advanced' ? '' : e.tag), el('span', { class: 'dpc-hint', text: `${TAG_CATEGORY_NAMES[e.category] || e.category || ''}${e.reason ? ' · ' + e.reason : ''}${rule}` }), back), form);
    });
    box.replaceChildren(
      el('p', { class: 'dpc-hint', text: `Tags with "commentary" in the name are never badges. Other tags can be voted out (a very common tag is no achievement). A request needs a score of at least ${minScore} (upvotes minus downvotes) and mostly upvotes after ${TagRules.days((d.votes && d.votes.exclude_days) || TagRules.votes.exclude_days)}; the same goes for bringing back a tag that the people voted out.${ad ? ` A tag that the admin took out is harder to bring back: a score of at least ${ad.need} within ${ad.days} days.` : ''}` }),
      el('div', { class: 'dpc-field' }, el('label', { text: 'Take a tag out of the badges' }), el('div', { class: 'dpc-actions' }, tagInput, catSelect, startBtn), holder),
      el('h3', { class: 'dpc-bur-h', text: `Tags that are out (${list.length})` }),
      ...Paging.of(list.length ? list : [el('p', { class: 'dpc-hint', text: 'No tag was voted out yet.' })], 'dpc-bur-list')
    );
  }

  // The three vote icons of the Badge Requests window (2.3.0), in place of the words Upvote / Meh / Downvote.
  const BUR_ICONS = {
    up: 'https://cdn.donmai.us/original/c3/84/c384cfd77458cd5a170450b6749a13e7.png',
    meh: 'https://cdn.donmai.us/original/e2/46/e2460cc4e1d939144601aecda14d1534.png',
    down: 'https://cdn.donmai.us/original/92/91/9291d9d7f44ce72009c0825de3ea547d.png',
  };
  const BUR_VOTE_WORDS = { up: 'Upvote', meh: 'Meh', down: 'Downvote' };

  /** A vote icon; when the picture cannot be loaded the word takes its place, so the button never ends up empty. */
  function burVoteIcon(key) {
    const img = el('img', { class: 'dpc-vote-img', src: BUR_ICONS[key], alt: '', referrerpolicy: 'no-referrer', decoding: 'async' });
    img.addEventListener('error', () => img.replaceWith(el('span', { class: 'dpc-vote-word', text: BUR_VOTE_WORDS[key] })));
    return img;
  }

  /** "Who voted" (2.3.0): a small window on top of the Badge Requests window with the names of the people who voted up, meh and down on one request. */
  async function burVoters(q, title = `Who voted on ${q.query || q.tag}`, url = `/api/bur/${Number(q.id)}/voters`) {
    const body = Modal.popup(title, el('p', { class: 'dpc-hint', text: 'Loading...' }));
    const res = await server('GET', url);
    const d = res && res.data;
    if (!d || !d.ok) return body.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) }));
    const section = (key) => {
      const list = Array.isArray(d[key]) ? d[key] : [];
      const people = list.map((v) => el('li', {}, el('a', { class: 'user dpc-ulink', 'data-user-id': String(Number(v.id)), href: `/users/${Number(v.id)}`, target: '_blank', rel: 'noopener', text: v.name || `user #${v.id}` })));
      return el('div', { class: 'dpc-voters-sec' }, el('h3', { class: 'dpc-bur-h dpc-voters-h' }, burVoteIcon(key), el('span', { text: ` ${BUR_VOTE_WORDS[key]} (${list.length})` })), ...(people.length ? Paging.of(people, 'dpc-voters-list', 'ul') : [el('p', { class: 'dpc-hint', text: 'Nobody.' })]));
    };
    const total = ['up', 'meh', 'down'].reduce((n, k) => n + (Array.isArray(d[k]) ? d[k].length : 0), 0);
    body.replaceChildren(...[
      el('p', { class: 'dpc-hint', text: 'The newest votes come first. A person who changed their vote is listed under the vote they have now.' }),
      section('up'),
      section('meh'),
      section('down'),
      total >= 1000 ? el('p', { class: 'dpc-hint', text: 'Only the newest 1,000 votes are listed.' }) : null,
      d.names_pending ? el('p', { class: 'dpc-hint', text: 'Some names are not known yet and show as "user #number". The bot looks them up within a few minutes; open this list again later.' }) : null,
    ].filter(Boolean));
    Levels.paintIn(body).catch(() => {});
  }

  async function burUpdates(box, user) {
    box.replaceChildren(el('p', { class: 'dpc-hint', text: 'Loading the requests...' }));
    await TagRules.load(); // the rules of the "make it a badge" votes (kept for a few hours, so this is quick)
    let res = await TagBadges.ask(user, '/api/bur/list', { badges: true });
    let canVote = true;
    let notice = null;
    if (!(res.data && res.data.ok) && burPasskeyProblem(res)) {
      canVote = false;
      notice = el('p', { class: 'dpc-status dpc-warn', text: `${BUR_UNLOCK_TEXT} Until then you can only look.` });
      res = await server('GET', '/api/bur?badges=1');
    }
    if (!res.data || !res.data.ok) return box.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) }));
    const requests = res.data.requests || [];
    const fmt = (n) => Number(n).toLocaleString('en-US');
    const badgeRules = TagRules.badge; // null: an older server that does not know the vote
    const updates = requests.filter((q) => q.kind !== 'badge');
    const asks = requests.filter((q) => q.kind === 'badge');
    if (!requests.length && !badgeRules && !res.data.older) return box.replaceChildren(...[notice, el('p', { class: 'dpc-hint', text: 'No update requests right now. Ask for a change in the View tab, or take a tag out of the badges in the Excluded tags tab.' })].filter(Boolean));

    const card = (q) => {
      const node = el('div', { class: `dpc-bur-card dpc-bur-${q.status}` });
      const msg = el('div', { class: 'dpc-status' });
      const draw = () => {
        const open = q.status === 'open';
        const stateText = open ? `Voting open, ${burTimeLeft(q.ends_at)}` : burStatusText(q);
        const asking = q.kind === 'badge';
        const vote = q.kind === 'exclude' || q.kind === 'restore' || asking;
        const bar = el('div', { class: 'dpc-bur-votes' });
        for (const key of ['up', 'meh', 'down']) {
          const n = key === 'up' ? q.ups : key === 'meh' ? q.meh : q.downs;
          const word = BUR_VOTE_WORDS[key];
          if (!open || !canVote) { bar.append(el('span', { class: 'dpc-bur-count', title: word, 'aria-label': `${word} ${n}` }, burVoteIcon(key), el('span', { text: String(n) }))); continue; }
          const b = el('button', { type: 'button', class: `dpc-btn dpc-vote-icon dpc-vote-${key}${q.my_vote === key ? ' dpc-on' : ''}`, title: word, 'aria-label': `${word} (${n})`, 'aria-pressed': q.my_vote === key ? 'true' : 'false' }, burVoteIcon(key), el('span', { text: String(n) }));
          b.addEventListener('click', async () => {
            bar.querySelectorAll('button').forEach((x) => { x.disabled = true; });
            const r = await TagBadges.ask(user, '/api/bur/vote', { request_id: q.id, vote: key });
            if (r.data && r.data.ok) Object.assign(q, r.data.request);
            else if (burPasskeyProblem(r)) { canVote = false; setStatus(msg, BUR_UNLOCK_TEXT, 'warn'); } else setStatus(msg, errMsg(r), 'bad');
            draw();
          });
          bar.append(b);
        }
        bar.append(el('button', { type: 'button', class: 'dpc-btn dpc-bur-voters', text: 'Who voted', title: 'The names of the people who voted', onclick: () => burVoters(q) }));
        // only real parts go in: an empty one must not be appended (appending null writes the word "null" on the card)
        node.replaceChildren(...[
          el('div', { class: 'dpc-bur-head' }, el('strong', { text: q.query || q.tag }), el('span', { class: 'dpc-hint', text: ` ${TAG_CATEGORY_NAMES[q.category] || q.category || ''}` }), el('span', { class: 'dpc-bur-state', text: stateText })),
          asking
            ? el('div', { class: 'dpc-bur-change' }, el('strong', { text: 'Make this tag a badge' }), Number.isFinite(q.total) ? el('span', { class: 'dpc-hint', text: `The tag has ${fmt(q.total)} posts.` }) : null)
            : vote
              ? el('div', { class: 'dpc-bur-change' }, burSide(q.old_icon, q.old_name || q.query || q.tag, q.old_name ? q.query || q.tag : ''), el('span', { class: 'dpc-bur-arrow', text: '→' }), el('strong', { text: q.kind === 'exclude' ? 'Take the tag out of the badges' : 'Bring the tag back as a badge' }))
              : q.new_name === q.old_name && q.new_icon === q.old_icon
                ? el('div', { class: 'dpc-bur-change' }, burSide(q.old_icon, q.old_name), el('span', { class: 'dpc-hint', text: 'Only the flavor text changes' }))
                : el('div', { class: 'dpc-bur-change' }, burSide(q.old_icon, q.old_name), el('span', { class: 'dpc-bur-arrow', 'aria-label': 'becomes', text: '→' }), burSide(q.new_icon, q.new_name)),
          !vote && typeof q.new_flavor === 'string' && q.new_flavor !== (q.old_flavor || '') ? el('div', { class: 'dpc-hint dpc-flavor-change' }, `Flavor text: ${q.old_flavor ? '"' + q.old_flavor + '"' : '(none)'} → ${q.new_flavor ? '"' + q.new_flavor + '"' : '(none)'}`) : null,
          vote && q.reason ? el('div', { class: 'dpc-hint', text: `Reason: ${q.reason}` }) : null,
          vote ? el('div', { class: 'dpc-hint', text: `Needs a score of at least ${q.min_score ?? TagRules.minScore} (upvotes minus downvotes) and mostly upvotes.` }) : null,
          el('div', { class: 'dpc-hint' }, 'Asked by ', nameLink(q.requested_by, q.requested_by_name)),
          bar,
          !q.my_vote && open && canVote ? el('div', { class: 'dpc-hint', text: 'You have not voted yet.' }) : null,
          msg,
        ].filter(Boolean));
      };
      draw();
      return node;
    };

    const cardOf = Paging.once(card);
    const paged = (items) => {
      if (!items.length) return [];
      const list = Paging.list('dpc-bur-cards', (page) => page.map(cardOf));
      list.set(items);
      return [list.box, list.node];
    };
    const parts = (list, none, doneTitle) => {
      const live = list.filter((q) => q.status === 'open' || q.status === 'tie');
      const done = list.filter((q) => q.status !== 'open' && q.status !== 'tie');
      return [
        live.length ? null : el('p', { class: 'dpc-hint', text: none }),
        ...paged(live),
        done.length ? el('h3', { class: 'dpc-bur-h', text: doneTitle }) : null,
        ...paged(done),
      ];
    };

    // "Request to be made a badge" (2.3.0): below the update requests. A general or meta tag with 20,000 or more posts waits for the admin before the bot counts it;
    // everybody can ask here for it to be made a badge (usually a score of 3, or 10 for a tag of 100,000 posts or more, within 7 days; the owner sets these).
    let askSection = [];
    if (badgeRules) {
      const tagInput = el('input', { type: 'text', placeholder: `a ${badgeRules.categories.join(' or ')} tag, for example touhou`, spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Tag to make a badge' });
      const catSelect = el('select', { class: 'dpc-select', 'aria-label': 'Category of the tag' }, badgeRules.categories.map((c) => el('option', { value: c, text: TAG_CATEGORY_NAMES[c] || c })));
      const holder = el('div', {});
      const startBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Next' });
      startBtn.addEventListener('click', () => {
        const tag = TagBadges.clean(tagInput.value);
        holder.replaceChildren();
        startBtn.disabled = false;
        if (!tag) return holder.append(el('div', { class: 'dpc-status dpc-warn', text: 'Type the tag first.' }));
        if (TagRules.isBlocked(tag)) return holder.append(el('div', { class: 'dpc-status dpc-warn', text: 'Tags with "commentary" in the name can never be badges.' }));
        holder.append(burExclusionForm({
          user, kind: 'badge', tag, category: catSelect.value,
          onSent: () => { startBtn.disabled = true; holder.append(el('button', { type: 'button', class: 'dpc-reveal', text: 'Show the vote', onclick: () => burUpdates(box, user) })); },
        }));
      });
      askSection = [
        el('h3', { class: 'dpc-bur-h', text: `Requests to be made a badge (${asks.filter((q) => q.status === 'open' || q.status === 'tie').length})` }),
        el('p', { class: 'dpc-hint', text: `${badgeRules.categories.map((c) => TAG_CATEGORY_NAMES[c] || c).join(' and ')} tags with ${fmt(badgeRules.freeBelow)} posts or more are not counted for badges until the admin approves them. If you think such a tag deserves a badge, ask here and everybody votes for ${badgeRules.days} days: a tag of ${fmt(badgeRules.freeBelow)} to ${fmt(badgeRules.highFrom - 1)} posts needs a score of ${badgeRules.mid}, a tag of ${fmt(badgeRules.highFrom)} posts or more a score of ${badgeRules.high} (upvotes minus downvotes), and mostly upvotes. If the vote wins, the bot starts counting the tag.` }),
        el('div', { class: 'dpc-field' }, el('div', { class: 'dpc-actions' }, tagInput, catSelect, startBtn), holder),
        ...parts(asks, 'No vote of this kind is open right now.', 'Decided in the last 7 days'),
      ];
    }

    // Older history: fetched only when asked for, a page at a time (a server older than 2.4.0 does not say how many there are).
    let history = [];
    if (res.data.older > 0) {
      const list = el('div', { class: 'dpc-bur-old' });
      const more = el('button', { type: 'button', class: 'dpc-btn dpc-bur-older', text: `Show older history (${fmt(res.data.older)})` });
      const note = el('div', { class: 'dpc-status' });
      const older = res.data.older;
      const load = async (n) => {
        const per = Paging.per();
        const from = (n - 1) * per;
        more.disabled = true;
        setStatus(note, 'Loading...');
        let page = await TagBadges.ask(user, '/api/bur/list', { badges: true, older: from, per });
        if (!page.data || !page.data.ok) page = await server('GET', `/api/bur?badges=1&older=${from}&per=${per}`);
        more.disabled = false;
        if (!page.data || !page.data.ok) return setStatus(note, errMsg(page), 'bad');
        setStatus(note, '');
        more.style.display = 'none';
        list.replaceChildren(el('h3', { class: 'dpc-bur-h', text: 'Older history' }), ...page.data.requests.map(cardOf));
        bar.draw({ page: n, pages: Math.max(page.data.more ? n + 1 : n, Math.ceil(older / per)), total: older });
        if (n > 1) Paging.toTop(list);
      };
      const bar = Paging.bar(load);
      more.addEventListener('click', () => load(1));
      history = [list, bar.node, more, note];
    }

    box.replaceChildren(...[
      notice,
      ...parts(updates, updates.length ? 'No vote is open right now.' : 'No update requests right now. Ask for a change in the View tab, or take a tag out of the badges in the Excluded tags tab.', 'Decided in the last 7 days'),
      ...askSection,
      ...history,
    ].filter(Boolean));
  }

  /**
   * "Badge progress" (2.2.0): a window with what the scan bot saw of a verified person during its last scan: for every tag the posts they
   * uploaded against what its badge needs, their share of the tag, their place among the uploaders and what the people ahead have made.
   * Anybody can open it (it is public), from the button under the badges of a profile.
   */
  const Progress = {

    async open(userId, name) {
      const fmt = (n) => Number(n).toLocaleString('en-US');
      const body = Modal.open(`Badge progress of ${name || 'user #' + userId}`, el('p', { class: 'dpc-hint', text: 'Loading...' }));
      const res = await server('GET', `/api/tag-progress/${userId}`);
      const d = res && res.data;
      if (!d || !d.ok) return body.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) }));
      await TagRules.load(); // the owner's percentages (kept for a few hours, so this is quick)
      if (!d.rows.length) {
        return body.replaceChildren(el('p', { class: 'dpc-hint', text: `Nothing is saved yet. The scan bot writes this for people who registered with the script, the first time it scans them (right after they register, then again every few weeks). ${name || 'This person'} may simply not have been scanned yet.` }));
      }
      const parts = [el('p', { class: 'dpc-hint', text: `Read by the scan bot on ${when(d.scanned_at)}. For every tag: the posts uploaded, what a badge of the tag needs, the share of the tag, the rank among its uploaders, and the people ahead. A badge needs the top ${TagRules.ranks.pct5}% of the uploaders of the tag (the top ${TagRules.ranks.pct4}%, top 10, top 3 and top 1 are stronger); more than ${d.honorary_percent}% of a tag earns an honorary badge. Numbers can be a few days old.` })];
      const rowOf = Paging.once((r) => this.row(r, name, fmt));
      const list = Paging.list('dpc-prog-list', (rows) => {
        let cat = null;
        return rows.flatMap((r) => {
          if (r.category === cat) return [rowOf(r)];
          cat = r.category;
          return [el('h3', { class: 'dpc-bt', text: `${TAG_CATEGORY_NAMES[cat]} tags` }), rowOf(r)];
        });
      });
      body.replaceChildren(...parts, list.box, list.node);
      list.set(TAG_CATEGORY_ORDER.flatMap((cat) => d.rows.filter((r) => r.category === cat)));
    },

    row(r, name, fmt) {
      const need = Number.isFinite(r.need) ? r.need : null;
      const frac = need ? Math.max(0, Math.min(1, r.count / need)) : 0;
      const tierWord = r.tier ? TagBadges.tierName(r.tier) : '';
      const result = [tierWord ? `${tierWord} uploader` : '', r.honorary && r.tier !== 'honorary' ? 'and honorary' : '', r.held ? `badge "${r.name || r.tag}"` : r.tier ? 'qualifies' : ''].filter(Boolean).join(' · ');
      const lines = [];
      lines.push(el('div', { class: 'dpc-hint', text: need ? `${fmt(r.count)} of the ${fmt(need)} posts a badge of this tag needs${r.count >= need ? ' (reached)' : ''}` : `${fmt(r.count)} posts; the size of the tag is not known, so what a badge needs is not either` }));
      const share = TagBadges.contribution(r);
      if (share) lines.push(el('div', { class: 'dpc-hint', text: `${share} (${fmt(r.count)} of ${fmt(r.total)})` }));
      if (r.rank) {
        const up = r.uploaders ? ` out of ${fmt(r.uploaders)}+ uploaders` : '';
        let ask = '';
        if (r.uploaders && !['top1', 'top3', 'top10'].includes(r.tier)) {
          const { pct4, pct5 } = TagRules.ranks;
          const last = (pct) => fmt(Math.max(1, Math.floor((r.uploaders * Math.round(pct * 10)) / 1000)));
          ask = ` The top ${pct5}% is rank ${last(pct5)} or better, the top ${pct4}% rank ${last(pct4)} or better (with at least this many uploaders).`;
        }
        lines.push(el('div', { class: 'dpc-hint', text: `Ranked ${fmt(r.rank)}${up}.${ask}` }));
      } else if (need && r.count >= need) lines.push(el('div', { class: 'dpc-hint', text: 'The rank among the uploaders was not found in the report (below the ranks Danbooru lists).' }));
      const lead = r.leaders || {};
      const ahead = [[10, 'Top 10'], [3, 'Top 3'], [1, 'Top 1']].filter(([p]) => Number.isFinite(lead[p]) && !(r.rank && r.rank <= p)).map(([p, label]) => `${label} starts above ${fmt(lead[p])} posts`);
      if (ahead.length) lines.push(el('div', { class: 'dpc-hint', text: `The people ahead: ${ahead.join(', ')}.` }));
      if (!r.honorary && Number.isFinite(r.honorary_need) && r.total) lines.push(el('div', { class: 'dpc-hint', text: `Honorary badge: ${fmt(r.honorary_need)} posts (more than a third of the tag).` }));
      return el('div', { class: 'dpc-prog-row' },
        el('div', { class: 'dpc-prog-head' }, r.icon ? Icons.img(r.icon, { class: 'dpc-tb-icon', alt: '' }) : null,
          el('a', { href: `/posts?tags=${encodeURIComponent(`user:${nameForSearch(name || '')} ${r.tag}`)}`, text: r.tag }), result ? el('span', { class: 'dpc-prog-result', text: result }) : null),
        need ? el('div', { class: 'dpc-prog-bar', role: 'img', 'aria-label': `${Math.round(frac * 100)}% of what is needed` }, el('span', { style: { width: `${Math.round(frac * 100)}%` } })) : null,
        ...lines);
    },
  };

  /** The medals / badges block above the statistics. */
  const BadgeUI = {
    current: null,

    create({ page, data, name, relayout }) {
      const node = el('div', { class: 'dpc-badges', hidden: 'hidden' });
      const user = currentUser();
      const prof = data.profile && typeof data.profile === 'object' ? data.profile : {};
      // 2.1.0: the owner can keep the medals and / or the feedback badges off their profile (the tag badges are hidden one by one)
      const ctl = { node, page, defs: Array.isArray(data.medal_defs) ? data.medal_defs : [], badges: data.badges || null, tags: Array.isArray(data.tag_badges) ? data.tag_badges : [], progress: data.has_progress === true, own: !!user.id && user.id === page.userId, hideMedals: prof.hide_medals === true, hideFeedback: prof.hide_feedback === true, order: prof.badge_order && typeof prof.badge_order === 'object' ? prof.badge_order : {}, birthday: prof.birthday_public === true && typeof prof.birthday === 'string' ? prof.birthday : '', busy: false };
      const fit = () => { try { relayout(); } catch (e) { /* ignore */ } };
      const fetchStatus = el('div', { class: 'dpc-status' }); // the same line is put into the block every time it is drawn

      const section = (title, count, ...kids) => el('div', { class: 'dpc-bsec' }, el('h3', { class: 'dpc-bt' }, title, count ? el('span', { class: 'dpc-bn', text: ` (${count})` }) : null), ...kids);

      ctl.render = (badges) => {
        ctl.badges = badges;
        node.replaceChildren();
        // the tag badges (1.7.0) sit right below the medals; they do not depend on the medal numbers
        const parts = [];
        if ((badges || ctl.birthday) && !ctl.hideMedals) {
          const earned = BadgeOrder.apply(Medals.earned(ctl.defs, badges || {}, { birthday: ctl.birthday }), (m) => m.def.id, ctl.order.medals);
          if (earned.length) parts.push(section('Achievement medals', '', el('div', { class: 'dpc-medals' }, ...earned.map((m) => Medals.node(m, name)))));
          else if (ctl.own && badges) parts.push(section('Achievement medals', '', el('div', { class: 'dpc-hint', text: 'No medals yet.' })));
        }
        parts.push(...TagBadges.sections(ctl.tags, name, ctl.order.tags));
        // the progress window has something to show only when the scan bot saved numbers for the person (an old Worker never says so)
        if (ctl.progress && serverConfigured() && page.userId) parts.push(el('div', { class: 'dpc-actions dpc-bbar' }, el('button', { type: 'button', class: 'dpc-reveal dpc-bbtn dpc-prog-btn', text: 'Badge progress', onclick: () => Progress.open(page.userId, name) })));
        const fb = badges && !ctl.hideFeedback && Array.isArray(badges.feedback) ? BadgeOrder.apply(badges.feedback, (f) => f.id, ctl.order.feedback) : [];
        if (fb.length) parts.push(section('Feedback badges', String(fb.length), ctl.feedbackNode(fb)));
        parts.push(...ctl.fetchBar());
        if (!parts.length) { node.hidden = true; return fit(); }
        node.append(...parts);
        node.hidden = false;
        fit();
      };

      // 2.7.0: the labels of the badges quote the owner's percentages: draw them again if those turn out to have changed (asked for every few hours)
      if (ctl.tags.length) {
        const numbers = () => { TagRules.get(); return JSON.stringify([TagRules.ranks, TagRules.HONORARY_PERCENT]); };
        const before = numbers();
        TagRules.load().then(() => { if (numbers() !== before && node.isConnected) ctl.render(ctl.badges); }).catch(() => {});
      }

      /** The tag badges changed (the person's own script re-checked them): draw them again. */
      ctl.setTags = (list) => {
        ctl.tags = Array.isArray(list) ? list : [];
        ctl.render(ctl.badges);
      };

      ctl.feedbackNode = (fb) => {
        const box = el('div', { class: 'dpc-fbs' });
        let all = false;
        const draw = () => {
          box.replaceChildren();
          fb.slice(0, all ? fb.length : FEEDBACK_SHOWN).forEach((f) => box.append(ctl.giver(f)));
          if (fb.length > FEEDBACK_SHOWN) {
            const more = el('button', { type: 'button', class: 'dpc-reveal dpc-fb-more', text: all ? 'Show fewer' : `+${fb.length - FEEDBACK_SHOWN} more` });
            more.addEventListener('click', () => { all = !all; draw(); fit(); });
            box.append(more);
          }
        };
        draw();
        return box;
      };

      /** One feedback giver: their customizer profile picture (through the same blacklist / blur guard), or the default face. */
      ctl.giver = (f) => {
        const label = f.name || `user #${f.id}`;
        const tip = el('span', { class: 'dpc-tip', role: 'tooltip' }, el('strong', { text: label }), el('span', { text: 'gave positive feedback' }));
        const pic = el('span', { class: 'dpc-fb-pic' });
        const link = el('a', { class: 'dpc-fb-item', href: `/users/${f.id}`, 'aria-label': `${label} gave positive feedback` }, pic, tip);
        if (f.pfp) {
          const img = imgWithFallback(pfpCandidates(f.pfp, false, false), { alt: '' }, true);
          img.addEventListener('dpc-failed', () => { img.src = DEFAULT_FACE; });
          pic.append(img);
          // the picture is a profile picture somebody chose: it goes through the blacklist / rating guard like every other picture
          Guard.protect(pic, f.pfp_src ? () => pictureCtx(f.pfp_src, f.pfp) : null, { show: img.dpcShow, hide: img.dpcHide });
        } else {
          pic.append(el('img', { src: DEFAULT_FACE, alt: '', referrerpolicy: 'no-referrer', decoding: 'async' }));
        }
        const hat = f.bday ? Birthday.hat(f.bday, true, true) : null; // the party hat (2.2.0)
        if (hat) link.append(hat);
        attachTip(link, tip);
        return link;
      };

      /**
       * On somebody else's profile (2.1.0): what is known about their medals and the buttons to read them from Danbooru, for anybody who runs the
       * script. Medals are read by themselves when a profile has none (see autoFetch), the tag badges are read when a button is pressed.
       */
      ctl.fetchBar = () => {
        if (ctl.own) return [];
        const b = ctl.badges;
        const medalsShown = !(ctl.hideMedals && ctl.hideFeedback);
        const temp = !!b && b.kind === 'temp';
        const can = !!user.id && serverConfigured();
        const who = name || 'This person';
        const noScript = data.empty === true || data.temp === true; // somebody who does not use the script
        const medalBtn = el('button', { type: 'button', class: 'dpc-reveal dpc-bbtn', text: b ? 'Fetch again' : 'Fetch medals' });
        medalBtn.addEventListener('click', () => ctl.scan(false));
        const tagBtn = el('button', { type: 'button', class: 'dpc-reveal dpc-bbtn', text: 'Scan tag badges' });
        tagBtn.addEventListener('click', () => ctl.openTags());
        if (ctl.busy) { medalBtn.disabled = true; tagBtn.disabled = true; }
        const out = [];
        if (temp && medalsShown) {
          const note = el('div', { class: 'dpc-bnote' }, noScript
            ? `Temporary badges, read from Danbooru on ${when(b.updated_at)}. ${b.user_name || 'This person'} does not use the script (yet). `
            : `Temporary badges, read from Danbooru on ${when(b.updated_at)}. They are replaced by ${b.user_name || who}'s own numbers once they open their own profile. `);
          if (can) note.append(medalBtn);
          out.push(note);
          if (can) out.push(el('div', { class: 'dpc-actions dpc-bbar' }, tagBtn));
        } else if (can && !b && medalsShown) {
          out.push(el('div', { class: 'dpc-bsec' }, el('h3', { class: 'dpc-bt', text: 'Medals and badges' }),
            el('div', { class: 'dpc-hint', text: noScript ? 'This person does not use the script. Read their medals and feedback badges from Danbooru:' : `No medals yet: they show up when ${who} opens their own profile. You can read them from Danbooru now:` }),
            el('div', { class: 'dpc-actions' }, medalBtn, tagBtn)));
        } else if (can) out.push(el('div', { class: 'dpc-actions dpc-bbar' }, tagBtn));
        if (out.length) out.push(fetchStatus);
        return out;
      };

      /** Reads this person's medals from Danbooru and sends them to the server. `auto`: nobody pressed a button, so failures stay quiet. */
      ctl.scan = async (auto) => {
        if (ctl.busy) return;
        ctl.busy = true;
        $$('.dpc-bbtn', node).forEach((x) => { x.disabled = true; });
        const say = (text, kind) => setStatus(fetchStatus, text, kind);
        say(auto ? 'Reading the medals from Danbooru...' : '');
        const out = await BadgeData.fetchFor({ id: page.userId, name }, ctl.defs, (text) => say(text));
        ctl.busy = false;
        if (out.state === 'ok' || out.state === 'recent') {
          say('');
          return ctl.render(out.badges);
        }
        $$('.dpc-bbtn', node).forEach((x) => { x.disabled = false; });
        say(auto ? '' : out.message, out.state === 'error' ? 'bad' : 'warn');
      };

      /**
       * Medals are read by themselves, for people who have none yet or whose temporary ones are old (a day): the script's user has a passkey
       * saved, the person did not hide medals and feedback, and one try per person is made every 30 minutes.
       */
      ctl.autoFetch = () => {
        if (ctl.own || !user.id || !serverConfigured() || !Passkeys.get(user.id)) return false;
        if (ctl.hideMedals && ctl.hideFeedback) return false;
        const b = ctl.badges;
        const t = Math.floor(Date.now() / 1000);
        if (b && (b.kind !== 'temp' || t - (b.updated_at || 0) < BADGE_TEMP_REFRESH_SECONDS)) return false;
        if (BadgeUI.autoBusy) return false;
        const tries = Store.get('badgeScans', {}) || {};
        if (t - (Number(tries[page.userId]) || 0) < BADGE_RETRY_SECONDS) return false;
        for (const k of Object.keys(tries)) if (t - (Number(tries[k]) || 0) > BADGE_TEMP_REFRESH_SECONDS) delete tries[k];
        tries[page.userId] = t;
        Store.set('badgeScans', tries);
        BadgeUI.autoBusy = true;
        ctl.scan(true).then(() => { BadgeUI.autoBusy = false; }, () => { BadgeUI.autoBusy = false; });
        return true;
      };

      /** The "Scan tag badges" window: reads this person's uploads and adds the badges they qualify for. */
      ctl.openTags = async () => {
        const body = Modal.open(`Tag badges of ${name}`, el('p', { class: 'dpc-hint', text: 'Loading...' }));
        if (!user.id) return body.replaceChildren(el('p', { text: 'Log in to Danbooru first.' }));
        if (!serverConfigured()) return body.replaceChildren(el('p', { text: 'CONFIG.SERVER in the script is not set yet.' }));
        if (!Passkeys.get(user.id)) {
          const st = await loadStatus();
          if (!(st && st.verification === 'off')) return body.replaceChildren(el('p', { class: 'dpc-status dpc-warn', text: 'Open "Customize Profile" and unlock it with your passkey first, then come back.' }));
        }
        const locked = (message) => { Passkeys.del(user.id); body.replaceChildren(el('p', { class: 'dpc-status dpc-warn', text: `${message} Open "Customize Profile" to unlock it, then come back.` })); };
        body.replaceChildren(tagBadgeEditor(user, undefined, { tag_badges: ctl.tags }, locked, { id: page.userId, name }, (list) => ctl.setTags(list.filter((x) => !x.hidden))));
      };

      ctl.render(ctl.badges);
      BadgeUI.current = ctl;
      return ctl;
    },
  };

  const AssetPage = {
    id() {
      const m = /^\/media_assets\/(\d{1,12})\/?$/.exec(location.pathname);
      return m ? Number(m[1]) : null;
    },

    init() {
      const id = this.id();
      if (!id || $('#dpc-asset-bar') || !serverConfigured()) return;
      injectStyles();
      const status = el('span', { class: 'dpc-asset-status' });
      const show = () => {
        const rec = Assets.get(id);
        status.textContent = rec ? `Tagged: ${RATING_NAMES[rec.rating]}, ${tagWords(rec.tags).length} tags${rec.locked ? ' (locked)' : ''}` : 'Not tagged yet, so it cannot be used on a profile.';
      };
      const tagBtn = el('button', { type: 'button', class: 'dpc-btn', text: '🏷 Tag asset', title: 'Give this asset tags and a rating', onclick: () => this.openTagger(id, show) });
      const histBtn = el('button', { type: 'button', class: 'dpc-btn', text: '🕘 History', title: 'Every change made to its tags and rating', onclick: () => this.openHistory(id) });
      const bar = el('div', { id: 'dpc-asset-bar' }, status, tagBtn, histBtn);
      const host = $('#c-media-assets #a-show') || $('#a-show') || $('#content') || $('#c-media-assets') || $('#page') || document.body;
      host.prepend(bar);
      status.textContent = 'Checking tags...';
      Assets.fetch([id]).then(show, show);
    },

    /** The passkey part: needed while verification is on and no passkey is saved on this browser. */
    async openTagger(id, onSaved) {
      const user = currentUser();
      const body = Modal.open(`Tag asset #${id}`, el('p', { class: 'dpc-hint', text: 'Loading...' }));
      if (!user.id) return body.replaceChildren(el('p', { text: 'Log in to Danbooru first. Your name is kept in the history of the tags.' }));
      Assets.map.delete(id); // always the newest version
      const [info, status] = await Promise.all([loadMediaInfo('asset', id), loadStatus(), Assets.fetch([id])]);
      if (!info || !info.md5) return body.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: 'Danbooru did not show this asset to you, so it cannot be tagged.' }));
      let record = Assets.get(id);

      const radios = Object.keys(RATING_NAMES).map((r) => {
        const input = el('input', { type: 'radio', name: 'dpc-rating', value: r });
        return { r, input, node: el('label', { class: 'dpc-radio' }, input, el('b', { text: RATING_NAMES[r] }), el('div', { class: 'dpc-hint', text: RATING_HINTS[r] })) };
      });
      const tags = el('textarea', { spellcheck: 'false', placeholder: '1girl solo long_hair smile ...' });
      const count = el('div', { class: 'dpc-hint' });
      const suggest = el('div', { class: 'dpc-suggest' });
      const meta = el('div', { class: 'dpc-hint' });
      const statusBox = el('div', { class: 'dpc-status' });
      const keyInput = el('input', { type: 'text', placeholder: 'xxxxx-xxxxx-xxxxx-xxxxx', autocomplete: 'off', spellcheck: 'false' });
      const remember = el('input', { type: 'checkbox', checked: Store.get('rememberMe', true) !== false });
      const needKey = !Passkeys.get(user.id) && !(status && status.verification === 'off');
      const saveBtn = el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: 'Save' });

      const fill = () => {
        radios.forEach((x) => { x.input.checked = !!record && record.rating === x.r; });
        tags.value = record ? tagWords(record.tags).join(' ') : '';
        if (record) {
          meta.replaceChildren(`Version ${record.version}`);
          if (record.updated_by_name) meta.append(', last changed by ', nameLink(record.updated_by, record.updated_by_name));
          meta.append(`${record.updated_at ? ` on ${when(record.updated_at)}` : ''}.${record.locked ? ' The site admin locked it.' : ''}`);
        } else meta.textContent = 'Nobody has tagged this asset yet.';
        saveBtn.disabled = !!(record && record.locked);
        tags.disabled = !!(record && record.locked);
        updateCount();
      };
      const updateCount = () => { count.textContent = `${tagWords(tags.value).length} tags`; };

      let timer = null;
      tags.addEventListener('input', () => {
        updateCount();
        clearTimeout(timer);
        timer = setTimeout(async () => {
          const word = (/(\S+)$/.exec(tags.value.slice(0, tags.selectionStart || tags.value.length)) || [])[1];
          if (!word || word.length < 2) return suggest.replaceChildren();
          const list = await tagSuggestions(word);
          suggest.replaceChildren(
            ...list.map((t) =>
              el('button', {
                type: 'button',
                class: 'dpc-btn',
                text: t.name,
                title: t.count ? `${t.count} posts` : '',
                onclick: () => {
                  const upto = tags.value.slice(0, tags.selectionStart || tags.value.length);
                  const rest = tags.value.slice(upto.length);
                  tags.value = upto.replace(/\S+$/, '') + t.name + ' ' + rest.replace(/^\S*/, '').replace(/^\s*/, '');
                  suggest.replaceChildren();
                  tags.focus();
                  updateCount();
                },
              })
            )
          );
        }, 250);
      });

      saveBtn.addEventListener('click', async () => {
        const rating = (radios.find((x) => x.input.checked) || {}).r;
        if (!rating) return setStatus(statusBox, 'Choose a rating first.', 'warn');
        if (!tagWords(tags.value).length) return setStatus(statusBox, 'Add at least one tag.', 'warn');
        const key = Passkeys.get(user.id) || keyInput.value.trim();
        if (needKey && !key) return setStatus(statusBox, 'Enter your passkey first (it is the same one you use in "Customize Profile").', 'warn');
        saveBtn.disabled = true;
        setStatus(statusBox, 'Saving...');
        const res = await server('POST', '/api/asset', {
          user_id: user.id,
          user_name: user.name || undefined,
          passkey: key || undefined,
          asset_id: id,
          md5: info.md5,
          rating,
          tags: tagWords(tags.value).join(' '),
          expected_version: record ? record.version : undefined,
        });
        saveBtn.disabled = false;
        if (res.data && res.data.ok) {
          if (needKey && key && !Passkeys.get(user.id)) {
            Store.set('rememberMe', remember.checked);
            if (remember.checked) Passkeys.set(user.id, key);
          }
          record = res.data.asset;
          Assets.seed({ [id]: record });
          fill();
          setStatus(statusBox, res.data.changed ? `Saved. Version ${record.version}.` : 'Nothing changed.', 'ok');
          onSaved();
        } else if (res.data && res.data.error === 'changed' && res.data.asset) {
          record = res.data.asset;
          Assets.seed({ [id]: record });
          fill();
          setStatus(statusBox, 'Somebody changed this asset while you were editing. The newest version is shown, so look it over and save again.', 'warn');
        } else if (res.data && (res.data.error === 'bad_passkey' || res.data.error === 'passkey_required')) {
          Passkeys.del(user.id);
          setStatus(statusBox, 'That passkey is not valid. Enter it again.', 'bad');
        } else setStatus(statusBox, errMsg(res), 'bad');
      });

      fill();
      body.replaceChildren(
        info.still ? el('img', { class: 'dpc-asset-thumb', src: info.still, alt: `asset #${id}`, referrerpolicy: 'no-referrer' }) : '',
        el('p', { class: 'dpc-hint', text: 'Give this asset a rating and tags, like a post. Everybody running the script can see and correct them (all changes are kept in the history). A tagged asset can be used as a profile picture, banner, music or bio embed, and other people\'s blacklists and rating blur apply to it.' }),
        el('div', { class: 'dpc-field' }, el('label', { text: 'Rating' }), el('div', { class: 'dpc-rating-grid' }, radios.map((x) => x.node))),
        el('div', { class: 'dpc-field' }, el('label', { text: 'Tags' }), tags, count, suggest, el('div', { class: 'dpc-hint', text: 'Danbooru tag names separated by spaces (lowercase, with underscores), for example: 1girl solo long_hair. The tags people blacklist matter most (nude, male_focus, characters, series...). Do not put - or ~ in front.' })),
        meta,
        needKey
          ? el('div', { class: 'dpc-field', style: { marginTop: '12px' } }, el('label', { text: 'Your passkey' }), keyInput, el('label', { class: 'dpc-radio' }, remember, 'Remember me on this browser'))
          : '',
        el('div', { class: 'dpc-actions' }, saveBtn, el('button', { type: 'button', class: 'dpc-btn', text: '🕘 History', onclick: () => this.openHistory(id) })),
        statusBox
      );
    },

    async openHistory(id) {
      const body = Modal.open(`History of asset #${id}`, el('p', { class: 'dpc-hint', text: 'Loading...' }));
      const list = el('div', {});
      const head = el('p', { class: 'dpc-hint' });

      const diff = (before, after) => {
        const b = new Set(tagWords(before));
        const a = new Set(tagWords(after));
        const out = [];
        for (const t of a) if (!b.has(t)) out.push(el('span', { class: 'dpc-tag-add', text: '+' + t }), ' ');
        for (const t of b) if (!a.has(t)) out.push(el('span', { class: 'dpc-tag-del', text: t }), ' ');
        return out;
      };

      const draw = (h) => {
        const who = h.user_id ? el('a', { class: 'user dpc-ulink', 'data-user-id': String(h.user_id), href: `/users/${h.user_id}`, target: '_blank', rel: 'noopener', text: h.user_name || `user #${h.user_id}` }) : h.user_name || 'someone';
        const created = h.before_rating === null || h.before_rating === undefined;
        const lines = [];
        if (created) {
          lines.push(el('div', { text: `Rating: ${RATING_NAMES[h.after_rating] || h.after_rating}` }));
          lines.push(el('div', { class: 'dpc-hist-tags' }, ...tagWords(h.after_tags).flatMap((t) => [el('span', { class: 'dpc-tag-add', text: '+' + t }), ' '])));
        } else {
          if (h.before_rating !== h.after_rating) lines.push(el('div', { text: `Rating: ${RATING_NAMES[h.before_rating] || h.before_rating} → ${RATING_NAMES[h.after_rating] || h.after_rating}` }));
          const d = diff(h.before_tags, h.after_tags);
          if (d.length) lines.push(el('div', { class: 'dpc-hist-tags' }, ...d));
          if (!lines.length) lines.push(el('div', { class: 'dpc-hint', text: 'No change to tags or rating.' }));
        }
        return el('div', { class: 'dpc-hist' }, el('div', { class: 'dpc-hist-head' }, `Version ${h.version} · ${h.action || 'edit'} · `, who, ` · ${when(h.created_at)}`), ...lines);
      };

      const load = async (n) => {
        const per = Paging.per();
        const res = await server('GET', `/api/asset/${id}/history?offset=${(n - 1) * per}&per=${per}`);
        if (res.status === 404) {
          body.replaceChildren(el('p', { text: 'Nobody has tagged this asset yet, so there is no history.' }));
          return false;
        }
        if (!(res.data && res.data.ok)) {
          body.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) }));
          return false;
        }
        const rec = res.data.asset;
        head.textContent = `Now: ${RATING_NAMES[rec.rating]} · ${tagWords(rec.tags).length} tags · version ${rec.version}${rec.locked ? ' · locked by the site admin' : ''}`;
        list.replaceChildren(...res.data.history.map(draw));
        Levels.paintIn(list).catch(() => {});
        const total = Number(res.data.total); // (a server older than 2.5.0 does not say how long the history is)
        bar.draw({ page: n, pages: Number.isFinite(total) ? Math.max(1, Math.ceil(total / per)) : n + (res.data.history.length >= 50 ? 1 : 0), total: total || 0 });
        if (n > 1) Paging.toTop(list);
        return true;
      };
      const bar = Paging.bar(load);
      if (await load(1)) body.replaceChildren(head, list, bar.node);
    },
  };

  // =====================================================================
  // NAME STYLES (1.9.0)
  //   How a name looks on Danbooru, everywhere a name is a link (posts, comments, forum, history ...):
  //     Default  = Danbooru's own look (or the level gradient, when the viewer chose that in the script settings)
  //     Gradient = the level gradient (drawn from the level class of the name link)
  //     Custom   = the owner's own look, a small safe subset of CSS (the same checks as on the server, which saved it)
  //   The server only stores checked pieces ({ base, before, after }), never free CSS, and the script checks them again before drawing.
  // =====================================================================

  const NameCss = (() => {
    // The same rules as the server's (namestyle.js); the server has the last word.
    const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
    const COLOR_FN = /^(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/degturn-]{3,40}\)$/i;
    const isColor = (v) => HEX.test(String(v)) || COLOR_FN.test(String(v)) || /^[a-z]{3,20}$/i.test(String(v)) || /^var\(--[a-z0-9-]{1,40}\)$/i.test(String(v));

    /** Splits at commas that are not inside parentheses or quotes. Returns null when the brackets do not match. */
    function splitTop(text) {
      const parts = [];
      let depth = 0;
      let quote = '';
      let cur = '';
      for (const ch of String(text)) {
        if (quote) { cur += ch; if (ch === quote) quote = ''; continue; }
        if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
        if (ch === '(' || ch === '[') depth++;
        else if (ch === ')' || ch === ']') depth--;
        if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
      }
      parts.push(cur.trim());
      return depth === 0 && !quote ? parts : null;
    }

    function balanced(text) {
      let depth = 0;
      for (const ch of text) {
        if (ch === '(') depth++;
        else if (ch === ')' && --depth < 0) return false;
      }
      return depth === 0;
    }

    function isGradient(v) {
      const s = String(v);
      if (s.length > 300 || !/^(?:repeating-)?(?:linear|radial)-gradient\(.+\)$/i.test(s)) return false;
      if (!/^[a-z0-9#%.,\s()+\-/]+$/i.test(s) || /url|expression|image|var\(/i.test(s)) return false;
      return balanced(s);
    }

    function lengthIn(v, ranges) {
      const m = /^(-?\d{1,3}(?:\.\d{1,3})?)(em|px|%)$/i.exec(String(v).trim());
      if (!m) return null;
      const n = Number(m[1]);
      const unit = m[2].toLowerCase();
      const range = ranges[unit];
      if (!range || n < range[0] || n > range[1]) return null;
      return m[1] + unit;
    }

    function fontFamily(v) {
      const parts = splitTop(String(v));
      if (!parts || parts.length > 5 || String(v).length > 160) return null;
      const out = [];
      for (const p of parts) {
        const q = /^(["'])(.{1,40})\1$/.exec(p);
        const name = (q ? q[2] : p).trim();
        if (!/^[A-Za-z0-9 _-]{1,40}$/.test(name)) return null;
        out.push(/^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/i.test(name) ? name.toLowerCase() : `"${name}"`);
      }
      return out.join(', ');
    }

    const LEN = /^(?:0|-?\d{1,2}(?:\.\d{1,2})?(?:px|em))$/;
    function textShadow(v) {
      const s = String(v);
      if (s.length > 160 || !/^[a-z0-9#%.,\s()-]+$/i.test(s)) return null;
      const shadows = splitTop(s);
      if (!shadows || shadows.length > 3) return null;
      for (const sh of shadows) {
        const tokens = sh.split(/\s+(?![^(]*\))/);
        const lens = tokens.filter((t) => LEN.test(t));
        const rest = tokens.filter((t) => !LEN.test(t));
        if (lens.length < 2 || lens.length > 3 || rest.length !== 1 || !isColor(rest[0])) return null;
        if (lens.some((l) => Math.abs(parseFloat(l)) > 20)) return null;
      }
      return shadows.join(', ');
    }

    const WORD = (list) => (v) => (list.includes(String(v).toLowerCase()) ? String(v).toLowerCase() : null);
    const COLOR = (v) => (isColor(v) ? String(v).trim() : null);
    const SIZE = (v) => lengthIn(v, { em: [0.5, 1.6], px: [6, 40], '%': [50, 160] });
    const SPACING = (v) => lengthIn(v, { em: [-0.1, 0.5], px: [-1, 6] });
    const MARGIN = (v) => lengthIn(v, { em: [0, 1.5], px: [0, 16] });
    const OPACITY = (v) => (/^(?:0?\.\d{1,2}|1(?:\.0+)?)$/.test(String(v).trim()) && Number(v) >= 0.2 ? String(v).trim() : null);
    const WEIGHT = (v) => (/^(?:normal|bold|bolder|lighter|[1-9]00)$/i.test(String(v).trim()) ? String(v).trim().toLowerCase() : null);
    const DECORATION = (v) => (/^(?:none|(?:underline|overline|line-through)(?: (?:solid|dotted|dashed|wavy|double))?)$/i.test(String(v).trim()) ? String(v).trim().toLowerCase() : null);
    const DISPLAY = WORD(['inline', 'inline-block']);
    const VALIGN = WORD(['baseline', 'middle', 'sub', 'super', 'text-top', 'text-bottom', 'top', 'bottom']);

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
      const fits = (t) => inRange(t, { px: [-12, 12], em: [-0.8, 0.8] });
      const tokens = tokensOf(inside);
      const lens = tokens.filter(fits);
      const rest = tokens.filter((t) => !fits(t));
      return lens.length >= 2 && lens.length <= 3 && rest.length <= 1 && rest.every(isColor);
    }
    function filter(v) {
      const s = String(v).trim().toLowerCase();
      if (s === 'none') return s;
      const list = s.length <= 200 ? functionsOf(s) : null;
      if (!list || !list.length || list.length > 3) return null;
      for (const [name, inside] of list) if (!(name === 'drop-shadow' ? dropShadow(inside) : Object.hasOwn(FILTERS, name) && inRange(inside, FILTERS[name]))) return null;
      return s;
    }
    const pair = (words, range) => (v) => {
      const t = tokensOf(String(v).toLowerCase());
      return t.length >= 1 && t.length <= 2 && t.every((x) => words.includes(x) || inRange(x, range)) ? t.join(' ') : null;
    };
    const POSITION = pair(['left', 'center', 'right', 'top', 'bottom'], { '%': [-1000, 1000], px: [-1000, 1000], em: [-50, 50] });
    const BG_SIZE = pair(['auto', 'contain', 'cover'], { '%': [0, 1000], px: [0, 1000], em: [0, 50] });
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
    /** "name 1s linear infinite, other 0.5s" -> { value, list: [{ name, seconds, steps, rest }] } or null. */
    function animationList(v) {
      const s = String(v).trim();
      if (s.toLowerCase() === 'none') return { value: 'none', list: [] };
      const parts = s.length <= 200 ? splitTop(s) : null;
      if (!parts || parts.length > 3) return null;
      const list = [];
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
        if (!a.name || !(a.seconds >= 0.5 && a.seconds <= 60) || a.delay > 10) return null;
        const steps = /^steps\(\s*(\d+)/.exec(a.easing || '');
        const rest = [`${a.seconds}s`, a.easing, a.delay !== undefined ? `${a.delay}s` : null, a.count, a.direction, a.fill].filter(Boolean).join(' ');
        list.push({ name: a.name, seconds: a.seconds, steps: steps ? Number(steps[1]) : 1, rest });
      }
      return { value: list.map((a) => `${a.name} ${a.rest}`).join(', '), list };
    }

    // ---- pictures: a file of Danbooru's own pages, or a direct link that comes with its post / asset
    const SITE_IMAGE = /^\/(?:packs\/static|images)\/(?:[A-Za-z0-9_-]+\/){0,3}[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(?:png|svg|gif|webp|jpe?g|ico)$/;
    const CDN_IMAGE = /^https:\/\/cdn\.donmai\.us\/(?:original|sample|full|720x720|360x360|180x180)\/[0-9a-f]{2}\/[0-9a-f]{2}\/[^\s"'\\<>?#/]*[0-9a-f]{32}\.(?:jpe?g|png|gif|webp|avif)$/i;
    /** "/packs/static/x.png" (also written with the site's address in front), else ''. */
    const sitePath = (v) => {
      const s = String(v).trim().replace(/^https:\/\/(?:danbooru|safebooru|betabooru)\.donmai\.us(?=\/)/i, '');
      return SITE_IMAGE.test(s) ? s : '';
    };

    const BOX = {
      'background-color': COLOR,
      padding: LENGTHS(2, { em: [0, 0.5], px: [0, 8] }),
      border,
      'border-radius': LENGTHS(4, { em: [0, 2], px: [0, 32], '%': [0, 50] }),
    };
    const BASE = {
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
      animation: (v) => { const a = animationList(v); return a ? a.value : null; },
      transform,
      filter,
      'border-bottom': border,
      ...BOX,
    };
    const AROUND = {
      content: (v) => {
        const s = String(v);
        return [...s].length <= 16 && !/[\u0000-\u001F\u007F\u2028\u2029"\\]/.test(s) ? s : null;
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
      animation: BASE.animation,
      transform,
      filter,
      image: (v) => (sitePath(v) || (CDN_IMAGE.test(String(v).trim()) ? String(v).trim() : null)),
      'image-src': (v) => (/^(?:post|asset):[1-9]\d{0,11}$/.test(String(v)) ? String(v) : null),
      width: (v) => lengthIn(v, { em: [0.5, 2.5], px: [8, 64] }),
      height: (v) => lengthIn(v, { em: [0.5, 2.5], px: [8, 64] }),
      ...BOX,
    };
    const KEYFRAME = {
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
    const FLASHING = ['color', '-webkit-text-fill-color', 'border-color', 'text-shadow', 'opacity', 'filter'];
    const PARTS = ['base', 'hover', 'before', 'after'];
    const TABLES = { base: BASE, hover: BASE, before: AROUND, after: AROUND };
    const WHERE = { base: 'on the name itself', hover: 'on the name itself', before: 'in ::before', after: 'in ::after' };
    /** What can be typed: a picture is written as background: url(...) */
    const typed = (part) => Object.keys(TABLES[part]).filter((k) => k !== 'image' && k !== 'image-src');

    function checkGroup(label, group, table) {
      if (group === undefined || group === null) return { out: {} };
      if (typeof group !== 'object' || Array.isArray(group)) return { error: `The "${label}" part of the name style must be a list of properties.` };
      const keys = Object.keys(group);
      if (keys.length > 20) return { error: `The "${label}" part has too many properties.` };
      const out = {};
      for (const key of keys) {
        const prop = key.toLowerCase();
        const check = Object.hasOwn(table, prop) ? table[prop] : null;
        if (!check) return { error: `"${key}" cannot be used ${WHERE[label] || 'in @keyframes'}. Allowed: ${Object.keys(table).join(', ')}.` };
        const raw = group[key];
        if (typeof raw !== 'string' && typeof raw !== 'number') return { error: `The value of "${key}" is not valid.` };
        if (/!/.test(String(raw)) && prop !== 'content') return { error: `The value of "${key}" is not valid (no "!important" needed).` };
        const v = check(typeof raw === 'string' && prop !== 'content' ? raw.replace(/\s+/g, ' ').trim() : raw);
        if (v === null || v === undefined || (v === '' && prop !== 'content')) return { error: `The value of "${key}" is not allowed.` };
        out[prop] = v;
      }
      return { out };
    }

    /** Checks { base, hover, before, after, keyframes }. Returns { css } (normalized) or { error }. */
    function validate(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'The custom name style is empty.' };
      for (const k of Object.keys(input)) if (!PARTS.includes(k) && k !== 'keyframes') return { error: `The custom name style has an unknown part "${k}".` };
      const css = {};
      for (const name of PARTS) {
        const r = checkGroup(name, input[name], TABLES[name]);
        if (r.error) return r;
        if (Object.keys(r.out).length) css[name] = r.out;
      }
      for (const part of ['before', 'after']) {
        const group = css[part];
        if (!group) continue;
        if (!group.image && !group.content) return { error: `The ::${part} rule needs some text: content: "..."` };
        const own = !!group.image && SITE_IMAGE.test(group.image);
        if (group.image && !own && !group['image-src']) return { error: 'A picture next to the name must be linked as a post or an asset.' };
        if (group['image-src'] && (!group.image || own)) delete group['image-src'];
      }
      if (!PARTS.some((p) => css[p])) return { error: 'The custom name style is empty.' };
      const given = input.keyframes || {};
      if (typeof given !== 'object' || Array.isArray(given)) return { error: 'The animations of the name style are not valid.' };
      if (Object.keys(given).length > 3) return { error: 'A name style can have at most 3 animations (@keyframes).' };
      const frames = {};
      for (const [name, steps] of Object.entries(given)) {
        if (!KF_NAME.test(name) || KF_RESERVED.test(name)) return { error: `"${name.slice(0, 40)}" cannot be used as an animation name.` };
        const offsets = steps && typeof steps === 'object' && !Array.isArray(steps) ? Object.keys(steps) : [];
        if (!offsets.length || offsets.length > 21) return { error: `The animation "${name}" needs 1 to 21 steps.` };
        frames[name] = {};
        for (const offset of offsets) {
          if (!/^(?:\d{1,2}(?:\.\d{1,2})?|100)$/.test(offset)) return { error: `The animation "${name}" has a step that is not between 0% and 100%.` };
          const r = checkGroup(`${name} ${offset}%`, steps[offset], KEYFRAME);
          if (r.error) return r;
          frames[name][offset] = r.out;
        }
      }
      const used = new Set();
      for (const part of PARTS) {
        const a = css[part] && css[part].animation;
        if (!a) continue;
        for (const one of animationList(a).list) {
          if (!Object.hasOwn(frames, one.name)) return { error: `The animation "${one.name}" has no @keyframes ${one.name} { ... } block.` };
          const steps = frames[one.name];
          const flashes = Object.values(steps).some((f) => FLASHING.some((p) => p in f));
          const changes = (new Set([0, 100, ...Object.keys(steps).map(Number)]).size - 1) * one.steps;
          if (flashes && changes / one.seconds > 8) return { error: `The animation "${one.name}" flashes too fast: give it at least ${Math.ceil((changes / 8) * 10) / 10}s.` };
          used.add(one.name);
        }
      }
      const kept = Object.entries(frames).filter(([name]) => used.has(name));
      if (kept.length) css.keyframes = Object.fromEntries(kept);
      if (JSON.stringify(css).length > 4000) return { error: 'The custom name style is too long.' };
      return { css };
    }

    // ---- reading CSS text the way people write it (like the custom CSS setting of Danbooru)

    function scanBlocks(src) {
      const blocks = [];
      let i = 0;
      const n = src.length;
      while (i < n) {
        let selector = '';
        let quote = '';
        while (i < n) {
          const c = src[i];
          if (quote) { selector += c; if (c === quote) quote = ''; i++; continue; }
          if (c === '"' || c === "'") { quote = c; selector += c; i++; continue; }
          if (c === '{') break;
          if (c === '}') return { error: 'There is a "}" without a "{" before it.' };
          selector += c;
          i++;
        }
        if (i >= n) {
          if (selector.trim()) return { error: `A "{" is missing after: ${selector.trim().slice(0, 40)}` };
          break;
        }
        i++;
        let body = '';
        let depth = 0;
        const nests = /^\s*@keyframes\s/i.test(selector);
        quote = '';
        while (i < n) {
          const c = src[i];
          if (quote) { body += c; if (c === quote) quote = ''; i++; continue; }
          if (c === '"' || c === "'") { quote = c; body += c; i++; continue; }
          if (c === '}') { if (!depth) break; depth--; } else if (c === '{') {
            if (!nests) return { error: 'Blocks inside blocks are only used by @keyframes.' };
            depth++;
          }
          body += c;
          i++;
        }
        if (i >= n) return { error: 'A "}" is missing at the end.' };
        i++;
        blocks.push({ selector: selector.trim(), body });
      }
      return { blocks };
    }

    function splitDecls(body) {
      const out = [];
      let cur = '';
      let quote = '';
      let depth = 0;
      for (const c of body) {
        if (quote) { cur += c; if (c === quote) quote = ''; continue; }
        if (c === '"' || c === "'") { quote = c; cur += c; continue; }
        if (c === '(') depth++;
        else if (c === ')') depth--;
        if (c === ';' && depth <= 0) { out.push(cur); cur = ''; } else cur += c;
      }
      out.push(cur);
      return out.map((d) => d.trim()).filter(Boolean);
    }

    /** Which part a selector styles: the name, the name under the mouse, ::before or ::after. Only the person's own link is allowed. */
    function target(selector, userId) {
      const parts = splitTop(selector);
      if (!parts) return { error: 'A bracket in the selector is not closed.' };
      let kind = null;
      for (const raw of parts) {
        const s = raw.replace(/\s+/g, '').toLowerCase();
        const m = /^(?:a|a\.user|\.user)?\[(?:href|data-user-id)(?:=|\*=)["']?(?:\/users\/)?(\d{1,12})["']?\](?::(hover))?(?:::?(before|after))?$/.exec(s);
        if (!m || (m[2] && m[3])) return { error: `This selector is not supported: ${raw.slice(0, 50)}\nUse a[href="/users/${userId}"] (add :hover, or ::before / ::after for text around the name).` };
        if (Number(m[1]) !== Number(userId)) return { error: `This CSS is for user #${m[1]}, but a name style can only change your own name (user #${userId}).` };
        const k = m[2] || m[3] || 'base';
        if (kind && kind !== k) return { error: 'Put the name, :hover, ::before and ::after in separate rules.' };
        kind = k;
      }
      return { kind };
    }

    function pairsOf(body) {
      const out = [];
      for (const decl of splitDecls(body)) {
        const k = decl.indexOf(':');
        if (k < 1) return { error: `This is not a "property: value" pair: ${decl.slice(0, 40)}` };
        out.push([decl.slice(0, k).trim().toLowerCase(), decl.slice(k + 1).trim().replace(/\s*!important\s*$/i, '')]);
      }
      return { pairs: out };
    }

    /** CSS text -> the values as written ({ input }, not checked yet) or { error }. */
    function read(text, userId) {
      const src = String(text || '').replace(/\/\*[\s\S]*?\*\//g, ' ').trim();
      if (!src) return { error: 'Type some CSS first, or pick a preset.' };
      if (src.length > 8000) return { error: 'That CSS is too long.' };
      const scanned = scanBlocks(src);
      if (scanned.error) return scanned;
      if (!scanned.blocks.length) return { error: 'No rule found. A rule looks like: a[href="/users/' + userId + '"] { color: red; }' };
      const input = {};
      for (const b of scanned.blocks) {
        const at = /^@keyframes\s+(\S+)$/i.exec(b.selector);
        if (at) {
          const steps = scanBlocks(b.body.trim());
          if (steps.error) return steps;
          const name = at[1];
          input.keyframes = input.keyframes || {};
          const frames = input.keyframes[name] = input.keyframes[name] || {};
          for (const step of steps.blocks) {
            const got = pairsOf(step.body);
            if (got.error) return got;
            for (const raw of step.selector.toLowerCase().split(',')) {
              const s = raw.trim();
              const offset = s === 'from' ? '0' : s === 'to' ? '100' : /^\d{1,3}(?:\.\d{1,2})?%$/.test(s) ? String(Number(s.slice(0, -1))) : null;
              if (offset === null) return { error: `"${raw.trim().slice(0, 20)}" is not a step of an animation: write it like 0%, 50% or 100%.` };
              frames[offset] = frames[offset] || {};
              for (const [prop, value] of got.pairs) {
                if (!Object.hasOwn(KEYFRAME, prop)) return { error: `"${prop}" cannot be used in @keyframes. Allowed: ${Object.keys(KEYFRAME).join(', ')}.` };
                frames[offset][prop] = value;
              }
            }
          }
          continue;
        }
        const t = target(b.selector, userId);
        if (t.error) return t;
        const around = t.kind === 'before' || t.kind === 'after';
        const got = pairsOf(b.body);
        if (got.error) return got;
        const out = input[t.kind] = input[t.kind] || {};
        for (let [prop, value] of got.pairs) {
          if (prop === 'background' || (around && prop === 'background-image')) {
            const url = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/i.exec(value);
            if (url && around) { out.image = (url[1] ?? url[2] ?? url[3]).trim(); continue; }
            prop = !around && /gradient\(/i.test(value) ? 'background-image' : 'background-color';
          }
          if (!typed(t.kind).includes(prop)) return { error: `"${prop}" cannot be used ${WHERE[t.kind]}. Allowed: ${typed(t.kind).join(', ')}.` };
          if (prop === 'content') {
            const q = /^"([^"\\]*)"$/.exec(value) || /^'([^'\\]*)'$/.exec(value);
            if (!q) return { error: 'content must be plain text in quotes, like content: "text" (no \\ escapes: type the character itself).' };
            value = q[1];
          }
          out[prop] = value;
        }
      }
      return { input };
    }

    /**
     * Turns CSS text into the checked structure: { css } or { error }. `picture(written)` says what a picture stands for: { url, src } to store,
     * { error }, or null while it is being looked up (then { error, pending: true }).
     */
    function parse(text, userId, picture) {
      const r = read(text, userId);
      if (r.error) return r;
      for (const part of ['before', 'after']) {
        const group = r.input[part];
        if (!group || group.image === undefined) continue;
        const site = sitePath(group.image);
        const found = site ? { url: site } : picture ? picture(group.image) : null;
        if (!found) return { error: 'Looking up the picture...', pending: true };
        if (found.error) return { error: found.error };
        group.image = found.url;
        if (found.src) group['image-src'] = found.src;
        if (group.content === undefined) group.content = '';
      }
      return validate(r.input);
    }

    /** The structure as CSS text again (what the editor shows). */
    function toText(css, userId) {
      const sel = `a[href="/users/${userId}"]`;
      const line = ([k, v]) => (k === 'content' ? `content: "${v}"` : k === 'image' ? `background: url("${v}") center / contain no-repeat` : `${k}: ${v}`);
      const block = (s, props) => `${s} {\n${Object.entries(props).filter(([k]) => k !== 'image-src').map((e) => `  ${line(e)};`).join('\n')}\n}`;
      const frames = Object.entries((css && css.keyframes) || {}).map(([name, steps]) => `@keyframes ${name} {\n${Object.keys(steps).sort((a, b) => a - b).map((o) => `  ${o}% { ${Object.entries(steps[o]).map((e) => `${line(e)};`).join(' ')} }`).join('\n')}\n}`);
      const parts = PARTS.filter((k) => css && css[k] && Object.keys(css[k]).length)
        .map((k) => block(k === 'base' ? sel : k === 'hover' ? `${sel}:hover` : `${sel}::${k}`, css[k]));
      return frames.concat(parts).join('\n\n');
    }

    /** The names of the animations a group uses, and the properties they change. */
    const usedBy = (css, props) => (props && props.animation && props.animation !== 'none' ? animationList(props.animation).list.filter((a) => css.keyframes && css.keyframes[a.name]) : []);
    const changedBy = (css, list) => new Set(list.flatMap((a) => Object.values(css.keyframes[a.name]).flatMap(Object.keys)));

    /**
     * CSS rules for a validated structure, for the link(s) matched by `sel`. `id` keeps the animation names of different people apart. `still`: no
     * animations, the first step of each is shown instead. What an animation changes is written without "!important", or it could not change it.
     */
    function rules(sel, css, { id = 'x', still = false } = {}) {
      const build = (quiet) => PARTS.filter((part) => css[part]).map((part) => {
        const props = css[part];
        const around = part === 'before' || part === 'after';
        const list = usedBy(css, props);
        const moving = changedBy(css, around ? list : usedBy(css, css.base).concat(usedBy(css, css.hover)));
        const out = [];
        const put = (k, v) => out.push(`${k}:${v}${moving.has(k) && !quiet ? '' : ' !important'}`);
        const picture = around && props.image;
        for (const [k, v] of Object.entries(props)) {
          if (k === 'content' || k === 'image' || k === 'image-src' || k === 'animation' || (picture && (k === 'width' || k === 'height'))) continue;
          put(k, v);
        }
        if (props.content !== undefined || picture) out.push(`content:"${props.content || ''}" !important`);
        if (moving.has('color') && !moving.has('-webkit-text-fill-color') && !props['background-image'] && !props['-webkit-text-fill-color']) {
          out.push('-webkit-text-fill-color:currentColor !important'); // the fill follows the colour while it changes
          if (!around) out.push('background-image:none !important');
        } else if (around && props.color) out.push(`-webkit-text-fill-color:${props.color} !important`); // a gradient name must not paint the text around it
        // a name with a colour of its own keeps it, whatever gradient (the rank one, or a page style) would be drawn over it
        else if (props.color && !props['background-image'] && !props['-webkit-text-fill-color']) out.push(`-webkit-text-fill-color:${props.color} !important`, 'background-image:none !important');
        if (!props.display && (props.transform || props.animation || picture)) out.push('display:inline-block !important'); // a transform does nothing to inline text
        if (picture) {
          const w = props.width || props.height || '1.3em';
          const h = props.height || props.width || '1.3em';
          out.push(`width:min(${w},2.5em) !important`, `height:min(${h},2.5em) !important`, `background-image:url("${props.image}") !important`,
            'background-position:center !important', 'background-size:contain !important', 'background-repeat:no-repeat !important');
          if (!props['vertical-align']) out.push('vertical-align:middle !important');
        }
        if (props.animation) {
          if (quiet) {
            out.push('animation:none !important');
            for (const a of list) for (const [k, v] of Object.entries(css.keyframes[a.name]['0'] || {})) out.push(`${k}:${v} !important`);
          } else if (list.length) out.push(`animation:${list.map((a) => `dpc-kf-${id}-${a.name} ${a.rest}`).join(', ')} !important`);
        }
        const at = part === 'base' ? sel : part === 'hover' ? `${sel}:hover` : `${sel}::${part}`;
        return `${at}{${out.join(';')}}`;
      }).join('\n');

      if (!PARTS.some((part) => css[part] && css[part].animation)) return build(false);
      if (still) return build(true);
      const frames = Object.entries(css.keyframes || {}).map(([name, steps]) => `@keyframes dpc-kf-${id}-${name}{${Object.entries(steps).map(([o, p]) => `${o}%{${Object.entries(p).map(([k, v]) => `${k}:${v}`).join(';')}}`).join('')}}`);
      return [...frames, build(false), `@media (prefers-reduced-motion: reduce){${build(true)}}`].join('\n');
    }

    /** True when a style gives the name itself a colour or a fill of its own. */
    const colours = (css) => !!css && (['color', 'background-image', 'background-color', '-webkit-text-fill-color'].some((k) => css.base && css.base[k])
      || [...changedBy(css, usedBy(css, css.base))].some((k) => k === 'color' || k === '-webkit-text-fill-color'));

    return { validate, read, parse, toText, rules, colours, sitePath, baseNames: typed('base'), aroundNames: typed('before'), frameNames: Object.keys(KEYFRAME) };
  })();

  const NAME_LEVELS = ['member', 'gold', 'platinum', 'builder', 'contributor', 'approver', 'moderator', 'admin', 'owner'];

  /** The level of a user link, from the class Danbooru gives it (user-member, user-gold ...). */
  function nameLevelOf(node) {
    const m = /(?:^|\s)user-(member|gold|platinum|builder|contributor|approver|moderator|admin|owner|superadmin)(?:\s|$)/.exec((node && node.className) || '');
    return m ? (m[1] === 'superadmin' ? 'owner' : m[1]) : null;
  }

  /** Danbooru's numeric user level (what /users.json calls "level") as the word the classes use. */
  const levelClass = (level) => `user-${level === 'owner' ? 'superadmin' : level}`;
  const LEVEL_WORDS = { 20: 'member', 30: 'gold', 31: 'platinum', 32: 'builder', 35: 'contributor', 37: 'approver', 40: 'moderator', 50: 'admin', 60: 'owner' };

  /**
   * Danbooru's own colour of every user level (2.3.0), read from the page: a hidden link with the level class is drawn and its colour is asked. The colours then go into
   * the --dpc-c-* variables the rank gradient is made of, so the gradient follows whatever Danbooru (and its theme) really uses. When the page does not tell the levels
   * apart (nothing to read, or all colours the same) the fallback colours of the style sheet stay.
   */
  const RankColors = {
    done: false,
    sheet: null,

    /** The CSS variables of a set of colours (only plain colour values are accepted: they come from the page, or from the script's own storage). */
    cssOf(colours) {
      const ok = NAME_LEVELS.every((lv) => /^(rgba?\([0-9., %]{3,40}\)|#[0-9a-f]{3,8})$/i.test(String((colours || {})[lv] || '')));
      return ok ? `:root{${NAME_LEVELS.map((lv) => `--dpc-c-${lv}:${colours[lv]}`).join(';')}}` : '';
    },

    /** At document start (2.3.0): the colours read on an earlier page, so the gradient has Danbooru's real colours from its first paint. ensure() corrects them later. */
    early() {
      if (this.sheet && this.sheet.isConnected) return;
      const saved = Store.get('rankColors', null);
      const css = saved && saved.v === 3 ? this.cssOf(saved.colours) : '';
      if (!css) return;
      this.sheet = el('style', { id: 'dpc-rank-colors', text: css });
      (document.head || document.documentElement).append(this.sheet);
    },

    ensure() {
      if (this.done) return;
      const host = document.body;
      if (!host || document.readyState === 'loading' || typeof getComputedStyle !== 'function') return; // too early (the page, and its style sheets, are still being read): asked again by the next paint
      this.done = true;
      const box = el('span', { 'aria-hidden': 'true', style: { position: 'absolute', left: '-9999px', top: '0', visibility: 'hidden', pointerEvents: 'none' } });
      for (const lv of NAME_LEVELS) box.append(el('a', { class: `user ${levelClass(lv)} dpc-probe`, href: '#', text: 'x' }));
      host.append(box);
      const colours = {};
      try {
        NAME_LEVELS.forEach((lv, i) => { colours[lv] = String(getComputedStyle(box.children[i]).color || '').trim(); });
      } catch (e) { /* no colours: the fallback stays */ }
      box.remove();
      // Danbooru gives builders and approvers the same purple as contributors. Their own links can read as see-through (a
      // custom style on the page), which hid that half of their gradient, so the contributor reading stands for all three.
      colours.builder = colours.approver = colours.contributor;
      const good = NAME_LEVELS.filter((lv) => /^(rgb|#)/i.test(colours[lv] || '') && !/^rgba\([^)]*,\s*0?(\.[0-4]\d*)?\)$/i.test(colours[lv]));
      if (good.length < NAME_LEVELS.length || new Set(good.map((lv) => colours[lv])).size < 4) return; // the page does not colour the levels: keep the fallback
      const css = this.cssOf(colours);
      if (!css) return;
      if (this.sheet && this.sheet.isConnected) this.sheet.textContent = css;
      else {
        this.sheet = el('style', { id: 'dpc-rank-colors', text: css });
        (document.head || document.documentElement).append(this.sheet);
      }
      Store.set('rankColors', { v: 3, colours });
    },
  };

  /**
   * The user level of people (2.3.0), for the names the script draws itself (friends, comments, voters, medal holders): Danbooru colours a name by a class
   * (user-member ...) that only its own links have, so those names showed the plain link blue. A level is learned from links Danbooru drew on the page (free), and
   * for the rest asked from Danbooru (one request for up to 100 people, once per person and page); it is kept for a week.
   */
  const Levels = {
    TTL: 7 * 24 * 3600 * 1000,
    MAX: 800,
    map: null, // id -> [level word, learned at]
    asked: new Set(),
    dirty: false,

    load() {
      if (this.map) return;
      this.map = new Map();
      const saved = Store.get('levelCache', null);
      if (!saved || saved.v !== 1 || !saved.items || typeof saved.items !== 'object') return;
      for (const [id, v] of Object.entries(saved.items)) if (Array.isArray(v) && NAME_LEVELS.includes(v[0]) && Date.now() - v[1] < this.TTL) this.map.set(Number(id), [v[0], v[1]]);
    },
    save() {
      if (!this.dirty) return;
      this.dirty = false;
      const list = [...this.map.entries()].sort((a, b) => b[1][1] - a[1][1]).slice(0, this.MAX);
      const items = {};
      for (const [id, v] of list) items[id] = v;
      Store.set('levelCache', { v: 1, items });
    },
    get(id) {
      this.load();
      const v = this.map.get(Number(id));
      return v ? v[0] : null;
    },
    learn(id, level) {
      this.load();
      const cur = this.map.get(id);
      if (cur && cur[0] === level && Date.now() - cur[1] < this.TTL / 2) return;
      this.map.set(id, [level, Date.now()]);
      this.dirty = true;
    },

    /**
     * Gives every name link that has no level class of its own the class of the person's level (user-gold ...), so Danbooru's colours apply to it. Links Danbooru
     * drew (they have the class) teach their level. Resolves to the ids whose level is still unknown. `data-dpc-lv` marks the classes added here.
     */
    apply(links) {
      this.load();
      const unknown = new Set();
      for (const { a, id } of links) {
        const own = nameLevelOf(a);
        const added = a.getAttribute('data-dpc-lv');
        if (own && !added) { this.learn(id, own); continue; }
        const lv = this.get(id);
        if (!lv) { unknown.add(id); continue; }
        if (added === lv) continue;
        if (added) a.classList.remove(levelClass(added));
        a.classList.add(levelClass(lv));
        a.setAttribute('data-dpc-lv', lv);
      }
      this.save();
      return [...unknown];
    },

    /** Asks Danbooru for the levels of people nobody knows yet (never the same person twice on one page); a refusal changes nothing. */
    async fetchMissing(ids) {
      this.load();
      const want = ids.filter((id) => Number.isSafeInteger(id) && id > 0 && !this.map.has(id) && !this.asked.has(id));
      for (let i = 0; i < want.length; i += 100) {
        const part = want.slice(i, i + 100);
        for (const id of part) this.asked.add(id);
        try {
          const users = await getJson(`/users.json?search%5Bid%5D=${part.join(',')}&only=id,level,level_string&limit=100`);
          for (const u of Array.isArray(users) ? users : []) {
            const word = String(u.level_string || '').toLowerCase().replace('superadmin', 'owner');
            const lv = NAME_LEVELS.includes(word) ? word : LEVEL_WORDS[Number(u.level)];
            if (lv && Number(u.id) > 0) this.learn(Number(u.id), lv);
          }
        } catch (e) {
          for (const id of want.slice(i)) this.asked.delete(id); // asked again the next time names are drawn
          break;
        }
      }
      this.save();
    },

    /** Names in a window of the script that are plain links (a.dpc-ulink with data-user-id): colours them by the person's level. */
    async paintIn(root) {
      const grab = () => [...root.querySelectorAll('a.dpc-ulink[data-user-id]')].map((a) => ({ a, id: Number(a.dataset.userId) || 0 })).filter((x) => x.id);
      if (Settings.get().enabled === false) return;
      const unknown = this.apply(grab());
      if (!unknown.length) return;
      await this.fetchMissing(unknown);
      this.apply(grab());
    },
  };

  /** A person's name in a window of the script. The class "user" makes NameStyles give it the same look as on the site. */
  function nameLink(id, name) {
    if (!Number(id)) return name || 'someone';
    return el('a', { class: 'user dpc-ulink', 'data-user-id': String(Number(id)), href: `/users/${Number(id)}`, target: '_blank', rel: 'noopener', text: name || `user #${Number(id)}` });
  }

  /** A small picture of somebody, in the shape they picked (their profile picture when it may be shown, otherwise the first letter of their name). */
  function avatar(person, size) {
    const name = String((person && person.name) || '?');
    const letter = name.slice(0, 1).toUpperCase();
    const shape = Outline.shape(person && person.pfp_shape);
    const box = Outline.shapeBox(el('span', { class: 'dpc-av', style: { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.5)}px` }, text: letter }), shape);
    const hat = person && person.bday ? Birthday.hat(person.bday, shape === 'circle', size <= 48) : null; // the party hat (2.2.0); the box hides what sticks out, so the hat goes on a wrapper
    if (person && person.pfp) {
      NameStyles.allowed(person).then((ok) => {
        if (!ok) return;
        const img = imgWithFallback(pfpCandidates(person.pfp, false, false), { alt: '' }, false);
        img.addEventListener('dpc-failed', () => { img.remove(); box.textContent = letter; });
        box.textContent = '';
        box.append(img);
      }).catch(() => {});
    }
    return hat ? el('span', { class: 'dpc-hatbox', style: { width: `${size}px`, height: `${size}px` } }, box, hat) : box;
  }

  const NameStyles = {
    TTL: 3 * 60 * 60 * 1000, // after this a cached answer is asked again, in the background (2.3.0: it is still painted meanwhile; it was 20 minutes and then thrown away)
    MAX_AGE: 30 * 24 * 3600 * 1000, // ... and an answer this old is not used at all
    MAX_CACHE: 500,
    items: null, // id -> { at, e, p }: the answer of the server for that person (e = their style / picture or null), p = it came with pictures
    rules: new Map(), // id -> the CSS rules of that person's custom style
    styles: new Map(), // id -> that style itself
    pictures: new Map(), // "post:1 address" -> may this viewer see that picture next to a name (null while asked)
    started: false, // the page is there: the blacklist can be asked
    sheet: null,
    timer: null,
    observer: null,
    busy: false,
    again: false,

    load() {
      if (this.items) return;
      this.items = new Map();
      const saved = Store.get('nameCache', null);
      if (!saved || saved.v !== 1 || !saved.items || typeof saved.items !== 'object') return;
      for (const [id, v] of Object.entries(saved.items)) {
        if (Array.isArray(v) && Number.isFinite(v[0]) && Date.now() - v[0] < this.MAX_AGE) this.items.set(Number(id), { at: v[0], e: v[1] || null, p: v[2] === 1 });
      }
    },

    save() {
      const list = [...this.items.entries()].sort((a, b) => b[1].at - a[1].at).slice(0, this.MAX_CACHE);
      const items = {};
      for (const [id, c] of list) items[id] = [c.at, c.e || 0, c.p ? 1 : 0];
      Store.set('nameCache', { v: 1, items });
    },

    /** Somebody changed their own name style: the next look at it asks the server again. */
    forget(id) {
      this.load();
      this.items.delete(Number(id));
      this.save();
    },

    ensureSheet() {
      if (this.sheet && this.sheet.isConnected) return;
      this.sheet = el('style', { id: 'dpc-name-rules' });
      (document.head || document.documentElement).append(this.sheet);
    },

    flush() {
      this.ensureSheet();
      this.sheet.textContent = [...this.rules.values()].join('\n');
    },

    useRule(id, css) {
      this.styles.set(id, css);
      const text = NameCss.rules(`a.dpc-nm.dpc-nm-c-${id}`, this.visible(id, css), { id, still: Settings.get().nameAnimations === false });
      if (this.rules.get(id) === text) return;
      this.rules.set(id, text);
      this.flush();
    },

    /** The style without the pictures that this viewer's blacklist and rating settings hide (a picture is left out until that is known). */
    visible(id, css) {
      let out = css;
      for (const part of ['before', 'after']) {
        const p = css[part];
        if (!p || !p['image-src']) continue;
        const key = `${p['image-src']} ${p.image}`;
        if (this.pictures.get(key) === true) continue;
        if (this.started && !this.pictures.has(key)) {
          this.pictures.set(key, null);
          this.allowed({ pfp: p.image, pfp_src: p['image-src'] }).then((ok) => {
            this.pictures.set(key, ok);
            if (ok && this.styles.get(id) === css) this.useRule(id, css);
          });
        }
        const rest = { ...p, content: p.content || '' };
        for (const k of ['image', 'image-src', 'width', 'height']) delete rest[k];
        out = { ...out, [part]: rest };
      }
      return out;
    },

    /** What a name should look like, from the owner's choice and the viewer's settings: { kind: 'native' | 'gradient' | 'custom', css }. */
    kindFor(entry) {
      const s = Settings.get();
      let kind = 'native';
      let css = null;
      if (entry && s.enabled !== false && s.nameStyles !== false) {
        if (entry.style === 'gradient') kind = 'gradient';
        else if (entry.style === 'custom') {
          const v = NameCss.validate(entry.css);
          if (v.css) { kind = 'custom'; css = v.css; }
        }
      }
      if (kind === 'native' && s.nameDefault === 'gradient') kind = 'gradient';
      return { kind, css };
    },

    /** Puts the look on a name link. `levelNode` (optional) is where the level class is read from, when it is not the link itself. */
    paint(a, id, entry, levelNode) {
      const { kind, css } = this.kindFor(entry);
      let cls = '';
      if (kind === 'native' && a.classList.contains('dpc-name') && levelNode && levelNode.isConnected && typeof getComputedStyle === 'function') {
        // the big name at the top of a profile: Danbooru's own colour of the level (2.3.0), not the lavender of CONFIG.NAME_STYLE
        const c = String(getComputedStyle(levelNode).color || '');
        if (/^(rgb|#)/i.test(c)) { a.style.color = c; a.style.textShadow = 'none'; }
      }
      if (kind === 'gradient') {
        const lv = nameLevelOf(levelNode || a) || Levels.get(id);
        if (lv) { RankColors.ensure(); cls = `dpc-nm dpc-lv-${lv}`; }
      } else if (kind === 'custom') {
        this.useRule(id, css);
        cls = `dpc-nm dpc-nm-c-${id}`;
        // A style that leaves the colour of the name alone (only a font, or text around it) still gets the gradient of a viewer who asked for gradients.
        if (Settings.get().nameDefault === 'gradient' && !NameCss.colours(css)) {
          const lv = nameLevelOf(levelNode || a) || Levels.get(id);
          if (lv) { RankColors.ensure(); cls += ` dpc-lv-${lv}`; }
        }
      }
      const prev = a.getAttribute('data-dpc-nm') || '';
      if (prev === cls) return;
      for (const c of prev.split(' ')) if (c) a.classList.remove(c);
      for (const c of cls.split(' ')) if (c) a.classList.add(c);
      if (cls) a.setAttribute('data-dpc-nm', cls);
      else a.removeAttribute('data-dpc-nm');
    },

    /** The user id of a plain name link (nothing but text inside it), or 0 when it is not one. */
    linkId(a) {
      if (a.classList.contains('dpc-name') || a.classList.contains('dpc-probe') || a.childElementCount) return 0;
      let id = Number(a.dataset.userId) || 0;
      if (!id) {
        const m = /^\/users\/(\d{1,12})$/.exec(a.getAttribute('href') || '');
        id = m ? Number(m[1]) : 0;
      }
      return id;
    },

    links() {
      const out = [];
      for (const a of $$('a.user[data-user-id], a.user[href^="/users/"]')) {
        const id = this.linkId(a);
        if (id) out.push({ a, id });
      }
      return out;
    },

    /**
     * Instant load, phase 1 (2.3.0). Called as soon as the script starts, before the page has been read: the names that are known from an earlier page are painted the moment
     * their link appears (the observer's callback runs before the browser draws the next frame), so a name is never seen in Danbooru's colour first and changed a moment later,
     * also in hover cards. Only the cache is used here; asking the server stays with run(). Safe to call more than once.
     */
    early() {
      if (this.earlyObserver || typeof MutationObserver !== 'function' || !document.documentElement) return;
      this.load();
      this.ensureSheet();
      this.flush();
      RankColors.early();
      this.paintIn(document.documentElement);
      this.earlyObserver = new MutationObserver((muts) => {
        for (const m of muts) {
          // a painted name link that got an element inside it (the page is read piece by piece) is not a plain name any more
          if (m.target.nodeType === 1 && m.target.hasAttribute('data-dpc-nm') && m.target.childElementCount) this.unpaint(m.target);
          for (const n of m.addedNodes) this.paintIn(n);
        }
      });
      this.earlyObserver.observe(document.documentElement, { childList: true, subtree: true });
    },

    /** The name links in a part of the page, painted from the cache. */
    paintIn(node) {
      if (!node || node.nodeType !== 1) return;
      const list = node.matches && node.matches('a.user') ? [node] : [];
      if (node.querySelectorAll) list.push(...node.querySelectorAll('a.user'));
      for (const a of list) {
        const id = this.linkId(a);
        if (id) this.paint(a, id, this.entry(id));
      }
    },

    /** Stops looking at the page as it is read (a page on donmai.us that turned out not to be Danbooru). */
    stopEarly() {
      if (this.earlyObserver) this.earlyObserver.disconnect();
      this.earlyObserver = null;
    },

    /** Takes the look off a name link again. */
    unpaint(a) {
      for (const c of (a.getAttribute('data-dpc-nm') || '').split(' ')) if (c) a.classList.remove(c);
      a.removeAttribute('data-dpc-nm');
    },

    entry(id) {
      const c = this.items.get(id);
      return c ? c.e : null;
    },

    forumPosts() {
      return [...new Set($$('.forum-post, article[id^="forum_post_"]'))];
    },

    async fetchIds(ids, withPfp) {
      for (let i = 0; i < ids.length; i += 80) {
        const part = ids.slice(i, i + 80);
        const res = await server('GET', `/api/names?ids=${part.join(',')}${withPfp ? '&pfp=1' : ''}`);
        if (!(res.data && res.data.ok)) continue;
        const names = res.data.names || {};
        const at = Date.now();
        for (const id of part) this.items.set(id, { at, e: names[id] || null, p: withPfp });
      }
      this.save();
    },

    /** Looks at every name on the page, asks the server about the ones it does not know, and draws them. */
    async run() {
      if (this.busy) { this.again = true; return; }
      this.busy = true;
      try {
        do {
          this.again = false;
          this.load();
          const s = Settings.get();
          const links = this.links();
          const forum = s.enabled !== false && this.forumPosts().length > 0;
          // names the script draws itself get the class of the person's level, so Danbooru's colours apply to them (2.3.0); the unknown levels are asked below
          const levelsMissing = s.enabled !== false ? Levels.apply(links) : [];
          for (const { a, id } of links) this.paint(a, id, this.entry(id));
          const online = serverConfigured() && s.enabled !== false && (s.nameStyles !== false || forum);
          if (online && links.length) {
            const need = [...new Set(links.map((l) => l.id))].filter((id) => {
              const c = this.items.get(id);
              return !c || (forum && !c.p) || Date.now() - c.at > this.TTL;
            });
            if (need.length) {
              await this.fetchIds(need, true); // always with pictures (2.3.0): one answer serves the names, the forum and the hover cards
              for (const { a, id } of this.links()) this.paint(a, id, this.entry(id));
            }
          }
          if (levelsMissing.length) {
            await Levels.fetchMissing(levelsMissing);
            const now = this.links();
            Levels.apply(now);
            for (const { a, id } of now) this.paint(a, id, this.entry(id));
          }
          if (forum) this.forum();
        } while (this.again);
      } catch (e) {
        console.error('[Profile Customizer] names', e);
      } finally {
        this.busy = false;
      }
    },

    /** In a forum post the picture of its author sits left of the name. */
    forum() {
      for (const post of this.forumPosts()) {
        if (post.dataset.dpcPfp) continue;
        const a = $('a.user[data-user-id], a.user[href^="/users/"]', post);
        if (!a) continue;
        const id = Number(a.dataset.userId) || Number((/^\/users\/(\d{1,12})$/.exec(a.getAttribute('href') || '') || [])[1]) || 0;
        const c = id ? this.items.get(id) : null;
        if (!c) continue;
        post.dataset.dpcPfp = '1';
        if (c.e && c.e.pfp) a.before(el('span', { class: 'dpc-fpfp' }, avatar({ name: a.textContent.trim(), pfp: c.e.pfp, pfp_src: c.e.pfp_src, pfp_shape: c.e.pfp_shape, bday: c.e.bday }, 28)));
      }
    },

    /** The profile picture entry of somebody ({ pfp, pfp_src }), or null. A cached answer without pictures (or an old one) is asked again. */
    async pfpOf(id) {
      this.load();
      const c = this.items.get(id);
      if (!(c && c.p && Date.now() - c.at <= this.TTL)) await this.fetchIds([id], true);
      const e = this.entry(id);
      return e && e.pfp ? e : null;
    },

    /**
     * Danbooru's hover card over a username (2.1.0) shows a grey placeholder picture, because Danbooru has no profile pictures of its own.
     * Where the person has one here (and the viewer's blacklist / rating blur lets it through) it takes the placeholder's place, once it has loaded.
     */
    tooltips() {
      const s = Settings.get();
      if (s.enabled === false || !serverConfigured()) return;
      for (const card of $$('.user-tooltip')) {
        if (card.dataset.dpcTip) continue;
        const svg = $('.user-tooltip-header svg.user-tooltip-avatar', card);
        const a = $('.user-tooltip-name a.user[data-user-id], .user-tooltip-name a.user', card);
        if (!svg || !a) continue;
        const id = Number(a.dataset.userId) || Number((/^\/users\/(\d{1,12})$/.exec(a.getAttribute('href') || '') || [])[1]) || 0;
        if (!id) continue;
        card.dataset.dpcTip = '1';
        this.pfpOf(id).then(async (e) => {
          if (!e || !svg.isConnected || !(await this.allowed(e)) || !svg.isConnected) return;
          const img = imgWithFallback(pfpCandidates(e.pfp, false, false), { class: 'user-tooltip-avatar dpc-tip-pfp', alt: '' }, false);
          Outline.shapeBox(img, e.pfp_shape);
          img.style.display = 'none'; // loads next to the placeholder, and takes its place only once it is there
          const hat = e.bday ? Birthday.hat(e.bday, Outline.shape(e.pfp_shape) === 'circle', true) : null; // the party hat (2.2.0)
          const shown = hat ? el('span', { class: 'dpc-hatbox dpc-tip-hatbox', style: { display: 'none' } }, img, hat) : img;
          svg.after(shown);
          img.addEventListener('load', () => { if (svg.isConnected) { svg.replaceWith(shown); shown.style.display = ''; img.style.display = ''; } else shown.remove(); }, { once: true });
          img.addEventListener('dpc-failed', () => shown.remove());
        }).catch(() => {});
      }
    },

    /** May this picture be shown here? (the viewer's blacklist and rating blur decide; an old link without a post / asset is shown) */
    async allowed(person) {
      if (!person || !person.pfp) return false;
      if (!person.pfp_src) return true;
      try {
        if (Blacklist.source !== 'settings') await Blacklist.fresh(); // the viewer's blacklist may not be known yet on a page without a profile
        if (!Guard.mayHide()) return true;
        return Guard.decide(await lookUp(() => pictureCtx(person.pfp_src, person.pfp))).state === 'ok';
      } catch (e) {
        return false;
      }
    },

    start() {
      this.load();
      this.ensureSheet();
      this.flush();
      this.early(); // (already done at document start; this only matters when the manager did not start the script that early)
      if (Blacklist.source === 'none') Blacklist.init();
      this.started = true;
      for (const [id, css] of this.styles) this.useRule(id, css); // the pictures of styles drawn so far are asked about now
      this.run();
      if (this.observer) this.observer.disconnect();
      if (typeof MutationObserver === 'function' && document.body) {
        this.observer = new MutationObserver((muts) => {
          // the hover card of a user: no waiting, it is gone again as soon as the mouse leaves
          if (muts.some((m) => Array.from(m.addedNodes).some((n) => n.nodeType === 1 && ((n.matches && n.matches('.user-tooltip')) || (n.querySelector && n.querySelector('.user-tooltip')))))) this.tooltips();
          const hit = muts.some((m) => Array.from(m.addedNodes).some((n) => n.nodeType === 1 && ((n.matches && n.matches('a.user:not(.dpc-probe), .forum-post')) || (n.querySelector && n.querySelector('a.user:not(.dpc-probe)')))));
          if (!hit) return;
          clearTimeout(this.timer);
          this.timer = setTimeout(() => this.run(), 250);
        });
        this.observer.observe(document.body, { childList: true, subtree: true });
      }
    },

    /** The settings changed: draw everything again. */
    refresh() {
      for (const [id, css] of this.styles) this.useRule(id, css);
      this.run();
    },
  };

  // =====================================================================
  // FRIENDS, REPORTS AND PROFILE COMMENTS (1.9.0)
  //   Every write needs the passkey (the server must know who is speaking). Reading is open to everybody.
  //   - Friends: buttons beside the name on a profile; a friend list (private unless its owner opens it) and requests to accept / decline.
  //   - Report: in the menu bar of somebody else's profile, for pictures with a missing or wrong rating / tags. The admin decides.
  //   - Comments: at the bottom of a profile, ten per page, like Danbooru's feedback page.
  // =====================================================================

  const COMMENT_MAX = 500;
  const COMMENT_LINES = 8;
  const COMMENT_EMBEDS = 2; // pictures (!post #1 / !asset #1) in one comment
  const COMMENT_REASONS = [['rude', 'Rude or hateful'], ['spam', 'Spam'], ['picture', 'A picture that does not belong'], ['other', 'Something else']];

  // DText in comments (2.3.0): the text is shown as typed at once and, when it uses DText at all, replaced by what Danbooru makes of it (the same renderer as the bio).
  // A text without anything DText reacts to is not sent anywhere: the result would be the same plain text.
  const DTEXT_HINT = /\[|\]|\{\{|https?:\/\/|":\S|\b(?:post|asset|topic|user|forum|pool|comment|wiki|artist|issue|pixiv|dmail|appeal|flag|note|record|feedback|favgroup|ban|bur|mod action) #\d|^\s*(?:h[1-6]\.|\*+ )|:(?!\d+:)[a-z0-9_]{3,32}:/im;
  const dtextTurns = { active: 0, waiting: [] }; // at most 3 renderings at the same time (ten comments on a page must not ask Danbooru ten times at once)
  async function renderDTextTurn(text, opts) {
    if (dtextTurns.active >= 3) await new Promise((resolve) => dtextTurns.waiting.push(resolve));
    dtextTurns.active += 1;
    try {
      return await renderDText(text, opts);
    } finally {
      dtextTurns.active -= 1;
      const next = dtextTurns.waiting.shift();
      if (next) next();
    }
  }
  /** One stretch of comment text: plain text first, DText when it has some. */
  function commentText(chunk) {
    const span = el('span', { text: chunk });
    if (!DTEXT_HINT.test(chunk)) return span;
    renderDTextTurn(chunk.trim(), { embeds: false }).then((html) => {
      if (html === null || !span.isConnected) return; // Danbooru would not say: the plain text stays
      const shown = el('div', { class: 'dpc-cm-dtext prose' }); // "prose" is Danbooru's DText styling: without it emojis are not sized
      shown.innerHTML = html;
      span.replaceWith(shown);
    }).catch(() => {});
    return span;
  }

  /** The text of a comment: DText (rendered by Danbooru), and every !post #123 / !asset #123 becomes the picture (drawn by Danbooru, under the blacklist and rating guard). */
  function commentBody(text) {
    const box = el('div', { class: 'dpc-cm-body' });
    const str = String(text || '');
    const re = /!(post|asset)\s*#(\d{1,12})/gi;
    let last = 0;
    let embeds = 0;
    let m;
    while ((m = re.exec(str))) {
      if (m.index > last) box.append(commentText(str.slice(last, m.index).replace(/\n$/, '')));
      last = m.index + m[0].length;
      if (embeds >= COMMENT_EMBEDS) { box.append(el('span', { text: m[0] })); continue; }
      embeds += 1;
      const type = m[1].toLowerCase();
      const id = Number(m[2]);
      const slot = el('div', { class: 'dpc-cm-embed' });
      box.append(slot);
      const plain = () => slot.replaceChildren(el('a', { href: type === 'post' ? `/posts/${id}` : `/media_assets/${id}`, target: '_blank', rel: 'noopener', text: `${type} #${id}` }));
      renderDText(`!${type} #${id}`, { embeds: true }).then(async (html) => {
        if (html === null) return plain();
        slot.innerHTML = html;
        if (!findEmbeds(slot).length) return;
        await enhanceEmbeds(slot, { guard: true, unrated: true });
      }).catch(plain);
    }
    if (last < str.length) box.append(commentText(str.slice(last)));
    return box;
  }

  /** "Comments" in the navigation bar (2.2.0): the newest comments of every profile, each with the profile it was written on. */
  function openCommentFeed() {
    const me = currentUser();
    if (!serverConfigured()) return Modal.open('Comments', el('p', { text: 'The script does not know its server yet. Put your server address in CONFIG.SERVER (see the setup guide).' }));
    const list = el('div', { class: 'dpc-cm-list' });
    const bar = Paging.bar((n) => load(n));
    const status = el('div', { class: 'dpc-status' });
    const filters = [['all', 'Everybody', ''], ...(me.id ? [['on', 'On my profile', `&profile=${me.id}`], ['by', 'Written by me', `&author=${me.id}`]] : [])];
    const buttons = filters.map(([key, label]) => el('button', { type: 'button', class: `dpc-btn${key === 'all' ? ' dpc-on' : ''}`, text: label, onclick: () => { current = key; load(1); } }));
    let current = 'all';
    let page = 1;
    const load = async (n) => {
      page = n;
      filters.forEach(([key], i) => buttons[i].classList.toggle('dpc-on', key === current));
      setStatus(status, 'Loading...');
      const extra = (filters.find(([key]) => key === current) || [])[2] || '';
      const res = await server('GET', `/api/comment-feed?page=${n}${extra}&per=${Paging.per()}`);
      if (!(res.data && res.data.ok)) { list.replaceChildren(); bar.node.hidden = true; return setStatus(status, errMsg(res), 'bad'); }
      const d = res.data;
      setStatus(status, '');
      list.replaceChildren(...(d.comments.length ? d.comments.map((c) => Social.commentNode(c, { me, ownerId: c.profile_id, showProfile: true, status, after: () => load(page) })) : [el('div', { class: 'dpc-hint', text: 'No comments here yet.' })]));
      bar.draw(d);
    };
    Modal.open('Comments', el('div', { class: 'dpc-hint', text: 'The newest comments on every profile of the script, with the profile each one was written on. Open a profile to write a comment there.' }), el('div', { class: 'dpc-actions dpc-tabs' }, ...buttons), status, list, bar.node);
    load(1);
  }

  const Social = {
    key() {
      const me = currentUser();
      return me.id ? Passkeys.get(me.id) : null;
    },

    /** A call that needs the passkey. */
    call(path, body) {
      const me = currentUser();
      return server('POST', `/api/social/${path}`, { user_id: me.id, user_name: me.name || undefined, passkey: Social.key() || undefined, ...body });
    },

    /** The server wants a passkey (or a verified account): returns the text to show, or null when it was another kind of answer. */
    problem(res) {
      const err = res.data && res.data.error;
      if (err === 'bad_passkey') { const me = currentUser(); if (me.id) Passkeys.del(me.id); }
      if (err === 'passkey_required' || err === 'bad_passkey' || err === 'verification_required') return 'Friends, comments and reports need your passkey. Open "Customize Profile" and unlock it first.';
      return null;
    },

    /** Shows the answer of a failed call in a status node. */
    fail(node, res) {
      const p = Social.problem(res);
      setStatus(node, p || errMsg(res), p ? 'warn' : 'bad');
    },

    unlockNotice(text) {
      const open = el('button', { type: 'button', class: 'dpc-btn', text: 'Open Customize Profile' });
      open.addEventListener('click', () => openCustomizer());
      return el('div', {}, el('p', { class: 'dpc-status dpc-warn', text: text || 'Friends, comments and reports need your passkey. Unlock it in "Customize Profile" first.' }), el('div', { class: 'dpc-actions' }, open));
    },

    personRow(p, actions) {
      const link = el('a', { class: 'user', href: `/users/${p.id}`, 'data-user-id': String(p.id), text: p.name || `user #${p.id}` });
      return el('div', { class: 'dpc-friend' }, avatar(p, 32), el('div', { class: 'dpc-friend-main' }, link), el('div', { class: 'dpc-friend-act' }, actions));
    },

    // ------------------------------------------------------------ on a profile page

    /** Called when a profile of somebody who uses the script was drawn. */
    attach({ page, data, name, nameRow, tail, counts }) {
      const me = currentUser();
      const userId = page.userId;
      const own = !!me.id && me.id === userId;
      Nav.removeNamed('dpc-nav-report');
      if (me.id) {
        const buttons = Social.buttons({ userId, name, own, counts });
        if (buttons) nameRow.append(buttons);
        if (!own) Nav.addNamed('dpc-nav-report', 'Report', 'Report a picture of this profile (missing or wrong rating / tags)', () => Social.openReport({ userId, name, profile: data.profile || {} }));
      }
      const comments = Social.comments({ userId, name, own });
      if (comments) tail.after(comments);
    },

    /** The thumbs up of a profile: how many it got, and on somebody else's, giving or taking back yours. */
    likeButton({ userId, name, own, counts, msg }) {
      // not shown until the server has said how many there are
      const button = el('button', { type: 'button', class: 'dpc-btn dpc-like', hidden: true, title: own ? 'Thumbs up you received' : `Give ${name} a thumbs up` });
      let likes = 0;
      let liked = false;
      const draw = () => {
        button.hidden = false;
        button.textContent = `\u{1F44D} ${likes}`;
        button.classList.toggle('dpc-on', liked);
        button.disabled = own;
        if (!own) button.title = liked ? 'Click to take your thumbs up back' : `Give ${name} a thumbs up`;
      };
      if (counts) counts.then((c) => { if (!c) return; likes = c.likes; liked = !!c.liked; draw(); });
      button.addEventListener('click', async () => {
        if (!Social.key()) return setStatus(msg, 'Unlock your passkey in "Customize Profile" first.', 'warn');
        button.disabled = true;
        setStatus(msg, '');
        const res = await Social.call('like', { other: userId, on: !liked });
        if (res.data && res.data.ok) { likes = res.data.likes; liked = res.data.liked; draw(); } else { draw(); Social.fail(msg, res); }
      });
      return button;
    },

    buttons({ userId, name, own, counts }) {
      const box = el('div', { class: 'dpc-social' });
      const msg = el('span', { class: 'dpc-status' });
      const friendsBtn = el('button', { type: 'button', class: 'dpc-btn', text: 'Friends', title: own ? 'Your friends and friend requests' : `${name}'s friends` });
      friendsBtn.addEventListener('click', () => (own ? Social.openFriends() : Social.openFriendsOf(userId, name)));
      box.append(friendsBtn);

      // how many: the public number for somebody else, the waiting requests for yourself
      if (!own) {
        server('GET', `/api/friends/${userId}`).then((res) => { if (res.data && res.data.ok) friendsBtn.textContent = `Friends ${res.data.count}`; });
      } else if (Social.key()) {
        Social.call('friends', {}).then((res) => {
          if (!(res.data && res.data.ok)) return;
          const n = (res.data.incoming || []).length;
          friendsBtn.textContent = n ? `Friends (${n} request${n === 1 ? '' : 's'})` : 'Friends';
          if (n) friendsBtn.classList.add('dpc-on');
        });
      }
      if (own) { box.append(Social.likeButton({ userId, name, own, counts, msg }), msg); return box; }

      const add = el('button', { type: 'button', class: 'dpc-btn', text: 'Add friend' });
      let state = 'none';
      const draw = () => {
        add.disabled = false;
        add.classList.toggle('dpc-on', state === 'friends');
        add.textContent = { none: 'Add friend', sent: 'Request sent (cancel)', incoming: 'Accept friend request', friends: 'Friends ✓' }[state] || 'Add friend';
        add.title = state === 'friends' ? 'Click to remove this friend' : '';
      };
      draw();
      if (Social.key()) {
        Social.call('relation', { other: userId }).then((res) => {
          if (res.data && res.data.ok) { state = res.data.state; draw(); if (state === 'none' && res.data.can_request === false) { add.disabled = true; add.textContent = 'Cannot add friends'; } }
        });
      }
      add.addEventListener('click', async () => {
        if (!Social.key()) return setStatus(msg, 'Unlock your passkey in "Customize Profile" first.', 'warn');
        const action = { none: 'request', sent: 'cancel', incoming: 'accept', friends: 'remove' }[state];
        if (action === 'remove' && !confirm(`Remove ${name} from your friends?`)) return;
        add.disabled = true;
        setStatus(msg, '');
        const res = await Social.call('friend', { other: userId, action });
        if (res.data && res.data.ok) { state = res.data.state; draw(); } else { draw(); Social.fail(msg, res); }
      });
      box.append(add, Social.likeButton({ userId, name, own, counts, msg }), msg);
      return box;
    },

    // ------------------------------------------------------------ friends

    /** Your own friends, the requests waiting for you, the ones you sent, and your privacy switches. */
    async openFriends() {
      const body = Modal.open('Friends', el('p', { class: 'dpc-hint', text: 'Loading...' }));
      if (!currentUser().id) return body.replaceChildren(el('p', { text: 'Log in to Danbooru first.' }));
      if (!Social.key()) return body.replaceChildren(Social.unlockNotice());
      const draw = async () => {
        const res = await Social.call('friends', {});
        if (!(res.data && res.data.ok)) {
          const p = Social.problem(res);
          return body.replaceChildren(p ? Social.unlockNotice(p) : el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) }));
        }
        const d = res.data;
        const status = el('div', { class: 'dpc-status' });
        const act = (other, action, ask) => async () => {
          if (ask && !confirm(ask)) return;
          setStatus(status, 'Working...');
          const r = await Social.call('friend', { other, action });
          if (r.data && r.data.ok) draw();
          else Social.fail(status, r);
        };
        const btn = (text, fn) => el('button', { type: 'button', class: 'dpc-btn', text, onclick: fn });
        const section = (title, list, rowFn, empty) => el('div', { class: 'dpc-field' }, el('div', { class: 'dpc-label', text: `${title} (${list.length})` }), ...(list.length ? Paging.of(list.map(rowFn)) : [el('div', { class: 'dpc-hint', text: empty })]));

        const publicBox = el('input', { type: 'checkbox', checked: !!d.settings.friends_public });
        const commentsBox = el('input', { type: 'checkbox', checked: d.settings.comments_on !== false });
        const save = async (patch) => {
          const r = await Social.call('settings', patch);
          if (r.data && r.data.ok) setStatus(status, 'Saved.', 'ok');
          else Social.fail(status, r);
        };
        publicBox.addEventListener('change', () => save({ friends_public: publicBox.checked }));
        commentsBox.addEventListener('change', () => save({ comments_on: commentsBox.checked }));

        body.replaceChildren(...[
          d.incoming.length ? section('Friend requests for you', d.incoming, (p) => Social.personRow(p, [btn('Accept', act(p.id, 'accept')), btn('Decline', act(p.id, 'reject'))]), '') : null,
          section('Your friends', d.friends, (p) => Social.personRow(p, [btn('Remove', act(p.id, 'remove', `Remove ${p.name || 'this person'} from your friends?`))]), 'No friends yet. Open somebody\'s profile and press "Add friend".'),
          d.outgoing.length ? section('Requests you sent', d.outgoing, (p) => Social.personRow(p, [btn('Cancel', act(p.id, 'cancel'))]), '') : null,
          el('div', { class: 'dpc-field' }, el('div', { class: 'dpc-label', text: 'Privacy' }),
            el('label', { class: 'dpc-radio' }, publicBox, 'Everybody can see my friend list (otherwise only the number of friends is shown)'),
            el('label', { class: 'dpc-radio' }, commentsBox, 'People can write comments on my profile')),
          status
        ].filter(Boolean)); // (a native replaceChildren would print "null" for the parts that are not there)
      };
      await draw();
    },

    async openFriendsOf(userId, name) {
      const body = Modal.open(`${name}'s friends`, el('p', { class: 'dpc-hint', text: 'Loading...' }));
      const res = await server('GET', `/api/friends/${userId}`);
      if (!(res.data && res.data.ok)) return body.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) }));
      const d = res.data;
      if (!d.friends_public) return body.replaceChildren(el('p', { text: `${name} has ${d.count} friend${d.count === 1 ? '' : 's'} and keeps the list private.` }));
      body.replaceChildren(
        el('div', { class: 'dpc-label', text: `Friends (${d.friends.length})` }),
        ...(d.friends.length ? Paging.of(d.friends.map((p) => Social.personRow(p, []))) : [el('div', { class: 'dpc-hint', text: 'No friends yet.' })])
      );
    },

    // ------------------------------------------------------------ visitors (2.5.0)

    async openVisitors() {
      const body = Modal.open('Profile visitors', el('p', { class: 'dpc-hint', text: 'Loading...' }));
      if (!Social.key()) return body.replaceChildren(Social.unlockNotice('Only you can see your visitors. Unlock your passkey in "Customize Profile" first.'));
      const res = await Social.call('visitors', {});
      if (!(res.data && res.data.ok)) {
        const p = Social.problem(res);
        return body.replaceChildren(p ? Social.unlockNotice(p) : el('p', { class: 'dpc-status dpc-bad', text: errMsg(res) }));
      }
      const d = res.data;
      const times = (n) => `${n} visit${n === 1 ? '' : 's'}`;
      body.replaceChildren(...[
        el('div', { class: 'dpc-label', text: `${times(d.total)} in total` }),
        ...Paging.of(d.visitors.map((v, i) => Social.personRow(v, [el('span', { class: 'dpc-hint', text: `#${i + 1} \u00b7 ${times(v.visits)}` })]))),
        d.anonymous ? el('div', { class: 'dpc-friend dpc-anon' }, el('div', { class: 'dpc-friend-main', text: 'Anonymous' }), el('div', { class: 'dpc-friend-act' }, el('span', { class: 'dpc-hint', text: times(d.anonymous) }))) : null,
        d.total ? null : el('div', { class: 'dpc-hint', text: 'Nobody yet.' }),
        el('div', { class: 'dpc-hint', text: 'Visits by people who run this script. Those who browse anonymously or have no passkey, and visits made while you browse anonymously, are not named.' }),
      ].filter(Boolean));
    },

    // ------------------------------------------------------------ report

    openReport({ userId, name, profile }) {
      const body = Modal.open(`Report a picture of ${name}`);
      if (!Social.key()) return body.replaceChildren(Social.unlockNotice());
      const items = [];
      const seen = new Set();
      const add = (element, label, srcText) => {
        const src = srcText ? parseSourceText(srcText) : null;
        const key = src ? sourceKey(src) : '';
        if (key && seen.has(element + key)) return;
        if (key) seen.add(element + key);
        items.push({ element, key, label: src ? `${label} (${sourceLabel(src)})` : label });
      };
      if (profile.pfp) add('pfp', 'Profile picture', profile.pfp_src);
      // only the banners that the profile's layout shows
      if (layoutOf(profile) === 'discord') {
        if (profile.banner_top) add('banner_top', 'Top banner', profile.banner_top_src);
      } else {
        if (profile.banner_left) add('banner_left', 'Left banner', profile.banner_left_src);
        if (profile.banner_right) add('banner_right', 'Right banner', profile.banner_right_src);
      }
      if (profile.bgm) add('bgm', 'Background music', profile.bgm_src);
      (Array.isArray(profile.highlights) ? profile.highlights : []).forEach((h, i) => { if (Number(h.post_id) > 0) add('highlight', `Highlighted post ${i + 1}`, `post #${Number(h.post_id)}`); });
      for (const m of String(profile.bio || '').matchAll(/!(post|asset)\s*#(\d+)/gi)) add('bio_embed', 'Picture in the bio', `${m[1].toLowerCase()} #${m[2]}`);
      items.push({ element: 'other', key: '', label: 'Something else' });

      const what = el('select', { class: 'dpc-select', 'aria-label': 'What do you want to report' }, items.map((it, i) => el('option', { value: String(i), text: it.label })));
      const problem = el('select', { class: 'dpc-select', 'aria-label': 'What is wrong' }, [['rating', 'Missing or wrong rating'], ['tags', 'Missing or wrong tags'], ['both', 'Rating and tags']].map(([v, t]) => el('option', { value: v, text: t })));
      const srcInput = el('input', { type: 'text', placeholder: 'post #123 or asset #123 (optional)', spellcheck: 'false' });
      const srcField = el('div', { class: 'dpc-field', style: { display: 'none' } }, el('label', { text: 'Which post or asset?' }), srcInput);
      const note = el('textarea', { maxlength: '300', placeholder: 'What is wrong? (optional)', style: { minHeight: '60px' } });
      const send = el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: 'Send report' });
      const status = el('div', { class: 'dpc-status' });
      const field = (label, input) => el('div', { class: 'dpc-field' }, el('label', { text: label }), input);
      what.addEventListener('change', () => { srcField.style.display = items[Number(what.value)].element === 'other' ? '' : 'none'; });

      send.addEventListener('click', async () => {
        const it = items[Number(what.value)];
        let src = it.key;
        if (it.element === 'other' && srcInput.value.trim()) {
          const parsed = parseSourceText(srcInput.value.trim());
          if (!parsed) return setStatus(status, 'Write it as post #123 or asset #123 (or paste the address of the post / asset page).', 'warn');
          src = sourceKey(parsed);
        }
        send.disabled = true;
        setStatus(status, 'Sending...');
        const res = await Social.call('report', { target: userId, element: it.element, problem: problem.value, src: src || undefined, note: note.value.trim() || undefined });
        send.disabled = false;
        if (res.data && res.data.ok) {
          setStatus(status, 'Report sent, thank you. The admin will look at it.', 'ok');
          send.disabled = true;
          if (src) {
            const m = /^(post|asset):(\d+)$/.exec(src);
            status.append('\nYou can help too: ', el('a', { href: m[1] === 'post' ? `/posts/${m[2]}` : `/media_assets/${m[2]}`, target: '_blank', rel: 'noopener', text: `open ${m[1]} #${m[2]}` }), ' and fix its rating and tags yourself.');
          }
        } else Social.fail(status, res);
      });

      body.append(
        el('p', { class: 'dpc-hint', text: 'Use this for pictures on this profile that have no rating or tags, or the wrong ones. The admin looks at it and can pause that person\'s profile editing for some hours so they fix it.' }),
        el('p', { class: 'dpc-status dpc-warn', text: 'Pictures that break Danbooru\'s rules (banned or illegal content) do not belong here. Report those to Danbooru\'s staff: use the report / flag button of that post, or send a dmail to the moderators.' }),
        field('What do you want to report?', what),
        srcField,
        field('What is wrong?', problem),
        field('Note', note),
        el('div', { class: 'dpc-actions' }, send),
        status
      );
    },

    // ------------------------------------------------------------ comments, shared by the profile and the feed

    /** The page buttons under a list: `d` = { page, pages }, `load(n)` shows page n. */
    drawPager(pager, d, load) {
      pager.replaceChildren();
      if (d.pages <= 1) return;
      const go = (n, label, cur, arrow) => el('button', { type: 'button', class: `dpc-btn${cur && !arrow ? ' dpc-on' : ''}`, text: label, disabled: cur, onclick: () => load(n) });
      const nums = new Set([1, d.pages]);
      for (let n = d.page - 2; n <= d.page + 2; n++) if (n >= 1 && n <= d.pages) nums.add(n);
      const sorted = [...nums].sort((a, b) => a - b);
      pager.append(go(Math.max(1, d.page - 1), '‹', d.page === 1, true));
      let last = 0;
      for (const n of sorted) {
        if (n - last > 1) pager.append(el('span', { class: 'dpc-hint', text: '…' }));
        pager.append(go(n, String(n), n === d.page));
        last = n;
      }
      pager.append(go(Math.min(d.pages, d.page + 1), '›', d.page === d.pages, true));
    },

    /**
     * One comment. `o` = { me, ownerId (the profile it is on), showProfile (the feed: "-> profile"), status (a node for messages), after() (called when the list must be drawn again) }.
     * `c.profile_id` / `c.profile_name` come with the feed.
     */
    commentNode(c, o) {
      const me = o.me;
      const profileId = c.profile_id || o.ownerId;
      const author = { name: c.author_name || `user #${c.author_id}`, pfp: c.pfp, pfp_src: c.pfp_src, pfp_shape: c.pfp_shape, bday: c.bday };
      const link = el('a', { class: 'user', href: `/users/${c.author_id}`, 'data-user-id': String(c.author_id), text: author.name });
      const to = o.showProfile ? [el('span', { class: 'dpc-hint', text: ' → ' }), el('a', { class: 'user dpc-cm-to', href: `/users/${profileId}`, 'data-user-id': String(profileId), text: c.profile_name || `user #${profileId}` })] : [];
      const acts = [];
      if (me.id && me.id !== c.author_id) {
        acts.push(el('button', { type: 'button', class: 'dpc-reveal dpc-cm-report', text: 'Report', title: 'Tell the admin about this comment', onclick: () => Social.openCommentReport(c) }));
      }
      if (me.id && (me.id === c.author_id || me.id === profileId)) {
        acts.push(el('button', { type: 'button', class: 'dpc-reveal dpc-cm-del', text: 'Delete', onclick: async () => {
          if (!confirm('Delete this comment?')) return;
          const res = await Social.call('comment/delete', { id: c.id });
          if (res.data && res.data.ok) o.after(); else Social.fail(o.status, res);
        } }));
      }
      const head = el('div', { class: 'dpc-cm-head' }, link, ...to, el('span', { class: 'dpc-hint', text: ` · ${when(c.created_at)}` }));
      acts.forEach((a) => head.append(' ', a));
      return el('div', { class: 'dpc-cm' }, avatar(author, 40), el('div', { class: 'dpc-cm-main' }, head, Emojis.follow(commentBody(c.body), c.author_id)));
    },

    /** "Report" on a comment: why, and a note. The admin reads it on the /database site and can delete the comment. */
    openCommentReport(c) {
      const body = Modal.open('Report a comment');
      if (!Social.key()) return body.replaceChildren(Social.unlockNotice());
      const why = el('select', { class: 'dpc-select', 'aria-label': 'Why do you report it' }, COMMENT_REASONS.map(([v, t]) => el('option', { value: v, text: t })));
      const note = el('textarea', { maxlength: '200', placeholder: 'Tell the admin more (optional)', style: { minHeight: '60px' } });
      const send = el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: 'Send report' });
      const status = el('div', { class: 'dpc-status' });
      send.addEventListener('click', async () => {
        send.disabled = true;
        setStatus(status, 'Sending...');
        const res = await Social.call('comment/report', { id: c.id, reason: why.value, note: note.value.trim() || undefined });
        if (res.data && res.data.ok) setStatus(status, 'Report sent, thank you. The admin will look at it.', 'ok');
        else { send.disabled = false; Social.fail(status, res); }
      });
      body.append(
        el('p', { class: 'dpc-hint', text: 'Use this for a rude or hateful comment, spam, or a picture in it that does not belong. Things that break Danbooru\'s rules (banned or illegal content) go to Danbooru\'s staff: use the report / flag button of that post, or send a dmail to the moderators.' }),
        el('blockquote', { class: 'dpc-cm-quote', text: String(c.body || '').slice(0, 300) }),
        el('div', { class: 'dpc-field' }, el('label', { text: 'Why?' }), why),
        el('div', { class: 'dpc-field' }, el('label', { text: 'Note' }), note),
        el('div', { class: 'dpc-actions' }, send),
        status
      );
    },

    // ------------------------------------------------------------ comments

    /** The comment section at the bottom of a profile. Returns null when the server does not know comments (an older Worker). */
    comments({ userId, name, own }) {
      const me = currentUser();
      const box = el('section', { class: 'dpc-comments', hidden: 'hidden' });
      const title = el('h2', { text: 'Comments' });
      const formBox = el('div', { class: 'dpc-cm-form' });
      const list = el('div', { class: 'dpc-cm-list' });
      const bar = Paging.bar((n) => load(n), COMMENTS_PER_PAGE);
      const status = el('div', { class: 'dpc-status' });
      box.append(title, formBox, status, list, bar.node);
      let page = 1;
      let formDone = false;

      const buildForm = (on) => {
        formBox.replaceChildren();
        if (!me.id) return formBox.append(el('div', { class: 'dpc-hint', text: 'Log in to Danbooru to write a comment.' }));
        if (!on && !own) return formBox.append(el('div', { class: 'dpc-hint', text: 'Comments are switched off on this profile.' }));
        if (!Social.key()) return formBox.append(Social.unlockNotice('Writing comments needs your passkey. Unlock it in "Customize Profile" first.'));
        const text = el('textarea', { maxlength: String(COMMENT_MAX * 2), placeholder: `Write something to ${name}...`, 'aria-label': 'Comment' });
        const count = el('span', { class: 'dpc-hint' });
        const send = el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: 'Post comment' });
        // Preview (2.3.0): the comment as it will look, with DText and pictures, drawn by the same code as a posted comment
        const previewBtn = el('button', { type: 'button', class: 'dpc-btn dpc-cm-preview', text: 'Preview' });
        const preview = el('div', { class: 'dpc-cm-previewbox', style: { display: 'none' } });
        previewBtn.addEventListener('click', () => {
          const v = text.value.trim();
          if (!v) { preview.style.display = 'none'; preview.replaceChildren(); return setStatus(status, 'Write something first.', 'warn'); }
          setStatus(status, '');
          preview.replaceChildren(el('div', { class: 'dpc-hint', text: 'Preview' }), Emojis.follow(commentBody(v), me.id));
          preview.style.display = 'block';
        });
        const upd = () => {
          const n = [...text.value].length;
          count.textContent = `${n}/${COMMENT_MAX}`;
          count.style.color = n > COMMENT_MAX ? '#f85149' : '';
        };
        text.addEventListener('input', upd);
        upd();
        send.addEventListener('click', async () => {
          const v = text.value.trim();
          if (!v) return setStatus(status, 'Write something first.', 'warn');
          if ([...v].length > COMMENT_MAX) return setStatus(status, `A comment can have at most ${COMMENT_MAX} characters.`, 'warn');
          if (v.split('\n').length > COMMENT_LINES) return setStatus(status, `A comment can have at most ${COMMENT_LINES} lines.`, 'warn');
          if ((v.match(/!(?:post|asset)\s*#\d+/gi) || []).length > COMMENT_EMBEDS) return setStatus(status, `A comment can have at most ${COMMENT_EMBEDS} pictures (!post #123 or !asset #123).`, 'warn');
          send.disabled = true;
          setStatus(status, 'Posting...');
          const res = await Social.call('comment', { profile_id: userId, body: v });
          send.disabled = false;
          if (res.data && res.data.ok) { text.value = ''; preview.style.display = 'none'; preview.replaceChildren(); upd(); setStatus(status, ''); load(1); } else Social.fail(status, res);
        });
        formBox.append(Emojis.bar(text), text, el('div', { class: 'dpc-hint', text: `Add up to ${COMMENT_EMBEDS} pictures with !post #123 or !asset #123 (an asset does not need tags; people who see an untagged one have to click to show it).` }), preview, el('div', { class: 'dpc-actions' }, send, previewBtn, count));
      };

      const item = (c) => Social.commentNode(c, { me, ownerId: userId, status, after: () => load(page) });

      const load = async (n) => {
        page = n;
        const res = await server('GET', `/api/comments/${userId}?page=${n}&per=${Paging.per(COMMENTS_PER_PAGE)}`);
        if (!(res.data && res.data.ok)) {
          if (!box.hidden) setStatus(status, errMsg(res), 'bad');
          return;
        }
        const d = res.data;
        // nobody wrote anything and the owner switched comments off: there is nothing to show
        if (!d.comments_on && !d.total && !own) { box.hidden = true; return; }
        box.hidden = false;
        title.textContent = d.total ? `Comments (${d.total})` : 'Comments';
        if (!formDone) { buildForm(d.comments_on); formDone = true; }
        list.replaceChildren(...(d.comments.length ? d.comments.map(item) : [el('div', { class: 'dpc-hint', text: d.comments_on ? 'No comments yet. Be the first.' : 'Comments are switched off.' })]));
        bar.draw(d);
        try { window.dispatchEvent(new Event('resize')); } catch (e) { /* ignore */ }
      };
      load(1);
      return box;
    },
  };

  // =====================================================================
  // EMOJIS (2.5.0): everybody's own (five per person) and the tag badges, written :name:
  // =====================================================================
  const EMOJI_NAME = /^(?!\d+$)(?!https?$)[a-z0-9_]{3,32}$/;

  const Emojis = {
    KEEP: 30 * 60, // seconds the list is kept on this device
    data: null, // { max, custom: Map name -> emoji, badges: Map tag -> icon }
    loading: null,
    failedAt: 0,
    held: new Map(), // user id -> promise of the set of badge tags they hold
    wanted: new Map(), // user id -> resolve, waiting to be asked about together
    allowed: new Map(), // custom emoji name -> promise of what Danbooru says about its picture
    queue: Promise.resolve(), // those are looked up one after the other
    observer: null,

    use(raw) {
      this.data = { max: raw.max, custom: new Map(raw.emojis.map((e) => [e.name, e])), badges: new Map(raw.badges) };
      return this.data;
    },

    /** The list, from this device while it is fresh. Null when there is none to be had. */
    load(force) {
      const t = Math.floor(Date.now() / 1000);
      const saved = Store.get('emojiList', null);
      if (!force && saved && saved.raw && t - saved.at < this.KEEP) return Promise.resolve(this.data && this.dataAt === saved.at ? this.data : (this.dataAt = saved.at, this.use(saved.raw)));
      if (!serverConfigured() || !Settings.get().enabled || (!force && t - this.failedAt < 300)) return Promise.resolve(null);
      if (!this.loading) {
        this.loading = server('GET', '/api/emojis').then((res) => {
          this.loading = null;
          if (res.data && res.data.ok) {
            Store.set('emojiList', { at: t, raw: res.data });
            this.dataAt = t;
            this.allowed.clear();
            return this.use(res.data);
          }
          this.failedAt = t;
          return saved && saved.raw ? this.use(saved.raw) : null;
        });
      }
      return this.loading;
    },

    holds(userId) {
      if (!this.held.has(userId)) {
        this.held.set(userId, new Promise((resolve) => {
          if (!this.wanted.size) setTimeout(() => this.askHeld(), 30);
          this.wanted.set(userId, resolve);
        }));
      }
      return this.held.get(userId);
    },

    async askHeld() {
      const batch = [...this.wanted].slice(0, 80);
      batch.forEach(([id]) => this.wanted.delete(id));
      if (this.wanted.size) setTimeout(() => this.askHeld(), 30);
      const res = await server('GET', '/api/emojis/held?ids=' + batch.map(([id]) => id).join(','));
      const ok = !!(res.data && res.data.ok);
      batch.forEach(([id, resolve]) => {
        if (!ok) this.held.delete(id);
        resolve(new Set((ok && res.data.held[id]) || []));
      });
    },

    /** The viewer's blacklist and rating settings count for custom emojis too. There can be hundreds, so one is looked up at a time. */
    mayShow(emoji) {
      if (!Guard.mayHide()) return Promise.resolve(true);
      if (!this.allowed.has(emoji.name)) {
        const turn = this.queue.then(() => pictureCtx(emoji.src, emoji.url)).catch(() => UNVERIFIED_CTX);
        this.queue = turn;
        this.allowed.set(emoji.name, turn);
      }
      return this.allowed.get(emoji.name).then((ctx) => Guard.decide(ctx).state === 'ok');
    },

    img(name, url, grey) {
      return el('img', { class: grey ? 'dpc-emoji dpc-emoji-grey' : 'dpc-emoji', src: url, alt: `:${name}:`, title: `:${name}:`, referrerpolicy: 'no-referrer', loading: 'lazy', decoding: 'async' });
    },

    /** What a :name: becomes. A badge is grey unless the writer holds it. */
    piece(name, authorId) {
      const custom = this.data.custom.get(name);
      if (custom) {
        const text = el('span', { class: 'dpc-emoji-text', text: `:${name}:` });
        this.mayShow(custom).then((yes) => { if (yes) text.replaceWith(this.img(name, custom.url)); else text.title = 'Hidden by your blacklist or rating settings'; });
        return text;
      }
      const img = this.img(name, this.data.badges.get(name), true);
      if (authorId) {
        this.holds(authorId).then((set) => {
          if (set.has(name)) img.classList.remove('dpc-emoji-grey');
          else img.title = `:${name}: (the writer does not hold this badge)`;
        });
      }
      return img;
    },

    /** Where the known :name: are in a text. Tags may contain colons themselves, so the next few colons are all tried. */
    find(str) {
      const { custom, badges } = this.data;
      const out = [];
      for (let i = str.indexOf(':'); i >= 0; i = str.indexOf(':', i + 1)) {
        for (let j = str.indexOf(':', i + 1), tries = 0; j >= 0 && j - i <= 101 && tries < 4; j = str.indexOf(':', j + 1), tries++) {
          const name = str.slice(i + 1, j).toLowerCase();
          if (/\s/.test(name)) break;
          if (custom.has(name) || badges.has(name)) {
            out.push({ start: i, end: j + 1, name });
            i = j;
            break;
          }
        }
      }
      return out;
    },

    async decorate(root, authorId) {
      if (!/:\S{1,100}:/.test(root.textContent) || !(await this.load())) return;
      const walker = document.createTreeWalker(root, 4 /* text nodes */);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        const str = node.nodeValue;
        if (!str.includes(':') || !node.parentElement || node.parentElement.closest('a, code, pre, textarea, emoji, .dpc-emoji-text')) continue;
        const parts = [];
        let last = 0;
        for (const hit of this.find(str)) {
          if (hit.start > last) parts.push(str.slice(last, hit.start));
          parts.push(this.piece(hit.name, authorId));
          last = hit.end;
        }
        if (!parts.length) continue;
        if (last < str.length) parts.push(str.slice(last));
        node.replaceWith(...parts);
      }
    },

    /** Draws the emojis of `root` now and whenever it is redrawn (Danbooru's renderer answers later). */
    follow(root, authorId) {
      let queued = false;
      const run = () => { queued = false; this.decorate(root, authorId).catch(() => {}); };
      new MutationObserver(() => { if (!queued) { queued = true; setTimeout(run, 0); } }).observe(root, { childList: true, subtree: true });
      run();
      return root;
    },

    // ------------------------------------------------------------ Danbooru's own pages

    native() {
      for (const node of $$('article.comment[data-creator-id] .content > .body, article.forum-post[data-creator-id] .content > .prose')) {
        if (node.dataset.dpcEmoji) continue;
        node.dataset.dpcEmoji = '1';
        this.follow(node, Number(node.closest('article').dataset.creatorId) || 0);
      }
    },

    watchNative() {
      if (this.observer) this.observer.disconnect();
      this.observer = null;
      if (!Settings.get().enabled || !/^\/(posts\/\d+|comments|forum_topics\/\d+|forum_posts)/.test(location.pathname)) return;
      let timer = null;
      this.native();
      this.harvest(document);
      this.observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(() => this.native(), 200); });
      this.observer.observe(document.body, { childList: true, subtree: true });
    },

    /** Danbooru's emojis as its own comment box lists them: [name, what is drawn]. */
    harvest(doc) {
      const list = $$('.dtext-editor emoji[data-name]', doc).map((n) => [n.getAttribute('data-name'), n.innerHTML]);
      if (list.length) Store.set('nativeEmojis', { at: Math.floor(Date.now() / 1000), list });
      return list;
    },

    /** Read from a comment box of the page, else remembered, else (once a week) read from the "new message" page. */
    async danbooru() {
      const here = this.harvest(document);
      if (here.length) return here;
      const saved = Store.get('nativeEmojis', null);
      if (saved && Date.now() / 1000 - saved.at < 7 * 86400) return saved.list;
      try {
        const r = await fetch('/dmails/new', { credentials: 'same-origin', headers: { Accept: 'text/html' } });
        if (r.ok) {
          const list = this.harvest(new DOMParser().parseFromString(await r.text(), 'text/html'));
          if (list.length) return list;
        }
      } catch (e) { /* the remembered list, if any */ }
      return saved ? saved.list : [];
    },

    // ------------------------------------------------------------ the picker of a comment or forum box

    bar(textarea) {
      return el('div', { class: 'dpc-emo-bar' }, el('button', { type: 'button', class: 'dpc-btn dpc-emoji-btn', text: '\u{1F642} Emojis', onclick: () => this.picker(textarea) }));
    },

    insert(textarea, name, focus = true) {
      const code = `:${name}:`;
      const start = textarea.selectionStart;
      textarea.value = textarea.value.slice(0, start) + code + textarea.value.slice(textarea.selectionEnd);
      textarea.selectionStart = textarea.selectionEnd = start + code.length;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      if (focus) textarea.focus(); // (not while the window stays open: a phone would raise its keyboard behind it)
    },

    async picker(textarea) {
      const body = Modal.popup('Emojis', el('p', { class: 'dpc-hint', text: 'Loading...' }));
      const me = currentUser();
      const [data, native, mine] = await Promise.all([this.load(), this.danbooru(), me.id ? this.holds(me.id) : new Set()]);
      const search = el('input', { type: 'search', class: 'dpc-emo-search', placeholder: 'Search emojis', 'aria-label': 'Search emojis' });
      const nativeBox = el('div', { class: 'dpc-emo-grid dpc-emo-native prose' });
      let several = !!Store.get('emojiSeveral', false);
      let added = 0;
      const toggle = el('button', { type: 'button', class: 'dpc-btn dpc-emo-several' });
      const done = el('button', { type: 'button', class: 'dpc-btn dpc-primary dpc-emo-done', text: 'Done', onclick: () => { Modal.closePopup(); textarea.focus(); } });
      const count = el('div', { class: 'dpc-status dpc-emo-count' });
      const mode = () => {
        toggle.textContent = several ? '\u2611 Pick several' : '\u2610 Pick several';
        toggle.setAttribute('aria-pressed', String(several));
        done.hidden = !several;
      };
      toggle.addEventListener('click', () => { several = !several; Store.set('emojiSeveral', several); mode(); });
      const pick = (name, face) => el('button', { type: 'button', class: 'dpc-emo-pick', title: `:${name}:`, 'data-name': name, onclick: () => {
        if (!several) Modal.closePopup();
        this.insert(textarea, name, !several);
        if (several) setStatus(count, `${++added} added`, 'ok');
      } }, face);
      const customGrid = Paging.list('dpc-emo-grid dpc-emo-custom', (names) => names.map((name) => pick(name, this.piece(name, 0))));
      const badgeGrid = Paging.list('dpc-emo-grid dpc-emo-badges', (names) => names.map((name) => pick(name, this.img(name, data.badges.get(name), !mine.has(name)))));
      const draw = () => {
        const q = search.value.trim().toLowerCase().replace(/^:|:$/g, '');
        const match = (name) => !q || name.toLowerCase().includes(q);
        const own = (name) => data.custom.get(name).owner_id === me.id;
        const custom = data ? [...data.custom.keys()].filter(match).sort((a, b) => own(b) - own(a) || a.localeCompare(b)) : [];
        const tags = data ? [...data.badges.keys()].filter(match).sort((a, b) => mine.has(b) - mine.has(a) || a.localeCompare(b)) : [];
        nativeBox.replaceChildren(...native.filter(([name]) => match(name)).map(([name, html]) => {
          const face = el('emoji', { 'data-name': name, 'data-mode': 'inline' });
          face.innerHTML = html;
          return pick(name, face);
        }));
        customGrid.set(custom);
        badgeGrid.set(tags);
      };
      search.addEventListener('input', draw);
      const section = (title, box, extra) => el('div', { class: 'dpc-emo-section' }, el('div', { class: 'dpc-label', text: title }), box, extra || '');
      mode();
      body.replaceChildren(
        search,
        el('div', { class: 'dpc-emo-head' }, toggle, count, done),
        section('Danbooru', nativeBox),
        section('Custom', customGrid.box, el('div', {}, customGrid.node, el('button', { type: 'button', class: 'dpc-reveal dpc-emo-manage', text: 'Add or change your own', onclick: () => this.manage((title, ...content) => Modal.popup(title, ...content)) }))),
        section('Badges (in colour: the ones you hold)', badgeGrid.box, badgeGrid.node)
      );
      draw();
    },

    // ------------------------------------------------------------ "My emojis"

    call(path, body) {
      const me = currentUser();
      return server('POST', `/api/emoji/${path}`, { user_id: me.id, user_name: me.name || undefined, passkey: Social.key() || undefined, ...body });
    },

    async manage(show = (title, ...content) => Modal.open(title, ...content)) {
      const body = show('My emojis', el('p', { class: 'dpc-hint', text: 'Loading...' }));
      const me = currentUser();
      if (!me.id || !Social.key()) return body.replaceChildren(Social.unlockNotice('Your own emojis need your passkey. Unlock it in "Customize Profile" first.'));
      const status = el('div', { class: 'dpc-status' });
      const failed = (res) => { const p = Social.problem(res); setStatus(status, p || errMsg(res), 'bad'); };
      const draw = async () => {
        const data = await this.load(true);
        if (!data) return body.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: 'The emoji list could not be loaded. Try again later.' }));
        const mine = [...data.custom.values()].filter((e) => e.owner_id === me.id);
        const row = (old) => {
          const name = el('input', { type: 'text', class: 'dpc-emo-name', maxlength: '34', placeholder: 'name', 'aria-label': 'Emoji name', value: old ? old.name : '' });
          const source = el('input', { type: 'text', class: 'dpc-emo-src', placeholder: 'post #123 or asset #123', 'aria-label': 'Picture', value: old ? old.src.replace(':', ' #') : '' });
          const save = el('button', { type: 'button', class: 'dpc-btn dpc-primary', text: old ? 'Save' : 'Add' });
          save.addEventListener('click', async () => {
            const wanted = name.value.trim().toLowerCase().replace(/^:|:$/g, '');
            if (!EMOJI_NAME.test(wanted)) return setStatus(status, 'A name is 3 to 32 letters, numbers or _ (not only numbers).', 'warn');
            save.disabled = true;
            setStatus(status, 'Saving...');
            const found = await resolveSource(source.value, 'image', 'Picture');
            let problem = found.ok ? null : found.message;
            if (!problem && found.info.rating && !['g', 's'].includes(found.info.rating)) problem = 'An emoji must be general or sensitive.';
            if (problem) { save.disabled = false; return setStatus(status, problem, 'warn'); }
            const res = await this.call('save', { name: wanted, old_name: old ? old.name : undefined, url: found.url, src: sourceKey(found.src), animated: found.info.kind === 'animated' });
            save.disabled = false;
            if (!(res.data && res.data.ok)) return failed(res);
            setStatus(status, `Saved. Write :${wanted}: in a comment or the forum.`, 'ok');
            draw();
          });
          const del = old ? el('button', { type: 'button', class: 'dpc-btn dpc-emo-del', text: 'Delete', onclick: async () => {
            if (!confirm(`Delete the emoji :${old.name}: ?`)) return;
            const res = await this.call('delete', { name: old.name });
            if (!(res.data && res.data.ok)) return failed(res);
            setStatus(status, '');
            draw();
          } }) : '';
          return el('div', { class: 'dpc-emo-row' }, old ? this.img(old.name, old.url) : el('span', { class: 'dpc-emoji' }), name, source, save, del);
        };
        body.replaceChildren(
          el('div', { class: 'dpc-hint', text: `Up to ${data.max} of your own. Everybody running the script sees them as :name:. The picture is a post or an asset, general or sensitive only (tag an asset first). Animated ones are for Contributor and above.` }),
          el('div', { class: 'dpc-label', text: `Yours (${mine.length}/${data.max})` }),
          ...mine.map(row),
          mine.length < data.max ? row(null) : '',
          status
        );
      };
      await draw();
    },
  };

  // =====================================================================
  // THE FORUM (2.4.0)
  // =====================================================================
  // Members only: every call carries the passkey. Topics are DText like Danbooru's own forum. A post can quote another one and can
  // @mention people; "Mentions" lists those and jumps to the post. The admin pins, locks and deletes on the /database site.

  const FORUM_BODY_MAX = 8000;
  const FORUM_CATEGORIES = [['general', 'General'], ['updates', 'Updates'], ['suggestions', 'Suggestions'], ['bugs', 'Bugs']];
  const categoryName = (key) => (FORUM_CATEGORIES.find((c) => c[0] === key) || FORUM_CATEGORIES[0])[1];
  const prettyName = (name) => String(name || '').replace(/([^_])_+(?=[^_])/g, '$1 ');

  /** A post without its quotes, so that quoting does not nest (Danbooru does the same). */
  function withoutQuotes(text) {
    const tag = /\[(\/?)quote\]/gi;
    const str = String(text || '');
    let out = '';
    let depth = 0;
    let last = 0;
    let m;
    while ((m = tag.exec(str))) {
      if (depth === 0) out += str.slice(last, m.index);
      depth = Math.max(0, depth + (m[1] ? -1 : 1));
      last = m.index + m[0].length;
    }
    if (depth === 0) out += str.slice(last);
    return out.replace(/\n{3,}/g, '\n\n').trim();
  }

  const quoteOf = (name, body) => `[quote]\n${prettyName(name)} said:\n\n${withoutQuotes(body)}\n[/quote]\n\n`;

  /** A post: the text as typed at once, then what Danbooru makes of it (mentions linked, pictures under the blacklist and rating guard). */
  function forumBody(text) {
    const box = el('div', { class: 'dpc-cm-body dpc-forum-text' }, el('span', { text }));
    box.dpcDone = renderDTextTurn(text, { embeds: true, mentions: true }).then(async (html) => {
      if (html === null) return;
      box.classList.add('dpc-cm-dtext', 'prose');
      box.innerHTML = html;
      await enhanceEmbeds(box, { guard: true, unrated: true });
    }).catch(() => {});
    return box;
  }

  const Forum = {
    view: null, // the part of the window the current list or topic is drawn in
    tabs: null,
    unread: 0,
    turn: 0, // counts the views opened: an answer that arrives after another view was opened is dropped

    call(path, body) {
      const me = currentUser();
      return server('POST', `/api/forum/${path}`, { user_id: me.id, user_name: me.name || undefined, passkey: Social.key() || undefined, ...body });
    },

    errorText(res) {
      if (res.status === 404 && res.data && res.data.error === 'not_found') return 'The server does not have the forum yet. It needs the 2.4.0 update.';
      return Social.problem(res) ? 'The forum needs your passkey. Unlock it in "Customize Profile" first.' : errMsg(res);
    },

    /** Writes the number of posts that mention you on the "Forum" button, and a dot on the group button. */
    setUnread(n) {
      this.unread = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
      $$('.dpc-nav-forum').forEach((a) => { a.textContent = this.unread ? `Forum (${this.unread})` : 'Forum'; });
      $$('.dpc-nav-group').forEach((a) => a.classList.toggle('dpc-nav-dot', !!this.unread));
      $$('.dpc-forum-mentions-tab').forEach((b) => { b.textContent = this.unread ? `Mentions (${this.unread})` : 'Mentions'; });
    },

    /** Asks for that number at most every 5 minutes. */
    async refreshUnread() {
      const me = currentUser();
      if (!me.id || !serverConfigured() || !Settings.get().enabled || !Social.key()) return;
      const t = Math.floor(Date.now() / 1000);
      const saved = Store.get('forumUnread', null);
      const mine = saved && saved.user === me.id && Number.isFinite(saved.n);
      if (mine) this.setUnread(saved.n);
      if (mine && t - (Number(saved.at) || 0) < 300) return;
      try {
        const res = await Forum.call('unread', {});
        if (res.data && res.data.ok) this.saveUnread(res.data.unread);
      } catch (e) { /* the number is a nicety */ }
    },

    saveUnread(n) {
      Store.set('forumUnread', { user: currentUser().id, n, at: Math.floor(Date.now() / 1000) });
      this.setUnread(n);
    },

    // ------------------------------------------------------------ the window

    open() {
      const tab = (cls, text, fn) => el('button', { type: 'button', class: `dpc-btn ${cls}`, text, onclick: fn });
      this.tabs = el('div', { class: 'dpc-actions dpc-tabs' },
        tab('dpc-forum-topics-tab', 'Topics', () => this.showList(1)),
        tab('dpc-forum-mentions-tab', 'Mentions', () => this.showFeed('mentions', 1)),
        tab('dpc-forum-mine-tab', 'My posts', () => this.showFeed('mine', 1)),
        tab('dpc-forum-new-tab dpc-primary', 'New topic', () => this.showNew()));
      this.view = el('div', { class: 'dpc-forum' });
      const body = Modal.open('Forum');
      body.parentElement.classList.add('dpc-modal-wide');
      if (!serverConfigured()) return body.append(el('p', { text: 'The script does not know its server yet. Put your server address in CONFIG.SERVER (see the setup guide).' }));
      if (!currentUser().id) return body.append(el('p', { text: 'Log in to Danbooru first.' }));
      if (!Social.key()) return body.append(Social.unlockNotice('The forum is for verified members. Unlock your passkey in "Customize Profile" first.'));
      body.append(this.tabs, this.view);
      this.setUnread(this.unread);
      this.showList(1);
    },

    /** Starts a view: marks its tab, shows "Loading". Returns a test for "is this still the view that was asked for". */
    begin(tabClass) {
      const turn = ++this.turn;
      $$('button', this.tabs).forEach((b) => b.classList.toggle('dpc-on', !!tabClass && b.classList.contains(tabClass)));
      this.view.replaceChildren(el('p', { class: 'dpc-hint', text: 'Loading...' }));
      return () => turn === this.turn && this.view.isConnected;
    },

    failed(res) {
      this.view.replaceChildren(el('p', { class: 'dpc-status dpc-bad', text: Forum.errorText(res) }));
    },

    userLink(id, name) {
      return el('a', { class: 'user', href: `/users/${id}`, 'data-user-id': String(id), text: name || `user #${id}` });
    },

    async showList(page, category = this.category || '') {
      this.category = category;
      const current = this.begin('dpc-forum-topics-tab');
      const res = await Forum.call('list', { page, category: category || undefined, per: Paging.per() });
      if (!current()) return;
      if (!(res.data && res.data.ok)) return this.failed(res);
      const d = res.data;
      this.saveUnread(d.unread);
      const filter = el('select', { class: 'dpc-select', 'aria-label': 'Category' }, [['', 'All categories'], ...FORUM_CATEGORIES].map(([v, t]) => el('option', { value: v, text: t })));
      filter.value = category;
      filter.addEventListener('change', () => this.showList(1, filter.value));
      const rows = d.topics.map((t) => {
        const title = el('a', { href: '#', class: 'dpc-forum-title', text: t.title, onclick: (e) => { e.preventDefault(); this.showTopic({ topic_id: t.id }); } });
        const marks = [t.sticky ? el('span', { class: 'dpc-forum-mark', text: 'Pinned' }) : null, t.locked ? el('span', { class: 'dpc-forum-mark', text: 'Locked' }) : null];
        const replies = Math.max(0, t.posts - 1);
        const info = el('div', { class: 'dpc-hint' },
          `${categoryName(t.category)} · ${replies} repl${replies === 1 ? 'y' : 'ies'} · by `, this.userLink(t.author_id, t.author_name),
          ' · last ', this.userLink(t.last_user_id, t.last_user_name), `, ${when(t.updated_at)}`);
        return el('div', { class: `dpc-forum-row${t.sticky ? ' dpc-forum-pinned' : ''}` }, el('div', {}, marks.filter(Boolean), title), info);
      });
      const bar = Paging.bar((n) => this.showList(n, category));
      this.view.replaceChildren(filter, el('div', {}, rows.length ? rows : el('div', { class: 'dpc-hint', text: 'No topics here yet.' })), bar.node);
      bar.draw(d);
    },

    /**
     * A box to write a post in, with preview. What is typed is kept on this browser until it was sent, so closing the window by
     * accident loses nothing. `o` = { draft (key), value, label, button, send(text) -> answer, done(answer), cancel() }.
     */
    editor(o) {
      const key = `forumDraft:${currentUser().id}:${o.draft}`;
      const text = el('textarea', { placeholder: o.label, 'aria-label': o.label });
      text.value = Store.get(key, '') || o.value || '';
      const count = el('span', { class: 'dpc-hint' });
      const status = el('div', { class: 'dpc-status' });
      const preview = el('div', { class: 'dpc-cm-previewbox', style: { display: 'none' } });
      const send = el('button', { type: 'button', class: 'dpc-btn dpc-primary dpc-forum-send', text: o.button });
      const upd = () => {
        const n = [...text.value].length;
        count.textContent = `${n}/${FORUM_BODY_MAX}`;
        count.style.color = n > FORUM_BODY_MAX ? '#f85149' : '';
      };
      const remember = () => { upd(); if (text.value && text.value !== o.value) Store.set(key, text.value); else Store.del(key); };
      text.addEventListener('input', remember);
      upd();
      const previewBtn = el('button', { type: 'button', class: 'dpc-btn dpc-forum-preview', text: 'Preview', onclick: () => {
        const v = text.value.trim();
        preview.style.display = v ? 'block' : 'none';
        preview.replaceChildren(...(v ? [el('div', { class: 'dpc-hint', text: 'Preview' }), Emojis.follow(forumBody(v), currentUser().id)] : []));
      } });
      send.addEventListener('click', async () => {
        const v = text.value.trim();
        if (!v) return setStatus(status, 'Write something first.', 'warn');
        send.disabled = true;
        setStatus(status, 'Sending...');
        const res = await o.send(v);
        send.disabled = false;
        if (!(res.data && res.data.ok)) return setStatus(status, Forum.errorText(res), 'bad');
        Store.del(key);
        setStatus(status, '');
        o.done(res.data);
      });
      const cancel = o.cancel ? el('button', { type: 'button', class: 'dpc-btn', text: 'Cancel', onclick: () => { Store.del(key); o.cancel(); } }) : null;
      const box = el('div', { class: 'dpc-forum-editor' }, Emojis.bar(text), text,
        el('div', { class: 'dpc-hint', text: 'DText works as on Danbooru. Add pictures with !post #123 or !asset #123 (up to 4). @name mentions somebody.' }),
        preview, el('div', { class: 'dpc-actions' }, [send, previewBtn, cancel, count].filter(Boolean)), status);
      box.dpcText = text;
      box.dpcChanged = remember;
      return box;
    },

    showNew() {
      this.begin('dpc-forum-new-tab');
      const draftKey = `forumDraft:${currentUser().id}:title`;
      const title = el('input', { type: 'text', maxlength: '120', placeholder: 'Title', 'aria-label': 'Title' });
      title.value = Store.get(draftKey, '') || '';
      title.addEventListener('input', () => Store.set(draftKey, title.value));
      const category = el('select', { class: 'dpc-select', 'aria-label': 'Category' }, FORUM_CATEGORIES.map(([v, t]) => el('option', { value: v, text: t })));
      if (this.category) category.value = this.category;
      this.view.replaceChildren(title, category, this.editor({
        draft: 'new',
        label: 'First post',
        button: 'Create topic',
        send: (body) => Forum.call('create', { title: title.value, category: category.value, body }),
        done: (d) => { Store.del(draftKey); this.showTopic({ topic_id: d.topic_id }); },
      }));
    },

    /** `where` = { topic_id, page } or { post_id } (jump to that post) or { topic_id, last: true }. */
    async showTopic(where) {
      const current = this.begin('');
      const res = await Forum.call('topic', { ...where, per: Paging.per() });
      if (!current()) return;
      if (!(res.data && res.data.ok)) return this.failed(res);
      const d = res.data;
      const me = currentUser();
      const t = d.topic;
      const jump = where.post_id || where.scroll || null;
      let reply = null;
      const again = () => this.showTopic({ topic_id: t.id, page: d.page });
      const posts = d.posts.map((p) => {
        const author = { name: p.author.name || `user #${p.author.id}`, pfp: p.author.pfp, pfp_src: p.author.pfp_src, pfp_shape: p.author.pfp_shape, bday: p.author.bday };
        const content = Emojis.follow(el('div', {}, forumBody(p.body)), p.author.id);
        const head = el('div', { class: 'dpc-cm-head' }, this.userLink(p.author.id, author.name),
          el('span', { class: 'dpc-hint', text: ` · ${when(p.created_at)}${p.edited_at ? ' · edited' : ''} · #${p.number}` }));
        const act = (cls, text, fn) => head.append(' ', el('button', { type: 'button', class: `dpc-reveal ${cls}`, text, onclick: fn }));
        if (!t.locked) {
          act('dpc-forum-quote', 'Quote', () => {
            if (!reply) return;
            const area = reply.dpcText;
            area.value = `${area.value ? area.value.replace(/\n*$/, '\n\n') : ''}${quoteOf(author.name, p.body)}`;
            reply.dpcChanged();
            area.focus();
            if (typeof reply.scrollIntoView === 'function') reply.scrollIntoView({ block: 'nearest' });
          });
        }
        if (p.author.id === me.id && !t.locked) {
          act('dpc-forum-edit', 'Edit', () => {
            const before = [...content.childNodes];
            content.replaceChildren(this.editor({
              draft: `edit:${p.id}`,
              value: p.body,
              label: 'Your post',
              button: 'Save',
              send: (body) => Forum.call('edit', { post_id: p.id, body }),
              done: () => this.showTopic({ topic_id: t.id, page: d.page, scroll: p.id }),
              cancel: () => content.replaceChildren(...before),
            }));
          });
          act('dpc-forum-delete', 'Delete', async () => {
            if (!confirm(p.first ? 'Delete this topic?' : 'Delete this post?')) return;
            const r = await Forum.call('delete', { post_id: p.id });
            if (!(r.data && r.data.ok)) return alert(Forum.errorText(r));
            if (r.data.topic_deleted) this.showList(1); else again();
          });
        }
        const node = el('div', { class: 'dpc-cm dpc-forum-post', 'data-post': String(p.id) }, avatar(author, 40), el('div', { class: 'dpc-cm-main' }, head, content));
        if (p.id === jump) node.classList.add('dpc-forum-target');
        return node;
      });
      const back = el('a', { href: '#', class: 'dpc-forum-back', text: '‹ All topics', onclick: (e) => { e.preventDefault(); this.showList(1); } });
      const head = el('h3', { class: 'dpc-forum-head', text: t.title });
      const info = el('div', { class: 'dpc-hint', text: `${categoryName(t.category)}${t.sticky ? ' · pinned' : ''}${t.locked ? ' · locked' : ''}` });
      const pager = () => {
        const p = el('div', { class: 'dpc-pager' });
        Social.drawPager(p, d, (n) => this.showTopic({ topic_id: t.id, page: n }));
        return p;
      };
      reply = t.locked ? null : this.editor({
        draft: `topic:${t.id}`,
        label: 'Write a reply',
        button: 'Post reply',
        send: (body) => Forum.call('reply', { topic_id: t.id, body }),
        done: (r) => this.showTopic({ post_id: r.post_id }),
      });
      const bar = Paging.bar((n) => this.showTopic({ topic_id: t.id, page: n }));
      bar.draw(d);
      this.view.replaceChildren(back, head, info, pager(), ...posts, bar.node, reply || el('div', { class: 'dpc-hint', text: 'This topic is locked.' }));
      const target = jump && $(`.dpc-forum-post[data-post="${jump}"]`, this.view);
      if (target) {
        // the posts grow while they are drawn, so the jump is made once they have their height
        await Promise.all($$('.dpc-forum-text', this.view).map((n) => n.dpcDone));
        if (current() && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start' });
      }
    },

    /** "Mentions" (who quoted or @mentioned you) and "My posts": a click jumps to the post. */
    async showFeed(kind, page) {
      const current = this.begin(kind === 'mine' ? 'dpc-forum-mine-tab' : 'dpc-forum-mentions-tab');
      const res = await Forum.call(kind, { page, per: Paging.per() });
      if (!current()) return;
      if (!(res.data && res.data.ok)) return this.failed(res);
      const d = res.data;
      if (kind === 'mentions') this.saveUnread(0);
      const rows = d.items.map((it) => {
        const go = el('a', { href: '#', class: 'dpc-forum-title', text: it.title, onclick: (e) => { e.preventDefault(); this.showTopic({ post_id: it.post_id }); } });
        const who = kind === 'mine'
          ? el('div', { class: 'dpc-hint', text: when(it.created_at) })
          : el('div', { class: 'dpc-hint' }, this.userLink(it.author.id, it.author.name), ` ${it.kind === 'quote' ? 'quoted' : 'mentioned'} you · ${when(it.created_at)}`);
        const row = el('div', { class: 'dpc-forum-row' }, el('div', {}, it.fresh ? el('span', { class: 'dpc-forum-mark', text: 'New' }) : null, go), who, el('div', { class: 'dpc-forum-excerpt', text: it.excerpt }));
        return row;
      });
      const bar = Paging.bar((n) => this.showFeed(kind, n));
      this.view.replaceChildren(el('div', {}, rows.length ? rows : el('div', { class: 'dpc-hint', text: kind === 'mine' ? 'You have not written in the forum yet.' : 'Nobody has quoted or mentioned you yet.' })), bar.node);
      bar.draw(d);
    },
  };

  // =====================================================================
  // START
  // =====================================================================

  /** A page on donmai.us that is not Danbooru (it has no navigation bar): what was added at document start is taken away again, so the page is left alone. */
  function leaveAlone() {
    NameStyles.stopEarly();
    for (const a of document.querySelectorAll('a[data-dpc-nm]')) NameStyles.unpaint(a);
    for (const id of ['dpc-style', 'dpc-name-rules', 'dpc-rank-colors']) {
      const n = document.getElementById(id);
      if (n) n.remove();
    }
  }

  function init() {
    try {
      if (!isDanbooruSite()) {
        if (isDanbooruHost()) leaveAlone();
        return;
      }
      injectStyles();
      applyShape();
      applyGuardMode();
      NativeBlacklist.follow();
      installNav();
      NameStyles.start();
      if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('Customize Profile', openCustomizer);
        GM_registerMenuCommand('Customizer setting', openSettings);
        GM_registerMenuCommand('Badge Requests', openBadgeRequests);
        GM_registerMenuCommand('Profile Update Requests', () => openProfileRequests());
        GM_registerMenuCommand('Comments', openCommentFeed);
        GM_registerMenuCommand('Forum', () => Forum.open());
        GM_registerMenuCommand('My emojis', () => Emojis.manage());
      }
      initProfilePage();
      Emojis.watchNative();
      EditorMode.sync().catch(() => {});
      AssetPage.init();
    } catch (e) {
      console.error('[Profile Customizer]', e);
    }
  }

  /**
   * Instant load (2.3.0): what needs no finished page runs right away, at document start. The rest waits for the page, as before (init). Safe to run more than once.
   */
  function early() {
    try {
      if (!isDanbooruHost()) return;
      if (!document.documentElement) { // some managers start before even the root element exists: wait for it
        const wait = new MutationObserver(() => { if (document.documentElement) { wait.disconnect(); early(); } });
        wait.observe(document, { childList: true });
        return;
      }
      injectStyles();
      NameStyles.early();
    } catch (e) {
      console.error('[Profile Customizer]', e);
    }
  }

  early();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
  document.addEventListener('turbo:load', init);
})();
