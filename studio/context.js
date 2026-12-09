'use strict';
const crypto = require('node:crypto');
const { Signal } = require('./signal');
const look = require('./look');
const { Recordings, chaptersFromMarkers, isComplete, neverArrived, GRACE_MS } = require('./recording');
const sessionLib = require('../lib/session');
const demoLib = require('../lib/demo');
const { mediaDoor, capped } = require('./helpers');

const laneOf = (v) => (['mix', 'video'].includes(String(v || '')) ? String(v) : 'voice');
const ROOM_KEY = 'room';
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const keyOf = (url) => sha(url.searchParams.get('t') || '');
const ownerKeys = (t) => (t.tokenHash ? [t.tokenHash] : (t.upKeys || []).map((u) => `up:${u}`));
const mayRead = (a, key, x) => (laneOf(x.lane) === 'voice' ? Boolean(key) && x.key === key : a.seat === 'host' && x.key === ROOM_KEY);

function createContext({ store: sealed, media, host, iceServers, basePath, recordingsPath, roomsPath, trackLimit, live, spawn, handoverMs }) {
  const signal = new Signal({ iceServers, keep: sealed, ...(handoverMs ? { handoverMs } : {}) });
  const s = {
    basePath, recordingsPath, roomsPath, trackLimit, host, live, spawn, signal,
    store: new Recordings(sealed),
    sessionOf: () => sessionLib.get(sealed),
    demoOn: () => demoLib.shown(sealed),
    media: mediaDoor(media),
    pieces: new Map(),
    pending: new Map(),
    relays: new Map(),
  };
  Object.assign(s, takeHelpers(s), roomHelpers(s));
  wireRecording(s);
  return s;
}

function roomHelpers(s) {
  const openRoom = () => {
    const session = s.sessionOf();
    return s.signal.createRoom({
      accountId: session.accountId, sessionId: session.id, sessionTitle: session.title,
      hostName: session.hostName, theme: session.accent, look: look.lookOf(session), logo: session.logo, chatSeconds: session.chatSeconds,
    });
  };
  const theRoom = () => [...s.signal.rooms.values()].find((r) => r.lasting) || null;
  const oneRoom = () => {
    const session = s.sessionOf();
    const found = theRoom();
    if (!found) {
      return s.signal.createRoom({
        accountId: session.accountId, sessionId: session.id, sessionTitle: session.title,
        hostName: session.hostName, theme: session.accent, look: look.lookOf(session), logo: session.logo, chatSeconds: session.chatSeconds, lasting: true,
      });
    }
    s.signal.refreshRoom(found.code, { sessionTitle: session.title, theme: session.accent, logo: session.logo, chatSeconds: session.chatSeconds });
    return { code: found.code, hostToken: s.signal.mintToken(found.code, 'host', 24 * 3600 * 1000, session.hostName) };
  };
  const endBlock = (room) => {
    if (room.recording) return 'recording';
    const rec = s.store.byRoom(room.code);
    const here = [...room.peers.values()];
    const waiting = rec && rec.tracks.some((t) => !t.mediaId && !neverArrived(rec, t)
      && here.some((p) => (t.peerIds || []).includes(p.id) || (t.tokenHash && t.tokenHash === p.tokenHash)));
    return waiting ? 'uploading' : '';
  };
  const endRoom = () => {
    const room = theRoom();
    if (!room) return '';
    const why = endBlock(room);
    if (!why) s.signal.endRoom(room.code);
    return why;
  };
  async function landed(rec, kind, mime, name, req) {
    const m = await s.media.put(rec.accountId, { kind, bytes: capped(req, s.trackLimit), name, mime });
    if (!m.bytes) { try { await s.media.remove(m.id); } catch { } throw Object.assign(new Error('empty upload'), { status: 400 }); }
    return m;
  }
  function tokenFor(req, url, code, seats) {
    const a = s.signal.checkToken(url.searchParams.get('t') || '', code);
    if (!a) return null;
    if (seats && !seats.includes(a.seat)) return null;
    return a;
  }
  function withLive(page, { code, seat, name, room }) {
    if (!s.live) return page;
    const bits = s.live.roomPanel({ code, seat, name, sessionId: room.sessionId, sessionTitle: room.sessionTitle });
    if (!bits) return page;
    return page
      .replace('</main>', `${bits.card}\n</main>`)
      .replace('</body>', `${bits.tail}\n</body>`);
  }
  return { openRoom, oneRoom, theRoom, endRoom, landed, tokenFor, withLive };
}

