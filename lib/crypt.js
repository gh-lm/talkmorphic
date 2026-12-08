'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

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

module.exports = { loadKey, newKey, seal, open, isSealed };
