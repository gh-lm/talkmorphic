'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start, announceSetup } = require('../server');
const limitsLib = require('../lib/limits');
const host = require('../lib/host');
const totp = require('../lib/totp');
const pace = require('../lib/pace');
const sessionLib = require('../lib/session');
const { benchFor } = require('./helpers/host-bench');
const { signedIn, EMAIL, PASSWORD } = require('./helpers/signed-in');
const { wav, png } = require('./helpers/sounds');
const { WORDS } = require('../lib/chat-words-default');
const demo = require('../lib/demo');

const bench = benchFor(__filename);

test('the first opener gives an email and picks a password, and is in', async () => {
  const b = await bench();
  try {
    assert.equal((await b.call('/')).where, '/setup');
    assert.equal((await b.call('/room')).where, '/', 'nothing is drawn before setup');
    assert.equal((await b.call('/setup')).status, 410, 'no link, no setup');
    assert.equal((await b.call('/setup', { method: 'POST', form: { email: EMAIL, password: PASSWORD } })).status, 410, 'the first visitor cannot claim it');
    assert.ok(!host.owner(b.app.store));
    const link = announceSetup(b.app.store, { limits: limitsLib.fromEnv({}), port: 1, log: () => {} });
    const t = new URL(link).searchParams.get('t');
    assert.equal((await b.call(`/setup?t=${t}`)).status, 200);
    const weak = await b.call('/setup', { method: 'POST', form: { t, email: EMAIL, password: 'password1234' } });
    assert.equal(weak.status, 422);
    assert.match(weak.text, /too easy to guess/);
    const odd = await b.call('/setup', { method: 'POST', form: { t, email: 'john smith', password: PASSWORD } });
    assert.equal(odd.status, 422);
    assert.match(odd.text, /Enter an email address/);
    assert.equal((await b.call('/setup', { method: 'POST', form: { t, email: `${'j'.repeat(250)}@example.com`, password: PASSWORD } })).status, 422, 'a long address is refused, not cut short');
    const made = await b.call('/setup', { method: 'POST', form: { t, email: EMAIL, password: PASSWORD } });
    assert.equal(made.where, '/second-step', 'a password alone opens nothing but the page to add a second step');
    assert.equal(settingsOrigin(b), b.base, 'the address the studio was set up on is kept, for passkeys and the links to share');
    assert.equal((await b.call('/room')).where, '/', 'the studio cannot be used yet');
    assert.equal((await b.call('/second-step')).status, 200);
    assert.equal(host.codeOn(b.app.store), false, 'no authenticator until the main host adds one');
    b.useCookie('');
    assert.equal((await b.call('/setup')).where, '/');
    assert.match((await b.call('/setup', { method: 'POST', form: { t, email: 'other@example.com', password: 'another long sentence here' } })).where, /^\/$/);
    assert.ok(host.passwordOk(b.app.store, PASSWORD), 'the first password still stands');
  } finally { await b.stop(); }
});

const settingsOrigin = (b) => require('../lib/settings').read(b.app.store).origin;

