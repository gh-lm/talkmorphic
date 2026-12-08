'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Store } = require('../lib/store');
const crypt = require('../lib/crypt');
const { Signal } = require('../studio/signal');
const { start } = require('../studio/serve');
const { portsFor } = require('./helpers/free-port');

const PORTS = portsFor(__filename, 1);

function get(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

const pathOf = (link) => { const u = new URL(link); return u.pathname + u.search; };

test('a room, its guests\' links and its blocks come back after a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-keep-'));
  const key = crypt.newKey();
  let s = await start({ dataDir: dir, port: PORTS[0], key });
  try {
    const room = s.studio.signal.room(s.code);
    const ann = s.studio.signal.inviteSeat(room, 'Ann Lee');
    const barred = s.studio.signal.makeSeat(room, 'Troll');
    s.studio.signal.barLink(room, barred.seat.tokenHash);
    s.studio.signal._handle(room, { seat: 'host', id: 'h', conn: { send() {} } }, { type: 'open' });

    const kept = s.store.get('studio-rooms', s.code);
    assert.ok(kept, 'the room is in the store');
    assert.equal(JSON.stringify(kept).includes(ann.token), false, 'no link is kept whole, only its fingerprint');
    const hostUrl = s.hostUrl;

    await s.close();
    s = await start({ dataDir: dir, port: PORTS[0], key, keepRoom: true });

    const annPage = await get(s.port, `/studio/r/${s.code}?t=${encodeURIComponent(ann.token)}`);
    assert.equal(annPage.status, 200);
    assert.match(annPage.body, /data-seat="guest"/, 'the guest\'s link opens the green room');
    const host = await get(s.port, pathOf(hostUrl));
    assert.match(host.body, /data-seat="host"/, 'the host link opens the room');
    const troll = await get(s.port, `/studio/r/${s.code}?t=${encodeURIComponent(barred.token)}`);
    assert.match(troll.body, /You cannot join this room/, 'a blocked person stays blocked');

    const back = s.studio.signal.room(s.code);
    assert.equal(back.seats.find((x) => x.name === 'Ann Lee').direct, true);
    assert.equal(back.peers.size, 0, 'nobody is connected after a restart');
    assert.equal(back.open, true, 'an open room is still open after a restart');
  } finally {
    await s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a room whose links have run out is removed from the store and not rebuilt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-keep-u-'));
  const store = new Store(dir, { key: crypt.newKey() });
  let now = 1_000_000_000_000;
  const clock = () => now;
  const a = new Signal({ keep: store, now: clock });
  const gone = a.createRoom({ accountId: 'a1', sessionId: 's1', guestTtlMs: 3600 * 1000 });
  const stays = a.createRoom({ accountId: 'a1', sessionId: 's1', holdUntil: now + 10 * 86400000 });
  a.blockRoom(a.room(stays.code));
  assert.equal(store.all('studio-rooms').length, 2);
  a.close();

  now += 2 * 86400000;
  const b = new Signal({ keep: store, now: clock });
  assert.equal(b.room(gone.code), null, 'past its last link, the room is gone');
  assert.equal(store.get('studio-rooms', gone.code), null, 'and so is its row');
  assert.ok(b.room(stays.code), 'a held room is rebuilt');
  assert.equal(b.room(stays.code).blocked, true, 'and stays blocked');
  assert.equal(b.checkToken(stays.guestToken, stays.code), null, 'its blocked guest link stays dead');
  assert.equal(b.checkToken(stays.hostToken, stays.code).seat, 'host');

  now += 20 * 86400000;
  b.sweep();
  assert.equal(b.room(stays.code), null);
  assert.equal(store.all('studio-rooms').length, 0, 'the sweep removes it at its expiry');
  b.close();
});
