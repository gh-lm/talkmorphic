'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../studio/serve');
const { portsFor } = require('./helpers/free-port');
const { kept } = require('./helpers/kept');

const PORTS = portsFor(__filename, 4);
let nextPort = 0;
const SCREENS = path.join(__dirname, 'screens');
const WAIT_MS = 3000;

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { }
const skip = !chromium && 'playwright not on NODE_PATH';

async function bench() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-co-host-'));
  const s = await start({ dataDir: dir, port: PORTS[nextPort++], handoverMs: WAIT_MS });
  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const errors = [];
  const open = async (url, viewport = { width: 1300, height: 950 }) => {
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'], viewport, colorScheme: 'dark' });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname} ${r.request().headers()['x-studio-kind'] || ''} ${r.request().headers()['x-studio-lane'] || ''}`); });
    await page.goto(url);
    return page;
  };
  const close = async () => { await browser.close(); await s.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { s, open, errors, close };
}

async function hostIn(b) {
  const host = await b.open(b.s.hostUrl);
  await host.waitForSelector('#start:not([disabled])', { timeout: 20000 });
  await host.click('#start');
  await host.waitForSelector('#live:not([hidden])');
  return host;
}

async function guestIn(b, host, name) {
  const before = await host.$$eval('#seats li:not(.empty)', (els) => els.length);
  await host.evaluate(() => { if (document.getElementById('pop-guests').hidden) document.getElementById('hp-invite').click(); });
  await host.fill('#seat-name', name);
  await host.click('#seat-make');
  await host.waitForFunction((n) => document.querySelectorAll('#seats li:not(.empty)').length > n, before);
  const url = await host.evaluate((n) => window.__studio.seatUrls[window.__studio.seats.find((x) => x.name === n).id], name);
  const guest = await b.open(url);
  await guest.waitForSelector('#about-skip, #ready', { timeout: 20000 });
  if (await guest.$('#about-skip')) await guest.click('#about-skip');
  await guest.waitForSelector('#ready:not([disabled])', { timeout: 20000 });
  await guest.click('#ready');
  await guest.waitForFunction(() => window.__studio.inRoom === true, null, { timeout: 15000 });
  await host.waitForFunction((n) => [...window.__studio.peers.values()].some((p) => p.name === n && p.admitted), name, { timeout: 10000 });
  return guest;
}
const peerIdOf = (page, name) => page.evaluate((n) => ([...window.__studio.peers.values()].find((p) => p.name === n) || {}).id, name);
const rowOf = (id) => `#people .person[data-peer="${id}"]`;
const secondsOf = (page, bytes) => page.evaluate(async (b64) => {
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return (await new OfflineAudioContext(1, 1, 48000).decodeAudioData(raw.buffer)).duration;
}, bytes.toString('base64'));
const waitFor = async (fn, ms = 60000) => {
  for (let i = 0; i < ms / 100; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
  return fn();
};
const hold = (ms) => new Promise((r) => setTimeout(r, ms));
const leading = (page) => page.waitForFunction(() => document.querySelector('.studio').dataset.seat === 'host'
  && document.getElementById('seat-word').textContent === 'Co-host'
  && window.__studio && window.__studio.recording === true && window.__studio.mixRecorder, null, { timeout: 30000 });
const guestAgain = (page) => page.waitForFunction(() => document.querySelector('.studio').dataset.seat === 'guest'
  && window.__studio && window.__studio.recording === true && window.__studio.inRoom === true, null, { timeout: 30000 });
const listen = (page) => page.evaluate(() => {
  const el = document.getElementById('stage-note');
  window.__notes = [];
  new MutationObserver(() => { if (!el.hidden && el.textContent) window.__notes.push(el.textContent); })
    .observe(el, { attributes: true, childList: true, characterData: true, subtree: true });
});
const heard = (page, re) => page.waitForFunction((src) => (window.__notes || []).some((t) => new RegExp(src).test(t)), re.source, { timeout: 20000 });
const clear = (page) => page.waitForFunction(() => document.getElementById('stage-note').hidden, null, { timeout: 20000 });
const callConnected = (page) => page.waitForFunction(() => [...window.__studio.pcs.values()].some((e) => e.pc.connectionState === 'connected'), null, { timeout: 30000 });

const hostMinuteUp = (host) => host.waitForResponse((r) => r.ok() && r.request().method() === 'POST'
  && r.request().headers()['x-studio-kind'] === 'piece' && r.request().headers()['x-studio-lane'] === 'voice', { timeout: 180000 });
async function mainHostKept(b, page, rec) {
  const t = rec.tracks.find((x) => x.seat === 'host');
  assert.ok(t.mediaId, 'the main host has a file');
  const real = await secondsOf(page, kept(b.s, t.mediaId).bytes);
  assert.ok(real > 55 && real < rec.durationMs / 1000 - 3, `it holds their voice up to the drop, not the whole take (file ${real.toFixed(2)}s, take ${(rec.durationMs / 1000).toFixed(2)}s)`);
}

async function nameCoHost(host, name) {
  const id = await peerIdOf(host, name);
  await host.click(`${rowOf(id)} [data-cohost]`);
  await host.waitForFunction((sel) => document.querySelector(`${sel} [data-cohost]`).getAttribute('aria-pressed') === 'true'
    && document.querySelector(`${sel} .seat`).textContent === 'co-host', rowOf(id), { timeout: 10000 });
}

test('the main host drops out mid-take: the co-host carries on, stops it, and every voice is whole', { skip }, async () => {
  const b = await bench();
  try {
    const host = await hostIn(b);
    const greta = await guestIn(b, host, 'Greta');
    const hal = await guestIn(b, host, 'Hal');
    await listen(hal);
    await listen(greta);
    await nameCoHost(host, 'Greta');
    await greta.waitForFunction(() => /You are co-host/.test(document.getElementById('cue').textContent), null, { timeout: 10000 });
    assert.equal(await host.$$eval('[data-cohost]', (els) => els.length), 2, 'the main host may name either guest');

    const minute = hostMinuteUp(host);
    await host.click('#record');
    await greta.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    await hal.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    await minute;

    await host.context().close();
    await heard(hal, /Main host disconnected\. Greta records in 3 seconds if they do not return\./);
    await heard(greta, /You record in 3 seconds/);
    await hal.screenshot({ path: path.join(SCREENS, 'studio-co-host-waiting.png') });

    await leading(greta);
    await heard(hal, /Greta is recording\./);
    await clear(hal);
    await callConnected(hal);
    await hal.waitForFunction(() => { const v = document.getElementById('programme'); return v && v.videoWidth > 0; }, null, { timeout: 20000 });
    const view = await greta.evaluate(() => ({ cohostButtons: document.querySelectorAll('[data-cohost]').length, seeRecording: !!document.getElementById('see-recording'), says: (document.getElementById('co-host-say') || {}).textContent }));
    assert.deepEqual(view, {
      cohostButtons: 0, seeRecording: false,
      says: 'You are recording for the main host. They resume when they return.',
    }, 'a co-host names nobody else, has no dashboard link, and is told what they are doing');
    await greta.screenshot({ path: path.join(SCREENS, 'studio-co-host-carrying-on.png') });
    await hold(4000);

    await greta.click('#stop');
    await greta.click('#stop');
    const rec = await waitFor(() => {
      const r = b.s.studio.store.all()[0];
      return r && r.mix && r.tracks.every((t) => t.mediaId) ? r : null;
    }, 90000);
    assert.ok(rec, 'the mix and every voice arrived, the main host\'s built by the co-host\'s browser');
    assert.deepEqual(rec.tracks.map((t) => `${t.seat} ${t.name}`).sort(), ['guest Greta', 'guest Hal', 'host John'], 'one file each; Greta is one guest track however she came');
    const take = rec.durationMs / 1000;
    for (const name of ['Greta', 'Hal']) {
      const t = rec.tracks.find((x) => x.name === name);
      const real = await secondsOf(hal, kept(b.s, t.mediaId).bytes);
      assert.ok(Math.abs(take - real) < 1.5, `${name}'s file is the take's length (take ${take.toFixed(2)}s, file ${real.toFixed(2)}s)`);
    }
    const mix = await secondsOf(hal, kept(b.s, rec.mix.mediaId).bytes);
    assert.ok(Math.abs(take - mix) < 1.5, `the mix the co-host made is the take's length (take ${take.toFixed(2)}s, mix ${mix.toFixed(2)}s)`);
    await mainHostKept(b, hal, rec);
    assert.deepEqual(b.errors, [], 'no errors in any browser');
  } finally {
    await b.close();
  }
});

test('the main host\'s voice the room kept is built into their file on their next visit', { skip }, async () => {
  const b = await bench();
  try {
    const host = await hostIn(b);
    const greta = await guestIn(b, host, 'Greta');
    await nameCoHost(host, 'Greta');
    const minute = hostMinuteUp(host);
    await host.click('#record');
    await greta.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    await minute;
    await host.context().close();
    await leading(greta);
    await greta.route('**/unsent?*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"voices":[]}' }));
    await hold(2000);
    await greta.click('#stop');
    await greta.click('#stop');
    const stopped = await waitFor(() => {
      const r = b.s.studio.store.all()[0];
      return r && r.mix && r.tracks.filter((t) => t.seat === 'guest').every((t) => t.mediaId) ? r : null;
    }, 90000);
    assert.ok(stopped, 'the take stopped with Greta\'s file and the mix');
    assert.equal(stopped.tracks.find((t) => t.seat === 'host').mediaId, null, 'nobody has built the main host\'s file yet');

    const back = await b.open(b.s.hostUrl);
    const rec = await waitFor(() => {
      const r = b.s.studio.store.all()[0];
      return r.tracks.every((t) => t.mediaId) ? r : null;
    }, 60000);
    assert.ok(rec, 'the main host\'s page built and sent their file when it joined the room');
    await mainHostKept(b, back, rec);
    assert.deepEqual(b.errors, [], 'no errors in any browser');
  } finally {
    await b.close();
  }
});

