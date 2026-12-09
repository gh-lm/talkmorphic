'use strict';
const { say } = require('../lib/say');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const ws = require('./ws');
const { LIMIT } = require('../lib/field-limit');
const look = require('./look');
const liveState = require('../live/state');

const SEATS = new Set(['host', 'guest', 'producer']);
const MAX_PEERS = 11;
const OPEN_MAX = MAX_PEERS - 1;
const NAME_MAX = 40;
const LABEL_MAX = 120;
const TAGLINE_MAX = LIMIT.greenRoomTagline;
const PREVIEW_MAX = 60000;
const PREVIEW_EVERY_MS = 400;
const HOLD_MAX_MS = 30 * 24 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const LASTING_MS = 50 * 365 * DAY_MS;
const HANDOVER_MS = 20 * 1000;
const STOP_AFTER_WAITS = 6;
const CO_LINK_AFTER_MS = 2 * 60 * 1000;

const { PALETTE } = look;

function code(chars = 24) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const raw = crypto.randomBytes(chars);
  let out = '';
  for (const b of raw) out += alphabet[b % alphabet.length];
  return out;
}
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const voiceKey = (p) => p.co || (p.shared ? '' : p.tokenHash) || '';
const inTakeRow = (p, joinedAt) => ({ name: p.name, seat: p.seat, joinedAt, tokenHash: voiceKey(p), linkHash: p.tokenHash || '', upKey: hash(p.upKey) });
const KEPT = 'studio-rooms';
const SEATS_AND_OPEN = new Set([...SEATS, 'open']);
const KEPT_ON = new Set(['look', 'banners', 'moderate-allow', 'remove']);

class Signal extends EventEmitter {
  constructor({ iceServers = [], roomIdleMs = 24 * 3600 * 1000, now = Date.now, keep = null, handoverMs = HANDOVER_MS } = {}) {
    super();
    this.handoverMs = handoverMs;
    this.rooms = new Map();
    this.tokens = new Map();
    this.iceServers = iceServers;
    this.roomIdleMs = roomIdleMs;
    this.now = now;
    this.keep = keep;
    if (keep) this._restore();
    this.sweeper = setInterval(() => this.sweep(), 60 * 1000);
    this.sweeper.unref();
  }

  createRoom({ accountId, sessionId, sessionTitle = '', hostName = 'Main host', theme = '#FF5721', look: startingLook = null, logo = '', chatSeconds = 20, guestTtlMs = 7 * 24 * 3600 * 1000, holdUntil = 0, lasting = false } = {}) {
    const hold = Math.min(Math.max(0, Number(holdUntil) || 0), this.now() + HOLD_MAX_MS);
    const room = this._blank({ code: code(), accountId, sessionId, sessionTitle, theme, logo, look: startingLook, holdUntil: hold, createdAt: this.now() });
    if (lasting) { room.lasting = true; room.secret = crypto.randomBytes(32).toString('base64url'); room.shut = true; }
    room.chatSeconds = chatSeconds;
    this.rooms.set(room.code, room);
    const hostToken = this._mint(room.code, 'host', Math.max(DAY_MS, hold - this.now() + DAY_MS), hostName);
    const guestToken = this._mint(room.code, 'guest', guestTtlMs);
    const producerToken = this._mint(room.code, 'producer', guestTtlMs);
    this._keep(room);
    return { code: room.code, hostToken, guestToken, producerToken };
  }

  _blank({ code: roomCode, accountId, sessionId, sessionTitle, theme, logo, look: startingLook, holdUntil, createdAt }) {
    return {
      code: roomCode,
      accountId, sessionId, sessionTitle, theme,
      logo,
      createdAt,
      lastSeen: this.now(),
      peers: new Map(),
      recording: false,
      open: false,
      startedAt: null,
      stoppedAt: null,
      inTake: new Map(),
      markers: [],
      controls: {},
      recordingId: null,
      seats: [],
      letIn: new Set(),
      openLink: null,
      blocked: false,
      look: { layout: 'grid', backdrop: { kind: 'colour', value: '#14161a' }, lowerThirds: true, video: true, title: look.titleDefaults(), ...(startingLook || {}), spotlight: null },
      banners: { mode: 'one', colour: look.TITLE_COLOUR },
      share: { allowed: {}, sharing: null },
      moderators: new Set(),
      screeners: new Set(),
      chatShown: null,
      chatSeconds: 20,
      chatUntil: 0,
      barred: new Set(),
      knock: new Set(),
      holdUntil,
      coHost: '',
      away: null,
      handover: null,
    };
  }

  mintToken(roomCode, seat, ttlMs, name = '', via = '') {
    const t = this._mint(roomCode, seat, ttlMs, name, via);
    this._keep(this.rooms.get(roomCode));
    return t;
  }

  _mint(roomCode, seat, ttlMs, name = '', via = '', co = '') {
    if (!SEATS.has(seat)) throw new Error('unknown seat');
    const t = crypto.randomBytes(24).toString('base64url');
    this.tokens.set(hash(t), { code: roomCode, seat, expires: this.now() + ttlMs, name, ...(via ? { via } : {}), ...(co ? { co } : {}) });
    return t;
  }

  _record(room) {
    const tokens = [];
    let expires = 0;
    for (const [h, rec] of this.tokens) {
      if (rec.code !== room.code) continue;
      tokens.push({ h, seat: rec.seat, expires: rec.expires, name: rec.name || '', ...(rec.via ? { via: rec.via } : {}), ...(rec.co ? { co: rec.co } : {}) });
      expires = Math.max(expires, rec.expires);
    }
    const { spotlight, ...look } = room.look || {};
    return {
      id: room.code, accountId: room.accountId, sessionId: room.sessionId, sessionTitle: room.sessionTitle,
      theme: room.theme, logo: room.logo, look, banners: room.banners,
      createdAt: room.createdAt, holdUntil: room.holdUntil, blocked: !!room.blocked,
      ...(room.lasting ? { lasting: true, secret: room.secret, shut: !!room.shut } : {}),
      open: !!room.open,
      seats: room.seats, openLink: room.openLink,
      letIn: [...room.letIn], barred: [...room.barred], moderators: [...room.moderators], screeners: [...room.screeners], knock: [...room.knock],
      coHost: room.coHost || '', handover: room.handover || null,
      tokens,
      expires: room.lasting ? this.now() + LASTING_MS : expires,
    };
  }

