// Developer check (not part of npm test): drives the /database page in a real browser and takes screenshots.
import http from 'node:http';
import worker from '../src/index.js';
import { makeEnv, SRC, URLS } from './helpers.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const SECRET = 'ui-secret-ui-secret-ui-secret-12345';
const out = process.argv[2];
// A tiny fake Danbooru on a local port (the real Worker talks to it over HTTP, like it would to the real site).
const fakeUsers = { 500: ['plain_member', 20, 'Member'], 600: ['big_contributor', 35, 'Contributor'], 777: ['auto_person', 20, 'Member'], 888: ['second_person', 20, 'Member'], 1371593: ['andrecnuuy', 35, 'Contributor'] };
const fakeDmails = [];
let fakeKeyAllowed = true;
const fake = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const url = new URL(req.url, 'http://x');
  const send = (code, data) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  let m;
  if ((m = /^\/users\/(\d+)\.json$/.exec(url.pathname))) {
    const u = fakeUsers[Number(m[1])];
    return u ? send(200, { id: Number(m[1]), name: u[0], level: u[1], level_string: u[2], is_banned: false }) : send(404, { success: false });
  }
  if (url.pathname === '/dmails.json' && req.method === 'POST') {
    if (!fakeKeyAllowed) return send(403, { success: false, message: 'This API key is not allowed to do that' });
    const form = new URLSearchParams(Buffer.concat(chunks).toString());
    const to = Number(form.get('dmail[to_id]'));
    if (!fakeUsers[to]) return send(422, { success: false, errors: { to: ['must exist'] } });
    fakeDmails.push({ to, title: form.get('dmail[title]'), ua: req.headers['user-agent'] });
    return send(201, { id: fakeDmails.length });
  }
  send(404, { success: false });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const env = makeEnv({ VERIFY_MODE: 'manual', ADMIN_SECRET: SECRET, CONTACT_DISCORD: 'andre', DANBOORU_BASE: `http://127.0.0.1:${fake.address().port}` });
const srv = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: { ...req.headers, 'cf-connecting-ip': req.headers['x-test-ip'] || '10.9.9.9' }, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
  const resp = await worker.fetch(r, env, { waitUntil() {} });
  const headers = {}; resp.headers.forEach((v, k) => { headers[k] = v; });
  const sc = resp.headers.getSetCookie ? resp.headers.getSetCookie() : [];
  if (sc.length) headers['set-cookie'] = sc;
  res.writeHead(resp.status, headers); res.end(Buffer.from(await resp.arrayBuffer()));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const A = { authorization: 'Bearer ' + SECRET, 'content-type': 'application/json' };
const post = (p, b, h = { 'content-type': 'application/json' }) => fetch(base + p, { method: 'POST', headers: h, body: JSON.stringify(b) }).then((r) => r.json());

// seed: two members with passkeys + profiles, one waiting request, one failed
let keys = {};
for (const [id, name] of [[500, 'plain_member'], [600, 'big_contributor']]) {
  await post('/api/passkey/request', { user_id: id, user_name: name });
  const i = await post('/api/agent/issue', { user_id: id }, A);
  await post('/api/agent/sent', { user_id: id, name, level: id === 600 ? 35 : 20, level_string: id === 600 ? 'Contributor' : 'Member' }, A);
  keys[id] = i.passkey;
  await post('/api/profile', { user_id: id, passkey: i.passkey, user_name: name, profile: { bio: 'Hello from ' + name + '\n[b]bold[/b]', pfp: URLS.pfp, pfp_src: SRC.pfp, banner_left: URLS.banner, banner_left_src: SRC.banner, highlights: [{ post_id: 123, text: 'my favourite' }] } });
}
// asset tag records (script 1.5.0): a first tagging and a correction by somebody else
const md5 = (n) => n.toString(16).padStart(2, '0').repeat(16);
const tag = (uid, name, id, rating, tags, version) => post('/api/asset', { user_id: uid, user_name: name, passkey: keys[uid], asset_id: id, md5: md5(id), rating, tags, expected_version: version });
console.log('tag asset 8:', (await tag(500, 'plain_member', 8, 'q', 'smile 1girl')).ok);
console.log('retag asset 8:', (await tag(600, 'big_contributor', 8, 'e', '1girl nude smile', 1)).ok);
console.log('tag asset 9:', (await tag(500, 'plain_member', 9, 'g', 'scenery cat')).ok);
await post('/api/passkey/request', { user_id: 321, user_name: 'waiting person' });
await post('/api/passkey/request', { user_id: 322, user_name: 'ghost' });
await post('/api/agent/failed', { user_id: 322, error: 'No Danbooru user has that ID.', permanent: true }, A);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('dialog', (d) => d.accept());

