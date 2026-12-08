'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { toMkv } = require('../ui/js/remux');

const MP4 = fs.readFileSync(path.join(__dirname, 'fixtures', 'clip.mp4'));
const WEBM = fs.readFileSync(path.join(__dirname, 'fixtures', 'intro.webm'));

const reader = (bytes, size) => {
  let at = 0;
  return async () => {
    if (at >= bytes.length) return { done: true };
    const value = new Uint8Array(bytes.subarray(at, at + size));
    at += size;
    return { done: false, value };
  };
};

const run = async (bytes, size) => Buffer.concat((await toMkv(reader(bytes, size))).map((p) => Buffer.from(p)));

function vint(b, at) {
  const len = 9 - b[at].toString(2).length;
  let v = b[at] & (0xff >> len);
  let ones = v === 0xff >> len;
  for (let i = 1; i < len; i++) { v = v * 256 + b[at + i]; ones = ones && b[at + i] === 0xff; }
  return { len, v: ones ? Infinity : v };
}

const PARENTS = new Set([0x1A45DFA3, 0x18538067, 0x1549A966, 0x1654AE6B, 0xAE, 0x1F43B675]);
function walk(b, from = 0, to = b.length, out = []) {
  for (let at = from; at < to;) {
    const idLen = 9 - b[at].toString(2).length;
    const id = b.readUIntBE(at, idLen);
    const s = vint(b, at + idLen);
    const body = at + idLen + s.len;
    const end = Math.min(to, body + s.v);
    out.push({ id, body, end });
    if (PARENTS.has(id)) walk(b, body, end, out);
    at = end;
  }
  return out;
}

const docType = (b) => { const e = walk(b).find((x) => x.id === 0x4282); return b.toString('latin1', e.body, e.end); };

test('a Chromium MP4 becomes an MKV holding every sample, however it streams in', async () => {
  let first = null;
  for (const size of [1000, 7000, MP4.length]) {
    const mkv = await run(MP4, size);
    const els = walk(mkv);
    assert.equal(docType(mkv), 'matroska');
    const codecs = els.filter((x) => x.id === 0x86).map((x) => mkv.toString('latin1', x.body, x.end));
    assert.deepEqual(codecs, ['V_MPEG4/ISO/AVC', 'A_OPUS']);
    const blocks = els.filter((x) => x.id === 0xA3);
    const perTrack = [1, 2].map((n) => blocks.filter((x) => (mkv[x.body] & 0x7f) === n).length);
    assert.deepEqual(perTrack, [60, 32], 'every video frame and sound packet');
    assert.ok(blocks.some((x) => mkv[x.body + 3] & 0x80), 'key frames marked');
    const priv = els.filter((x) => x.id === 0x63A2);
    assert.equal(priv[1].end - priv[1].body, 19, 'an OpusHead of exactly 19 bytes for stereo');
    const dur = els.find((x) => x.id === 0x4489);
    assert.ok(Math.abs(mkv.readDoubleBE(dur.body) - 1979) < 25, 'as long as the MP4, last frame included');
    if (first) assert.deepEqual(mkv, first, `the same file, read ${size} at a time`);
    first = mkv;
  }
});

test('a Firefox WebM becomes an MKV by its header alone', async () => {
  const mkv = await run(WEBM, 5000);
  assert.equal(docType(mkv), 'matroska');
  const header = walk(WEBM)[0];
  const mkvHeader = walk(mkv)[0];
  assert.deepEqual(mkv.subarray(mkvHeader.end), WEBM.subarray(header.end), 'everything after the header kept byte for byte');
});

test('an MP4 whose last piece is shorter than its index says is refused, not quietly cut', async () => {
  const cut = Buffer.from(MP4);
  let last = 0;
  for (let at = 0; at + 8 <= cut.length; at += cut.readUInt32BE(at)) if (cut.toString('latin1', at + 4, at + 8) === 'mdat') last = at;
  cut.writeUInt32BE(cut.readUInt32BE(last) - 10, last);
  await assert.rejects(run(cut.subarray(0, cut.length - 10), 7000), /Recording cut short/);
});

test('a file that is neither is refused', async () => {
  await assert.rejects(run(Buffer.alloc(200), 50), /Not an MP4 recording/);
});