test('the main host comes back mid-take: they lead again and the co-host goes back to being a guest', { skip }, async () => {
  const b = await bench();
  try {
    const host = await hostIn(b);
    const greta = await guestIn(b, host, 'Greta');
    const hal = await guestIn(b, host, 'Hal');
    await nameCoHost(host, 'Greta');
    await host.click('#record');
    await hal.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    await hold(3000);
    await host.context().close();
    await leading(greta);
    await callConnected(hal);
    await hold(3000);

    const back = await b.open(b.s.hostUrl);
    await back.waitForFunction(() => window.__studio && window.__studio.recording === true && window.__studio.inRoom === true, null, { timeout: 30000 });
    await clear(hal);
    await guestAgain(greta);
    assert.equal(await greta.$eval('#seat-word', (e) => e.textContent), 'Host');
    await callConnected(greta);
    await hold(3000);
    await back.click('#stop');
    await back.click('#stop');
    const rec = await waitFor(() => {
      const r = b.s.studio.store.all()[0];
      return r && r.mix && r.tracks.every((t) => t.mediaId) ? r : null;
    }, 90000);
    assert.ok(rec, 'every file arrived, the main host\'s too');
    assert.equal(rec.tracks.length, 3);
    const take = rec.durationMs / 1000;
    for (const t of rec.tracks) {
      const real = await secondsOf(back, kept(b.s, t.mediaId).bytes);
      assert.ok(Math.abs(take - real) < 1.5, `${t.name}'s file is the take's length (take ${take.toFixed(2)}s, file ${real.toFixed(2)}s)`);
    }
    assert.deepEqual(b.errors, [], 'no errors in any browser');
  } finally {
    await b.close();
  }
});