test('sign-in is the passkey first, then the email, password and a code: the authenticator\'s or a recovery code', async () => {
  const b = await bench();
  try {
    signedIn(b.app.store);
    const page = await b.call('/sign-in');
    assert.match(page.text, /name="code"/, 'a second step is held, so a code is asked for');
    assert.match(page.text, /Use Passkey/, 'offered unless switched off');
    assert.ok(page.text.indexOf('data-passkey="get"') < page.text.indexOf('name="email"'), 'the passkey button comes first');
    require('../lib/settings').write(b.app.store, { passkeys: false });
    assert.doesNotMatch((await b.call('/sign-in')).text, /Passkey/, 'gone when switched off');
    assert.equal((await b.call('/sign-in/passkey/options', { method: 'POST' })).status, 404);
    require('../lib/settings').write(b.app.store, { passkeys: true });
    const [first, second] = host.newRecoveryCodes(b.app.store);
    assert.equal((await b.call('/sign-in', { method: 'POST', form: { email: 'someone@example.com', password: PASSWORD, code: first } })).status, 422);
    assert.equal((await b.call('/sign-in', { method: 'POST', form: { email: EMAIL, password: 'wrong wrong wrong', code: first } })).status, 422);
    assert.equal((await b.call('/sign-in', { method: 'POST', form: { email: EMAIL, password: PASSWORD, code: '123456' } })).status, 422, 'a wrong code');
    assert.equal((await b.call('/sign-in', { method: 'POST', form: { email: EMAIL, password: PASSWORD } })).status, 422, 'no code');
    assert.equal(host.recoveryLeft(b.app.store), 10, 'nothing was spent');
    assert.equal((await b.call('/sign-in', { method: 'POST', form: { email: 'John@Example.com', password: PASSWORD, code: first.toLowerCase().replace(/-/g, ' ') } })).where, '/room', 'the email in any case, a recovery code as typed');
    assert.equal(host.recoveryLeft(b.app.store), 9);
    b.useCookie('');
    assert.equal((await b.call('/sign-in', { method: 'POST', form: { email: EMAIL, password: PASSWORD, code: first } })).status, 422, 'a recovery code works once');
    assert.equal((await b.call('/sign-in', { method: 'POST', form: { email: EMAIL, password: 'wrong wrong wrong', code: second } })).status, 422);
    assert.equal(host.recoveryLeft(b.app.store), 9, 'a wrong password spends no code');

    b.useCookie(signedIn(b.app.store));
    await b.call('/account/authenticator/new', { method: 'POST' });
    const secret = host.owner(b.app.store).totp.next;
    assert.equal((await b.call('/account/authenticator', { method: 'POST', form: { code: totp.now(secret), current: PASSWORD } })).where, '/account#authenticator');
    assert.equal(host.codeOn(b.app.store), true);
    b.useCookie('');
    const later = Date.now() + 30000;
    const code = totp.now(secret, later);
    assert.equal(host.codeOk(b.app.store, code), true, 'a good code is good');
    assert.equal(host.codeOk(b.app.store, code), false, 'and not twice');

    b.useCookie(signedIn(b.app.store));
    assert.equal((await b.call('/account/authenticator/off', { method: 'POST', form: { code: '000000', current: PASSWORD } })).status, 422);
    assert.equal(host.codeOn(b.app.store), true);
    const o = b.app.store.all('owner')[0];
    b.app.store.put('owner', { ...o, totp: { ...o.totp, lastStep: 0 } });
    await b.call('/account/authenticator/off', { method: 'POST', form: { code: totp.now(secret), current: PASSWORD } });
    assert.equal(host.codeOn(b.app.store), false);
  } finally { await b.stop(); }
});

test('a post from another site is refused, and signing out ends the session', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    const elsewhere = await b.call('/room/open', { method: 'POST', origin: 'https://evil.example' });
    assert.equal(elsewhere.status, 403);
    const opened = await b.call('/room/open', { method: 'POST' });
    assert.match(opened.where, /^\/studio\/r\/[^?]+\?t=/);
    assert.equal(b.app.studio.signal.rooms.size, 1);
    const list = await b.call('/room');
    assert.match(list.text, /Open Room/);
    await b.call('/sign-out', { method: 'POST' });
    assert.equal((await b.call('/room')).where, '/');
  } finally { await b.stop(); }
});

test('the way back in works once, sets a new password, removes every second step, and signs every other browser out', async () => {
  const b = await bench();
  try {
    const other = signedIn(b.app.store);
    const token = host.writeLink(b.dataDir);
    const opened = await b.call(`/recover?t=${encodeURIComponent(token)}`);
    assert.equal(opened.where, '/recover');
    const done = await b.call('/recover', { method: 'POST', form: { password: 'a brand new sentence for later' } });
    assert.equal(done.where, '/second-step', 'a new second step is asked for before anything else');
    assert.ok(host.passwordOk(b.app.store, 'a brand new sentence for later'));
    assert.equal(host.codeOn(b.app.store), false);
    assert.equal(host.secondOn(b.app.store), false, 'the old passkeys are gone too');
    assert.equal(host.recoveryLeft(b.app.store), 0, 'and the old recovery codes');
    assert.equal((await b.call('/room')).where, '/', 'nothing opens until it is added');
    assert.equal(host.seen(b.app.store, other.split('=')[1]), null, 'the other browser is signed out');
    b.useCookie('');
    assert.equal((await b.call(`/recover?t=${encodeURIComponent(token)}`)).status, 410, 'the link is spent');
  } finally { await b.stop(); }
});

