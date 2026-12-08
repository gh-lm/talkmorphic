'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { OggReader, opusHead, wavHeader, toInt16 } = require('../ui/js/convert');
const { start } = require('../server');
const { portFor } = require('./helpers/free-port');
const { signedIn } = require('./helpers/signed-in');

const VOICE = fs.readFileSync(path.join(__dirname, 'fixtures', 'voice.ogg'));
const FRAMES = 144000;

let browsers = null;
try { browsers = require('playwright'); } catch { }

test('an Ogg Opus file is read packet by packet, however it is cut', () => {
  for (const size of [1, 7, 4096, VOICE.length]) {
    const r = new OggReader();
    const packets = [];
    for (let at = 0; at < VOICE.length; at += size) packets.push(...r.push(VOICE.subarray(at, at + size)));
    const head = opusHead(packets[0]);
    assert.equal(head.channels, 2);
    assert.ok(head.preSkip > 0);
    assert.equal(String.fromCharCode(...packets[1].subarray(0, 8)), 'OpusTags');
    assert.equal(r.granule - head.preSkip, FRAMES, `the end is known, read ${size} at a time`);
    assert.ok(packets.length > 140, 'one packet per 20 ms');
  }
  assert.throws(() => new OggReader().push(new Uint8Array(40)), /Not an Ogg file/);
  assert.throws(() => opusHead(new Uint8Array(19)), /Not an Opus file/);
});

test('the WAV header says what follows, and samples are clipped, not wrapped', () => {
  const h = Buffer.from(wavHeader(2, 48000, 400));
  assert.equal(h.toString('latin1', 0, 4), 'RIFF');
  assert.equal(h.readUInt32LE(4), 436);
  assert.equal(h.toString('latin1', 8, 16), 'WAVEfmt ');
  assert.equal(h.readUInt16LE(22), 2);
  assert.equal(h.readUInt32LE(24), 48000);
  assert.equal(h.readUInt32LE(28), 192000);
  assert.equal(h.readUInt32LE(40), 400);
  assert.deepEqual([toInt16(2), toInt16(-2), toInt16(0)], [32767, -32768, 0]);
});

