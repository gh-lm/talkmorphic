'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypt = require('./crypt');

const COLLECTIONS = [
  'owner',
  'setup-link',
  'sign-ins',
  'passkeys',
  'settings',
  'sessions',
  'media',
  'recordings',
  'studio-rooms',
  'live', 'live-chat', 'live-blocks',
];

class Store {
  constructor(dir, { key } = {}) {
    const k = Buffer.isBuffer(key) ? key : Buffer.from(String(key || '').trim(), 'base64');
    if (k.length !== 32) throw new Error('the store needs a 32-byte key');
    this.key = k;
    this.dir = dir;
    this.cache = new Map();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  read(file, name) {
    let raw = null;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
    if (!crypt.isSealed(raw)) throw new Error(`${name}.json is not sealed; refusing to read a plain file`);
    let value;
    try { value = JSON.parse(crypt.open(raw, this.key)); } catch (err) { throw new Error(`${name}.json is sealed and the key here does not open it (${err.message})`); }
    if (!Array.isArray(value)) throw new Error(`${name}.json is not a list`);
    return value;
  }

  file(name) {
    if (!COLLECTIONS.includes(name)) throw new Error(`no such collection: ${name}`);
    return path.join(this.dir, name + '.json');
  }

  all(name) {
    if (this.cache.has(name)) return this.cache.get(name);
    const value = this.read(this.file(name), name);
    this.cache.set(name, value);
    return value;
  }

  save(name, list) {
    const file = this.file(name);
    this.cache.set(name, list);
    fs.writeFileSync(file + '.tmp', crypt.seal(JSON.stringify(list), this.key), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  }

  get(name, id) {
    return this.all(name).find((r) => r.id === id) || null;
  }

  put(name, record) {
    if (!record || typeof record.id !== 'string' || !record.id) throw new Error(`${name}: a record needs an id`);
    const list = this.all(name);
    const at = list.findIndex((r) => r.id === record.id);
    if (at >= 0) list[at] = record; else list.push(record);
    this.save(name, list);
    return record;
  }

  remove(name, id) {
    const list = this.all(name);
    const kept = list.filter((r) => r.id !== id);
    if (kept.length === list.length) return false;
    this.save(name, kept);
    return true;
  }

  byAccount(name, accountId) {
    if (!accountId) return [];
    return this.all(name).filter((r) => r.accountId === accountId);
  }
}

module.exports = { Store, COLLECTIONS };
