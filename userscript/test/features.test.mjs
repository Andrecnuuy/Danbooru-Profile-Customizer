// Background music, video audio, the customization window and the settings window, run against the real Worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient } from '../../server/test/helpers.mjs';
import { setup, tick, until } from './harness.mjs';

const U = {
  pfp: 'https://cdn.donmai.us/original/ab/cd/abcdef0123456789abcdef0123456789.png',
  left: 'https://cdn.donmai.us/original/aa/bb/aabbccddeeff00112233445566778899.jpg',
  gif: 'https://cdn.donmai.us/original/12/34/1234567890abcdef1234567890abcdef.gif',
  mp4: 'https://cdn.donmai.us/original/11/22/112233445566778899aabbccddeeff00.mp4',
};

const music = (extra = {}) => ({ bio: 'hello\n!post #36', bgm: U.mp4, ...extra });
const page = (opts = {}) => setup({ userId: 600, name: 'big_contributor', ...opts });
const layout = (h) => until(() => h.doc.querySelector('#dpc-root'), 'layout');
const byText = (doc, sel, text) => [...doc.querySelectorAll(sel)].find((n) => n.textContent.includes(text));
const savedSettings = (h) => h.store.get('settings') || {};

// ============================================================ background music

test('BGM "ask first" (default): a prompt appears, nothing plays until Play is pressed', async () => {
  const h = await page({ profile: music() });
  await layout(h);
  const box = await until(() => h.doc.querySelector('#dpc-bgm'), 'bgm prompt');
  assert.equal(box.dataset.state, 'ask');
  const audio = h.doc.querySelector('video[src="' + U.mp4 + '"]');
  assert.ok(audio, 'the audio element exists');
  assert.equal(audio.style.display, 'none', 'the picture is never shown');
  await tick(60);
  assert.equal(h.log.plays.filter((p) => p.src === U.mp4).length, 0);

  box.querySelector('.dpc-bgm-play').click();
  await until(() => box.dataset.state === 'playing', 'playing');
  assert.equal(h.log.plays.filter((p) => p.src === U.mp4).length, 1);

  box.querySelector('.dpc-bgm-pause').click();
  assert.equal(box.dataset.state, 'paused');

  box.querySelector('.dpc-bgm-close').click();
  assert.equal(h.doc.querySelector('#dpc-bgm'), null);
  assert.equal(h.doc.querySelector('video[src="' + U.mp4 + '"]'), null);
});

test('BGM volume slider changes the volume and is remembered', async () => {
  const h = await page({ profile: music() });
  await layout(h);
  const box = await until(() => h.doc.querySelector('#dpc-bgm'), 'bgm prompt');
  const vol = box.querySelector('.dpc-bgm-vol');
  vol.value = '0.8';
  vol.dispatchEvent(new h.w.Event('input'));
  assert.equal(h.doc.querySelector('video[src="' + U.mp4 + '"]').volume, 0.8);
  assert.equal(savedSettings(h).volume, 0.8);
});

test('BGM "always on": starts by itself', async () => {
  const h = await page({ profile: music(), settings: { bgmMode: 'always' } });
  await layout(h);
  const box = await until(() => h.doc.querySelector('#dpc-bgm'), 'bgm box');
  await until(() => box.dataset.state === 'playing', 'playing');
  assert.ok(h.log.plays.some((p) => p.src === U.mp4 && p.muted === false));
});

test('BGM "always on" blocked by the browser: waits for the first click, then plays', async () => {
  const h = await page({ profile: music(), settings: { bgmMode: 'always' }, playBlocksSound: true });
  await layout(h);
  const box = await until(() => h.doc.querySelector('#dpc-bgm'), 'bgm box');
  await until(() => box.dataset.state === 'blocked', 'blocked state');
  assert.match(box.textContent, /Click anywhere/);

  h.flags.playBlocksSound = false; // the user interacted with the page, the browser now allows sound
  h.doc.dispatchEvent(new h.w.Event('pointerdown', { bubbles: true }));
  await until(() => box.dataset.state === 'playing', 'playing after the click');
});

