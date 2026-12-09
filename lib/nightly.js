'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const crypt = require('./crypt');
const backupLib = require('./backup');
const sessionLib = require('./session');
const zone = require('./zone');

const KEEP = 7;
const HOUR = 3;
const NAME = /^nightly-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.tmbk$/;
const ROW = 'nightly';

const dirOf = (dataDir) => path.join(dataDir, 'backups');

function list(dataDir, tz = 'UTC') {
  let names = [];
  try { names = fs.readdirSync(dirOf(dataDir)); } catch { return []; }
  return names.filter((n) => NAME.test(n)).map((name) => {
    const st = fs.lstatSync(path.join(dirOf(dataDir), name));
    return st.isFile() ? { name, bytes: st.size, at: zone.toUtc(`${name.slice(8, 18)}T${name.slice(19, 21)}:${name.slice(22, 24)}`, tz) || '' } : null;
  }).filter(Boolean).sort((a, b) => (a.name < b.name ? 1 : -1));
}

function fileOf(dataDir, name) {
  if (!NAME.test(String(name || ''))) return null;
  const file = path.join(dirOf(dataDir), name);
  try { return fs.lstatSync(file).isFile() ? file : null; } catch { return null; }
}

function due(dataDir, store, now) {
  const tz = sessionLib.get(store).timeZone;
  const stamp = zone.fileStamp(new Date(now).toISOString(), tz, true);
  if (Number(stamp.slice(11, 13)) < HOUR) return false;
  const day = stamp.slice(0, 10);
  const skipped = (store.get('settings', ROW) || {}).skippedDay;
  return skipped !== day && !list(dataDir).some((b) => b.name.slice(8, 18) === day);
}

async function run(dataDir, store, media, now) {
  const tz = sessionLib.get(store).timeZone;
  const stamp = zone.fileStamp(new Date(now).toISOString(), tz, true);
  const last = list(dataDir)[0];
  if (media.roomLeft() - (last ? last.bytes * 2 : 0) < media.freeFloor) {
    store.put('settings', { id: ROW, skippedDay: stamp.slice(0, 10) });
    return { skipped: true };
  }
  fs.mkdirSync(dirOf(dataDir), { recursive: true, mode: 0o700 });
  const file = path.join(dirOf(dataDir), `nightly-${stamp}.tmbk`);
  const part = `${file}.part`;
  try {
    await backupLib.write(store, media, fs.createWriteStream(part, { mode: 0o600 }), { seal: { key: store.key } });
    fs.renameSync(part, file);
  } catch (err) {
    fs.rmSync(part, { force: true });
    throw err;
  }
  store.remove('settings', ROW);
  for (const old of list(dataDir).slice(KEEP)) fs.rmSync(path.join(dirOf(dataDir), old.name), { force: true });
  return { file };
}

async function sealKept(dataDir, key) {
  const dir = dirOf(dataDir);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const name of names.filter((n) => n.endsWith('.part'))) fs.rmSync(path.join(dir, name), { force: true });
  for (const { name } of list(dataDir)) {
    const file = path.join(dir, name);
    const head = Buffer.alloc(2);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, head, 0, 2, 0); } finally { fs.closeSync(fd); }
    if (head[0] !== 0x1f || head[1] !== 0x8b) continue;
    const part = `${file}.part`;
    try {
      await pipeline(fs.createReadStream(file), await crypt.sealStream({ key }), fs.createWriteStream(part, { mode: 0o600 }));
      fs.renameSync(part, file);
    } catch (err) { fs.rmSync(part, { force: true }); throw err; }
  }
}

const skipped = (store) => (store.get('settings', ROW) || {}).skippedDay || '';

module.exports = { KEEP, list, fileOf, due, run, sealKept, skipped };
