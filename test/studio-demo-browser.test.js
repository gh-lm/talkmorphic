'use strict';
// The demo room in a real Chromium: Tom Curd and Wendy Rind are on the
// signed-in host's stage and in the people list, their clips play into
// this browser's sound, nothing about them goes to the server, and a
// take still lands with the real people's files only. A guest never
// sees them.
//
//   NODE_PATH=/path/to/playwright/node_modules \
//   node --test test/studio-demo-browser.test.js
//
// Without Playwright on NODE_PATH the test is skipped, not failed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { start } = require('../server');
const settingsLib = require('../lib/settings');
const sessionLib = require('../lib/session');
const host = require('../lib/host');
const { signedIn } = require('./helpers/signed-in');
const { portsFor } = require('./helpers/free-port');
const { until } = require('./helpers/until');

const [PORT] = portsFor(__filename, 1);

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }

const pressIn = (page, peer, attr) => page.$eval(`#people [data-peer="${peer}"] [${attr}]`, (b) => b.click());

test('the demo\'s two people are on the host\'s stage only, and never reach the server', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-studio-demo-browser-'));
  const app = await start({ dataDir, port: PORT, bind: '127.0.0.1' });
  const base = `http://127.0.0.1:${app.port}`;
  sessionLib.save(app.store, { title: 'The Cheese Podcast', hostName: 'Wendy' });
  settingsLib.write(app.store, { origin: base, demo: 'on' });
  const cookie = signedIn(app.store);
  const made = app.studio.openRoom();
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const errors = [];
  const sent = [];
  try {
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera'], viewport: { width: 1400, height: 900 }, colorScheme: 'dark' });
    await ctx.addCookies([{ name: host.COOKIE, value: cookie.split('=').slice(1).join('='), url: base }]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('websocket', (ws) => ws.on('framesent', (f) => sent.push(String(f.payload))));
    // From a page of the studio's own, as the host's Rooms link is: a
    // link typed or pasted in is not counted as signed in (host/kit.js).
    await page.goto(`${base}/studio/assets/style.css`);
    await Promise.all([page.waitForNavigation(), page.evaluate((u) => { location.href = u; }, `${base}/studio/r/${made.code}?t=${made.hostToken}`)]);
    await page.waitForSelector('#start:not([disabled])', { timeout: 20000 });
    await page.click('#start');
    await page.waitForSelector('#live:not([hidden])');

    await page.waitForSelector('#tiles [data-tile="demo-tom"] video', { state: 'attached' });
    await page.waitForSelector('#tiles [data-tile="demo-wendy"] video', { state: 'attached' });
    assert.equal(await page.$eval('[data-tile="demo-wendy"] .t-tagline', (el) => el.textContent), 'Cheesemonger');
    assert.equal(await page.$eval('[data-tile="demo-tom"] .t-name', (el) => el.textContent), 'Tom Curd');
    assert.equal(await page.$eval('#people-count', (el) => el.textContent), '3', 'three in the room');
    await page.waitForFunction(() => [...window.__studio.demo.values()].every((d) => d.gain && d.video.currentTime > 0.5), null, { timeout: 10000 });
    assert.equal(await page.$$eval('#people [data-peer="demo-wendy"] [data-remove], #people [data-peer="demo-wendy"] [data-cue]', (els) => els.length), 0, 'no verbs only the server could carry out');

    await pressIn(page, 'demo-wendy', 'data-mute');
    assert.equal(await page.evaluate(() => window.__studio.demo.get('demo-wendy').gain.gain.value), 0, 'Wendy muted here');
    await pressIn(page, 'demo-tom', 'data-spot');
    assert.equal(await page.evaluate(() => window.__studio.look.spotlight), 'demo-tom', 'Tom in the spotlight');
    // Pressed again, nobody is pinned and the large picture follows whoever talks.
    await pressIn(page, 'demo-tom', 'data-spot');
    await page.waitForFunction(() => window.__studio.look.layout === 'spotlight' && !window.__studio.look.spotlight, null, { timeout: 10000 });
    await page.waitForFunction(() => !!window.__studio.look.speaker, null, { timeout: 15000 });
    await pressIn(page, 'demo-tom', 'data-spot');

    await page.click('#record');
    await page.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    await page.waitForTimeout(2000);
    await page.click('#stop');
    await page.click('#stop');
    let rec;
    await until(() => { rec = app.studio.store.all().find((r) => !r.demo); return rec && rec.tracks.every((t) => t.mediaId) && rec.mix; }, 'the take to land', 60000);
    assert.equal(rec.tracks.length, 1, 'one track: the host\'s');
    const rows = await page.$eval('#uploads', (el) => el.textContent);
    assert.ok(!/Tom Curd|Wendy Rind/.test(rows), `no upload rows for them: ${rows}`);
    assert.deepEqual(sent.filter((f) => f.includes('demo-')), [], 'nothing sent names them');

    const guestCtx = await browser.newContext({ permissions: ['microphone', 'camera'] });
    await guestCtx.addCookies([{ name: host.COOKIE, value: cookie.split('=').slice(1).join('='), url: base }]);
    const guest = await guestCtx.newPage();
    guest.on('pageerror', (e) => errors.push(e.message));
    await guest.goto(`${base}/studio/r/${made.code}?t=${made.guestToken}`);
    await guest.waitForFunction(() => window.__studio && window.__studio.peerId, null, { timeout: 20000 });
    assert.equal(await guest.evaluate(() => window.__studio.demo.size + [...window.__studio.peers.keys()].filter((id) => id.startsWith('demo-')).length), 0, 'the guest sees nobody from the demo');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