test('Recordings hands over each file as a download and deletes a take for good', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    const m = await b.app.media.save({ accountId: 'owner', source: wav(300), name: 'Greta.wav', kind: 'audio' });
    b.app.store.put('recordings', {
      id: 'rec1', accountId: 'owner', sessionTitle: 'The Cheese Podcast', roomCode: 'x', startedAt: '2026-11-30T10:00:00.000Z', durationMs: 61000,
      guests: [{ name: 'Greta', seat: 'guest' }], tracks: [{ peerId: 'p', name: 'Greta', seat: 'guest', mediaId: m.id, bytes: m.bytes }],
      chapters: [{ startTime: 0, title: 'Start' }, { startTime: 30, title: 'Cheese' }],
    });
    const list = await b.call('/recordings');
    assert.match(list.text, /Greta/);
    const file = await b.call(`/recordings/rec1/files/${m.id}`);
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-disposition'), /^attachment; filename="The-Cheese-Podcast_2026-11-30_10-00_Greta\.wav"$/);
    assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
    assert.match(list.text, new RegExp(`data-preview="/recordings/rec1/files/${m.id}\\?play=1" data-kind="audio"`));
    const played = await b.call(`/recordings/rec1/files/${m.id}?play=1`);
    assert.equal(played.status, 200);
    assert.equal(played.headers.get('content-disposition'), null);
    assert.match(list.text, new RegExp(`href="/recordings/rec1/files/${m.id}" download><span>OGG</span>`));
    for (const k of ['mp3', 'wav']) assert.match(list.text, new RegExp(`data-convert="${k}" data-src="/recordings/rec1/files/${m.id}"`));
    assert.match(list.text, /\/ui\/js\/convert\.js/);
    assert.match(list.text, /<span>Chapters \(JSON\)<\/span>/);
    assert.match(list.text, /<code id="ts-rec1" hidden>00:00 Start\n00:30 Cheese<\/code>/);
    assert.match(list.text, /data-copy="#ts-rec1"[^>]*><span>Copy Timestamps<\/span>/);
    assert.match(list.text, /<span class="kind-word">Audio<\/span>/);
    for (const [mime, word, mkv] of [['video/mp4', 'MP4', 1], ['video/webm', 'WebM', 1], ['video/x-matroska', 'MKV', 0]]) {
      b.app.store.put('recordings', { id: 'vid', accountId: 'owner', startedAt: '2026-11-30T10:00:00.000Z', durationMs: 1000, tracks: [], video: { mediaId: 'v1', bytes: 10, mime } });
      const text = (await b.call('/recordings')).text;
      assert.match(text, new RegExp(`/recordings/vid/files/v1" download><span>${word}</span>`), mime);
      assert.equal((text.match(/data-convert="mkv" data-src="\/recordings\/vid\//g) || []).length, mkv, mime);
    }
    b.app.store.remove('recordings', 'vid');
    assert.doesNotMatch(list.text, /as=wav/);
    assert.match((await b.call('/recordings/rec1/chapters.json')).text, /"title": "Cheese"/);
    assert.equal((await b.call('/recordings/rec1/files/not-a-file')).status, 404, 'only the take\'s own files');
    await b.call('/recordings/rec1/delete', { method: 'POST' });
    assert.equal(b.app.store.get('recordings', 'rec1'), null);
    assert.equal(b.app.media.get(m.id), null);
    assert.equal(fs.existsSync(path.join(b.dataDir, 'files', m.id)), false, 'the file is gone from the disk');
  } finally { await b.stop(); }
});

test('Settings saves the session, refuses a bad color, and keeps a logo cleaned of nothing it was not sent', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    const saved = await b.call('/settings/session', { method: 'POST', form: { title: 'The Cheese Podcast', hostName: 'John Smith', accent: '#1e3a8a', live: '1' } });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(sessionLib.get(b.app.store).accent, '#1E3A8A');
    const bad = await b.call('/settings/session', { method: 'POST', form: { title: 'x', accent: 'blue', live: '1' } });
    assert.equal(bad.status, 422);
    assert.match(JSON.parse(bad.text).error, /colour like #FF5721/);

    const form = new FormData();
    form.set('role', 'logo');
    form.set('file', new Blob([png(32)], { type: 'image/png' }), 'logo.png');
    const up = await b.call('/settings/files', { method: 'POST', body: form });
    assert.equal(up.status, 303, up.text);
    const logo = sessionLib.get(b.app.store).logo;
    assert.ok(b.app.media.get(logo), 'the logo is kept');
    const notPicture = new FormData();
    notPicture.set('role', 'backdrop');
    notPicture.set('file', new Blob(['<svg onload="x()"></svg>'], { type: 'image/png' }), 'x.png');
    const refused = await b.call('/settings/files', { method: 'POST', body: notPicture });
    assert.equal(refused.status, 422);
    assert.match(refused.text, /not a JPEG, PNG, WebP or GIF/);
  } finally { await b.stop(); }
});