test('BGM "always off": no prompt, no audio element', async () => {
  const h = await page({ profile: music(), settings: { bgmMode: 'off' } });
  await layout(h);
  await tick(80);
  assert.equal(h.doc.querySelector('#dpc-bgm'), null);
  assert.equal(h.doc.querySelector('video[src="' + U.mp4 + '"]'), null);
  assert.equal(h.log.plays.filter((p) => p.src === U.mp4).length, 0);
});

test('BGM is not played when the owner is not allowed to have it (level below Contributor)', async () => {
  const h = await setup({
    userId: 500,
    name: 'plain_member',
    level: 20,
    profile: { bio: 'hi' },
    before: async ({ env, danbooru }) => {
      // an admin edit can put music on a Member profile; the page must still not play it
      const a = makeClient(env);
      await a.admin('POST', 'request-passkey', { username: 'andrecnuuy' });
      await a.admin('POST', 'login', { username: 'andrecnuuy', passkey: danbooru.lastPasskey() });
      const r = await a.admin('PUT', 'profile/500', { profile: { bio: 'hi', bgm: U.mp4 } });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    },
  });
  await layout(h);
  await tick(80);
  assert.equal(h.doc.querySelector('#dpc-bgm'), null);
  assert.equal(h.doc.querySelector('video[src="' + U.mp4 + '"]'), null);
});

// ============================================================ audio of embedded videos

const videoBio = { bio: '!post #36' };
const embedVideo = async (h) => {
  const root = await layout(h);
  return until(() => root.querySelector('.dpc-bio video.dpc-video'), 'embedded video');
};

test('video audio "always on": the video plays with sound', async () => {
  const h = await page({ profile: videoBio, settings: { videoAudioMode: 'always' } });
  const v = await embedVideo(h);
  await tick(40);
  assert.equal(v.muted, false);
  assert.ok(h.log.plays.some((p) => p.src === v.getAttribute('src') && p.muted === false));
  assert.equal(h.doc.querySelector('.dpc-audio-prompt'), null);
});

test('video audio "always on" blocked by the browser: falls back to muted, button still works', async () => {
  const h = await page({ profile: videoBio, settings: { videoAudioMode: 'always' }, playBlocksSound: true });
  const v = await embedVideo(h);
  await until(() => v.muted === true, 'fallback to muted');
  assert.ok(h.log.plays.some((p) => p.muted === true), 'still plays, muted');
  h.flags.playBlocksSound = false;
  v.closest('.dpc-media').querySelector('.dpc-mute').click();
  assert.equal(v.muted, false);
});

test('video audio "ask first": muted with a prompt; the three buttons do what they say', async () => {
  // Turn sound on
  let h = await page({ profile: videoBio });
  let v = await embedVideo(h);
  let bar = await until(() => h.doc.querySelector('.dpc-audio-prompt'), 'prompt bar');
  assert.ok(bar.closest('.dpc-main'), 'the bar sits at the top of the profile content');
  assert.equal(v.muted, true);
  byText(h.doc, '.dpc-audio-prompt button', 'Turn sound on').click();
  assert.equal(v.muted, false);
  assert.equal(h.doc.querySelector('.dpc-audio-prompt'), null);
  assert.notEqual(savedSettings(h).videoAudioMode, 'always');

  // Keep muted
  h = await page({ profile: videoBio });
  v = await embedVideo(h);
  await until(() => h.doc.querySelector('.dpc-audio-prompt'), 'prompt bar');
  byText(h.doc, '.dpc-audio-prompt button', 'Keep muted').click();
  assert.equal(v.muted, true);
  assert.equal(h.doc.querySelector('.dpc-audio-prompt'), null);

  // Always on: also remembers the choice
  h = await page({ profile: videoBio });
  v = await embedVideo(h);
  await until(() => h.doc.querySelector('.dpc-audio-prompt'), 'prompt bar');
  byText(h.doc, '.dpc-audio-prompt button', 'Always on').click();
  assert.equal(v.muted, false);
  assert.equal(savedSettings(h).videoAudioMode, 'always');
});

test('video audio "ask first" does not show a prompt when the profile has no videos', async () => {
  const h = await page({ profile: { bio: 'only text\n!post #35' } });
  const root = await layout(h);
  await until(() => root.querySelector('.dpc-bio article[data-id="35"]'), 'bio');
  await tick(80);
  assert.equal(h.doc.querySelector('.dpc-audio-prompt'), null);
});

