'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Transform } = require('node:stream');

const HEAD = 'tm1:';

const asKey = (raw) => {
  const bytes = Buffer.from(String(raw || '').trim(), 'base64');
  return bytes.length === 32 ? bytes : null;
};

function newKey() {
  return crypto.randomBytes(32).toString('base64');
}

function loadKey(dataDir, env = process.env) {
  if (env.TALKMORPHIC_KEY) {
    const k = asKey(env.TALKMORPHIC_KEY);
    if (!k) throw new Error('TALKMORPHIC_KEY is not 32 bytes of base64');
    return k;
  }
  const file = path.join(dataDir, 'key');
  let raw = null;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  if (raw !== null) {
    const k = asKey(raw);
    if (!k) throw new Error(`${file} is not a key; refusing to replace it`);
    return k;
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const made = newKey();
  fs.writeFileSync(file, made + '\n', { mode: 0o600, flag: 'wx' });
  return asKey(made);
}

function seal(text, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return HEAD + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

const isSealed = (text) => typeof text === 'string' && text.startsWith(HEAD);

function open(text, key) {
  if (!isSealed(text)) throw new Error('not a sealed file');
  const all = Buffer.from(text.slice(HEAD.length), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, all.subarray(0, 12));
  decipher.setAuthTag(all.subarray(12, 28));
  return Buffer.concat([decipher.update(all.subarray(28)), decipher.final()]).toString('utf8');
}


const MAGIC = Buffer.from('TMBK2\n');
const MODE = { key: 1, passphrase: 2 };
const SALT = 16;
const HEAD_LEN = MAGIC.length + 1 + SALT;
const CHUNK = 64 * 1024;
const TAG = 16;
const INFO = Buffer.from('talkmorphic backup');
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const PASSPHRASE_MAX = 200;

class Unsealed extends Error {
  constructor(code) { super(code); this.code = code; }
}

const asPassphrase = (p) => Buffer.from(String(p).normalize('NFC'));

async function fileKey(mode, salt, { key, passphrase }) {
  let master = key;
  if (mode === MODE.passphrase) {
    master = await new Promise((resolve, reject) => crypto.scrypt(asPassphrase(passphrase), salt, 32, SCRYPT, (err, k) => (err ? reject(err) : resolve(k))));
  }
  return Buffer.from(crypto.hkdfSync('sha256', master, salt, INFO, 32));
}

const nonce = (n) => { const b = Buffer.alloc(12); b.writeBigUInt64BE(BigInt(n), 4); return b; };
const flagged = (head, last) => Buffer.concat([head, Buffer.from([last ? 1 : 0])]);

async function sealStream({ key, passphrase }) {
  const mode = passphrase === undefined ? MODE.key : MODE.passphrase;
  const usable = mode === MODE.key ? Buffer.isBuffer(key) && key.length === 32 : typeof passphrase === 'string' && passphrase.length > 0 && passphrase.length <= PASSPHRASE_MAX;
  if (!usable) throw new Error('a backup is sealed with the store key or a passphrase');
  const head = Buffer.concat([MAGIC, Buffer.from([mode]), crypto.randomBytes(SALT)]);
  const k = await fileKey(mode, head.subarray(MAGIC.length + 1), { key, passphrase });
  let held = Buffer.alloc(0);
  let n = 0;
  const emit = (stream, plain, last) => {
    const c = crypto.createCipheriv('aes-256-gcm', k, nonce(n++));
    c.setAAD(flagged(head, last));
    const body = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    stream.push(len);
    stream.push(body);
  };
  const out = new Transform({
    transform(chunk, enc, cb) {
      held = held.length ? Buffer.concat([held, chunk]) : chunk;
      while (held.length > CHUNK) { emit(this, held.subarray(0, CHUNK), false); held = held.subarray(CHUNK); }
      cb();
    },
    flush(cb) { emit(this, held, true); cb(); },
  });
  out.push(head);
  return out;
}

function openStream({ key, passphrase, allowPlain = false }) {
  let buf = Buffer.alloc(0);
  let head = null;
  let k = null;
  let n = 0;
  let mode = 0;
  let plainThrough = false;
  let ended = false;
  const fail = (code) => new Unsealed(code);

  async function begin() {
    if (allowPlain && buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) { plainThrough = true; return; }
    if (buf.length < HEAD_LEN) return;
    if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw fail('format');
    mode = buf[MAGIC.length];
    if (mode !== MODE.key && mode !== MODE.passphrase) throw fail('format');
    if (mode === MODE.passphrase && (typeof passphrase !== 'string' || !passphrase)) throw fail('needs-passphrase');
    if (mode === MODE.key && !Buffer.isBuffer(key)) throw fail('needs-passphrase');
    head = Buffer.from(buf.subarray(0, HEAD_LEN));
    buf = buf.subarray(HEAD_LEN);
    k = await fileKey(mode, head.subarray(MAGIC.length + 1), { key, passphrase });
  }

  const first = () => (n > 0 ? 'damaged' : mode === MODE.passphrase ? 'wrong-passphrase' : 'wrong-key');

  function unseal(body) {
    for (const last of [false, true]) {
      try {
        const d = crypto.createDecipheriv('aes-256-gcm', k, nonce(n));
        d.setAAD(flagged(head, last));
        d.setAuthTag(body.subarray(body.length - TAG));
        const plain = Buffer.concat([d.update(body.subarray(0, body.length - TAG)), d.final()]);
        n++;
        return { plain, last };
      } catch { }
    }
    throw fail(first());
  }

  const chunks = (stream) => {
    while (buf.length >= 4) {
      const len = buf.readUInt32BE();
      if (len < TAG || len > CHUNK + TAG) throw fail(first());
      if (buf.length < 4 + len) return;
      if (ended) throw fail('damaged');
      const { plain, last } = unseal(buf.subarray(4, 4 + len));
      buf = buf.subarray(4 + len);
      ended = last;
      if (plain.length) stream.push(plain);
    }
  };

  return new Transform({
    async transform(chunk, enc, cb) {
      try {
        if (plainThrough) { this.push(chunk); return cb(); }
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        if (!head) await begin();
        if (plainThrough) { this.push(buf); buf = Buffer.alloc(0); return cb(); }
        if (head) chunks(this);
        return cb();
      } catch (err) { return cb(err instanceof Unsealed ? err : fail('damaged')); }
    },
    flush(cb) {
      if (plainThrough) return cb();
      if (!head) return cb(fail(buf.length && MAGIC.subarray(0, buf.length).equals(buf.subarray(0, MAGIC.length)) ? 'cut' : 'format'));
      return cb(ended && !buf.length ? null : fail(ended ? 'damaged' : 'cut'));
    },
  });
}

module.exports = { loadKey, newKey, seal, open, isSealed, sealStream, openStream, Unsealed, PASSPHRASE_MAX };