test('every page is sent with the policy and carries no inline script', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    for (const p of ['/room', '/recordings', '/settings', '/going-live', '/account', '/live', '/live/view']) {
      const page = await b.call(p);
      assert.equal(page.status, 200, p);
      assert.match(page.headers.get('content-security-policy') || '', /script-src 'self'/, p);
      assert.doesNotMatch(page.text, /<script>(?!<)|<script(?![^>]*\b(src=|type="application\/json"))[^>]*>|\son[a-z]+="|<style/i, `${p} holds no inline script or style`);
    }
  } finally { await b.stop(); }
});

test('review fixes: ticks survive an autosave, Open lasts a session, names keep their ending, the pace is per person behind a proxy', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    const form = new FormData();
    for (const [k, v] of [['chatForm', '1'], ['chatFilter', 'edges'], ['chatDefault', '1'], ['chatWords', ''], ['live', '1']]) form.append(k, v);
    for (const w of WORDS.slice(2)) form.append('chatBlock', w);
    assert.equal((await b.call('/going-live/words', { method: 'POST', body: form })).status, 200);
    const allowed = require('../live/state').get(b.app.store, sessionLib.get(b.app.store)).chatAllowed;
    assert.deepEqual(allowed.slice().sort(), [WORDS[0], WORDS[1]].sort(), 'both unticked words are let through');
    const page = (await b.call('/going-live')).text;
    assert.match(page, /<details class="word-list"><summary>Default Words \(may offend\)<\/summary>/, 'the list is out of sight until asked for');
    assert.match(page, new RegExp(`name="chatBlock" value="${WORDS[2]}" checked`));
    assert.doesNotMatch(page, new RegExp(`name="chatBlock" value="${WORDS[0]}" checked`));

    const t = /\/studio\/r\/[^?]+\?t=([^"&]+)/.exec((await b.call('/room/open', { method: 'POST' })).where)[1];
    const rec = [...b.app.studio.signal.tokens.values()].filter((x) => x.seat === 'host').sort((x, y) => y.expires - x.expires)[0];
    assert.ok(rec.expires - Date.now() > 12 * 3600 * 1000, 'good for most of a day');
    assert.ok(b.app.studio.signal.checkToken(decodeURIComponent(t)), 'and it opens the room');

    const long = await b.app.media.save({ accountId: 'owner', source: wav(50), name: `${'x'.repeat(200)}.opus`, kind: 'audio' });
    assert.match(long.name, /\.opus$/);
    assert.ok(long.name.length <= 120);

    for (let i = 0; i < 10; i++) await b.call('/sign-in', { method: 'POST', form: { password: 'wrong wrong wrong', code: '1' }, headers: { 'x-forwarded-for': '203.0.113.9' } });
    const them = await b.call('/sign-in', { method: 'POST', form: { password: 'wrong wrong wrong', code: '1' }, headers: { 'x-forwarded-for': '203.0.113.9' } });
    assert.equal(them.status, 429, 'the guesser is slowed');
    const me = await b.call('/sign-in', { method: 'POST', form: { password: 'wrong wrong wrong', code: '1' }, headers: { 'x-forwarded-for': '198.51.100.7' } });
    assert.equal(me.status, 422, 'somebody else is still heard');
  } finally { await b.stop(); }
});

test('a take with no room is read by the signed-in host only, not with any room\'s host link', async () => {
  const b = await bench();
  try {
    signedIn(b.app.store);
    const made = b.app.studio.signal.createRoom({ accountId: 'owner', sessionId: 'main', sessionTitle: 'Cheese' });
    b.app.store.put('recordings', { id: 'demo-take', roomCode: '', accountId: 'owner', tracks: [{ name: 'Greta', mediaId: 'm1', tokenHash: 'th', linkHash: 'lh', upKeys: ['uk'] }] });
    assert.equal((await b.call(`/studio/recordings/demo-take?t=${made.hostToken}`)).status, 403);
    b.useCookie(signedIn(b.app.store));
    const got = await b.call('/studio/recordings/demo-take');
    assert.equal(got.status, 200);
    assert.deepEqual(JSON.parse(got.text).tracks, [{ name: 'Greta', mediaId: 'm1' }], 'no link or upload key hashes leave the server');
  } finally { await b.stop(); }
});

