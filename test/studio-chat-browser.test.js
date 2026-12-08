'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { start } = require('../server');
const sessionLib = require('../lib/session');
const settingsLib = require('../lib/settings');
const { portsFor } = require('./helpers/free-port');

const [PORT] = portsFor(__filename, 1);
const WIDTHS = [1400, 1024, 768, 390];
const SCREENS = path.join(__dirname, 'screens');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { }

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

const box = (page, sel) => page.$eval(sel, (el) => {
  const r = el.getBoundingClientRect();
  const shown = !el.closest('[hidden]') && getComputedStyle(el).display !== 'none' && r.width > 0 && r.height > 0;
  return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom, shown };
});

async function checkAutoLevel(page, width) {
  const btn = await box(page, '#auto-level');
  const bar = await box(page, '#auto-level >> xpath=ancestor::*[contains(@class,"controls")][1]');
  const where = `at ${width}px`;
  assert.ok(btn.shown, `Auto level is drawn ${where}`);
  assert.equal(await page.$eval('#auto-level', (el) => Boolean(el.closest('#more-home'))), false, `Auto level is not under More ${where}`);
  assert.ok(btn.x >= 0 && btn.right <= width, `Auto level is on screen ${where}: ${btn.x}-${btn.right}`);
  assert.ok(btn.x >= bar.x && btn.right <= bar.right, `Auto level is inside the bar's visible part ${where}`);
  assert.ok(btn.w >= 24 && btn.h >= 24, `Auto level is big enough to press ${where}`);
  const pressed = () => page.$eval('#auto-level', (el) => el.getAttribute('aria-pressed'));
  assert.equal(await pressed(), 'true', `Auto level starts on ${where}`);
  await page.click('#auto-level');
  await page.waitForFunction(() => document.getElementById('auto-level').getAttribute('aria-pressed') === 'false');
  await page.click('#auto-level');
  await page.waitForFunction(() => document.getElementById('auto-level').getAttribute('aria-pressed') === 'true');
}

test('with the chat on it sits left of the picture, and Auto level stays in the bar, at every width', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const b = await bench(PORT);
  const made = b.studio.openRoom();
  b.url = `${b.base}/studio/r/${made.code}?t=${made.hostToken}`;
  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const errors = [];
  try {
    fs.mkdirSync(SCREENS, { recursive: true });
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera'], viewport: { width: 1400, height: 900 }, colorScheme: 'dark' });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(b.url);
    await page.waitForSelector('#start:not([disabled])', { timeout: 20000 });
    await page.click('#start');
    await page.waitForSelector('#live:not([hidden])');

    const alone = {};
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(150);
      alone[width] = (await box(page, '#stage')).w;
      await checkAutoLevel(page, width);
      await page.screenshot({ path: path.join(SCREENS, `studio-bar-${width}.png`) });
    }

    await page.setViewportSize({ width: 1400, height: 900 });
    await page.click('#hp-live');
    await page.waitForSelector('#live-go');
    await page.click('#live-go');
    await page.click('#live-go');
    await page.waitForSelector('#host-chat:not([hidden]) #live-lines', { timeout: 10000 });

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(150);
      await page.$eval('#host-chat', (el) => el.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: path.join(SCREENS, `studio-chat-${width}.png`) });
      const chat = await box(page, '#host-chat');
      const stage = await box(page, '#stage');
      const where = `at ${width}px`;
      assert.ok(chat.shown, `the chat is drawn ${where}`);
      assert.ok(chat.x >= 0 && chat.right <= width, `the chat is on screen ${where}`);
      assert.ok(chat.h >= 250, `the chat has room to read ${where}: ${chat.h}px tall`);
      assert.ok(chat.right <= stage.x + 1, `the chat is left of the picture ${where}: chat ends ${chat.right}, picture starts ${stage.x}`);
      assert.ok(chat.y < stage.bottom && stage.y < chat.bottom, `the chat sits beside the picture, not above or below it ${where}`);
      assert.ok(stage.w < alone[width] - 100, `the picture shrinks for the chat ${where}: ${alone[width]} alone, ${stage.w} with the chat`);
      assert.ok(stage.right <= width, `the picture stays on screen ${where}`);
      await checkAutoLevel(page, width);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await b.stop();
  }
});
