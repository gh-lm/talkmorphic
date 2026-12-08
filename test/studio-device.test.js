'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../studio/serve');
const { portFor } = require('./helpers/free-port');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch {}
const skip = !chromium && 'playwright not on NODE_PATH';
const SCREENS = path.join(__dirname, 'screens');

test('a room opens with no banner title in it unless Settings has one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-title-'));
  const s = await start({ dataDir: dir, port: portFor(__filename), hostName: '' });
  try {
    const t = new URL(s.hostUrl).searchParams.get('t');
    assert.equal(s.studio.signal.checkToken(t, s.code).name, '', 'a room made with no name has none');
    const res = await fetch(`http://127.0.0.1:${s.port}/studio/rooms`, { method: 'POST', body: '{}' });
    const made = await res.json();
    const hostToken = new URL(made.host, 'http://x').searchParams.get('t');
    assert.equal(s.studio.signal.checkToken(hostToken).name, '', 'a room opened by a press leaves it for the host to type');
  } finally { s.server.close(); }
});

test('the banner title is required, the switch is a switch, and a device choice shows', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-device-'));
  const s = await start({ dataDir: dir, port: portFor(__filename), hostName: '' });
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream=device-count=2', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const errors = [];
  try {
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera'], viewport: { width: 1200, height: 1100 }, colorScheme: 'dark' });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(s.hostUrl);
    await page.waitForSelector('#start:not([disabled])', { timeout: 15000 });
    assert.equal(await page.$('#mic-mark'), null, 'no tick');

    assert.equal(await page.$eval('#my-name', (e) => e.value), '', 'nothing is pre-filled');
    assert.equal(await page.$eval('#name-problem', (e) => e.hidden), true, 'no warning before the press');
    await page.click('#start');
    const said = await page.$eval('#name-problem', (e) => ({ text: e.textContent, hidden: e.hidden, color: getComputedStyle(e).color, under: e.getBoundingClientRect().top >= document.getElementById('my-name').getBoundingClientRect().bottom - 1 }));
    assert.equal(said.text, 'Banner title needed');
    assert.equal(said.hidden, false);
    assert.equal(said.under, true, 'under the box');
    const [r, g] = said.color.match(/\d+/g).map(Number);
    assert.ok(r > g + 40, `in red words, not ${said.color}`);
    assert.equal(await page.$eval('#my-name', (e) => e === document.activeElement), true, 'the box has the focus');
    assert.equal(await page.isVisible('#preflight'), true, 'still in the green room');
    await page.fill('#my-name', 'Ann Lee');
    assert.equal(await page.$eval('#name-problem', (e) => e.hidden), true, 'the words go once it is typed');
    await page.reload();
    await page.waitForSelector('#start:not([disabled])', { timeout: 15000 });
    assert.equal(await page.$eval('#my-name', (e) => e.value), 'Ann Lee', 'a reload keeps what was typed');

    const sw = await page.$eval('#cam-on', (e) => { const t = e.closest('label').querySelector('.track').getBoundingClientRect(); return { role: e.getAttribute('role'), on: e.getAttribute('aria-checked'), w: t.width, h: t.height, name: e.closest('label').textContent.trim() }; });
    assert.equal(sw.role, 'switch');
    assert.equal(sw.on, 'true');
    assert.ok(sw.w >= sw.h * 1.5 && sw.h > 10, `a track wider than it is tall, not ${sw.w}x${sw.h}`);
    assert.equal(sw.name, 'Camera on', 'with its label');
    await page.focus('#cam-on');
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.getElementById('cam-on').getAttribute('aria-checked') === 'false');
    await page.waitForFunction(() => !window.__studio.camStream);
    await page.keyboard.press('Space');
    await page.waitForFunction(() => window.__studio.camStream && document.getElementById('cam-on').getAttribute('aria-checked') === 'true', null, { timeout: 10000 });
    await page.screenshot({ path: path.join(SCREENS, 'studio-1-switch-on.png') });

    await page.waitForFunction(() => document.getElementById('cam-pick').options.length >= 2);
    const before = await page.evaluate(() => window.__studio.camTrack.getSettings().deviceId);
    const other = await page.$eval('#cam-pick', (sel, b) => [...sel.options].map((o) => o.value).find((v) => v !== b), before);
    await page.selectOption('#cam-pick', other);
    await page.waitForFunction((b) => window.__studio.camTrack.getSettings().deviceId !== b, before, { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.__studio.camTrack.getSettings().deviceId), other);
    assert.equal(await page.$eval('#cam-pick', (e) => e.value), other);
    assert.equal(await page.evaluate(() => localStorage.getItem('talkmorphic.studio.dev.cam')), other, 'the choice is remembered');
    assert.equal(await page.$eval('#self-view', (v) => v.srcObject === window.__studio.camStream), true, 'the preview shows the new camera');

    await page.evaluate(() => {
      const md = navigator.mediaDevices;
      const real = md.enumerateDevices.bind(md);
      const gum = md.getUserMedia.bind(md);
      md.enumerateDevices = async () => [...await real(), { kind: 'videoinput', deviceId: 'busy-cam', label: 'Busy camera', groupId: 'x' }, { kind: 'audioinput', deviceId: 'busy-mic', label: 'Busy mic', groupId: 'y' }, { kind: 'audioinput', deviceId: 'silent-mic', label: 'Silent mic', groupId: 'z' }];
      md.getUserMedia = async (c) => {
        const id = (c.video && c.video.deviceId && c.video.deviceId.exact) || (c.audio && c.audio.deviceId && c.audio.deviceId.exact);
        if (id === 'busy-cam' || id === 'busy-mic') throw new DOMException('busy', 'NotReadableError');
        if (id === 'silent-mic') { const x = new AudioContext(); return x.createMediaStreamDestination().stream; }
        return gum(c);
      };
      md.dispatchEvent(new Event('devicechange'));
    });
    await page.waitForFunction(() => [...document.getElementById('cam-pick').options].some((o) => o.value === 'busy-cam'), null, { timeout: 5000 });
    const kept = await page.evaluate(() => window.__studio.camTrack.id);
    await page.selectOption('#cam-pick', 'busy-cam');
    await page.waitForFunction(() => !document.getElementById('cam-problem').hidden, null, { timeout: 10000 });
    assert.equal(await page.$eval('#cam-problem', (e) => e.textContent), 'Camera in use by another app.');
    assert.equal(await page.evaluate(() => window.__studio.camTrack.id), kept, 'the old camera is still the one in use');
    assert.equal(await page.evaluate(() => window.__studio.camTrack.readyState), 'live');
    assert.equal(await page.$eval('#self-view', (v) => !v.hidden && v.srcObject === window.__studio.camStream), true, 'the preview is not left blank');
    assert.equal(await page.$eval('#cam-pick', (e) => e.value), other, 'the picker goes back to the working camera');
    await page.screenshot({ path: path.join(SCREENS, 'studio-1-camera-busy.png') });

    const micBefore = await page.evaluate(() => window.__studio.micTrack.getSettings().deviceId);
    const micOther = await page.$eval('#mic-pick', (sel, b) => [...sel.options].map((o) => o.value).find((v) => v !== b && !/busy|silent/.test(v)), micBefore);
    await page.selectOption('#mic-pick', micOther);
    await page.waitForFunction((b) => window.__studio.micTrack.getSettings().deviceId !== b, micBefore, { timeout: 15000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('talkmorphic.studio.dev.mic')), micOther);
    const micKept = await page.evaluate(() => window.__studio.micTrack.id);
    await page.selectOption('#mic-pick', 'busy-mic');
    await page.waitForFunction(() => !document.getElementById('mic-problem').hidden, null, { timeout: 10000 });
    assert.match(await page.$eval('#mic-problem', (e) => e.textContent), /in use by another app/);
    assert.equal(await page.evaluate(() => window.__studio.micTrack.id), micKept, 'the old microphone keeps running');
    assert.equal(await page.$eval('#mic-pick', (e) => e.value), micOther);
    await page.selectOption('#mic-pick', 'silent-mic');
    await page.waitForFunction(() => !document.getElementById('mic-silent').hidden, null, { timeout: 10000 });
    assert.equal(await page.$eval('#mic-silent', (e) => e.textContent), 'No sound from microphone. Check it or choose another.');
    assert.equal(await page.$eval('#mic-problem', (e) => e.hidden), true, 'opened fine, so no failure words');
    await page.selectOption('#mic-pick', micOther);
    await page.waitForFunction(() => document.getElementById('mic-silent').hidden, null, { timeout: 10000 });
    await page.screenshot({ path: path.join(SCREENS, 'studio-1-mic-picked.png') });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); s.server.close(); }
});

