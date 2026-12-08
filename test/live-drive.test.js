'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const state = require('../live/state');
const { start } = require('../server');
const sessionLib = require('../lib/session');
const settingsLib = require('../lib/settings');
const { portsFor } = require('./helpers/free-port');

const [PORT_A, PORT_B, PORT_C] = portsFor(__filename, 3);

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { }

const SCREENS = path.join(__dirname, 'screens');

async function bench(port) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-live-drive-'));
  const app = await start({ dataDir, port, bind: '127.0.0.1' });
  sessionLib.save(app.store, { title: 'The Cheese Podcast', hostName: 'Wendy' });
  const base = `http://127.0.0.1:${app.port}`;
  settingsLib.write(app.store, { origin: base });
  return {
    store: app.store, session: sessionLib.get(app.store), studio: app.studio, live: app.live, base,
    stop: async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); },
  };
}

test('a host goes live, a visitor watches and writes, the host answers and stops the name', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const b = await bench(PORT_A);
  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const errors = [];
  const open = async (url, size = { width: 1400, height: 950 }) => {
    const ctx = await browser.newContext({ permissions: ['microphone'], viewport: size, colorScheme: 'dark' });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${url}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${url}: ${m.text()}`); });
    await page.goto(url);
    return page;
  };
  try {
    fs.mkdirSync(SCREENS, { recursive: true });
    const made = b.studio.signal.createRoom({ accountId: b.session.accountId, sessionId: b.session.id, sessionTitle: b.session.title, hostName: 'Wendy' });

    const visitor = await open(`${b.base}/live`);
    await visitor.waitForSelector('.lv-off #game');
    assert.ok(await visitor.$('#game'), 'something to be going on with');
    await visitor.screenshot({ path: path.join(SCREENS, 'live-1-off-air.png'), fullPage: true });
    const phone = await open(`${b.base}/live`, { width: 390, height: 844 });
    await phone.waitForSelector('.lv-off #game');
    await phone.screenshot({ path: path.join(SCREENS, 'live-2-off-air-phone.png'), fullPage: true });
    await phone.context().close();

    const host = await open(`${b.base}/studio/r/${made.code}?t=${made.hostToken}`);
    await host.waitForSelector('#start:not([disabled])', { timeout: 20000 });
    assert.equal(await host.isVisible('#live-panel'), false, 'not on the join screen');
    await host.click('#start');
    await host.click('#hp-live');
    await host.waitForSelector('#host-panel #live-panel', { timeout: 10000 });
    const address = await host.$eval('#live-address', (e) => e.textContent);
    assert.match(address, /\/live$/, 'the address to share is on the page to copy');
    assert.match(await host.$eval('#live-view', (e) => e.textContent), /\/live\/view$/);
    await host.screenshot({ path: path.join(SCREENS, 'live-3-room-panel.png'), fullPage: true });

    await host.click('#live-go');
    assert.equal(await host.$eval('#live-go', (e) => e.textContent), 'Press Again');
    assert.equal(b.store.all('live').filter((r) => r.on).length, 0, 'one press broadcasts nothing');

    await host.click('#live-go');
    await host.waitForFunction(() => document.getElementById('live-state').textContent === 'Live', null, { timeout: 10000 });
    await host.waitForSelector('#host-chat:not([hidden]) #live-lines', { timeout: 10000 });
    assert.equal(state.get(b.store, b.session).on, true);

    await visitor.waitForSelector('.live-chat', { timeout: 15000 });
    await visitor.waitForSelector('.lv-bar .on-air');
    await visitor.waitForFunction(() => {
      var s = window.__live && window.__live.state();
      return s && s.pc && s.pc.connectionState === 'connected';
    }, null, { timeout: 25000 });
    await visitor.waitForFunction(() => {
      var v = document.getElementById('stage');
      return v && !v.hidden && v.srcObject && v.srcObject.getVideoTracks().length > 0 && v.srcObject.getAudioTracks().length > 0 && v.videoWidth > 0;
    }, null, { timeout: 15000 });
    assert.equal(await visitor.$eval('#stage', (e) => e.controls), false, 'no play button on a live session');
    const sent = await host.evaluate(() => Object.values(window.__liveRoom.viewers).map((pc) => pc.getSenders().find((x) => x.track && x.track.kind === 'video').getParameters().encodings[0]));
    assert.deepEqual(sent.map((e) => [e.maxBitrate, e.scaleResolutionDownBy]), [[2500000, 1]]);
    await host.waitForFunction(() => document.getElementById('live-watching').textContent.indexOf('1 watching') === 0, null, { timeout: 15000 });

    await visitor.fill('#say-name', 'Ruth');
    await visitor.fill('#say-text', 'Hello from the sofa');
    await visitor.click('#say button[type=submit]');
    await visitor.waitForSelector('text=Hello from the sofa');
    await host.waitForSelector('#live-lines >> text=Hello from the sofa', { timeout: 10000 });

    await host.fill('#live-text', 'Hello Ruth, welcome in');
    await host.click('#live-say button[type=submit]');
    await visitor.waitForSelector('text=Hello Ruth, welcome in', { timeout: 10000 });
    const reply = b.store.all('live-chat').find((m) => m.text === 'Hello Ruth, welcome in');
    const own = b.store.all('live-chat').find((m) => m.text === 'Hello from the sofa');
    assert.equal(await visitor.$(`#line-${own.id} .react-open`), null, 'nobody reacts to their own line');
    await visitor.click(`#line-${reply.id} .react-open`);
    await visitor.click(`#line-${reply.id} .react-pick button:nth-child(2)`);
    await visitor.waitForSelector(`#line-${reply.id} .react-chip.is-mine`, { timeout: 10000 });
    assert.match(await visitor.$eval(`#line-${reply.id} .react-chip`, (e) => e.textContent), / 1$/);
    await visitor.screenshot({ path: path.join(SCREENS, 'live-4-on-air.png'), fullPage: true });
    await visitor.click(`#line-${reply.id} .react-chip`);
    await visitor.waitForFunction((id) => !document.querySelector(`#line-${id} .react-chip`), reply.id, { timeout: 10000 });
    const phoneOn = await open(`${b.base}/live`, { width: 390, height: 844 });
    await phoneOn.waitForSelector('text=Hello Ruth, welcome in', { timeout: 15000 });
    await phoneOn.screenshot({ path: path.join(SCREENS, 'live-5-on-air-phone.png'), fullPage: true });

    await host.click(`#room-line-${own.id}`, { button: 'right' });
    await host.click('.chat-menu [data-act=screen]');
    await host.waitForSelector('#chat-onscreen:not([hidden])', { timeout: 10000 });
    assert.match(await host.$eval('#chat-onscreen', (e) => e.textContent), /Ruth\s*Hello from the sofa/);
    await host.screenshot({ path: path.join(SCREENS, 'live-3b-chat-on-screen.png') });
    await host.click('#chat-onscreen-x');
    await host.waitForSelector('#chat-onscreen', { state: 'hidden', timeout: 10000 });

    const pin = b.store.all('live-chat').find((m) => m.text === 'Hello from the sofa');
    await host.click(`#room-line-${pin.id}`, { button: 'right' });
    await host.click('.chat-menu [data-act=pin]');
    assert.equal(await host.$eval('.chat-menu [data-act=pin]', (e) => e.textContent), 'Press Again');
    await host.click('.chat-menu [data-act=pin]');
    assert.equal(await host.locator('.chat-menu').count(), 0, 'the menu closes once done');
    await visitor.waitForSelector('#pinned:not([hidden])', { timeout: 10000 });
    assert.match(await visitor.$eval('#pinned', (e) => e.textContent), /Pinned · Ruth/);

    await host.waitForSelector(`#room-line-${pin.id}.is-pinned`, { timeout: 10000 });
    await host.focus(`#room-line-${pin.id}`);
    await host.keyboard.press('Shift+F10');
    await host.keyboard.press('ArrowUp');
    assert.equal(await host.evaluate(() => document.activeElement.dataset.act), 'block', 'the keyboard reaches the menu');
    await host.keyboard.press('Enter');
    await host.keyboard.press('Enter');
    await host.waitForFunction(() => document.getElementById('live-problem').textContent.indexOf('Ruth blocked') === 0, null, { timeout: 10000 });
    await visitor.fill('#say-text', 'Let me try again');
    await visitor.click('#say button[type=submit]');
    await visitor.waitForSelector('#say-problem:not([hidden])', { timeout: 10000 });
    assert.equal(await visitor.$eval('#say-problem', (e) => e.textContent), 'Name blocked.');
    assert.equal(b.store.all('live-chat').some((m) => m.text === 'Let me try again'), false, 'and nothing was written');

    assert.ok(reply, 'the host answer was kept');

    await host.screenshot({ path: path.join(SCREENS, 'live-6-room-chat.png'), fullPage: true });

    await host.click('#live-go');
    await host.click('#live-go');
    await host.waitForFunction(() => document.getElementById('live-go').textContent === 'Go Live' && document.getElementById('live-state').textContent === '', null, { timeout: 10000 });
    assert.equal(state.get(b.store, b.session).on, false);
    await visitor.waitForSelector('.lv-end >> text=Thanks for watching', { timeout: 20000 });
    assert.equal(await visitor.locator('#game, #say, #lines').count(), 0);
    await visitor.screenshot({ path: path.join(SCREENS, 'live-7-thanks.png') });
    await visitor.reload();
    await visitor.waitForSelector('.lv-off #game', { timeout: 20000 });

    const kept = state.messages(b.store, b.session.id, { all: true });
    assert.ok(kept.length >= 2);
    assert.ok(kept.every((m) => m.airId), 'every line belongs to the airing it was said in');

    const painted = await visitor.evaluate(() => {
      var bad = [];
      document.querySelectorAll('*').forEach(function (el) {
        var bg = getComputedStyle(el).backgroundColor;
        var m = /rgba?\((\d+), ?(\d+), ?(\d+)/.exec(bg);
        if (!m) return;
        var r = +m[1], g = +m[2], bl = +m[3];
        if (g > 90 && g > r * 1.5 && g > bl * 1.5) bad.push('green: ' + el.tagName + ' ' + el.className);
        if (r > 120 && r > g * 1.8 && r > bl * 1.8) bad.push('red: ' + el.tagName + ' ' + el.className);
      });
      return bad;
    });
    assert.deepEqual(painted, [], 'no green or red painted boxes');

    assert.deepEqual(errors, [], 'no errors in any of the browsers');
  } finally {
    await browser.close();
    await b.stop();
  }
});

