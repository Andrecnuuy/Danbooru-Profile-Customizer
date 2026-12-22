// Developer check (not part of npm test): the medal editor of /database in a real browser (2.3.0: help text, starter description, Preview).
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
const ICON = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
env.PROFILES_DB.raw.prepare("INSERT INTO tag_badges (tag, category, name, icon, flavor, created_at, updated_at) VALUES ('hatsune_miku', 'character', 'Miku', ?, '', 1, 1)").run(ICON);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');


const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
let viaWorker = 0;
await page.route('https://cdn.donmai.us/**', (route) => route.abort());
await page.route('**/database/api/img?**', (route) => { viaWorker += 1; route.fulfill({ status: 200, contentType: 'image/png', body: PNG }); });
const errors = [];
// The refused loads of Danbooru's image host are on purpose (the check aborts them) or the sandbox (ERR_TUNNEL_CONNECTION_FAILED): not the page's fault.
page.on('console', (m) => { if (m.type() === 'error' && !/ERR_TUNNEL_CONNECTION_FAILED|ERR_FAILED/.test(m.text())) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('dialog', (d) => d.accept());
const check = (name, ok, extra = '') => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); if (!ok) process.exitCode = 1; };

await page.goto(base + '/database');
await page.waitForSelector('.login');
await page.fill('input[type=text]', 'The_Chaplain');
await page.fill('input[type=password]', SECRET);
await page.click('button.primary');
await page.waitForSelector('nav');
errors.length = 0;
await page.click('nav >> text=Medals');
// 2.3.0: the icons of the medal list load even when the plain address is refused (they go through the Worker, like the profile pictures)
await page.waitForFunction(() => { const imgs = [...document.querySelectorAll('table img')]; return imgs.length >= 8 && imgs.every((i) => i.complete && i.naturalWidth > 0); }, null, { timeout: 15000 }).then(() => check('medal list icons show through the Worker when the plain address is refused', true, 'requests through the Worker: ' + viaWorker), () => check('medal list icons show through the Worker when the plain address is refused', false));
await page.waitForSelector('button:has-text("New medal")');
await page.click('button:has-text("New medal")');
await page.waitForSelector('h3:has-text("New medal")');
const desc = page.locator('div.row:has(label:text-is("Description")) input');
check('a new medal starts with the starter description', (await desc.inputValue()) === '{n}+ {unit} ({v})', await desc.inputValue());
const body = await page.textContent('body');
for (const w of ['{n}  =  the number of the level', '{v}  =  the number the person has now', '{unit}  =  the text of the Unit box', '{name}  =  the name of the person']) check('help line: ' + w.slice(0, 12), body.includes(w));
await page.fill('div.row:has(label:text-is("Name")) input', '{name} the Foodie');
await page.fill('div.row:has(label:text-is("Unit")) input', 'meals');
await page.fill('div.row:has(label:text-is("Flavor text")) input', 'Meal {n} for {name}');
await page.fill('div.row:has(label:text-is("Levels")) input', '10 50 200 1000');
await page.fill('div.row:has(label:text-is("Icons")) textarea', 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png');
await page.click('button:has-text("Preview")');
check('the preview icon shows too', await page.waitForFunction(() => { const i = document.querySelector('div.muted + div.row img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 15000 }).then(() => true, () => false));
const box = await page.locator('div.muted:has-text("Preview for a made-up person")').locator('xpath=..').textContent();
check('preview fills the name', /Example_User the Foodie/.test(box), box);
check('preview fills the description', /50\+ meals \(56\)/.test(box), box);
check('preview fills the flavor text', /Meal 50 for Example_User/.test(box), box);
await page.screenshot({ path: out + '/medal-editor.png', fullPage: true });
// a one-time medal: the starter goes away, the preview says nothing for the description
await page.selectOption('div.row:has(label:text-is("Type")) select', 'once');
check('a one-time medal has no starter description', (await desc.inputValue()) === '');
await page.fill('div.row:has(label:text-is("Description")) input', '');
await page.click('button:has-text("Preview")');
const once = await page.locator('div.muted:has-text("Preview for a made-up person")').locator('xpath=..').textContent();
check('one-time preview has no description line', !/\(\d+\)/.test(once), once);
await page.click('nav >> text=Badges');
check('tag badge icons show through the Worker too', await page.waitForFunction(() => { const i = [...document.querySelectorAll('img')].filter((x) => x.closest('table')); return i.length >= 1 && i.every((x) => x.complete && x.naturalWidth > 0); }, null, { timeout: 15000 }).then(() => true, () => false));
check('no console errors', errors.length === 0, errors.join(' / '));
await browser.close();
srv.close();