  _keep(room) {
    if (!this.keep || !room || !room.accountId || this.rooms.get(room.code) !== room) return;
    try { this.keep.put(KEPT, this._record(room)); } catch (e) { console.error(`studio: a room was not kept: ${e.message}`); }
  }

  _forget(roomCode) {
    if (!this.keep) return;
    try { this.keep.remove(KEPT, roomCode); } catch (e) { console.error(`studio: a room was not forgotten: ${e.message}`); }
  }

  _restore() {
    const now = this.now();
    const list = (x) => (Array.isArray(x) ? x : []);
    for (const r of [...this.keep.all(KEPT)]) {
      if (!r || typeof r.id !== 'string' || !(r.expires > now) || this.rooms.has(r.id)) { this._forget(r && r.id); continue; }
      const room = this._blank({
        code: r.id, accountId: r.accountId, sessionId: r.sessionId, sessionTitle: r.sessionTitle || '', theme: r.theme, logo: r.logo || '',
        look: r.look && typeof r.look === 'object' ? r.look : null, holdUntil: Number(r.holdUntil) || 0,
        createdAt: Number(r.createdAt) || now,
      });
      if (r.banners && typeof r.banners === 'object') room.banners = r.banners;
      room.blocked = !!r.blocked;
      room.open = !!r.open;
      if (r.lasting && typeof r.secret === 'string') { room.lasting = true; room.secret = r.secret; room.shut = !!r.shut; }
      room.seats = list(r.seats).filter((s) => s && typeof s.tokenHash === 'string');
      room.openLink = r.openLink && typeof r.openLink === 'object' ? r.openLink : null;
      room.letIn = new Set(list(r.letIn));
      room.barred = new Set(list(r.barred));
      room.moderators = new Set(list(r.moderators));
      room.screeners = new Set(list(r.screeners));
      room.knock = new Set(list(r.knock));
      room.coHost = typeof r.coHost === 'string' ? r.coHost : '';
      room.handover = r.handover && typeof r.handover === 'object' && typeof r.handover.by === 'string' ? r.handover : null;
      this.rooms.set(room.code, room);
      for (const t of list(r.tokens)) {
        if (t && typeof t.h === 'string' && SEATS_AND_OPEN.has(t.seat) && t.expires > now) {
          this.tokens.set(t.h, { code: room.code, seat: t.seat, expires: t.expires, name: t.name || '', ...(t.via ? { via: t.via } : {}), ...(typeof t.co === 'string' && t.co ? { co: t.co } : {}) });
        }
      }
    }
  }

  makeSeat(room, name, ttlMs = 7 * 24 * 3600 * 1000, extra = {}) {
    const id = code(8);
    const lasting = room.lasting && extra.direct;
    const token = lasting ? this._mintLasting(room, id, String(name || '').slice(0, NAME_MAX)) : this._mint(room.code, 'guest', ttlMs, String(name || '').slice(0, NAME_MAX));
    const seat = { id, name: String(name || '').slice(0, NAME_MAX), tokenHash: hash(token), madeAt: this.now(), withdrawn: false };
    if (lasting) seat.lasting = true;
    if (extra.direct) seat.direct = true;
    room.seats.push(seat);
    this._keep(room);
    return { seat, token };
  }

  _lastingToken(room, seatId) {
    return crypto.createHmac('sha256', room.secret).update(`seat:${seatId}`).digest('base64url');
  }

  _mintLasting(room, seatId, name) {
    const t = this._lastingToken(room, seatId);
    this.tokens.set(hash(t), { code: room.code, seat: 'guest', expires: this.now() + LASTING_MS, name });
    return t;
  }

  seatToken(roomCode, seatId) {
    const room = this.rooms.get(roomCode);
    const seat = room && room.lasting && room.seats.find((x) => x.id === seatId && x.lasting && !x.withdrawn);
    return seat ? this._lastingToken(room, seat.id) : null;
  }

  _seatLinks(room) {
    const out = {};
    for (const x of room.seats) if (x.lasting && !x.withdrawn) out[x.id] = this._lastingToken(room, x.id);
    return out;
  }

  setShut(roomCode, shut) {
    const room = this.rooms.get(roomCode);
    if (!room || !room.lasting) return;
    if (room.shut && !shut && room.openLink) room.openLink.used = 0;
    room.shut = Boolean(shut);
    this._keep(room);
  }

