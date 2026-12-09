'use strict';

const { say } = require('./say');
const crypto = require('node:crypto');
const fs = require('node:fs');
const zlib = require('node:zlib');
const crypt = require('./crypt');
const { pipeline } = require('node:stream/promises');
const sessionLib = require('./session');
const upgrade = require('./upgrade');
const zone = require('./zone');
const { LIMIT, firstOver } = require('./field-limit');
const { safeMime, sniff, PICTURE_MAX, DISK_FULL, STORAGE_FULL } = require('./media');
const stripMeta = require('./strip-meta');
const look = require('../studio/look');
const liveState = require('../live/state');
const badwords = require('../live/badwords');

const MAGIC = Buffer.from('TMBK1\n');
const HEADER_MAX = 4 * 1024 * 1024;
const FILES_MAX = 10000;
const BLOCKS_MAX = 5000;
const TRACK_LIMIT = 4 * 1024 * 1024 * 1024;
const RECHECK_BYTES = 256 * 1024 * 1024;
const IDLE_MS = 60 * 1000;
const WHOLE_MS = 6 * 3600 * 1000;
const ID = /^[\w-]{1,64}$/;
const SHA = /^[0-9a-f]{64}$/;
const MIME = /^(audio|video|image)\/[a-z0-9.+-]{1,60}$/;
const ROLE_KIND = { logo: 'image', backdrop: 'image', ad: 'image', sound: 'audio', intro: 'video' };
const ROW_TEXT = ['sessionId', 'sessionTitle', 'startedAt', 'stoppedAt', 'host'];
const ROW_LISTS = ['guests', 'markers', 'chapters'];

const fail = (status, message) => Object.assign(new Error(message), { status });
const bad = () => fail(400, say.key('Not a backup file'));
const cut = () => fail(400, say.key('Backup file incomplete'));
const plain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const list = (v) => (Array.isArray(v) ? v : []);
const num = (v) => (Number.isFinite(v) ? v : 0);
const copy = (v) => JSON.parse(JSON.stringify(v));


function fileRef(f) {
  if (!plain(f)) return null;
  const out = { mediaId: typeof f.mediaId === 'string' ? f.mediaId : null, mime: text(f.mime, 100), bytes: num(f.bytes) };
  for (const k of ['durationMs', 'fromMs', 'toMs']) if (f[k] !== undefined) out[k] = num(f[k]);
  return out;
}

function shapeRow(rec) {
  const row = { id: text(rec.id, 64) };
  for (const k of ROW_TEXT) row[k] = text(rec[k], 200);
  row.durationMs = num(rec.durationMs);
  for (const k of ROW_LISTS) row[k] = Array.isArray(rec[k]) ? copy(rec[k].slice(0, 5000)) : [];
  for (const k of ['controls', 'look']) row[k] = plain(rec[k]) ? copy(rec[k]) : null;
  row.state = rec.state === 'mixed' || rec.state === 'complete' ? rec.state : 'stopped';
  row.roomCode = '';
  row.mix = fileRef(rec.mix);
  row.video = fileRef(rec.video);
  row.videoParts = list(rec.videoParts).slice(0, 1000).map(fileRef).filter(Boolean);
  row.tracks = list(rec.tracks).slice(0, 200).filter(plain).map((t) => ({
    peerId: text(t.peerId, 80), peerIds: list(t.peerIds).slice(0, 20).map((x) => text(x, 80)),
    name: text(t.name, 100), seat: text(t.seat, 20), ...fileRef(t),
    offsetMs: num(t.offsetMs), shortMs: num(t.shortMs), missing: t.missing === true,
    tokenHash: '', linkHash: '', upKeys: [],
  }));
  return row;
}

function refs(row) {
  return [[row.mix, 'audio'], [row.video, 'video'], ...row.videoParts.map((f) => [f, 'video']), ...row.tracks.map((f) => [f, 'audio'])]
    .filter(([f]) => f && f.mediaId).map(([f, kind]) => [f.mediaId, kind]);
}
const mediaIds = (row) => refs(row).map(([id]) => id);

function exportRow(row) {
  const out = { ...row, tracks: row.tracks.map(({ tokenHash, linkHash, upKeys, ...t }) => t) };
  delete out.roomCode;
  return out;
}


async function entryFor(media, m) {
  const stat = await fs.promises.stat(media.filePath(m));
  let sha256 = m.sha256;
  if (m.kind === 'image' || !SHA.test(String(sha256))) {
    const hash = crypto.createHash('sha256');
    for await (const c of fs.createReadStream(media.filePath(m))) hash.update(c);
    sha256 = hash.digest('hex');
  }
  return { id: m.id, kind: m.kind, role: m.role || '', mime: m.mime, bytes: stat.size, name: m.name, sha256, createdAt: m.createdAt };
}