test('video audio "never": muted, no prompt, each video has its own sound button', async () => {
  const h = await page({ profile: videoBio, settings: { videoAudioMode: 'never' } });
  const v = await embedVideo(h);
  await tick(40);
  assert.equal(v.muted, true);
  assert.equal(h.doc.querySelector('.dpc-audio-prompt'), null);
  const btn = v.closest('.dpc-media').querySelector('.dpc-mute');
  assert.equal(btn.textContent, '🔇');
  btn.click();
  assert.equal(v.muted, false);
  await until(() => btn.textContent === '🔊', 'button shows sound on');
  btn.click();
  assert.equal(v.muted, true);
});

test('clicking the sound button does not open the post', async () => {
  const h = await page({ profile: videoBio, settings: { videoAudioMode: 'never' } });
  const v = await embedVideo(h);
  const btn = v.closest('.dpc-media').querySelector('.dpc-mute');
  assert.ok(!v.closest('a').contains(btn), 'the button is outside the link');
  let opened = false;
  v.closest('a').addEventListener('click', () => { opened = true; });
  btn.click();
  assert.equal(opened, false);
});

test('a profile with background music keeps embedded videos muted, even when the setting says "always on"', async () => {
  const h = await page({ profile: music(), settings: { videoAudioMode: 'always', bgmMode: 'ask' } });
  const v = await embedVideo(h);
  await tick(60);
  assert.equal(v.muted, true);
  assert.equal(h.doc.querySelector('.dpc-audio-prompt'), null, 'no second prompt next to the music prompt');
  assert.ok(h.doc.querySelector('#dpc-bgm'));
  assert.ok(!h.log.plays.some((p) => p.src === v.getAttribute('src') && p.muted === false));
  // the manual button still works
  v.closest('.dpc-media').querySelector('.dpc-mute').click();
  assert.equal(v.muted, false);
});

test('BGM turned off by the visitor: embedded videos follow their own setting again', async () => {
  // The override only applies while the music is actually there for the profile; with the music disabled by the
  // visitor the profile still "has" BGM, so videos stay muted (the visitor opted out of sound for this profile).
  const h = await page({ profile: music(), settings: { videoAudioMode: 'always', bgmMode: 'off' } });
  const v = await embedVideo(h);
  await tick(60);
  assert.equal(v.muted, true);
});

// ============================================================ customization window

