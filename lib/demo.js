'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const settingsLib = require('./settings');
const sessionLib = require('./session');
const liveState = require('../live/state');

const DIR = path.join(__dirname, '..', 'demo');
const TITLE = 'The Cheese Podcast';
const OLD_TITLE = 'Cheese Talk';
const HOST = 'Tom Curd';
const GUEST = 'Wendy Rind';
const TAKE_MS = 204373;
const PEOPLE = [
  { id: 'demo-tom', name: HOST, tagline: '', clip: 'cam-tom.webm' },
  { id: 'demo-wendy', name: GUEST, tagline: 'Cheesemonger', clip: 'cam-wendy.webm' },
];

const FILES = [
  { file: 'logo.png', kind: 'image', role: 'logo', name: 'The Cheese Podcast logo.png' },
  { file: 'backdrop.jpg', kind: 'image', role: 'backdrop', name: 'Cheese cellar.jpg' },
  { file: 'ad.png', kind: 'image', role: 'ad', name: 'Cheddar Weekly.png' },
  { file: 'chime.ogg', kind: 'audio', role: 'sound', name: 'Chime.ogg' },
  { file: 'fanfare.ogg', kind: 'audio', role: 'sound', name: 'Fanfare.ogg' },
  { file: 'intro.webm', kind: 'video', role: 'intro', name: 'The Cheese Podcast intro.webm' },
];
const TAKE = {
  host: { file: 'voice-tom.ogg', kind: 'audio', name: 'Tom Curd.ogg' },
  guest: { file: 'voice-wendy.ogg', kind: 'audio', name: 'Wendy Rind.ogg' },
  mix: { file: 'mix.ogg', kind: 'audio', name: 'Mix.ogg' },
  video: { file: 'video.webm', kind: 'video', name: 'Video of everyone.webm' },
};

const state = (store) => settingsLib.read(store).demo || '';
const shown = (store) => state(store) === 'on';

async function keep(store, media, { file, kind, role = '', name }) {
  const m = await media.save({ accountId: sessionLib.OWNER, source: fs.readFileSync(path.join(DIR, file)), name, kind, role, browser: true });
  return store.put('media', { ...m, demo: true });
}

const fileOf = (m) => ({ mediaId: m.id, mime: m.mime, bytes: m.bytes, durationMs: TAKE_MS });

async function seedTake(store, media, now) {
  const kept = {};
  for (const [k, f] of Object.entries(TAKE)) kept[k] = await keep(store, media, f);
  const track = (m, name, seat, i) => ({ peerId: `demo-${i}`, peerIds: [`demo-${i}`], name, seat, tokenHash: '', linkHash: '', upKeys: [], offsetMs: 0, missing: false, shortMs: 0, ...fileOf(m) });
  store.put('recordings', {
    id: `demo-${crypto.randomBytes(6).toString('base64url')}`,
    demo: true,
    accountId: sessionLib.OWNER,
    sessionId: sessionLib.ID,
    sessionTitle: TITLE,
    roomCode: '',
    startedAt: new Date(now - TAKE_MS).toISOString(),
    stoppedAt: new Date(now).toISOString(),
    durationMs: TAKE_MS,
    host: HOST,
    guests: [{ name: GUEST, seat: 'guest' }],
    tracks: [track(kept.host, HOST, 'host', 1), track(kept.guest, GUEST, 'guest', 2)],
    markers: [], chapters: [], controls: {}, look: {},
    mix: fileOf(kept.mix),
    video: fileOf(kept.video),
    state: 'complete',
  });
}

async function seed(store, media, { now = Date.now() } = {}) {
  if (state(store)) return false;
  if (store.all('recordings').length || media.all().length) { settingsLib.write(store, { demo: 'none' }); return false; }
  return layOut(store, media, now);
}

async function refresh(store, media, { now = Date.now() } = {}) {
  if (!shown(store)) return false;
  const old = store.all('recordings').filter((r) => r.demo);
  if (old.length === 1 && old[0].host === HOST && old[0].durationMs === TAKE_MS) return false;
  clear(store, media);
  return layOut(store, media, now);
}

async function layOut(store, media, now) {
  try {
    const kept = {};
    for (const f of FILES) kept[f.file] = await keep(store, media, f);
    const session = sessionLib.get(store);
    sessionLib.save(store, {
      title: session.title || TITLE,
      logo: kept['logo.png'].id,
      studio: { ...session.studio, ad: kept['ad.png'].id },
    });
    await seedTake(store, media, now);
  } catch (err) {
    console.error(`talkmorphic: the demo could not be laid out: ${err.message}`);
    clear(store, media);
    return false;
  }
  settingsLib.write(store, { demo: 'on' });
  return true;
}

function clear(store, media) {
  for (const rec of store.all('recordings').filter((r) => r.demo)) {
    for (const f of [rec.mix, rec.video, ...(rec.tracks || [])]) if (f && f.mediaId) media.remove(f.mediaId);
    store.remove('recordings', rec.id);
  }
  const gone = new Set(media.all().filter((m) => m.demo).map((m) => m.id));
  for (const id of gone) media.remove(id);
  const session = sessionLib.get(store);
  const studio = { ...session.studio, ad: gone.has(session.studio.ad) ? '' : session.studio.ad || '' };
  if (studio.backdrop && gone.has(studio.backdrop.value)) delete studio.backdrop;
  sessionLib.save(store, {
    title: [TITLE, OLD_TITLE].includes(session.title) ? '' : session.title,
    logo: gone.has(session.logo) ? '' : session.logo,
    studio,
  });
  liveState.sweep(store);
  settingsLib.write(store, { demo: 'cleared' });
}

module.exports = { seed, refresh, clear, shown, TITLE, PEOPLE };
