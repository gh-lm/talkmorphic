'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const crypto = require('node:crypto');
const { Store } = require('../lib/store');
const { Media } = require('../lib/media');
const limitsLib = require('../lib/limits');
const { start } = require('../server');
const pace = require('../lib/pace');
const { portsFor } = require('./helpers/free-port');
const { signedIn } = require('./helpers/signed-in');
const { wav } = require('./helpers/sounds');

const PORTS = portsFor(__filename, 20);
const dirs = [];

function site(capBytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-cap-'));
  dirs.push(dir);
  const store = new Store(path.join(dir, 'store'), { key: crypto.randomBytes(32) });
  return { dir, media: new Media(store, path.join(dir, 'files'), { freeFloor: 0, capBytes }) };
}
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const save = (media, source) => media.save({ accountId: 'a', source, name: 'take.wav', kind: 'audio', mime: 'audio/wav' });
const refused = (p) => assert.rejects(p, (e) => e.status === 507 && e.message === 'Storage full');
const filesOf = (s) => fs.readdirSync(path.join(s.dir, 'files'));

test('without a cap nothing changes', async () => {
  const s = site(Infinity);
  await save(s.media, wav(2000));
  assert.equal(s.media.capLeft(), Infinity);
});

test('a whole file that would pass the cap is refused before it starts', async () => {
  const one = wav(2000);
  const s = site(one.length * 2 - 1);
  await save(s.media, one);
  await refused(save(s.media, one));
  assert.equal(s.media.all().length, 1);
  assert.equal(filesOf(s).length, 1);
});

test('a full cap refuses everything', async () => {
  const one = wav(2000);
  const s = site(one.length);
  await save(s.media, one);
  await refused(save(s.media, wav(10)));
});

test('a stream is cut off at the cap and its partial file dropped', async () => {
  const s = site(5000);
  const source = new PassThrough();
  const done = save(s.media, source);
  const chunk = wav(2000);
  source.write(chunk);
  source.write(chunk);
  source.write(chunk);
  await refused(done);
  assert.equal(s.media.all().length, 0);
  assert.deepEqual(filesOf(s), []);
});

test('removing a file gives its room back', async () => {
  const one = wav(2000);
  const s = site(one.length);
  const m = await save(s.media, one);
  assert.equal(s.media.capLeft(), 0);
  s.media.remove(m.id);
  assert.equal(s.media.capLeft(), one.length);
});

test('the settings are whole numbers from 1 to 10000, and hosted needs an address', () => {
  const ok = limitsLib.fromEnv({ TALKMORPHIC_STORAGE_GB: '5', TALKMORPHIC_TRIAL_GB_PAID: '50' });
  assert.equal(ok.capBytes, 5e9);
  assert.equal(ok.trialPaidGb, 50);
  assert.equal(limitsLib.fromEnv({}).capBytes, Infinity);
  for (const bad of ['0', '-1', '1.5', '10001', 'abc', '1e3', '5 ', '99999999999']) {
    assert.throws(() => limitsLib.fromEnv({ TALKMORPHIC_STORAGE_GB: bad }), /whole number/, bad);
    assert.throws(() => limitsLib.fromEnv({ TALKMORPHIC_TRIAL_GB_PAID: bad }), /whole number/, bad);
  }
  assert.throws(() => limitsLib.fromEnv({ TALKMORPHIC_HOSTED: '1' }), /TALKMORPHIC_ORIGIN/);
  assert.throws(() => limitsLib.fromEnv({ TALKMORPHIC_HOSTED: '1', TALKMORPHIC_ORIGIN: 'javascript:1' }), /TALKMORPHIC_ORIGIN/);
  assert.throws(() => limitsLib.fromEnv({ TALKMORPHIC_HOSTED: 'yes' }), /must be 1/);
  assert.equal(limitsLib.fromEnv({ TALKMORPHIC_HOSTED: '1', TALKMORPHIC_ORIGIN: 'https://a.example.com/x' }).origin, 'https://a.example.com');
});

async function recordingsPage(limits, port) {
  pace.reset();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-cap-page-'));
  dirs.push(dataDir);
  const app = await start({ dataDir, port, bind: '127.0.0.1', freeFloor: 0, limits });
  try {
    const cookie = signedIn(app.store);
    await app.media.save({ accountId: 'a', source: wav(2000), name: 'x.wav', kind: 'audio', mime: 'audio/wav', role: 'sound' });
    const res = await fetch(`http://127.0.0.1:${app.port}/recordings`, { headers: { cookie } });
    return res.text();
  } finally { await app.close(); }
}

test('Recordings shows how much of the cap is used, and the trial words', async () => {
  const trial = await recordingsPage(limitsLib.fromEnv({ TALKMORPHIC_STORAGE_GB: '5', TALKMORPHIC_TRIAL_GB_PAID: '50' }), PORTS[0]);
  assert.match(trial, /\d+ KB of 5\.0 GB used/);
  assert.match(trial, />Trial 5 GB</);
  assert.match(trial, />Paid studios 50 GB</);
  const paid = await recordingsPage(limitsLib.fromEnv({ TALKMORPHIC_STORAGE_GB: '50' }), PORTS[1]);
  assert.match(paid, /of 50\.0 GB used/);
  assert.doesNotMatch(paid, /Trial|Paid studios/);
  const open = await recordingsPage(limitsLib.fromEnv({}), PORTS[2]);
  assert.doesNotMatch(open, /used</);
  assert.match(open, / free</);
});
