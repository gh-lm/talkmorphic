'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypt = require('../lib/crypt');
const { Store } = require('../lib/store');
const { Media } = require('../lib/media');
const sessionLib = require('../lib/session');
const demo = require('../lib/demo');
const { png } = require('./helpers/sounds');

const NOW = Date.UTC(2026, 11, 1, 10, 0, 0);

function bench() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-demo-'));
  const store = new Store(path.join(dir, 'store'), { key: crypt.newKey() });
  const media = new Media(store, path.join(dir, 'files'), { freeFloor: 0 });
  return { store, media };
}

test('a new studio gets the whole demo once', async () => {
  const { store, media } = bench();
  assert.equal(await demo.seed(store, media, { now: NOW }), true);
  const session = sessionLib.get(store);
  assert.equal(session.title, 'The Cheese Podcast');
  assert.equal(session.hostName, '', 'the host is not given the cartoon Tom\'s name: Tom is already in the room');
  const roles = media.all().map((m) => m.role).sort();
  assert.deepEqual(roles.filter(Boolean), ['ad', 'backdrop', 'intro', 'logo', 'sound', 'sound']);
  assert.ok(media.all().every((m) => m.demo && fs.existsSync(media.filePath(m))), 'every file kept and marked');
  const [rec] = store.all('recordings');
  assert.equal(rec.state, 'complete');
  assert.equal(rec.stoppedAt, new Date(NOW).toISOString());
  assert.ok(media.get(rec.mix.mediaId) && media.get(rec.video.mediaId) && rec.tracks.every((t) => media.get(t.mediaId)));
  assert.equal(session.logo, media.all().find((m) => m.role === 'logo').id);
  assert.equal(demo.shown(store), true);
  const count = media.all().length;
  assert.equal(await demo.seed(store, media, { now: NOW }), false, 'never twice');
  assert.equal(media.all().length, count);
});

test('a studio already in use gets no demo', async () => {
  const { store, media } = bench();
  await media.save({ accountId: sessionLib.OWNER, source: png(), name: 'mine.png', kind: 'image', role: 'backdrop', browser: true });
  assert.equal(await demo.seed(store, media, { now: NOW }), false);
  assert.equal(store.all('recordings').length, 0);
  assert.equal(demo.shown(store), false);
});

test('Delete Demo takes the demo away and leaves the host\'s own', async () => {
  const { store, media } = bench();
  await demo.seed(store, media, { now: NOW });
  const mine = await media.save({ accountId: sessionLib.OWNER, source: png(), name: 'mine.png', kind: 'image', role: 'backdrop', browser: true });
  sessionLib.save(store, { hostName: 'Greta' });
  const files = media.all().filter((m) => m.demo).map((m) => media.filePath(m));
  demo.clear(store, media);
  assert.deepEqual(media.all().map((m) => m.id), [mine.id]);
  assert.ok(files.every((f) => !fs.existsSync(f)), 'the demo files are gone from disk');
  assert.equal(store.all('recordings').length, 0);
  const session = sessionLib.get(store);
  assert.equal(session.title, '', 'the demo name goes');
  assert.equal(session.hostName, 'Greta', 'a name the host typed stays');
  assert.equal(session.logo, '');
  assert.equal(session.studio.ad, '');
  assert.equal(demo.shown(store), false);
  assert.equal(await demo.seed(store, media, { now: NOW }), false, 'and it does not come back');
});

test('Delete Demo also takes away the name an older demo left, but not one the host typed', async () => {
  for (const [title, left] of [['Cheese Talk', ''], ['Cheese Talk Live', 'Cheese Talk Live']]) {
    const { store, media } = bench();
    await demo.seed(store, media, { now: NOW });
    sessionLib.save(store, { title });
    demo.clear(store, media);
    assert.equal(sessionLib.get(store).title, left);
  }
});

test('a demo that cannot be laid out leaves nothing half done', async () => {
  const { store, media } = bench();
  const save = media.save.bind(media);
  let n = 0;
  media.save = async (o) => { if (++n === 4) throw new Error('disk full'); return save(o); };
  const said = console.error;
  console.error = () => {};
  try { assert.equal(await demo.seed(store, media, { now: NOW }), false); } finally { console.error = said; }
  assert.equal(media.all().length, 0);
  assert.equal(sessionLib.get(store).title, '');
  assert.equal(demo.shown(store), false);
});

test('Delete Demo also lets go of the demo backdrop when the look kept it', async () => {
  const { store, media } = bench();
  await demo.seed(store, media, { now: NOW });
  const backdrop = media.all().find((m) => m.role === 'backdrop');
  sessionLib.save(store, { studio: { ...sessionLib.get(store).studio, backdrop: { kind: 'picture', value: backdrop.id } } });
  demo.clear(store, media);
  assert.equal(sessionLib.get(store).studio.backdrop, undefined);
});

test('a demo that fails to lay out never stops the studio starting', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-demo-start-'));
  const real = demo.seed;
  demo.seed = () => Promise.reject(new Error('disk full'));
  const quiet = console.error;
  console.error = () => {};
  try {
    const s = await require('../server').start({ dataDir: dir, port: 0, bind: '127.0.0.1', withDemo: true });
    assert.ok(s.port > 0);
    await s.close();
  } finally { demo.seed = real; console.error = quiet; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a studio still showing an older demo gets the current one in its place, and keeps the host\'s own', async () => {
  const { store, media } = bench();
  await demo.seed(store, media, { now: NOW });
  const rec = store.all('recordings')[0];
  store.put('recordings', { ...rec, host: 'John Smith', guests: [{ name: 'Amy Clark', seat: 'guest' }], tracks: rec.tracks.map((t, i) => ({ ...t, name: ['John Smith', 'Amy Clark'][i] })), durationMs: 60000 });
  const own = await media.save({ accountId: sessionLib.OWNER, source: png(), name: 'Mine.png', kind: 'image', role: 'logo', browser: true });
  assert.equal(await demo.refresh(store, media, { now: NOW }), true);
  const recs = store.all('recordings');
  assert.equal(recs.length, 1);
  assert.equal(recs[0].host, 'Tom Curd');
  assert.deepEqual(recs[0].tracks.map((t) => t.name), ['Tom Curd', 'Wendy Rind']);
  assert.ok(media.get(own.id), 'the host\'s own file stays');
  assert.equal(demo.shown(store), true);
  assert.equal(await demo.refresh(store, media, { now: NOW }), false, 'the current demo is left alone');
});

test('a cleared demo is never brought back', async () => {
  const { store, media } = bench();
  await demo.seed(store, media, { now: NOW });
  demo.clear(store, media);
  assert.equal(await demo.refresh(store, media, { now: NOW }), false);
  assert.equal(store.all('recordings').length, 0);
});
