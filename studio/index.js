'use strict';
const { createContext } = require('./context');
const { json } = require('./helpers');
const pageRoutes = require('./routes-pages');
const fileRoutes = require('./routes-files');
const { youtubeUpgrade } = require('./relay');

const TRACK_LIMIT = 4 * 1024 * 1024 * 1024;

const room = (name, n) => (m) => m.parts[0] === 'rooms' && m.parts[2] === name && (n === undefined || m.parts.length === n);
const ROUTES = [
  ['GET', (m) => m.parts[0] === 'assets', pageRoutes.assets],
  [null, (m, s) => s.live && m.parts[0] === 'live', pageRoutes.liveRoutes],
  ['POST', (m) => m.parts[0] === 'rooms' && m.parts.length === 1, pageRoutes.makeRoom],
  ['GET', (m) => m.parts[0] === 'j' && m.parts[1], pageRoutes.openLink],
  ['GET', (m) => m.parts[0] === 'r' && m.parts[1], pageRoutes.roomPage],
  ['GET', (m) => room('picture')(m) && m.parts[3], pageRoutes.picture],
  ['GET', (m) => room('play')(m) && m.parts[3], pageRoutes.play],
  ['POST', room('tracks', 3), fileRoutes.tracks],
  ['GET', room('unsent', 3), fileRoutes.unsent],
  ['GET', room('my-pieces', 3), fileRoutes.myPieces],
  ['GET', (m) => room('my-pieces', 4)(m) && m.parts[3], fileRoutes.myPiece],
  ['POST', room('mix', 3), fileRoutes.mix],
  ['POST', room('video', 3), fileRoutes.video],
  ['POST', room('close', 3), fileRoutes.close],
  ['GET', (m) => m.parts[0] === 'recordings' && m.parts[1] && m.parts.length === 2, fileRoutes.recording],
];

function createStudio({
  store,
  media,
  host = () => null,
  iceServers = [],
  basePath = '/studio',
  recordingsPath = '/recordings',
  roomsPath = '/room',
  trackLimit = TRACK_LIMIT,
  live = null,
  spawn = undefined,
  handoverMs = undefined,
} = {}) {
  if (!store) throw new Error('the studio needs the sealed store');
  if (!media) throw new Error('the studio needs the media store');
  const s = createContext({ store, media, host, iceServers, basePath, recordingsPath, roomsPath, trackLimit, live, spawn, handoverMs });

  async function handleRequest(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (!p.startsWith(basePath + '/') && p !== basePath) return false;
    const m = { parts: p.slice(basePath.length).split('/').filter(Boolean) };
    try {
      for (const [method, matches, handler] of ROUTES) {
        if ((method && req.method !== method) || !matches(m, s)) continue;
        if (await handler(s, req, res, url, m.parts) !== false) return true;
      }
      return json(res, 404, { error: 'not found' }), true;
    } catch (e) {
      return json(res, e.status || 500, { error: e.status ? e.message : 'something went wrong on our side' }), true;
    }
  }

  function handleUpgrade(req, socket, head) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === `${basePath}/youtube`) return youtubeUpgrade(s, req, socket, head, url);
    if (url.pathname !== `${basePath}/ws`) return false;
    return s.signal.handleUpgrade(req, socket, head);
  }

  const useLive = (it) => { s.live = it; return it; };

  return { signal: s.signal, store: s.store, media: s.media, openRoom: s.openRoom, oneRoom: s.oneRoom, theRoom: s.theRoom, endRoom: s.endRoom, handleRequest, handleUpgrade, useLive, close: () => { for (const r of [...s.relays.values()]) r.stop(); s.signal.close(); } };
}

module.exports = { createStudio };
