'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const ws = require('../studio/ws');
const { start: startStudio } = require('../studio/serve');
const { chaptersFromMarkers, isComplete, GRACE_MS } = require('../studio/recording');
const { Signal } = require('../studio/signal');
const { portFor, portsFor } = require('./helpers/free-port');
const { wav, png } = require('./helpers/sounds');
const start = (o) => startStudio(o);
const readFileSync = (s, id) => fs.readFileSync(s.media.filePath(s.media.get(id)));
const PORTS = portsFor(__filename, 4);
let nextPort = 0;

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));

async function join(s, token) {
  const conn = await ws.connect(`ws://127.0.0.1:${s.port}/studio/ws?code=${s.code}&t=${token}`);
  const inbox = [];
  const waiters = [];
  conn.on('message', (m) => {
    const msg = JSON.parse(m);
    inbox.push(msg);
    for (const w of waiters.splice(0)) if (w.type === msg.type) w.resolve(msg); else waiters.push(w);
  });
  const next = (type, ms = 2000) => {
    const have = inbox.find((m) => m.type === type && !m._seen);
    if (have) { have._seen = true; return Promise.resolve(have); }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no ${type} within ${ms}ms`)), ms);
      waiters.push({ type, resolve: (m) => { clearTimeout(t); m._seen = true; resolve(m); } });
    });
  };
  const send = (m) => conn.send(JSON.stringify(m));
  const drain = (type) => { for (const m of inbox) if (m.type === type) m._seen = true; };
  return { conn, inbox, next, send, drain, close: () => conn.close() };
}

const ownSeat = (s) => s.studio.signal.shareSeat(new URL(s.guestUrl).searchParams.get('t'), s.code).token;

async function post(port, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'Content-Length': body.length, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
async function get(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks), headers: res.headers }));
    }).on('error', reject);
  });
}

test('rooms admit only valid tokens; a wrong or expired token is refused before the handshake', async () => {
  const s = await start({ dataDir: tmp(), port: PORTS[nextPort++] });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const host = await join(s, tok(s.hostUrl));
    const w = await host.next('welcome');
    assert.equal(w.seat, 'host');
    assert.equal(w.room.code, s.code);
    host.close();

    await assert.rejects(ws.connect(`ws://127.0.0.1:${s.port}/studio/ws?code=${s.code}&t=not-a-token`), /403/);
    const other = s.studio.signal.createRoom({ accountId: 'a', sessionId: 'x' });
    await assert.rejects(ws.connect(`ws://127.0.0.1:${s.port}/studio/ws?code=${s.code}&t=${other.guestToken}`), /403/);

    const dead = s.studio.signal.mintToken(s.code, 'guest', -1);
    await assert.rejects(ws.connect(`ws://127.0.0.1:${s.port}/studio/ws?code=${s.code}&t=${dead}`), /403/);
    assert.equal(s.studio.signal.checkToken(dead, s.code), null);

    const page = await get(s.port, `/studio/r/${s.code}?t=${dead}`);
    assert.equal(page.status, 200);
    assert.match(page.body.toString(), /Link Expired/);
  } finally { await s.close(); }
});

test('expiry is a clock, not a counter: a token dies when its time is up', () => {
  let now = 1_000_000;
  const sig = new Signal({ now: () => now });
  const room = sig.createRoom({ accountId: 'a', sessionId: 's', guestTtlMs: 1000 });
  assert.ok(sig.checkToken(room.guestToken, room.code));
  now += 999;
  assert.ok(sig.checkToken(room.guestToken, room.code));
  now += 1;
  assert.equal(sig.checkToken(room.guestToken, room.code), null);
  assert.equal(sig.checkToken(room.guestToken, room.code), null, 'gone for good');
  sig.close();
});

test('stop writes a complete record: session, guests, tracks, markers; tracks fill in as they upload', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: PORTS[nextPort++] });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const guestT = ownSeat(s);
    const host = await join(s, tok(s.hostUrl));
    const hw = await host.next('welcome');
    host.send({ type: 'name', name: 'John' });
    const guest = await join(s, guestT);
    const gw = await guest.next('welcome');
    guest.send({ type: 'name', name: 'Greta' });
    await host.next('peer');
    guest.send({ type: 'ready', ready: true });
    host.send({ type: 'admit', peer: gw.peerId });
    await guest.next('admitted');
    const producer = await join(s, tok(s.producerUrl));
    await producer.next('welcome');
    producer.send({ type: 'name', name: 'Pat' });

    guest.send({ type: 'record' });
    const err = await guest.next('error');
    assert.match(err.reason, /only the main host/);

    host.send({ type: 'record' });
    const rec = await guest.next('record');
    assert.ok(rec.at > 0);
    host.send({ type: 'mark', t: 1500, label: 'Cheese of the week' });
    producer.send({ type: 'mark', t: 61000, label: '' });
    producer.send({ type: 'control', peer: gw.peerId, muted: true, level: 0.8 });
    const ctl = await guest.next('control');
    assert.equal(ctl.peer, gw.peerId);
    assert.equal(ctl.muted, true);
    assert.equal(ctl.noise, true, 'Clean is on until somebody turns it off');
    producer.send({ type: 'control', peer: gw.peerId, noise: false });
    const clean = await guest.next('control');
    assert.equal(clean.noise, false);
    assert.equal(clean.muted, true, 'the mute is kept');
    assert.equal(clean.level, 0.8, 'and the level');
    producer.send({ type: 'control', peer: gw.peerId, cue: true });
    const cue = await guest.next('cue');
    assert.equal(cue.from, 'Pat');
    await host.next('marks');

    host.send({ type: 'stop' });
    const stop = await guest.next('stop');
    assert.ok(stop.recordingId, 'the stop names the record');

    const record = s.studio.store.get(stop.recordingId);
    assert.equal(record.accountId, 'owner');
    assert.equal(record.sessionId, 'main');
    assert.equal(record.sessionTitle, 'The Cheese Podcast');
    assert.equal(record.host, 'John');
    assert.deepEqual(record.guests.map((g) => g.name).sort(), ['Greta', 'Pat']);
    assert.equal(record.tracks.length, 2, 'host and guest; the producer has no microphone');
    assert.deepEqual(record.tracks.map((t) => t.seat).sort(), ['guest', 'host']);
    assert.equal(record.markers.length, 2);
    assert.deepEqual(record.chapters, [
      { startTime: 0, title: 'Start' },
      { startTime: 1.5, title: 'Cheese of the week' },
      { startTime: 61, title: 'Chapter 2' },
    ]);
    assert.equal(record.controls[gw.peerId].muted, true);
    assert.equal(record.state, 'stopped');
    assert.ok(record.tracks.every((t) => t.mediaId === null));

    const raw = fs.readFileSync(path.join(dir, 'store', 'recordings.json'));
    assert.ok(!raw.includes('Greta'), 'nothing readable on disk');

    const up1 = await post(s.port, `/studio/rooms/${s.code}/tracks?t=${guestT}`, Buffer.from('OggS-guest-bytes'), { 'Content-Type': 'audio/webm', 'x-studio-peer': gw.peerId, 'x-studio-offset-ms': '120' });
    assert.equal(up1.status, 200, up1.body.toString());
    assert.equal(JSON.parse(up1.body).complete, false);
    const bad = await post(s.port, `/studio/rooms/${s.code}/tracks?t=${tok(s.producerUrl)}`, Buffer.from('x'), { 'x-studio-peer': gw.peerId });
    assert.equal(bad.status, 403);
    const up2 = await post(s.port, `/studio/rooms/${s.code}/tracks?t=${tok(s.hostUrl)}`, Buffer.from('OggS-host-bytes'), { 'Content-Type': 'audio/webm', 'x-studio-peer': hw.peerId, 'x-studio-offset-ms': '0' });
    assert.equal(JSON.parse(up2.body).complete, true);
    const done = s.studio.store.get(stop.recordingId);
    assert.equal(done.state, 'complete');
    const gt = done.tracks.find((t) => t.peerId === gw.peerId);
    assert.equal(gt.offsetMs, 0, 'a file comes lined up from the browser, so it starts at 0:00');
    assert.equal(gt.bytes, 16);
    assert.match(gt.name || 'Greta', /Greta/);
    assert.equal(readFileSync(s, gt.mediaId).toString(), 'OggS-guest-bytes', 'kept on this disk as it came');

    const mix = await post(s.port, `/studio/rooms/${s.code}/mix?t=${tok(s.hostUrl)}`, Buffer.from('mixed-bytes'), { 'Content-Type': 'audio/webm', 'x-studio-duration-ms': '61000' });
    assert.equal(mix.status, 200, mix.body.toString());
    const mixed = s.studio.store.get(stop.recordingId);
    assert.equal(mixed.state, 'mixed');
    assert.equal(mixed.mix.mediaId, JSON.parse(mix.body).mediaId);
    assert.equal(mixed.mix.durationMs, 61000);
    const first = mixed.mix.mediaId;
    const again = await post(s.port, `/studio/rooms/${s.code}/mix?t=${tok(s.hostUrl)}`, Buffer.from('mixed-bytes-2'), { 'Content-Type': 'audio/webm' });
    assert.equal(again.status, 200);
    assert.equal(s.media.get(first), null, 'the first mix is gone');
    s.store.remove('recordings', stop.recordingId);
    const late = await post(s.port, `/studio/rooms/${s.code}/video?t=${tok(s.hostUrl)}&rec=${stop.recordingId}`, Buffer.from('late'), { 'Content-Type': 'video/webm' });
    assert.notEqual(late.status, 200);
    assert.equal(s.studio.store.get(stop.recordingId), null, 'still deleted');
    s.studio.store.save(mixed);
    guest.drain('marks');
    host.send({ type: 'relabel', i: 1, label: 'The tasting' });
    await guest.next('marks');
    assert.equal(s.studio.store.get(stop.recordingId).chapters[2].title, 'The tasting');

    host.close(); guest.close(); producer.close();
  } finally { await s.close(); }
});