test('Settings plays the host\'s own sounds and clips, and never a take\'s files', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    const sound = await b.app.media.save({ accountId: 'owner', source: wav(100), name: 'ding.wav', kind: 'audio', role: 'sound' });
    const take = await b.app.media.save({ accountId: 'owner', source: wav(100), name: 'Greta.wav', kind: 'audio' });
    const page = await b.call('/settings');
    assert.match(page.text, new RegExp(`data-preview="/settings/files/${sound.id}" data-kind="audio"`));
    const got = await b.call(`/settings/files/${sound.id}`);
    assert.equal(got.status, 200);
    assert.match(got.headers.get('content-type'), /^audio\//);
    assert.equal((await b.call(`/settings/files/${take.id}`)).status, 404, 'a take is served from Recordings only');
  } finally { await b.stop(); }
});

test('Options saves the two switches on their own, and with the relay on, Address takes its public IP and rewrites the relay\'s config', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    host.swapSecret(b.app.store, totp.now(host.newSecret(b.app.store)));
    const settingsLib = require('../lib/settings');
    assert.equal(settingsLib.passkeysOn(b.app.store) && settingsLib.relayOn(b.app.store), true);
    const page = (await b.call('/settings')).text;
    assert.match(page, /name="passkeys" value="1" checked/);
    assert.match(page, /name="relay" value="1" checked/);
    assert.equal((await b.call('/settings/options', { method: 'POST', form: { live: '1', relay: '1' } })).status, 200);
    assert.equal(settingsLib.passkeysOn(b.app.store), false);
    assert.equal(settingsLib.relayOn(b.app.store), true);
    assert.doesNotMatch((await b.call('/settings')).text, /name="passkeys" value="1" checked/);
    assert.equal((await b.call('/settings/options', { method: 'POST', form: { live: '1' } })).status, 200);
    assert.equal(settingsLib.relayOn(b.app.store), false);
    assert.doesNotMatch((await b.call('/settings')).text, /name="relayIp"/, 'no public IP without the relay');
    fs.rmSync(path.join(b.dataDir, 'turn'), { recursive: true });
    await b.call('/settings/options', { method: 'POST', form: { live: '1', relay: '1', passkeys: '1' } });
    assert.equal(fs.existsSync(path.join(b.dataDir, 'turn', 'turnserver.conf')), true, 'written as the relay is switched on');
    assert.match((await b.call('/settings')).text, /name="relayIp"/);
    const bad = await b.call('/settings/address', { method: 'POST', form: { origin: b.base, relayIp: '203.0.113', live: '1' } });
    assert.equal(bad.status, 422);
    const ok = await b.call('/settings/address', { method: 'POST', form: { origin: b.base, relayIp: '203.0.113.7', live: '1' } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal((await b.call('/settings')).text.includes('id="relay"'), false, 'no Relay card to fill in');
    assert.match(fs.readFileSync(path.join(b.dataDir, 'turn', 'turnserver.conf'), 'utf8'), /^external-ip=203\.0\.113\.7$/m);
    fs.rmSync(path.join(b.dataDir, 'turn'), { recursive: true });
    fs.writeFileSync(path.join(b.dataDir, 'turn'), 'not a folder');
    const stuck = await b.call('/settings/address', { method: 'POST', form: { origin: b.base, relayIp: '203.0.113.8', live: '1' } });
    assert.equal(stuck.status, 422, 'a relay config that cannot be written is said, not a server error');
    assert.match(stuck.text, /Restart Talkmorphic/);
  } finally { await b.stop(); }
});

