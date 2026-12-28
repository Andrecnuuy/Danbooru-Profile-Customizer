// jsdom harness: runs the userscript against a fake Danbooru page, talking to the REAL worker code (with a fake D1).
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import worker from '../../server/src/index.js';
import { MockDanbooru, makeEnv } from '../../server/test/helpers.mjs';

const SCRIPT = readFileSync(new URL('../danbooru-profile-customizer.user.js', import.meta.url), 'utf8').replace('YOUR-SUBDOMAIN', 'test');
const md5 = (n) => n.toString(16).padStart(2, '0').repeat(16);
const cdn = (variant, hex, ext) => `https://cdn.donmai.us/${variant}/${hex.slice(0, 2)}/${hex.slice(2, 4)}/${hex}.${ext}`;

// What the fake Danbooru knows about posts and assets.
const POSTS = {
  35: { ext: 'jpg', w: 800, h: 600 },
  36: { ext: 'mp4', w: 1280, h: 720 },
  37: { ext: 'zip', w: 600, h: 600 },
  38: { ext: 'gif', w: 500, h: 500 },
  39: { ext: 'png', w: 400, h: 400 },
  // md5 = the byte repeated, so these are the "cc..", "dd..", "ee.." files of the animated-image tests
  204: { ext: 'webp', w: 400, h: 400 },
  221: { ext: 'png', w: 400, h: 400 },
  238: { ext: 'png', w: 400, h: 400 },
  // animated pictures of different sizes, for the icon tests (2.3.0): a small GIF, a big GIF, an animated WebP, an animated PNG, a still WebP, a GIF whose size Danbooru does not say
  301: { ext: 'gif', w: 100, h: 100, size: 500000 },
  302: { ext: 'gif', w: 500, h: 500, size: 8000000 },
  303: { ext: 'webp', w: 100, h: 100, size: 400000, duration: 2 },
  304: { ext: 'png', w: 100, h: 100, size: 300000, duration: 1.2 },
  305: { ext: 'webp', w: 100, h: 100, size: 100000 },
  306: { ext: 'gif', w: 100, h: 100, size: null },
};
const ASSETS = { 7: { ext: 'webm', w: 640, h: 360 }, 8: { ext: 'jpg', w: 300, h: 300 } };
// Files Danbooru reports as animated (a duration), looked up by md5: an animated WebP and an animated PNG.
export const ANIMATED_MD5 = { ['cc'.repeat(16)]: { ext: 'webp', duration: 3.2 }, ['dd'.repeat(16)]: { ext: 'png', duration: 1.5 }, ['ee'.repeat(16)]: { ext: 'png', duration: null } };

function mediaAsset(id, spec) {
  const hex = md5(id);
  const variants = [{ type: '720x720', url: cdn('720x720', hex, 'webp'), file_ext: 'webp' }, { type: '360x360', url: cdn('360x360', hex, 'jpg'), file_ext: 'jpg' }];
  if (spec.ext === 'zip') variants.push({ type: 'sample', url: cdn('sample', hex, 'webm').replace(hex, 'sample-' + hex), file_ext: 'webm' });
  variants.push({ type: 'original', url: cdn('original', hex, spec.ext), file_ext: spec.ext });
  return { id, md5: hex, file_ext: spec.ext, image_width: spec.w, image_height: spec.h, file_size: spec.size === undefined ? 150000 : spec.size, duration: spec.duration ?? (['mp4', 'webm', 'zip'].includes(spec.ext) ? 4 : null), variants };
}

