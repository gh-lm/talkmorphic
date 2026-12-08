'use strict';
// The relay that comes in the box: coturn, a second container in the
// compose file, used while the Relay switch on Settings is on. It cannot
// read the studio's sealed settings, so the studio writes what it needs
// into data/turn/turnserver.conf on every start: a shared secret it made
// itself, the studio's own name and the public address. Browsers are
// handed short-lived passwords made from that secret, so no list of
// passwords is kept anywhere.

const { say } = require('./say');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const settingsLib = require('./settings');

const PORT = 3478;
const MIN_PORT = 49160;
const MAX_PORT = 49189;
const TTL_SECONDS = 12 * 3600;
const SECRET = /^[0-9a-f]{64}$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

// A relay that would pass a guest's traffic on to this server's own
// network, or the tailnet, is a way in for anybody with a room link.
const DENIED = ['0.0.0.0-0.255.255.255', '10.0.0.0-10.255.255.255', '100.64.0.0-100.127.255.255', '127.0.0.0-127.255.255.255',
  '169.254.0.0-169.254.255.255', '172.16.0.0-172.31.255.255', '192.168.0.0-192.168.255.255', '224.0.0.0-255.255.255.255',
  '::1', 'fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff'];

const ipNumber = (ip) => (IPV4.test(ip) ? ip.split('.').reduce((a, b) => a * 256 + Number(b), 0) : null);

const bundled = (store) => settingsLib.relayOn(store);

// An empty answer is "not set"; anything else must be a public IPv4 address.
function publicIpProblem(value) {
  const ip = String(value || '').trim();
  if (!ip) return '';
  const m = IPV4.exec(ip);
  if (!m || m.slice(1).some((n) => Number(n) > 255 || /^0\d/.test(n))) return say.key('Four numbers with dots between them, like 203.0.113.7.');
  const n = ipNumber(ip);
  if (DENIED.some((r) => { const [lo, hi] = r.split('-').map(ipNumber); return lo !== null && n >= lo && n <= hi; })) return say.key('Use a public IP address');
  return '';
}

function secretOf(store) {
  const s = settingsLib.read(store);
  if (SECRET.test(String(s.turnSecret || ''))) return s.turnSecret;
  const made = crypto.randomBytes(32).toString('hex');
  settingsLib.write(store, { turnSecret: made });
  return made;
}

// Browsers dial the public address when one is set (a studio behind a
// proxy or a home router), else the studio's own name.
const nameOf = (s) => { try { return new URL(s.origin).hostname; } catch { return ''; } };
const hostOf = (s) => (s.relayIp && !publicIpProblem(s.relayIp) ? s.relayIp : nameOf(s));

function writeConfig(dataDir, store) {
  const s = settingsLib.read(store);
  const dir = path.join(dataDir, 'turn');
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  const lines = [
    `realm=${nameOf(s) || 'talkmorphic'}`,
    'use-auth-secret',
    `static-auth-secret=${secretOf(store)}`,
    `listening-port=${PORT}`,
    `min-port=${MIN_PORT}`,
    `max-port=${MAX_PORT}`,
    'fingerprint',
    'log-file=stdout',
    'simple-log',
    'pidfile=/var/tmp/turnserver.pid',
    'no-multicast-peers',
    // Browsers relay UDP only; TCP relays and TLS listeners are more ways in.
    'no-tcp-relay',
    'no-tls',
    // No TLS is served; these stop the relay warning about missing files.
    'cert=/dev/null',
    'pkey=/dev/null',
    'listening-ip=0.0.0.0',
    'stale-nonce=600',
    'user-quota=12',
    'total-quota=120',
    ...DENIED.map((r) => `denied-peer-ip=${r}`),
    ...(s.relayIp && !publicIpProblem(s.relayIp) ? [`external-ip=${s.relayIp}`] : []),
    '',
  ];
  const file = path.join(dir, 'turnserver.conf');
  // Readable by the relay's own user in its own container; anybody who can
  // read this folder can already read the store key beside it.
  fs.writeFileSync(`${file}.tmp`, lines.join('\n'), { mode: 0o644 });
  fs.renameSync(`${file}.tmp`, file);
  return file;
}

// What a room is handed for the bundled relay, with a password good for
// TTL_SECONDS. Nothing until the studio knows its own address.
function servers(store, { now = Date.now } = {}) {
  const s = settingsLib.read(store);
  const host = hostOf(s);
  if (!host || !SECRET.test(String(s.turnSecret || ''))) return [];
  const username = `${Math.floor(now() / 1000) + TTL_SECONDS}:talkmorphic`;
  const credential = crypto.createHmac('sha1', s.turnSecret).update(username).digest('base64');
  return [
    { urls: [`stun:${host}:${PORT}`] },
    { urls: [`turn:${host}:${PORT}?transport=udp`, `turn:${host}:${PORT}?transport=tcp`], username, credential },
  ];
}

module.exports = { bundled, writeConfig, servers, publicIpProblem, PORT, TTL_SECONDS };