test('the watch page carries the main host\'s words, with links, and the logo when switched on', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    const logo = await b.app.media.save({ accountId: 'owner', source: png(32), name: 'logo.png', kind: 'image', role: 'logo', browser: true });
    sessionLib.save(b.app.store, { logo: logo.id });
    assert.equal((await b.call('/live/logo')).status, 404, 'no logo until switched on');
    const saved = await b.call('/going-live/page', { method: 'POST', form: { watchText: '\nFridays at eight.\n\nMore at https://example.com/more <b>\n\n', watchLogo: '1', live: '1' } });
    assert.equal(saved.status, 200, saved.text);
    const page = (await b.call('/live')).text;
    assert.match(page, /<p class="lv-about"><br>Fridays at eight\.<br><br>More at <a href="https:\/\/example\.com\/more" rel="noopener nofollow ugc" target="_blank">example\.com\/more<\/a> &lt;b&gt;<\/p>/, 'blank lines kept, the first one too, and none left at the end');
    assert.match(page, /<img class="lv-logo" src="\/live\/logo"/);
    assert.equal(sessionLib.get(b.app.store).chatSeconds, 20, '20 seconds until changed');
    assert.match((await b.call('/going-live')).text, /<option value="20" selected>20 seconds<\/option>/);
    assert.equal((await b.call('/going-live/onscreen', { method: 'POST', form: { chatSeconds: '0', live: '1' } })).status, 200);
    assert.equal(sessionLib.get(b.app.store).chatSeconds, 0);
    assert.match((await b.call('/going-live')).text, /<option value="0" selected>Until closed<\/option>/);
    const odd = await b.call('/going-live/onscreen', { method: 'POST', form: { chatSeconds: '7', live: '1' } });
    assert.match(odd.text, /Choose a time/);
    assert.equal(sessionLib.get(b.app.store).chatSeconds, 0, 'nothing off the list is kept');
    b.useCookie('');
    const img = await b.call('/live/logo');
    assert.equal(img.status, 200);
    assert.match(img.headers.get('content-type'), /^image\//);
    const long = await b.call('/going-live/page', { method: 'POST', form: { watchText: 'x'.repeat(1001), live: '1' } });
    assert.equal(long.status, 401, 'signed out, nothing is saved');
  } finally { await b.stop(); }
});

test('the watch address can be copied or opened in a new tab; the OBS one only copied', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    const page = (await b.call('/going-live')).text;
    assert.match(page, /<a class="btn btn-secondary" href="[^"]*\/live" target="_blank" rel="noopener" aria-label="Open watch page"><span>Open<\/span><\/a>/);
    assert.equal((page.match(/data-copy="#live-[a-z]+"[^>]*><span>Copy<\/span>/g) || []).length, 2, 'Copy in words, twice');
    assert.doesNotMatch(page, /href="[^"]*\/live\/view" target="_blank"/);
  } finally { await b.stop(); }
});

test('YouTube saves as it is typed, and Test says whether the server answers', async () => {
  const b = await bench();
  const listener = require('node:net').createServer((c) => c.destroy());
  await new Promise((r) => listener.listen(0, '127.0.0.1', r));
  try {
    b.useCookie(signedIn(b.app.store));
    const bad = await b.call('/going-live/youtube', { method: 'POST', form: { url: 'http://nope', key: '', live: '1' } });
    assert.equal(bad.status, 422);
    const up = `rtmp://127.0.0.1:${listener.address().port}/live2`;
    assert.equal((await b.call('/going-live/youtube', { method: 'POST', form: { url: up, key: 'abcd-1234', live: '1' } })).status, 200);
    assert.equal(sessionLib.get(b.app.store).youtube.key, 'abcd-1234');
    assert.equal((await b.call('/going-live/youtube', { method: 'POST', form: { url: up, key: '', live: '1' } })).status, 200);
    assert.equal(sessionLib.get(b.app.store).youtube.key, 'abcd-1234', 'a blank box keeps the key');
    const ok = await b.call('/going-live/youtube/test', { method: 'POST', form: { url: up, key: '' } });
    assert.equal(ok.where, '/going-live#youtube');
    assert.equal(sessionLib.get(b.app.store).youtube.ok, true);
    const closed = await new Promise((r) => { const s = require('node:net').createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
    const no = await b.call('/going-live/youtube/test', { method: 'POST', form: { url: `rtmp://127.0.0.1:${closed}/live2`, key: '' } });
    assert.equal(no.status, 422);
    assert.match(no.text, /No response/);
    await b.call('/going-live/youtube/clear', { method: 'POST' });
    assert.equal(sessionLib.get(b.app.store).youtube.key || '', '');
  } finally { listener.close(); await b.stop(); }
});

test('the next session is typed in the time zone set under Settings', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    const saved = await b.call('/settings/time', { method: 'POST', form: { timeZone: 'Europe/London', clock: '12', live: '1' } });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(sessionLib.get(b.app.store).clock, '12', 'the clock is kept beside the zone');
    const settings = (await b.call('/settings')).text;
    assert.match(settings, /<div class="row-2-1">.*id="address".*id="time"/s, 'Time sits to the right of Address');
    assert.match(settings, /<div class="row-even">.*id="session".*id="logo"/s, 'Session and Logo share a row');
    assert.equal((await b.call('/going-live/next', { method: 'POST', form: { nextAt: '2026-07-04T20:00', live: '1' } })).status, 200);
    assert.equal(require('../live/state').get(b.app.store, sessionLib.get(b.app.store)).nextAt, '2026-07-04T19:00:00.000Z');
    const page = (await b.call('/going-live')).text;
    assert.match(page, /Date and Time \(Europe\/London\)<\/label><input type="datetime-local" id="f-nextAt" name="nextAt" value="2026-07-04T20:00">/);
  } finally { await b.stop(); }
});

