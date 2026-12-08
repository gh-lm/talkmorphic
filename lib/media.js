'use strict';

const { say } = require('./say');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable, pipeline } = require('node:stream');
const stripMeta = require('./strip-meta');

const KINDS = new Set(['audio', 'video', 'image']);
const PICTURE_MAX = 10 * 1024 * 1024;
const FREE_FLOOR = 1024 * 1024 * 1024;
const RECHECK_BYTES = 256 * 1024 * 1024;
const NAME_MAX = 120;

const NEVER_INLINE = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|application\/xml|text\/xml|application\/javascript|text\/javascript)$/i;
const safeMime = (mime) => (NEVER_INLINE.test(String(mime || '')) ? 'text/plain' : String(mime || 'application/octet-stream'));

function sniff(b) {
  const ascii = (at, s) => b.length >= at + s.length && b.toString('latin1', at, at + s.length) === s;
  if (ascii(0, 'ID3') || (b.length > 1 && b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return 'audio/mpeg';
  if (ascii(4, 'ftyp')) return /^M4[AB]/.test(b.toString('latin1', 8, 12)) ? 'audio/mp4' : 'video/mp4';
  if (ascii(0, 'OggS')) return 'audio/ogg';
  if (ascii(0, 'fLaC')) return 'audio/flac';
  if (ascii(0, 'RIFF') && ascii(8, 'WAVE')) return 'audio/wav';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (b.length > 3 && b[0] === 0x89 && ascii(1, 'PNG')) return 'image/png';
  if (b.length > 2 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 'GIF8')) return 'image/gif';
  if (b.length > 3 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  return null;
}

function typeFor(kind, head, said) {
  const seen = sniff(head);
  if (kind === 'image') return seen && seen.startsWith('image/') ? seen : null;
  if (seen === 'video/webm') return kind === 'audio' ? 'audio/webm' : 'video/webm';
  if (seen && (seen.startsWith('audio/') || seen.startsWith('video/'))) return seen;
  const s = String(said || '').toLowerCase();
  return /^(audio|video)\/[a-z0-9.+-]+$/.test(s) ? s : null;
}

const fail = (status, message) => Object.assign(new Error(message), { status });
const newId = () => crypto.randomBytes(12).toString('base64url');
function cleanName(s) {
  const clean = String(s || 'file').replace(/[^\w. -]/g, '') || 'file';
  const ext = (/\.[A-Za-z0-9]{1,5}$/.exec(clean) || [''])[0];
  return clean.length <= NAME_MAX ? clean : clean.slice(0, NAME_MAX - ext.length) + ext;
}

const DISK_FULL = say.key('Server disk full');
const STORAGE_FULL = say.key('Storage full');

class Media {
  constructor(store, dir, { freeFloor = FREE_FLOOR, capBytes = Infinity } = {}) {
    this.store = store;
    this.dir = dir;
    this.freeFloor = freeFloor;
    this.capBytes = capBytes;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.part')) fs.rmSync(path.join(dir, f), { force: true });
  }

  get(id) { return typeof id === 'string' ? this.store.get('media', id) : null; }
  all() { return this.store.all('media'); }
  byAccount(accountId) { return this.all().filter((r) => r.accountId === accountId); }
  filePath(record) { return path.join(this.dir, record.id); }
  onDisk(record) {
    const r = typeof record === 'string' ? this.get(record) : record;
    if (!r) return false;
    try { return fs.statSync(this.filePath(r)).isFile(); } catch { return false; }
  }

  roomLeft() {
    try { const s = fs.statfsSync(this.dir); return s.bavail * s.bsize; } catch { return Infinity; }
  }

  used() { return this.all().reduce((n, r) => n + (Number(r.bytes) || 0), 0); }
  capLeft() { return Math.max(0, this.capBytes - this.used()); }

  async save({ accountId, source, name, kind, mime = '', role = '', browser = false, max = Infinity }) {
    if (!KINDS.has(kind)) throw fail(400, 'not a kind of file kept here');
    if (this.roomLeft() < this.freeFloor) throw fail(507, DISK_FULL);
    const allowed = this.capLeft();
    if (!allowed || (Buffer.isBuffer(source) && source.length > allowed)) throw fail(507, STORAGE_FULL);
    const id = newId();
    const file = path.join(this.dir, id);
    const tmp = `${file}.part`;
    const cap = kind === 'image' ? Math.min(max, PICTURE_MAX) : max;
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    let checked = 0;
    let head = Buffer.alloc(0);
    const input = Buffer.isBuffer(source) ? Readable.from([source]) : source;
    try {
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(tmp, { mode: 0o600 });
        input.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes > cap) { input.destroy(fail(413, say.key('That file is too big.'))); return; }
          if (bytes > allowed) { input.destroy(fail(507, STORAGE_FULL)); return; }
          if (bytes - checked > RECHECK_BYTES) {
            checked = bytes;
            if (this.roomLeft() < this.freeFloor) { input.destroy(fail(507, DISK_FULL)); return; }
          }
          if (head.length < 64) head = Buffer.concat([head, chunk.subarray(0, 64 - head.length)]);
          hash.update(chunk);
        });
        pipeline(input, out, (err) => (err ? reject(err) : resolve()));
      });
      const type = typeFor(kind, head, mime);
      if (!type) throw fail(415, kind === 'image' ? say.key('That is not a JPEG, PNG, WebP or GIF picture.') : say.key('That file is not sound or video this studio knows.'));
      if (kind === 'image' && !browser) {
        const before = fs.readFileSync(tmp);
        const after = stripMeta.strip(before);
        if (after !== before) { fs.writeFileSync(tmp, after, { mode: 0o600 }); bytes = after.length; }
      }
      fs.renameSync(tmp, file);
      const record = { id, accountId, kind, role, mime: type, bytes, name: cleanName(name), sha256: hash.digest('hex'), createdAt: new Date().toISOString() };
      this.store.put('media', record);
      return record;
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw err;
    }
  }

  remove(id) {
    const record = this.get(id);
    if (!record) return false;
    fs.rmSync(this.filePath(record), { force: true });
    this.store.remove('media', id);
    return true;
  }

  async bytes(record, { max = Infinity } = {}) {
    const r = typeof record === 'string' ? this.get(record) : record;
    if (!r || Number(r.bytes) > max) return null;
    try { return await fs.promises.readFile(this.filePath(r)); } catch { return null; }
  }

  studioFiles(accountId, role) {
    return this.byAccount(accountId).filter((r) => r.role === role);
  }

  serve(req, res, id, { download = '' } = {}) {
    const record = this.get(id);
    const missing = () => { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); };
    if (!record) return missing();
    const file = this.filePath(record);
    fs.stat(file, (err, stat) => {
      if (err || !stat.isFile()) return missing();
      const base = { 'Content-Type': safeMime(record.mime), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (download) base['Content-Disposition'] = `attachment; filename="${cleanName(download)}"`;
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (range && (range[1] || range[2])) {
        let start = range[1] ? Number(range[1]) : stat.size - Number(range[2]);
        let end = range[1] && range[2] ? Number(range[2]) : stat.size - 1;
        start = Math.max(0, start);
        end = Math.min(end, stat.size - 1);
        if (!(start <= end)) { res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); return res.end(); }
        res.writeHead(206, { ...base, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${stat.size}` });
        if (req.method === 'HEAD') return res.end();
        return pipeline(fs.createReadStream(file, { start, end }), res, () => {});
      }
      res.writeHead(200, { ...base, 'Content-Length': stat.size });
      if (req.method === 'HEAD') return res.end();
      pipeline(fs.createReadStream(file), res, () => {});
    });
  }
}

module.exports = { Media, safeMime, sniff, PICTURE_MAX, FREE_FLOOR, DISK_FULL, STORAGE_FULL };
