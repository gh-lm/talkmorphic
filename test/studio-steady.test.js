'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { portsFor } = require('./helpers/free-port');
const { kept } = require('./helpers/kept');
const { shortWords } = require('../studio/recording');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { }

const STEADY = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'steady.js'), 'utf8');
const SAY = fs.readFileSync(path.join(__dirname, '..', 'ui', 'js', 'say.js'), 'utf8');

const HARNESS = `
const SR = 48000, FRAME = 0.02;
// 20ms at a time in real time, with ten frames (0.20s) dropped in
// every two seconds: the shape of the session that went wrong.
function starvingMic(seconds) {
  const gen = new MediaStreamTrackGenerator({ kind: 'audio' });
  const w = gen.writable.getWriter();
  const began = performance.now();
  let n = 0, dropped = 0;
  const data = new Float32Array(SR * FRAME);
  const tick = async () => {
    const elapsed = (performance.now() - began) / 1000;
    if (elapsed >= seconds) { try { await w.close(); } catch {} return; }
    const want = Math.floor(elapsed / FRAME);
    while (n < want) {
      const t = n * FRAME;
      if ((t % 2) < 1.8) {
        for (let i = 0; i < data.length; i++) data[i] = Math.sin(2 * Math.PI * 440 * (t + i / SR)) * 0.2;
        try {
          await w.write(new AudioData({ format: 'f32', sampleRate: SR, numberOfFrames: data.length,
            numberOfChannels: 1, timestamp: Math.round(t * 1e6), data }));
        } catch {}
      } else { dropped += 1; }
      n += 1;
    }
    setTimeout(tick, 5);
  };
  tick();
  return { track: gen, dropped: () => dropped * FRAME };
}

// How long the file really is, in samples rather than in what its
// timestamps claim: the claim is the thing that lied.
async function realSeconds(blob) {
  const ctx = new OfflineAudioContext(1, 1, SR);
  const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  return buf.duration;
}

function run(stream, seconds) {
  return new Promise((resolve) => {
    const rec = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
    const chunks = [];
    const began = performance.now();
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      const blob = new Blob(chunks, { type: 'audio/webm' });
      resolve({ wall: (performance.now() - began) / 1000, real: await realSeconds(blob) });
    };
    rec.start(1000);
    setTimeout(() => { if (rec.state !== 'inactive') rec.stop(); }, seconds * 1000);
  });
}

// The old way: the recorder fed straight from the microphone track.
window.oldWay = async (seconds) => {
  const mic = starvingMic(seconds + 1);
  const out = await run(new MediaStream([mic.track]), seconds);
  return { ...out, dropped: mic.dropped() };
};

// The way the studio records now: a steady destination in the graph,
// with the microphone as one of its inputs, plus the delivery watch
// that tells the person what their microphone missed.
window.newWay = async (seconds) => {
  const mic = starvingMic(seconds + 1);
  const ctx = new AudioContext({ sampleRate: SR });
  const src = ctx.createMediaStreamSource(new MediaStream([mic.track]));
  const take = window.TalkmorphicSteady.steadyDestination(ctx, src);
  const watch = window.TalkmorphicSteady.watchDelivery(mic.track, []);
  await ctx.resume();
  watch.mark();
  const out = await run(take.stream, seconds);
  // The share of the take the microphone left out, read from the gaps
  // in its own timestamps, as the Record page reads it.
  const share = watch.missedShare();
  const delivered = typeof share === 'number' ? out.wall * (1 - share) : await watch.settled();
  watch.stop(); take.stop(); ctx.close();
  return { ...out, dropped: mic.dropped(), delivered,
    said: window.TalkmorphicSteady.shortfall('Eric', out.wall, delivered) };
};

// A destination with nothing connected to it at all still has to
// produce a file of the right length: a room where nobody speaks is
// silence, not a gap.
window.silentWay = async (seconds) => {
  const ctx = new AudioContext({ sampleRate: SR });
  const take = window.TalkmorphicSteady.steadyDestination(ctx, null);
  await ctx.resume();
  const out = await run(take.stream, seconds);
  take.stop(); ctx.close();
  return out;
};

// The one attack that really does shorten the file: the browser putting
// the audio context to sleep in the middle of the take. Without the
// defence this is the 5 September damage all over again through a
// different door; with it the context is woken before it costs. Either
// way the context's own clock is asked what it actually rendered, so a
// loss we could not prevent is still a loss we can report.
window.suspended = async (seconds, defend) => {
  const ctx = new AudioContext({ sampleRate: SR });
  const take = window.TalkmorphicSteady.steadyDestination(ctx, null);
  const awake = defend ? window.TalkmorphicSteady.keepRunning(ctx) : null;
  const clock = window.TalkmorphicSteady.graphClock(ctx);
  await ctx.resume();
  clock.mark();
  setTimeout(() => { ctx.suspend(); }, (seconds / 4) * 1000);
  const out = await run(take.stream, seconds);
  const rendered = clock.rendered();
  if (awake) awake.stop();
  take.stop(); ctx.close();
  return { ...out, rendered };
};

window.wording = (name, seconds) => window.TalkmorphicSteady.words(name, seconds).sentence;
window.ready = true;
`;