for (const kind of ['chromium', 'firefox']) {
  test(`${kind}: OGG, MP3 and WAV download from Recordings, the last two made in the browser`, { skip: !browsers && 'playwright not on NODE_PATH' }, async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-convert-'));
    const browser = await browsers[kind].launch();
    const app = await start({ dataDir, port: portFor(__filename) + (kind === 'firefox' ? 1 : 0), bind: '127.0.0.1', freeFloor: 0 });
    const base = `http://127.0.0.1:${app.port}`;
    const errors = [];
    try {
      const m = await app.media.save({ accountId: 'owner', source: VOICE, name: 'The-Cheese-Podcast_2026-11-30_10-00_Greta.ogg', kind: 'audio' });
      app.store.put('recordings', {
        id: 'rec1', accountId: 'owner', sessionTitle: 'The Cheese Podcast', roomCode: 'x', startedAt: '2026-11-30T10:00:00.000Z', durationMs: 3000,
        guests: [], tracks: [{ peerId: 'p', name: 'Greta', seat: 'guest', mediaId: m.id, bytes: m.bytes }], chapters: [],
      });
      const ctx = await browser.newContext({ acceptDownloads: true });
      const c = signedIn(app.store);
      await ctx.addCookies([{ name: c.split('=')[0], value: c.split('=').slice(1).join('='), url: base }]);
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${base}/recordings`);
      const fetch = async (sel) => {
        const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click(sel)]);
        return { name: d.suggestedFilename(), bytes: fs.readFileSync(await d.path()) };
      };
      const ogg = await fetch('a:has-text("OGG")');
      assert.equal(ogg.name, 'The-Cheese-Podcast_2026-11-30_10-00_Greta.ogg');
      assert.deepEqual(ogg.bytes, VOICE, 'OGG is the kept file, untouched');

      const wav = await fetch('[data-convert="wav"]');
      assert.equal(wav.name, 'The-Cheese-Podcast_2026-11-30_10-00_Greta.wav');
      assert.equal(wav.bytes.toString('latin1', 0, 4), 'RIFF');
      assert.equal(wav.bytes.readUInt16LE(22), 2, 'both channels');
      assert.equal(wav.bytes.readUInt32LE(40), FRAMES * 4, 'exactly as long as the recording');
      const left = wav.bytes.readInt16LE(44 + 4 * 24000);
      assert.ok(Math.abs(left) < 32768 && wav.bytes.subarray(44).some((x) => x !== 0), 'sound, not silence');

      const mp3 = await fetch('[data-convert="mp3"]');
      assert.equal(mp3.name, 'The-Cheese-Podcast_2026-11-30_10-00_Greta.mp3');
      assert.equal(mp3.bytes[0], 0xff, 'an MP3 frame');
      assert.equal(mp3.bytes[1] & 0xe0, 0xe0);
      assert.ok(mp3.bytes.length > 3 * 192000 / 8 * 0.8, `about 3 seconds at 192 kbps, not ${mp3.bytes.length} bytes`);
      assert.equal(await page.$('.convert-problem'), null);
      assert.match(await (await globalThis.fetch(`${base}/ui/vendor/lame-license.txt`)).text(), /GNU LESSER GENERAL PUBLIC LICENSE/, 'LAME\'s licence is served beside it');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
}

const MP4 = fs.readFileSync(path.join(__dirname, 'fixtures', 'clip.mp4'));
const WEBM = fs.readFileSync(path.join(__dirname, 'fixtures', 'intro.webm'));

for (const kind of ['chromium', 'firefox']) {
  test(`${kind}: video downloads as the kept MP4 or WebM, and as MKV made in the browser`, { skip: !browsers && 'playwright not on NODE_PATH' }, async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-remux-'));
    const browser = await browsers[kind].launch();
    const app = await start({ dataDir, port: portFor(__filename) + (kind === 'firefox' ? 3 : 2), bind: '127.0.0.1', freeFloor: 0 });
    const base = `http://127.0.0.1:${app.port}`;
    const errors = [];
    try {
      const mp4 = await app.media.save({ accountId: 'owner', source: MP4, name: 'The-Cheese-Podcast_2026-11-30_10-00.mp4', kind: 'video', mime: 'video/mp4' });
      const webm = await app.media.save({ accountId: 'owner', source: WEBM, name: 'The-Cheese-Podcast_2026-11-30_10-00_Part-2.webm', kind: 'video' });
      app.store.put('recordings', {
        id: 'rec1', accountId: 'owner', sessionTitle: 'The Cheese Podcast', roomCode: 'x', startedAt: '2026-11-30T10:00:00.000Z', durationMs: 3000,
        guests: [], tracks: [], chapters: [],
        video: { mediaId: mp4.id, bytes: mp4.bytes, mime: mp4.mime }, videoParts: [{ mediaId: webm.id, bytes: webm.bytes, mime: webm.mime }],
      });
      const ctx = await browser.newContext({ acceptDownloads: true });
      const c = signedIn(app.store);
      await ctx.addCookies([{ name: c.split('=')[0], value: c.split('=').slice(1).join('='), url: base }]);
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${base}/recordings`);
      const fetch = async (sel) => {
        const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click(sel)]);
        return { name: d.suggestedFilename(), bytes: fs.readFileSync(await d.path()) };
      };
      const isMkv = (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) && b.subarray(0, 40).includes('matroska');
      const kept = await fetch('a:has-text("MP4")');
      assert.equal(kept.name, 'The-Cheese-Podcast_2026-11-30_10-00.mp4');
      assert.deepEqual(kept.bytes, MP4, 'MP4 is the kept file, untouched');
      const fromMp4 = await fetch('.file-row:nth-child(1) [data-convert="mkv"]');
      assert.equal(fromMp4.name, 'The-Cheese-Podcast_2026-11-30_10-00.mkv');
      assert.ok(isMkv(fromMp4.bytes) && fromMp4.bytes.length > MP4.length * 0.9, 'a whole MKV');
      assert.deepEqual((await fetch('a:has-text("WebM")')).bytes, WEBM, 'WebM is the kept file, untouched');
      const fromWebm = await fetch('.file-row:nth-child(2) [data-convert="mkv"]');
      assert.equal(fromWebm.name, 'The-Cheese-Podcast_2026-11-30_10-00_Part-2.mkv');
      assert.ok(isMkv(fromWebm.bytes), 'an MKV');
      assert.equal(await page.$('.convert-problem'), null);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
}
