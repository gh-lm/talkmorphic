'use strict';

const host = require('../lib/host');
const sessionLib = require('../lib/session');
const { listFor } = require('../lib/passkeys');
const settingsLib = require('../lib/settings');
const pace = require('../lib/pace');
const { body: readBody } = require('../lib/body');
const { NO_ADDRESS } = require('./second-step');
const pages = require('./pages');
const { say } = require('../lib/say');

const NOT_SURE = say.key('Password or code not valid');

const nextSecret = (store) => (host.owner(store).totp || {}).next || '';
const accountPage = (k, res, errors = {}, status = 200, codes = []) => k.send(res, status, pages.account({
  ...k.shell(), keys: listFor(k.store, host.REALM, host.ID), errors, nextSecret: nextSecret(k.store), codes, codesLeft: host.recoveryLeft(k.store),
  codeOn: host.codeOn(k.store), email: host.owner(k.store).email || '', passkeys: settingsLib.passkeysOn(k.store), session: sessionLib.get(k.store),
}));

function unsure(k, req, f, codeField) {
  if (k.slow(req)) return pace.SLOW;
  const { store } = k;
  return host.passwordOk(store, f.get('current')) && (!host.codeOn(store) || host.codeOk(store, f.get(codeField))) ? '' : NOT_SURE;
}

function fresh(k, req, res, where) {
  host.closeAll(k.store);
  return k.signInAs(req, res, 'full', where);
}

async function account(k, { passkeys }, req, res, p) {
  const { store } = k;
  if (p === '/account' && req.method === 'GET') return accountPage(k, res);
  if (req.method !== 'POST') return false;
  if (p.startsWith('/account/passkeys') && !settingsLib.passkeysOn(store)) return false;
  if (p === '/account/passkeys/options') {
    const party = k.rp();
    if (!party) return k.json(res, 409, { ok: false, error: say(NO_ADDRESS) });
    return k.json(res, 200, { ok: true, options: passkeys.createOptions({ realm: host.REALM, user: host.USER, rp: party }) });
  }
  const f = await readBody(req, { limit: 32768 });
  if (p === '/account/password') {
    if (k.slow(req) || !host.passwordOk(store, f.get('current'))) return accountPage(k, res, { current: say('Current password is wrong') }, 422);
    const out = host.setPassword(store, f.get('password'));
    if (out.problem) return accountPage(k, res, { password: out.problem }, 422);
    return fresh(k, req, res, '/account#password');
  }
  if (p === '/account/email') {
    const out = host.setEmail(store, f.get('email'));
    if (out.problem) return f.get('live') === '1' ? k.json(res, 422, { error: say(out.problem) }) : accountPage(k, res, { email: out.problem }, 422);
    return k.answer(f, res, null, '/account#email');
  }
  if (p === '/account/authenticator/new') { host.newSecret(store); return k.go(res, '/account#authenticator'); }
  if (p === '/account/authenticator/off') {
    const bad = unsure(k, req, f, 'code');
    if (bad) return accountPage(k, res, { off: bad }, 422);
    const off = host.turnOff(store);
    if (off.problem) return accountPage(k, res, { off: off.problem }, 422);
    return fresh(k, req, res, '/account#authenticator');
  }
  if (p === '/account/authenticator') {
    const bad = unsure(k, req, f, 'oldCode');
    if (bad) return accountPage(k, res, { code: bad }, 422);
    const out = host.swapSecret(store, f.get('code'));
    if (out.problem) return accountPage(k, res, { code: out.problem }, 422);
    return fresh(k, req, res, '/account#authenticator');
  }
  if (p === '/account/passkeys') {
    const bad = unsure(k, req, f, 'oldCode');
    if (bad) return accountPage(k, res, { passkey: bad }, 422);
    const party = k.rp();
    const out = party ? passkeys.add({ realm: host.REALM, user: host.USER, name: f.get('name'), rp: party, response: Object.fromEntries(f.fields) }) : { problem: NO_ADDRESS };
    if (out.problem) return accountPage(k, res, { passkey: out.problem }, 422);
    return fresh(k, req, res, '/account#passkeys');
  }
  const drop = /^\/account\/passkeys\/([\w-]+)\/delete$/.exec(p);
  if (drop) {
    const last = host.dropKeyProblem(store, drop[1]);
    if (last) return accountPage(k, res, { passkey: last }, 422);
    passkeys.remove(host.REALM, host.ID, drop[1]);
    return k.go(res, '/account#passkeys');
  }
  if (p === '/account/recovery') {
    const bad = unsure(k, req, f, 'oldCode');
    return bad ? accountPage(k, res, { codes: bad }, 422) : accountPage(k, res, {}, 200, host.newRecoveryCodes(store));
  }
  if (p === '/account/sign-out-all') { host.closeAll(store); return k.go(res, '/sign-in', k.signOut(req)); }
  return false;
}

module.exports = { account };