const PAGE = `<!doctype html><meta charset="utf-8"><title>steady</title><body>
<script>${SAY}</script>
<script>${STEADY}</script>
<script>${HARNESS}</script></body>`;

test('a recording is never shorter than the take', { skip: chromium ? false : 'Playwright not found: set NODE_PATH to /path/to/playwright/node_modules' }, async (t) => {
  const [port] = portsFor(__filename, 1);
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction('window.ready');

  const TAKE = 20;

  let before = null;
  let after = null;

  await t.test('recorded from the microphone track, the file is short by what the microphone dropped', async () => {
    before = await page.evaluate((s) => window.oldWay(s), TAKE);
    const lost = before.wall - before.real;
    console.log(`      the old way: take ${before.wall.toFixed(2)}s, file ${before.real.toFixed(2)}s, `
      + `microphone dropped ${before.dropped.toFixed(2)}s, file short by ${lost.toFixed(2)}s`);
    assert.ok(lost > before.dropped * 0.7, `the old way should lose about ${before.dropped.toFixed(2)}s, lost ${lost.toFixed(2)}s`);
  });

  await t.test('recorded from the graph, the file is the full length of the take', async () => {
    after = await page.evaluate((s) => window.newWay(s), TAKE);
    const lost = after.wall - after.real;
    console.log(`      the new way: take ${after.wall.toFixed(2)}s, file ${after.real.toFixed(2)}s, `
      + `microphone dropped ${after.dropped.toFixed(2)}s, file short by ${lost.toFixed(2)}s`);
    assert.ok(after.dropped > 1, `the microphone should have dropped audio; it dropped ${after.dropped.toFixed(2)}s`);
    assert.ok(lost < 0.25, `the file should be the length of the take; it is ${lost.toFixed(2)}s short`);
    assert.ok(lost < before.wall - before.real, 'the graph must lose less than the raw track');
  });

  await t.test('the person is told what their microphone missed', async () => {
    assert.ok(after.delivered !== null, 'the delivery watch should have counted something');
    const missed = after.wall - after.delivered;
    console.log(`      the microphone delivered ${after.delivered.toFixed(2)}s of a ${after.wall.toFixed(2)}s take`);
    assert.ok(Math.abs(missed - after.dropped) < 0.5,
      `the watch should see the ${after.dropped.toFixed(2)}s that went missing; it saw ${missed.toFixed(2)}s`);
    assert.ok(after.said, 'a take missing seconds of somebody should be worth a sentence');
    assert.match(after.said.sentence, /^Eric: \d+ seconds missing\.$/);
  });

  await t.test('a graph with nothing connected still records the take, as silence', async () => {
    const quiet = await page.evaluate((s) => window.silentWay(s), 5);
    console.log(`      silence: take ${quiet.wall.toFixed(2)}s, file ${quiet.real.toFixed(2)}s`);
    assert.ok(quiet.wall - quiet.real < 0.25, `a silent room should still be ${quiet.wall.toFixed(2)}s of file`);
  });

  await t.test('a context put to sleep mid-take is woken before it costs anything', async () => {
    const open = await page.evaluate((s) => window.suspended(s, false), 8);
    console.log(`      suspended, undefended: take ${open.wall.toFixed(2)}s, file ${open.real.toFixed(2)}s, `
      + `the clock saw ${(open.wall - open.rendered).toFixed(2)}s missing`);
    assert.ok(open.wall - open.real > 2, 'a suspended context really does shorten the file');
    assert.ok(Math.abs((open.wall - open.rendered) - (open.wall - open.real)) < 0.5,
      'the context clock should agree with the file about what is missing');

    const held = await page.evaluate((s) => window.suspended(s, true), 8);
    console.log(`      suspended, defended:   take ${held.wall.toFixed(2)}s, file ${held.real.toFixed(2)}s, `
      + `the clock saw ${(held.wall - held.rendered).toFixed(2)}s missing`);
    assert.ok(held.wall - held.real < 0.35, `held open, the file is the take; it is ${(held.wall - held.real).toFixed(2)}s short`);
  });

  await t.test('the browser and the server say the same words', async () => {
    for (const [name, seconds] of [['Eric', 24], ['John', 1], ['James', 7], ['', 3]]) {
      const inPage = await page.evaluate(([n, s]) => window.wording(n, s), [name, seconds]);
      assert.equal(inPage, shortWords(name, seconds), `the wording for ${name || '(nobody)'} must match`);
    }
  });

  assert.deepEqual(errors, [], 'the page should raise nothing');
});

test('the studio serves steady.js and points the recorder at the graph', async () => {
  const studio = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'studio.js'), 'utf8');
  const pages = fs.readFileSync(path.join(__dirname, '..', 'studio', 'pages.js'), 'utf8');
  const index = fs.readFileSync(path.join(__dirname, '..', 'studio', 'routes-pages.js'), 'utf8');
  assert.match(pages, /assets\/steady\.js/, 'the Record page must load steady.js');
  assert.match(index, /'steady\.js'/, 'the studio must serve steady.js');
  assert.match(studio, /new MediaRecorder\(lane\.stream\(\)/, 'every minute is recorded from its lane');
  assert.match(studio, /voice: \{ name: 'voice', stream: \(\) => state\.takeDest\.stream \}/, 'the take is recorded from the graph');
  assert.doesNotMatch(studio, /new MediaRecorder\(state\.micStream/, 'nothing may record the microphone track again');
});