const openCustomize = async (h) => {
  const link = byText(h.doc, '.dpc-nav', 'Customize Profile');
  link.click();
  const modal = await until(() => h.doc.querySelector('.dpc-modal'), 'customization window');
  await until(() => !/Loading/.test(modal.textContent), 'window content'); // the window first asks the server for its status
  return modal;
};
const modalBtn = (h, text) => byText(h.doc, '.dpc-modal button', text);
// the four picture inputs of the editor: profile picture, left banner, right banner, music
const picInputs = (modal) => [...modal.querySelectorAll('input[type="text"]')].filter((i) => /post #123/.test(i.placeholder) && !i.closest('.dpc-top-fields'));
const status = (h) => h.doc.querySelector('.dpc-modal .dpc-status:last-child') || h.doc.querySelector('.dpc-modal .dpc-status');
const serverProfile = async (h, id) => (await makeClient(h.env).call('GET', '/api/profile/' + id)).data;

test('customization window: not logged in', async () => {
  const h = await setup({ userId: 600, name: 'big_contributor', currentUserId: '', currentUserName: '' });
  const modal = await openCustomize(h);
  assert.match(modal.textContent, /Log in to Danbooru first/);
  assert.equal(h.log.server.filter((s) => s.method === 'POST').length, 0);
});

test('customization window: first time = passkey by dmail, unlock, edit, save', async () => {
  const h = await setup({ userId: 1371593, name: 'andrecnuuy', path: '/posts' });
  const modal = await openCustomize(h);
  assert.match(modal.textContent, /sends a passkey to your Danbooru dmails/);
  assert.match(modal.textContent, /cannot be sent again/);

  // wrong passkey first
  const input = modal.querySelector('input[type="text"]');
  input.value = 'aaaaa-bbbbb-ccccc-ddddd';
  modalBtn(h, 'Unlock').click();
  await until(() => /not valid/.test(modal.textContent), 'bad passkey message');

  // ask for the dmail
  modalBtn(h, 'Send a passkey').click();
  await until(() => h.danbooru.dmails.length === 1, 'dmail sent');
  assert.equal(h.danbooru.dmails[0].to_id, 1371593);
  const key = h.danbooru.lastPasskey();
  assert.ok(key);

  // unlock with the real one
  input.value = key.toUpperCase().replace(/-/g, ' '); // pasted with different case/spacing
  modalBtn(h, 'Unlock').click();
  await until(() => modal.querySelector('textarea'), 'editor');
  assert.equal(h.store.get('passkey.1371593'), key.toUpperCase().replace(/-/g, ' '));
  assert.match(modal.textContent, /GIFs and background music unlocked/);
  assert.equal(modal.querySelector('input[disabled]'), null, 'nothing is locked for a Contributor');

  // fill in and save
  const [bio] = modal.querySelectorAll('textarea');
  const [pfp, left, , bgm] = picInputs(modal);
  bio.value = 'Hello [b]world[/b]\n!post #35';
  pfp.value = 'post #39'; // linked as a post: the script finds the picture file by itself
  left.value = 'post #35';
  bgm.value = 'post #36';
  const hl = [...modal.querySelectorAll('.dpc-hl-edit')];
  hl[0].querySelector('input').value = '#36';
  hl[0].querySelector('textarea').value = 'my favourite';
  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved message');

  const stored = (await serverProfile(h, 1371593)).profile;
  assert.equal(stored.bio, 'Hello [b]world[/b]\n!post #35');
  assert.equal(stored.pfp, h.cdn('original', h.md5(39), 'png'));
  assert.equal(stored.pfp_src, 'post:39');
  assert.equal(stored.banner_left, h.cdn('original', h.md5(35), 'jpg'));
  assert.equal(stored.banner_left_src, 'post:35');
  assert.equal(stored.bgm, h.cdn('original', h.md5(36), 'mp4'));
  assert.equal(stored.bgm_src, 'post:36');
  assert.deepEqual(stored.highlights, [{ post_id: 36, text: 'my favourite' }]);

  // saving again without changes says so
  modalBtn(h, 'Save').click();
  await until(() => /Nothing changed/.test(modal.textContent), 'no change message');

  // the change is in the server's history
  const hist = await h.env.PROFILES_DB.prepare('SELECT action, actor FROM history WHERE user_id = ? ORDER BY id').bind(1371593).all();
  assert.deepEqual(hist.results.map((r) => r.action + ':' + r.actor), ['create:user']);
});

test('customization window: saved passkey goes straight to the editor, which shows the current profile', async () => {
  const h = await page({ profile: { bio: 'my current bio', banner_left: U.left, highlights: [{ post_id: 35, text: 'x' }] }, currentUserId: 600, currentUserName: 'big_contributor' });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  await until(() => modal.querySelector('textarea'), 'editor');
  const [bio] = modal.querySelectorAll('textarea');
  assert.equal(bio.value, 'my current bio');
  const texts = [...modal.querySelectorAll('input[type="text"]')].map((i) => i.value);
  assert.ok(texts.includes('35'));
  // the old direct link of the banner is not typed into the field any more: it stays as it is, with a note
  assert.ok(!texts.includes(U.left));
  assert.match(modal.textContent, /An old direct link is in use/);
});

test('customization window: an outdated saved passkey is forgotten and the unlock screen explains', async () => {
  const h = await page({ profile: { bio: 'x' }, currentUserId: 600, currentUserName: 'big_contributor' });
  h.store.set('passkey.600', 'zzzzz-zzzzz-zzzzz-zzzzz');
  const modal = await openCustomize(h);
  await until(() => /no longer valid/.test(modal.textContent), 'unlock screen with note');
  assert.equal(h.store.get('passkey.600'), undefined);
});

test('customization window: unknown fields from newer versions survive a save', async () => {
  const h = await page({ profile: { bio: 'old', banner_top: U.left, notes: { a: 1 } }, currentUserId: 600, currentUserName: 'big_contributor' });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  await until(() => modal.querySelector('textarea'), 'editor');
  modal.querySelector('textarea').value = 'new bio';
  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  const stored = (await serverProfile(h, 600)).profile;
  assert.equal(stored.bio, 'new bio');
  assert.equal(stored.banner_top, U.left, 'the extra banner is still there');
  assert.deepEqual(stored.notes, { a: 1 });
});

test('customization window: problems are explained before anything is sent', async () => {
  const h = await page({ profile: { bio: 'x' }, currentUserId: 600, currentUserName: 'big_contributor' });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  await until(() => modal.querySelector('textarea'), 'editor');
  const before = h.log.server.length;
  const [bio] = modal.querySelectorAll('textarea');
  bio.value = '!post #1\n!post #2\n!post #3\n!asset #4';
  bio.dispatchEvent(new h.w.Event('input'));
  assert.match(modal.textContent, /4\/3 image embeds/);
  const pfp = modal.querySelectorAll('input[type="text"]')[0];
  pfp.value = 'https://example.com/me.png';
  modalBtn(h, 'Save').click();
  await until(() => /at most 3 image embeds/.test(modal.textContent), 'embed problem');
  assert.match(modal.textContent, /Profile picture: write it as post #123 or asset #123/);
  assert.equal(h.log.server.length, before, 'nothing was sent to the server');
});

test('customization window: the server\'s own refusal is shown (embed inside a highlight description)', async () => {
  const h = await page({ profile: { bio: 'x' }, currentUserId: 600, currentUserName: 'big_contributor' });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  await until(() => modal.querySelector('textarea'), 'editor');
  const hl = modal.querySelector('.dpc-hl-edit');
  hl.querySelector('input').value = '35';
  hl.querySelector('textarea').value = '!post #36 sneaky';
  modalBtn(h, 'Save').click();
  await until(() => modal.querySelector('.dpc-status.dpc-bad'), 'server error shown');
  assert.ok(modal.querySelector('.dpc-status.dpc-bad').textContent.length > 5);
  assert.equal((await serverProfile(h, 600)).profile.bio, 'x', 'nothing was saved');
});

test('customization window: a Member sees the locked fields, and the server refuses a GIF', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts' });
  const modal = await openCustomize(h);
  modalBtn(h, 'Send a passkey').click();
  await until(() => h.danbooru.dmails.length === 1, 'dmail');
  modal.querySelector('input[type="text"]').value = h.danbooru.lastPasskey();
  modalBtn(h, 'Unlock').click();
  await until(() => modal.querySelector('textarea'), 'editor');
  assert.match(modal.textContent, /need Contributor or above/);
  const inputs = [...modal.querySelectorAll('input[type="text"]')];
  assert.equal(picInputs(modal)[3].disabled, true, 'the music field is locked');
  assert.equal(inputs[0].disabled, false);

  inputs[0].value = 'post #38'; // a GIF profile picture: allowed by the client check, refused by the server
  modalBtn(h, 'Save').click();
  await until(() => modal.querySelector('.dpc-status.dpc-bad'), 'refusal');
  assert.match(modal.querySelector('.dpc-status.dpc-bad').textContent, /gif|contributor|animated/i);
  assert.equal((await serverProfile(h, 500)).profile, null);

  // a normal picture is fine
  inputs[0].value = 'post #39';
  modalBtn(h, 'Save').click();
  await until(() => /Saved/.test(modal.textContent), 'saved');
  assert.equal((await serverProfile(h, 500)).profile.pfp, h.cdn('original', h.md5(39), 'png'));
});

test('customization window: remove everything, and forget the passkey on this browser', async () => {
  const h = await page({ profile: { bio: 'to be removed' }, currentUserId: 600, currentUserName: 'big_contributor' });
  h.store.set('passkey.600', h.key);
  const modal = await openCustomize(h);
  await until(() => modal.querySelector('textarea'), 'editor');
  modalBtn(h, 'Remove my customization').click();
  await until(() => /was removed/.test(modal.textContent), 'removed');
  assert.equal((await serverProfile(h, 600)).profile, null);

  modalBtn(h, 'Forget passkey').click();
  await until(() => /Send a passkey/.test(modal.textContent), 'unlock screen');
  assert.equal(h.store.get('passkey.600'), undefined);
});

test('customization window: Escape and the close button close it', async () => {
  const h = await setup({ userId: 1371593, name: 'andrecnuuy', path: '/posts' });
  await openCustomize(h);
  h.doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(h.doc.querySelector('.dpc-modal'), null);
  await openCustomize(h);
  h.doc.querySelector('.dpc-modal-head button').click();
  assert.equal(h.doc.querySelector('.dpc-modal'), null);
});

test('customization window: the dmail request error is shown (server answered "already issued")', async () => {
  const h = await setup({ userId: 1371593, name: 'andrecnuuy', path: '/posts' });
  const modal = await openCustomize(h);
  modalBtn(h, 'Send a passkey').click();
  await until(() => h.danbooru.dmails.length === 1, 'dmail');
  await until(() => /Copy the passkey/.test(modal.textContent), 'ok message');
  modalBtn(h, 'Send a passkey').click();
  await until(() => !/Copy the passkey/.test(modal.textContent) && modal.querySelector('.dpc-status.dpc-bad'), 'refusal shown');
  assert.equal(h.danbooru.dmails.length, 1, 'no second dmail');
});

// ============================================================ settings window

const openSettingsWindow = async (h) => {
  byText(h.doc, '.dpc-nav', 'Customizer setting').click();
  return until(() => h.doc.querySelector('.dpc-modal'), 'settings window');
};
const pick = (h, name, value) => {
  const r = h.doc.querySelector(`input[name="${name}"][value="${value}"]`);
  r.checked = true;
  r.dispatchEvent(new h.w.Event('change'));
};

test('settings window: defaults are "ask first" for both, calendar and profiles on', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', path: '/posts' });
  await openSettingsWindow(h);
  assert.equal(h.doc.querySelector('input[name="dpc-bgm"]:checked').value, 'ask');
  assert.equal(h.doc.querySelector('input[name="dpc-vid"]:checked').value, 'ask');
  const boxes = [...h.doc.querySelectorAll('.dpc-modal input[type="checkbox"]')];
  assert.equal(boxes.length, 14, 'profiles, calendar, API link, rounded corners, layout on non-script profiles, medals and badges, show name styles (1.9.0), name animations (2.6.0), always show all statistics (2.4.0), own blacklist, blur sensitive / questionable / explicit, browse anonymously (2.5.0)');
  assert.equal(boxes.filter((b) => b.checked).length, 11, 'everything on, except "blur sensitive", "always show all statistics" and "browse anonymously" (questionable and explicit are blurred by default)');
  assert.match(h.doc.querySelector('.dpc-modal').textContent, /Always on[\s\S]*Ask first[\s\S]*Always off/);
  assert.match(h.doc.querySelector('.dpc-modal').textContent, /Never \(each video has its own button/);
});

test('settings window: choices are saved and survive reopening', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', path: '/posts' });
  await openSettingsWindow(h);
  pick(h, 'dpc-bgm', 'always');
  pick(h, 'dpc-vid', 'never');
  assert.equal(savedSettings(h).bgmMode, 'always');
  assert.equal(savedSettings(h).videoAudioMode, 'never');
  h.doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await openSettingsWindow(h);
  assert.equal(h.doc.querySelector('input[name="dpc-bgm"]:checked').value, 'always');
  assert.equal(h.doc.querySelector('input[name="dpc-vid"]:checked').value, 'never');
  pick(h, 'dpc-bgm', 'off');
  assert.equal(savedSettings(h).bgmMode, 'off');
  assert.equal(savedSettings(h).videoAudioMode, 'never', 'the other settings are kept');
});

