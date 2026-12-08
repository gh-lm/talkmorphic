'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cryptLib = require('../lib/crypt');
const { Store } = require('../lib/store');
const settingsLib = require('../lib/settings');
const turn = require('../lib/turn');

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const ORIGIN = 'https://studio.example.com';

function bench() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-turn-'));
  return { dir, store: new Store(path.join(dir, 'store'), { key: cryptLib.newKey() }) };
}

test('the relay config holds one lasting secret, refuses private peers and names the public address only when set', () => {
  const { dir, store } = bench();
  settingsLib.write(store, { origin: ORIGIN });
  const file = turn.writeConfig(dir, store);
  const first = fs.readFileSync(file, 'utf8');
  const secret = settingsLib.read(store).turnSecret;
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.match(first, new RegExp(`^static-auth-secret=${secret}$`, 'm'));
  assert.match(first, /^realm=studio\.example\.com$/m);
  for (const r of ['10.0.0.0-10.255.255.255', '192.168.0.0-192.168.255.255', '100.64.0.0-100.127.255.255', '127.0.0.0-127.255.255.255']) {
    assert.ok(first.includes(`denied-peer-ip=${r}`), r);
  }
  assert.doesNotMatch(first, /external-ip/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o644, 'readable by the relay\'s own user');
  settingsLib.write(store, { relayIp: '203.0.113.7' });
  const again = fs.readFileSync(turn.writeConfig(dir, store), 'utf8');
  assert.match(again, /^external-ip=203\.0\.113\.7$/m);
  for (const line of ['no-tcp-relay', 'no-tls', 'cert=/dev/null', 'listening-ip=0.0.0.0']) assert.match(again, new RegExp(`^${line}$`, 'm'), line);
  for (const line of ['no-dtls', 'no-cli']) assert.doesNotMatch(again, new RegExp(`^${line}$`, 'm'), line);
  assert.equal(settingsLib.read(store).turnSecret, secret, 'the secret is kept, not remade');
});

test('a room is handed the relay with a password made from the secret, good for twelve hours', () => {
  const { dir, store } = bench();
  assert.deepEqual(turn.servers(store, { now: () => NOW }), [], 'nothing before the studio knows its address');
  settingsLib.write(store, { origin: ORIGIN });
  turn.writeConfig(dir, store);
  const [stun, relay] = turn.servers(store, { now: () => NOW });
  assert.deepEqual(stun.urls, ['stun:studio.example.com:3478']);
  assert.deepEqual(relay.urls, ['turn:studio.example.com:3478?transport=udp', 'turn:studio.example.com:3478?transport=tcp']);
  assert.equal(relay.username, `${NOW / 1000 + turn.TTL_SECONDS}:talkmorphic`);
  const want = crypto.createHmac('sha1', settingsLib.read(store).turnSecret).update(relay.username).digest('base64');
  assert.equal(relay.credential, want);
  settingsLib.write(store, { relayIp: '203.0.113.7' });
  assert.deepEqual(turn.servers(store, { now: () => NOW })[0].urls, ['stun:203.0.113.7:3478'], 'the public address when one is set');
});

test('a public address is four numbers or nothing', () => {
  assert.equal(turn.publicIpProblem(''), '');
  assert.equal(turn.publicIpProblem('203.0.113.7'), '');
  for (const bad of ['203.0.113', '256.1.1.1', 'relay.example.com', '1.2.3.4\nexternal-ip=9.9.9.9', '192.168.1.10', '10.0.0.1', '127.0.0.1', '0.0.0.0', '100.64.1.1', '203.0.113.07']) assert.notEqual(turn.publicIpProblem(bad), '', bad);
});

test('the relay is on until the Relay switch is turned off', () => {
  const { dir, store } = bench();
  assert.equal(turn.bundled(store), true);
  settingsLib.write(store, { relay: false });
  assert.equal(turn.bundled(store), false);
  settingsLib.write(store, { relay: true });
  assert.equal(turn.bundled(store), true);
  fs.rmSync(dir, { recursive: true, force: true });
});
