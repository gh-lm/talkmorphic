'use strict';
const { say } = require('../lib/say');
const fs = require('node:fs');
const { Transform } = require('node:stream');
const { PICTURE_MAX } = require('../lib/media');
const stamp = require('../lib/stamp');
const zone = require('../lib/zone');

function mediaDoor(media) {
  return {
    async put(accountId, { kind, bytes, name, mime }) { return media.save({ accountId, source: bytes, name, kind, mime }); },
    async remove(id) { return media.remove(id); },
    row(id) { return media.get(id); },
    playable(accountId, kind) {
      return media.studioFiles(accountId, kind === 'video' ? 'intro' : 'sound')
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
        .slice(0, 24)
        .map((m) => ({ id: m.id, name: m.name }));
    },
    async bytesOf(id) { return media.bytes(id); },
    async picture(id) {
      const record = media.get(id);
      if (!record || record.kind !== 'image') return null;
      const bytes = await media.bytes(record, { max: PICTURE_MAX });
      return bytes ? { record, bytes } : null;
    },
    pictures(accountId) {
      return media.byAccount(accountId).filter((r) => r.kind === 'image' && r.role === 'backdrop').slice(-40).reverse()
        .map((r) => ({ id: r.id, name: r.name || say('Picture') }));
    },
  };
}

const send = (res, status, body, type = 'application/json; charset=utf-8', extra = {}) => {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store', ...extra });
  res.end(buf);
};
const json = (res, status, obj) => send(res, status, obj);
const html = (res, body) => send(res, 200, body, 'text/html; charset=utf-8');

function capped(req, limit) {
  let n = 0;
  const gate = new Transform({
    transform(chunk, enc, cb) {
      n += chunk.length;
      if (n > limit) { cb(Object.assign(new Error('too big'), { status: 413 })); req.destroy(); return; }
      cb(null, chunk);
    },
  });
  req.on('error', (err) => gate.destroy(err));
  return req.pipe(gate);
}

function serveStatic(res, file, type, req) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return json(res, 404, { error: 'not found' }); }
  send(res, 200, buf, type, { 'Cache-Control': stamp.studio().cache(req.url) });
}

function cookieOf(req, name) {
  const had = String(req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === name);
  if (!had || !had[1]) return '';
  try { return decodeURIComponent(had[1]); } catch { return ''; }
}

function safeName(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x';
}

function takeName(rec, timeZone) {
  const title = String(rec.sessionTitle || '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'recording';
  return `${title}_${zone.fileStamp(rec.startedAt, timeZone)}`;
}

module.exports = { mediaDoor, send, json, html, capped, serveStatic, cookieOf, safeName, takeName };
