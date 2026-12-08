'use strict';

const { say } = require('../lib/say');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const ws = require('../studio/ws');
const pace = require('../lib/pace');
const { clientOf } = require('../lib/client');
const state = require('./state');

const VIEWERS_MAX = 500;
const ROOM_SEATS = new Set(['host', 'producer', 'moderator']);
const HISTORY = 60;

const id = (n = 9) => crypto.randomBytes(n).toString('base64url');

class Hub extends EventEmitter {
  constructor({ store, sessionFor, roomSeat = () => null, iceServers = () => [], now = Date.now } = {}) {
    super();
    this.store = store;
    this.sessionFor = sessionFor;
    this.roomSeat = roomSeat;
    this.iceServers = iceServers;
    this.now = now;
    this.rooms = new Map();
  }

  roomOf(sessionId) {
    if (!this.rooms.has(sessionId)) this.rooms.set(sessionId, { viewers: new Map(), seats: new Map(), chatters: new Map() });
    return this.rooms.get(sessionId);
  }

  watching(sessionId) {
    const room = this.rooms.get(sessionId);
    return room ? room.viewers.size : 0;
  }

  _all(sessionId) {
    const room = this.roomOf(sessionId);
    return [...room.viewers.values(), ...room.seats.values()];
  }
  _send(sessionId, msg, exceptId = null) {
    const line = JSON.stringify(msg);
    for (const p of this._all(sessionId)) if (p.id !== exceptId) p.conn.send(line);
  }
  _to(sessionId, peerId, msg) {
    const p = this.roomOf(sessionId).viewers.get(peerId) || this.roomOf(sessionId).seats.get(peerId);
    if (p) p.conn.send(JSON.stringify(msg));
  }
  _hosts(sessionId) {
    return [...this.roomOf(sessionId).seats.values()].filter((p) => p.seat === 'host');
  }
  _countChanged(sessionId) {
    this._send(sessionId, { type: 'watching', n: this.watching(sessionId) });
  }

  handleUpgrade(req, socket, head, url) {
    const sessionId = url.searchParams.get('session') || '';
    const session = this.sessionFor(sessionId);
    if (!session) return this._refuse(socket, 404);
    const code = url.searchParams.get('code') || '';
    const token = url.searchParams.get('t') || '';
    let seat = 'viewer';
    let auth = null;
    if (token) {
      const found = this.roomSeat(code, token);
      if (!found || !ROOM_SEATS.has(found.seat)) return this._refuse(socket, 403);
      seat = found.seat;
      auth = { code, token };
    }
    const room = this.roomOf(session.id);
    if (seat === 'viewer' && room.viewers.size >= VIEWERS_MAX) return this._refuse(socket, 503);
    const conn = ws.accept(req, socket, head);
    if (!conn) return false;
    this._attach(session, seat, conn, auth, clientOf(req));
    return true;
  }

