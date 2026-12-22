// Pictures on the /database site (2.1.0).
//
// The site shows the pictures people chose (profile picture, banners) straight from Danbooru's image server. When a browser is not allowed to
// show them on another site (hotlink protection, a cross-origin policy), the page falls back to this route: the Worker asks the image server
// itself and hands the picture on. It is only for people who are logged in to /database, only for Danbooru's own image addresses, and only for
// pictures. "Check pictures" on the Tools tab tells the admin which of the three ways works (see imageCheck).

import { userAgent } from './danbooru.js';
import { clientIp, fail, json, rateLimit, tooMany } from './util.js';

const MAX_BYTES = 20 * 1024 * 1024;
const DEFAULT_FACE = 'https://cdn.donmai.us/original/90/2c/902c80730ace84ab81e87c1ff5c348c3.png';

// https://cdn.donmai.us/<size>/ab/cd/<md5>.<ext>  (Danbooru's sample files are called sample-<md5>.jpg)
const CDN_IMAGE_RE = /^https:\/\/cdn\.donmai\.us\/(original|sample|1280x720|720x720|360x360|180x180)\/[0-9a-f]{2}\/[0-9a-f]{2}\/(?:sample-)?[0-9a-f]{32}\.(?:jpe?g|png|gif|webp|avif)$/i;

export const isCdnImage = (u) => typeof u === 'string' && u.length < 200 && CDN_IMAGE_RE.test(u);

/** The headers of the image server's answer that decide whether a browser may show it on another site. */
function interesting(res) {
  const out = {};
  for (const k of ['content-type', 'content-length', 'access-control-allow-origin', 'cross-origin-resource-policy', 'cross-origin-embedder-policy', 'x-frame-options', 'cf-mitigated', 'server']) {
    const v = res.headers.get(k);
    if (v) out[k] = v.slice(0, 120);
  }
  return out;
}

function ask(env, url) {
  return fetch(url, { headers: { 'user-agent': userAgent(env), accept: 'image/*' }, redirect: 'follow' });
}

/** GET /database/api/img?u=<image address>: the picture, fetched by the Worker. */
export async function proxyImage(request, env, url) {
  const ip = clientIp(request);
  const rl = await rateLimit(env.KEYS_DB, `imgproxy:ip:${ip}`, 600, 600);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const u = url.searchParams.get('u') || '';
  if (!isCdnImage(u)) return fail(400, 'bad_image', 'Only pictures on Danbooru\'s image server can be shown this way.');
  let res;
  try {
    res = await ask(env, u);
  } catch (e) {
    return fail(502, 'unreachable', 'The Worker could not reach the image server.');
  }
  const type = (res.headers.get('content-type') || '').toLowerCase();
  const size = Number(res.headers.get('content-length')) || 0;
  let host = '';
  try { host = new URL(res.url || u).hostname; } catch { /* keep empty */ }
  if (!res.ok || !type.startsWith('image/') || size > MAX_BYTES || !(host === 'donmai.us' || host.endsWith('.donmai.us'))) {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    return fail(502, 'not_an_image', `The image server did not give a picture (HTTP ${res.status}).`);
  }
  return new Response(res.body, {
    headers: {
      'content-type': type,
      'cache-control': 'private, max-age=86400',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
}

/**
 * "Check pictures" (admin): what the Worker itself gets from the image server for one picture, and which headers the image server sends.
 * The page adds what the browser can do with the same picture (plain, with CORS, through the Worker).
 */
export async function imageCheck(env) {
  let sample = DEFAULT_FACE;
  try {
    const row = await env.PROFILES_DB.prepare("SELECT json_extract(data, '$.pfp') AS pfp FROM profiles WHERE disabled = 0 AND json_extract(data, '$.pfp') LIKE 'https://cdn.donmai.us/%' ORDER BY updated_at DESC LIMIT 1").first();
    if (row && isCdnImage(row.pfp)) sample = row.pfp;
  } catch (e) { /* the default picture is fine */ }
  const out = { ok: true, sample, user_agent: userAgent(env), worker: null };
  const t0 = Date.now();
  try {
    const res = await ask(env, sample);
    let bytes = 0;
    try { bytes = (await res.arrayBuffer()).byteLength; } catch { /* headers are what counts */ }
    out.worker = { ok: res.ok && (res.headers.get('content-type') || '').startsWith('image/'), status: res.status, ms: Date.now() - t0, bytes, headers: interesting(res) };
  } catch (e) {
    out.worker = { ok: false, status: 0, ms: Date.now() - t0, error: 'The Worker could not open a connection to the image server.' };
  }
  return json(out);
}
