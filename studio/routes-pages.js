'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { MAX_PEERS } = require('./signal');
const { safeMime } = require('../lib/media');
const pages = require('./pages');
const youtube = require('./youtube');
const stamp = require('../lib/stamp');
const { send, json, html, serveStatic, cookieOf } = require('./helpers');

const WEB = path.join(__dirname, 'web');
const UI = path.join(__dirname, '..', 'ui');
const JS = 'text/javascript; charset=utf-8';
const ASSETS = {
  'studio.js': [path.join(WEB, 'studio.js'), JS],
  'style.css': [path.join(UI, 'css', 'style.css'), 'text/css; charset=utf-8'],
  'mixer.js': [path.join(WEB, 'mixer.js'), JS],
  'noise-worklet.js': [path.join(WEB, 'vendor', 'noise-worklet.js'), JS],
  'noise-worklet-license.txt': [path.join(WEB, 'vendor', 'LICENSE-noise-worklet.txt'), 'text/plain; charset=utf-8'],
  'steady.js': [path.join(WEB, 'steady.js'), JS],
  'splice.js': [path.join(WEB, 'splice.js'), JS],
  'tip.js': [path.join(UI, 'js', 'tip.js'), JS],
  'count.js': [path.join(UI, 'js', 'count.js'), JS],
  'say.js': [path.join(UI, 'js', 'say.js'), JS],
  'lang-pick.js': [path.join(UI, 'js', 'lang-pick.js'), JS],
};

const DEMO_DIR = path.join(__dirname, '..', 'demo');
const { PEOPLE: DEMO_PEOPLE } = require('../lib/demo');

