'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');
const host = require('../lib/host');
const totp = require('../lib/totp');
const pace = require('../lib/pace');
const { portsFor } = require('./helpers/free-port');
const settingsLib = require('../lib/settings');
const { signedIn, PASSWORD } = require('./helpers/signed-in');
const { makePasskey } = require('./helpers/fake-passkey');

const PORTS = portsFor(__filename, 6);
const GUARD = /Password or code not valid/;
let next = 0;

async function bench() {
  pace.reset();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-guard-'));
  const app = await start({ dataDir, port: PORTS[next++], bind: '127.0.0.1', freeFloor: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  let cookie = signedIn(app.store);
  const post = async (p, form = {}) => {
    const res = await fetch(base + p, { method: 'POST', redirect: 'manual', headers: { cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, where: res.headers.get('location'), text: await res.text() };
  };
  return { app, base, post, stop: async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

function elsewhere(store) {
  const token = signedIn(store).split('=')[1];
  return () => Boolean(host.seen(store, token));
}

test('a passkey is added only with the password', async () => {
  const b = await bench();
  try {
    const none = await b.post('/account/passkeys', { name: 'Laptop' });
    assert.equal(none.status, 422);
    assert.match(none.text, GUARD);
    const wrong = await b.post('/account/passkeys', { name: 'Laptop', current: 'not the password at all' });
    assert.match(wrong.text, GUARD);
    const right = await b.post('/account/passkeys', { name: 'Laptop', current: PASSWORD });
    assert.doesNotMatch(right.text, GUARD, 'past the guard, the passkey itself is what fails');
  } finally { await b.stop(); }
});

test('adding a passkey signs every other browser out and keeps this one in', async () => {
  const b = await bench();
  try {
    settingsLib.write(b.app.store, { origin: b.base });
    const other = elsewhere(b.app.store);
    const options = JSON.parse((await b.post('/account/passkeys/options')).text).options;
    const added = await b.post('/account/passkeys', { name: 'Laptop', current: PASSWORD, ...makePasskey(options, b.base) });
    assert.equal(added.where, '/account#passkeys');
    assert.equal(b.app.store.all('passkeys').length, 2, 'beside the one the helper left');
    assert.equal(other(), false, 'the other browser is signed out');
    assert.equal((await b.post('/account/authenticator/new')).where, '/account#authenticator', 'this browser is still in');
  } finally { await b.stop(); }
});

test('the authenticator is turned on, replaced and off only with the password and the current code', async () => {
  const b = await bench();
  try {
    const { store } = b.app;
    let other = elsewhere(store);
    const next1 = host.newSecret(store);
    assert.match((await b.post('/account/authenticator', { code: totp.now(next1) })).text, GUARD, 'turning on needs the password');
    assert.equal(host.codeOn(store), false);
    assert.equal((await b.post('/account/authenticator', { code: totp.now(next1), current: PASSWORD })).where, '/account#authenticator');
    assert.equal(host.codeOn(store), true);
    assert.equal(other(), false, 'turning it on signs the other browser out');
    const first = host.owner(store).totp.secret;

    const fresh = host.newSecret(store);
    const swap = (extra) => b.post('/account/authenticator', { code: totp.now(fresh), ...extra });
    const reset = () => { const o = host.owner(store); store.put('owner', { ...o, totp: { ...o.totp, lastStep: 0 } }); };
    assert.match((await swap({})).text, GUARD, 'replacing with nothing but a session');
    assert.match((await swap({ current: PASSWORD })).text, GUARD, 'the password without the current code');
    assert.match((await swap({ oldCode: totp.now(first) })).text, GUARD, 'the current code without the password');
    assert.equal(host.owner(store).totp.secret, first);
    reset();
    other = elsewhere(store);
    assert.equal((await swap({ current: PASSWORD, oldCode: totp.now(first) })).where, '/account#authenticator');
    assert.equal(host.owner(store).totp.secret, fresh);
    assert.equal(other(), false, 'replacing it signs the other browser out');

    reset();
    assert.match((await b.post('/account/authenticator/off', { code: totp.now(fresh) })).text, GUARD, 'off needs the password');
    assert.equal(host.codeOn(store), true);
    reset();
    other = elsewhere(store);
    assert.equal((await b.post('/account/authenticator/off', { code: totp.now(fresh), current: PASSWORD })).where, '/account#authenticator');
    assert.equal(host.codeOn(store), false);
    assert.equal(other(), false, 'turning it off signs the other browser out');
  } finally { await b.stop(); }
});