  endRoom(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room || !room.lasting) return false;
    this._noLongerAway(room);
    for (const p of [...room.peers.values()]) this._drop(room, p, 4009, 'the main host ended the room');
    room.open = false;
    this.setShut(roomCode, true);
    return true;
  }

  groupToken(roomCode) {
    const room = this.rooms.get(roomCode);
    const o = room && room.lasting && room.openLink;
    return o && !o.closed ? this._lastingToken(room, `open:${o.madeAt}`) : null;
  }

  _chatLeft(room) { return room.chatShown && room.chatUntil ? Math.max(0, room.chatUntil - this.now()) : 0; }

  _chatTimer(room, run) {
    room.chatUntil = room.chatShown && run && room.chatSeconds > 0 ? this.now() + room.chatSeconds * 1000 : 0;
    this._broadcast(room, { type: 'chat-screen', line: room.chatShown, left: this._chatLeft(room) });
  }

  refreshRoom(roomCode, { sessionTitle, theme, logo, chatSeconds = 20 }) {
    const room = this.rooms.get(roomCode);
    if (!room) return;
    Object.assign(room, { sessionTitle, theme, logo, chatSeconds });
    this._keep(room);
  }

  inviteSeat(room, name, ttlMs = 7 * 24 * 3600 * 1000) {
    return this.makeSeat(room, name, ttlMs, { direct: true });
  }

  withdrawSeat(room, seatId) {
    const seat = room.seats.find((s) => s.id === seatId);
    if (!seat || seat.withdrawn) return null;
    seat.withdrawn = true;
    this.tokens.delete(seat.tokenHash);
    room.moderators.delete(seat.tokenHash);
    room.screeners.delete(seat.tokenHash);
    if (room.coHost === seat.tokenHash) this._nameCoHost(room, '');
    this.emit('moderation', room);
    for (const p of [...room.peers.values()]) {
      if (p.tokenHash === seat.tokenHash) this._drop(room, p, 4003, 'this link was withdrawn');
    }
    this._keep(room);
    return seat;
  }

  renewSeat(room, seatId) {
    const old = room.lasting && room.seats.find((s) => s.id === seatId && s.lasting && !s.withdrawn);
    if (!old) return null;
    this.withdrawSeat(room, seatId);
    const made = this.inviteSeat(room, old.name);
    room.seats.splice(room.seats.indexOf(made.seat), 1);
    room.seats.splice(room.seats.indexOf(old), 0, made.seat);
    this._keep(room);
    return made;
  }

  openLink(room, limit) {
    const n = Math.max(1, Math.min(OPEN_MAX, Math.floor(Number(limit) || OPEN_MAX)));
    if (room.openLink && room.openLink.tokenHash) this.tokens.delete(room.openLink.tokenHash);
    const madeAt = Math.max(this.now(), ((room.openLink && room.openLink.madeAt) || 0) + 1);
    const t = room.lasting ? this._lastingToken(room, `open:${madeAt}`) : crypto.randomBytes(24).toString('base64url');
    this.tokens.set(hash(t), { code: room.code, seat: 'open', expires: this.now() + (room.lasting ? LASTING_MS : 7 * 24 * 3600 * 1000), name: '' });
    room.openLink = { tokenHash: hash(t), limit: n, used: 0, closed: false, madeAt };
    this._keep(room);
    return { token: t, view: this._openView(room) };
  }

  closeOpenLink(room) {
    if (!room.openLink) return null;
    this.tokens.delete(room.openLink.tokenHash);
    room.openLink.closed = true;
    this._keep(room);
    return this._openView(room);
  }

  claimOpenSeat(t, roomCode) {
    const a = this.checkToken(t, roomCode);
    if (!a || a.seat !== 'open') return { problem: 'closed' };
    const room = this.rooms.get(a.code);
    if (!room || room.blocked || !room.openLink || room.openLink.closed) return { problem: 'closed' };
    if (room.openLink.used >= room.openLink.limit) return { problem: 'full', limit: room.openLink.limit };
    room.openLink.used += 1;
    const made = this.makeSeat(room, '');
    made.seat.viaOpen = true;
    this._keep(room);
    return { code: room.code, token: made.token, seat: made.seat, room };
  }

  shareSeat(t, roomCode) {
    const a = this.checkToken(t, roomCode);
    const room = a && this.rooms.get(a.code);
    if (!room || a.seat !== 'guest' || room.blocked || this.seatOf(room, t)) return null;
    const rec = this.tokens.get(hash(t));
    const made = this.makeSeat(room, a.name, Math.max(1, rec.expires - this.now()));
    made.seat.shared = true;
    this._keep(room);
    return made;
  }

  seatOf(room, t) {
    if (!room || typeof t !== 'string' || !t) return null;
    const h = hash(t);
    return room.seats.find((s) => s.tokenHash === h && !s.withdrawn) || null;
  }

  _openView(room) {
    const o = room.openLink;
    if (!o) return null;
    return { limit: o.limit, used: o.used, left: Math.max(0, o.limit - o.used), closed: !!o.closed };
  }

  barLink(room, tokenHash) {
    if (!tokenHash) return;
    this.tokens.delete(tokenHash);
    room.barred.add(tokenHash);
    room.letIn.delete(tokenHash);
    room.moderators.delete(tokenHash);
    room.screeners.delete(tokenHash);
    for (const s of room.seats) if (s.tokenHash === tokenHash) s.withdrawn = true;
    this._keep(room);
    this.emit('moderation', room);
  }

  isBarred(t, roomCode) {
    const room = this.rooms.get(roomCode);
    return Boolean(room && typeof t === 'string' && t && room.barred.has(hash(t)));
  }

  blockRoom(room) {
    room.blocked = true;
    for (const [h, rec] of this.tokens) if (rec.code === room.code && (rec.seat === 'guest' || rec.seat === 'open')) this.tokens.delete(h);
    if (room.openLink) room.openLink.closed = true;
    for (const s of room.seats) s.withdrawn = true;
    room.moderators.clear();
    room.screeners.clear();
    this._keep(room);
    this.emit('moderation', room);
    for (const p of [...room.peers.values()]) {
      if (p.seat === 'guest') this._drop(room, p, 4004, 'the session was blocked');
    }
  }

  checkToken(t, roomCode) {
    if (typeof t !== 'string' || !t) return null;
    const rec = this.tokens.get(hash(t));
    if (!rec) return null;
    if (rec.expires <= this.now()) { this.tokens.delete(hash(t)); return null; }
    if (roomCode && rec.code !== roomCode) return null;
    if (!this.rooms.has(rec.code)) return null;
    return { code: rec.code, seat: rec.seat, name: rec.name, via: rec.via || '', co: rec.co || '' };
  }

  room(code) { return this.rooms.get(code) || null; }

  mayModerate(token, roomCode) {
    const found = this.checkToken(token, roomCode);
    if (!found || found.seat !== 'guest') return false;
    const room = this.rooms.get(found.code);
    return Boolean(room && !room.blocked && room.moderators.has(hash(token)));
  }

  markOpened(room, seat) {
    if (seat.openedAt) return;
    seat.openedAt = this.now();
    this._keep(room);
  }

  closeRoom(code) {
    const room = this.rooms.get(code);
    if (!room) return false;
    this._noLongerAway(room);
    for (const p of [...room.peers.values()]) this._drop(room, p, 4006, 'the main host ended it');
    for (const [h, t] of this.tokens) if (t.code === code) this.tokens.delete(h);
    this.rooms.delete(code);
    this._forget(code);
    this.emit('room-closed', room);
    return true;
  }

  sweep() {
    const now = this.now();
    for (const [c, room] of this.rooms) {
      if (!room.lasting && room.peers.size === 0 && now - room.lastSeen > this.roomIdleMs && !(room.holdUntil > now)) {
        this.rooms.delete(c);
        this._forget(c);
        this.emit('room-closed', room);
      }
    }
    for (const [h, rec] of this.tokens) if (rec.expires <= now) this.tokens.delete(h);
    if (this.keep) for (const r of [...this.keep.all(KEPT)]) if (!(r.expires > now)) this._forget(r.id);
  }

  handleUpgrade(req, socket, head) {
    const url = new URL(req.url, 'http://x');
    const roomCode = url.searchParams.get('code') || '';
    const token = url.searchParams.get('t') || '';
    const room = this.rooms.get(roomCode);
    const auth = this.checkToken(token, roomCode);
    if (room && auth && ((room.blocked && auth.seat === 'guest') || (room.shut && auth.seat !== 'host'))) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return false;
    }
    if (auth && !SEATS.has(auth.seat)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return false;
    }
    if (!room || !auth) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return false;
    }
    const conn = ws.accept(req, socket, head);
    if (!conn) return false;
    this._attach(room, { ...auth, tokenHash: hash(token), back: url.searchParams.get('back') === '1' }, conn);
    return true;
  }

  _attach(room, auth, conn) {
    const entry = this._seatEntry(room, auth, conn);
    if (!entry) return;
    const { tookBack, back } = entry;
    const peer = this._newPeer(room, auth, conn);
    room.peers.set(peer.id, peer);
    room.lastSeen = this.now();
    if (room.recording && peer.admitted) room.inTake.set(peer.id, inTakeRow(peer, this.now()));
    this._wirePeer(room, peer, conn);
    this._welcome(room, peer, conn, tookBack);
    this._broadcast(room, { type: 'peer', peer: this._peerView(peer) }, peer.id);
    if (back) this._broadcast(room, { type: 'host-back' }, peer.id);
    if (peer.seat === 'guest' && peer.admitted && room.coHost && peer.tokenHash === room.coHost && room.away && room.away.over) this._handOver(room);
  }

  _seatEntry(room, auth, conn) {
    let tookBack = null;
    let back = false;
    if (auth.seat === 'host' && auth.co) {
      const mainHere = [...room.peers.values()].some((p) => p.seat === 'host' && !p.co);
      if (mainHere || !room.handover || room.handover.by !== auth.co) {
        conn.send({ type: 'refused', reason: 'host-back' });
        conn.close(4008, 'the main host is back');
        return null;
      }
      for (const p of [...room.peers.values()]) if (p.seat === 'host') this._drop(room, p, 4001, 'another main host tab opened');
      this._noLongerAway(room);
    } else if (auth.seat === 'host') {
      for (const p of [...room.peers.values()]) {
        if (p.seat === 'host') this._drop(room, p, p.co ? 4008 : 4001, p.co ? 'the main host is back' : 'another main host tab opened');
      }
      tookBack = room.handover;
      back = Boolean(room.away || room.handover);
      if (tookBack) this._handBack(room);
      this._noLongerAway(room);
    } else if (room.peers.size >= MAX_PEERS) {
      conn.send({ type: 'refused', reason: 'full' });
      conn.close(4002, 'room full');
      return null;
    }
    return { tookBack, back };
  }

  _newPeer(room, auth, conn) {
    const seat = auth.tokenHash ? room.seats.find((x) => x.tokenHash === auth.tokenHash) : null;
    if (seat) this.markOpened(room, seat);
    const peer = {
      id: code(6), name: auth.name || '', seat: auth.seat, conn, ready: false,
      tokenHash: auth.tokenHash || '', cam: false, sharing: false,
      shared: auth.seat === 'guest' && !seat,
      upKey: crypto.randomBytes(18).toString('base64url'),
      co: auth.seat === 'host' ? auth.co || '' : '',
      coNamed: auth.seat === 'guest' && Boolean(room.coHost) && auth.tokenHash === room.coHost,
      seatId: seat ? seat.id : '',
      admitted: (auth.seat !== 'guest' && !(auth.tokenHash && room.knock.has(auth.tokenHash))) || Boolean(auth.back && auth.tokenHash && room.letIn.has(auth.tokenHash)),
      tagline: '', colour: '',
      moderator: auth.seat === 'guest' && room.moderators.has(auth.tokenHash),
      screener: auth.seat === 'guest' && room.screeners.has(auth.tokenHash),
      hand: false,
      zoom: 1,
    };
    return peer;
  }

  _wirePeer(room, peer, conn) {
    conn.on('message', (raw, isBinary) => {
      if (isBinary) return;
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;
      try { this._handle(room, peer, msg); } catch (e) { conn.send({ type: 'error', reason: e.message }); }
      if (KEPT_ON.has(msg.type)) this._keep(room);
    });
    conn.on('close', () => {
      if (room.peers.get(peer.id) !== peer) return;
      room.peers.delete(peer.id);
      room.lastSeen = this.now();
      this._broadcast(room, { type: 'peer-left', id: peer.id }, peer.id);
      if (peer.seat === 'host') this._hostGone(room);
    });
  }

  _welcome(room, peer, conn, tookBack) {
    const iceServers = typeof this.iceServers === 'function' ? this.iceServers() : this.iceServers;
    conn.send({
      type: 'welcome',
      peerId: peer.id,
      ...(peer.shared ? { upKey: peer.upKey } : {}),
      seat: peer.seat,
      name: peer.name,
      iceServers,
      room: this._roomView(room),
      ...(peer.seat === 'host' && !peer.co && room.lasting ? { seatLinks: this._seatLinks(room), groupLink: this.groupToken(room.code) } : {}),
      ...(tookBack ? { tookBack: { lostAt: tookBack.lostAt, at: tookBack.at } } : {}),
    });
  }

  _hostGone(room) {
    if ([...room.peers.values()].some((p) => p.seat === 'host')) return;
    if (!room.recording || room.away) return;
    const co = this._coHostHere(room);
    room.away = { since: this.now(), over: false, timer: null };
    room.away.timer = setTimeout(() => this._handOver(room), this.handoverMs);
    if (room.away.timer.unref) room.away.timer.unref();
    this._broadcast(room, { type: 'host-away', waitMs: this.handoverMs, coHost: room.handover ? '' : co ? co.name || say.key('The co-host') : '' });
  }

  _nameCoHost(room, tokenHash) {
    if (room.coHost === tokenHash) return;
    room.coHost = tokenHash;
    this._keep(room);
    for (const p of room.peers.values()) {
      if (p.seat !== 'guest') continue;
      const named = Boolean(tokenHash) && p.tokenHash === tokenHash;
      if (p.coNamed === named) continue;
      p.coNamed = named;
      p.conn.send({ type: 'co-host', on: named });
      this._broadcast(room, { type: 'peer-update', peer: this._peerView(p) });
    }
  }

  _coHostHere(room) {
    if (!room.coHost) return null;
    return [...room.peers.values()].find((p) => p.seat === 'guest' && p.admitted && p.tokenHash === room.coHost) || null;
  }

  _noLongerAway(room) {
    if (!room.away) return;
    clearTimeout(room.away.timer);
    room.away = null;
  }

  _handOver(room) {
    if (!room.away || this.rooms.get(room.code) !== room) return;
    if ([...room.peers.values()].some((p) => p.seat === 'host') || !room.recording) { this._noLongerAway(room); return; }
    room.away.over = true;
    if (room.handover) return;
    const co = this._coHostHere(room);
    if (!co) {
      const left = room.away.since + this.handoverMs * STOP_AFTER_WAITS - this.now();
      if (left > 0) {
        room.away.timer = setTimeout(() => this._handOver(room), left);
        if (room.away.timer.unref) room.away.timer.unref();
        return;
      }
      this._noLongerAway(room);
      console.log(`studio: the main host did not come back; the take in room ${room.code} was stopped and kept`);
      this.stopTake(room);
      return;
    }
    const lostAt = room.away.since;
    this._noLongerAway(room);
    for (const [h, t] of this.tokens) if (t.code === room.code && t.co) this.tokens.delete(h);
    const token = this._mint(room.code, 'host', DAY_MS, co.name || '', '', co.tokenHash);
    room.handover = { at: this.now(), lostAt, by: co.tokenHash, name: co.name || '' };
    this._keep(room);
    co.conn.send({ type: 'take-over', token });
    this._broadcast(room, { type: 'handing-over', name: co.name || '' }, co.id);
  }

  _handBack(room) {
    room.handover = null;
    this._keep(room);
    const t = setTimeout(() => {
      if (room.handover) return;
      for (const [h, rec] of this.tokens) if (rec.code === room.code && rec.co) this.tokens.delete(h);
      this._keep(room);
    }, CO_LINK_AFTER_MS);
    if (t.unref) t.unref();
  }

  _admit(room, target) {
    target.admitted = true;
    if (target.tokenHash) { room.letIn.add(target.tokenHash); room.knock.delete(target.tokenHash); }
    this._keep(room);
    if (room.recording) room.inTake.set(target.id, inTakeRow(target, this.now()));
    target.conn.send({ type: 'admitted' });
    this._broadcast(room, { type: 'peer-update', peer: this._peerView(target) });
    this.emit('admitted', room, target);
  }

  _unshare(room, peer) {
    const was = room.share.sharing === peer.id;
    if (was) room.share.sharing = null;
    if (!was && !(peer.id in room.share.allowed)) return;
    delete room.share.allowed[peer.id];
    peer.sharing = false;
    this._broadcast(room, { type: 'share', share: room.share });
  }

  _drop(room, peer, code, reason) {
    room.peers.delete(peer.id);
    try { peer.conn.close(code, reason); } catch {}
    this._broadcast(room, { type: 'peer-left', id: peer.id }, peer.id);
  }

  _seatsView(room) {
    return room.seats.filter((x) => !x.shared).map((x) => ({ id: x.id, name: x.name, withdrawn: x.withdrawn, viaOpen: !!x.viaOpen }));
  }

  _peerView(p) {
    return { id: p.id, name: p.name, tagline: p.tagline || '', colour: p.colour || '', hand: !!p.hand, zoom: Number(p.zoom) || 1, seat: p.seat, seatId: p.seatId || '', micOff: !!p.micOff, ready: p.ready, admitted: p.admitted, cam: p.cam, sharing: p.sharing, moderator: !!p.moderator, screener: !!p.screener, coHost: Boolean(p.co || p.coNamed) };
  }
  _roomView(room) {
    return {
      code: room.code,
      sessionTitle: room.sessionTitle,
      recording: room.recording,
      open: room.open,
      startedAt: room.startedAt,
      stoppedAt: room.stoppedAt,
      serverNow: this.now(),
      peers: [...room.peers.values()].map((p) => this._peerView(p)),
      markers: room.markers,
      controls: room.controls,
      recordingId: room.recordingId,
      look: room.look,
      chatShown: room.chatShown,
      chatLeft: this._chatLeft(room),
      banners: room.banners,
      logo: room.logo || '',
      share: room.share,
      blocked: room.blocked,
      theme: room.theme,
      seats: this._seatsView(room),
      openLink: this._openView(room),
      handover: room.handover ? { name: room.handover.name || '' } : null,
    };
  }

  _broadcast(room, msg, exceptId) {
    const s = JSON.stringify(msg);
    for (const p of room.peers.values()) if (p.id !== exceptId) p.conn.send(s);
  }
  _to(room, id, msg) {
    const p = room.peers.get(id);
    if (p) p.conn.send(JSON.stringify(msg));
  }

  _handle(room, peer, msg) {
    room.lastSeen = this.now();
    const canDirect = peer.seat === 'host' || (peer.seat === 'producer' && peer.admitted);
    switch (msg.type) {
      case 'ping':
        peer.conn.send({ type: 'pong', sent: msg.sent, now: this.now() });
        return;
      case 'name': {
        const name = String(msg.name || '').trim().slice(0, LIMIT.greenRoomName);
        peer.name = name;
        if (typeof msg.tagline === 'string') peer.tagline = msg.tagline.trim().slice(0, TAGLINE_MAX);
        if (room.inTake.has(peer.id)) room.inTake.get(peer.id).name = name;
        this._broadcast(room, { type: 'peer-update', peer: this._peerView(peer) });
        return;
      }
      case 'zoom':
        peer.zoom = Math.min(3, Math.max(1, Number(msg.zoom) || 1));
        this._broadcast(room, { type: 'peer-update', peer: this._peerView(peer) });
        return;
      case 'hand':
        peer.hand = !!msg.up;
        this._broadcast(room, { type: 'peer-update', peer: this._peerView(peer) });
        return;
      case 'ready':
        peer.ready = !!msg.ready;
        this._broadcast(room, { type: 'peer-update', peer: this._peerView(peer) });
        if (peer.ready && peer.seat === 'guest' && !peer.admitted && !room.blocked) {
          const seat = room.seats.find((s) => s.tokenHash === peer.tokenHash && !s.withdrawn);
          if (seat && seat.direct) this._admit(room, peer);
        }
        return;
      case 'preview':
        this._onPreview(room, peer, msg);
        return;
      case 'cam':
        peer.cam = !!msg.on;
        this._broadcast(room, { type: 'peer-update', peer: this._peerView(peer) });
        return;
      case 'mic':
        peer.micOff = !!msg.off;
        this._broadcast(room, { type: 'peer-update', peer: this._peerView(peer) });
        return;
      case 'admit': {
        if (peer.seat !== 'host') throw new Error('only the main host lets people in');
        const target = room.peers.get(String(msg.peer || ''));
        if (!target || target.admitted) return;
        this._admit(room, target);
        return;
      }
      case 'refuse': {
        if (peer.seat !== 'host') throw new Error('only the main host turns people away');
        const target = room.peers.get(String(msg.peer || ''));
        if (!target || target.seat === 'host' || (target.seat === 'producer' && target.admitted)) return;
        this._drop(room, target, 4005, 'the main host did not let you in');
        return;
      }
      case 'seat': {
        if (peer.seat !== 'host') throw new Error('only the main host makes links');
        const made = this.inviteSeat(room, msg.name);
        peer.conn.send({ type: 'seat-made', seat: { id: made.seat.id, name: made.seat.name, withdrawn: false }, token: made.token });
        this._broadcast(room, { type: 'seats', seats: this._seatsView(room) });
        return;
      }
      default:
        return this._handleSeats(room, peer, msg, canDirect);
    }
  }

  _handleSeats(room, peer, msg, canDirect) {
    switch (msg.type) {
      case 'open-link': {
        if (peer.seat !== 'host') throw new Error('only the main host opens the room to anybody');
        if (room.blocked) throw new Error(say.key('the session is blocked'));
        const made = this.openLink(room, msg.limit);
        peer.conn.send({ type: 'open-link-made', token: made.token, openLink: made.view });
        this._broadcast(room, { type: 'open-link', openLink: made.view });
        return;
      }
      case 'open-link-close': {
        if (peer.seat !== 'host') throw new Error('only the main host closes the open link');
        this._broadcast(room, { type: 'open-link', openLink: this.closeOpenLink(room) });
        return;
      }
      case 'seat-withdraw': {
        if (peer.seat !== 'host') throw new Error('only the main host withdraws a link');
        this.withdrawSeat(room, String(msg.id || ''));
        this._broadcast(room, { type: 'seats', seats: this._seatsView(room) });
        return;
      }
      case 'remove':
        this._removePerson(room, peer, msg);
        return;
      case 'block-person':
        this._blockPerson(room, peer, msg);
        return;
      case 'lower-hand': {
        if (peer.seat !== 'host') throw new Error('only the main host lowers a hand');
        const target = room.peers.get(String(msg.peer || ''));
        if (!target || !target.hand) return;
        target.hand = false;
        this._broadcast(room, { type: 'peer-update', peer: this._peerView(target) });
        return;
      }
      case 'block': {
        if (peer.seat !== 'host') throw new Error('only the main host blocks the session');
        this.blockRoom(room);
        this._broadcast(room, { type: 'blocked' });
        this._broadcast(room, { type: 'seats', seats: this._seatsView(room) });
        return;
      }
      default:
        return this._handleLook(room, peer, msg, canDirect);
    }
  }

  _handleLook(room, peer, msg, canDirect) {
    switch (msg.type) {
      case 'look':
        this._setLook(room, peer, msg);
        return;
      case 'banners':
        this._setBanners(room, peer, msg);
        return;
      case 'my-colour': {
        if (peer.seat !== 'host' && room.banners.mode !== 'guests') throw new Error(say.key('the main host is choosing the colors'));
        if (!/^#[0-9a-fA-F]{6}$/.test(String(msg.colour || ''))) return;
        const target = peer.seat === 'host' && msg.peer ? room.peers.get(String(msg.peer)) : peer;
        if (!target) return;
        target.colour = String(msg.colour);
        this._broadcast(room, { type: 'peer-update', peer: this._peerView(target) });
        return;
      }
      case 'share-allow': {
        if (!canDirect) throw new Error('only the main host arms screen sharing');
        const target = room.peers.get(String(msg.peer || ''));
        if (!target) return;
        room.share.allowed[target.id] = !!msg.allowed;
        if (!msg.allowed && room.share.sharing === target.id) room.share.sharing = null;
        this._broadcast(room, { type: 'share', share: room.share });
        return;
      }
      case 'co-host': {
        if (peer.seat !== 'host' || peer.co) throw new Error('only the main host names a co-host');
        const target = room.peers.get(String(msg.peer || ''));
        if (!target || target.seat !== 'guest' || !target.admitted || !target.tokenHash) return;
        this._nameCoHost(room, msg.on ? target.tokenHash : (room.coHost === target.tokenHash ? '' : room.coHost));
        return;
      }
      case 'chat-screen': {
        if (!canDirect && !peer.screener) throw new Error('only the main host puts chat on screen');
        const line = msg.line && typeof msg.line === 'object' ? { name: liveState.cleanName(msg.line.name), text: liveState.cleanText(msg.line.text) } : null;
        room.chatShown = line && line.name && line.text ? line : null;
        this._chatTimer(room, true);
        return;
      }
      case 'chat-screen-hold': {
        if (!canDirect && !peer.screener) throw new Error('only the main host holds chat on screen');
        if (!room.chatShown) return;
        this._chatTimer(room, !msg.on);
        return;
      }
      case 'chat-screen-end': {
        if (!canDirect && !peer.screener) throw new Error('only the main host ends chat on screen');
        if (!room.chatShown || !room.chatUntil || this.now() < room.chatUntil - 1000) return;
        room.chatShown = null;
        this._chatTimer(room, false);
        return;
      }
      case 'chat-screen-allow': {
        if (peer.seat !== 'host') throw new Error('only the main host lets a host put chat on screen');
        const target = room.peers.get(String(msg.peer || ''));
        if (!target || target.seat !== 'guest' || !target.tokenHash) return;
        if (msg.allowed) room.screeners.add(target.tokenHash);
        else room.screeners.delete(target.tokenHash);
        for (const p of room.peers.values()) if (p.tokenHash === target.tokenHash) p.screener = !!msg.allowed;
        this._keep(room);
        this._broadcast(room, { type: 'peer-update', peer: this._peerView(target) });
        return;
      }
      case 'moderate-allow': {
        if (peer.seat !== 'host') throw new Error('only the main host gives out chat moderation');
        const target = room.peers.get(String(msg.peer || ''));
        if (!target || target.seat !== 'guest' || !target.tokenHash) return;
        if (msg.allowed) room.moderators.add(target.tokenHash);
        else room.moderators.delete(target.tokenHash);
        for (const p of room.peers.values()) if (p.tokenHash === target.tokenHash) p.moderator = !!msg.allowed;
        this._to(room, target.id, { type: 'moderation', on: !!msg.allowed });
        this._broadcast(room, { type: 'peer-update', peer: this._peerView(target) });
        this.emit('moderation', room);
        return;
      }
      default:
        return this._handleShare(room, peer, msg, canDirect);
    }
  }

  _onPreview(room, peer, msg) {
    if (peer.seat !== 'guest' || peer.admitted || !peer.ready) return;
    const image = typeof msg.image === 'string' ? msg.image : '';
    if (image.length > PREVIEW_MAX || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(image)) return;
    const now = this.now();
    if (now - (peer.previewAt || 0) < PREVIEW_EVERY_MS) return;
    peer.previewAt = now;
    const out = JSON.stringify({ type: 'preview', id: peer.id, image });
    for (const p of room.peers.values()) if (p.seat === 'host') p.conn.send(out);
  }

  _removePerson(room, peer, msg) {
    if (peer.seat !== 'host') throw new Error('only the main host removes people');
    const target = room.peers.get(String(msg.peer || ''));
    if (!target || target.seat === 'host') return;
    if (target.tokenHash) {
      room.letIn.delete(target.tokenHash);
      const seat = room.seats.find((x) => x.tokenHash === target.tokenHash);
      if (seat) delete seat.direct;
      if (target.seat === 'producer') room.knock.add(target.tokenHash);
      if (room.moderators.delete(target.tokenHash)) this.emit('moderation', room);
      room.screeners.delete(target.tokenHash);
      if (room.coHost === target.tokenHash) this._nameCoHost(room, '');
    }
    this._unshare(room, target);
    this._drop(room, target, 4006, 'the main host removed you');
  }

  _blockPerson(room, peer, msg) {
    if (peer.seat !== 'host') throw new Error('only the main host blocks people');
    const target = room.peers.get(String(msg.peer || ''));
    if (!target || target.seat === 'host') return;
    const own = room.seats.some((x) => x.tokenHash === target.tokenHash);
    if (own) this.barLink(room, target.tokenHash);
    if (target.tokenHash && room.coHost === target.tokenHash) this._nameCoHost(room, '');
    for (const p of [...room.peers.values()]) {
      if (p === target || (own && p.tokenHash === target.tokenHash)) { this._unshare(room, p); this._drop(room, p, 4007, 'the main host blocked you'); }
    }
    this._broadcast(room, { type: 'seats', seats: this._seatsView(room) });
  }

  _setLook(room, peer, msg) {
    if (peer.seat !== 'host') throw new Error('only the main host changes the look');
    const L = room.look;
    if (msg.layout === 'grid' || msg.layout === 'spotlight' || msg.layout === 'columns') L.layout = msg.layout;
    if ('spotlight' in msg) L.spotlight = msg.spotlight && room.peers.has(String(msg.spotlight)) ? String(msg.spotlight) : null;
    if ('speaker' in msg) L.speaker = msg.speaker && room.peers.has(String(msg.speaker)) ? String(msg.speaker) : null;
    if (typeof msg.lowerThirds === 'boolean') L.lowerThirds = msg.lowerThirds;
    if (msg.backdrop && ['colour', 'picture', 'pattern'].includes(msg.backdrop.kind)) {
      L.backdrop = { kind: msg.backdrop.kind, value: String(msg.backdrop.value || '').slice(0, 200) };
    }
    if (msg.title && typeof msg.title === 'object') L.title = look.cleanTitle({ ...(L.title || look.titleDefaults()), ...msg.title });
    this._broadcast(room, { type: 'look', look: L });
  }

  _setBanners(room, peer, msg) {
    if (peer.seat !== 'host') throw new Error('only the main host sets the banners');
    const b = room.banners;
    if (msg.mode === 'one' || msg.mode === 'each' || msg.mode === 'guests') b.mode = msg.mode;
    if (/^#[0-9a-fA-F]{6}$/.test(String(msg.colour || ''))) b.colour = String(msg.colour);
    if (b.mode === 'each') {
      let n = 0;
      for (const p of room.peers.values()) { if (p.seat === 'producer') continue; p.colour = PALETTE[1 + (n % (PALETTE.length - 1))]; n += 1; }
    } else if (b.mode === 'one') {
      for (const p of room.peers.values()) p.colour = '';
    }
    this._broadcast(room, { type: 'banners', banners: b });
    this._broadcast(room, { type: 'seats', seats: this._seatsView(room) });
    for (const p of room.peers.values()) this._broadcast(room, { type: 'peer-update', peer: this._peerView(p) });
  }

  _handleShare(room, peer, msg, canDirect) {
    switch (msg.type) {
      case 'share': {
        if (!msg.on) {
          if (room.share.sharing === peer.id || peer.seat === 'host') {
            const who = room.peers.get(room.share.sharing);
            if (who && who.id !== peer.id) who.conn.send({ type: 'share-stop' });
            room.share.sharing = null;
          }
        } else {
          if (peer.seat !== 'host' && !room.share.allowed[peer.id]) throw new Error(say.key('the main host has not turned sharing on for you'));
          room.share.sharing = peer.id;
        }
        for (const p of room.peers.values()) p.sharing = room.share.sharing === p.id;
        this._broadcast(room, { type: 'share', share: room.share });
        return;
      }
      case 'signal':
        if (typeof msg.to !== 'string' || !room.peers.has(msg.to)) return;
        if (!peer.admitted) return;
        if (peer.seat === 'guest' && room.peers.get(msg.to).seat !== 'host') return;
        this._to(room, msg.to, { type: 'signal', from: peer.id, data: msg.data });
        return;
      case 'open':
        if (peer.seat !== 'host') throw new Error('only the main host opens the room');
        if (room.open) return;
        room.open = true;
        this._keep(room);
        this._broadcast(room, { type: 'open' });
        return;
      case 'record':
        if (peer.seat !== 'host') throw new Error('only the main host records');
        if (room.recording) return;
        room.recording = true;
        room.open = true;
        room.startedAt = this.now();
        room.stoppedAt = null;
        room.markers = [];
        room.inTake = new Map();
        for (const p of room.peers.values()) if (p.admitted) room.inTake.set(p.id, inTakeRow(p, room.startedAt));
        this._broadcast(room, { type: 'record', at: room.startedAt });
        this.emit('record', room);
        return;
      case 'stop':
        if (peer.seat !== 'host') throw new Error('only the main host stops');
        this.stopTake(room);
        return;
      default:
        return this._handleTake(room, peer, msg, canDirect);
    }
  }

  stopTake(room) {
    if (!room.recording) return;
    room.recording = false;
    room.stoppedAt = this.now();
    this.emit('stop', room, this.takeSnapshot(room));
    this._broadcast(room, { type: 'stop', at: room.stoppedAt, recordingId: room.recordingId });
  }

  _handleTake(room, peer, msg, canDirect) {
    switch (msg.type) {
      case 'mark': {
        if (!canDirect) throw new Error('only the main host or producer marks');
        if (!room.recording) return;
        const t = Number.isFinite(msg.t) ? Math.max(0, msg.t) : this.now() - room.startedAt;
        const label = String(msg.label || '').trim().slice(0, LABEL_MAX);
        const kind = msg.kind === 'note' ? 'note' : 'chapter';
        room.markers.push({ t: Math.round(t), label, kind, by: peer.name || peer.seat, serverT: this.now() - room.startedAt });
        this._broadcast(room, { type: 'marks', markers: room.markers });
        return;
      }
      case 'relabel': {
        if (!canDirect) throw new Error('only the main host or producer relabels');
        if (!Number.isInteger(msg.i) || msg.i < 0 || msg.i >= room.markers.length) return;
        const m = room.markers[msg.i];
        if (!m) return;
        m.label = String(msg.label || '').trim().slice(0, LABEL_MAX);
        this._broadcast(room, { type: 'marks', markers: room.markers });
        this.emit('marks', room);
        return;
      }
      default:
        return this._handleReport(room, peer, msg, canDirect);
    }
  }

  _handleReport(room, peer, msg, canDirect) {
    switch (msg.type) {
      case 'control': {
        if (!canDirect) throw new Error('only the main host or producer controls');
        const target = room.peers.get(String(msg.peer || ''));
        if (!target) return;
        if (msg.cue) { this._to(room, target.id, { type: 'cue', from: peer.name || peer.seat }); return; }
        const c = room.controls[target.id] || { muted: false, level: 1, noise: true };
        if (typeof msg.muted === 'boolean') c.muted = msg.muted;
        if (Number.isFinite(msg.level)) c.level = Math.min(2, Math.max(0, msg.level));
        if (typeof msg.noise === 'boolean') c.noise = msg.noise;
        room.controls[target.id] = c;
        this._broadcast(room, { type: 'control', peer: target.id, ...c });
        return;
      }
      case 'uploaded':
        this._broadcast(room, { type: 'uploaded', peer: peer.id, mediaId: msg.mediaId || null }, peer.id);
        return;
      case 'short': {
        const seconds = Number(msg.seconds);
        if (!Number.isFinite(seconds) || seconds <= 0) return;
        this._broadcast(room, { type: 'short', peer: peer.id, seconds: Math.round(seconds) }, peer.id);
        return;
      }
      default:
        return;
    }
  }

  takeSnapshot(room) {
    return {
      accountId: room.accountId,
      sessionId: room.sessionId,
      sessionTitle: room.sessionTitle,
      roomCode: room.code,
      startedAt: room.startedAt,
      stoppedAt: room.stoppedAt,
      durationMs: room.stoppedAt - room.startedAt,
      seats: (() => {
        const people = new Map();
        for (const [id, p] of room.inTake.entries()) {
          const key = p.tokenHash || id;
          const had = people.get(key);
          if (had) { had.peerIds.push(id); had.upKeys.push(p.upKey); had.joinedAtMs = Math.min(had.joinedAtMs, p.joinedAt - room.startedAt); continue; }
          people.set(key, { peerId: id, peerIds: [id], name: p.name, seat: p.seat, joinedAtMs: p.joinedAt - room.startedAt, tokenHash: p.tokenHash || '', linkHash: p.linkHash || '', upKeys: [p.upKey] });
        }
        return [...people.values()];
      })(),
      markers: room.markers.slice(),
      controls: { ...room.controls },
      look: JSON.parse(JSON.stringify(room.look)),
    };
  }

  close() {
    clearInterval(this.sweeper);
    for (const room of this.rooms.values()) {
      this._noLongerAway(room);
      for (const p of room.peers.values()) p.conn.close(1001, 'server closing');
    }
  }
}

module.exports = { PALETTE, Signal, SEATS, MAX_PEERS, OPEN_MAX, NAME_MAX, HANDOVER_MS, LASTING_MS };