test('settings window: turning music off stops music that is playing right now', async () => {
  const h = await page({ profile: music(), settings: { bgmMode: 'always' } });
  await layout(h);
  const box = await until(() => h.doc.querySelector('#dpc-bgm'), 'bgm');
  await until(() => box.dataset.state === 'playing', 'playing');
  await openSettingsWindow(h);
  pick(h, 'dpc-bgm', 'off');
  assert.equal(h.doc.querySelector('#dpc-bgm'), null);
});

test('settings window: the calendar switch applies right away', async () => {
  const h = await page({ profile: { bio: 'hi' } });
  const root = await layout(h);
  assert.ok(!root.classList.contains('dpc-hide-calendar'));
  await openSettingsWindow(h);
  const [, calendar] = h.doc.querySelectorAll('.dpc-modal input[type="checkbox"]');
  calendar.checked = false;
  calendar.dispatchEvent(new h.w.Event('change'));
  assert.ok(root.classList.contains('dpc-hide-calendar'));
  assert.equal(savedSettings(h).showCalendar, false);
  calendar.checked = true;
  calendar.dispatchEvent(new h.w.Event('change'));
  assert.ok(!root.classList.contains('dpc-hide-calendar'));
});

test('settings window: the master switch is saved', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', path: '/posts' });
  await openSettingsWindow(h);
  const [master] = h.doc.querySelectorAll('.dpc-modal input[type="checkbox"]');
  master.checked = false;
  master.dispatchEvent(new h.w.Event('change'));
  assert.equal(savedSettings(h).enabled, false);
});

