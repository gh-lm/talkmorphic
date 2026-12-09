'use strict';

const host = require('../lib/host');
const settingsLib = require('../lib/settings');
const pace = require('../lib/pace');
const { body: readBody } = require('../lib/body');
const pages = require('./pages');
const { say } = require('../lib/say');

const NO_ADDRESS = say.key('Set the studio address in Settings first.');

function page(k, res, errors = {}, status = 200) {
  const { store } = k;
  const owner = host.owner(store);
  const secret = (owner.totp || {}).next || host.newSecret(store);
  return k.send(res, status, pages.secondStep({ accent: k.accent(), secret, passkeys: settingsLib.passkeysOn(store) && Boolean(k.rp()), errors }));
}

function finish(k, req, res) {
  const codes = host.newRecoveryCodes(k.store);
  host.closeAll(k.store);
  return k.signInPage(req, res, 'full', pages.recoveryCodes({ accent: k.accent(), codes }));
}

async function secondStep(k, { passkeys }, req, res, p) {
  const { store } = k;
  if (!k.adding(req) || host.secondOn(store)) return k.go(res, '/');
  if (p === '/second-step' && req.method === 'GET') return page(k, res);
  if (req.method !== 'POST') return false;
  const party = k.rp();
  if (p === '/second-step/passkey/options') {
    if (k.slow(req)) return k.json(res, 429, { ok: false, error: say(pace.SLOW) });
    if (!party || !settingsLib.passkeysOn(store)) return k.json(res, 409, { ok: false, error: say(NO_ADDRESS) });
    return k.json(res, 200, { ok: true, options: passkeys.createOptions({ realm: host.REALM, user: host.USER, rp: party }) });
  }
  const f = await readBody(req, { limit: 32768 });
  if (k.slow(req)) return page(k, res, { code: say(pace.SLOW) }, 429);
  if (p === '/second-step/authenticator') {
    const out = host.swapSecret(store, f.get('code'));
    return out.problem ? page(k, res, { code: out.problem }, 422) : finish(k, req, res);
  }
  if (p === '/second-step/passkey' && settingsLib.passkeysOn(store)) {
    const out = party ? passkeys.add({ realm: host.REALM, user: host.USER, name: f.get('name'), rp: party, response: Object.fromEntries(f.fields) }) : { problem: NO_ADDRESS };
    return out.problem ? page(k, res, { passkey: out.problem }, 422) : finish(k, req, res);
  }
  return false;
}

module.exports = { secondStep, NO_ADDRESS };
