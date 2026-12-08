'use strict';


const crypto = require('node:crypto');
const { KEEP, ASK } = require('./stamp');

const TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

const SOURCES = {
  'live-room.css': () => require('../live/room').STYLE,
  'live-watch.css': () => require('../live/watch').STYLE,
  'live-view.css': () => require('../live/watch').VIEW_STYLE,
};
const made = new Map();

function get(name) {
  if (!Object.prototype.hasOwnProperty.call(SOURCES, name)) return null;
  if (!made.has(name)) { const text = String(SOURCES[name]()); made.set(name, { text, v: hash(text) }); }
  return made.get(name);
}

function add(name, text) {
  if (Object.prototype.hasOwnProperty.call(SOURCES, name) || made.has(name)) throw new Error(`page file "${name}" is named twice`);
  SOURCES[name] = () => text;
  return url(name);
}

const url = (name) => { const f = get(name); if (!f) throw new Error(`no page file "${name}"`); return `/ui/gen/${name}?v=${f.v}`; };
const script = (name) => `<script src="${url(name)}" defer></script>`;
const sheet = (name) => `<link rel="stylesheet" href="${url(name)}">`;

function serve(req, res, name) {
  const f = get(name);
  if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not here'); return; }
  const v = new URL(req.url, 'http://x').searchParams.get('v');
  const body = Buffer.from(f.text);
  res.writeHead(200, { 'Content-Type': TYPES[name.split('.').pop()], 'Content-Length': body.length, 'Cache-Control': v === f.v ? KEEP : ASK });
  res.end(req.method === 'HEAD' ? undefined : body);
}

const text = (name) => (get(name) || {}).text;

module.exports = { add, url, script, sheet, serve, text, hash, TYPES };