function demoClip(s, req, res, clip) {
  if (!s.host(req) || !s.demoOn()) return json(res, 404, { error: 'not found' });
  let buf;
  try { buf = fs.readFileSync(path.join(DEMO_DIR, clip)); } catch { return json(res, 404, { error: 'not found' }); }
  const head = { 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff' };
  const r = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (!r || (!r[1] && !r[2])) return send(res, 200, buf, 'video/webm', head);
  const last = buf.length - 1;
  const start = r[1] ? Number(r[1]) : Math.max(0, buf.length - Number(r[2]));
  const end = r[1] && r[2] ? Math.min(Number(r[2]), last) : last;
  if (start > end) return send(res, 416, '', 'text/plain', { ...head, 'Content-Range': `bytes */${buf.length}` });
  return send(res, 206, buf.subarray(start, end + 1), 'video/webm', { ...head, 'Content-Range': `bytes ${start}-${end}/${buf.length}` });
}

function assets(s, req, res, url, parts) {
  const clip = DEMO_PEOPLE.find((d) => d.clip === parts[1]);
  if (clip) return demoClip(s, req, res, clip.clip);
  const known = Object.prototype.hasOwnProperty.call(ASSETS, parts[1]) ? ASSETS[parts[1]] : null;
  if (known) return serveStatic(res, known[0], known[1], req);
  if (parts[1] === 'live.js' && s.live) {
    const body = s.live.panelScript();
    if (!body) return json(res, 404, { error: 'not found' });
    return send(res, 200, body, JS, { 'Cache-Control': stamp.live().cache(req.url) });
  }
  return json(res, 404, { error: 'not found' });
}

async function liveRoutes(s, req, res) {
  return Boolean(await s.live.handleRoom(req, res));
}

function makeRoom(s, req, res) {
  if (!s.host(req)) return json(res, 401, { error: 'sign in first' });
  const made = s.openRoom();
  const link = (t) => `${s.basePath}/r/${made.code}?t=${t}`;
  return json(res, 200, { code: made.code, host: link(made.hostToken), guest: link(made.guestToken), producer: link(made.producerToken) });
}

const secure = (req) => (req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? '; Secure' : '');

function openLink(s, req, res, url, parts) {
  const { signal, basePath } = s;
  const code = parts[1];
  const t = url.searchParams.get('t') || '';
  const cookieName = `cm_open_${code.replace(/[^A-Za-z0-9]/g, '')}`;
  const had = cookieOf(req, cookieName);
  if (had) {
    if (signal.isBarred(had, code)) return html(res, pages.blockedPage({ basePath }));
    const again = signal.checkToken(had, code);
    if (again && again.seat === 'guest') {
      res.writeHead(302, { Location: `${basePath}/r/${code}?t=${encodeURIComponent(had)}`, 'Cache-Control': 'no-store' });
      return res.end();
    }
  }
  if (signal.room(code) && signal.room(code).shut) return html(res, pages.roomOffPage({ basePath }));
  const got = signal.claimOpenSeat(t, code);
  if (got.problem) return html(res, pages.openLinkPage({ basePath, problem: got.problem, limit: got.limit }));
  signal._broadcast(got.room, { type: 'seats', seats: signal._seatsView(got.room) });
  signal._broadcast(got.room, { type: 'open-link', openLink: signal._openView(got.room) });
  res.writeHead(302, {
    Location: `${basePath}/r/${got.code}?t=${encodeURIComponent(got.token)}`,
    'Cache-Control': 'no-store',
    'Set-Cookie': `${cookieName}=${encodeURIComponent(got.token)}; Path=${basePath}/j/${got.code}; Max-Age=604800; HttpOnly; SameSite=Lax${secure(req)}`,
  });
  return res.end();
}

function shareSeat(s, req, res, url, code) {
  const { signal, basePath } = s;
  const cookieName = `cm_guest_${code.replace(/[^A-Za-z0-9]/g, '')}`;
  const had = cookieOf(req, cookieName);
  if (had && signal.isBarred(had, code)) return html(res, pages.blockedPage({ basePath })), true;
  const again = had ? signal.checkToken(had, code) : null;
  const mine = again && again.seat === 'guest' ? { token: had } : signal.shareSeat(url.searchParams.get('t') || '', code);
  if (!mine) return false;
  res.writeHead(302, {
    Location: `${basePath}/r/${code}?t=${encodeURIComponent(mine.token)}`,
    'Cache-Control': 'no-store',
    'Set-Cookie': `${cookieName}=${encodeURIComponent(mine.token)}; Path=${basePath}/r/${code}; Max-Age=604800; HttpOnly; SameSite=Lax${secure(req)}`,
  });
  res.end();
  return true;
}

function recordPageOf(s, req, url, code, a, room, session) {
  const { signal, basePath } = s;
  const host = a.seat === 'host';
  const links = host ? {
    guest: `${basePath}/r/${code}?t=${signal.mintToken(code, 'guest', 7 * 24 * 3600 * 1000)}`,
    producer: `${basePath}/r/${code}?t=${signal.mintToken(code, 'producer', 7 * 24 * 3600 * 1000)}`,
  } : null;
  return pages.recordPage({
    basePath, code, token: url.searchParams.get('t'), seat: a.seat, name: a.name,
    sessionTitle: room.sessionTitle, links, recordingsPath: s.recordingsPath, roomsPath: s.roomsPath,
    coHost: host && Boolean(a.co),
    theme: session.accent,
    look: room.look,
    logo: room.logo || '',
    seats: host ? signal._seatsView(room) : [],
    pictures: host ? s.media.pictures(room.accountId) : [],
    sounds: host ? s.media.playable(room.accountId, 'audio') : [],
    clips: host ? s.media.playable(room.accountId, 'video') : [],
    voices: MAX_PEERS - 1,
    lasting: Boolean(room.lasting),
    quick: host && url.searchParams.get('quick') === '1',
    youtube: host && Boolean(youtube.target(session.youtube)),
    demo: host && s.host(req) && s.demoOn() ? DEMO_PEOPLE.map(({ id, name, tagline, clip }) => ({ id, name, tagline, src: `${basePath}/assets/${clip}` })) : [],
  });
}

function roomPage(s, req, res, url, parts) {
  const { signal, basePath } = s;
  const code = parts[1];
  const a = s.tokenFor(req, url, code, ['host', 'guest', 'producer']);
  if (!a && signal.isBarred(url.searchParams.get('t') || '', code)) return html(res, pages.blockedPage({ basePath }));
  if (!a) return html(res, pages.expiredPage({ basePath }));
  if (a.seat !== 'host' && signal.room(code).shut) return html(res, pages.roomOffPage({ basePath }));
  if (a.seat === 'guest' && !signal.seatOf(signal.room(code), url.searchParams.get('t') || '')) {
    if (shareSeat(s, req, res, url, code)) return undefined;
  }
  const room = signal.room(code);
  const body = recordPageOf(s, req, url, code, a, room, s.sessionOf());
  return html(res, s.withLive(body, { code, seat: a.seat, name: a.name, room }));
}

async function picture(s, req, res, url, parts) {
  const code = parts[1];
  const room = s.signal.room(code);
  const seat = s.tokenFor(req, url, code, ['host', 'guest', 'producer']);
  if (!seat || (seat.seat !== 'host' && !(room && room.logo && room.logo === parts[3]))) return json(res, 403, { error: 'main host only' });
  const got = room && await s.media.picture(parts[3]);
  if (!got || got.record.accountId !== room.accountId) return json(res, 404, { error: 'no such image' });
  return send(res, 200, got.bytes, safeMime(got.record.mime || 'image/jpeg'), { 'X-Content-Type-Options': 'nosniff' });
}

async function play(s, req, res, url, parts) {
  const code = parts[1];
  if (!s.tokenFor(req, url, code, ['host'])) return json(res, 403, { error: 'main host only' });
  const room = s.signal.room(code);
  const record = room && s.media.row(parts[3]);
  if (!record || record.accountId !== room.accountId || (record.kind !== 'audio' && record.kind !== 'video')) {
    return json(res, 404, { error: 'no such sound' });
  }
  const bytes = await s.media.bytesOf(record.id);
  if (!bytes) return json(res, 404, { error: 'the file is not here' });
  return send(res, 200, bytes, safeMime(record.mime || 'audio/mpeg'), { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=600' });
}

module.exports = { assets, liveRoutes, makeRoom, openLink, roomPage, picture, play };
