'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../studio/serve');
const { portFor } = require('./helpers/free-port');

let chromium;
try { ({ chromium } = require('playwright')); } catch {}

test('Leave closes the room\'s own tab, and otherwise goes back to Rooms', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-leave-'));
  const s = await start({ dataDir: dir, port: portFor(__filename) });
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera'] });
    const base = new URL(s.hostUrl).origin;
    const opener = await ctx.newPage();
    await opener.goto(`${base}/robots.txt`).catch(() => {});
    const [tab] = await Promise.all([ctx.waitForEvent('page'), opener.evaluate((u) => {
      const a = document.createElement('a');
      a.href = u; a.target = '_blank';
      document.body.appendChild(a); a.click();
    }, s.hostUrl)]);
    await tab.waitForSelector('#start:not([disabled])', { timeout: 15000 });
    const closed = tab.waitForEvent('close', { timeout: 3000 }).then(() => true, () => false);
    await tab.click('#bow-out').catch(() => {});
    assert.equal(await closed, true, 'the tab opened for the room closes');

    const plain = await ctx.newPage();
    await plain.goto(`${base}/robots.txt`).catch(() => {});
    await plain.goto(s.hostUrl);
    await plain.waitForSelector('#start:not([disabled])', { timeout: 15000 });
    await plain.evaluate(() => { window.__studio.myUpload = 'uploading'; });
    await plain.click('#bow-out');
    await plain.waitForTimeout(600);
    assert.equal(new URL(plain.url()).pathname.startsWith('/studio/'), true, 'still in the green room');
    assert.match(await plain.$eval('#problem', (e) => e.textContent), /Upload in progress/);
    await plain.evaluate(() => { window.__studio.myUpload = 'done'; });
    await plain.click('#bow-out');
    await plain.waitForURL((u) => u.pathname === '/room', { timeout: 5000 });
  } finally { await browser.close(); await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
