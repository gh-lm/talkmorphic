'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const nightly = require('../lib/nightly');
const backupLib = require('../lib/backup');
const { start } = require('../server');
const { portFor } = require('./helpers/free-port');
const { signedIn } = require('./helpers/signed-in');

const at = (day, time) => Date.parse(`2026-12-${day}T${time}:00Z`);

async function bench() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-nightly-'));
  const app = await start({ dataDir, port: portFor(__filename), bind: '127.0.0.1', freeFloor: 0 });
  return { app, dataDir, stop: async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

test('owed from 03:00 on the session clock, once a day; seven kept, newest first', async () => {
  const b = await bench();
  try {
    const { store, media } = b.app;
    assert.equal(nightly.due(b.dataDir, store, at('02', '02:59')), false, 'not before three');
    assert.equal(nightly.due(b.dataDir, store, at('02', '03:00')), true);
    await nightly.run(b.dataDir, store, media, at('02', '03:00'));
    assert.equal(nightly.due(b.dataDir, store, at('02', '23:00')), false, 'once a day');
    for (let d = 3; d <= 10; d++) await nightly.run(b.dataDir, store, media, at(String(d).padStart(2, '0'), '03:05'));
    const kept = nightly.list(b.dataDir);
    assert.equal(kept.length, nightly.KEEP);
    assert.equal(kept[0].name, 'nightly-2026-12-10_03-05-00.tmbk');
    assert.equal(kept[0].at, '2026-12-10T03:05:00.000Z');
    assert.equal(kept.at(-1).name, 'nightly-2026-12-04_03-05-00.tmbk', 'the oldest go');
    assert.ok(kept.every((x) => x.bytes > 0));
  } finally { await b.stop(); }
});

test('too little disk: the night is skipped, said in red on Settings, and tried again the next night', async () => {
  const b = await bench();
  try {
    const { store, media } = b.app;
    media.roomLeft = () => 0;
    media.freeFloor = 1;
    assert.deepEqual(await nightly.run(b.dataDir, store, media, at('02', '03:00')), { skipped: true });
    assert.equal(nightly.list(b.dataDir).length, 0);
    assert.equal(nightly.due(b.dataDir, store, at('02', '04:00')), false, 'not tried again the same night');
    assert.equal(nightly.due(b.dataDir, store, at('03', '03:00')), true);
    const c = signedIn(store);
    const page = await (await fetch(`http://127.0.0.1:${b.app.port}/settings`, { headers: { cookie: c } })).text();
    assert.match(page, /<p class="error">Skipped Wednesday 2 December 2026: disk full<\/p>/);
  } finally { await b.stop(); }
});

test('a kept backup downloads and restores from Settings, and no other name reaches the disk', async () => {
  const b = await bench();
  try {
    const { store, media } = b.app;
    await nightly.run(b.dataDir, store, media, at('02', '03:00'));
    const [one] = nightly.list(b.dataDir);
    const c = signedIn(store);
    const base = `http://127.0.0.1:${b.app.port}`;
    const page = await (await fetch(`${base}/settings`, { headers: { cookie: c } })).text();
    assert.match(page, new RegExp(`href="/settings/backups/${one.name.replace(/\./g, '\\.')}" download`));
    assert.match(page, /data-wipe[^>]*data-confirm="Wipe and Restore"|data-confirm="Wipe and Restore"[^>]*data-wipe/);
    const got = await fetch(`${base}/settings/backups/${one.name}`, { headers: { cookie: c } });
    assert.equal(got.status, 200);
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), fs.readFileSync(path.join(b.dataDir, 'backups', one.name)));
    const back = await fetch(`${base}/settings/backups/${one.name}/restore`, { method: 'POST', redirect: 'manual', headers: { cookie: c, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: '' });
    assert.equal(back.status, 303);
    for (const bad of ['..%2Fstore%2Fowner.json', 'nightly-x.tmbk', 'owner.json']) {
      assert.equal((await fetch(`${base}/settings/backups/${bad}`, { headers: { cookie: c } })).status, 404, bad);
    }
    assert.equal(nightly.fileOf(b.dataDir, '../store/owner.json'), null);
  } finally { await b.stop(); }
});

test('a nightly backup is sealed with the studio key, opens only with it, and leaves no plain or part file', async () => {
  const b = await bench();
  try {
    const { store, media } = b.app;
    require('../lib/session').save(store, { title: 'The Cheese Podcast' });
    await nightly.run(b.dataDir, store, media, at('02', '03:00'));
    assert.deepEqual(fs.readdirSync(path.join(b.dataDir, 'backups')), ['nightly-2026-12-02_03-00-00.tmbk']);
    const bytes = fs.readFileSync(path.join(b.dataDir, 'backups', 'nightly-2026-12-02_03-00-00.tmbk'));
    assert.ok(bytes.subarray(0, 6).equals(Buffer.from('TMBK2\n')));
    assert.equal(bytes.includes(Buffer.from('Cheese')), false, 'the title is not readable');
    assert.notEqual(bytes[6], 2, 'the studio key, not a passphrase');
    const other = crypto.randomBytes(32);
    await assert.rejects(backupLib.restore(store, media, Readable.from([bytes]), { seal: { key: other } }), (e) => e.status === 422 && e.message === 'Wrong key or damaged file');
    assert.equal((await backupLib.restore(store, media, Readable.from([bytes]), { seal: { key: store.key } })).recordings, 0);
  } finally { await b.stop(); }
});

test('a backup kept from before sealing is sealed at the next start, a stray part file goes, and it still restores', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-nightly-old-'));
  fs.mkdirSync(path.join(dataDir, 'backups'));
  const old = path.join(dataDir, 'backups', 'nightly-2026-12-01_03-00-00.tmbk');
  const archive = require('node:zlib').gzipSync(Buffer.from('TMBK1\n'));
  fs.writeFileSync(old, archive);
  fs.writeFileSync(`${old}.part`, 'half a plain file');
  const app = await start({ dataDir, port: portFor(__filename), bind: '127.0.0.1', freeFloor: 0 });
  try {
    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'backups')), ['nightly-2026-12-01_03-00-00.tmbk']);
    const sealed = fs.readFileSync(old);
    assert.ok(sealed.subarray(0, 6).equals(Buffer.from('TMBK2\n')));
    const opened = [];
    await require('node:stream/promises').pipeline(Readable.from([sealed]), require('../lib/crypt').openStream({ key: app.store.key }), new (require('node:stream').Writable)({ write(c, e, cb) { opened.push(c); cb(); } }));
    assert.deepEqual(Buffer.concat(opened), archive, 'the same archive inside');
    await nightly.sealKept(dataDir, app.store.key);
    assert.deepEqual(fs.readFileSync(old), sealed, 'a sealed file is left alone');
  } finally { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});