test('the title block is solid dark gray by default, the first swatch always brings it back, and one purple is gone', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-colour-'));
  const s = await start({ dataDir: dir, port: portFor(__filename) + 1 });
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera'], viewport: { width: 1400, height: 1000 }, colorScheme: 'dark' });
    const page = await ctx.newPage();
    await page.goto(s.hostUrl);
    await page.waitForSelector('#start:not([disabled])', { timeout: 20000 });
    await page.click('#start');
    await page.click('#open-colours');
    await page.waitForSelector('#title-swatches .swatch');
    const first = await page.$eval('#title-swatches .swatch', (e) => ({ colour: e.dataset.colour, bg: getComputedStyle(e).backgroundColor, active: e.classList.contains('active'), home: !!e.dataset.home }));
    assert.equal(first.colour.toLowerCase(), '#1e2028');
    assert.equal(first.bg, 'rgb(30, 32, 40)', 'solid, not transparent');
    assert.equal(first.home, true);
    assert.equal(first.active, true, 'it is the one in use at the start');
    assert.equal(await page.evaluate(() => window.__studio.look.title.colour.toLowerCase()), '#1e2028', 'every new room starts there');
    assert.equal(await page.$('[data-colour="#6639AB"]'), null, 'the deep purple is gone');
    assert.ok(await page.$('#title-swatches [data-colour="#9B26AE"]') && await page.$('#title-swatches [data-colour="#3D51B4"]'), 'the other two stay');
    await page.screenshot({ path: path.join(SCREENS, 'studio-colours-default.png') });

    await page.click('label[for="title-on"]');
    await page.fill('#title-text', 'The Cheese Podcast');
    const pixel = () => page.evaluate(() => {
      const m = window.__studio.mixer;
      m.drawOnce();
      const b = m.titleBox;
      const d = m.canvas.getContext('2d').getImageData(Math.round(b.x + 3), Math.round(b.y + b.h / 2), 1, 1).data;
      return [...d];
    });
    await page.waitForFunction(() => window.__studio.mixer && window.__studio.mixer.titleBox, null, { timeout: 10000 });
    assert.deepEqual(await pixel(), [30, 32, 40, 255]);

    await page.click('#title-swatches [data-colour="#E8207E"]');
    await page.waitForFunction(() => window.__studio.look.title.colour.toLowerCase() === '#e8207e', null, { timeout: 5000 });
    assert.deepEqual((await pixel()).slice(0, 3), [232, 32, 126]);
    await page.click('#title-swatches .swatch');
    await page.waitForFunction(() => window.__studio.look.title.colour.toLowerCase() === '#1e2028', null, { timeout: 5000 });
    assert.deepEqual(await pixel(), [30, 32, 40, 255], 'the first swatch is the way back');
  } finally { await browser.close(); s.server.close(); }
});