test('a main host whose network comes back in the same tab leads again, and the mix it made alone is let go', { skip }, async () => {
  const b = await bench();
  try {
    const host = await hostIn(b);
    const greta = await guestIn(b, host, 'Greta');
    const hal = await guestIn(b, host, 'Hal');
    await nameCoHost(host, 'Greta');
    await host.click('#record');
    await hal.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    await host.waitForFunction(() => window.__studio.videoTake && window.__studio.videoTake.stream, null, { timeout: 10000 });
    const firstStream = await host.evaluate(() => window.__studio.videoTake.stream);
    await hold(3000);
    await host.context().setOffline(true);
    await host.evaluate(() => window.__studio.ws.close());
    await leading(greta);
    await callConnected(hal);
    await hold(3000);
    await host.context().setOffline(false);
    await guestAgain(greta);
    await host.waitForFunction((was) => window.__studio.videoTake.stream !== was, firstStream, { timeout: 20000 });
    await callConnected(greta);
    assert.equal(await host.evaluate(() => window.__studio.recording), true, 'the main host never stopped recording');
    await hold(3000);
    await host.click('#stop');
    await host.click('#stop');
    const rec = await waitFor(() => {
      const r = b.s.studio.store.all()[0];
      return r && r.mix && r.tracks.every((t) => t.mediaId) ? r : null;
    }, 90000);
    assert.ok(rec, 'every file arrived');
    const take = rec.durationMs / 1000;
    for (const t of rec.tracks) {
      const real = await secondsOf(host, kept(b.s, t.mediaId).bytes);
      assert.ok(Math.abs(take - real) < 1.5, `${t.name}'s file is the take's length (take ${take.toFixed(2)}s, file ${real.toFixed(2)}s)`);
    }
    const mix = await secondsOf(host, kept(b.s, rec.mix.mediaId).bytes);
    assert.ok(Math.abs(take - mix) < 1.5, `the mix is the take's length (take ${take.toFixed(2)}s, mix ${mix.toFixed(2)}s)`);
    const known = (e) => /ERR_INTERNET_DISCONNECTED|WebSocket connection/.test(e);
    assert.deepEqual(b.errors.filter((e) => !known(e)), [], 'no errors in any browser but the lost network');
  } finally {
    await b.close();
  }
});

