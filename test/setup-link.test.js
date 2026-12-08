'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start, announceSetup } = require('../server');
const host = require('../lib/host');
const limitsLib = require('../lib/limits');
const pace = require('../lib/pace');
const { portsFor } = require('./helpers/free-port');
const { PASSWORD } = require('./helpers/signed-in');

const PORTS = portsFor(__filename, 4);
const SELF = limitsLib.fromEnv({});
let next = 0;

async function bench(dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-setup-'))) {
  pace.reset();
  const app = await start({ dataDir, port: PORTS[next++], bind: '127.0.0.1', freeFloor: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  const call = (p, form) => fetch(base + p, form
    ? { method: 'POST', redirect: 'manual', headers: { origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() }
    : { redirect: 'manual' });
  return { app, base, call, dataDir, stop: async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

test('the link is logged once per start, hashed, and a new one cancels the old', async () => {
  const b = await bench();
  try {
    const lines = [];
    const first = announceSetup(b.app.store, { limits: SELF, port: b.app.port, log: (l) => lines.push(l) });
    assert.equal(lines.length, 1);
    assert.ok(lines[0].endsWith(first));
    assert.ok(first.startsWith(`http://localhost:${b.app.port}/setup?t=`));
    const t1 = new URL(first).searchParams.get('t');
    assert.equal(JSON.stringify(b.app.store.all('setup-link')).includes(t1), false, 'only a hash is kept');
    const t2 = new URL(announceSetup(b.app.store, { limits: SELF, port: 1, log: () => {} })).searchParams.get('t');
    assert.equal((await b.call(`/setup?t=${t1}`)).status, 410);
    assert.equal((await b.call(`/setup?t=${t2}`)).status, 200);
    const made = Date.now();
    assert.deepEqual(host.setupLinkFor(b.app.store, t2, made + 24 * 3600 * 1000 - 1000), { email: '' });
    assert.equal(host.setupLinkFor(b.app.store, t2, made + 24 * 3600 * 1000 + 60000), null, 'a day');
  } finally { await b.stop(); }
});

test('nobody gets in without the link, and the link works once with an email of their own', async () => {
  const b = await bench();
  try {
    const t = new URL(announceSetup(b.app.store, { limits: SELF, port: 1, log: () => {} })).searchParams.get('t');
    const page = await (await b.call('/setup')).text();
    assert.match(page, /Link Needed/);
    assert.equal((await b.call('/setup', { email: 'john@example.com', password: PASSWORD })).status, 410);
    assert.equal((await b.call('/setup', { t: 'guess', email: 'john@example.com', password: PASSWORD })).status, 410);
    assert.ok(!host.owner(b.app.store));
    assert.doesNotMatch(await (await b.call(`/setup?t=${t}`)).text(), /readonly/, 'no email is bound for a self-hosted link');
    const made = await b.call('/setup', { t, email: 'john@example.com', password: PASSWORD });
    assert.equal(made.headers.get('location'), '/room');
    assert.equal(host.owner(b.app.store).email, 'john@example.com');
    assert.equal(b.app.store.all('setup-link').length, 0, 'one use');
    assert.equal((await b.call('/setup', { t, email: 'other@example.com', password: PASSWORD })).headers.get('location'), '/');
  } finally { await b.stop(); }
});

test('no link is made once there is an owner, or for a hosted studio', async () => {
  const b = await bench();
  try {
    const hosted = limitsLib.fromEnv({ TALKMORPHIC_HOSTED: '1', TALKMORPHIC_ORIGIN: 'https://name.example.com' });
    assert.equal(announceSetup(b.app.store, { limits: hosted, port: 1, log: () => {} }), '');
    assert.equal(b.app.store.all('setup-link').length, 0);
    host.claim(b.app.store, { email: 'john@example.com', password: PASSWORD });
    assert.equal(announceSetup(b.app.store, { limits: SELF, port: 1, log: () => {} }), '');
  } finally { await b.stop(); }
});