function sessionPart(store) {
  const s = sessionLib.get(store);
  const live = liveState.get(store, s);
  return {
    session: { title: s.title, hostName: s.hostName, accent: s.accent, logo: s.logo, studio: s.studio, youtube: { url: text(s.youtube.url, 500) }, watchText: s.watchText, watchLogo: s.watchLogo, timeZone: s.timeZone },
    live: { chatFilter: live.chatFilter, chatWords: live.chatWords, chatDefault: live.chatDefault !== false, chatAllowed: live.chatAllowed, chat: liveState.chatOn(live) },
    blocks: liveState.blocks(store, s.id).map((b) => ({ name: b.name, by: b.by, at: b.at })),
  };
}

async function plan(store, media, recordings) {
  const wanted = new Map();
  const usable = (m) => Boolean(m) && !m.demo && m.bytes > 0 && media.onDisk(m);
  for (const m of media.all()) if (ROLE_KIND[m.role] && usable(m)) wanted.set(m.id, m);
  const rows = [];
  if (recordings) {
    for (const rec of store.all('recordings')) {
      if (!plain(rec) || rec.state === 'live' || rec.demo) continue;
      const row = shapeRow(rec);
      if (!ID.test(row.id) || !refs(row).every(([id, kind]) => usable(media.get(id)) && media.get(id).kind === kind)) continue;
      rows.push(exportRow(row));
      for (const id of mediaIds(row)) wanted.set(id, media.get(id));
    }
  }
  const files = [];
  for (const m of wanted.values()) files.push(await entryFor(media, m));
  return { header: { version: 1, ...sessionPart(store), media: files, recordings: rows }, files };
}

function room(gz) {
  if (gz.destroyed) return Promise.reject(fail(499, say.key('Download stopped')));
  return new Promise((resolve, reject) => {
    const stop = (err) => { gz.off('drain', ok); gz.off('error', stop); gz.off('close', stop); reject(err instanceof Error ? err : fail(499, say.key('Download stopped'))); };
    const ok = () => { gz.off('error', stop); gz.off('close', stop); resolve(); };
    gz.once('drain', ok);
    gz.once('error', stop);
    gz.once('close', stop);
  });
}

async function feed(gz, media, head, files) {
  const put = (b) => (gz.destroyed ? room(gz) : gz.write(b) ? null : room(gz));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(head.length);
  await put(Buffer.concat([MAGIC, len, head]));
  for (const f of files) {
    const id = Buffer.from(f.id, 'ascii');
    const size = Buffer.alloc(8);
    size.writeBigUInt64BE(BigInt(f.bytes));
    await put(Buffer.concat([Buffer.from([id.length]), id, size]));
    const hash = crypto.createHash('sha256');
    let n = 0;
    if (f.bytes > 0) {
      for await (const c of fs.createReadStream(media.filePath(f), { start: 0, end: f.bytes - 1 })) { n += c.length; hash.update(c); await put(c); }
    }
    if (n !== f.bytes || hash.digest('hex') !== f.sha256) throw fail(500, 'A file changed during backup');
  }
  gz.end();
}

async function write(store, media, out, { recordings = false, ready, seal } = {}) {
  const sealer = await crypt.sealStream(seal || {});
  const { header, files } = await plan(store, media, recordings);
  if (files.length > FILES_MAX) throw fail(413, say.key('Too many files'));
  const head = Buffer.from(JSON.stringify(header));
  if (head.length > HEADER_MAX) throw fail(413, say.key('Backup too large'));
  if (ready) ready();
  const gz = zlib.createGzip();
  const piped = pipeline(gz, sealer, out);
  const fed = feed(gz, media, head, files).catch((err) => { gz.destroy(err); throw err; });
  await Promise.all([fed, piped].map((p) => p.catch((err) => { gz.destroy(); throw err; })));
}


const UNSEALED = {
  format: () => bad(),
  'needs-passphrase': () => fail(422, say.key('Passphrase needed')),
  'wrong-passphrase': () => fail(422, say.key('Wrong passphrase or damaged file')),
  'wrong-key': () => fail(422, say.key('Wrong key or damaged file')),
  damaged: () => fail(400, say.key('Backup file damaged')),
  cut: () => cut(),
};

