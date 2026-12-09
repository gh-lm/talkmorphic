'use strict';

const fs = require('node:fs');
const host = require('../lib/host');
const sessionLib = require('../lib/session');
const look = require('../studio/look');
const liveState = require('../live/state');
const { Passkeys } = require('../lib/passkeys');
const { kit } = require('./kit');
const { door } = require('./door');
const { settings } = require('./settings');
const { goingLive } = require('./going-live');
const { account } = require('./account');
const pages = require('./pages');
const { say } = require('../lib/say');
const { body: readBody } = require('../lib/body');
const { takeName } = require('../studio/helpers');

const SECTIONS = { '/settings': settings, '/going-live': goingLive, '/account': account };

const recFiles = (rec) => [rec.mix, rec.video, ...(rec.videoParts || []), ...(rec.tracks || [])].filter((f) => f && f.mediaId);

function downloadName(media, rec, mediaId, timeZone) {
  const m = media.get(mediaId);
  if (!m) return '';
  const lead = takeName(rec, timeZone);
  return m.name.startsWith(lead) ? m.name : `${lead}_${m.name}`;
}

function freeSpace(dataDir) {
  try { const st = fs.statfsSync(dataDir); return st.bavail * st.bsize; } catch { return 0; }
}

function storageOf(media, limits) {
  if (!limits.storageGb) return null;
  return { used: media.used(), cap: media.capBytes, capGb: limits.storageGb, trialPaidGb: limits.trialPaidGb };
}

const takeRoom = (studio) => [...studio.signal.rooms.values()].find((r) => r.recording) || null;

function recordings(k, { media, dataDir, studio }, req, res, p) {
  const { store } = k;
  if (p === '/recordings/stop' && req.method === 'POST') {
    const r = takeRoom(studio);
    if (r) studio.signal.stopTake(r);
    return k.go(res, '/recordings');
  }
  if (p === '/recordings' && req.method === 'GET') {
    const list = store.all('recordings').slice().sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    return k.send(res, 200, pages.recordings({ ...k.shell(), live: Boolean(takeRoom(studio)), list, free: freeSpace(dataDir), storage: storageOf(media, k.limits), session: sessionLib.get(store) }));
  }
  const rm = /^\/recordings\/([\w-]+)\/(files\/([\w-]+)|chapters\.json|delete)$/.exec(p);
  if (!rm) return false;
  const rec = store.get('recordings', rm[1]);
  if (!rec) return k.send(res, 404, pages.notFound(k.accent()));
  if (rm[2] === 'delete' && req.method === 'POST') {
    for (const f of recFiles(rec)) media.remove(f.mediaId);
    store.remove('recordings', rec.id);
    liveState.sweep(store);
    return k.go(res, '/recordings');
  }
  if (req.method !== 'GET') return false;
  const attach = (name) => ({ 'Content-Disposition': `attachment; filename="${name}"` });
  if (rm[2] === 'chapters.json') return k.send(res, 200, JSON.stringify({ version: '1.2.0', chapters: (rec.chapters || []).map((c) => ({ startTime: c.startTime, title: c.title })) }, null, 2), 'application/json; charset=utf-8', attach('chapters.json'));
  if (!recFiles(rec).some((f) => f.mediaId === rm[3])) return k.send(res, 404, pages.notFound(k.accent()));
  const q = new URL(req.url, 'http://x').searchParams;
  media.serve(req, res, rm[3], { download: q.get('play') === '1' ? '' : downloadName(media, rec, rm[3], sessionLib.get(store).timeZone) });
  return true;
}

function roomView(studio, origin) {
  const r = studio.theRoom();
  if (!r) return { on: false, group: '', people: [] };
  const g = studio.signal.groupToken(r.code);
  return {
    on: !r.shut,
    group: g ? `${origin}/studio/j/${r.code}?t=${g}` : '',
    people: r.seats.filter((x) => x.lasting && !x.withdrawn).map((x) => ({
      id: x.id, name: x.name, link: `${origin}/studio/r/${r.code}?t=${studio.signal.seatToken(r.code, x.id)}`,
    })),
  };
}

async function roomPost(k, studio, req, res, p, draw) {
  const ensure = () => studio.theRoom() || studio.signal.room(studio.oneRoom().code);
  if (p === '/room/open') {
    const made = studio.oneRoom();
    return k.go(res, `/studio/r/${made.code}?t=${made.hostToken}`);
  }
  if (p === '/room/end') {
    const why = studio.endRoom();
    return k.json(res, why ? 409 : 200, why ? { reason: why } : { ok: true });
  }
  const f = await readBody(req, { limit: 4096 });
  if (p === '/room/state') { studio.signal.setShut(ensure().code, f.get('on') !== '1'); return k.answer(f, res, '', '/room'); }
  if (p === '/room/group') { studio.signal.openLink(ensure()); return k.go(res, '/room#group'); }
  if (p === '/room/reset') {
    const r = studio.theRoom();
    if (r && r.recording) return draw({ reset: say('Stop the recording first.') }, 409);
    if (r) studio.signal.closeRoom(r.code);
    return k.go(res, '/room');
  }
  if (p === '/room/people') {
    const name = String(f.get('name') || '').trim();
    if (!name) return draw({ person: say('Enter a name.') }, 422);
    studio.signal.inviteSeat(ensure(), name);
    return k.go(res, '/room');
  }
  const person = /^\/room\/people\/([\w-]+)\/(remove|reset)$/.exec(p);
  const r = studio.theRoom();
  if (person && r) {
    if (person[2] === 'reset') studio.signal.renewSeat(r, person[1]);
    else studio.signal.withdrawSeat(r, person[1]);
    return k.go(res, '/room#people');
  }
  return false;
}

function room(k, { studio }, req, res, p) {
  const draw = (errors = {}, status = 200) => k.send(res, status, pages.room({ ...k.shell(), ...roomView(studio, k.ownOrigin(req)), error: errors.person || '', resetError: errors.reset || '' }));
  if (p === '/room' && req.method === 'GET') return draw();
  if (req.method !== 'POST') return false;
  return roomPost(k, studio, req, res, p, draw);
}

function createHost({ store, media, studio, live, dataDir, limits }) {
  const k = kit({ store, dataDir, limits });
  host.dropUsername(store);
  const parts = { store, media, studio, live, dataDir, passkeys: new Passkeys({ store }) };

  async function handle(req, res) {
    const p = new URL(req.url, 'http://x').pathname;
    if (req.method === 'POST' && !k.fromHere(req)) return k.send(res, 403, say('Not from this studio'), 'text/plain; charset=utf-8');
    if (await door(k, parts, req, res, p)) return true;
    const section = /^\/(room|recordings|settings|going-live|account)(?=\/|$)/.exec(p);
    if (!section) return false;
    if (!k.signedIn(req)) return req.method === 'GET' ? k.go(res, '/') : k.send(res, 401, say('Sign in first'), 'text/plain; charset=utf-8');
    const route = { '/room': room, '/recordings': recordings, ...SECTIONS }[section[0]];
    if (await route(k, parts, req, res, p)) return true;
    return k.send(res, 404, pages.notFound(k.accent()));
  }

  return { handle, signedIn: k.signedIn, fromHere: k.fromHere };
}

function keepLook(store, roomLook) {
  if (!roomLook || typeof roomLook !== 'object') return;
  const session = sessionLib.get(store);
  sessionLib.save(store, { studio: { ...look.lookOf({ studio: roomLook }), ad: session.studio.ad || '', spotlight: null } });
}

module.exports = { createHost, keepLook };