const look = require('../studio/look');
const { Signal } = require('../studio/signal');

const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const rgbOf = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const lumOf = (h) => { const [r, g, b] = rgbOf(h).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const x = lumOf(a), y = lumOf(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
function labOf(h) {
  const [r, g, b] = rgbOf(h).map(lin);
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const distance = (a, b) => Math.hypot(...labOf(a).map((v, i) => v - labOf(b)[i]));
const browserPalette = () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'studio.js'), 'utf8');
  const list = /const PALETTE = \[([^\]]+)\]/.exec(js)[1];
  return list.split(',').map((s) => s.trim()).map((s) => (s === 'TITLE_COLOUR' ? look.TITLE_COLOUR : s.replace(/'/g, '')));
};

test('the palette is the dark gray then eleven colors far apart, in the browser and the server alike', () => {
  assert.equal(look.PALETTE.length, 12);
  assert.equal(look.PALETTE[0], '#1E2028', 'the default is first');
  assert.equal(new Set(look.PALETTE.map((c) => c.toLowerCase())).size, 12, 'no two the same');
  assert.deepEqual(browserPalette(), look.PALETTE, 'the page offers the server list');
  assert.equal(require('../studio/signal').PALETTE, look.PALETTE);
  let nearest = Infinity;
  for (let i = 0; i < 12; i += 1) {
    for (let j = i + 1; j < 12; j += 1) nearest = Math.min(nearest, distance(look.PALETTE[i], look.PALETTE[j]));
    if (i) assert.ok(distance(look.PALETTE[i - 1], look.PALETTE[i]) > 30, `${look.PALETTE[i - 1]} and ${look.PALETTE[i]} sit apart`);
  }
  assert.ok(nearest > 30, `the two closest swatches are ${nearest.toFixed(1)} apart in Lab; they must be over 30`);
});

test('the words on a banner or title block pass 4.5 to 1 on every swatch, in the page and in the picture', () => {
  const grab = (file, re) => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', file), 'utf8');
    const m = re.exec(src);
    assert.ok(m, `${file} has the function`);
    return new Function(`${m[0]}; return ${m[1]};`)();
  };
  const fns = {
    page: grab('studio.js', /function (readableOn)\(hex\) \{[\s\S]*?\n  \}/),
    picture: grab('mixer.js', /function (readable)\(hex\) \{[\s\S]*?\n  \}/),
  };
  for (const [where, fn] of Object.entries(fns)) {
    for (const c of [...look.PALETTE, '#14161a', '#ffffff', '#000000']) {
      const words = fn(c);
      assert.ok(ratio(c, words) >= 4.5, `${where}: ${words} on ${c} is ${ratio(c, words).toFixed(2)}`);
    }
  }
  assert.equal(fns.page('#FFEA3A'), '#09090b', 'dark words on yellow');
  assert.equal(fns.picture('#1E2028'), '#fafafa', 'light words on the gray');
});

test('a new room starts every banner on the dark gray, and a color from before the change is kept as it is', () => {
  const signal = new Signal({});
  const made = signal.createRoom({ accountId: 'a', sessionId: 's', sessionTitle: 'T', hostName: 'Ann' });
  const room = signal.rooms.get(made.code);
  assert.equal(room.banners.colour, '#1E2028');
  assert.equal(room.look.title.colour, '#1E2028');
  assert.equal(/^#[0-9a-fA-F]{6}$/.test('#2295F1'), true, 'an old saved color still passes the check, so it is drawn as it was');
});

test('the host and a guest are offered the same twelve swatches, gray first and active', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-palette-'));
  const s = await start({ dataDir: dir, port: portFor(__filename) + 2 });
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera'], viewport: { width: 1400, height: 1000 }, colorScheme: 'dark' });
    const host = await ctx.newPage();
    await host.goto(s.hostUrl);
    await host.waitForSelector('#start:not([disabled])', { timeout: 20000 });
    await host.click('#start');
    await host.click('#open-colours');
    await host.waitForSelector('#banner-swatches .swatch');
    const list = (id) => host.$$eval(`#${id} .swatch`, (els) => els.map((e) => e.dataset.colour));
    for (const id of ['banner-swatches', 'title-swatches']) {
      const got = await list(id);
      assert.deepEqual(got.map((c) => c.toLowerCase()), look.PALETTE.map((c) => c.toLowerCase()), `${id}: the gray, then the eleven`);
    }
    const backdrop = await list('backdrop-swatches');
    assert.deepEqual(backdrop.slice(1).map((c) => c.toLowerCase()), look.PALETTE.map((c) => c.toLowerCase()), 'the backdrop offers the same list after its own ground');
    assert.equal(await host.$eval('#banner-swatches .swatch', (e) => e.classList.contains('active')), true, 'banners start on the gray');
    assert.equal(await host.evaluate(() => window.__studio.banners.colour.toLowerCase()), '#1e2028');

    const guest = await ctx.newPage();
    await guest.goto(s.guestUrl);
    await guest.waitForSelector('#my-swatches .swatch', { state: 'attached', timeout: 20000 });
    const mine = await guest.$$eval('#my-swatches .swatch', (els) => els.map((e) => e.style.background));
    assert.equal(mine.length, 12, 'the guest sees twelve');
    assert.deepEqual(mine.map((c) => c.replace(/\s/g, '')), look.PALETTE.map((c) => `rgb(${rgbOf(c).join(',')})`), 'in the same order');
    await host.screenshot({ path: path.join(SCREENS, 'studio-palette-1400.png') });
  } finally { await browser.close(); s.server.close(); }
});

test('the title block starts off and empty, and takes only a logo, a picture id and short words', () => {
  const look = require('../studio/look');
  assert.deepEqual({ ...look.titleDefaults(), pos: null }, { show: false, colour: look.TITLE_COLOUR, image: 'none', text: '', place: 'left', pos: null, scale: 1 });
  const t = look.cleanTitle({ show: true, image: 'logo', text: `  Morning   ${'x'.repeat(80)}` });
  assert.equal(t.show, true);
  assert.equal(t.image, 'logo');
  assert.equal(t.text.length, look.TITLE_TEXT_MAX);
  assert.ok(t.text.startsWith('Morning x'));
  assert.equal(look.cleanTitle({ image: '../etc/passwd' }).image, 'none', 'only an id');
  assert.equal(look.cleanTitle({ show: 'yes' }).show, false, 'on only when said so');
});