class Reader {
  constructor(stream, idleMs, seal) {
    this.gunzip = zlib.createGunzip();
    this.open = crypt.openStream({ ...seal, allowPlain: true });
    const stop = (err) => this.gunzip.destroy(err instanceof crypt.Unsealed ? UNSEALED[err.code]() : err);
    stream.on('error', stop);
    this.open.on('error', stop);
    stream.pipe(this.open).pipe(this.gunzip);
    this.stream = stream;
    this.idleMs = idleMs;
    this.it = this.gunzip[Symbol.asyncIterator]();
    this.buf = Buffer.alloc(0);
    this.done = false;
    this.total = 0;
    this.limit = 10 + HEADER_MAX;
  }

  abort(err) { this.gunzip.destroy(err); }

  async fill() {
    if (this.done) return false;
    const timer = setTimeout(() => this.abort(fail(408, say.key('Upload interrupted'))), this.idleMs);
    let r;
    try { r = await this.it.next(); } catch (err) {
      if (err.status) throw err;
      throw fail(400, err.code === 'Z_BUF_ERROR' ? say.key('Backup file incomplete') : String(err.code || '').startsWith('Z_') ? say.key('Not a backup file') : say.key('Upload interrupted'));
    } finally { clearTimeout(timer); }
    if (r.done) { this.done = true; return false; }
    this.total += r.value.length;
    if (this.total > this.limit) throw fail(413, say.key('Backup file size mismatch'));
    this.buf = this.buf.length ? Buffer.concat([this.buf, r.value]) : r.value;
    return true;
  }

  async take(n) {
    while (this.buf.length < n) if (!(await this.fill())) throw cut();
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  async atEnd() { return !this.buf.length && !(await this.fill()); }

  async* pieces(n) {
    let left = n;
    while (left > 0) {
      if (!this.buf.length && !(await this.fill())) throw cut();
      const c = this.buf.subarray(0, Math.min(left, this.buf.length));
      this.buf = this.buf.subarray(c.length);
      left -= c.length;
      yield c;
    }
  }

  close() { this.stream.unpipe(this.open); this.open.destroy(); this.gunzip.destroy(); }
}

function cleanName(s) {
  const clean = String(s || 'file').replace(/[^\w. -]/g, '') || 'file';
  return clean.slice(0, 120);
}

function cleanEntry(e) {
  if (!plain(e) || typeof e.id !== 'string' || !ID.test(e.id)) throw bad();
  const role = e.role === '' || e.role === undefined ? '' : e.role;
  if (!['audio', 'video', 'image'].includes(e.kind) || (role && ROLE_KIND[role] !== e.kind)) throw bad();
  const cap = e.kind === 'image' ? PICTURE_MAX : TRACK_LIMIT;
  if (!Number.isSafeInteger(e.bytes) || e.bytes < 1 || e.bytes > cap) throw bad();
  if (typeof e.mime !== 'string' || !MIME.test(e.mime) || safeMime(e.mime) !== e.mime || (e.kind === 'image') !== e.mime.startsWith('image/')) throw bad();
  if (typeof e.sha256 !== 'string' || !SHA.test(e.sha256)) throw bad();
  const made = typeof e.createdAt === 'string' && !Number.isNaN(Date.parse(e.createdAt)) ? new Date(e.createdAt).toISOString() : new Date(0).toISOString();
  return { id: e.id, accountId: sessionLib.OWNER, kind: e.kind, role, mime: e.mime, bytes: e.bytes, name: cleanName(e.name), sha256: e.sha256, createdAt: made };
}

function cleanStudio(saved) {
  const l = look.lookOf({ studio: plain(saved) ? saved : {} });
  return { layout: l.layout, lowerThirds: l.lowerThirds, video: l.video, backdrop: l.backdrop, title: l.title, ad: l.ad };
}

function cleanSession(s) {
  if (!plain(s)) throw bad();
  const over = firstOver([[say.key('Session name'), s.title, LIMIT.sessionTitle], [say.key('Main host name'), s.hostName, LIMIT.greenRoomName]]);
  if (over) throw fail(400, over);
  return {
    title: text(s.title, LIMIT.sessionTitle),
    hostName: text(s.hostName, LIMIT.greenRoomName),
    accent: sessionLib.HEX6.test(String(s.accent || '')) ? s.accent.toUpperCase() : sessionLib.ACCENT,
    logo: typeof s.logo === 'string' && ID.test(s.logo) ? s.logo : '',
    studio: cleanStudio(s.studio),
    url: text(plain(s.youtube) ? s.youtube.url : '', 500),
    watchText: text(s.watchText, sessionLib.WATCH_TEXT_MAX),
    watchLogo: s.watchLogo === true,
    timeZone: zone.ok(s.timeZone) ? s.timeZone : 'UTC',
  };
}

function cleanLive(l) {
  if (!plain(l) || !badwords.MODES.includes(l.chatFilter)) throw bad();
  if (badwords.tooMuch(l.chatWords) || badwords.tooMuch(l.chatAllowed)) throw bad();
  return {
    chatFilter: l.chatFilter,
    chatWords: badwords.parseExtra(l.chatWords),
    chatAllowed: badwords.parseAllowed(l.chatAllowed),
    chatDefault: l.chatDefault !== false,
    chat: l.chat !== false,
  };
}

function cleanBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length > BLOCKS_MAX) throw bad();
  const seen = new Set();
  const out = [];
  for (const b of blocks) {
    const name = plain(b) ? liveState.cleanName(b.name) : '';
    const key = liveState.nameKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, nameKey: key, by: text(b.by, 40), at: text(b.at, 40) });
  }
  return out;
}

