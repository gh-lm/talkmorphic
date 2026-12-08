'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { start } = require('../server');
const host = require('../lib/host');
const limitsLib = require('../lib/limits');
const pace = require('../lib/pace');
const { portsFor } = require('./helpers/free-port');
const { PASSWORD } = require('./helpers/signed-in');

const PORTS = portsFor(__filename, 20);
const ORIGIN = 'https://name.example.com';
const SERVER = path.join(__dirname, '..', 'server.js');
const EMAIL = 'john@example.com';
const dirs = [];
let next = 0;

const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-hosted-')); dirs.push(d); return d; };
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const limits = () => limitsLib.fromEnv({ TALKMORPHIC_HOSTED: '1', TALKMORPHIC_ORIGIN: ORIGIN });
const cli = (dataDir, args, env = {}) => spawnSync(process.execPath, [SERVER, ...args], {
  env: { ...process.env, DATA_DIR: dataDir, TALKMORPHIC_HOSTED: '1', TALKMORPHIC_ORIGIN: ORIGIN, ...env }, encoding: 'utf8', timeout: 20000,
});
const linkOf = (out) => { assert.match(out.stdout, /^https:\/\/name\.example\.com\/setup\?t=[\w-]{40,}\n$/); return new URL(out.stdout.trim()); };

async function bench(dataDir = tmp()) {
  pace.reset();
  const app = await start({ dataDir, port: PORTS[next++], bind: '127.0.0.1', freeFloor: 0, limits: limits() });
  const base = `http://127.0.0.1:${app.port}`;
  const call = (p, { method = 'GET', form } = {}) => fetch(base + p, {
    method, redirect: 'manual', headers: method === 'POST' ? { origin: base, 'content-type': 'application/x-www-form-urlencoded' } : {},
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  return { app, call };
}

test('the first visitor cannot claim a hosted studio', async () => {
  const { app, call } = await bench();
  try {
    assert.equal((await call('/setup')).status, 410);
    assert.equal((await call('/setup?t=guess')).status, 410);
    const post = await call('/setup', { method: 'POST', form: { email: EMAIL, password: PASSWORD } });
    assert.equal(post.status, 410);
    assert.equal(host.owner(app.store), null);
  } finally { await app.close(); }
});

test('setup-link prints one address, and the link sets up the owner once', async () => {
  const dataDir = tmp();
  const url = linkOf(cli(dataDir, ['setup-link', EMAIL]));
  const { app, call } = await bench(dataDir);
  try {
    assert.equal(JSON.stringify(app.store.all('setup-link')).includes(url.searchParams.get('t')), false, 'only a hash is kept');
    const page = await (await call(`/setup?t=${url.searchParams.get('t')}`)).text();
    assert.match(page, /name="email"[^>]*value="john@example.com"[^>]*readonly/);
    const t = url.searchParams.get('t');
    const weak = await call('/setup', { method: 'POST', form: { t, email: 'other@example.com', password: 'password1234' } });
    assert.equal(weak.status, 422, 'a weak password leaves the link usable');
    const made = await call('/setup', { method: 'POST', form: { t, email: 'other@example.com', password: PASSWORD } });
    assert.equal(made.status, 303);
    assert.equal(host.owner(app.store).email, EMAIL, 'the email is the link\'s, not the form\'s');
    assert.equal(app.store.all('setup-link').length, 0);
    assert.equal(require('../lib/settings').read(app.store).origin, ORIGIN);
    assert.equal((await call(`/setup?t=${t}`)).status, 303, 'with an owner, setup goes home');
  } finally { await app.close(); }
});

test('a new link cancels the older one, and a link is good for a day', async () => {
  const dataDir = tmp();
  const first = linkOf(cli(dataDir, ['setup-link', EMAIL])).searchParams.get('t');
  const second = linkOf(cli(dataDir, ['setup-link', 'second@example.com'])).searchParams.get('t');
  const { app, call } = await bench(dataDir);
  try {
    assert.equal((await call(`/setup?t=${first}`)).status, 410);
    assert.equal((await call(`/setup?t=${second}`)).status, 200);
    const made = Date.now();
    assert.equal(host.setupLinkFor(app.store, second, made + 24 * 3600 * 1000 - 1000).email, 'second@example.com');
    assert.equal(host.setupLinkFor(app.store, second, made + 24 * 3600 * 1000 + 60000), null);
    assert.equal(host.setupLinkFor(app.store, 'x'.repeat(5000), made), null);
  } finally { await app.close(); }
});

test('setup-link refuses when there is an owner, a bad email, or no hosted mode', async () => {
  const dataDir = tmp();
  assert.equal(cli(dataDir, ['setup-link', 'john smith']).status, 1);
  assert.equal(cli(dataDir, ['setup-link']).status, 1);
  assert.equal(cli(dataDir, ['setup-link', EMAIL], { TALKMORPHIC_HOSTED: '' }).status, 1);
  const { app } = await bench(dataDir);
  host.claim(app.store, { email: EMAIL, password: PASSWORD });
  await app.close();
  const out = cli(dataDir, ['setup-link', 'other@example.com']);
  assert.equal(out.status, 1);
  assert.equal(out.stdout, '');
  assert.match(out.stderr, /already has a main host/);
});

test('hosted mode will not start without an address', () => {
  const out = cli(tmp(), [], { TALKMORPHIC_ORIGIN: '' });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /TALKMORPHIC_ORIGIN is required/);
  assert.equal(cli(tmp(), ['setup-link', EMAIL], { TALKMORPHIC_ORIGIN: '' }).status, 1);
});
