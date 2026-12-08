'use strict';

const fs = require('node:fs');
const path = require('node:path');

const OLD_ID = 'showId';
const OLD_TITLE = 'showTitle';
const OLD_TABLE = 'shows';
const OLD_PART = 'show';
const ROWS = ['recordings', 'studio-rooms', 'live', 'live-chat', 'live-blocks'];

function row(r) {
  if (!r || typeof r !== 'object' || (!(OLD_ID in r) && !(OLD_TITLE in r))) return null;
  const out = { ...r };
  if (OLD_ID in out) {
    if ('sessionId' in out) out.airId = out.sessionId;
    out.sessionId = out[OLD_ID];
    delete out[OLD_ID];
  }
  if (OLD_TITLE in out) {
    out.sessionTitle = out[OLD_TITLE];
    delete out[OLD_TITLE];
  }
  return out;
}

function store(s, dir) {
  const from = path.join(dir, `${OLD_TABLE}.json`);
  const to = path.join(dir, 'sessions.json');
  if (fs.existsSync(from) && !fs.existsSync(to)) fs.renameSync(from, to);
  for (const name of ROWS) {
    const list = s.all(name);
    const next = list.map((r) => row(r) || r);
    if (next.some((r, i) => r !== list[i])) s.save(name, next);
  }
}

function backup(h) {
  if (!h || typeof h !== 'object') return h;
  const out = { ...h };
  if (OLD_PART in out && !('session' in out)) { out.session = out[OLD_PART]; delete out[OLD_PART]; }
  if (Array.isArray(out.recordings)) out.recordings = out.recordings.map((r) => row(r) || r);
  return out;
}

module.exports = { row, store, backup };