function cleanRows(rows, kinds) {
  if (!Array.isArray(rows) || rows.length > FILES_MAX) throw bad();
  const seen = new Set();
  return rows.map((r) => {
    if (!plain(r) || typeof r.id !== 'string' || !ID.test(r.id) || seen.has(r.id)) throw bad();
    seen.add(r.id);
    const row = { ...shapeRow(r), accountId: sessionLib.OWNER };
    if (!refs(row).every(([id, kind]) => ID.test(id) && kinds.get(id) === kind)) throw bad();
    return row;
  });
}

const noProto = (k, v) => (k === '__proto__' ? undefined : v);

async function readHeader(r) {
  if (!(await r.take(MAGIC.length)).equals(MAGIC)) throw bad();
  const len = (await r.take(4)).readUInt32BE();
  if (len < 2 || len > HEADER_MAX) throw bad();
  let h;
  try { h = upgrade.backup(JSON.parse((await r.take(len)).toString('utf8'), noProto)); } catch (err) { if (err.status) throw err; throw bad(); }
  if (!plain(h) || h.version !== 1 || !Array.isArray(h.media) || h.media.length > FILES_MAX) throw bad();
  const media = h.media.map(cleanEntry);
  if (new Set(media.map((m) => m.id)).size !== media.length) throw bad();
  r.limit = 10 + len + media.reduce((n, m) => n + 9 + m.id.length + m.bytes, 0);
  const kinds = new Map(media.map((m) => [m.id, m.kind]));
  return { session: cleanSession(h.session), live: cleanLive(h.live), blocks: cleanBlocks(h.blocks), media, rows: cleanRows(h.recordings, kinds) };
}