test('a file that never comes stops holding the take up once the grace is over', () => {
  const stoppedAt = '2026-10-30T20:00:00.000Z';
  const rec = { stoppedAt, state: 'mixed', tracks: [{ mediaId: 'm1' }, { mediaId: null }] };
  const at = (ms) => Date.parse(stoppedAt) + ms;
  assert.equal(isComplete(rec, at(60 * 1000)), false, 'a minute after Stop it may still be on its way');
  assert.equal(isComplete(rec, at(GRACE_MS + 1000)), true, 'after the grace the take is ready without it');
  assert.equal(isComplete({ ...rec, state: 'live' }, at(GRACE_MS + 1000)), false, 'a take still running is never ready');
});

test('markers become chapters at the right timestamps', () => {
  assert.deepEqual(chaptersFromMarkers([]), [{ startTime: 0, title: 'Start' }]);
  assert.deepEqual(chaptersFromMarkers([{ t: 0, label: 'Intro' }, { t: 90500, label: 'News' }]), [
    { startTime: 0, title: 'Intro' }, { startTime: 90.5, title: 'News' },
  ]);
  const out = chaptersFromMarkers([
    { t: 3600000, label: '' }, { t: 12000, label: 'Two' }, { t: 12400, label: '' }, { t: -5, label: 'junk' }, { t: 5000, label: 'One' },
  ]);
  assert.deepEqual(out, [
    { startTime: 0, title: 'Start' },
    { startTime: 5, title: 'One' },
    { startTime: 12, title: 'Two' },
    { startTime: 3600, title: 'Chapter 3' },
  ]);
});