test('a tile whose camera is off shows the name, centered and clear of the edges at every width, and none once names are off', { skip }, async () => {
  const b = await bench();
  try {
    const host = await hostIn(b);
    const hal = await guestIn(b, host, 'Hal');
    const hid = await peerIdOf(host, 'Hal');
    await hal.click('#cam-toggle');
    await host.waitForFunction((id) => window.__studio.peers.get(id).cam === false, hid, { timeout: 10000 });
    for (const width of [1920, 1440, 1280, 1024, 768, 390]) {
      await host.setViewportSize({ width, height: width < 800 ? 844 : 950 });
      await host.waitForTimeout(300);
      const got = await host.evaluate((id) => {
        const tile = document.querySelector(`[data-tile="${id}"]`);
        const name = tile.querySelector('.tile-face-name');
        const t = tile.getBoundingClientRect();
        const n = name.getBoundingClientRect();
        const cs = getComputedStyle(name);
        return {
          text: name.textContent, shown: n.width > 0 && n.height > 0, px: parseFloat(cs.fontSize),
          gap: Math.min(n.left - t.left, t.right - n.right, n.top - t.top, t.bottom - n.bottom),
          off: Math.abs((n.left + n.right) / 2 - (t.left + t.right) / 2) + Math.abs((n.top + n.bottom) / 2 - (t.top + t.bottom) / 2),
          cut: name.scrollWidth > name.clientWidth + 1,
        };
      }, hid);
      assert.equal(got.text, 'Hal', `${width}: the name is in the tile`);
      assert.ok(got.shown, `${width}: and shown`);
      assert.ok(got.px >= 12, `${width}: at least 12px (${got.px})`);
      assert.ok(got.gap >= 4, `${width}: clear of the tile's edges (${got.gap.toFixed(1)}px)`);
      assert.ok(got.off < 3, `${width}: centered (${got.off.toFixed(1)}px off)`);
      assert.equal(got.cut, false, `${width}: not cut short`);
      if (width === 1280 || width === 390) await host.screenshot({ path: path.join(SCREENS, `studio-camera-off-name-${width}.png`) });
    }
    const pic = await host.evaluate((id) => {
      const canvas = window.__studio.mixer.canvas;
      const tile = document.querySelector(`[data-tile="${id}"]`);
      const W = canvas.width, H = canvas.height;
      const bx = (parseFloat(tile.style.left) / 100) * W, by = (parseFloat(tile.style.top) / 100) * H;
      const bw = (parseFloat(tile.style.width) / 100) * W, bh = (parseFloat(tile.style.height) / 100) * H;
      const x = canvas.getContext('2d');
      const bright = (x0, y0, w, h) => {
        const d = x.getImageData(Math.round(x0), Math.round(y0), Math.max(1, Math.round(w)), Math.max(1, Math.round(h))).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 540) n += 1;
        return n;
      };
      return { middle: bright(bx + bw * 0.3, by + bh * 0.4, bw * 0.4, bh * 0.2), corner: bright(bx + 20, by + 20, bw * 0.15, bh * 0.15) };
    }, hid);
    assert.ok(pic.middle > 20, `the name is drawn in the picture (${pic.middle} bright pixels)`);
    assert.equal(pic.corner, 0, 'and nothing at the corner of the tile');

    await host.evaluate(() => window.__studio.ws.send(JSON.stringify({ type: 'look', lowerThirds: false })));
    await host.waitForFunction((id) => document.querySelector(`[data-tile="${id}"] .tile-face-name`).textContent === '', hid, { timeout: 10000 });
    await hal.waitForFunction(() => window.__studio.look.lowerThirds === false, null, { timeout: 10000 });
    await host.waitForTimeout(300);
    assert.equal(await host.evaluate(((id) => {
      const canvas = window.__studio.mixer.canvas;
      const tile = document.querySelector(`[data-tile="${id}"]`);
      const W = canvas.width, H = canvas.height;
      const bx = (parseFloat(tile.style.left) / 100) * W, by = (parseFloat(tile.style.top) / 100) * H;
      const bw = (parseFloat(tile.style.width) / 100) * W, bh = (parseFloat(tile.style.height) / 100) * H;
      const d = canvas.getContext('2d').getImageData(Math.round(bx + bw * 0.3), Math.round(by + bh * 0.4), Math.max(1, Math.round(bw * 0.4)), Math.max(1, Math.round(bh * 0.2))).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 540) n += 1;
      return n;
    }), hid), 0, 'with names off, no name is drawn in the picture');
    assert.deepEqual(b.errors, [], 'no errors in either browser');
  } finally {
    await b.close();
  }
});
