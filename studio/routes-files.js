'use strict';
const { isComplete } = require('./recording');
const { send, json, safeName, takeName } = require('./helpers');
const { laneOf, ROOM_KEY, keyOf, ownerKeys, mayRead } = require('./context');

const PIECES_MAX = 600;

const refuse = (status, error) => Object.assign(new Error(error), { status });
const numberHeader = (req, name) => {
  const n = Number(req.headers[name]);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
};
const deleted = async (s, rec, m) => {
  if (s.store.get(rec.id)) return;
  await s.media.remove(m.id);
  throw refuse(410, 'that recording was deleted');
};

async function keepAsGoing(s, req, res, u, liveRoom) {
  const { a, code, key, kind, mime } = u;
  const lane = laneOf(req.headers['x-studio-lane']);
  if (lane !== 'voice' && (kind !== 'piece' || a.seat !== 'host')) throw refuse(403, 'main host only');
  if (lane === 'voice' && !key) throw refuse(403, 'this connection is not named');
  if (kind === 'piece' && (s.pieces.get(code) || []).filter((x) => x.key === (lane === 'voice' ? key : ROOM_KEY)).length >= PIECES_MAX) throw refuse(429, 'too many pieces');
  const ext = mime.includes('ogg') ? 'ogg' : mime.includes('wav') ? 'wav' : mime.includes('mp4') ? 'mp4' : 'webm';
  const m = await s.landed({ accountId: liveRoom.accountId, sessionTitle: liveRoom.sessionTitle }, lane === 'video' ? 'video' : 'audio', mime, `${kind}-${Date.now()}.${ext}`, req);
  if (kind === 'piece') {
    const seq = Number(req.headers['x-studio-seq']);
    const list = s.pieces.get(code) || [];
    list.push({
      key: lane === 'voice' ? key : ROOM_KEY, lane, mediaId: m.id, offsetMs: numberHeader(req, 'x-studio-offset-ms'),
      stream: String(req.headers['x-studio-stream'] || '').slice(0, 40), seq: Number.isInteger(seq) && seq >= 0 ? seq : 0,
      fromMs: Math.max(0, Math.round(Number(req.headers['x-studio-from-ms']) || 0)), mime: m.mime || mime,
    });
    s.pieces.set(code, list);
  } else {
    const byKey = s.pending.get(code) || new Map();
    const had = byKey.get(key);
    if (had) { try { await s.media.remove(had.mediaId); } catch { } }
    byKey.set(key, { mediaId: m.id, mime: m.mime || mime, bytes: m.bytes, shortMs: u.shortMs });
    s.pending.set(code, byKey);
  }
  return json(res, 202, { mediaId: m.id, waiting: true });
}

function trackOf(url, rec, u) {
  if (u.forPeer) {
    if (u.a.seat !== 'host' || !rec.stoppedAt) throw refuse(403, 'main host only, once the take has stopped');
    const track = rec.tracks.find((t) => t.peerId === u.forPeer && t.seat === 'host');
    if (!track) throw refuse(404, 'no main host with that id in the take');
    if (track.mediaId) throw refuse(409, 'their own file is already here');
    return { track, key: track.tokenHash };
  }
  const track = u.key ? rec.tracks.find((t) => ownerKeys(t).includes(u.key) && (t.tokenHash || t.linkHash === keyOf(url))) : null;
  return { track, key: u.key };
}