test('the host switches the chat off and the dock goes; a guest given moderation gets the chat and loses it again', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const b = await bench(PORT_B);
  const browser = await chromium.launch({
    args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const errors = [];
  const open = async (url) => {
    const ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1400, height: 950 }, colorScheme: 'dark' });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${url}: ${e.message}`));
    await page.goto(url);
    return page;
  };
  try {
    fs.mkdirSync(SCREENS, { recursive: true });
    const sig = b.studio.signal;
    const made = sig.createRoom({ accountId: b.session.accountId, sessionId: b.session.id, sessionTitle: b.session.title, hostName: 'Wendy' });
    const gary = sig.makeSeat(sig.room(made.code), 'Gary');

    const host = await open(`${b.base}/studio/r/${made.code}?t=${made.hostToken}`);
    await host.waitForSelector('#start:not([disabled])', { timeout: 20000 });
    await host.click('#start');
    await host.click('#hp-live');
    await host.waitForSelector('#host-panel #live-chat', { timeout: 10000 });
    assert.equal(await host.isChecked('#live-chat'), true, 'chat is on unless the host says otherwise');
    await host.screenshot({ path: path.join(SCREENS, 'live-7-go-live-chat-switch.png') });

    await host.click('#live-go');
    await host.click('#live-go');
    await host.waitForSelector('#host-chat:not([hidden]) #live-lines', { timeout: 10000 });

    await host.click('label.live-line-row:has(#live-chat)');
    await host.waitForSelector('#host-chat', { state: 'hidden', timeout: 10000 });
    assert.equal(state.chatOn(state.get(b.store, b.session)), false);
    assert.equal(await host.isVisible('#live-lines'), false);
    assert.equal(await host.isVisible('#live-say'), false);
    assert.equal(await host.isVisible('.live-chat-h'), false);
    await host.click('label.live-line-row:has(#live-chat)');
    await host.waitForSelector('#host-chat:not([hidden]) #live-lines', { timeout: 10000 });
    assert.equal(await host.isVisible('#live-say'), true);

    const visitor = await open(`${b.base}/live`);
    await visitor.waitForSelector('#say-name', { timeout: 15000 });
    await visitor.fill('#say-name', 'Ruth');
    await visitor.fill('#say-text', 'Why did you lie?');
    await visitor.click('#say button[type=submit]');
    await host.waitForSelector('#live-lines >> text=Why did you lie?', { timeout: 10000 });

    const guest = await open(`${b.base}/studio/r/${made.code}?t=${gary.token}`);
    await guest.waitForSelector('#ready:not([disabled])', { timeout: 15000 });
    await guest.click('#ready');
    await host.waitForSelector('#people [data-admit]', { timeout: 10000 });
    await host.click('#people [data-admit]');
    await guest.waitForFunction(() => window.__studio.inRoom === true, null, { timeout: 15000 });
    assert.equal(await guest.locator('#live-panel').count(), 0, 'a guest has no live panel');
    assert.equal(await guest.isVisible('#host-chat'), false);
    await host.waitForSelector('#people [data-moderator]', { timeout: 10000 });
    assert.equal(await host.getAttribute('#people [data-moderator]', 'aria-pressed'), 'false');
    assert.equal(await guest.locator('[data-moderator]').count(), 0, 'only the host sees the switch');

    await host.click('#people [data-moderator]');
    await guest.waitForSelector('#host-chat:not([hidden]) #live-lines >> text=Why did you lie?', { timeout: 15000 });
    assert.equal(await host.getAttribute('#people [data-moderator]', 'aria-pressed'), 'true');
    assert.equal(await guest.locator('#host-chat #live-say').count(), 0, 'he tidies, he does not answer');
    await host.screenshot({ path: path.join(SCREENS, 'live-8-moderate-switch.png') });
    await guest.screenshot({ path: path.join(SCREENS, 'live-9-guest-moderator.png') });

    const hard = b.store.all('live-chat').find((m) => m.text === 'Why did you lie?');
    await guest.click(`#room-line-${hard.id}`, { button: 'right' });
    await guest.click('.chat-menu [data-act=hide]');
    await guest.click('.chat-menu [data-act=hide]');
    await guest.waitForFunction((id) => !document.getElementById('room-line-' + id), hard.id, { timeout: 10000 });
    assert.equal(b.store.get('live-chat', hard.id).hidden, true);

    await host.click('#people [data-moderator]');
    await guest.waitForSelector('#host-chat', { state: 'hidden', timeout: 10000 });
    assert.equal(await guest.locator('#live-panel').count(), 0);
    assert.equal(sig.mayModerate(gary.token, made.code), false);
    assert.deepEqual(errors, [], 'no errors in any of the browsers');
  } finally {
    await browser.close();
    await b.stop();
  }
});

