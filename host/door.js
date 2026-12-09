'use strict';

const host = require('../lib/host');
const pace = require('../lib/pace');
const settingsLib = require('../lib/settings');
const { body: readBody } = require('../lib/body');
const pages = require('./pages');
const { secondStep } = require('./second-step');
const { say } = require('../lib/say');

const MISMATCH = say.key('Those details do not match.');
const NO_PASSKEYS = say.key('Set Studio Address first');

async function setup(k, req, res) {
  const { store } = k;
  if (host.owner(store)) return k.go(res, '/');
  const closed = () => k.send(res, 410, pages.setupClosed({ accent: k.accent() }));
  let t = new URL(req.url, 'http://x').searchParams.get('t') || '';
  let f = null;
  if (req.method !== 'GET') { f = await readBody(req, { limit: 8192 }); t = f.get('t') || ''; }
  const held = host.setupLinkFor(store, t);
  if (!held) return closed();
  const locked = Boolean(held.email);
  const email = locked ? held.email : f ? f.get('email') : '';
  if (!f) return k.send(res, 200, pages.setup({ accent: k.accent(), email, link: t, locked }));
  const out = host.claim(store, { email, password: f.get('password') });
  if (out.problem) return k.send(res, 422, pages.setup({ accent: k.accent(), email, link: t, locked, errors: { [out.field]: out.problem } }));
  host.dropSetupLink(store);
  settingsLib.write(store, { origin: k.limits.hosted ? k.limits.origin : k.ownOrigin(req) });
  return k.signInAs(req, res, 'add', '/second-step');
}

async function signIn(k, req, res) {
  const { store } = k;
  if (!host.owner(store)) return k.go(res, '/setup');
  const page = (extra = {}) => pages.signIn({ accent: k.accent(), code: host.secondOn(store), passkeys: settingsLib.passkeysOn(store), ...extra });
  if (req.method === 'GET') return k.send(res, 200, page());
  const f = await readBody(req, { limit: 8192 });
  const again = (error, status = 422) => k.send(res, status, page({ error, email: f.get('email') }));
  if (k.slow(req)) return again(pace.SLOW, 429);
  const nameOk = host.emailOk(store, f.get('email'));
  if (!host.passwordOk(store, f.get('password')) || !nameOk) return again(MISMATCH);
  if (!host.secondOn(store)) return k.signInAs(req, res, 'add', '/second-step');
  if (!host.secondOk(store, f.get('code'))) return again(MISMATCH);
  return k.signInAs(req, res, 'full', '/room');
}

async function passkey(k, passkeys, req, res, p) {
  const party = k.rp();
  if (p === '/sign-in/passkey/options') {
    if (k.slow(req)) return k.json(res, 429, { ok: false, error: say(pace.SLOW) });
    if (!party || !host.ready(k.store)) return k.json(res, 409, { ok: false, error: say(NO_PASSKEYS) });
    return k.json(res, 200, { ok: true, options: passkeys.getOptions({ realm: host.REALM, rp: party }) });
  }
  const f = await readBody(req, { limit: 32768 });
  if (!party || !host.ready(k.store)) return k.send(res, 409, pages.signIn({ accent: k.accent(), passkeyError: NO_PASSKEYS }));
  if (k.slow(req)) return k.send(res, 429, pages.signIn({ accent: k.accent(), passkeyError: pace.SLOW }));
  const out = passkeys.verify({ realm: host.REALM, rp: party, response: Object.fromEntries(f.fields) });
  if (out.problem) return k.send(res, 422, pages.signIn({ accent: k.accent(), passkeyError: out.problem }));
  return k.signInAs(req, res, 'full', '/room');
}

async function recover(k, dataDir, req, res) {
  const { store } = k;
  const t = new URL(req.url, 'http://x').searchParams.get('t');
  if (req.method === 'GET' && t) {
    if (!host.takeLink(dataDir, t)) return k.send(res, 410, pages.recover({ accent: k.accent(), expired: true }));
    return k.signInAs(req, res, 'reset', '/recover');
  }
  const s = k.signInOf(req);
  if (!s || s.kind !== 'reset') return k.go(res, '/');
  if (req.method === 'GET') return k.send(res, 200, pages.recover({ accent: k.accent() }));
  const f = await readBody(req, { limit: 8192 });
  const out = host.reset(store, { password: f.get('password') });
  if (out.problem) return k.send(res, 422, pages.recover({ accent: k.accent(), error: out.problem }));
  host.closeAll(store);
  return k.signInAs(req, res, 'add', '/second-step');
}

async function door(k, parts, req, res, p) {
  const { passkeys, dataDir } = parts;
  const { store } = k;
  if (p === '/' && req.method === 'GET') {
    if (!host.owner(store)) return k.go(res, '/setup');
    return k.go(res, k.signedIn(req) ? '/room' : k.adding(req) && !host.secondOn(store) ? '/second-step' : '/sign-in');
  }
  if (p === '/second-step' || p.startsWith('/second-step/')) return secondStep(k, parts, req, res, p);
  if (p === '/setup') return setup(k, req, res);
  if (p === '/sign-in') return signIn(k, req, res);
  if (settingsLib.passkeysOn(store) && (p === '/sign-in/passkey/options' || p === '/sign-in/passkey') && req.method === 'POST') return passkey(k, passkeys, req, res, p);
  if (p === '/sign-out' && req.method === 'POST') {
    const t = host.cookieOf(req);
    if (t) host.close(store, t);
    return k.go(res, '/sign-in', k.signOut(req));
  }
  if (p === '/recover') return recover(k, dataDir, req, res);
  return false;
}

module.exports = { door };