test('the page is served per seat with its config, and assets come from this directory', async () => {
  const s = await start({ dataDir: tmp(), port: PORTS[nextPort++] });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const h = (await get(s.port, `/studio/r/${s.code}?t=${tok(s.hostUrl)}`)).body.toString();
    assert.match(h, /id="start"/);
    assert.match(h, /"seat":"host"/);
    assert.match(h, /"links":\{"guest":"\/studio\/r\//);
    const own = await get(s.port, `/studio/r/${s.code}?t=${tok(s.guestUrl)}`);
    assert.equal(own.status, 302);
    const g = (await get(s.port, own.headers.location)).body.toString();
    assert.match(g, /id="ready"/);
    assert.doesNotMatch(g, /id="mark"/);
    const p = (await get(s.port, `/studio/r/${s.code}?t=${tok(s.producerUrl)}`)).body.toString();
    assert.match(p, /id="mark"/);
    assert.doesNotMatch(p, /id="stop"/);
    for (const [f, type] of [['studio.js', 'text/javascript'], ['style.css', 'text/css'], ['noise-worklet.js', 'text/javascript'], ['noise-worklet-license.txt', 'text/plain']]) {
      const r = await get(s.port, `/studio/assets/${f}`);
      assert.equal(r.status, 200, f);
      assert.match(r.headers['content-type'], new RegExp(type));
    }
    assert.doesNotMatch(h, /https?:\/\//);
    const made = await post(s.port, '/studio/rooms', Buffer.from(JSON.stringify({ sessionId: 'x', sessionTitle: 'T' })), { 'Content-Type': 'application/json' });
    assert.equal(made.status, 200);
    assert.match(JSON.parse(made.body).host, /^\/studio\/r\/[a-z0-9]{24}\?t=/);
  } finally { await s.close(); }
});

test('a room can be open with nobody recording: the host opens it, then records, and the two are told apart', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: PORTS[nextPort++] });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    const guest = await join(s, tok(s.guestUrl));
    const gw = await guest.next('welcome');
    assert.equal(gw.room.open, false, 'a new room is shut');
    assert.equal(gw.room.recording, false);
    host.send({ type: 'admit', peer: gw.peerId });
    await guest.next('admitted');
    guest.send({ type: 'open' });
    assert.match((await guest.next('error')).reason, /only the main host/);
    host.send({ type: 'open' });
    await guest.next('open');
    const later = await join(s, tok(s.producerUrl));
    const lw = await later.next('welcome');
    assert.equal(lw.room.open, true, 'somebody who arrives later is told the room is open');
    assert.equal(lw.room.recording, false, 'and that nothing is being recorded');
    host.send({ type: 'record' });
    assert.ok((await guest.next('record')).at > 0);
    const third = await join(s, tok(s.producerUrl));
    const tw = await third.next('welcome');
    assert.equal(tw.room.open, true);
    assert.equal(tw.room.recording, true);
    host.close(); guest.close(); later.close(); third.close();
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banners: a second line is the person\'s own, and the host chooses the colors', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: PORTS[nextPort++] });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    host.send({ type: 'name', name: 'John', tagline: 'Cheese, weekly' });
    const guest = await join(s, tok(s.guestUrl));
    const gw = await guest.next('welcome');
    assert.deepEqual(gw.room.banners, { mode: 'one', colour: '#1E2028' }, 'the dark gray until the host picks a color');
    await host.next('peer-update');
    guest.send({ type: 'name', name: 'Greta', tagline: 'A very long line that will not fit inside the thirty two' });
    let said = await host.next('peer-update');
    while (said.peer.name !== 'Greta') said = await host.next('peer-update');
    assert.equal(said.peer.tagline.length, 32, 'a second line is cut, not refused');
    guest.send({ type: 'my-colour', colour: '#4BAE4F' });
    assert.match((await guest.next('error')).reason, /host is choosing/);
    host.send({ type: 'banners', mode: 'each' });
    const dealt = await guest.next('banners');
    assert.equal(dealt.banners.mode, 'each');
    let mine = await guest.next('peer-update', 3000);
    while (mine.peer.id !== gw.peerId || !mine.peer.colour) mine = await guest.next('peer-update', 3000);
    assert.match(mine.peer.colour || '#', /^#[0-9A-Fa-f]{6}$/, 'everybody was dealt a color');
    host.send({ type: 'banners', mode: 'guests' });
    await guest.next('banners');
    guest.send({ type: 'my-colour', colour: '#4BAE4F' });
    let chose = await host.next('peer-update', 3000);
    while (chose.peer.id !== gw.peerId || chose.peer.colour !== '#4BAE4F') chose = await host.next('peer-update', 3000);
    assert.equal(chose.peer.colour, '#4BAE4F');
    host.close(); guest.close();
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('remove, block one person and lower a hand are the host\'s alone', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: PORTS[nextPort++] });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    const mineAt = (await get(s.port, `/studio/r/${s.code}?t=${tok(s.guestUrl)}`)).headers.location;
    const mine = tok(`http://x${mineAt}`);
    const guest = await join(s, mine);
    const gw = await guest.next('welcome');
    const producer = await join(s, tok(s.producerUrl));
    await producer.next('welcome');
    for (const type of ['remove', 'block-person', 'lower-hand']) {
      producer.send({ type, peer: gw.peerId });
      assert.match((await producer.next('error')).reason, /only the main host/);
      guest.send({ type, peer: gw.peerId });
      assert.match((await guest.next('error')).reason, /only the main host/);
    }
    const hw = host.inbox.find((m) => m.type === 'welcome');
    host.send({ type: 'block-person', peer: hw.peerId });
    host.send({ type: 'remove', peer: hw.peerId });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(s.studio.signal.room(s.code).peers.has(hw.peerId), true);
    host.send({ type: 'block-person', peer: gw.peerId });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(s.studio.signal.checkToken(mine, s.code), null);
    assert.equal(s.studio.signal.isBarred(mine, s.code), true);
    const page = await get(s.port, `/studio/r/${s.code}?t=${mine}`);
    assert.match(String(page.body), /You cannot join this room/);
    await assert.rejects(join(s, mine));
    host.close(); producer.close();
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('closing the room marks the take closed', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: PORTS[nextPort++] });
  try {
    const made = s.studio.signal.createRoom({ accountId: 'owner', sessionId: 'main', sessionTitle: 'Cheese' });
    const close = (code, t) => post(s.port, `/studio/rooms/${code}/close?t=${t}`, Buffer.alloc(0));
    assert.equal((await close(made.code, made.hostToken)).status, 409);
    const host = await join({ port: s.port, code: made.code }, made.hostToken);
    await host.next('welcome');
    host.send({ type: 'record' });
    await host.next('record');
    host.send({ type: 'stop' });
    await host.next('stop');
    assert.equal((await close(made.code, made.guestToken)).status, 403);
    const rec = s.studio.store.byRoom(made.code);
    rec.tracks[0].mediaId = 'm1';
    s.studio.store.save(rec);
    const out = await close(made.code, made.hostToken);
    assert.equal(out.status, 200, String(out.body));
    const said = JSON.parse(out.body);
    assert.equal(said.ready, true);
    assert.equal(said.state, 'complete', 'every file in: complete, the state that already meant ready');
    assert.equal(said.sessionTitle, 'Cheese');
    const after = s.studio.store.get(rec.id);
    assert.ok(after.closedAt);
    host.close();
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a sound or a clip is handed to the host alone, and only ever a sound or a clip', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: PORTS[nextPort++] });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const sting = await s.media.save({ accountId: 'owner', source: wav(200), name: 'sting.wav', kind: 'audio', role: 'sound' });
    const picture = await s.media.save({ accountId: 'owner', source: png(), name: 'logo.png', kind: 'image', role: 'backdrop' });
    const elses = await s.media.save({ accountId: 'somebody-else', source: wav(200), name: 'theirs.wav', kind: 'audio', role: 'sound' });
    const at = (id, t) => `http://127.0.0.1:${s.port}/studio/rooms/${s.code}/play/${id}?t=${t}`;
    const mine = await fetch(at(sting.id, tok(s.hostUrl)));
    assert.equal(mine.status, 200);
    assert.match(mine.headers.get('content-type'), /^audio\//);
    assert.equal(mine.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((await mine.arrayBuffer()).byteLength > 0);
    assert.equal((await fetch(at(sting.id, tok(s.guestUrl)))).status, 403);
    assert.equal((await fetch(at(sting.id, 'not-a-token'))).status, 403);
    assert.equal((await fetch(at(picture.id, tok(s.hostUrl)))).status, 404);
    assert.equal((await fetch(at(elses.id, tok(s.hostUrl)))).status, 404);
    assert.deepEqual(s.studio.media.playable('owner', 'audio').map((m) => m.id), [sting.id]);
    assert.deepEqual(s.studio.media.playable('owner', 'video'), []);
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the YouTube socket is the host\'s alone, and says why when it cannot start', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: 0 });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const at = (t) => `ws://127.0.0.1:${s.port}/studio/youtube?code=${s.code}&t=${t}`;
    await assert.rejects(ws.connect(at(tok(s.guestUrl))), 'a guest gets no socket');
    const conn = await ws.connect(at(tok(s.hostUrl)));
    const said = new Promise((resolve) => conn.on('message', (m) => resolve(JSON.parse(String(m)))));
    conn.send(JSON.stringify({ type: 'start', mime: 'video/webm;codecs=h264,opus' }));
    const m = await said;
    assert.equal(m.type, 'ended');
    assert.match(m.problem, /stream key/);
    conn.close();
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a guest who leaves and comes back: their pieces come back to them, and one file is their track', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: 0 });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const guestT = ownSeat(s);
    const host = await join(s, tok(s.hostUrl));
    const hw = await host.next('welcome');
    host.send({ type: 'record' });
    await host.next('record');
    const guest = await join(s, guestT);
    const gw = await guest.next('welcome');
    guest.send({ type: 'ready', ready: true });
    host.send({ type: 'admit', peer: gw.peerId });
    await guest.next('admitted');
    const at = (t) => `/studio/rooms/${s.code}/tracks?t=${t}`;
    const piece = await post(s.port, at(guestT), Buffer.from('raw piece'), { 'Content-Type': 'audio/webm', 'x-studio-peer': gw.peerId, 'x-studio-kind': 'piece', 'x-studio-offset-ms': '1000' });
    assert.equal(piece.status, 202);
    const early = await post(s.port, at(guestT), Buffer.from('file as they left'), { 'Content-Type': 'audio/ogg', 'x-studio-peer': gw.peerId, 'x-studio-kind': 'file' });
    assert.equal(early.status, 202);
    guest.close();
    const mine = await get(s.port, `/studio/rooms/${s.code}/my-pieces?t=${guestT}`);
    const list = JSON.parse(mine.body).pieces;
    assert.equal(list.length, 1);
    assert.equal(list[0].offsetMs, 1000);
    const bytes = await get(s.port, `/studio/rooms/${s.code}/my-pieces/${list[0].id}?t=${guestT}`);
    assert.equal(String(bytes.body), 'raw piece');
    assert.equal(JSON.parse((await get(s.port, `/studio/rooms/${s.code}/my-pieces?t=${tok(s.hostUrl)}`)).body).pieces.length, 0, 'the host sees none of the guest\'s');
    assert.equal((await get(s.port, `/studio/rooms/${s.code}/my-pieces/${list[0].id}?t=${tok(s.hostUrl)}`)).status, 404);
    const back = await join(s, guestT);
    const bw = await back.next('welcome');
    back.send({ type: 'ready', ready: true });
    host.send({ type: 'admit', peer: bw.peerId });
    await back.next('admitted');
    host.send({ type: 'stop' });
    const stop = await host.next('stop');
    const after = JSON.parse((await get(s.port, `/studio/rooms/${s.code}/my-pieces?t=${guestT}&rec=${stop.recordingId}`)).body).pieces;
    assert.equal(after.length, 1, 'the piece from before they left is still there after the stop');
    assert.equal(JSON.parse((await get(s.port, `/studio/rooms/${s.code}/my-pieces?t=${guestT}`)).body).pieces.length, 0, 'and it is not offered to the next take');
    let rec = s.studio.store.get(stop.recordingId);
    assert.equal(rec.tracks.length, 2, 'one track for the host and one for the guest, however often the guest came');
    const earlyId = rec.tracks.find((t) => t.seat === 'guest').mediaId;
    assert.ok(earlyId, 'what they sent as they left is their track until the whole file comes');
    const up = await post(s.port, at(guestT), Buffer.from('the whole file'), { 'Content-Type': 'audio/ogg', 'x-studio-peer': bw.peerId, 'x-studio-kind': 'file' });
    assert.equal(up.status, 200, String(up.body));
    await post(s.port, at(tok(s.hostUrl)), Buffer.from('host file'), { 'Content-Type': 'audio/ogg', 'x-studio-peer': hw.peerId, 'x-studio-kind': 'file' });
    rec = s.studio.store.get(stop.recordingId);
    const g = rec.tracks.find((t) => t.seat === 'guest');
    assert.equal(g.offsetMs, 0, 'it starts at the start');
    assert.equal(String(fs.readFileSync(s.media.filePath(s.media.get(g.mediaId)))), 'the whole file');
    assert.equal(s.media.get(earlyId), null, 'the early file is replaced, not left lying about');
    assert.equal(s.media.get(list[0].id), null, 'and the raw piece is gone once the file is in');
    assert.equal(rec.state, 'complete');
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the host\'s video in minute pieces: host only, handed back by stream, kept beside the video', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: 0 });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const host = await join(s, tok(s.hostUrl));
    const hw = await host.next('welcome');
    host.send({ type: 'record' });
    await host.next('record');
    const at = (t) => `/studio/rooms/${s.code}/tracks?t=${t}`;
    const piece = (t, bytes, seq, extra = {}) => post(s.port, at(t), Buffer.from(bytes), {
      'Content-Type': 'video/mp4', 'x-studio-peer': hw.peerId, 'x-studio-kind': 'piece', 'x-studio-lane': 'video',
      'x-studio-stream': 'first', 'x-studio-seq': String(seq), 'x-studio-from-ms': '20', 'x-studio-offset-ms': String((seq + 1) * 60000), ...extra,
    });
    assert.equal((await piece(tok(s.hostUrl), 'minute one', 0)).status, 202);
    assert.equal((await piece(tok(s.hostUrl), 'minute two', 1)).status, 202);
    assert.equal((await piece(tok(s.guestUrl), 'not the host', 0)).status, 403, 'a guest sends no video');
    const list = JSON.parse((await get(s.port, `/studio/rooms/${s.code}/my-pieces?t=${tok(s.hostUrl)}&lane=video`)).body).pieces;
    assert.deepEqual(list.map((x) => [x.stream, x.seq, x.fromMs, x.offsetMs, x.mime]), [['first', 0, 20, 60000, 'video/mp4'], ['first', 1, 20, 120000, 'video/mp4']]);
    assert.equal(JSON.parse((await get(s.port, `/studio/rooms/${s.code}/my-pieces?t=${tok(s.hostUrl)}`)).body).pieces.length, 0, 'apart from the voice');
    host.send({ type: 'stop' });
    const stop = await host.next('stop');
    const vid = `/studio/rooms/${s.code}/video?t=${tok(s.hostUrl)}&rec=${stop.recordingId}`;
    const part = await post(s.port, vid, Buffer.from('minute one'), { 'Content-Type': 'video/mp4', 'x-studio-part': 'earlier', 'x-studio-from-ms': '20', 'x-studio-to-ms': '60000' });
    assert.equal(part.status, 200, String(part.body));
    const whole = await post(s.port, vid, Buffer.from('after the reload'), { 'Content-Type': 'video/mp4', 'x-studio-duration-ms': '30000' });
    assert.equal(whole.status, 200, String(whole.body));
    const rec = s.studio.store.get(stop.recordingId);
    assert.equal(rec.videoParts.length, 1);
    assert.deepEqual([rec.videoParts[0].fromMs, rec.videoParts[0].toMs], [20, 60000]);
    assert.ok(s.media.get(rec.videoParts[0].mediaId), 'the earlier video is kept');
    assert.ok(s.media.get(rec.video.mediaId), 'and the video after it');
    assert.equal(s.media.get(list[1].id), null, 'the other minutes are gone once the video is in');
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a guest whose connection drops comes straight back in; a fresh open of the link still knocks', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: 0 });
  const tok = (u) => new URL(u).searchParams.get('t');
  const guestT = ownSeat(s);
  const joinBack = async (token) => {
    const real = s.code;
    const conn = await ws.connect(`ws://127.0.0.1:${s.port}/studio/ws?code=${real}&t=${token}&back=1`);
    const inbox = [];
    conn.on('message', (m) => inbox.push(JSON.parse(m)));
    for (let i = 0; i < 50 && !inbox.some((m) => m.type === 'welcome'); i++) await new Promise((r) => setTimeout(r, 20));
    return { conn, welcome: inbox.find((m) => m.type === 'welcome') };
  };
  try {
    const host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    const early = await joinBack(guestT);
    assert.equal(early.welcome.room.peers.find((p) => p.id === early.welcome.peerId).admitted, false, 'never let in, so still at the door');
    early.conn.close();
    const guest = await join(s, guestT);
    const gw = await guest.next('welcome');
    host.send({ type: 'admit', peer: gw.peerId });
    await guest.next('admitted');
    host.send({ type: 'record' });
    await host.next('record');
    guest.close();
    const back = await joinBack(guestT);
    const me = back.welcome.room.peers.find((p) => p.id === back.welcome.peerId);
    assert.equal(me.admitted, true, 'let in again without the host pressing anything');
    assert.equal(back.welcome.room.recording, true);
    for (let i = 0; i < 50 && !host.inbox.some((m) => m.type === 'peer' && m.peer.id === me.id); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(host.inbox.find((m) => m.type === 'peer' && m.peer.id === me.id).peer.admitted, true);
    back.conn.close();
    const fresh = await join(s, guestT);
    const fw = await fresh.next('welcome');
    assert.equal(fw.room.peers.find((p) => p.id === fw.peerId).admitted, false);
    host.send({ type: 'stop' });
    const stop = await host.next('stop');
    const late = await join(s, guestT);
    const lw = await late.next('welcome');
    assert.equal(lw.room.recording, false);
    assert.equal(lw.room.stoppedAt, stop.at);
    assert.equal(lw.room.recordingId, stop.recordingId);
    assert.equal(s.studio.store.get(stop.recordingId).tracks.filter((t) => t.seat === 'guest').length, 1);
    fresh.close(); late.close(); host.close();
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the signalling connection has a heartbeat, so a proxy cannot hang up a quiet room', async () => {
  const CLOSES_AFTER_MS = 100000;
  const page = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'studio.js'), 'utf8');
  const beat = /setInterval\(\s*\(\)\s*=>\s*\{[^}]*type:\s*'ping'[\s\S]{0,200}?\},\s*(\d+)\)/.exec(page);
  assert.ok(beat, 'the page sends a ping on a timer');
  const every = Number(beat[1]);
  assert.ok(every > 0 && every < CLOSES_AFTER_MS / 2,
    `a heartbeat every ${every}ms is not comfortably inside the ${CLOSES_AFTER_MS}ms a proxy allows`);

  const signal = new Signal({});
  const said = [];
  const peer = { id: 'p1', seat: 'guest', name: 'Phone', conn: { send: (m) => said.push(m) } };
  const room = { code: 'abc', peers: new Map([['p1', peer]]), markers: [], controls: {}, lastSeen: 0 };
  signal.rooms.set('abc', room);
  signal._handle(room, peer, { type: 'ping', sent: 1234, beat: true });
  assert.equal(said.length, 1, 'the server answers');
  assert.equal(said[0].type, 'pong');
  assert.equal(said[0].sent, 1234, 'and hands back what it was sent, so the clock sync still matches its own');
  assert.ok(room.lastSeen > 0, 'and the room counts as alive because somebody spoke');
});