test('one room: people keep their links until removed, a group link resets, and the room switches on and off', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    const first = await b.call('/room');
    assert.match(first.text, /No people yet/);
    assert.match(first.text, /Make Group Link/);
    assert.doesNotMatch(first.text, /id="s-room-on"[^>]*checked/, 'off until switched on');

    assert.equal((await b.call('/room/people', { method: 'POST', form: { name: '  ' } })).status, 422);
    assert.equal((await b.call('/room/people', { method: 'POST', form: { name: 'Greta' } })).where, '/room');
    const page = (await b.call('/room')).text;
    assert.match(page, /<strong class="person-name">Greta<\/strong>/);
    const link = /\/studio\/r\/([^?]+)\?t=([^<"]+)/.exec(page);
    const { signal } = b.app.studio;
    const tok = signal.tokens.get(require('node:crypto').createHash('sha256').update(link[2]).digest('hex'));
    assert.ok(tok.expires - Date.now() > 10 * 365 * 24 * 3600 * 1000, 'the link lasts until it is removed');

    assert.match((await b.call(`/studio/r/${link[1]}?t=${link[2]}`)).text, /Room Closed/);
    await b.call('/room/state', { method: 'POST', form: { on: '1' } });
    assert.doesNotMatch((await b.call(`/studio/r/${link[1]}?t=${link[2]}`)).text, /Room Closed/);
    assert.match((await b.call('/room')).text, /id="s-room-on"[^>]*checked/);

    const opened = await b.call('/room/open', { method: 'POST' });
    assert.match(opened.where, new RegExp(`^/studio/r/${link[1]}\\?t=`));
    const { Signal } = require('../studio/signal');
    const again = new Signal({ keep: b.app.store });
    try {
      assert.ok(again.checkToken(decodeURIComponent(link[2]), link[1]), 'kept across a restart');
      const kept = again.room(link[1]);
      kept.lastSeen = 0;
      again.sweep();
      assert.ok(again.room(link[1]), 'never swept away');
    } finally { again.close(); }

    await b.call('/room/group', { method: 'POST' });
    const g1 = /\/studio\/j\/[^?]+\?t=([^<"]+)/.exec((await b.call('/room')).text)[1];
    assert.equal(/\/studio\/j\/[^?]+\?t=([^<"]+)/.exec((await b.call('/room')).text)[1], g1, 'the same link each time the page is drawn');
    await b.call('/room/group', { method: 'POST' });
    const g2 = /\/studio\/j\/[^?]+\?t=([^<"]+)/.exec((await b.call('/room')).text)[1];
    assert.notEqual(g2, g1);
    assert.equal(signal.checkToken(decodeURIComponent(g1), link[1]), null, 'the old group link stops');

    const id = signal.room(link[1]).seats.find((x) => x.name === 'Greta').id;
    await b.call(`/room/people/${id}/remove`, { method: 'POST' });
    assert.equal(signal.checkToken(decodeURIComponent(link[2]), link[1]), null);
    assert.match((await b.call('/room')).text, /No people yet/);
  } finally { await b.stop(); }
});

test('Reset Room puts everybody out and kills every link, but not while recording', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    await b.call('/room/people', { method: 'POST', form: { name: 'Greta' } });
    await b.call('/room/group', { method: 'POST' });
    const { signal } = b.app.studio;
    const r = b.app.studio.theRoom();
    const link = /\/studio\/r\/[^?]+\?t=([^<"]+)/.exec((await b.call('/room')).text)[1];
    r.recording = true;
    const refused = await b.call('/room/reset', { method: 'POST' });
    assert.equal(refused.status, 409);
    assert.match(refused.text, /Stop the recording first/);
    r.recording = false;
    assert.equal((await b.call('/room/reset', { method: 'POST' })).where, '/room');
    assert.equal(b.app.studio.theRoom(), null);
    assert.equal(signal.checkToken(decodeURIComponent(link)), null, 'the old link is dead');
    const fresh = (await b.call('/room')).text;
    assert.match(fresh, /No people yet/);
    assert.match(fresh, /Make Group Link/);
    await b.call('/room/open', { method: 'POST' });
    assert.equal(b.app.studio.theRoom().shut, true, 'a new room, switched off');
    assert.notEqual(b.app.studio.theRoom().code, r.code);
  } finally { await b.stop(); }
});

test('an install from the days of usernames loses its username, signs in by password, then by the email saved on Account', async () => {
  const b = await bench();
  try {
    signedIn(b.app.store);
    const { email: _e, ...old } = host.owner(b.app.store);
    b.app.store.put('owner', { ...old, username: 'johnsmith' });
    host.dropUsername(b.app.store);
    assert.equal('username' in host.owner(b.app.store), false, 'the username is wiped');
    assert.equal((await b.call('/sign-in', { method: 'POST', form: { email: 'anything@example.com', password: PASSWORD, code: host.newRecoveryCodes(b.app.store)[0] } })).where, '/room', 'no email yet: the password and a code');
    b.useCookie(signedIn(b.app.store));
    assert.match((await b.call('/account')).text, /name="email"/);
    assert.equal((await b.call('/account/email', { method: 'POST', form: { email: 'not an email' } })).status, 422);
    await b.call('/account/email', { method: 'POST', form: { email: 'greta@example.com' } });
    b.useCookie('');
    const codes = host.newRecoveryCodes(b.app.store);
    assert.equal((await b.call('/sign-in', { method: 'POST', form: { email: 'anything@example.com', password: PASSWORD, code: codes[0] } })).status, 422, 'now the email counts');
    assert.equal((await b.call('/sign-in', { method: 'POST', form: { email: 'greta@example.com', password: PASSWORD, code: codes[0] } })).where, '/room');
  } finally { await b.stop(); }
});

test('timestamps for a description: 00:00 first, H:MM:SS past an hour, a three-hour session included', () => {
  const { timestamps } = require('../host/pages');
  assert.equal(timestamps([{ startTime: 0, title: 'Intro' }, { startTime: 750, title: 'News' }]), '00:00 Intro\n12:30 News');
  assert.equal(timestamps([{ startTime: 0, title: 'Intro' }, { startTime: 3599.9, title: 'Late' }, { startTime: 3600, title: 'Hour' }, { startTime: 10805, title: 'Three' }]),
    '00:00 Intro\n59:59 Late\n1:00:00 Hour\n3:00:05 Three');
  assert.equal(timestamps([]), '');
});

test('while the demo is in, every signed-in page has the bar, and Delete Demo takes it away and comes back to the same page', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    for (const p of ['/room', '/recordings', '/settings', '/going-live', '/account']) assert.doesNotMatch((await b.call(p)).text, /demo-bar/, `${p} before the demo`);
    await demo.seed(b.app.store, b.app.media);
    for (const p of ['/room', '/recordings', '/settings', '/going-live', '/account']) {
      const page = (await b.call(p)).text;
      assert.match(page, /class="demo-bar"/, `${p} has the bar`);
      assert.match(page, new RegExp(`name="back" value="${p}"`), `${p} comes back to itself`);
    }
    const gone = await b.call('/settings/demo/delete', { method: 'POST', form: { back: '/recordings' } });
    assert.equal(gone.where, '/recordings');
    assert.equal(demo.shown(b.app.store), false);
    assert.doesNotMatch((await b.call('/recordings')).text, /demo-bar|The Cheese Podcast/);
    assert.equal((await b.call('/settings/demo/delete', { method: 'POST', form: { back: 'https://example.com/' } })).where, '/room', 'only back to a page of its own');
  } finally { await b.stop(); }
});

test('every box a person types in shows a faint example until it is clicked', async () => {
  const b = await bench();
  try {
    signedIn(b.app.store);
    assert.match((await b.call('/sign-in')).text, /type="email"[^>]*placeholder="john@example.com"/);
    b.useCookie(signedIn(b.app.store));
    assert.match((await b.call('/going-live')).text, /id="f-key"[^>]*placeholder="/);
    const css = fs.readFileSync(path.join(__dirname, '..', 'ui', 'css', 'style.css'), 'utf8');
    assert.match(css, /:focus::placeholder \{ color: transparent; \}/, 'gone the moment the box is clicked');
  } finally { await b.stop(); }
});