export function pageHtml({ userId, name = 'someone', currentUserId = 1371593, currentUserName = 'andrecnuuy', flags, apiRow = false, statRows = {}, joined = '2020-01-01' }) {
  const more = Object.entries(statRows).map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('');
  return `<!doctype html><html><head><meta name="csrf-token" content="tok"></head>
<body data-current-user-id="${currentUserId}" data-current-user-name="${currentUserName}">
<header><nav id="main-menu"><a class="py-1 current" href="/posts">Posts</a><a class="py-1" href="/comments">Comments</a><a class="py-1" href="/forum_topics">Forum</a><a class="py-1" href="#">More »</a></nav></header>
<div id="page"><div id="c-users"><div id="a-show"><div>
  <h1><a class="user-contributor" href="/users/${userId}">${name}</a></h1>
  <div><h2>Statistics</h2><table class="user-statistics"><tbody>
    <tr><th>User ID</th><td>${userId}</td></tr><tr><th>Join Date</th><td>${joined}</td></tr>
    <tr><th>Level</th><td>Contributor</td></tr>${flags === undefined ? '' : `<tr><th>Flags</th><td><a href="/post_flags">${flags}</a></td></tr>`}<tr><th>Feedback</th><td>0</td></tr>${more}${apiRow ? `<tr><th>API Key</th><td><a href="/users/${userId}/api_keys">View</a> (<a href="/wiki_pages/help:api">help</a>)</td></tr>` : ''}</tbody></table></div>
  <div class="user-uploads"><h2>Uploads</h2></div>
</div></div></div></div></body></html>`;
}

export const SECRET = 'harness-admin-secret-harness-123456';

