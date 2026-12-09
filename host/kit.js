'use strict';

const host = require('../lib/host');
const pace = require('../lib/pace');
const settingsLib = require('../lib/settings');
const sessionLib = require('../lib/session');
const { rpFor } = require('../lib/passkeys');
const { clientOf } = require('../lib/client');
const demoLib = require('../lib/demo');
const { say } = require('../lib/say');

function kit({ store, dataDir = '', limits = {} }) {
  const secure = (req) => Boolean(req.socket.encrypted) || req.headers['x-forwarded-proto'] === 'https';
  const ownOrigin = (req) => `${secure(req) ? 'https' : 'http'}://${req.headers.host}`;
  const signInOf = (req) => host.seen(store, host.cookieOf(req));

  const send = (res, status, body, type = 'text/html; charset=utf-8', extra = {}) => {
    const buf = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(status, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store', ...extra });
    res.end(buf);
    return true;
  };
  const go = (res, where, extra = {}) => { res.writeHead(303, { Location: where, 'Cache-Control': 'no-store', ...extra }); res.end(); return true; };
  const json = (res, status, obj) => send(res, status, obj, 'application/json; charset=utf-8');
  const cookie = (req, token, maxAgeMs) => ({ 'Set-Cookie': host.cookie(token, { secure: secure(req), maxAgeMs }) });
  const begin = (req, kind) => {
    const old = host.cookieOf(req);
    if (old) host.close(store, old);
    return cookie(req, host.open(store, kind), kind === 'full' ? host.FULL_MS : host.HALF_MS);
  };

  return {
    dataDir, limits,
    store, send, go, json, ownOrigin,
    accent: () => sessionLib.get(store).accent,
    shell: () => ({ accent: sessionLib.get(store).accent, demo: demoLib.shown(store) }),
    signInOf,
    signedIn: (req) => { const s = signInOf(req); return Boolean(s && s.kind === 'full' && host.ready(store) && host.secondOn(store)); },
    adding: (req) => { const s = signInOf(req); return Boolean(s && s.kind === 'add' && host.ready(store)); },
    fromHere: (req) => {
      const o = req.headers.origin;
      if (o) return o === ownOrigin(req);
      return req.headers['sec-fetch-site'] ? req.headers['sec-fetch-site'] === 'same-origin' : true;
    },
    signInAs: (req, res, kind, where) => go(res, where, begin(req, kind)),
    signInPage: (req, res, kind, html) => send(res, 200, html, 'text/html; charset=utf-8', begin(req, kind)),
    signOut: (req) => cookie(req, '', 0),
    slow: (req) => pace.limited('sign-in', clientOf(req), { burst: 10, perHour: 30 }) || pace.limited('sign-in', 'all', { burst: 40, perHour: 200 }),
    rp: () => { const o = settingsLib.read(store).origin; return o ? rpFor(o) : null; },
    answer: (f, res, problem, where) => {
      if (f.get('live') === '1') return problem ? json(res, 422, { error: say(problem) }) : json(res, 200, { ok: true });
      return go(res, where);
    },
  };
}

module.exports = { kit };
