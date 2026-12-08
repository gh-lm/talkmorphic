'use strict';
const sayLib = require('../lib/say');
const ws = require('./ws');
const youtube = require('./youtube');

function youtubeUpgrade(s, req, socket, head, url) {
  const code = url.searchParams.get('code') || '';
  const a = s.signal.checkToken(url.searchParams.get('t') || '', code);
  const room = s.signal.room(code);
  if (!a || a.seat !== 'host' || !room) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
    return true;
  }
  const conn = ws.accept(req, socket, head);
  if (!conn) return true;
  conn.parser.maxBytes = 8 << 20;
  let r = null;
  const say = (m) => { try { conn.send(JSON.stringify(m)); } catch { } };
  conn.on('message', (data, isBinary) => {
    if (isBinary) { if (r) r.write(data); return; }
    let m = null;
    try { m = JSON.parse(String(data)); } catch { return; }
    if (!m || m.type !== 'start' || r) return;
    if (s.relays.has(code)) { say({ type: 'ended', problem: sayLib.say.key('Already streaming') }); return; }
    const got = youtube.relay({
      youtube: s.sessionOf().youtube,
      mime: String(m.mime || ''),
      spawn: s.spawn,
      onEnd: (problem) => { s.relays.delete(code); r = null; say({ type: 'ended', problem }); },
    });
    if (got.problem) { say({ type: 'ended', problem: got.problem }); return; }
    r = got;
    s.relays.set(code, r);
    say({ type: 'started' });
  });
  conn.on('close', () => { if (r) r.stop(); });
  conn.on('error', () => { if (r) r.stop(); });
  return true;
}

module.exports = { youtubeUpgrade };
