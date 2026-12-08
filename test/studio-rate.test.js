'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../studio/serve');
const { portsFor } = require('./helpers/free-port');
const { kept } = require('./helpers/kept');

const PORTS = portsFor(__filename, 1);

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { }

const FORCE_44100 = `
(() => {
  const Real = window.AudioContext;
  window.AudioContext = class extends Real { constructor(o) { super({ ...(o || {}), sampleRate: 44100 }); } };
})();
`;

const waitFor = async (fn, ms) => {
  for (let i = 0; i < ms / 100; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
  return fn();
};

async function takeAt44100(port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-rate-'));
  const s = await start({ dataDir: dir, port });
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const errors = [];
  try {
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera'], viewport: { width: 1200, height: 900 }, colorScheme: 'dark' });
    await ctx.addInitScript(FORCE_44100);
    const host = await ctx.newPage();
    host.on('pageerror', (e) => errors.push(e.message));
    host.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await host.goto(s.hostUrl);
    await host.waitForSelector('#start:not([disabled])', { timeout: 20000 });
    assert.equal(await host.evaluate(() => window.__studio.ctx.sampleRate), 44100, 'the context really is 44.1 kHz');
    await host.click('#start');
    await host.waitForSelector('#live:not([hidden])');
    await host.click('#record');
    await host.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    await host.waitForTimeout(6000);
    await host.click('#stop');
    await host.click('#stop');
    const rec = await waitFor(() => { const r = s.studio.store.all()[0]; return r && r.tracks.every((t) => t.mediaId) && r.mix ? r : null; }, 60000);
    assert.ok(rec, 'the voice and the mix landed');
    const files = { voice: kept(s, rec.tracks[0].mediaId).bytes, mix: kept(s, rec.mix.mediaId).bytes };
    const seconds = async (bytes) => host.evaluate(async (b64) => {
      const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      return (await new OfflineAudioContext(1, 1, 48000).decodeAudioData(raw.buffer)).duration;
    }, bytes.toString('base64'));
    const out = { take: rec.durationMs / 1000, files: {} };
    for (const [k, bytes] of Object.entries(files)) out.files[k] = { bytes, seconds: await seconds(bytes) };
    return { ...out, errors };
  } finally {
    await browser.close();
    await s.close();
  }
}

test('a 44.1 kHz context still hands over Opus files the length of the take', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const got = await takeAt44100(PORTS[0]);
  for (const [k, f] of Object.entries(got.files)) {
    assert.ok(f.bytes.subarray(0, 4).toString('latin1') === 'OggS' || f.bytes.readUInt32BE(0) === 0x1a45dfa3, `the ${k} is Ogg Opus or WebM Opus as the browser made it`);
    assert.ok(Math.abs(f.seconds - got.take) < 0.5, `the ${k} is the take's length (take ${got.take.toFixed(2)}s, file ${f.seconds.toFixed(2)}s)`);
  }
  assert.deepEqual(got.errors, []);
});