export async function setup({ userId, name, level = 35, currentUserId = 1371593, currentUserName = 'andrecnuuy', path, settings, storage = {}, playBlocksSound = false, profile, before, mode = 'bot', host = 'danbooru.donmai.us', nativeFlags, apiRow, ownFlags, markup, blacklist, postData = {}, assetSeeds, statRows, joined, counts, feedback, names = {}, rememberKey, oldServer, related, reports, reportMode = 'json', tagInfo = {}, fastPace, editor, on, prep, census, update, nameChanges, levels = {}, dtextDown, usersFail = 0 }) {
  // mode 'manual' = the admin / agent script hands out passkeys; 'bot' = the Worker dmails them (old flow).
  // `on` = another page of a setup that was made before: the same Worker and database (what a second browser sees).
  const env = on ? on.env : mode === 'manual' ? makeEnv({ VERIFY_MODE: 'manual', ADMIN_SECRET: SECRET }) : makeEnv();
  const danbooru = new MockDanbooru();
  danbooru.add(500, 'plain_member', 20, 'Member');
  danbooru.add(600, 'big_contributor', 35, 'Contributor');
  danbooru.add(userId, name || 'someone', level, level >= 35 ? 'Contributor' : 'Member');
  danbooru.install();

  const dom = new JSDOM(markup || pageHtml({ userId, name, currentUserId, currentUserName, flags: nativeFlags, apiRow, statRows, joined }), {
    url: `https://${host}${path || '/users/' + userId}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  const log = { server: [], danbooru: [], plays: [], alerts: [], update: [] };
  const flags = { playBlocksSound }; // tests can flip this while the page is open

  // --- Tampermonkey API ---
  const store = new Map(Object.entries(storage));
  if (settings) store.set('settings', settings);
  w.GM_getValue = (k) => store.get(k);
  w.GM_setValue = (k, v) => { store.set(k, v); };
  w.GM_deleteValue = (k) => { store.delete(k); };
  w.GM_registerMenuCommand = () => {};
  // The version button (2.2.1): `update` = { url, mine?, reply } gives the script an update address (and the version the manager says it runs), and answers the request for the
  // first lines of the newest script at that address: reply = { status, text } (status 0 = no answer), or a function of the request returning that.
  if (update) w.GM_info = { script: { ...(update.mine ? { version: update.mine } : {}), downloadURL: update.url } };
  w.GM_xmlhttpRequest = (opts) => {
    const hit = update && (opts.url === update.url ? update : update.alt && opts.url === update.alt.url ? update.alt : null); // `alt`: a second address that answers differently
    if (hit) {
      log.update.push({ method: opts.method, headers: opts.headers || {}, url: opts.url });
      const r = typeof hit.reply === 'function' ? hit.reply(opts) : hit.reply;
      Promise.resolve().then(() => (r.status === 0 ? opts.onerror() : opts.onload({ status: r.status, responseText: r.text || '' })));
      return;
    }
    const u = new URL(opts.url);
    log.server.push({ method: opts.method, path: u.pathname, ...(u.search ? { search: u.search } : {}), body: opts.data ? JSON.parse(opts.data) : null });
    const req = new Request('https://server.test' + u.pathname + u.search, {
      method: opts.method,
      headers: { 'cf-connecting-ip': '9.9.9.9', ...(opts.headers || {}) },
      body: opts.data,
    });
    worker.fetch(req, env, { waitUntil() {} }).then(async (res) => {
      let text = await res.text();
      if (oldServer) {
        // a Worker from before 1.6.0: no medals in the profile answer, no badge routes
        if (/^\/api\/(badges|scan)$/.test(u.pathname)) return opts.onload({ status: 404, responseText: JSON.stringify({ ok: false, error: 'not_found' }) });
        if (/^\/api\/profile\/\d+$/.test(u.pathname)) { const j = JSON.parse(text); delete j.badges; delete j.medal_defs; delete j.tag_badges; text = JSON.stringify(j); }
        if (/^\/api\/(tag-badges?|bur|medals)(\/|$)/.test(u.pathname)) return opts.onload({ status: 404, responseText: JSON.stringify({ ok: false, error: 'not_found' }) });
        // ... and from before 1.9.0: no names, friends, comments or social routes
        if (/^\/api\/(names|friends|comments|social)(\/|$)/.test(u.pathname)) return opts.onload({ status: 404, responseText: JSON.stringify({ ok: false, error: 'not_found' }) });
        if (u.pathname === '/api/me') { const j = JSON.parse(text); delete j.tag_badges; text = JSON.stringify(j); }
      }
      opts.onload({ status: res.status, responseText: text });
    }, () => opts.onerror());
  };

  // --- Danbooru's own endpoints, as seen from the page ---
  w.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    log.danbooru.push({ url, method: init.method || 'GET', body: init.body ? String(init.body) : undefined });
    const ok = (body, type) => ({ ok: true, status: 200, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), headers: { get: () => type } });
    const missing = { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    let m;
    if ((m = /^\/posts\/(\d+)\.json$/.exec(url))) {
      const spec = POSTS[Number(m[1])];
      if (!spec) return missing;
      const ma = mediaAsset(Number(m[1]), spec);
      const extra = postData[Number(m[1])]; // tags / rating / score of a post, only when a test gives them (the script treats the rest as unknown)
      return ok({ id: Number(m[1]), md5: ma.md5, file_ext: spec.ext, file_url: ma.variants.at(-1).url, large_file_url: ma.variants[0].url, media_asset: ma, ...(extra ? { tag_string: extra.tags || '', rating: extra.rating || 'g', score: extra.score ?? 0, fav_count: extra.favs ?? 0 } : {}) });
    }
    // medals: how many posts a search finds, who gave positive feedback, and the names of those users (all only when a test gives them)
    if ((m = /^\/counts\/posts\.json\?tags=(.*)$/.exec(url))) {
      const search = decodeURIComponent(m[1]);
      const n = typeof counts === 'function' ? counts(search) : counts ? counts[search] : undefined;
      return n === undefined || n === null ? missing : ok({ counts: { posts: n } });
    }
    // tag badges (1.7.0): the related tags of user:NAME, the category of a tag, and the uploader report of a tag (rows: [{ id, name, count }])
    if ((m = /^\/related_tag\.json\?search%5Bquery%5D=([^&]*)&search%5Bcategory%5D=(\d)/.exec(url))) {
      if (!related) return missing;
      const CAT_NAMES = { 0: 'general', 1: 'artist', 3: 'copyright', 4: 'character', 5: 'meta' }; // Danbooru's category numbers
      const query = decodeURIComponent(m[1]);
      const list = typeof related === 'function' ? related(query, Number(m[2])) : related[CAT_NAMES[Number(m[2])]];
      if (!list) return missing;
      // like Danbooru: every tag with its size (post_count) and how often the person's posts have it (frequency); both come from the test's numbers when it gives them
      const count = (search) => (typeof counts === 'function' ? counts(search) : counts ? counts[search] : undefined);
      const mine = count(query);
      return ok({
        query,
        related_tags: list.map((name) => {
          const n = count(`${query} ${name}`);
          const info = tagInfo[name];
          const size = info && info.posts ? info.posts : count(name);
          return { tag: { name, category: Number(m[2]), ...(Number.isFinite(size) ? { post_count: size } : {}) }, frequency: Number.isFinite(n) && Number.isFinite(mine) && mine > 0 ? Math.min(1, n / mine) : 0.5 };
        }),
      });
    }
    if ((m = /^\/tags\.json\?search%5Bname%5D=([^&]*)/.exec(url))) {
      const info = tagInfo[decodeURIComponent(m[1])];
      return info ? ok([{ name: decodeURIComponent(m[1]), category: info.category, post_count: info.posts || 0 }]) : ok([]);
    }
    if ((m = /^\/reports\/posts(\.json)?\?.*search%5Btags%5D=([^&]*)/.exec(url))) {
      // a test gives the whole report of a tag; Danbooru answers the first `group_limit` rows of it
      const asked = Number((/search%5Bgroup_limit%5D=(\d+)/.exec(url) || [])[1]) || 100;
      const whole = reports ? (typeof reports === 'function' ? reports(decodeURIComponent(m[2]), asked) : reports[decodeURIComponent(m[2])]) : null;
      const rows = whole ? whole.slice(0, asked) : null;
      if (reportMode === 'timeout') return { ...missing, status: 500 }; // Danbooru's time limit for the query
      if (!rows || reportMode === 'none') return missing;
      if (m[1]) {
        if (reportMode === 'html') return missing; // the .json address does not answer: the script falls back to the page
        return ok(rows.map((r) => ({ uploader: r.name, uploader_id: r.id, posts: r.count })));
      }
      return ok('<table><thead><tr><th>Uploader</th><th>Posts</th></tr></thead><tbody>' + rows.map((r) => `<tr><td><a href="/users/${r.id}">${r.name}</a></td><td>${r.count}</td></tr>`).join('') + '</tbody></table>', 'text/html');
    }
    // the earlier names of a member (2.2.2): the list of name change requests, only when a test gives one
    if ((m = /^\/user_name_change_requests\.json\?search%5Buser_id%5D=(\d+)/.exec(url))) return nameChanges ? ok(nameChanges) : missing;
    if ((m = /^\/user_feedbacks\.json\?search%5Buser_id%5D=(\d+)/.exec(url))) {
      const page = Number((/[?&]page=(\d+)/.exec(url) || [])[1] || 1);
      const all = feedback || [];
      return ok(all.slice((page - 1) * 200, page * 200).map((id) => ({ creator_id: id })));
    }
    if ((m = /^\/users\.json\?search%5Bid%5D=([\d,]+)/.exec(url))) {
      if (usersFail > 0) { usersFail -= 1; return { ok: false, status: 500, json: async () => ({}), text: async () => '' }; }
      return ok(m[1].split(',').map(Number).map((id) => ({ id, name: names[id] || 'user_' + id, ...(levels[id] ? { level_string: levels[id] } : {}) })));
    }
    if (/^\/profile\.json/.test(url)) return blacklist === undefined ? missing : ok({ id: currentUserId, blacklisted_tags: blacklist });
    if ((m = /^\/posts\.json\?tags=md5%3A([0-9a-f]{32})/.exec(url))) {
      const id = Object.keys(POSTS).map(Number).find((n) => md5(n) === m[1]);
      return ok(id ? [{ id }] : []);
    }
    if (/^\/autocomplete\.json/.test(url)) return ok([{ type: 'tag-word', label: 'long hair', value: 'long_hair', post_count: 5 }, { type: 'tag-word', label: 'long sleeves', value: 'long_sleeves', post_count: 3 }]);
    if ((m = /^\/media_assets\.json\?search%5Bmd5%5D=([0-9a-f]{32})/.exec(url))) {
      const spec = ANIMATED_MD5[m[1]];
      const known = Object.keys(ASSETS).map(Number).find((n) => md5(n) === m[1]);
      return ok(spec ? [{ id: 99, md5: m[1], file_ext: spec.ext, duration: spec.duration }] : known ? [{ id: known, md5: m[1] }] : []);
    }
    if ((m = /^\/users\/(\d+)$/.exec(url))) {
      // the user's own profile page as Danbooru serves it (the script reads the flag count from it)
      return ok(pageHtml({ userId: Number(m[1]), flags: ownFlags, statRows, joined }), 'text/html');
    }
    if ((m = /^\/media_assets\/(\d+)\.json$/.exec(url))) {
      const spec = ASSETS[Number(m[1])];
      return spec ? ok(mediaAsset(Number(m[1]), spec)) : missing;
    }
    if (url === '/dtext_preview') {
      if (dtextDown) return { ok: false, status: 500, json: async () => ({}), text: async () => '' };
      const p = new URLSearchParams(init.body);
      const inline = p.get('inline') === 'true';
      const withEmbeds = p.get('media_embeds') === 'true';
      const text = p.get('body') || '';
      const html = text
        .split('\n')
        .map((line) => {
          const e = /^!(post|asset) #(\d+)(?:: ?(.*))?$/.exec(line);
          if (e && withEmbeds) {
            const href = e[1] === 'post' ? `/posts/${e[2]}` : `/media_assets/${e[2]}`;
            return `<article class="dtext-media-embed" data-type="${e[1]}" data-id="${e[2]}"><div class="media-embed-image"><a class="inline-block" href="${href}"><img src="${cdn('720x720', md5(Number(e[2])), 'webp')}"></a></div>${e[3] ? `<div class="caption">${e[3]}</div>` : ''}</article>`;
          }
          const esc = line.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
            .replace(/\[b\](.*?)\[\/b\]/g, '<strong>$1</strong>').replace(/\[i\](.*?)\[\/i\]/g, '<em>$1</em>').replace(/"([^"]+)":(\/\S+|https?:\/\/\S+)/g, '<a class="dtext-link" href="$2">$1</a>');
          return inline ? esc : `<p>${esc}</p>`;
        })
        .join('');
      return ok(html, 'text/html');
    }
    return missing;
  };

  // --- media elements ---
  w.HTMLMediaElement.prototype.play = function () {
    log.plays.push({ src: this.getAttribute('src'), muted: this.muted });
    return !this.muted && flags.playBlocksSound ? Promise.reject(new Error('NotAllowedError')) : Promise.resolve();
  };
  w.HTMLMediaElement.prototype.pause = function () {};
  w.confirm = () => true;
  w.alert = (m) => log.alerts.push(m);

  // The profile exists on the server BEFORE the page is opened (the script asks for it on load).
  let key = null;
  if (profile) key = await seedProfile(env, danbooru, userId, profile);
  if (rememberKey && key) store.set('passkey.' + userId, key); // "Remember me" was ticked earlier: the script has the passkey from the start
  if (assetSeeds) await seedAssets(env, assetSeeds);
  // The server's tag census (2.2.1): a finished ranking the bot made. { tag: { count, rank, of, total } } = a person with `count` posts is place `rank` of `of` uploaders.
  if (census) {
    await (await import('../../server/src/schema.js')).ensureSchema(env);
    const t = Math.floor(Date.now() / 1000);
    for (const [tag, c] of Object.entries(census)) {
      const hist = [];
      if (c.rank > 1) hist.push([c.count + 1, c.rank - 1]);
      hist.push([c.count, 1]);
      if (c.of > c.rank) hist.push([Math.max(1, c.count - 1), c.of - c.rank]);
      env.PROFILES_DB.raw.prepare("INSERT OR REPLACE INTO tag_census (tag, category, state, total, scanned, last_id, uploaders, hist, snap_posts, requested_at, finished_at, next_at, updated_at) VALUES (?, 'copyright', 'done', ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)")
        .run(tag, c.total, c.total, c.of, JSON.stringify(hist), c.total, t, t, t + 86400, t);
    }
  }
  if (before) await before({ env, danbooru, key, store });
  // The admin's editor key (1.8.0): editor 'key' only makes the key, 'session' also trades it for a session token that this browser already holds.
  let editorKey = null;
  let editorToken = null;
  if (editor) {
    const { adminKeyChange } = await import('../../server/src/editor.js');
    await (await import('../../server/src/schema.js')).ensureSchema(env); // the tables are made by the first request: no request has come yet
    editorKey = (await (await adminKeyChange(env, 'refresh')).json()).key;
    if (editor === 'session') {
      const { makeClient } = await import('../../server/test/helpers.mjs');
      editorToken = (await makeClient(env).call('POST', '/api/editor/enter', { key: editorKey })).data.token;
      store.set('editorToken', editorToken);
    }
  }

  // the pause between two requests to Danbooru (120 ms) is not waited for
  if (fastPace) { const realTimeout = w.setTimeout.bind(w); w.setTimeout = (fn, ms, ...rest) => realTimeout(fn, ms === 120 ? 0 : ms, ...rest); }
  if (prep) prep(w); // a test can add what jsdom lacks (a canvas, ...) before the script runs
  w.eval(SCRIPT);
  return { dom, w, doc: w.document, env, danbooru, log, store, cdn, md5, key, flags, editorKey, editorToken };
}

export const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** waits until fn() is truthy, or throws */
export async function until(fn, what = 'condition', tries = 80) {
  for (let i = 0; i < tries; i++) {
    const v = fn();
    if (v) return v;
    await tick(15);
  }
  throw new Error('timed out waiting for ' + what);
}

/** Creates a user with a passkey and a saved profile on the real worker. */
export async function seedProfile(env, danbooru, userId, profile) {
  const { makeClient } = await import('../../server/test/helpers.mjs');
  const c = makeClient(env);
  await c.call('POST', '/api/passkey/request', { user_id: userId });
  let key;
  if (env.VERIFY_MODE === 'manual') {
    key = (await agentCall(env, 'issue', { user_id: userId })).data.passkey;
    await agentCall(env, 'sent', { user_id: userId });
  } else key = danbooru.lastPasskey();
  // The profile is stored the way one saved by an OLDER script is (direct links, no post / asset next to them): the trusted path skips the
  // 1.5.0 rule "link it as a post or an asset". Tests of the new rules go through the real API instead (see v150.test.mjs).
  const { validateProfile } = await import('../../server/src/validate.js');
  const { saveProfile, getProfileRow } = await import('../../server/src/store.js');
  const { levelFor } = await import('../../server/src/auth.js');
  const { canMediaFor } = await import('../../server/src/grants.js');
  const existing = await getProfileRow(env, userId);
  const level = await levelFor(env, userId, existing, {});
  const result = validateProfile(profile, { canMedia: canMediaFor(env, level.level), trustLinks: true });
  if (!result.ok) throw new Error('seed failed: ' + JSON.stringify(result.errors));
  await saveProfile(env, { userId, profile: result.profile, level, actor: 'user', ip: '9.9.9.9', existing });
  return key;
}

/** Tag records of assets, as if somebody had pressed "Tag asset": { 7: { rating: 'e', tags: 'nude 1girl' } }. The md5 is the harness one. */
export async function seedAssets(env, records) {
  const { saveAsset } = await import('../../server/src/assets.js');
  for (const [id, r] of Object.entries(records)) {
    const out = await saveAsset(env, { assetId: Number(id), md5: md5(Number(id)), rating: r.rating, tags: r.tags, who: { id: 1, name: 'tagger' }, ip: '9.9.9.9', admin: true });
    if (out.response) throw new Error('asset seed failed: ' + (await out.response.text()));
  }
}

/** Calls the agent API of the real worker (what dpc_agent.py does). */
export async function agentCall(env, path, body = {}) {
  const { makeClient } = await import('../../server/test/helpers.mjs');
  return makeClient(env).call('POST', '/api/agent/' + path, body, { authorization: 'Bearer ' + SECRET });
}