function takeHelpers(s) {
  const handedOut = (code, h) => {
    const room = s.signal.room(code);
    if (room && [...room.peers.values()].some((p) => p.upKey && sha(p.upKey) === h)) return true;
    if (room && room.inTake && [...room.inTake.values()].some((p) => p.upKey === h)) return true;
    return s.store.all().some((rec) => rec.roomCode === code && (rec.tracks || []).some((t) => (t.upKeys || []).includes(h)));
  };
  const voiceOf = (req, url, a, code) => {
    if (a.co) return a.co;
    if (a.seat === 'guest' && !s.signal.seatOf(s.signal.room(code), url.searchParams.get('t') || '')) {
      const up = String(req.headers['x-studio-up-key'] || '');
      return up && handedOut(code, sha(up)) ? `up:${sha(up)}` : '';
    }
    return keyOf(url);
  };
  const unsent = (code) => {
    const list = s.pieces.get(code) || [];
    const out = [];
    for (const id of new Set(list.map((x) => x.rec).filter(Boolean))) {
      const rec = s.store.get(id);
      if (!rec || rec.roomCode !== code || !rec.stoppedAt) continue;
      for (const t of rec.tracks) {
        if (t.seat !== 'host' || t.mediaId || !t.tokenHash) continue;
        const kept = list.filter((x) => x.rec === id && laneOf(x.lane) === 'voice' && x.key === t.tokenHash);
        if (kept.length) out.push({ rec, track: t, pieces: kept });
      }
    }
    return out;
  };
  const recOf = (code, url) => {
    const id = url.searchParams.get('rec');
    if (!id) return s.store.byRoom(code);
    const rec = s.store.get(id);
    return rec && rec.roomCode === code ? rec : null;
  };
  const dropPieces = async (code, which = null) => {
    const list = s.pieces.get(code) || [];
    const keep = [];
    for (const x of list) {
      if (which && !which(x)) { keep.push(x); continue; }
      try { await s.media.remove(x.mediaId); } catch { }
    }
    if (keep.length) s.pieces.set(code, keep); else s.pieces.delete(code);
  };
  return { voiceOf, unsent, recOf, dropPieces };
}

function recordOf(snap) {
  return {
    id: crypto.randomBytes(9).toString('base64url'),
    accountId: snap.accountId,
    sessionId: snap.sessionId,
    sessionTitle: snap.sessionTitle,
    roomCode: snap.roomCode,
    startedAt: new Date(snap.startedAt).toISOString(),
    stoppedAt: new Date(snap.stoppedAt).toISOString(),
    durationMs: snap.durationMs,
    host: (snap.seats.find((x) => x.seat === 'host') || {}).name || '',
    guests: snap.seats.filter((x) => x.seat !== 'host').map((x) => ({ name: x.name, seat: x.seat })),
    tracks: snap.seats.filter((x) => x.seat !== 'producer').map((x) => ({
      peerId: x.peerId, peerIds: x.peerIds || [x.peerId], name: x.name, seat: x.seat, tokenHash: x.tokenHash || '',
      linkHash: x.linkHash || '', upKeys: x.upKeys || [],
      offsetMs: 0, mediaId: null, mime: null, bytes: 0, missing: false, shortMs: 0,
    })),
    markers: snap.markers,
    chapters: chaptersFromMarkers(snap.markers),
    controls: snap.controls,
    look: snap.look,
    mix: null,
    video: null,
    state: 'stopped',
  };
}

function wireRecording(s) {
  s.signal.on('stop', (room, snap) => {
    const rec = recordOf(snap);
    s.store.save(rec);
    room.recordingId = rec.id;
    const left = s.pending.get(room.code);
    s.pending.delete(room.code);
    if (left) {
      for (const t of rec.tracks) {
        const f = ownerKeys(t).map((k) => left.get(k)).find(Boolean);
        if (!f) continue;
        Object.assign(t, { mediaId: f.mediaId, mime: f.mime, bytes: f.bytes, shortMs: f.shortMs || 0 });
      }
      if (isComplete(rec) && rec.state !== 'mixed') rec.state = 'complete';
      s.store.save(rec);
    }
    for (const x of s.pieces.get(room.code) || []) if (!x.rec) x.rec = rec.id;
    const code = room.code;
    const timer = setTimeout(() => { s.dropPieces(code, (x) => x.rec === rec.id && x.lane !== 'video').catch(() => {}); }, GRACE_MS);
    if (timer.unref) timer.unref();
    const late = setTimeout(() => { s.dropPieces(code, (x) => x.rec === rec.id).catch(() => {}); }, 6 * GRACE_MS);
    if (late.unref) late.unref();
  });
  s.signal.on('room-closed', (room) => {
    const code = room.code;
    const r = s.relays.get(code);
    if (r) r.stop();
    const left = s.pending.get(code);
    s.pending.delete(code);
    for (const f of left ? left.values() : []) { try { s.media.remove(f.mediaId); } catch { } }
    s.dropPieces(code, (x) => !x.rec).catch(() => {});
  });
  s.signal.on('marks', (room) => {
    const rec = room.recordingId && s.store.get(room.recordingId);
    if (!rec) return;
    rec.markers = room.markers.slice();
    rec.chapters = chaptersFromMarkers(rec.markers);
    s.store.save(rec);
  });
}

module.exports = { createContext, laneOf, ROOM_KEY, keyOf, ownerKeys, mayRead };
