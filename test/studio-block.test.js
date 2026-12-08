'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const ws = require('../studio/ws');
const { start: startStudio } = require('../studio/serve');
const { Signal } = require('../studio/signal');
const { png } = require('./helpers/sounds');
const start = (o) => startStudio(o);
const { portsFor } = require('./helpers/free-port');

const PORTS = portsFor(__filename, 7);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'studio-block-'));
const tok = (u) => new URL(u, 'http://x').searchParams.get('t');

async function join(s, token) {
  const conn = await ws.connect(`ws://127.0.0.1:${s.port}/studio/ws?code=${s.code}&t=${encodeURIComponent(token)}`);
  const inbox = [];
  const waiters = [];
  let closed = null;
  conn.on('message', (m) => {
    const msg = JSON.parse(m);
    inbox.push(msg);
    for (const w of waiters.splice(0)) if (w.type === msg.type) w.resolve(msg); else waiters.push(w);
  });
  conn.on('close', (c) => { closed = c || true; });
  const next = (type, ms = 2000) => {
    const have = inbox.find((m) => m.type === type && !m._seen);
    if (have) { have._seen = true; return Promise.resolve(have); }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no ${type} within ${ms}ms`)), ms);
      waiters.push({ type, resolve: (m) => { clearTimeout(t); m._seen = true; resolve(m); } });
    });
  };
  return { conn, inbox, next, send: (m) => conn.send(JSON.stringify(m)), closed: () => closed, close: () => conn.close() };
}

function get(port, p, cookie = '') {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: cookie ? { cookie } : {} }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    }).on('error', reject);
  });
}
const cookieFrom = (r) => String((r.headers['set-cookie'] || [])[0] || '').split(';')[0];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('blocking one person on the shared guest link leaves everybody else on it alone', async () => {
  const s = await start({ dataDir: tmp(), port: PORTS[0] });
  try {
    const host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    const shared = `/studio/r/${s.code}?t=${tok(s.guestUrl)}`;
    const a = await get(s.port, shared);
    const b = await get(s.port, shared);
    assert.equal(a.status, 302, 'the shared link hands each browser a seat');
    assert.notEqual(tok(a.headers.location), tok(b.headers.location), 'two people, two seats');
    const again = await get(s.port, shared, cookieFrom(a));
    assert.equal(tok(again.headers.location), tok(a.headers.location), 'the same browser is the same person');
    const ga = await join(s, tok(a.headers.location));
    const wa = await ga.next('welcome');
    const gb = await join(s, tok(b.headers.location));
    await gb.next('welcome');
    host.send({ type: 'block-person', peer: wa.peerId });
    await wait(200);
    assert.ok(ga.closed(), 'the blocked person is out');
    assert.equal(gb.closed(), null, 'the other one is still here');
    assert.ok(s.studio.signal.checkToken(tok(s.guestUrl), s.code), 'the shared link still works');
    assert.match((await get(s.port, a.headers.location)).body, /You cannot join this room/, 'a reload is refused');
    assert.match((await get(s.port, shared, cookieFrom(a))).body, /You cannot join this room/, 'and so is the shared link again');
    assert.equal((await get(s.port, shared)).status, 302, 'somebody new still gets in on it');
    assert.equal(host.inbox.filter((m) => m.type === 'seats').pop().seats.length, 0, 'the host\'s list of links is unchanged');
    const gc = await join(s, tok(s.guestUrl));
    const wc = await gc.next('welcome');
    const gd = await join(s, tok(s.guestUrl));
    await gd.next('welcome');
    host.send({ type: 'block-person', peer: wc.peerId });
    await wait(200);
    assert.ok(gc.closed());
    assert.equal(gd.closed(), null);
    host.close(); gb.close(); gd.close();
  } finally { await s.close(); }
});

test('a person blocked from a round table does not come back through its link', async () => {
  const s = await start({ dataDir: tmp(), port: PORTS[1] });
  try {
    const signal = s.studio.signal;
    const room = signal.room(s.code);
    const table = `/studio/j/${s.code}?t=${encodeURIComponent(signal.openLink(room, 3).token)}`;
    const first = await get(s.port, table);
    assert.equal(first.status, 302);
    const seatToken = tok(first.headers.location);
    signal.barLink(room, signal.seatOf(room, seatToken).tokenHash);
    const back = await get(s.port, table, cookieFrom(first));
    assert.match(back.body, /You cannot join this room/, 'the same browser on the round-table link is refused');
    assert.equal(room.openLink.used, 1, 'and uses up no place');
    assert.match((await get(s.port, first.headers.location)).body, /You cannot join this room/, 'a reload too');
    assert.equal((await get(s.port, table)).status, 302, 'somebody else still gets a place');
  } finally { await s.close(); }
});

test('a removed invitee or producer knocks to come back, and a removed moderator moderates no more', async () => {
  const s = await start({ dataDir: tmp(), port: PORTS[2] });
  try {
    const signal = s.studio.signal;
    const room = signal.room(s.code);
    const host = await join(s, tok(s.hostUrl));
    await host.next('welcome');

    const ann = signal.makeSeat(room, 'Ann', 86400000, { direct: true });
    let g = await join(s, ann.token);
    let w = await g.next('welcome');
    g.send({ type: 'ready', ready: true });
    await g.next('admitted');
    host.send({ type: 'moderate-allow', peer: w.peerId, allowed: true });
    await g.next('moderation');
    assert.equal(signal.mayModerate(ann.token, s.code), true);
    host.send({ type: 'remove', peer: w.peerId });
    await wait(200);
    assert.equal(signal.mayModerate(ann.token, s.code), false, 'removed, the chat is no longer theirs to moderate');
    g = await join(s, ann.token);
    w = await g.next('welcome');
    assert.equal(w.room.peers.find((p) => p.id === w.peerId).moderator, false);
    g.send({ type: 'ready', ready: true });
    await assert.rejects(g.next('admitted', 400), 'coming back is a knock');
    host.send({ type: 'admit', peer: w.peerId });
    await g.next('admitted');

    let p = await join(s, tok(s.producerUrl));
    let pw = await p.next('welcome');
    assert.equal(pw.room.peers.find((x) => x.id === pw.peerId).admitted, true);
    host.send({ type: 'remove', peer: pw.peerId });
    await wait(200);
    p = await join(s, tok(s.producerUrl));
    pw = await p.next('welcome');
    assert.equal(pw.room.peers.find((x) => x.id === pw.peerId).admitted, false, 'back at the door');
    p.send({ type: 'mark', t: 1, label: 'x' });
    assert.match((await p.next('error')).reason, /only the main host/, 'and directs nothing from it');
    p.send({ type: 'ready', ready: true });
    host.send({ type: 'admit', peer: pw.peerId });
    await p.next('admitted');
    p.close();
    p = await join(s, tok(s.producerUrl));
    pw = await p.next('welcome');
    assert.equal(pw.room.peers.find((x) => x.id === pw.peerId).admitted, true, 'once let in, a producer is a producer again');
    host.close(); g.close(); p.close();
  } finally { await s.close(); }
});

test('Remove and Block end the screen share of the person they reach, and the logo is read by the seats only, within a cap', async () => {
  const s = await start({ dataDir: tmp(), port: PORTS[3] });
  try {
    const signal = s.studio.signal;
    const room = signal.room(s.code);
    const host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    for (const how of ['remove', 'block-person']) {
      const seat = signal.makeSeat(room, how, 86400000, { direct: true });
      const g = await join(s, seat.token);
      const w = await g.next('welcome');
      g.send({ type: 'ready', ready: true });
      await g.next('admitted');
      host.send({ type: 'share-allow', peer: w.peerId, allowed: true });
      await wait(100);
      g.send({ type: 'share', on: true });
      await wait(100);
      assert.equal(room.share.sharing, w.peerId);
      host.send({ type: how, peer: w.peerId });
      await wait(200);
      assert.equal(room.share.sharing, null, `${how}: the room no longer says they are sharing`);
      assert.equal(room.share.allowed[w.peerId], undefined, `${how}: and their permission to share goes with them`);
      const told = host.inbox.filter((m) => m.type === 'share').pop();
      assert.equal(told.share.sharing, null, `${how}: the host is told`);
      g.close();
    }

    const logo = await s.media.save({ accountId: 'owner', source: png(), name: 'logo.png', kind: 'image' });
    room.logo = logo.id;
    const open = signal.openLink(room, 2);
    const guest = signal.makeSeat(room, 'Gus');
    const at = (t) => `/studio/rooms/${s.code}/picture/${logo.id}?t=${encodeURIComponent(t)}`;
    assert.equal((await get(s.port, at(guest.token))).status, 200, 'a guest draws the logo');
    assert.equal((await get(s.port, at(open.token))).status, 403, 'the open link\'s door token is no seat');
    s.store.put('media', { ...s.media.get(logo.id), bytes: 50 * 1024 * 1024 });
    assert.equal((await get(s.port, at(guest.token))).status, 404, 'a picture far past any backdrop is not handed back');
    host.close();
  } finally { await s.close(); }
});

test('a chat line goes on screen for the main host, and for a host only once the main host lets them', async () => {
  const s = await start({ dataDir: tmp(), port: PORTS[4] });
  try {
    const signal = s.studio.signal;
    const room = signal.room(s.code);
    const host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    const ann = signal.makeSeat(room, 'Ann', 86400000, { direct: true });
    const g = await join(s, ann.token);
    const w = await g.next('welcome');
    g.send({ type: 'ready', ready: true });
    await g.next('admitted');

    g.send({ type: 'chat-screen', line: { name: 'Ruth', text: 'Hello' } });
    await wait(200);
    assert.equal(room.chatShown, null, 'a host without leave puts nothing up');
    g.send({ type: 'chat-screen-allow', peer: w.peerId, allowed: true });
    await wait(200);
    assert.equal(room.screeners.size, 0, 'and cannot give it to themselves');

    host.send({ type: 'chat-screen', line: { name: 'Ruth', text: 'Hello from the sofa' } });
    assert.deepEqual((await g.next('chat-screen')).line, { name: 'Ruth', text: 'Hello from the sofa' });
    host.send({ type: 'chat-screen-allow', peer: w.peerId, allowed: true });
    let mine;
    do { mine = (await g.next('peer-update')).peer; } while (!(mine.id === w.peerId && mine.screener));
    g.send({ type: 'chat-screen', line: null });
    let up;
    do { up = await host.next('chat-screen'); } while (up.line);
    assert.equal(room.chatShown, null, 'the X takes it down');
    const back = await join(s, ann.token);
    const again = await back.next('welcome');
    assert.equal(again.room.peers.find((p) => p.id === again.peerId).screener, true, 'kept by the link, not the connection');
  } finally { await s.close(); }
});

test('the one room\'s group link takes its full number again each time the room is switched on', () => {
  const signal = new Signal({});
  const made = signal.createRoom({ accountId: 'a', sessionId: 's', sessionTitle: 'T', lasting: true });
  const room = signal.rooms.get(made.code);
  const { token } = signal.openLink(room, 2);
  signal.setShut(made.code, false);
  assert.ok(signal.claimOpenSeat(token, made.code).seat);
  assert.ok(signal.claimOpenSeat(token, made.code).seat);
  assert.equal(signal.claimOpenSeat(token, made.code).problem, 'full', 'two seats a session');
  signal.setShut(made.code, true);
  signal.setShut(made.code, false);
  assert.ok(signal.claimOpenSeat(token, made.code).seat, 'next session, the same link lets people in again');
});

test('resetting a person\'s link in the one room gives them a new one in the same place and stops the old', () => {
  const signal = new Signal({});
  const made = signal.createRoom({ accountId: 'a', sessionId: 's', sessionTitle: 'T', lasting: true });
  const room = signal.rooms.get(made.code);
  const ann = signal.inviteSeat(room, 'Ann');
  signal.inviteSeat(room, 'Bob');
  const fresh = signal.renewSeat(room, ann.seat.id);
  assert.notEqual(fresh.token, ann.token);
  assert.equal(signal.checkToken(ann.token, made.code), null, 'the old link is refused');
  assert.ok(signal.checkToken(fresh.token, made.code), 'the new one works');
  assert.deepEqual(room.seats.filter((x) => !x.withdrawn).map((x) => x.name), ['Ann', 'Bob'], 'Ann stays first');
  assert.equal(signal.renewSeat(room, ann.seat.id), null, 'a removed or replaced seat is not renewed');
});

test('a chat line on screen goes by itself after its time, and a mouse on it holds it', async () => {
  const s = await start({ dataDir: tmp(), port: PORTS[6] });
  try {
    const signal = s.studio.signal;
    const room = signal.room(s.code);
    let t = 5_000_000;
    signal.now = () => t;
    room.chatSeconds = 10;
    const host = await join(s, tok(s.hostUrl));
    const hw = await host.next('welcome');

    host.send({ type: 'chat-screen', line: { name: 'Ruth', text: 'Hello' } });
    assert.equal((await host.next('chat-screen')).left, 10000, 'the browser is told how long it has');
    host.send({ type: 'chat-screen-end' });
    await wait(200);
    assert.ok(room.chatShown, 'too early: the server\'s clock decides');

    host.send({ type: 'chat-screen-hold', on: true });
    assert.equal((await host.next('chat-screen')).left, 0, 'held while the mouse is on it');
    t += 60000;
    host.send({ type: 'chat-screen-end' });
    await wait(200);
    assert.ok(room.chatShown, 'a held line stays');

    host.send({ type: 'chat-screen-hold', on: false });
    assert.equal((await host.next('chat-screen')).left, 10000, 'leaving starts its time again');
    t += 10000;
    host.send({ type: 'chat-screen-end' });
    assert.equal((await host.next('chat-screen')).line, null, 'and then it goes');

    room.chatSeconds = 0;
    host.send({ type: 'chat-screen', line: { name: 'Ruth', text: 'Stay' } });
    assert.equal((await host.next('chat-screen')).left, 0, 'Until closed has no countdown');

    host.send({ type: 'look', layout: 'spotlight', speaker: hw.peerId });
    const lit = (await host.next('look')).look;
    assert.equal(lit.spotlight, null, 'nobody pinned');
    assert.equal(lit.speaker, hw.peerId);
    host.send({ type: 'look', speaker: 'somebody-else' });
    assert.equal((await host.next('look')).look.speaker, null);
  } finally { await s.close(); }
});