test('the spotlight strip keeps a picture shape however few people are in it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'mixer.js'), 'utf8');
  const win = {};
  new Function('window', src)(win);
  const { boxesFor } = win.TalkmorphicMixer;
  const shape = (b) => b.w / b.h;
  for (const n of [2, 3, 4, 5, 6, 7]) {
    const boxes = boxesFor(n, 0);
    assert.equal(boxes.length, n);
    for (let i = 1; i < n; i++) {
      const s = shape(boxes[i]);
      assert.ok(Math.abs(s - 16 / 9) < 0.06,
        `with ${n} people the small tile is ${s.toFixed(2)} wide for its height, not 16:9`);
    }
    for (let i = 2; i < n; i++) {
      assert.ok(boxes[i].x >= boxes[i - 1].x + boxes[i - 1].w, 'the small ones do not overlap');
    }
    assert.ok(boxes[n - 1].x + boxes[n - 1].w <= 1280, 'and the row stays inside the frame');
  }
});

test('in columns a name strip is the size the grid gives it, not shrunk to the narrow column', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'mixer.js'), 'utf8');
  const win = {};
  new Function('window', src)(win);
  const { boxesFor, stripWidth } = win.TalkmorphicMixer;
  for (const n of [2, 3, 4]) {
    const grid = boxesFor(n, -1, 'grid')[0];
    const col = boxesFor(n, -1, 'columns')[0];
    assert.ok(col.w <= grid.w, 'a column is never wider than a grid tile');
    assert.equal(stripWidth('columns', n, col), stripWidth('grid', n, grid), `${n} people: same strip either way`);
  }
  const one = boxesFor(1, -1, 'columns')[0];
  assert.equal(stripWidth('columns', 1, one), one.w, 'one person fills the frame either way');
});