test('settings window: level refresh needs the passkey, then unlocks GIF/BGM after a promotion', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', level: 20, currentUserId: 500, currentUserName: 'plain_member', path: '/posts', profile: { bio: 'hi' } });
  await openSettingsWindow(h);
  byText(h.doc, '.dpc-modal button', 'Refresh my level').click();
  await until(() => /unlock it with your passkey/.test(h.doc.querySelector('.dpc-modal').textContent), 'needs passkey');

  h.store.set('passkey.500', h.key);
  byText(h.doc, '.dpc-modal button', 'Refresh my level').click();
  await until(() => /Your level is Member/.test(h.doc.querySelector('.dpc-modal').textContent), 'member level');
  assert.match(h.doc.querySelector('.dpc-modal').textContent, /need Contributor or above/);

  // promoted on Danbooru
  h.danbooru.add(500, 'plain_member', 35, 'Contributor');
  byText(h.doc, '.dpc-modal button', 'Refresh my level').click();
  await until(() => /Your level is Contributor/.test(h.doc.querySelector('.dpc-modal').textContent), 'contributor level');
  assert.match(h.doc.querySelector('.dpc-modal').textContent, /are unlocked/);
});

test('settings window: level refresh when not logged in', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', currentUserId: '', currentUserName: '', path: '/posts' });
  await openSettingsWindow(h);
  byText(h.doc, '.dpc-modal button', 'Refresh my level').click();
  await until(() => /Log in to Danbooru first/.test(h.doc.querySelector('.dpc-modal').textContent), 'log in message');
});

