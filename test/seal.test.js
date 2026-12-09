'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Readable, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const crypt = require('../lib/crypt');

const KEY = crypto.randomBytes(32);
const PASS = 'a long quiet passphrase for moving';
const HEAD = 6 + 1 + 16;
const CHUNK = 64 * 1024;

async function run(transform, input) {
  const got = [];
  await pipeline(Readable.from(input), transform, new Writable({ write(c, e, cb) { got.push(c); cb(); } }));
  return Buffer.concat(got);
}
const seal = async (plain, who = { key: KEY }) => run(await crypt.sealStream(who), [plain]);
const open = (sealed, who = { key: KEY }, size = 7001) => run(crypt.openStream(who), Array.from({ length: Math.ceil(sealed.length / size) }, (_, i) => sealed.subarray(i * size, (i + 1) * size)));
const code = (p) => p.then(() => null, (e) => e.code);

function chunksOf(sealed) {
  const out = [];
  for (let at = HEAD; at < sealed.length; at += 4 + sealed.readUInt32BE(at)) out.push(sealed.subarray(at, at + 4 + sealed.readUInt32BE(at)));
  return out;
}

test('a stream of many chunks comes back whole, whatever size it arrives in', async () => {
  const plain = crypto.randomBytes(3 * CHUNK + 123);
  const sealed = await seal(plain);
  assert.equal(chunksOf(sealed).length, 4);
  assert.deepEqual(await open(sealed), plain);
  assert.deepEqual(await open(sealed, { key: KEY }, 1), plain);
  assert.deepEqual(await open(await seal(Buffer.alloc(0))), Buffer.alloc(0), 'an empty stream is still sealed');
  const exact = crypto.randomBytes(2 * CHUNK);
  assert.deepEqual(await open(await seal(exact)), exact, 'a whole number of chunks has a last one');
});

test('nothing readable is left in a sealed file, and no two seal alike', async () => {
  const plain = Buffer.from('The Cheese Podcast '.repeat(500));
  const a = await seal(plain);
  assert.equal(a.includes(Buffer.from('Cheese')), false);
  assert.ok(a.subarray(0, 6).equals(Buffer.from('TMBK2\n')));
  assert.notDeepEqual(a, await seal(plain), 'a new salt, so a new key, every time');
});

test('a passphrase seals too, and only the same passphrase opens it', async () => {
  const plain = crypto.randomBytes(CHUNK + 5);
  const sealed = await seal(plain, { passphrase: PASS });
  assert.equal(sealed[6], 2);
  assert.deepEqual(await open(sealed, { passphrase: PASS }), plain);
  assert.deepEqual(await open(sealed, { passphrase: PASS, key: KEY }), plain);
  assert.equal(await code(open(sealed, { passphrase: `${PASS}!` })), 'wrong-passphrase');
  assert.equal(await code(open(sealed, { key: KEY })), 'needs-passphrase');
  assert.equal(await code(open(sealed, {})), 'needs-passphrase');
  assert.deepEqual(await open(await seal(plain, { passphrase: 'é'.normalize('NFD').repeat(12) }), { passphrase: 'é'.repeat(12) }), plain, 'the same letters in either form');
});

test('a wrong key is refused', async () => {
  const sealed = await seal(Buffer.from('hello'));
  assert.equal(await code(open(sealed, { key: crypto.randomBytes(32) })), 'wrong-key');
});

test('a file cannot be sealed with nothing, a short key or a passphrase that is empty or too long', async () => {
  for (const who of [{}, { key: Buffer.alloc(16) }, { key: 'x'.repeat(32) }, { passphrase: '' }, { passphrase: 'x'.repeat(crypt.PASSPHRASE_MAX + 1) }, { passphrase: 5 }]) {
    await assert.rejects(crypt.sealStream(who), /sealed with/, JSON.stringify(who));
  }
});

test('a changed byte anywhere is refused', async () => {
  const sealed = await seal(crypto.randomBytes(2 * CHUNK + 9));
  const spots = [0, 6, 7, 12, HEAD, HEAD + 1, HEAD + 4, HEAD + 100, sealed.length - 1, sealed.length - 20];
  for (const at of spots) {
    const b = Buffer.from(sealed);
    b[at] ^= 0x40;
    assert.ok(await code(open(b)), `byte ${at}`);
  }
});

test('chunks swapped, repeated, dropped or cut are refused', async () => {
  const sealed = await seal(crypto.randomBytes(3 * CHUNK + 1));
  const c = chunksOf(sealed);
  const head = sealed.subarray(0, HEAD);
  const join = (...parts) => Buffer.concat([head, ...parts]);
  assert.equal(await code(open(join(c[1], c[0], c[2], c[3]))), 'wrong-key', 'swapped at the start');
  assert.equal(await code(open(join(c[0], c[2], c[1], c[3]))), 'damaged', 'swapped later');
  assert.equal(await code(open(join(c[0], c[1], c[1], c[2], c[3]))), 'damaged', 'repeated');
  assert.equal(await code(open(join(c[0], c[2], c[3]))), 'damaged', 'one missing');
  assert.equal(await code(open(join(c[0], c[1], c[2]))), 'cut', 'the end missing');
  assert.equal(await code(open(join(c[0], c[1], c[2], c[3], c[3]))), 'damaged', 'the last repeated');
  assert.equal(await code(open(sealed.subarray(0, sealed.length - 1))), 'cut', 'a byte short');
  assert.equal(await code(open(sealed.subarray(0, HEAD))), 'cut', 'no chunks at all');
  assert.equal(await code(open(sealed.subarray(0, 3))), 'cut', 'a header started');
  assert.equal(await code(open(Buffer.concat([sealed, Buffer.alloc(1)]))), 'damaged', 'added to');
});

test('a chunk that claims to be huge or tiny is refused without being waited for', async () => {
  const sealed = await seal(crypto.randomBytes(2 * CHUNK));
  for (const claim of [0, 15, CHUNK + 17, 0xffffffff]) {
    const b = Buffer.from(sealed);
    b.writeUInt32BE(claim, HEAD);
    assert.ok(await code(open(b)), String(claim));
  }
});

test('something that is not sealed is refused, unless the caller said a plain gzip file may pass', async () => {
  assert.equal(await code(open(Buffer.from('not a backup at all, not at all'))), 'format');
  assert.equal(await code(open(Buffer.from('nope'))), 'format');
  assert.equal(await code(open(Buffer.alloc(0))), 'format');
  const gz = require('node:zlib').gzipSync(Buffer.from('old'));
  assert.equal(await code(open(gz)), 'format');
  assert.deepEqual(await run(crypt.openStream({ allowPlain: true }), [gz.subarray(0, 3), gz.subarray(3)]), gz, 'handed on as it came');
  assert.equal(await code(run(crypt.openStream({ allowPlain: true }), [Buffer.from('not gzip either, no')])), 'format');
});
