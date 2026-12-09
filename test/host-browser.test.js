'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start, announceSetup } = require('../server');
const limitsLib = require('../lib/limits');
const sessionLib = require('../lib/session');
const { portFor } = require('./helpers/free-port');
const { PASSWORD } = require('./helpers/signed-in');
const { wav } = require('./helpers/sounds');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { }
const SCREENS = path.join(__dirname, 'screens');
const WIDTHS = [390, 1400];

test('setup, then every host page at a phone\'s width and a desktop\'s', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-host-browser-'));
  const app = await start({ dataDir, port: portFor(__filename), bind: '127.0.0.1', freeFloor: 0 });
  const base = `http://localhost:${app.port}`;
  const browser = await chromium.launch();
  const errors = [];
  try {
    fs.mkdirSync(SCREENS, { recursive: true });
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(base);
    assert.match(page.url(), /\/setup$/);
    assert.match(await page.textContent('body'), /Link Needed/);
    await page.goto(announceSetup(app.store, { limits: limitsLib.fromEnv({}), port: app.port, log: () => {} }));
    await page.screenshot({ path: path.join(SCREENS, 'setup-1400.png') });
    await page.fill('#f-email', 'john@example.com');
    await page.fill('#f-password', 'short');
    await page.click('button[type=submit]');
    assert.match(await page.textContent('.error'), /Minimum 12 characters/);
    errors.length = 0;
    await page.fill('#f-password', PASSWORD);
    await page.click('button[type=submit]');
    await page.waitForURL(/\/second-step$/);

    await page.goto(`${base}/room`);
    await page.waitForURL(/\/second-step$/);
    await page.screenshot({ path: path.join(SCREENS, 'second-step-1400.png') });
    const device = await ctx.newCDPSession(page);
    await device.send('WebAuthn.enable');
    await device.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    await page.click('button:has-text("Add Passkey")');
    await page.waitForSelector('.recovery-codes');
    assert.equal(await page.locator('.recovery-codes li').count(), 10, 'ten recovery codes, shown once');
    await page.screenshot({ path: path.join(SCREENS, 'recovery-codes-1400.png') });
    await page.click('a:has-text("Open Studio")');
    await page.waitForURL(/\/room$/);

    sessionLib.save(app.store, { title: 'The Cheese Podcast', hostName: 'John Smith' });
    const m = await app.media.save({ accountId: 'owner', source: wav(300), name: 'John Smith.wav', kind: 'audio' });
    app.store.put('recordings', {
      id: 'rec1', accountId: 'owner', sessionTitle: 'The Cheese Podcast', roomCode: 'x', startedAt: '2026-11-30T10:00:00.000Z', durationMs: 3725000,
      guests: [{ name: 'Greta', seat: 'guest' }],
      tracks: [{ peerId: 'a', name: 'John Smith', seat: 'host', mediaId: m.id, bytes: m.bytes }, { peerId: 'b', name: 'Greta', seat: 'guest', mediaId: null, shortMs: 0 }],
      chapters: [{ startTime: 0, title: 'Start' }, { startTime: 30, title: 'Cheese' }],
    });
    const [room] = await Promise.all([page.context().waitForEvent('page'), page.click('button:has-text("Open Room")')]);
    await room.waitForURL(/\/studio\/r\//);
    assert.match(page.url(), /\/room$/);
    await room.close();

    await page.goto(`${base}/room`);
    await page.click('button:has-text("Make Group Link")');
    await page.fill('#f-person', 'Greta');
    await page.click('button:has-text("Add Person")');
    await page.waitForSelector('.person-row');
    assert.match(await page.textContent('#group-link'), /\/studio\/j\/.+\?t=/);
    const before = await page.textContent('#link-0');
    assert.match(before, /\/studio\/r\/.+\?t=/);
    await page.click('.person-row button:has-text("Reset")');
    await page.click('.person-row button:has-text("Press Again")');
    await page.waitForFunction((old) => document.querySelector('#link-0') && document.querySelector('#link-0').textContent !== old, before);
    assert.equal(await page.locator('.person-row').count(), 1, 'the same person, with a new link');
    const stateBox = await page.locator('#state .switch').boundingBox();
    const resetBox = await page.locator('#state button:has-text("Reset Room")').boundingBox();
    assert.ok(resetBox.x > stateBox.x + stateBox.width && Math.abs(resetBox.y + resetBox.height / 2 - (stateBox.y + stateBox.height / 2)) < 12, 'Reset Room sits to the right of Room On');
    await page.hover('#state .info-btn');
    await page.waitForSelector('#tipBubble:not([hidden])');
    assert.match(await page.textContent('#tipBubble'), /Others can join only while Room On is on/);
    assert.equal(await page.locator('.info-btn').count(), 3, 'one circled i on each card');

    const pages =['/room', '/recordings', '/settings', '/going-live', '/account', '/live'];
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      for (const p of pages) {
        await page.goto(base + p);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(wide <= 0, `${p} at ${width}px is ${wide}px wider than the window`);
        await page.screenshot({ path: path.join(SCREENS, `${p.slice(1) || 'home'}-${width}.png`), fullPage: true });
      }
    }

    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${base}/room`);
    await page.click('form[action="/sign-out"] button');
    await page.waitForURL(/\/sign-in$/);
    await page.screenshot({ path: path.join(SCREENS, 'sign-in-1400.png') });
    assert.ok(await page.$('#f-email') && await page.$('#f-password') && await page.$('#f-code'), 'a second step is held, so a code is asked for');
    assert.ok(await page.$('[data-passkey]'), 'a passkey is offered by default');
    const [passkeyAt, emailAt] = await Promise.all([page.locator('[data-passkey]').boundingBox(), page.locator('#f-email').boundingBox()]);
    assert.ok(passkeyAt.y < emailAt.y, 'the passkey button comes first');
    await page.click('[data-passkey="get"]');
    await page.waitForURL(/\/room$/);
    assert.deepEqual(errors, [], 'no errors in the browser');
  } finally {
    await browser.close();
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