test('the room can be told to go quiet, and can be told to speak again', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'studio', 'pages.js'), 'utf8');
  assert.match(page, /ctl\('tips-toggle'/, 'the switch is a button in the bar, with the others');
  const css = fs.readFileSync(path.join(__dirname, '..', 'ui', 'css', 'style.css'), 'utf8');
  assert.match(css, /body\.studio-page\.no-tips \.info-btn \{ display: none/, 'the circled i goes with it');
  const tip = fs.readFileSync(path.join(__dirname, '..', 'ui', 'js', 'tip.js'), 'utf8');
  assert.match(tip, /no-tips/, 'and the bubble itself checks before it shows');
  const js = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'studio.js'), 'utf8');
  assert.match(js, /tips-toggle/, 'the button is wired');
  assert.match(js, /const KEY = 'talkmorphic\.studio\.tips'/, 'under a name of its own');
  assert.match(js, /localStorage\.setItem\(KEY/, 'and the choice is remembered on this machine');
  assert.match(js, /catch \{\s*(\/\*[^*]*\*\/\s*)?\}/, 'without the room failing to open where storage is refused');
});

test('every palette offers the color it started as', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'studio.js'), 'utf8');
  assert.match(js, /function swatchPalette\(box, label, pick, home\)/, 'the palette takes a home color');
  assert.match(js, /is-home/, 'and marks it as home rather than as another hue');
  for (const one of ['banner-swatches', 'title-swatches', 'backdrop-swatches']) {
    const call = new RegExp(`swatchPalette\\(\\$\\('${one}'\\)[\\s\\S]{0,220}?\\);`).exec(js);
    assert.ok(call, `${one} is built`);
    assert.match(call[0], /(HOME_(THEME|BACKDROP)|TITLE_COLOUR)\)/, `${one} is given somewhere to go back to`);
  }
});

test('spotlight and screen share are the same kind of control', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'studio.js'), 'utf8');
  const tools = /function buildTools\(([\s\S]*?)\n  \}/.exec(js);
  assert.ok(tools, 'the guest tools are built in one place');
  assert.doesNotMatch(tools[0], /type="checkbox" data-sharer/, 'screen share is no longer a switch');
  assert.match(tools[0], /<button type="button" class="btn-quiet pt-icon" \$\{attr\}/, 'the person buttons are built as buttons');
  assert.match(tools[0], /pb\('data-sharer'/, 'screen share is one of them');
  assert.match(tools[0], /pb\('data-spot'/, 'beside the spotlight button');
  const css = fs.readFileSync(path.join(__dirname, '..', 'ui', 'css', 'style.css'), 'utf8');
  assert.match(css, /\.studio-page \.person-tools \.btn-quiet\[data-spot\]\.on, \.studio-page \.person-tools \.btn-quiet\[data-sharer\]\.on \{[^}]*color: var\(--on-accent\)/, 'and both fill with the accent while on');
  assert.ok(css.indexOf('.person-tools .btn-quiet[data-spot].on') > 0);
});

test('a refresh in the middle of a session brings the camera back', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'studio.js'), 'utf8');
  assert.match(js, /const CAM_KEY = `talkmorphic\.studio\.cam\.\$\{cfg\.code\}`/, 'remembered per room');
  assert.match(js, /state\.camOn = camWish\(\);/, 'and read back on the way in, in one place');
  for (const at of [/\$\('cam-on'\)\.onchange = \(e\) => \{ state\.camOn = camWish\(e\.target\.checked\)/,
                    /\$\('cam-pick'\)\.onchange = \(e\) => \{ state\.camOn = camWish\(true\)/,
                    /state\.camOn = camWish\(!state\.camOn\);/]) {
    assert.match(js, at, 'this way of changing the camera is remembered too');
  }
  const ended = /state\.camTrack\.onended = [^\n]*/.exec(js);
  assert.ok(ended, 'a camera that ends is handled');
  assert.doesNotMatch(ended[0], /camWish/, 'and losing one does not count as asking for it to stay off');
});

test('the green room says why the join button is waiting, and starts with the camera on', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'studio', 'pages.js'), 'utf8');
  assert.match(page, /id="start-why"/, 'the reason has a line of its own');
  assert.ok(page.indexOf('id="start-why"') < page.indexOf('id="start-note"'),
    'above start-note, which carries other messages and must not be fought over');
  assert.match(page, /<input type="checkbox" id="cam-on" role="switch" aria-checked="true" checked>/, 'and the camera switch starts on');

  const js = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'studio.js'), 'utf8');
  const fn = /function updateStart\(\)[\s\S]*?\n  \}/.exec(js);
  assert.ok(fn, 'updateStart is the one place that decides');
  assert.match(fn[0], /Speak to turn on/, 'it says what to do');
  assert.match(fn[0], /btn\.disabled = !heard;/, 'it waits only on the microphone; the title is checked on press');
  assert.match(fn[0], /heard \? ''/, 'and takes it back once the button works');
  assert.match(js, /camOn: true,/, 'the camera is wanted by default');
  assert.match(js, /state\.camOn = camWish\(\);/, 'one place decides on the way in');
  assert.match(js, /localStorage\.getItem\(CAM_KEY\) !== 'off'/, 'and nothing remembered means on');
});

