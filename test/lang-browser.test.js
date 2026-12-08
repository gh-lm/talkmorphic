'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');
const { portFor } = require('./helpers/free-port');
const { signedIn } = require('./helpers/signed-in');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { }
const SCREENS = path.join(__dirname, 'screens');
const WIDTHS = [390, 1400];
const sheet = (code) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'words', `${code}.json`), 'utf8'));

const spill = (page) => page.evaluate(() => {
  const box = document.querySelector('details.lang-menu[open] .lang-box');
  const r = box ? box.getBoundingClientRect() : { left: 0, right: 0 };
  return Math.max(document.documentElement.scrollWidth - window.innerWidth, r.right - window.innerWidth, -r.left);
});

async function shoot(page, name, width) {
  await page.setViewportSize({ width, height: 900 });
  assert.ok(await spill(page) <= 0, `${name} at ${width}px is wider than the window`);
  await page.click('details.lang-menu summary');
  const open = await spill(page);
  assert.ok(open <= 0, `${name} at ${width}px with the box open is ${open}px wider than the window`);
  await page.screenshot({ path: path.join(SCREENS, `${name}-${width}.png`) });
  await page.keyboard.press('Escape');
}

test('the language box by keyboard, then an owner page and the studio in two languages at two widths', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-lang-browser-'));
  const app = await start({ dataDir, port: portFor(__filename), bind: '127.0.0.1', freeFloor: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const errors = [];
  try {
    fs.mkdirSync(SCREENS, { recursive: true });
    const [name, value] = signedIn(app.store).split('=');
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce', locale: 'en-GB', permissions: ['camera', 'microphone'] });
    await ctx.addCookies([{ name, value, url: base }]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(`${base}/settings`);
    const before = await page.locator('main h1').boundingBox();
    await page.focus('details.lang-menu summary');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Language: English');
    const tall = await page.evaluate(() => document.activeElement.getBoundingClientRect().height);
    assert.ok(tall >= 44, `the box is ${tall}px tall`);
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.querySelector('details.lang-menu').open), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'SUMMARY', 'Escape shuts it and keeps the place');
    await page.keyboard.press('Enter');
    await page.focus('button[name="lang"][value="de"]');
    await Promise.all([page.waitForNavigation(), page.keyboard.press('Enter')]);
    assert.equal(new URL(page.url()).pathname, '/settings');
    assert.equal(await page.getAttribute('html', 'lang'), 'de');
    assert.equal(await page.textContent('main h1'), sheet('de').Settings);
    const after = await page.locator('main h1').boundingBox();
    assert.deepEqual([after.x, after.y], [before.x, before.y], 'the heading does not move');

    for (const code of ['de', 'ja']) {
      await page.goto(`${base}/settings`);
      if (code !== 'de') await Promise.all([page.waitForNavigation(), page.click('details.lang-menu summary').then(() => page.click(`button[name="lang"][value="${code}"]`))]);
      assert.equal(await page.getAttribute('html', 'lang'), code);
      for (const width of WIDTHS) await shoot(page, `lang-settings-${code}`, width);
    }

    await page.request.post(`${base}/room/state`, { form: { on: '1' }, headers: { origin: base } });
    await page.request.post(`${base}/room/people`, { form: { name: 'Greta' }, headers: { origin: base } });
    await page.goto(`${base}/room`);
    const link = await page.textContent('.person-row code');
    const guest = await browser.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce', locale: 'fr-FR', permissions: ['camera', 'microphone'] });
    const g = await guest.newPage();
    g.on('pageerror', (e) => errors.push(e.message));
    await g.goto(link.replace(/^https?:\/\/[^/]+/, base));
    assert.equal(await g.getAttribute('html', 'lang'), 'fr', 'the browser\'s own language, with no choice made');
    await g.waitForSelector('#ready');
    assert.equal(await g.textContent('#preflight-h'), sheet('fr')['Green Room']);
    for (const width of WIDTHS) await shoot(g, 'lang-studio-fr', width);
    await Promise.all([g.waitForNavigation(), g.click('details.lang-menu summary').then(() => g.click('button[name="lang"][value="el"]'))]);
    assert.equal(await g.getAttribute('html', 'lang'), 'el');
    await g.waitForSelector('#ready');
    for (const width of WIDTHS) await shoot(g, 'lang-studio-el', width);
    assert.deepEqual(errors, [], 'no errors in either browser');
  } finally {
    await browser.close();
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
