'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { start } = require('../server');
const settingsLib = require('../lib/settings');
const { signedIn } = require('./helpers/signed-in');
const { portsFor } = require('./helpers/free-port');

const PORTS = portsFor(__filename, 2);
const TOM = fs.readFileSync(path.join(__dirname, '..', 'demo', 'cam-tom.webm'));

async function bench(port) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-studio-demo-'));
  const app = await start({ dataDir, port, bind: '127.0.0.1' });
  const base = `http://127.0.0.1:${app.port}`;
  settingsLib.write(app.store, { origin: base, demo: 'on' });
  return { app, base, cookie: signedIn(app.store), stop: async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

const configOf = async (res) => {
  const html = await res.text();
  return JSON.parse(/<script id="studio-config" type="application\/json">([^<]*)<\/script>/.exec(html)[1]);
};

test('the demo clips reach the signed-in host only, and only while the demo is on', async () => {
  const b = await bench(PORTS[0]);
  try {
    const clip = (headers = {}) => fetch(`${b.base}/studio/assets/cam-tom.webm`, { headers });
    assert.equal((await clip()).status, 404, 'nobody signed in');
    const whole = await clip({ cookie: b.cookie });
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('accept-ranges'), 'bytes');
    assert.ok(Buffer.from(await whole.arrayBuffer()).equals(TOM), 'the clip whole');
    const part = await clip({ cookie: b.cookie, range: 'bytes=10-19' });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 10-19/${TOM.length}`);
    assert.ok(Buffer.from(await part.arrayBuffer()).equals(TOM.subarray(10, 20)), 'the range asked for');
    const tail = await clip({ cookie: b.cookie, range: 'bytes=-5' });
    assert.ok(Buffer.from(await tail.arrayBuffer()).equals(TOM.subarray(-5)), 'the last bytes');
    assert.equal((await clip({ cookie: b.cookie, range: `bytes=${TOM.length}-` })).status, 416);
    assert.equal((await fetch(`${b.base}/studio/assets/cam-wendy.webm`, { headers: { cookie: b.cookie } })).status, 200);
    assert.equal((await fetch(`${b.base}/studio/assets/voice-tom.ogg`, { headers: { cookie: b.cookie } })).status, 404, 'nothing else in demo/');
    assert.equal((await fetch(`${b.base}/studio/assets/..%2Fdemo%2Fcam-tom.webm`, { headers: { cookie: b.cookie } })).status, 404);
    settingsLib.write(b.app.store, { demo: 'cleared' });
    assert.equal((await clip({ cookie: b.cookie })).status, 404, 'the demo cleared');
  } finally { await b.stop(); }
});

test('only the signed-in host\'s room page names the demo\'s people', async () => {
  const b = await bench(PORTS[1]);
  try {
    const made = b.app.studio.openRoom();
    const page = (t, cookie) => fetch(`${b.base}/studio/r/${made.code}?t=${t}`, { headers: cookie ? { cookie } : {}, redirect: 'manual' });
    const host = await configOf(await page(made.hostToken, b.cookie));
    assert.deepEqual(host.demo.map((d) => [d.id, d.name, d.tagline, d.src]), [
      ['demo-tom', 'Tom Curd', '', '/studio/assets/cam-tom.webm'],
      ['demo-wendy', 'Wendy Rind', 'Cheesemonger', '/studio/assets/cam-wendy.webm'],
    ]);
    assert.deepEqual((await configOf(await page(made.hostToken))).demo, [], 'a host link without the sign-in');
    assert.deepEqual((await configOf(await page(made.producerToken, b.cookie))).demo, [], 'the producer');
    const guest = await page(made.guestToken, b.cookie);
    const guestPage = guest.status === 302 ? await page(new URL(guest.headers.get('location'), b.base).searchParams.get('t'), b.cookie) : guest;
    assert.deepEqual((await configOf(guestPage)).demo, [], 'a guest');
    settingsLib.write(b.app.store, { demo: 'cleared' });
    assert.deepEqual((await configOf(await page(made.hostToken, b.cookie))).demo, [], 'the demo cleared');
  } finally { await b.stop(); }
});
