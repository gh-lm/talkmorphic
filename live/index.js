'use strict';

const { say } = require('../lib/say');
const fs = require('node:fs');
const path = require('node:path');
const state = require('./state');
const { Hub, view } = require('./hub');
const watch = require('./watch');
const room = require('./room');
const stamp = require('../lib/stamp');
const sessionLib = require('../lib/session');
const { readRaw } = require('../lib/body');

const WEB = path.join(__dirname, 'web');
const HOST_GRACE_MS = 90 * 1000;

const send = (res, status, body, type = 'application/json; charset=utf-8') => {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(buf);
  return true;
};
const html = (res, body, status = 200) => send(res, status, body, 'text/html; charset=utf-8');

async function readJson(req, limit = 16 * 1024) {
  try { return JSON.parse((await readRaw(req, limit, { drain: false })).toString('utf8') || '{}'); } catch { return {}; }
}


async function handleSession(ctx, req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname.replace(/\/+$/, '') || '/';
  if (p !== '/live' && !p.startsWith('/live/')) return false;

  const asset = req.method === 'GET' && /^\/live\/assets\/(watch|offair)\.js$/.exec(p);
  if (asset) {
    let body;
    try { body = fs.readFileSync(path.join(WEB, `${asset[1]}.js`)); } catch { return send(res, 404, { error: 'not found' }); }
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': stamp.live().cache(req.url) });
    res.end(body);
    return true;
  }
  const session = sessionLib.get(ctx.store);
  const live = state.get(ctx.store, session);
  if (req.method === 'GET' && p === '/live') return html(res, watch.watchPage(session, { live }));
  if (req.method === 'GET' && p === '/live/view') return html(res, watch.viewPage(session, { live }));
  return false;
}


function whoInRoom(ctx, url) {
  const { signal } = ctx;
  const code = url.searchParams.get('code') || '';
  const token = url.searchParams.get('t') || '';
  if (!token) return null;
  const found = signal && signal.checkToken(token, code || undefined);
  if (!found) return null;
  const r = signal.room(found.code);
  if (!r) return null;
  return { seat: found.seat, code: found.code, name: found.name || '' };
}

function guestPanel(ctx, res, url, who) {
  const { store, signal, basePath } = ctx;
  const t = url.searchParams.get('t') || '';
  if (!who || who.seat !== 'guest' || !signal.mayModerate(t, who.code)) return send(res, 403, { error: 'the main host has not given you the chat' });
  const session = sessionLib.get(store);
  const live = state.get(store, session);
  return send(res, 200, {
    card: room.panel({ seat: 'moderator', live, addresses: null }),
    tail: room.tail({ basePath, sessionId: session.id, seat: 'moderator', name: who.name, addresses: null, live }),
  });
}

function scheduleTurns(ctx, session) {
  for (const t of ctx.turns) clearTimeout(t);
  ctx.turns = [];
  const p = state.phase(state.get(ctx.store, session));
  for (const ms of [p.countdownIn, p.startsIn]) {
    if (!(ms > 0)) continue;
    const t = setTimeout(() => ctx.hub.changed(sessionLib.get(ctx.store)), ms + 50);
    if (t.unref) t.unref();
    ctx.turns.push(t);
  }
}

function hostAction(ctx, res, what, who, body, session) {
  const { store, signal, hub } = ctx;
  if (what === 'on') {
    const out = state.goLive(store, session, { roomCode: who.code });
    if (out.problem) return send(res, 409, { error: say(out.problem) });
    hub.changed(session);
    scheduleTurns(ctx, session);
    return send(res, 200, { on: true, live: view(out.live) });
  }
  if (what === 'off') {
    const r = signal && signal.room(who.code);
    const out = state.goOff(store, session, { recordingId: (r && r.recordingId) || null });
    if (out.live.recordingId) state.attachRecording(store, session.id, out.live.recordingId);
    hub.changed(session);
    scheduleTurns(ctx, session);
    return send(res, 200, { on: false, live: view(out.live) });
  }
  if (what === 'countdown') {
    const out = state.setCountdown(store, session, { on: body.on, minutes: body.minutes });
    if (out.problem) return send(res, 409, { error: say(out.problem) });
    return send(res, 200, { on: out.live.countdownOn, minutes: out.live.countdown });
  }
  if (what === 'chat') {
    const out = state.setChat(store, session, body.chat !== false);
    hub.changed(session);
    return send(res, 200, { chat: state.chatOn(out.live) });
  }
  if (what === 'next') {
    const out = state.setNextAt(store, session, body.nextAt);
    if (out.problem) return send(res, 409, { error: say(out.problem) });
    hub.changed(session);
    scheduleTurns(ctx, session);
    return send(res, 200, { nextAt: out.live.nextAt });
  }
  return send(res, 404, { error: 'not found' });
}

