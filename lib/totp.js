'use strict';

const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function newSecret() {
  const bytes = crypto.randomBytes(20);
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}

function base32ToBuffer(secret) {
  const clean = String(secret || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (const ch of clean) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function at(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(step / 0x100000000), 0);
  counter.writeUInt32BE(step >>> 0, 4);
  const digest = crypto.createHmac('sha1', base32ToBuffer(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const value = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(value % 1000000).padStart(6, '0');
}

function now(secret, when = Date.now()) {
  return at(secret, Math.floor(when / 30000));
}

function match(secret, code, when = Date.now()) {
  const given = String(code || '').replace(/\D/g, '');
  if (given.length !== 6) return null;
  const step = Math.floor(when / 30000);
  for (const s of [step - 1, step, step + 1]) {
    const want = at(secret, s);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(given))) return s;
  }
  return null;
}

function ok(secret, code, when = Date.now()) {
  return match(secret, code, when) !== null;
}

function otpauth(secret, name, issuer = 'Talkmorphic') {
  const label = encodeURIComponent(`${issuer}:${name}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

module.exports = { newSecret, at, now, ok, match, otpauth };