  _refuse(socket, status) {
    const words = { 403: 'Forbidden', 404: 'Not Found', 503: 'Service Unavailable' }[status] || 'Bad Request';
    try {
      socket.write(`HTTP/1.1 ${status} ${words}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    } catch { }
    return false;
  }

  _attach(session, seat, conn, auth = null, ip = '') {
    const room = this.roomOf(session.id);
    const peer = { id: id(6), seat, name: '', conn, joinedAt: this.now(), auth, ip };
    (seat === 'viewer' ? room.viewers : room.seats).set(peer.id, peer);
    if (seat === 'viewer' && conn.parser) conn.parser.maxBytes = 32 << 10;

    conn.on('message', (raw, isBinary) => {
      if (isBinary) return;
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;
      try { this._handle(session, peer, msg); } catch (err) { conn.send({ type: 'problem', reason: err.message }); }
    });
    conn.on('close', () => {
      const bag = seat === 'viewer' ? room.viewers : room.seats;
      if (bag.get(peer.id) !== peer) return;
      bag.delete(peer.id);
      if (room.chatters.get(peer.ip) === peer.id) room.chatters.delete(peer.ip);
      if (seat === 'viewer') {
        for (const h of this._hosts(session.id)) h.conn.send(JSON.stringify({ type: 'viewer-left', id: peer.id }));
      }
      if (seat === 'host' && !this._hosts(session.id).length) this.emit('host-gone', session.id);
      this._countChanged(session.id);
    });
    if (seat === 'host') this.emit('host-back', session.id);

    const live = state.get(this.store, session);
    conn.send({
      type: 'hello',
      id: peer.id,
      seat,
      live: view(live, this.now()),
      iceServers: this.iceServers(),
      watching: this.watching(session.id),
      messages: state.chatOn(live) ? state.messages(this.store, session.id, { airId: live.airId }).slice(-HISTORY).map(line) : [],
    });
    if (seat === 'viewer' && this._airing(session)) for (const h of this._hosts(session.id)) h.conn.send(JSON.stringify({ type: 'viewer', id: peer.id }));
    this._countChanged(session.id);
  }

  _handle(session, peer, msg) {
    const fromRoom = ROOM_SEATS.has(peer.seat) && (peer.seat !== 'moderator' || this._mayModerate(peer));
    switch (msg.type) {
      case 'ping':
        peer.conn.send({ type: 'pong', sent: msg.sent });
        return;
      case 'name':
        peer.name = state.cleanName(msg.name);
        return;
      case 'say': return this._say(session, peer, msg, fromRoom);
      case 'react': return this._react(session, peer, msg);
      case 'pin': {
        if (!fromRoom) throw new Error('only the room pins a message');
        const out = state.pin(this.store, session, String(msg.id || ''), msg.on !== false);
        if (out.problem) { peer.conn.send({ type: 'problem', reason: out.problem }); return; }
        this._send(session.id, { type: 'pinned', message: line(out.message) });
        return;
      }
      case 'hide': {
        if (!fromRoom) throw new Error('only the room hides a message');
        const out = state.hide(this.store, session, String(msg.id || ''), msg.on !== false);
        if (out.problem) { peer.conn.send({ type: 'problem', reason: out.problem }); return; }
        this._send(session.id, { type: 'hidden', id: out.message.id, on: out.message.hidden });
        return;
      }
      case 'block': {
        if (!fromRoom) throw new Error('only the room stops a name');
        const name = state.cleanName(msg.name);
        const out = msg.on === false ? state.unblock(this.store, session, name) : state.block(this.store, session, name, peer.name || peer.seat);
        if (out.problem) { peer.conn.send({ type: 'problem', reason: out.problem }); return; }
        this._send(session.id, { type: 'blocked', name, on: out.blocked });
        return;
      }
      case 'signal': return this._signal(session, peer, msg);
      default:
        return;
    }
  }

  _say(session, peer, msg, fromRoom) {
    const live = state.get(this.store, session);
    if (!state.chatOn(live)) { peer.conn.send({ type: 'problem', reason: say.key('Chat is off.') }); return; }
    if (peer.seat === 'viewer' && pace.limited('say', peer.id, { burst: 5, perHour: 300 })) { peer.conn.send({ type: 'problem', reason: say.key('Too many messages. Wait a moment.') }); return; }
    if (peer.seat === 'viewer' && peer.ip) {
      const room = this.roomOf(session.id);
      const holder = room.chatters.get(peer.ip);
      if (holder && holder !== peer.id && room.viewers.has(holder)) { peer.conn.send({ type: 'problem', reason: say.key('Chat is open on another page.') }); return; }
      room.chatters.set(peer.ip, peer.id);
    }
    if (peer.seat === 'moderator') { peer.conn.send({ type: 'problem', reason: say.key('Moderators cannot post.') }); return; }
    const said = state.say(this.store, session, {
      airId: live.airId,
      name: fromRoom ? (state.cleanName(msg.name) || (peer.seat === 'host' ? 'Main Host' : 'Producer')) : (peer.name || state.cleanName(msg.name)),
      text: msg.text,
      seat: peer.seat === 'viewer' ? 'visitor' : peer.seat,
      by: peer.id,
    });
    if (said.problem) { peer.conn.send({ type: 'problem', reason: said.problem }); return; }
    this._send(session.id, { type: 'said', message: line(said.message) }, peer.id);
    peer.conn.send({ type: 'said', message: line(said.message), mine: true });
  }

  _react(session, peer, msg) {
    if (!state.chatOn(state.get(this.store, session))) return;
    if (pace.limited('react', peer.ip || peer.id, { burst: 20, perHour: 600 })) return;
    const out = state.react(this.store, session, String(msg.id || ''), peer.id, String(msg.emoji || ''));
    if (out.problem) { peer.conn.send({ type: 'problem', reason: out.problem }); return; }
    this._send(session.id, { type: 'reacted', id: out.message.id, reactions: state.reactionCounts(out.message) });
  }

  _signal(session, peer, msg) {
    if (peer.seat !== 'host' && peer.seat !== 'viewer') return;
    if (!this._airing(session)) return;
    if (peer.seat === 'viewer') {
      if (pace.limited('signal', peer.id, { burst: 100, perHour: 3000 })) return;
      for (const h of this._hosts(session.id)) h.conn.send(JSON.stringify({ type: 'signal', from: peer.id, data: msg.data }));
      return;
    }
    const to = String(msg.to || '');
    if (!this.roomOf(session.id).viewers.has(to)) return;
    this._to(session.id, to, { type: 'signal', from: peer.id, data: msg.data });
  }

  _airing(session) {
    return state.phase(state.get(this.store, session), this.now()).phase === 'on';
  }

  _mayModerate(peer) {
    const found = peer.auth && this.roomSeat(peer.auth.code, peer.auth.token);
    return Boolean(found && found.seat === 'moderator');
  }

  recheckModerators() {
    for (const room of this.rooms.values()) {
      for (const p of [...room.seats.values()]) {
        if (p.seat !== 'moderator' || this._mayModerate(p)) continue;
        room.seats.delete(p.id);
        try { p.conn.close(4003, 'moderation withdrawn'); } catch { }
      }
    }
  }

  changed(session) {
    const live = state.get(this.store, session);
    this._send(session.id, { type: 'live', live: view(live, this.now()) });
    if (!live.on) for (const p of this.roomOf(session.id).viewers.values()) p.conn.send(JSON.stringify({ type: 'off' }));
  }

  close() {
    for (const room of this.rooms.values()) {
      for (const p of [...room.viewers.values(), ...room.seats.values()]) {
        try { p.conn.close(1001, 'server closing'); } catch { }
      }
    }
    this.rooms.clear();
  }
}

function line(m) {
  return { id: m.id, at: m.at, name: m.name, text: m.text, seat: m.seat, pinned: m.pinned, hidden: m.hidden, reactions: state.reactionCounts(m) };
}

function view(live, now = Date.now()) {
  const p = state.phase(live, now);
  return { on: p.phase === 'on', booked: p.phase === 'booked' || p.phase === 'countdown', phase: p.phase, startsIn: p.startsIn || 0, countdownIn: p.countdownIn || 0, startAt: live.startAt || '', chat: state.chatOn(live), startedAt: live.startedAt, nextAt: live.nextAt };
}

module.exports = { Hub, VIEWERS_MAX, HISTORY, line, view };