test('leaving the room puts you back in the green room, not on a blank page', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'studio.js'), 'utf8');
  const fn = /\$\('leave'\)\.onclick = \(\) => \{[\s\S]*?\n    \};/.exec(js);
  assert.ok(fn, 'the leave button is wired in one place');
  assert.match(fn[0], /leaveRoom\(/, 'and hands over to leaveRoom');
  const body = /\n  function leaveRoom\(words\) \{[\s\S]*?\n  \}\n/.exec(js);
  assert.ok(body, 'leaveRoom is where the leaving happens');
  const leave = body[0];
  assert.match(leave, /state\.left = true;/, 'and it says so, so the dropped socket is not reopened');
  assert.match(leave, /\$\('preflight'\)\.hidden = false;/, 'the green room comes back');
  assert.ok(!/\$\('preflight'\)\.hidden = true;/.test(leave), 'and is not hidden in the same breath');
  assert.match(leave, /\$\('live'\)\.hidden = true;/, 'the room goes');
  assert.match(leave, /openMic\(\)/, 'and the preview is alive again, or it looks like the same fault');
});

test('one link for anybody hands out a seat each, stops at its number, and nobody gets in past the door', async () => {
  const s = await start({ dataDir: tmp(), port: PORTS[nextPort++] });
  try {
    const tok = (u) => new URL(u, 'http://x').searchParams.get('t');
    const host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    host.send({ type: 'open-link', limit: 3 });
    const made = await host.next('open-link-made');
    assert.ok(made.token, 'the host is given the link');
    assert.deepEqual({ limit: made.openLink.limit, used: made.openLink.used, closed: made.openLink.closed },
      { limit: 3, used: 0, closed: false });
    const door = `/studio/j/${s.code}?t=${made.token}`;

    await assert.rejects(ws.connect(`ws://127.0.0.1:${s.port}/studio/ws?code=${s.code}&t=${made.token}`), /403/,
      'the link itself opens no socket');
    const asRoom = await get(s.port, `/studio/r/${s.code}?t=${made.token}`);
    assert.match(String(asRoom.body), /Link Expired/, 'and no room page');

    const seats = [];
    for (let i = 0; i < 3; i++) {
      const r = await get(s.port, door);
      assert.equal(r.status, 302, `person ${i + 1} is let through the door`);
      const personal = tok(r.headers.location);
      assert.ok(personal && personal !== made.token, 'with a seat of their own, not the shared link');
      seats.push(personal);
    }
    assert.equal(new Set(seats).size, 3, 'three different seats');

    const fourth = await get(s.port, door);
    assert.equal(fourth.status, 200);
    assert.match(String(fourth.body), /All 3 places are taken/, 'the fourth is told it is full');

    const first = await get(s.port, door);
    const cookieRound = await new Promise((resolve, reject) => {
      const r0 = seats[0];
      http.get({ host: '127.0.0.1', port: s.port, path: door, headers: { cookie: `cm_open_${s.code.replace(/[^A-Za-z0-9]/g, '')}=${encodeURIComponent(r0)}` } }, (res) => {
        res.resume(); res.on('end', () => resolve(res));
      }).on('error', reject);
    });
    assert.equal(cookieRound.statusCode, 302, 'a returning browser is sent straight to its seat');
    assert.equal(tok(cookieRound.headers.location), seats[0], 'the same seat it had');
    assert.match(String(first.body), /full/i, 'without a cookie it is still full');
    const broken = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: s.port, path: door, headers: { cookie: `cm_open_${s.code.replace(/[^A-Za-z0-9]/g, '')}=%` } }, (res) => {
        res.resume(); res.on('end', () => resolve(res));
      }).on('error', reject);
    });
    assert.equal(broken.statusCode, 200, 'a broken cookie is no cookie, not an error');

    const guest = await join(s, seats[1]);
    const gw = await guest.next('welcome');
    assert.equal(gw.seat, 'guest', 'they come in as a guest');
    const me = gw.room.peers.find((p) => p.id === gw.peerId);
    assert.equal(me.admitted, false, 'and wait at the door until the host lets them in');
    guest.close();

    host.drain('open-link');
    host.send({ type: 'open-link-close' });
    const closed = await host.next('open-link');
    assert.equal(closed.openLink.closed, true);
    const after = await get(s.port, door);
    assert.match(String(after.body), /closed/i, 'the link is closed');
    const stillIn = await join(s, seats[2]);
    assert.equal((await stillIn.next('welcome')).seat, 'guest', 'but a seat already given still works');
    stillIn.close();

    host.send({ type: 'open-link', limit: 2 });
    const again = await host.next('open-link-made');
    host.send({ type: 'block' });
    await host.next('blocked');
    const blocked = await get(s.port, `/studio/j/${s.code}?t=${again.token}`);
    assert.match(String(blocked.body), /closed/i, 'blocking the session closes the link for anybody');
    host.close();
  } finally { await s.close(); }
});

