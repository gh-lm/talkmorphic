'use strict';
const { say } = require('../lib/say');

function chaptersFromMarkers(markers, { firstTitle = 'Start' } = {}) {
  const sorted = (markers || [])
    .filter((m) => m && m.kind !== 'note' && Number.isFinite(m.t) && m.t >= 0)
    .sort((a, b) => a.t - b.t);
  const chapters = [];
  let n = 0;
  for (const m of sorted) {
    const startTime = Math.round(m.t) / 1000;
    const prev = chapters[chapters.length - 1];
    if (prev && Math.abs(prev.startTime - startTime) < 1) {
      if (m.label && !prev.titled) { prev.title = m.label.trim(); prev.titled = true; }
      continue;
    }
    n += 1;
    const label = (m.label || '').trim();
    chapters.push({ startTime, title: label || `Chapter ${n}`, titled: !!label });
  }
  if (!chapters.length || chapters[0].startTime > 0) {
    chapters.unshift({ startTime: 0, title: firstTitle, titled: true });
  }
  return chapters.map(({ startTime, title }) => ({ startTime, title }));
}

function shortWords(name, seconds) {
  const n = Math.round(seconds);
  const whose = String(name || '').trim() || say('Someone');
  return say.n(n, '{name}: {n} second missing.', '{name}: {n} seconds missing.', { name: whose });
}

function shortTracks(rec) {
  return ((rec && rec.tracks) || [])
    .filter((t) => Number.isFinite(t.shortMs) && t.shortMs >= 1000)
    .map((t) => ({ name: t.name || '', seconds: Math.round(t.shortMs / 1000), words: shortWords(t.name, t.shortMs / 1000) }));
}

const GRACE_MS = 10 * 60 * 1000;
function neverArrived(rec, t, now = Date.now()) {
  if (t.mediaId) return false;
  if (t.missing) return true;
  const stopped = Date.parse((rec && rec.stoppedAt) || '');
  return Number.isFinite(stopped) && now - stopped > GRACE_MS;
}

function isComplete(rec, now = Date.now()) {
  if (!rec || rec.state === 'live') return false;
  return rec.tracks.every((t) => t.mediaId || neverArrived(rec, t, now));
}

class Recordings {
  constructor(store) { this.store = store; }
  all() { return this.store.all('recordings').slice(); }
  get(id) { return this.store.get('recordings', id); }
  byRoom(code) { const rows = this.store.all('recordings'); for (let i = rows.length - 1; i >= 0; i--) if (rows[i].roomCode === code) return rows[i]; return null; }
  save(rec) { return this.store.put('recordings', rec); }
}

module.exports = { chaptersFromMarkers, isComplete, neverArrived, GRACE_MS, Recordings, shortWords, shortTracks };
