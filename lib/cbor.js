'use strict';

const MAX_DEPTH = 8;
const MAX_ITEMS = 256;

function need(buf, s, n) {
  if (s.at + n > buf.length) throw new Error('cbor: cut short');
}

function count(buf, s, info) {
  if (info < 24) return info;
  if (info === 24) { need(buf, s, 1); return buf[s.at++]; }
  if (info === 25) { need(buf, s, 2); const v = buf.readUInt16BE(s.at); s.at += 2; return v; }
  if (info === 26) { need(buf, s, 4); const v = buf.readUInt32BE(s.at); s.at += 4; return v; }
  if (info === 27) {
    need(buf, s, 8);
    const v = buf.readBigUInt64BE(s.at); s.at += 8;
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('cbor: number too big');
    return Number(v);
  }
  throw new Error('cbor: indefinite or reserved length');
}

function item(buf, s, depth) {
  if (depth > MAX_DEPTH) throw new Error('cbor: nested too deep');
  need(buf, s, 1);
  const head = buf[s.at++];
  const major = head >> 5;
  const info = head & 31;
  if (major === 7) {
    if (info === 20) return false;
    if (info === 21) return true;
    if (info === 22) return null;
    if (info === 23) return undefined;
    throw new Error('cbor: unsupported simple value');
  }
  const n = count(buf, s, info);
  if (major === 0) return n;
  if (major === 1) return -1 - n;
  if (major === 2 || major === 3) {
    need(buf, s, n);
    const bytes = Buffer.from(buf.subarray(s.at, s.at + n));
    s.at += n;
    return major === 2 ? bytes : bytes.toString('utf8');
  }
  if (major === 4) {
    if (n > MAX_ITEMS) throw new Error('cbor: list too long');
    const out = [];
    for (let i = 0; i < n; i++) out.push(item(buf, s, depth + 1));
    return out;
  }
  if (major === 5) {
    if (n > MAX_ITEMS) throw new Error('cbor: map too long');
    const out = new Map();
    for (let i = 0; i < n; i++) {
      const k = item(buf, s, depth + 1);
      if (typeof k !== 'number' && typeof k !== 'string') throw new Error('cbor: map key must be a number or text');
      if (out.has(k)) throw new Error('cbor: a key twice');
      out.set(k, item(buf, s, depth + 1));
    }
    return out;
  }
  return item(buf, s, depth + 1);
}

function decode(buf, at = 0) {
  if (!Buffer.isBuffer(buf)) throw new Error('cbor: not bytes');
  const s = { at };
  const value = item(buf, s, 0);
  return { value, end: s.at };
}

module.exports = { decode };