test('the room holds ten voices, and the page is told so from the one place it is set', () => {
  const { MAX_PEERS } = require('../studio/signal');
  assert.equal(MAX_PEERS - 1, 10, 'the host and ten more');
  const pages = require('../studio/pages');
  const html = pages.recordPage({ basePath: '/record', code: 'abc', token: 't', seat: 'host', name: 'Host', sessionTitle: 'X', links: {}, voices: MAX_PEERS - 1 });
  assert.match(html, /id="open-limit"[^>]*max="10"/, 'the link for anybody offers up to ten');
  assert.match(html, /maximum 10/, 'and says so');
  assert.match(html, /"voices":10/, 'the browser is told the size rather than typing it');
  const js = fs.readFileSync(path.join(__dirname, '..', 'studio', 'web', 'studio.js'), 'utf8');
  assert.ok(!/six voices/.test(js), 'no six left in the page script');
  assert.ok(!/Math\.min\(6,/.test(js), 'nor a clamp at six');
});

test('the room writes no title attribute: its own tip is the only one', () => {
  for (const f of ['pages.js', 'web/studio.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'studio', f), 'utf8');
    assert.doesNotMatch(src, /\stitle="/, f + ' writes title="..."');
    assert.doesNotMatch(src, /\.title\s*=\s*(words|colour)/, f + ' sets .title');
  }
});

test('a take whose main host never comes back is stopped and kept by the room itself', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: 0, handoverMs: 300 });
  const log = [];
  const was = console.log;
  console.log = (...a) => { log.push(a.join(' ')); };
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    const guest = await join(s, ownSeat(s));
    const w = await guest.next('welcome');
    guest.send({ type: 'ready', ready: true });
    host.send({ type: 'admit', peer: w.peerId });
    await guest.next('admitted');
    host.send({ type: 'record' });
    await guest.next('record');
    host.close();
    await guest.next('host-away');
    const stopped = await guest.next('stop', 3000);
    assert.ok(stopped.recordingId, 'the stop names the record, so the guest\'s file can go up under it');
    const rec = s.studio.store.get(stopped.recordingId);
    assert.ok(rec && rec.state === 'stopped' && rec.roomCode === s.code, 'a record is written');
    assert.equal(s.studio.signal.room(s.code).recording, false);
    assert.equal(log.filter((l) => /did not come back/.test(l)).length, 1, 'one line in the log');
  } finally { console.log = was; await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a main host gone past the hand-over wait still has time to come back before the take stops', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: 0, handoverMs: 300 });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    host.send({ type: 'record' });
    await host.next('record');
    host.close();
    await new Promise((r) => setTimeout(r, 900));
    assert.equal(s.studio.signal.room(s.code).recording, true, 'three hand-over waits on, the take still runs');
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a co-host carries on when the main host drops out mid-take, and steps back when they return', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: 0, handoverMs: 300 });
  const quiet = (c, type, ms) => new Promise((resolve) => { setTimeout(() => resolve(!c.inbox.some((m) => m.type === type && !m._seen)), ms); });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const guestT = ownSeat(s);
    let host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    const admit = async (t) => {
      const g = await join(s, t);
      const w = await g.next('welcome');
      g.send({ type: 'ready', ready: true });
      host.send({ type: 'admit', peer: w.peerId });
      await g.next('admitted');
      return { g, id: w.peerId };
    };
    const greta = await admit(guestT);
    greta.g.send({ type: 'name', name: 'Greta' });
    const room = s.studio.signal.room(s.code);
    const halTok = s.studio.signal.mintToken(s.code, 'guest', 60000, 'Hal');
    const hal = await admit(halTok);

    greta.g.send({ type: 'co-host', peer: hal.id, on: true });
    assert.match((await greta.g.next('error')).reason, /only the main host names a co-host/);
    host.send({ type: 'co-host', peer: greta.id, on: true });
    assert.equal((await greta.g.next('co-host')).on, true, 'the co-host is told');
    assert.ok(room.coHost, 'kept on the room');
    assert.equal(s.studio.signal._record(room).coHost, room.coHost, 'and kept through a restart');

    host.close();
    assert.ok(await quiet(greta.g, 'host-away', 500), 'no wait outside a take');
    host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    host.send({ type: 'record' });
    await greta.g.next('record');
    const at = (t) => `/studio/rooms/${s.code}/tracks?t=${t}`;
    const mix = await post(s.port, at(tok(s.hostUrl)), Buffer.from('mix minute one'), { 'Content-Type': 'audio/webm', 'x-studio-kind': 'piece', 'x-studio-lane': 'mix', 'x-studio-offset-ms': '0' });
    assert.equal(mix.status, 202);

    host.close();
    const away = await greta.g.next('host-away');
    assert.equal(away.coHost, 'Greta');
    assert.equal(away.waitMs, 300);
    host = await join(s, tok(s.hostUrl));
    await host.next('welcome');
    await greta.g.next('host-back');
    assert.ok(await quiet(greta.g, 'take-over', 500), 'a host back inside the wait keeps the take');

    host.close();
    await hal.g.next('host-away');
    const over = await greta.g.next('take-over', 3000);
    assert.equal(typeof over.token, 'string');
    assert.equal((await hal.g.next('handing-over')).name, 'Greta');
    assert.ok(!hal.g.inbox.some((m) => m.type === 'take-over'), 'nobody else gets the link');
    greta.g.close();
    const co = await join(s, over.token);
    const cw = await co.next('welcome');
    assert.equal(cw.seat, 'host');
    assert.equal(cw.room.recording, true, 'the take is still running');
    assert.equal(cw.room.peers.find((p) => p.id === cw.peerId).coHost, true);
    const voice = await post(s.port, at(over.token), Buffer.from('greta after'), { 'Content-Type': 'audio/webm', 'x-studio-kind': 'piece', 'x-studio-offset-ms': '9000' });
    assert.equal(voice.status, 202);
    const hers = JSON.parse((await get(s.port, `/studio/rooms/${s.code}/my-pieces?t=${guestT}`)).body).pieces;
    assert.deepEqual(hers.map((x) => x.offsetMs), [9000], 'her guest link finds the minute her host page made');
    const mixes = JSON.parse((await get(s.port, `/studio/rooms/${s.code}/my-pieces?t=${over.token}&lane=mix`)).body).pieces;
    assert.equal(mixes.length, 1, 'the main host\'s mix minutes reach the co-host');
    assert.equal(String((await get(s.port, `/studio/rooms/${s.code}/my-pieces/${mixes[0].id}?t=${over.token}`)).body), 'mix minute one');
    assert.equal(JSON.parse((await get(s.port, `/studio/rooms/${s.code}/my-pieces?t=${halTok}&lane=mix`)).body).pieces.length, 0, 'a guest reads no mix');
    assert.equal((await get(s.port, `/studio/rooms/${s.code}/my-pieces/${mixes[0].id}?t=${halTok}`)).status, 404, 'nor its bytes');
    co.send({ type: 'co-host', peer: hal.id, on: true });
    assert.match((await co.next('error')).reason, /only the main host/);

    const closed = new Promise((resolve) => co.conn.on('close', resolve));
    host = await join(s, tok(s.hostUrl));
    const hw = await host.next('welcome');
    assert.ok(hw.tookBack && hw.tookBack.lostAt > 0, 'the main host is told when it lost the room');
    await closed;
    await hal.g.next('host-back');
    const again = await join(s, over.token);
    assert.equal((await again.next('refused')).reason, 'host-back');

    const back = await join(s, guestT);
    const bw = await back.next('welcome');
    host.send({ type: 'stop' });
    const stop = await host.next('stop');
    const rec = s.studio.store.get(stop.recordingId);
    assert.deepEqual(rec.tracks.map((t) => t.seat).sort(), ['guest', 'guest', 'host'], 'Greta is one guest track however she came');
    assert.equal(rec.host, 'John');

    host.drain('peer-left');
    host.send({ type: 'remove', peer: bw.peerId });
    await host.next('peer-left');
    assert.equal(room.coHost, '', 'removed, no longer co-host');
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the main host\'s voice the room kept is handed to a host browser, and only theirs is taken for them', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: 0 });
  try {
    const tok = (u) => new URL(u).searchParams.get('t');
    const ht = tok(s.hostUrl);
    const host = await join(s, ht);
    await host.next('welcome');
    const g = await join(s, tok(s.guestUrl));
    const gw = await g.next('welcome');
    g.send({ type: 'ready', ready: true });
    host.send({ type: 'admit', peer: gw.peerId });
    await g.next('admitted');
    host.send({ type: 'record' });
    await g.next('record');
    const at = (t, rec = '') => `/studio/rooms/${s.code}/tracks?t=${t}${rec ? `&rec=${rec}` : ''}`;
    const piece = { 'Content-Type': 'audio/webm', 'x-studio-kind': 'piece', 'x-studio-offset-ms': '0' };
    assert.equal((await post(s.port, at(ht), Buffer.from('host minute one'), piece)).status, 202);
    assert.equal((await post(s.port, at(ht), Buffer.from('host mix'), { ...piece, 'x-studio-lane': 'mix' })).status, 202);
    const unsent = async (t) => { const r = await get(s.port, `/studio/rooms/${s.code}/unsent?t=${t}`); return { status: r.status, voices: r.status === 200 ? JSON.parse(r.body).voices : null }; };
    assert.deepEqual((await unsent(ht)).voices, [], 'nothing while the take runs: their own tab may still send it');
    host.send({ type: 'stop' });
    const stop = await host.next('stop');
    const rec = s.studio.store.get(stop.recordingId);
    const track = rec.tracks.find((t) => t.seat === 'host');
    const guestTrack = rec.tracks.find((t) => t.seat === 'guest');

    assert.equal((await unsent(tok(s.guestUrl))).status, 403, 'a guest is told nothing');
    const own = (await unsent(ht)).voices;
    assert.equal(own.length, 1);
    assert.deepEqual({ ...own[0], pieces: own[0].pieces.map((x) => x.offsetMs) }, { rec: rec.id, peer: track.peerId, name: 'John', durationMs: rec.durationMs, mine: true, pieces: [0] }, 'the voice minutes only, not the mix');
    const other = s.studio.signal.mintToken(s.code, 'host', 60000, 'John');
    const theirs = (await unsent(other)).voices;
    assert.equal(theirs[0].mine, false, 'another host link is told it is not its own');
    const id = theirs[0].pieces[0].id;
    assert.equal(String((await get(s.port, `/studio/rooms/${s.code}/my-pieces/${id}?t=${other}`)).body), 'host minute one', 'and may read the minute');
    assert.equal((await get(s.port, `/studio/rooms/${s.code}/my-pieces/${id}?t=${tok(s.guestUrl)}`)).status, 404, 'a guest may not');

    const file = { 'Content-Type': 'audio/ogg', 'x-studio-kind': 'file' };
    assert.equal((await post(s.port, at(tok(s.guestUrl), rec.id), Buffer.from('x'), { ...file, 'x-studio-for': track.peerId })).status, 403, 'a guest cannot send it');
    assert.equal((await post(s.port, at(other, rec.id), Buffer.from('x'), { ...file, 'x-studio-for': guestTrack.peerId })).status, 404, 'nor anybody send a guest\'s this way');
    const sent = await post(s.port, at(other, rec.id), Buffer.from('built in a browser'), { ...file, 'x-studio-for': track.peerId });
    assert.equal(sent.status, 200);
    const after = s.studio.store.get(rec.id);
    assert.equal(String(readFileSync(s, after.tracks.find((t) => t.seat === 'host').mediaId)), 'built in a browser', 'it is the main host\'s file');
    assert.equal(after.tracks.find((t) => t.seat === 'guest').mediaId, null, 'and nobody else\'s');
    assert.deepEqual((await unsent(other)).voices, [], 'nothing left to build');
    assert.equal((await post(s.port, at(other, rec.id), Buffer.from('again'), { ...file, 'x-studio-for': track.peerId })).status, 409, 'a file already there is never replaced this way');
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

async function takeWith(s, links) {
  const tok = (u) => new URL(u).searchParams.get('t');
  const host = await join(s, tok(s.hostUrl));
  await host.next('welcome');
  const people = [];
  for (const t of links) {
    const c = await join(s, t);
    const w = await c.next('welcome');
    c.send({ type: 'ready', ready: true });
    host.send({ type: 'admit', peer: w.peerId });
    await c.next('admitted');
    people.push({ c, w, t });
  }
  host.send({ type: 'record' });
  await host.next('record');
  const at = (t, rec = '') => `/studio/rooms/${s.code}/tracks?t=${t}${rec ? `&rec=${rec}` : ''}`;
  const stop = async () => { host.send({ type: 'stop' }); return s.studio.store.get((await host.next('stop')).recordingId); };
  const trackOf = (recId, id) => s.studio.store.get(recId).tracks.find((t) => (t.peerIds || [t.peerId]).includes(id));
  const bytesOf = (id) => String(readFileSync(s, id));
  const done = () => { for (const x of people) x.c.close(); host.close(); };
  return { host, people, at, stop, trackOf, bytesOf, done };
}
const FILE = { 'Content-Type': 'audio/ogg', 'x-studio-kind': 'file' };

test('a guest naming another person\'s peer id sends to their own track, and the other file stays', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: 0 });
  try {
    const shared = new URL(s.guestUrl).searchParams.get('t');
    const k = await takeWith(s, [ownSeat(s), ownSeat(s)]);
    const [ann, bob] = k.people;
    assert.equal(ann.w.upKey, undefined, 'a seat needs no upload key: its link is one person\'s');
    const piece = { 'Content-Type': 'audio/webm', 'x-studio-kind': 'piece', 'x-studio-offset-ms': '0' };
    assert.equal((await post(s.port, k.at(ann.t), Buffer.from('a guest mix'), { ...piece, 'x-studio-lane': 'mix' })).status, 403, 'a guest\'s minutes never join the room\'s mix');
    const rec = await k.stop();
    assert.equal((await post(s.port, k.at(ann.t, rec.id), Buffer.from('ann whole'), FILE)).status, 200, 'her own file lands');
    const annId = k.trackOf(rec.id, ann.w.peerId).mediaId;
    assert.equal(k.bytesOf(annId), 'ann whole');
    assert.equal((await post(s.port, k.at(bob.t, rec.id), Buffer.from('bob whole'), { ...FILE, 'x-studio-peer': ann.w.peerId })).status, 200);
    assert.equal(k.trackOf(rec.id, ann.w.peerId).mediaId, annId, 'Ann\'s track is untouched');
    assert.equal(k.bytesOf(annId), 'ann whole', 'and her file is still there');
    assert.equal(k.bytesOf(k.trackOf(rec.id, bob.w.peerId).mediaId), 'bob whole', 'Bob\'s went on his own');
    assert.equal((await post(s.port, k.at(shared, rec.id), Buffer.from('take over'), { ...FILE, 'x-studio-peer': ann.w.peerId })).status, 404, 'the shared link names nobody');
    assert.equal(k.trackOf(rec.id, ann.w.peerId).mediaId, annId);
    k.done();
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('two people on the shared guest link are two tracks, and neither can write the other\'s', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: 0 });
  try {
    const shared = new URL(s.guestUrl).searchParams.get('t');
    const k = await takeWith(s, [shared, shared]);
    const [cat, dan] = k.people;
    const key = (x) => (x.w.upKey ? { 'x-studio-up-key': x.w.upKey } : {});
    assert.equal((await post(s.port, k.at(shared), Buffer.from('cat as she left'), { ...FILE, ...key(cat) })).status, 202);
    assert.equal((await post(s.port, k.at(shared), Buffer.from('dan as he left'), { ...FILE, ...key(dan) })).status, 202);
    const madeUp = { 'Content-Type': 'audio/webm', 'x-studio-kind': 'piece', 'x-studio-offset-ms': '0', 'x-studio-up-key': 'made-up-key' };
    assert.equal((await post(s.port, k.at(shared), Buffer.from('a stranger'), madeUp)).status, 403, 'an upload key the room never handed out names nobody');
    const rec = await k.stop();
    assert.equal(rec.tracks.filter((t) => t.seat === 'guest').length, 2, 'one track each, not one between them');
    const catId = k.trackOf(rec.id, cat.w.peerId).mediaId;
    assert.equal(k.bytesOf(catId), 'cat as she left');
    assert.equal(k.bytesOf(k.trackOf(rec.id, dan.w.peerId).mediaId), 'dan as he left', 'neither replaced the other while the take ran');
    assert.equal((await post(s.port, k.at(shared, rec.id), Buffer.from('nobody'), { ...FILE, 'x-studio-peer': cat.w.peerId })).status, 404, 'a peer id with no key names nobody');
    assert.equal((await post(s.port, k.at(shared, rec.id), Buffer.from('dan whole'), { ...FILE, ...key(dan), 'x-studio-peer': cat.w.peerId })).status, 200);
    assert.equal(k.trackOf(rec.id, cat.w.peerId).mediaId, catId, 'Cat\'s track is untouched');
    assert.equal(k.bytesOf(catId), 'cat as she left', 'and her file is still there');
    assert.equal(k.bytesOf(k.trackOf(rec.id, dan.w.peerId).mediaId), 'dan whole');
    assert.equal((await post(s.port, k.at(shared, rec.id), Buffer.from('cat whole'), { ...FILE, ...key(cat) })).status, 200);
    assert.equal(k.bytesOf(k.trackOf(rec.id, cat.w.peerId).mediaId), 'cat whole', 'her own file lands');
    k.done();
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a room that closes mid-take leaves no minutes or waiting files behind', async () => {
  const dir = tmp();
  const s = await start({ dataDir: dir, port: 0 });
  try {
    const k = await takeWith(s, [ownSeat(s)]);
    const [ann] = k.people;
    const piece = { 'Content-Type': 'audio/webm', 'x-studio-kind': 'piece', 'x-studio-offset-ms': '0', 'x-studio-lane': 'voice' };
    assert.equal((await post(s.port, k.at(ann.t), Buffer.from('a minute'), piece)).status, 202);
    assert.equal((await post(s.port, k.at(ann.t), Buffer.from('as she left'), FILE)).status, 202);
    const files = () => fs.readdirSync(path.join(dir, 'files')).length;
    assert.equal(files(), 2);
    s.studio.signal.closeRoom(s.code);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(files(), 0, 'nothing of a take that can never finish is kept');
    k.done();
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