const MIC_OVERRIDE = `
(() => {
  const SR = 48000, FRAME = 0.02;
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  window.__dropped = 0;
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (!c || !c.audio) return real(c);
    const gen = new MediaStreamTrackGenerator({ kind: 'audio' });
    const w = gen.writable.getWriter();
    const began = performance.now();
    let n = 0;
    const data = new Float32Array(SR * FRAME);
    const tick = async () => {
      const elapsed = (performance.now() - began) / 1000;
      const want = Math.floor(elapsed / FRAME);
      while (n < want) {
        const t = n * FRAME;
        if ((t % 2) < 1.8) {
          for (let i = 0; i < data.length; i++) data[i] = Math.sin(2 * Math.PI * 440 * (t + i / SR)) * 0.3;
          try {
            await w.write(new AudioData({ format: 'f32', sampleRate: SR, numberOfFrames: data.length,
              numberOfChannels: 1, timestamp: Math.round(t * 1e6), data }));
          } catch {}
        } else { window.__dropped += FRAME; }
        n += 1;
      }
      setTimeout(tick, 5);
    };
    tick();
    return new MediaStream([gen]);
  };
})();
`;

test('the Record page keeps the whole take when the microphone misses', { skip: chromium ? false : 'Playwright not found: set NODE_PATH to /path/to/playwright/node_modules' }, async () => {
  const { start } = require('../studio/serve');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-steady-'));
  const s = await start({ dataDir: dir, port: portsFor(__filename, 2)[1] });
  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const errors = [];
  try {
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera'], viewport: { width: 1200, height: 1000 }, colorScheme: 'dark' });
    await ctx.addInitScript(MIC_OVERRIDE);
    const host = await ctx.newPage();
    host.on('pageerror', (e) => errors.push(e.message));
    host.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await host.goto(s.hostUrl);
    await host.waitForSelector('#start:not([disabled])', { timeout: 20000 });

    await host.click('#start');
    await host.waitForSelector('#live:not([hidden])');
    await host.click('#record');
    await host.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    await host.waitForTimeout(15000);
    await host.click('#stop');
    await host.click('#stop');
    await host.waitForSelector('#take-files:not([hidden])');
    await host.waitForFunction(() => [...document.querySelectorAll('#uploads .u-state')].some((e) => e.textContent === 'Uploaded'), null, { timeout: 30000 });
    for (let i = 0; i < 300; i++) {
      const r = s.studio.store.all()[0];
      if (r && r.tracks.some((t) => t.seat === 'host' && t.mediaId)) break;
      await new Promise((ok) => setTimeout(ok, 100));
    }

    const rec = s.studio.store.all()[0];
    const track = rec.tracks.find((t) => t.seat === 'host');
    assert.ok(track && track.mediaId, 'the host track landed');
    const bytes = kept(s, track.mediaId).bytes;
    const take = rec.durationMs / 1000;
    const real = await host.evaluate(async (b64) => {
      const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const ctx2 = new OfflineAudioContext(1, 1, 48000);
      return (await ctx2.decodeAudioData(raw.buffer)).duration;
    }, bytes.toString('base64'));
    const dropped = await host.evaluate(() => window.__dropped);
    console.log(`      the real page: take ${take.toFixed(2)}s, file ${real.toFixed(2)}s, `
      + `microphone dropped about ${dropped.toFixed(2)}s, file short by ${(take - real).toFixed(2)}s`);
    assert.ok(dropped > 1, `the microphone should have missed audio; it missed ${dropped.toFixed(2)}s`);
    assert.ok(take - real < 0.5, `the file should be the length of the take; it is ${(take - real).toFixed(2)}s short`);

    const said = await host.$eval('#uploads .u-short', (e) => e.textContent).catch(() => '');
    assert.match(said, /Microphone missed \d+ seconds?\./);
    assert.ok(track.shortMs > 1000, `the shortfall travels with the file (${track.shortMs}ms)`);
    assert.deepEqual(errors, [], 'the page should raise nothing');
  } finally {
    await browser.close();
    await s.close();
  }
});

test('a track that came up short is said plainly beside it', () => {
  const { shortTracks } = require('../studio/recording');
  const rec = { tracks: [
    { name: 'Eric', shortMs: 24640 },
    { name: 'Bill', shortMs: 0 },
    { name: 'John' },
    { name: 'Leo', shortMs: 200 },
  ] };
  const said = shortTracks(rec);
  assert.equal(said.length, 1);
  assert.equal(said[0].seconds, 25);
  assert.equal(said[0].words, 'Eric: 25 seconds missing.');
  assert.equal(shortWords('James', 1), 'James: 1 second missing.');
  assert.equal(shortWords('', 3), 'Someone: 3 seconds missing.');
});