async function tracks(s, req, res, url, parts) {
  const code = parts[1];
  const a = s.tokenFor(req, url, code, ['host', 'guest']);
  if (!a) throw refuse(403, 'this link is not valid');
  const short = Number(req.headers['x-studio-short-ms']);
  const u = {
    a, code, key: s.voiceOf(req, url, a, code),
    kind: String(req.headers['x-studio-kind'] || '') === 'piece' ? 'piece' : 'file',
    forPeer: String(req.headers['x-studio-for'] || '').slice(0, 40),
    mime: String(req.headers['content-type'] || 'audio/webm').split(';')[0],
    shortMs: Number.isFinite(short) && short > 0 ? Math.round(short) : 0,
  };
  const liveRoom = s.signal.room(code);
  const rec = s.recOf(code, url);
  if (!u.forPeer && liveRoom && liveRoom.recording && !(url.searchParams.get('rec') && rec && rec.stoppedAt)) return keepAsGoing(s, req, res, u, liveRoom);
  if (!rec) throw refuse(409, 'nothing was recorded in this room');
  if (u.kind === 'piece') throw refuse(409, 'the take is over');
  const { track, key } = trackOf(url, rec, u);
  if (!track) throw refuse(404, 'no seat with that id in the take');
  const ext = u.mime.includes('ogg') ? 'ogg' : u.mime.includes('mp4') ? 'm4a' : u.mime.includes('wav') ? 'wav' : 'webm';
  const name = `${takeName(rec, s.sessionOf().timeZone)}_${safeName(track.name || track.seat)}.${ext}`;
  const m = await s.landed(rec, 'audio', u.mime, name, req);
  await deleted(s, rec, m);
  if (track.mediaId && track.mediaId !== m.id) { try { await s.media.remove(track.mediaId); } catch { } }
  Object.assign(track, { mediaId: m.id, mime: m.mime || u.mime, bytes: m.bytes, offsetMs: 0 });
  if (u.shortMs) track.shortMs = u.shortMs;
  if (isComplete(rec)) { if (rec.state !== 'mixed') rec.state = 'complete'; await s.dropPieces(code, (x) => x.rec === rec.id && laneOf(x.lane) === 'voice'); }
  else await s.dropPieces(code, (x) => x.rec === rec.id && x.key === key && laneOf(x.lane) === 'voice');
  s.store.save(rec);
  return json(res, 200, { mediaId: m.id, complete: isComplete(rec), recordingId: rec.id });
}

function unsent(s, req, res, url, parts) {
  const code = parts[1];
  const a = s.tokenFor(req, url, code, ['host']);
  if (!a) throw refuse(403, 'this link is not valid');
  const key = s.voiceOf(req, url, a, code);
  return json(res, 200, {
    voices: s.unsent(code).map((o) => ({
      rec: o.rec.id, peer: o.track.peerId, name: o.track.name || '', durationMs: o.rec.durationMs || 0, mine: o.track.tokenHash === key,
      pieces: o.pieces.map((x) => ({ id: x.mediaId, offsetMs: x.offsetMs, mime: x.mime || '' })),
    })),
  });
}

function myPieces(s, req, res, url, parts) {
  const code = parts[1];
  const a = s.tokenFor(req, url, code, ['host', 'guest']);
  if (!a) throw refuse(403, 'this link is not valid');
  const key = s.voiceOf(req, url, a, code);
  const take = url.searchParams.get('rec') || null;
  const lane = laneOf(url.searchParams.get('lane'));
  const mine = (s.pieces.get(code) || []).filter((x) => laneOf(x.lane) === lane && mayRead(a, key, x) && (x.rec || null) === take);
  return json(res, 200, { pieces: mine.map((x) => ({ id: x.mediaId, offsetMs: x.offsetMs, stream: x.stream || '', seq: x.seq || 0, fromMs: x.fromMs || 0, mime: x.mime || '' })) });
}