async function handleRoom(ctx, req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname.replace(/\/+$/, '');
  if (!p.startsWith(`${ctx.basePath}/live/`)) return false;
  const what = p.slice(`${ctx.basePath}/live/`.length);

  const who = whoInRoom(ctx, url);
  if (what === 'panel' && req.method === 'GET') return guestPanel(ctx, res, url, who);
  if (!who || who.seat !== 'host') return send(res, 403, { error: 'the main host alone decides this' });
  const session = sessionLib.get(ctx.store);
  if (req.method !== 'POST') return send(res, 405, { error: 'post it' });
  return hostAction(ctx, res, what, who, await readJson(req), session);
}

function addressesFor(publicUrl) {
  const origin = String(publicUrl() || '').replace(/\/+$/, '');
  return { watch: `${origin}/live`, view: `${origin}/live/view` };
}

function roomPanel(ctx, { seat, name = '', sessionTitle = '' }) {
  if (seat !== 'host' && seat !== 'producer') return null;
  const { store, basePath } = ctx;
  const session = sessionLib.get(store);
  const live = state.get(store, session);
  const addresses = addressesFor(ctx.publicUrl);
  return {
    card: room.panel({ seat, live, addresses, sessionTitle }),
    tail: room.tail({ basePath, sessionId: session.id, seat, name, addresses, live, clock: session.clock }),
  };
}

function panelScript() {
  try { return fs.readFileSync(path.join(WEB, 'live.js')); } catch { return null; }
}

function createLive({
  store,
  signal = null,
  basePath = '/studio',
  iceServers = () => [],
  publicUrl = () => '',
  later = setTimeout,
} = {}) {
  if (!store) throw new Error('the live half needs the sealed store');

  const roomSeat = (code, token) => {
    const found = signal ? signal.checkToken(token, code) : null;
    if (!found || found.seat !== 'guest') return found;
    return signal.mayModerate(token, code) ? { ...found, seat: 'moderator' } : null;
  };
  const sessionFor = (id) => (id === sessionLib.ID ? sessionLib.get(store) : null);
  const hub = new Hub({ store, sessionFor, roomSeat, iceServers });

  if (signal && signal.on) signal.on('moderation', () => hub.recheckModerators());

  const ctx = { store, signal, basePath, publicUrl, hub, turns: [] };
  scheduleTurns(ctx, sessionLib.get(store));
  let gone = null;
  hub.on('host-back', () => { clearTimeout(gone); gone = null; });
  hub.on('host-gone', () => {
    clearTimeout(gone);
    gone = later(() => {
      gone = null;
      const session = sessionLib.get(store);
      if (!state.get(store, session).on) return;
      state.goOff(store, session);
      hub.changed(session);
      scheduleTurns(ctx, session);
    }, HOST_GRACE_MS);
    if (gone && gone.unref) gone.unref();
  });
  return {
    hub, state,
    handleSession: (req, res) => handleSession(ctx, req, res),
    handleRoom: (req, res) => handleRoom(ctx, req, res),
    handleUpgrade: (req, socket, head) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname !== '/live/ws') return false;
      return hub.handleUpgrade(req, socket, head, url);
    },
    roomPanel: (opts) => roomPanel(ctx, opts),
    panelScript,
    addressesFor: () => addressesFor(publicUrl),
    close: () => { for (const t of ctx.turns) clearTimeout(t); clearTimeout(gone); hub.close(); },
  };
}

module.exports = { createLive, state };