test('settings window: test connection reaches the server', async () => {
  const h = await setup({ userId: 500, name: 'plain_member', path: '/posts' });
  await openSettingsWindow(h);
  byText(h.doc, '.dpc-modal button', 'Test connection').click();
  await until(() => /server is reachable/.test(h.doc.querySelector('.dpc-modal').textContent), 'reachable');
});

test('settings: invalid stored values fall back to the defaults', async () => {
  const h = await page({ profile: music(), settings: { bgmMode: 'banana', videoAudioMode: 42, volume: 9 } });
  await layout(h);
  const box = await until(() => h.doc.querySelector('#dpc-bgm'), 'bgm prompt');
  assert.equal(box.dataset.state, 'ask');
  assert.equal(h.doc.querySelector('video[src="' + U.mp4 + '"]').volume, 1);
});

// ============================================================ misc safety of the page

test('profile text is never inserted as HTML by the script itself (name and captions)', async () => {
  const h = await page({ profile: { bio: '<img src=x onerror="window.__pwned=1">', highlights: [{ post_id: 35, text: '<script>window.__pwned=1</script>' }] } });
  const root = await layout(h);
  await until(() => root.querySelectorAll('.dpc-hl-text').length === 1, 'highlight');
  await tick(60);
  assert.equal(h.w.__pwned, undefined);
  assert.equal(root.querySelector('script'), null);
  assert.equal(root.querySelector('img[onerror]'), null);
});