async function myPiece(s, req, res, url, parts) {
  const code = parts[1];
  const a = s.tokenFor(req, url, code, ['host', 'guest']);
  if (!a) throw refuse(403, 'this link is not valid');
  const key = s.voiceOf(req, url, a, code);
  const x = (s.pieces.get(code) || []).find((p) => p.mediaId === parts[3] && mayRead(a, key, p))
    || (a.seat === 'host' ? s.unsent(code).flatMap((o) => o.pieces).find((p) => p.mediaId === parts[3]) : null);
  if (!x) throw refuse(404, 'no such piece');
  const got = await s.media.bytesOf(x.mediaId);
  if (!got) throw refuse(404, 'file gone');
  return send(res, 200, got, 'application/octet-stream', { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
}

function hostTake(s, req, url, code) {
  if (!s.tokenFor(req, url, code, ['host'])) throw refuse(403, 'main host only');
  const rec = s.recOf(code, url);
  if (!rec) throw refuse(409, 'nothing was recorded in this room');
  return rec;
}

async function mix(s, req, res, url, parts) {
  const code = parts[1];
  const rec = hostTake(s, req, url, code);
  const mime = String(req.headers['content-type'] || 'audio/ogg').split(';')[0];
  const ext = mime.includes('wav') ? 'wav' : mime.includes('webm') ? 'webm' : 'ogg';
  const name = `${takeName(rec, s.sessionOf().timeZone)}_mix.${ext}`;
  const m = await s.landed(rec, 'audio', mime, name, req);
  const durationMs = Number(req.headers['x-studio-duration-ms']);
  await deleted(s, rec, m);
  if (rec.mix && rec.mix.mediaId && rec.mix.mediaId !== m.id) await s.media.remove(rec.mix.mediaId);
  rec.mix = { mediaId: m.id, mime: m.mime || mime, bytes: m.bytes, durationMs: Number.isFinite(durationMs) ? Math.round(durationMs) : rec.durationMs };
  rec.state = 'mixed';
  await s.dropPieces(code, (x) => x.rec === rec.id && laneOf(x.lane) === 'mix');
  s.store.save(rec);
  return json(res, 200, { mediaId: m.id, recordingId: rec.id });
}

async function video(s, req, res, url, parts) {
  const code = parts[1];
  const rec = hostTake(s, req, url, code);
  const mime = String(req.headers['content-type'] || 'video/webm').split(';')[0];
  const ext = mime.includes('mp4') ? 'mp4' : 'webm';
  const name = `${takeName(rec, s.sessionOf().timeZone)}_video.${ext}`;
  const m = await s.landed(rec, 'video', mime, name, req);
  await deleted(s, rec, m);
  const durationMs = Number(req.headers['x-studio-duration-ms']);
  if (String(req.headers['x-studio-part'] || '') === 'earlier') {
    rec.videoParts = (rec.videoParts || []).concat([{ mediaId: m.id, mime: m.mime || mime, bytes: m.bytes, fromMs: numberHeader(req, 'x-studio-from-ms'), toMs: numberHeader(req, 'x-studio-to-ms') }])
      .sort((p, q) => p.fromMs - q.fromMs);
    s.store.save(rec);
    return json(res, 200, { mediaId: m.id, recordingId: rec.id });
  }
  if (rec.video && rec.video.mediaId && rec.video.mediaId !== m.id) await s.media.remove(rec.video.mediaId);
  rec.video = { mediaId: m.id, mime: m.mime || mime, bytes: m.bytes, durationMs: Number.isFinite(durationMs) ? Math.round(durationMs) : rec.durationMs };
  s.store.save(rec);
  await s.dropPieces(code, (x) => x.rec === rec.id && x.lane === 'video');
  return json(res, 200, { mediaId: m.id, recordingId: rec.id });
}

function close(s, req, res, url, parts) {
  const code = parts[1];
  if (!s.tokenFor(req, url, code, ['host'])) throw refuse(403, 'main host only');
  const rec = s.recOf(code, url);
  if (!rec || !rec.stoppedAt) throw refuse(409, 'nothing was recorded in this room');
  rec.closedAt = rec.closedAt || new Date().toISOString();
  if (isComplete(rec) && rec.state === 'stopped') rec.state = 'complete';
  s.store.save(rec);
  return json(res, 200, { recordingId: rec.id, state: rec.state, ready: isComplete(rec), sessionTitle: rec.sessionTitle || '', startedAt: rec.startedAt });
}

function recording(s, req, res, url, parts) {
  const rec = s.store.get(parts[1]);
  if (!rec) throw refuse(404, 'no such recording');
  if (!(rec.roomCode && s.tokenFor(req, url, rec.roomCode, ['host'])) && !s.host(req)) throw refuse(403, 'not yours');
  return json(res, 200, { ...rec, tracks: (rec.tracks || []).map(({ tokenHash, linkHash, upKeys, ...t }) => t) });
}

module.exports = { tracks, unsent, myPieces, myPiece, mix, video, close, recording };
