'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');
const { portFor } = require('./helpers/free-port');
const sessionLib = require('../lib/session');
const { signedIn } = require('./helpers/signed-in');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { }

test('Stop arms and times out, a take warns before the tab closes, and End ends the room', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-studio-end-'));
  const app = await start({ dataDir, port: portFor(__filename), bind: '127.0.0.1', freeFloor: 0 });
  sessionLib.save(app.store, { title: 'The Cheese Podcast', hostName: 'John Smith' });
  const base = `http://127.0.0.1:${app.port}`;
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera'] });
    const [name, value] = signedIn(app.store).split('=');
    await ctx.addCookies([{ name, value, url: base }]);
    const post = (p, form) => ctx.request.post(base + p, { form, headers: { origin: base }, maxRedirects: 0 });
    await post('/room/people', { name: 'Greta' });
    await post('/room/state', { on: '1' });
    const opened = await post('/room/open');
    const hostUrl = base + opened.headers().location;
    const greta = /\/studio\/r\/[^?]+\?t=[^<"]+/.exec(await (await ctx.request.get(`${base}/room`)).text())[0];

    const host = await ctx.newPage();
    await host.goto(hostUrl);
    await host.waitForSelector('#start:not([disabled])', { timeout: 20000 });
    await host.click('#start');
    await host.waitForSelector('#live:not([hidden])');

    const guest = await ctx.newPage();
    await guest.goto(base + greta);
    await guest.waitForSelector('#about-skip, #ready', { timeout: 20000 });
    if (await guest.$('#about-skip')) await guest.click('#about-skip');
    await guest.waitForSelector('#ready:not([disabled])', { timeout: 20000 });
    await guest.click('#ready');
    await guest.waitForSelector('#live:not([hidden])');

    await host.click('#record');
    await host.waitForSelector('#stop:not([hidden])');
    await host.click('#stop');
    assert.equal(await host.$eval('#stop > span', (e) => e.textContent), 'Press Again');
    assert.equal(await host.$eval('#stop', (e) => e.classList.contains('armed')), true);
    await host.waitForFunction(() => document.querySelector('#stop > span').textContent === 'Stop', null, { timeout: 8000 });
    assert.equal(await host.$eval('#stop', (e) => e.classList.contains('armed')), false);

    await host.click('#end');
    await host.click('#end');
    assert.match(await host.$eval('#problem', (e) => e.textContent), /Stop the recording first/);
    assert.equal(await host.$eval('#end > span', (e) => e.textContent), 'End', 'the button is back as it was');

    const asked = host.waitForEvent('dialog');
    host.close({ runBeforeUnload: true }).catch(() => {});
    const dialog = await asked;
    assert.equal(dialog.type(), 'beforeunload');
    await dialog.dismiss();

    await host.click('#stop');
    await host.click('#stop');
    await host.waitForSelector('#record:not([hidden])');
    assert.equal(await host.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; }), false, 'no take, no warning');

    await host.waitForFunction(() => ['done', 'none'].includes(window.__studio.myUpload) && ['done', 'none', null].includes(window.__studio.mixUpload), null, { timeout: 30000 });
    await guest.waitForFunction(() => ['done', 'none'].includes(window.__studio.myUpload), null, { timeout: 30000 });

    await host.click('#end');
    assert.equal(await host.$eval('#end > span', (e) => e.textContent), 'Press Again');
    await host.click('#end');
    await host.waitForURL((u) => u.pathname === '/room', { timeout: 10000 });
    await guest.waitForFunction(() => document.getElementById('status-word') && /Room Ended/.test(document.body.textContent), null, { timeout: 10000 });
    assert.match(await guest.$eval('#problem', (e) => e.textContent), /Try again at session time/);
    assert.equal(app.studio.theRoom().shut, true);

    const back = await ctx.newPage();
    await back.goto(base + greta);
    assert.match(await back.textContent('body'), /Room Closed/, 'the link still works, and the room waits to be switched on');
  } finally { await browser.close(); await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});
