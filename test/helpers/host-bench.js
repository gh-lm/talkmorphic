'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../../server');
const pace = require('../../lib/pace');
const { portsFor } = require('./free-port');

function benchFor(file) {
  const PORTS = portsFor(file, 20);
  let next = 0;
  return async function bench() {
    pace.reset();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-host-'));
    const app = await start({ dataDir, port: PORTS[next++], bind: '127.0.0.1', freeFloor: 0 });
    const base = `http://127.0.0.1:${app.port}`;
    let cookie = '';
    const call = async (p, { method = 'GET', form, body, origin = base, headers = {} } = {}) => {
      const h = { ...headers, ...(cookie ? { cookie } : {}), ...(method === 'POST' && origin ? { origin } : {}) };
      let sent = body;
      if (form) { sent = new URLSearchParams(form).toString(); h['content-type'] = 'application/x-www-form-urlencoded'; }
      const res = await fetch(base + p, { method, headers: h, body: sent, redirect: 'manual' });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
      return { status: res.status, where: res.headers.get('location'), text: await res.text(), headers: res.headers };
    };
    return {
      app, base, dataDir, call,
      useCookie: (c) => { cookie = c; },
      stop: async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); },
    };
  };
}

module.exports = { benchFor };