test('a booked session counts down on the watch page, then the page becomes the session by itself', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const b = await bench(PORT_C);
  const browser = await chromium.launch();
  const errors = [];
  try {
    fs.mkdirSync(SCREENS, { recursive: true });
    state.setCountdown(b.store, b.session, { on: true, minutes: 1 });
    state.setNextAt(b.store, b.session, new Date(Date.now() + 6000).toISOString());
    assert.ok(state.goLive(b.store, b.session, { roomCode: 'abc' }).live.startAt, 'booked');
    const shot = async (size, name) => {
      const ctx = await browser.newContext({ viewport: size, colorScheme: 'dark' });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${b.base}/live`);
      await page.waitForSelector('.lv-count #count-num');
      await page.waitForFunction(() => /^00:0[0-6]$/.test(document.getElementById('count-num').textContent));
      await page.screenshot({ path: path.join(SCREENS, name) });
      return page;
    };
    const page = await shot({ width: 1400, height: 900 }, 'live-10-countdown.png');
    await shot({ width: 390, height: 844 }, 'live-11-countdown-phone.png');
    assert.equal(await page.$('video'), null, 'no pictures during the countdown');
    assert.match(await page.textContent('.on-air'), /Starting soon/);
    await page.waitForSelector('video#stage', { timeout: 15000 });
    assert.match(await page.textContent('.on-air'), /Live/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await b.stop(); }
});
