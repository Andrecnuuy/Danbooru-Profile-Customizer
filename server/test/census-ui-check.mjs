// Developer check (not part of npm test): the Uploaders scan tab of /database in a real browser (2.3.0: approval list, status / type filters, grouping).
import http from 'node:http';
import worker from '../src/index.js';
import { makeEnv } from './helpers.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const SECRET = 'ui-secret-ui-secret-ui-secret-12345';
const out = process.argv[2];
const env = makeEnv({ VERIFY_MODE: 'manual', ADMIN_SECRET: SECRET });
const srv = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: { ...req.headers, 'cf-connecting-ip': '10.9.9.9' }, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
  const resp = await worker.fetch(r, env, { waitUntil() {} });
  const headers = {}; resp.headers.forEach((v, k) => { headers[k] = v; });
  const sc = resp.headers.getSetCookie ? resp.headers.getSetCookie() : [];
  if (sc.length) headers['set-cookie'] = sc;
  res.writeHead(resp.status, headers); res.end(Buffer.from(await resp.arrayBuffer()));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
await fetch(base + '/api/bur/count'); // creates the tables

const t = Math.floor(Date.now() / 1000);
const seed = (tag, category, state, o = {}) => env.PROFILES_DB.raw.prepare(
  'INSERT INTO tag_census (tag, category, state, requested_at, updated_at, next_at, error, total, scanned, uploaders, approval) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  .run(tag, category, state, t, t - (o.age || 0), o.next_at || 0, o.error || null, o.total ?? 5000, o.scanned || 0, o.uploaders || 0, o.approval || null);
seed('cowboy_shot', 'general', 'running', { total: 901732, scanned: 115800, uploaders: 2868 });
seed('chibi', 'general', 'running', { total: 402691, scanned: 300000, uploaders: 6492, age: 5 });
seed('small_breasts', 'general', 'running', { total: 756829, scanned: 185800, uploaders: 4539, next_at: t + 900, error: 'danbooru_500', age: 6 });
seed('hands_up', 'general', 'queued', { age: 20 });
seed('blue_archive', 'copyright', 'queued', { age: 21 });
seed('some_artist', 'artist', 'queued', { age: 22 });
seed('sidelocks', 'general', 'done', { total: 991311, scanned: 991311, uploaders: 10128 });
seed('highres', 'meta', 'big', { error: 'too_many_posts', total: 5800000 });
seed('collared_shirt', 'general', 'queued', { total: 814719, approval: 'pending' });
seed('commentary', 'meta', 'queued', { total: 450000, approval: 'pending' });
seed('white_shirt', 'general', 'queued', { total: 25000, approval: 'pending' });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('dialog', (d) => d.accept());
const check = (name, ok, extra = '') => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); if (!ok) process.exitCode = 1; };

await page.goto(base + '/database');
await page.waitForSelector('.login');
await page.fill('input[type=text]', 'The_Chaplain');
await page.fill('input[type=password]', SECRET);
await page.click('button.primary');
await page.waitForSelector('nav');
console.log('console errors before / during the login (the page asks who you are first):', errors.length ? errors.join(' / ') : 'none');
errors.length = 0;
await page.click('nav >> text=Uploaders scan');
await page.waitForSelector('text=Waiting for your approval');
await page.waitForSelector('text=Whole scan');
await page.screenshot({ path: out + '/census-1-top.png', fullPage: true });

const approvalTags = await page.$$eval('div.card:has(h3:has-text("Waiting for your approval")) table tbody tr td:first-child strong', (c) => c.map((x) => x.textContent));
check('approval list is biggest first', approvalTags.join('|').startsWith('collared_shirt') && approvalTags[1].startsWith('commentary') && approvalTags[2].startsWith('white_shirt'), approvalTags.join(' | '));
const ongoing = () => page.$$eval('div.card:has(h3:has-text("Waiting, counting, resting and unread tags")) table tbody tr', (r) => r.map((x) => x.children.length === 1 ? '== ' + x.textContent : x.children[0].textContent));
let rows = await ongoing();
check('ongoing list grouped by status with headers', rows[0].startsWith('== Counting now') && rows.some((x) => x.startsWith('== Waiting')) && rows.some((x) => x.startsWith('== Resting')) && rows.some((x) => x.startsWith('== Too big')), rows.join(' | '));
check('counted tags are not in the ongoing list by default', !rows.some((x) => x.includes('sidelocks')));

const selects = await page.$$('div.card:has(h3:has-text("Waiting, counting, resting and unread tags")) select');
check('three filter boxes on the ongoing list', selects.length === 3);
await selects[0].selectOption('waiting');
await page.waitForTimeout(600);
rows = await ongoing();
check('status filter: only waiting tags', rows.filter((x) => !x.startsWith('==')).length === 3 && !rows.some((x) => x.includes('cowboy_shot')), rows.join(' | '));
await selects[1].selectOption('copyright');
await page.waitForTimeout(600);
rows = await ongoing();
check('tag type filter on top of it', rows.filter((x) => !x.startsWith('==')).length === 1 && rows.some((x) => x.startsWith('blue_archive')), rows.join(' | '));
await page.screenshot({ path: out + '/census-2-filtered.png', fullPage: true });

// approve one, deny the rest with "over N"
await page.click('div.card:has(h3:has-text("Waiting for your approval")) tr:has-text("white_shirt") button:has-text("Approve") >> nth=0');
await page.waitForTimeout(800);
const approved = env.PROFILES_DB.raw.prepare("SELECT approval FROM tag_census WHERE tag = 'white_shirt'").get().approval;
check('Approve button approves', approved === 'approved');
await page.fill('div.card:has(h3:has-text("Waiting for your approval")) input[type=number]', '500000');
await page.click('button:has-text("Deny them")');
await page.waitForTimeout(800);
const states = Object.fromEntries(env.PROFILES_DB.raw.prepare("SELECT tag, approval FROM tag_census WHERE tag IN ('collared_shirt','commentary')").all().map((r) => [r.tag, r.approval]));
check('Deny over N denies only the bigger tag', states.collared_shirt === 'denied' && states.commentary === 'pending', JSON.stringify(states));
await page.screenshot({ path: out + '/census-3-after.png', fullPage: true });

// the full list: filter, group
const full = page.locator('div.card:has(h3:has-text("Uploaders per tag"))');
const fsel = await full.locator('select').all();
check('full list has order, status, type and grouping boxes', fsel.length === 4);
await fsel[3].selectOption('category');
await page.waitForTimeout(700);
const groups = await page.$$eval('div.card:has(table th:has-text("Posts read")):not(:has(h3:has-text("Waiting"))) table tbody tr td[colspan]', (c) => c.map((x) => x.textContent));
check('full list grouped by tag type', groups.length >= 3 && groups[0].startsWith('Artist'), groups.join(' | '));
await fsel[1].selectOption('waiting');
await page.waitForTimeout(700);
const body = await page.textContent('body');
check('full list filter by status shows the whole-list summary', /Whole list:/.test(body));
await page.screenshot({ path: out + '/census-4-full.png', fullPage: true });
check('no console errors', errors.length === 0, errors.join(' / '));
await browser.close();
srv.close();