await page.goto(base + '/database');
await page.waitForSelector('.login');
await page.screenshot({ path: out + '/01-login.png' });
await page.fill('input[type=text]', 'The_Chaplain');
await page.fill('input[type=password]', SECRET);
await page.click('button.primary');
await page.waitForSelector('nav');
await page.waitForSelector('table');
await page.screenshot({ path: out + '/02-requests.png', fullPage: true });

// issue by hand for 321
await page.fill('input[placeholder="User ID"]', '321');
await page.click('text=Issue passkey');
await page.waitForSelector('text=shown only once');
await page.screenshot({ path: out + '/03-issued.png', fullPage: true });
await page.click('text=Mark as sent');
await page.waitForTimeout(300);

// a profile with OLD direct links only (saved by the admin, like a profile from before 1.5.0): the page must show it, marked as an old link
const legacy = await page.evaluate(async (u) => {
  const r = await fetch('/database/api/profile/321', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-dpc-admin': '1' }, body: JSON.stringify({ profile: { bio: 'old profile', pfp: u.pfp, banner_left: u.banner } }) });
  return r.status;
}, URLS);
console.log('admin saved an old-style profile:', legacy);

for (const tab of ['Profiles', 'History', 'Backup', 'Tools']) {
  await page.click(`nav >> text=${tab}`);
  await page.waitForTimeout(400);
  await page.screenshot({ path: out + `/04-${tab}.png`, fullPage: true });
}

// assets tab: list, search by tag, open, lock, undo a change
await page.click('nav >> text=Assets');
await page.waitForSelector('text=Asset #8', { state: 'hidden' }).catch(() => {});
await page.waitForSelector('table tbody tr');
console.log('asset rows:', await page.$$eval('table tbody tr', (r) => r.length));
await page.screenshot({ path: out + '/04-Assets.png', fullPage: true });
await page.fill('input[placeholder="Asset ID, a tag, or a user name"]', 'cat');
await page.click('button:has-text("Search")');
await page.waitForTimeout(400);
console.log('rows for tag "cat":', await page.$$eval('table tbody tr', (r) => r.map((x) => x.children[0].textContent)));
await page.fill('input[placeholder="Asset ID, a tag, or a user name"]', '');
await page.click('button:has-text("Search")');
await page.waitForTimeout(300);
await page.click('table tbody tr >> text=#8 >> xpath=../.. >> button:has-text("Open")').catch(async () => { await page.click('button:has-text("Open") >> nth=0'); });
await page.waitForSelector('text=History');
await page.screenshot({ path: out + '/04-Assets-detail.png', fullPage: true });
await page.click('button:has-text("Undo this change") >> nth=0'); // the newest change (the correction to explicit)
await page.waitForTimeout(500);
console.log('after undo:', (await page.textContent('.card .badge')).trim(), '|', (await page.$$eval('pre', (p) => p.map((x) => x.textContent))).join(' / '));
await page.click('button:has-text("Lock (nobody else can change it)")');
await page.waitForSelector('text=locked');
const locked = await post('/api/asset', { user_id: 500, passkey: keys[500], asset_id: 8, md5: md5(8), rating: 'g', tags: 'x' });
console.log('member tries to change a locked asset:', locked.error);
await page.screenshot({ path: out + '/04-Assets-locked.png', fullPage: true });
await page.click('nav >> text=Profiles');
await page.waitForTimeout(400);
await page.click('text=321').catch(() => {});
await page.waitForTimeout(500);
console.log('old-link badge visible:', /old link/i.test(await page.textContent('body')));
await page.screenshot({ path: out + '/04-oldlink.png', fullPage: true });
// medals tab (script 1.6.0): built-in list, edit a threshold, a new one-time medal, the temporary profiles
const scanned = await post('/api/scan', { user_id: 600, passkey: keys[600], user_name: 'big_contributor', target_id: 777, target_name: 'nobody', stats: { uploads: 5300, joined: '2014-01-01' }, feedback: [{ id: 500, name: 'plain_member' }] });
console.log('scan saved a temporary profile:', scanned.ok, scanned.badges && scanned.badges.kind);
await page.click('nav >> text=Medals');
await page.waitForSelector('text=Power uploader');
await page.waitForSelector('text=#777 nobody');
const medalRows = async () => page.$$eval('table >> nth=0 >> tbody tr', (r) => r.map((x) => x.children[1].textContent));
console.log('medals:', JSON.stringify(await medalRows()));
await page.screenshot({ path: out + '/04-Medals.png', fullPage: true });
await page.click('tr:has-text("Approver") >> button:has-text("Edit")');
await page.fill('input[placeholder="500 2000 10000 50000"]', '400 1500 8000 40000');
await page.click('button.primary:text-is("Save")');
await page.waitForSelector('text=400 / 1500 / 8000 / 40000');
console.log('threshold edit shown in the list: true');
await page.click('button:has-text("New medal")');
const card = page.locator('.card:has(h3:has-text("New medal"))');
await card.locator('select').nth(0).selectOption('once');
await card.locator('select').nth(1).selectOption('search');
await page.fill('input[placeholder="foodie"]', 'getmedal');
await page.fill('input[placeholder="Foodie"]', 'GET owner');
await page.fill('input[placeholder^="food_focus"]', 'user:{name} id:10000000');
await page.fill('textarea', 'https://cdn.donmai.us/original/21/28/2128c19f0472206e3fb9929b0924554a.png');
await page.screenshot({ path: out + '/04-Medals-new.png', fullPage: true });
await page.click('button.primary:text-is("Save")');
await page.waitForSelector('tr:has-text("GET owner")');
console.log('medals after create:', JSON.stringify(await medalRows()));
const pub = await fetch(base + '/api/profile/321').then((r) => r.json());
console.log('public medal definitions:', pub.medal_defs.map((d) => d.id + ':' + d.levels.join('/')).join(' '));
await page.click('tr:has-text("GET owner") >> button:has-text("Delete")');
await page.waitForFunction(() => !document.body.textContent.includes('GET owner'));
console.log('builtin has no delete button:', (await page.locator('tr:has-text("Power uploader") >> button:has-text("Delete")').count()) === 0);
await page.click('tr:has-text("#777") >> button:has-text("Delete")');
await page.waitForSelector('text=None yet.');
console.log('temporary profile deleted: true');
await page.screenshot({ path: out + '/04-Medals-after.png', fullPage: true });

// badges tab (script 1.7.0): a named badge, two holders, a tied vote that the admin settles, a hand-made badge, holders, delete
const ICON_A = 'https://cdn.donmai.us/original/21/28/2128c19f0472206e3fb9929b0924554a.png';
const ICON_B = 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.png';
const ICON_C = 'https://cdn.donmai.us/original/cc/dd/ccddeeff001122334455667788990011.png';
const claimBadge = (uid, name, body) => post('/api/tag-badge/claim', { user_id: uid, user_name: name, passkey: keys[uid], tag: 'blue_archive', category: 'copyright', count: 1340, total: 100000, rank: 7, tier: 'top10', ...body });
console.log('claim without a name asks for one:', (await claimBadge(600, 'big_contributor', {})).error);
console.log('first holder names it:', (await claimBadge(600, 'big_contributor', { name: 'Blue Archive', icon: ICON_A })).created);
console.log('second holder (top 3):', (await claimBadge(500, 'plain_member', { tier: 'top3', rank: 3, count: 2600 })).badge.name);
const reqA = await post('/api/bur/request', { user_id: 500, user_name: 'plain_member', passkey: keys[500], tag: 'blue_archive', name: 'Blue Archive (BA)', icon: ICON_B });
const reqB = await post('/api/bur/request', { user_id: 600, user_name: 'big_contributor', passkey: keys[600], tag: 'blue_archive', name: 'BA', icon: ICON_C });
await post('/api/bur/vote', { user_id: 600, passkey: keys[600], request_id: reqA.request.id, vote: 'up' });
await post('/api/bur/vote', { user_id: 500, passkey: keys[500], request_id: reqB.request.id, vote: 'up' });
await page.click('nav >> text=Badges');
await page.waitForSelector('text=Badge update requests (BUR)');
await page.waitForSelector('tr:has-text("BA") >> text=voting, ends');
await page.screenshot({ path: out + '/04-Badges-open.png', fullPage: true });
env.PROFILES_DB.raw.prepare("UPDATE bur_requests SET ends_at = ? WHERE status = 'open'").run(Math.floor(Date.now() / 1000) - 5);
await page.click('nav >> text=Medals');
await page.click('nav >> text=Badges');
await page.waitForSelector('text=TIE, expires');
console.log('tied votes shown with a pick button:', (await page.locator('button:has-text("Pick this one")').count()) === 2);
await page.screenshot({ path: out + '/04-Badges-tie.png', fullPage: true });
await page.click('tr:has-text("(BA)") >> button:has-text("Pick this one")');
await page.waitForSelector('tr:has-text("blue_archive") >> text=Blue Archive (BA)');
await page.waitForSelector('text=applied');
const afterPick = await fetch(base + '/api/profile/500').then((r) => r.json());
console.log('badge after the pick:', afterPick.tag_badges.map((b) => b.name + '/' + b.tier + '/' + b.rank).join(' '));
await page.click('tr:has-text("blue_archive") >> button:has-text("Holders")');
await page.waitForSelector('text=Holders of blue_archive');
await page.waitForSelector('text=#3 top 3');
await page.screenshot({ path: out + '/04-Badges-holders.png', fullPage: true });
await page.click('.card:has(h3:has-text("Holders of")) >> tr:has-text("#500") >> button:has-text("Remove")');
await page.waitForFunction(() => !document.body.textContent.includes('#3 top 3'));
console.log('holder removed: true');
await page.click('button:has-text("New badge")');
await page.fill('input[placeholder="blue_archive"]', 'fate/grand_order');
await page.fill('input[placeholder="Blue Archive"]', 'FGO');
await page.fill('input[placeholder^="https://cdn.donmai.us"]', ICON_B);
await page.click('button.primary:text-is("Save")');
await page.waitForSelector('tr:has-text("fate/grand_order")');
console.log('hand-made badge listed: true');
await page.click('tr:has-text("fate/grand_order") >> button:has-text("Edit")');
await page.fill('input[placeholder="Blue Archive"]', 'Fate Grand Order');
await page.click('button.primary:text-is("Save")');
await page.waitForSelector('tr:has-text("Fate Grand Order")');
await page.click('tr:has-text("fate/grand_order") >> button:has-text("Delete")');
await page.waitForFunction(() => !document.body.textContent.includes('fate/grand_order'));
console.log('edit and delete work: true');
await page.screenshot({ path: out + '/04-Badges-after.png', fullPage: true });

// tag rules, excluded tags and the scan bot (script 2.2.0)
await page.click('nav >> text=Badges');
await page.waitForSelector('text=Tag badge rules');
const ruleValues = await page.$$eval('tr:has-text("general") input', (els) => els.map((e) => e.value));
console.log('rules card shows the general defaults (needs / % / honorary):', ruleValues.join(' / '));
await page.screenshot({ path: out + '/04-Rules.png', fullPage: true });
await page.locator('tr:has-text("general") input').nth(1).fill('0.5');
await page.click('button:has-text("Save rules")');
await page.waitForSelector('text=/Saved. Scripts pick/');
console.log('rules saved:', (await (await fetch(base + '/api/tag-rules')).json()).rules.general.pct === 0.5);
await page.locator('tr:has-text("general") input').nth(1).fill('0.2');
await page.click('button:has-text("Save rules")');
await page.waitForSelector('text=/Saved. Scripts pick/');
await page.fill('input[placeholder="tag_name"]', 'solo');
await page.selectOption('select >> nth=-1', 'general').catch(() => {});
await page.click('button:has-text("Take out")');
await page.waitForSelector('tr:has-text("solo")');
console.log('excluded tag listed and public:', (await (await fetch(base + '/api/tag-badges')).json()).ok !== false);
await page.screenshot({ path: out + '/04-Excluded.png', fullPage: true });
await page.click('tr:has-text("solo") >> button:has-text("Bring back")');
await page.waitForFunction(() => !document.body.textContent.includes('solo'));
console.log('excluded tag brought back: true');
await page.click('nav >> text=Badge scan');
await page.waitForSelector('text=Switch on');
await page.screenshot({ path: out + '/04-Scan-off.png', fullPage: true });
console.log('scan buttons disabled while the bot is off:', await page.isDisabled('button:has-text("Start the first scan") >> nth=0'));
await page.click('button:has-text("Switch on")');
await page.waitForSelector('button:has-text("Switch off")');
await page.click('button:has-text("Start the first scan") >> nth=0');
await page.waitForSelector('text=Running now');
await page.screenshot({ path: out + '/04-Scan-running.png', fullPage: true });
await page.click('button:has-text("Run one step now")');
await page.waitForSelector('text=One step done.');
await page.waitForSelector('text=Recent scans');
console.log('scan tab runs a step and lists the job:', (await page.textContent('body')).includes('verified'));
await page.screenshot({ path: out + '/04-Scan-after.png', fullPage: true });
await page.click('button:has-text("Switch off")');
await page.waitForSelector('button:has-text("Switch on")');

// editor key (script 1.8.0): make it, see it once, trade it for a session, make a temporary profile, renew, close
await page.click('nav >> text=Tools');
await page.waitForSelector('text=Editor key');
await page.screenshot({ path: out + '/04-Key-none.png', fullPage: true });
// pictures card (script 2.1.0): the tool that tells why pictures may not load
console.log('pictures card present:', (await page.textContent('body')).includes('Check pictures'));
await page.click('button:has-text("Check pictures")');
await page.waitForTimeout(1500);
console.log('pictures check answered:', !/Check pictures\s*$/.test((await page.textContent('body')).trim()) && !(await page.$('.error')));
await page.screenshot({ path: out + '/04-Pictures.png', fullPage: true });
await page.click('button:has-text("Make the key")');
await page.waitForSelector('text=/dpce-[a-z2-9]{5}-/');
const shownKey = (await page.textContent('body')).match(/dpce-[a-z2-9]{5}(?:-[a-z2-9]{5}){5}/)[0];
console.log('editor key shown once:', !!shownKey);
await page.screenshot({ path: out + '/04-Key-made.png', fullPage: true });
const ses = await post('/api/editor/enter', { key: shownKey });
console.log('key trades for a token:', ses.ok && /^[0-9a-f]{64}$/.test(ses.token));
const tmp = await post('/api/editor/save', { token: ses.token, user_id: 900, user_name: 'newcomer', profile: { bio: 'made by the admin' } });
console.log('temporary profile saved:', tmp.ok, tmp.temp);
await page.click('nav >> text=Profiles');
await page.waitForSelector('text=newcomer');
console.log('profile list marks it:', (await page.textContent('body')).includes('temporary'));
await page.screenshot({ path: out + '/04-Key-temp-list.png', fullPage: true });
await page.click('nav >> text=Tools');
await page.waitForSelector('text=Editor key');
await page.click('button:has-text("Make a new key")');
await page.waitForSelector('text=/dpce-[a-z2-9]{5}-/');
const after = await post('/api/editor/check', { token: ses.token });
console.log('old session ended after renewing:', after.ok === false);
await page.click('button:has-text("Close the entrance")');
await page.waitForSelector('button:has-text("Make the key")');
await page.screenshot({ path: out + '/04-Key-closed.png', fullPage: true });

// social tab (script 1.9.0): a report, a comment, the pause, lifting it, deleting the comment
const soc = (uid, path, body) => post('/api/social/' + path, { user_id: uid, passkey: keys[uid], user_name: uid === 500 ? 'plain_member' : 'big_contributor', ...body });
console.log('report sent:', (await soc(500, 'report', { target: 600, element: 'pfp', problem: 'rating', src: 'post:101', note: 'looks explicit' })).ok);
console.log('comment sent:', (await soc(500, 'comment', { profile_id: 600, body: 'Nice profile!' })).ok);
await page.click('nav >> text=Social');
await page.waitForSelector('text=Reports of pictures (1 open)');
const socText = await page.textContent('body');
console.log('social tab shows report:', socText.includes('profile picture: missing or wrong rating') && socText.includes('plain member') && socText.includes('post:101'));
console.log('social tab shows comment:', socText.includes('Nice profile!'));
await page.screenshot({ path: out + '/04-Social-open.png', fullPage: true });
await page.click('button:has-text("Pause editing")');
await page.waitForSelector('text=Paused profiles (1)');
const refused = await post('/api/profile', { user_id: 600, passkey: keys[600], profile: { bio: 'edit while paused' } });
console.log('save refused while paused:', refused.ok === false && refused.error === 'profile_limited');
await page.screenshot({ path: out + '/04-Social-paused.png', fullPage: true });
await page.click('button:has-text("Lift the pause")');
await page.waitForSelector('text=Nobody is paused.');
const allowed = await post('/api/profile', { user_id: 600, passkey: keys[600], profile: { bio: 'Hello from big_contributor' } });
console.log('save works after lifting:', allowed.ok);
await page.click('button:has-text("Delete")');
await page.waitForSelector('text=No comments yet.');
console.log('comment deleted: true');
await page.screenshot({ path: out + '/04-Social-after.png', fullPage: true });

// automatic passkeys: test, switch on, a request is answered at once, a refusal switches back, back to manual by hand
await page.click('nav >> text=Tools');
await page.waitForSelector('text=Automatic passkeys (the Worker sends them)');
await page.screenshot({ path: out + '/04-Auto-off.png', fullPage: true });
await page.click('text=Test: can the Worker reach Danbooru?');
await page.waitForSelector('text=The Worker can reach Danbooru and send dmails.');
await page.screenshot({ path: out + '/04-Auto-tested.png', fullPage: true });
await page.click('text=Switch to automatic');
await page.waitForSelector('text=Automatic passkeys are ON');
await page.waitForSelector('text=ON - the Worker sends passkeys and reads levels');
await page.screenshot({ path: out + '/04-Auto-on.png', fullPage: true });
const own = (n) => ({ 'content-type': 'application/json', 'x-test-ip': '10.9.8.' + n });
const auto1 = await post('/api/passkey/request', { user_id: 777, user_name: 'typed name' }, own(1));
console.log('automatic request:', auto1.sent, '|', auto1.message, '| dmails:', fakeDmails.length, '| ua:', fakeDmails[0] && fakeDmails[0].ua);
fakeKeyAllowed = false;
const auto2 = await post('/api/passkey/request', { user_id: 888, user_name: 'second person' }, own(2));
console.log('refused request queued:', auto2.queued, '| auto:', auto2.auto);
await page.click('nav >> text=Requests');
await page.waitForSelector('table');
await page.click('nav >> text=Tools');
await page.waitForSelector('text=switched itself back to manual');
await page.screenshot({ path: out + '/04-Auto-tripped.png', fullPage: true });
fakeKeyAllowed = true;
await page.click('text=Switch to automatic');
await page.waitForSelector('text=Automatic passkeys are ON');
await page.click('text=Send waiting requests now');
await page.waitForSelector('text=Sent 1');
await page.screenshot({ path: out + '/04-Auto-run.png', fullPage: true });
await page.click('button:has-text("Back to manual")');
await page.waitForSelector('text=Switched back to manual');
await page.waitForSelector('text=OFF - manual');
await page.click('text=Send a test dmail to me');
await page.waitForSelector('text=Sent to user #1371593');
console.log('dmails at the end:', fakeDmails.map((d) => d.to + ':' + d.title).join(', '));
await page.click('nav >> text=Requests');
await page.waitForSelector('text=automatic passkeys: off');

// switch verification off
await page.click('nav >> text=Tools');
await page.click('text=Turn verification OFF');
await page.waitForSelector('text=Turn verification back ON');
const status = await fetch(base + '/api/status').then((r) => r.json());
console.log('status after switch:', status.verification);
await page.click('text=Log out');
await page.waitForSelector('.login');

// member
await page.fill('input[type=text]', '500');
await page.fill('input[type=password]', keys[500]);
await page.click('button.primary');
await page.waitForSelector('.cards');
await page.click('.cards .card >> nth=0');
await page.waitForSelector('text=Bio (DText source)');
await page.screenshot({ path: out + '/05-member.png', fullPage: true });
console.log('nav tabs for member:', await page.$$eval('nav button', (b) => b.map((x) => x.textContent)));
await page.click('nav >> text=My profile');
await page.waitForSelector('text=Save my profile');
await page.fill('textarea', 'Edited on the site\n[b]works[/b]');
await page.click('text=Save my profile');
await page.waitForSelector('text=Saved.');
await page.screenshot({ path: out + '/06-mine.png', fullPage: true });
const check = await fetch(base + '/api/profile/500').then((r) => r.json());
console.log('bio after site edit:', JSON.stringify(check.profile && check.profile.bio));
await page.click('text=Log out');
await page.waitForSelector('.login');

// verified account without passkey while verification is off: must be refused
await page.fill('input[type=text]', '600');
await page.click('button.primary');
await page.waitForTimeout(500);
console.log('verified, no passkey ->', (await page.textContent('.login')).replace(/\s+/g, ' ').slice(-160));
// unverified account: read-only viewer
await page.fill('input[type=text]', '321');
await page.click('button.primary');
await page.waitForSelector('nav');
console.log('nav tabs for viewer:', await page.$$eval('nav button', (b) => b.map((x) => x.textContent)));
console.log('badge:', await page.textContent('.badge'));
await page.screenshot({ path: out + '/07-viewer.png', fullPage: true });
console.log('console errors:', JSON.stringify(errors));
await browser.close();
srv.close();
fake.close();