function looksRight(entry, head) {
  const seen = sniff(head);
  if (entry.kind === 'image') return Boolean(seen) && seen === entry.mime;
  if (!seen) return true;
  if (!/^(audio|video)\//.test(seen)) return false;
  return seen === 'video/webm' ? /^(audio|video)\/webm$/.test(entry.mime) : seen === entry.mime;
}

async function land(r, media, size, part) {
  const hash = crypto.createHash('sha256');
  const fh = part ? await fs.promises.open(part, 'w', 0o600) : null;
  let head = Buffer.alloc(0);
  let n = 0;
  let checked = 0;
  try {
    for await (const c of r.pieces(size)) {
      hash.update(c);
      n += c.length;
      if (head.length < 64) head = Buffer.concat([head, c.subarray(0, 64 - head.length)]);
      if (!fh) continue;
      if (n - checked > RECHECK_BYTES) {
        checked = n;
        if (media.roomLeft() < media.freeFloor) throw fail(507, DISK_FULL);
      }
      await fh.appendFile(c);
    }
  } finally { if (fh) await fh.close(); }
  return { sha: hash.digest('hex'), head };
}

function cleaned(entry, part) {
  const before = fs.readFileSync(part);
  const after = stripMeta.strip(before);
  if (after === before) return entry;
  fs.writeFileSync(part, after, { mode: 0o600 });
  return { ...entry, bytes: after.length, sha256: crypto.createHash('sha256').update(after).digest('hex') };
}

async function readFiles(r, media, h, parts) {
  const listed = new Map(h.media.map((m) => [m.id, m]));
  const seen = new Set();
  const written = [];
  while (!(await r.atEnd())) {
    const idLen = (await r.take(1))[0];
    const id = (await r.take(idLen)).toString('latin1');
    const entry = listed.get(id);
    if (!idLen || !ID.test(id) || !entry || seen.has(id)) throw bad();
    seen.add(id);
    const size = (await r.take(8)).readBigUInt64BE();
    if (size !== BigInt(entry.bytes)) throw bad();
    const keep = h.write.has(id);
    const part = keep ? `${media.filePath(entry)}.part` : null;
    if (part) parts.push(part);
    const got = await land(r, media, entry.bytes, part);
    if (got.sha !== entry.sha256 || !looksRight(entry, got.head)) throw bad();
    if (keep) written.push(entry.kind === 'image' ? cleaned(entry, part) : entry);
  }
  if (seen.size !== listed.size) throw cut();
  return written;
}

function decide(store, media, h) {
  const rows = h.rows.filter((row) => !store.get('recordings', row.id));
  const need = new Set(rows.flatMap(mediaIds));
  const all = new Set(h.rows.flatMap(mediaIds));
  if (h.media.some((m) => !m.role && !all.has(m.id))) throw bad();
  const mine = h.media.filter((m) => !media.get(m.id) && (m.role || need.has(m.id)));
  const total = mine.reduce((n, m) => n + m.bytes, 0);
  if (media.roomLeft() - total < media.freeFloor) throw fail(507, DISK_FULL);
  if (total > media.capLeft()) throw fail(507, STORAGE_FULL);
  return { ...h, rows, write: new Set(mine.map((m) => m.id)) };
}

const TABLES = ['media', 'recordings', 'sessions', 'live', 'live-blocks'];

function applySession(store, media, h) {
  const cur = sessionLib.get(store);
  const studio = { ...h.session.studio };
  if (studio.ad && !media.get(studio.ad)) studio.ad = '';
  if (studio.backdrop.kind === 'picture' && !media.get(studio.backdrop.value)) studio.backdrop = look.defaults().backdrop;
  sessionLib.save(store, {
    title: h.session.title, hostName: h.session.hostName, accent: h.session.accent,
    logo: (media.get(h.session.logo) || {}).kind === 'image' ? h.session.logo : '',
    studio,
    youtube: cur.youtube.key ? cur.youtube : { url: sessionLib.RTMP.test(h.session.url) ? h.session.url : '', key: '' },
    watchText: h.session.watchText, watchLogo: h.session.watchLogo, timeZone: h.session.timeZone,
  });
  const session = sessionLib.get(store);
  liveState.save(store, { ...liveState.get(store, session), ...h.live });
  const kept = store.all(liveState.BLOCKS).filter((b) => b.sessionId !== session.id);
  const mine = h.blocks.map((b) => ({ id: crypto.randomBytes(9).toString('base64url'), accountId: session.accountId, sessionId: session.id, ...b }));
  store.save(liveState.BLOCKS, kept.concat(mine));
}

function commit(store, media, h, written) {
  const snap = TABLES.map((n) => [n, store.all(n).slice()]);
  const finals = [];
  try {
    for (const m of written) {
      const to = media.filePath(m);
      try { fs.linkSync(`${to}.part`, to); } catch (err) { throw err.code === 'EEXIST' ? fail(409, say.key('A file with that name is already here.')) : err; }
      finals.push(to);
      fs.unlinkSync(`${to}.part`);
    }
    const mediaList = store.all('media');
    for (const m of written) mediaList.push(m);
    store.save('media', mediaList);
    const rows = h.rows.filter((row) => mediaIds(row).every((id) => media.get(id)));
    if (rows.length) store.save('recordings', store.all('recordings').concat(rows));
    applySession(store, media, h);
    return { files: written.length, recordings: rows.length };
  } catch (err) {
    for (const f of finals) fs.rmSync(f, { force: true });
    for (const [n, rows] of snap) {
      try { store.save(n, rows); } catch (e) { console.error(`backup: ${n} could not be put back after a failed restore: ${e.message}`); }
    }
    throw err;
  }
}

let busy = false;

async function restore(store, media, inStream, { idleMs = IDLE_MS, wholeMs = WHOLE_MS, seal = {} } = {}) {
  if (busy) throw fail(409, say.key('Restore in progress'));
  busy = true;
  const r = new Reader(inStream, idleMs, seal);
  const whole = setTimeout(() => r.abort(fail(408, say.key('Upload timed out'))), wholeMs);
  const parts = [];
  try {
    const h = decide(store, media, await readHeader(r));
    const written = await readFiles(r, media, h, parts);
    return commit(store, media, h, written);
  } catch (err) {
    for (const f of parts) fs.rmSync(f, { force: true });
    throw err.status ? err : fail(500, say.key('Restore failed'));
  } finally { clearTimeout(whole); r.close(); busy = false; }
}

module.exports = { write, restore, HEADER_MAX, FILES_MAX };
