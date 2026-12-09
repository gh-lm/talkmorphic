'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start, announceSetup } = require('../server');
const limitsLib = require('../lib/limits');
const host = require('../lib/host');
const totp = require('../lib/totp');
const pace = require('../lib/pace');
const settingsLib = require('../lib/settings');
const { portsFor } = require('./helpers/free-port');
const { signedIn, addSecondStep, EMAIL, PASSWORD } = require('./helpers/signed-in');
const { makePasskey } = require('./helpers/fake-passkey');

const PORTS = portsFor(__filename, 20);
let next = 0;
const SECOND_STEP_PAGES = ['/room', '/recordings', '/going-live', '/settings', '/account'];
const CODE = /<code>([A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4})<\/code>/g;

async function bench() {
  pace.reset();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-second-'));
  const app = await start({ dataDir, port: PORTS[next++], bind: '127.0.0.1', freeFloor: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  let cookie = '';
  const call = async (p, { method = 'GET', form, origin = base } = {}) => {
    const h = { ...(cookie ? { cookie } : {}), ...(method === 'POST' && origin ? { origin } : {}) };
    let body;
    if (form) { body = new URLSearchParams(form).toString(); h['content-type'] = 'application/x-www-form-urlencoded'; }
    const res = await fetch(base + p, { method, headers: h, body, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    return { status: res.status, where: res.headers.get('location'), text: await res.text(), cookie: set };
  };
  const kind = () => (host.seen(app.store, cookie.split('=')[1]) || {}).kind || null;
  const via = async (link) => {
    const t = new URL(link).searchParams.get('t');
    return call('/setup', { method: 'POST', form: { t, email: EMAIL, password: PASSWORD } });
  };
  const setUp = async () => {
    const link = announceSetup(app.store, { limits: limitsLib.fromEnv({}), port: 1, log: () => {} });
    await via(link);
    const secret = (await call('/second-step')).text.match(/totp-secret">([A-Z2-7 ]+)</)[1].replace(/ /g, '');
    return { secret, done: await call('/second-step/authenticator', { method: 'POST', form: { code: totp.now(secret) } }) };
  };
  return {
    app, base, dataDir, call, kind, via, setUp,
    useCookie: (c) => { cookie = c; },
    stop: async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); },
  };
}

test('setup cannot finish and the studio cannot be used until a second step is added', async () => {
  const b = await bench();
  try {
    const made = await b.via(announceSetup(b.app.store, { limits: limitsLib.fromEnv({}), port: 1, log: () => {} }));
    assert.equal(made.where, '/second-step');
    assert.equal(b.kind(), 'add', 'past the password, but not signed in');
    for (const p of SECOND_STEP_PAGES) assert.equal((await b.call(p)).where, '/', p);
    for (const p of ['/room/open', '/settings/restore', '/account/sign-out-all']) assert.equal((await b.call(p, { method: 'POST' })).status, 401, p);
    assert.equal((await b.call('/')).where, '/second-step');
    const page = await b.call('/second-step');
    assert.equal(page.status, 200);
    assert.ok(page.text.indexOf('data-passkey="create"') < page.text.indexOf('/second-step/authenticator'), 'the passkey first, the authenticator as the other way');
    assert.equal(b.app.studio.signal.rooms.size, 0);
  } finally { await b.stop(); }
});

test('a password alone never gives a signed-in session', async () => {
  const b = await bench();
  try {
    const { store } = b.app;
    host.claim(store, { email: EMAIL, password: PASSWORD });

    const bare = await b.call('/sign-in', { method: 'POST', form: { email: EMAIL, password: PASSWORD } });
    assert.equal(bare.where, '/second-step');
    assert.equal(b.kind(), 'add');
    for (const p of SECOND_STEP_PAGES) assert.equal((await b.call(p)).where, '/', p);
    assert.equal((await b.call('/room/open', { method: 'POST' })).status, 401);

    b.useCookie(`${host.COOKIE}=${host.open(store, 'full')}`);
    for (const p of SECOND_STEP_PAGES) assert.equal((await b.call(p)).where, '/', `old session ${p}`);
    assert.equal((await b.call('/')).where, '/sign-in', 'back to the password');

    b.useCookie('');
    const sessions = store.all('sign-ins').length;
    addSecondStep(store);
    for (const form of [{ email: EMAIL, password: PASSWORD }, { email: EMAIL, password: PASSWORD, code: '' }, { email: EMAIL, password: PASSWORD, code: '123456' }, { email: EMAIL, password: PASSWORD, code: 'AAAA-AAAA-AAAA' }]) {
      const res = await b.call('/sign-in', { method: 'POST', form });
      assert.equal(res.status, 422);
      assert.equal(res.cookie, null, 'no session of any kind');
    }

    host.swapSecret(store, totp.now(host.newSecret(store)));
    store.save('passkeys', []);
    const res = await b.call('/sign-in', { method: 'POST', form: { email: EMAIL, password: PASSWORD } });
    assert.equal(res.status, 422);
    assert.equal(res.cookie, null);
    assert.equal(store.all('sign-ins').length, sessions, 'no session was made by any of them');
  } finally { await b.stop(); }
});

test('the authenticator added at the second step shows ten recovery codes once, kept only as hashes, and signs in', async () => {
  const b = await bench();
  try {
    const { secret, done } = await b.setUp();
    assert.equal(done.status, 200);
    assert.equal(b.kind(), 'full');
    const codes = [...done.text.matchAll(CODE)].map((m) => m[1]);
    assert.equal(codes.length, 10);
    assert.equal(new Set(codes).size, 10);
    assert.equal((await b.call('/room')).status, 200, 'now the studio opens');
    assert.equal((await b.call('/second-step')).where, '/', 'and the page to add one is closed');
    assert.equal(host.codeOn(b.app.store), true);
    assert.equal(host.recoveryLeft(b.app.store), 10);
    const row = JSON.stringify(host.owner(b.app.store));
    for (const c of codes) assert.equal(row.includes(c.replace(/-/g, '')), false, 'no code is kept as it was shown');
    assert.ok(host.owner(b.app.store).recovery.hashes.every((h) => /^[0-9a-f]{64}$/.test(h)));
    assert.doesNotMatch((await b.call('/account')).text, new RegExp(codes[0]), 'never shown again');
    assert.match((await b.call('/account')).text, /Codes left: 10/);

    b.useCookie('');
    const signIn = (code) => b.call('/sign-in', { method: 'POST', form: { email: EMAIL, password: PASSWORD, code } });
    assert.equal((await signIn(codes[0])).where, '/room');
    assert.equal((await signIn(codes[0])).status, 422, 'not twice');
    assert.equal((await signIn(codes[1].replace(/-/g, '').toLowerCase())).where, '/room', 'typed without dashes, in lower case');
    assert.equal(host.recoveryLeft(b.app.store), 8);
    assert.equal((await signIn('A'.repeat(5000))).status, 422, 'a long code is refused, not hashed');
    assert.equal((await signIn(codes[2].replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')))).status, 422, 'one letter off');
    assert.equal((await signIn(totp.now(secret, Date.now() + 30000))).where, '/room', 'the authenticator still works');
  } finally { await b.stop(); }
});

test('a passkey added at the second step does the same, and a wrong code or a hostile post does not', async () => {
  const b = await bench();
  try {
    await b.via(announceSetup(b.app.store, { limits: limitsLib.fromEnv({}), port: 1, log: () => {} }));
    const wrong = await b.call('/second-step/authenticator', { method: 'POST', form: { code: '000000' } });
    assert.equal(wrong.status, 422);
    assert.equal(b.kind(), 'add');
    assert.equal((await b.call('/second-step/passkey', { method: 'POST', form: { name: 'Laptop' } })).status, 422, 'no challenge, no passkey');
    assert.equal((await b.call('/second-step/passkey', { method: 'POST', form: { name: 'Laptop' }, origin: 'https://evil.example' })).status, 403);
    const options = JSON.parse((await b.call('/second-step/passkey/options', { method: 'POST' })).text).options;
    const done = await b.call('/second-step/passkey', { method: 'POST', form: { name: 'Laptop', ...makePasskey(options, b.base) } });
    assert.equal(done.status, 200);
    assert.equal([...done.text.matchAll(CODE)].length, 10);
    assert.equal(host.codeOn(b.app.store), false);
    assert.equal(b.kind(), 'full');
    assert.equal((await b.call('/room')).status, 200);
    settingsLib.write(b.app.store, { passkeys: false });
    assert.equal((await b.call('/room')).where, '/', 'with passkeys switched off, a passkey is no second step');
  } finally { await b.stop(); }
});

test('the second step cannot be reached or posted to by a full session or without a session', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    assert.equal((await b.call('/second-step')).where, '/');
    assert.equal((await b.call('/second-step/authenticator', { method: 'POST', form: { code: '123456' } })).where, '/');
    b.useCookie('');
    assert.equal((await b.call('/second-step')).where, '/');
    assert.equal((await b.call('/second-step/passkey/options', { method: 'POST' })).where, '/');
  } finally { await b.stop(); }
});

test('Account makes a new set of codes, shown once, and the old set stops working', async () => {
  const b = await bench();
  try {
    const first = [...(await b.setUp()).done.text.matchAll(CODE)].map((m) => m[1]);
    const none = await b.call('/account/recovery', { method: 'POST', form: {} });
    assert.equal(none.status, 422);
    assert.equal(host.recoveryLeft(b.app.store), 10);
    const codeField = (await b.call('/account')).text;
    assert.match(codeField, /name="oldCode"/, 'the authenticator\'s code is asked for too');
    assert.equal((await b.call('/account/recovery', { method: 'POST', form: { current: 'not the password at all', oldCode: totp.now(host.owner(b.app.store).totp.secret, Date.now() + 30000) } })).status, 422);
    const o = host.owner(b.app.store);
    b.app.store.put('owner', { ...o, totp: { ...o.totp, lastStep: 0 } });
    const made = await b.call('/account/recovery', { method: 'POST', form: { current: PASSWORD, oldCode: totp.now(o.totp.secret) } });
    assert.equal(made.status, 200);
    const second = [...made.text.matchAll(CODE)].map((m) => m[1]);
    assert.equal(second.length, 10);
    assert.equal(second.filter((c) => first.includes(c)).length, 0);
    assert.equal(host.recoveryLeft(b.app.store), 10);
    b.useCookie('');
    const signIn = (code) => b.call('/sign-in', { method: 'POST', form: { email: EMAIL, password: PASSWORD, code } });
    assert.equal((await signIn(first[0])).status, 422, 'the old set is void');
    assert.equal((await signIn(second[0])).where, '/room');
  } finally { await b.stop(); }
});

test('the authenticator goes off, and the last passkey goes, only while another second step remains', async () => {
  const b = await bench();
  try {
    const { store } = b.app;
    b.useCookie(signedIn(store));
    const key = store.all('passkeys')[0];
    const gone = () => b.call(`/account/passkeys/${key.id}/delete`, { method: 'POST' });
    host.swapSecret(store, totp.now(host.newSecret(store)));
    const secret = host.owner(store).totp.secret;
    const reset = () => { const o = host.owner(store); store.put('owner', { ...o, totp: { ...o.totp, lastStep: 0 } }); };

    assert.equal((await gone()).where, '/account#passkeys');
    assert.equal(store.all('passkeys').length, 0);
    reset();
    const off = await b.call('/account/authenticator/off', { method: 'POST', form: { current: PASSWORD, code: totp.now(secret) } });
    assert.equal(off.status, 422);
    assert.match(off.text, /Add another second step first\./);
    assert.equal(host.codeOn(store), true, 'still on');

    addSecondStep(store);
    assert.equal(host.turnOff(store).ok, true);
    assert.equal(host.codeOn(store), false);
    const last = await gone();
    assert.equal(last.status, 422);
    assert.match(last.text, /Add another second step first\./);
    assert.equal(store.all('passkeys').length, 1, 'the last passkey stays');

    const options = await b.call('/settings/options', { method: 'POST', form: { live: '1', relay: '1' } });
    assert.equal(options.status, 422);
    assert.match(options.text, /Add another second step first\./);
    assert.equal(settingsLib.passkeysOn(store), true);
  } finally { await b.stop(); }
});

test('the way back in leaves nothing to sign in with: a new second step is forced at the next sign-in', async () => {
  const b = await bench();
  try {
    await b.setUp();
    addSecondStep(b.app.store);
    assert.equal(host.secondOn(b.app.store), true);
    b.useCookie('');
    const link = host.writeLink(b.dataDir);
    assert.equal((await b.call(`/recover?t=${encodeURIComponent(link)}`)).where, '/recover');
    assert.equal(b.kind(), 'reset');
    assert.equal((await b.call('/room')).where, '/', 'the link itself opens nothing');
    const done = await b.call('/recover', { method: 'POST', form: { password: 'a brand new sentence for later' } });
    assert.equal(done.where, '/second-step');
    assert.equal(b.kind(), 'add');
    assert.equal(b.app.store.all('passkeys').length, 0);
    assert.equal(host.codeOn(b.app.store), false);
    assert.equal(host.recoveryLeft(b.app.store), 0);
    b.useCookie('');
    const again = await b.call('/sign-in', { method: 'POST', form: { email: EMAIL, password: 'a brand new sentence for later' } });
    assert.equal(again.where, '/second-step', 'the password alone leads only to the page to add one');
    assert.equal((await b.call('/room')).where, '/');
    const secret = (await b.call('/second-step')).text.match(/totp-secret">([A-Z2-7 ]+)</)[1].replace(/ /g, '');
    const added = await b.call('/second-step/authenticator', { method: 'POST', form: { code: totp.now(secret) } });
    assert.equal([...added.text.matchAll(CODE)].length, 10, 'new codes with the new second step');
    assert.equal((await b.call('/room')).status, 200);
  } finally { await b.stop(); }
});
