'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { PassThrough, Readable, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { Store } = require('../lib/store');
const { Media } = require('../lib/media');
const host = require('../lib/host');
const sessionLib = require('../lib/session');
const settingsLib = require('../lib/settings');
const liveState = require('../live/state');
const backup = require('../lib/backup');
const crypt = require('../lib/crypt');
const pace = require('../lib/pace');
const hostBackup = require('../host/backup');
const { kit } = require('../host/kit');
const { wav, png } = require('./helpers/sounds');

const SECRETS = ['YTKEY-SECRET-123', 'TURNTOKEN-SECRET', 'TURNCRED-SECRET', 'old-server.example.test', 'TOKENHASH-SECRET', 'CHATLINE-SECRET', 'ROOMCODE-SECRET', 'EXTRA-SECRET'];
const dirs = [];

function site(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-backup-'));
  dirs.push(dir);
  const store = new Store(path.join(dir, 'store'), { key: crypto.randomBytes(32) });
  const media = new Media(store, path.join(dir, 'files'), { freeFloor: 0, ...opts });
  return { dir, store, media };
}
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const OLD_YT = 'rtmp://a.example/live';
const KEPT_YT = 'rtmp://keep';
const OLD_ORIGIN = 'https://old-server.example.test';
const NEW_ORIGIN = 'https://new.example.test';

const filesIn = (s) => fs.readdirSync(path.join(s.dir, 'files')).sort();

async function full() {
  const s = site();
  host.claim(s.store, { email: 'john@example.com', password: 'a long quiet morning by the sea' });
  const next = host.newSecret(s.store);
  host.swapSecret(s.store, require('../lib/totp').now(next));
  s.secret = host.owner(s.store).totp.secret;
  s.hash = host.owner(s.store).password;
  const logo = await s.media.save({ accountId: 'owner', source: png(), name: 'logo.png', kind: 'image', role: 'logo', browser: true });
  const sound = await s.media.save({ accountId: 'owner', source: wav(50), name: 'ding.wav', kind: 'audio', role: 'sound' });
  const take = await s.media.save({ accountId: 'owner', source: wav(80), name: 'mix.wav', kind: 'audio' });
  sessionLib.save(s.store, { title: 'The Session', hostName: 'John Smith', accent: '#112233', logo: logo.id, studio: { layout: 'spotlight', ad: '' }, youtube: { url: OLD_YT, key: 'YTKEY-SECRET-123' } });
  settingsLib.write(s.store, { origin: OLD_ORIGIN, iceServers: [{ urls: ['turn:t.example:3478'], username: 'u', credential: 'TURNCRED-SECRET' }], turnApiToken: 'TURNTOKEN-SECRET' });
  const session = sessionLib.get(s.store);
  liveState.setChatFilter(s.store, session, { mode: 'stars', words: 'zork\nblat', defaults: false, allowed: '' });
  liveState.block(s.store, session, 'Troll One');
  liveState.say(s.store, session, { airId: 's1', name: 'Ann', text: 'CHATLINE-SECRET', now: new Date(0) });
  s.store.put('studio-rooms', { id: 'ROOM1', note: 'room' });
  s.store.put('recordings', {
    id: 'rec1', state: 'live', startedAt: '2026-01-01T00:00:00.000Z', sessionTitle: 'The Session', roomCode: 'ROOMCODE-SECRET', look: { layout: 'grid' }, extraField: 'EXTRA-SECRET',
    mix: { mediaId: take.id, mime: 'audio/wav', bytes: take.bytes },
    tracks: [{ name: 'Ann', seat: 'guest', peerId: 'p1', tokenHash: 'TOKENHASH-SECRET', linkHash: 'TOKENHASH-SECRET', upKeys: ['TOKENHASH-SECRET'], upKey: 'TOKENHASH-SECRET', mediaId: take.id }],
  });
  s.store.put('recordings', { ...s.store.get('recordings', 'rec1'), state: 'mixed' });
  return { ...s, logo, sound, take };
}

const SEAL = { key: crypto.randomBytes(32) };
const PASSPHRASE = 'a long quiet passphrase for moving';
const restore = (store, media, stream, opts = {}) => backup.restore(store, media, stream, { seal: SEAL, ...opts });

async function pack(s, opts) {
  const out = new PassThrough();
  const got = [];
  out.on('data', (c) => got.push(c));
  await backup.write(s.store, s.media, out, { seal: SEAL, ...opts });
  return Buffer.concat(got);
}

async function inner(sealed, seal = SEAL) {
  const got = [];
  await pipeline(Readable.from([sealed]), crypt.openStream(seal), new Writable({ write(c, e, cb) { got.push(c); cb(); } }));
  return Buffer.concat(got);
}
const plainPack = async (s, opts) => inner(await pack(s, opts));

const chunked = (buf, n = 700) => Readable.from(Array.from({ length: Math.ceil(buf.length / n) }, (_, i) => buf.subarray(i * n, (i + 1) * n)));

function unpack(gz) {
  const raw = zlib.gunzipSync(gz);
  const len = raw.readUInt32BE(6);
  const header = JSON.parse(raw.subarray(10, 10 + len).toString());
  const files = [];
  let at = 10 + len;
  while (at < raw.length) {
    const n = raw[at];
    const id = raw.toString('ascii', at + 1, at + 1 + n);
    const size = Number(raw.readBigUInt64BE(at + 1 + n));
    files.push({ id, data: raw.subarray(at + 9 + n, at + 9 + n + size) });
    at += 9 + n + size;
  }
  return { raw, header, files };
}

function entry(id, data, size = data.length) {
  const size8 = Buffer.alloc(8);
  size8.writeBigUInt64BE(BigInt(size));
  return Buffer.concat([Buffer.from([id.length]), Buffer.from(id), size8, data]);
}

function build(header, files, { magic = 'TMBK1\n', headerLen } = {}) {
  const head = Buffer.from(typeof header === 'string' ? header : JSON.stringify(header));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(headerLen === undefined ? head.length : headerLen);
  return zlib.gzipSync(Buffer.concat([Buffer.from(magic), len, head, ...files]));
}

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

async function target() {
  const t = site();
  sessionLib.save(t.store, { title: 'Old Title', youtube: { url: KEPT_YT, key: 'KEEP-ME' } });
  liveState.block(t.store, sessionLib.get(t.store), 'Stale Block');
  settingsLib.write(t.store, { origin: NEW_ORIGIN });
  return t;
}

const state = (t) => JSON.stringify([t.store.all('media'), t.store.all('recordings'), sessionLib.get(t.store), t.store.all('live-blocks'), t.store.all('live')]);

async function refused(t, gz, status = 400) {
  const before = state(t);
  await assert.rejects(restore(t.store, t.media, chunked(gz)), (err) => err.status === status && typeof err.message === 'string' && err.message.length > 0);
  assert.deepEqual(filesIn(t), [], 'no file is left behind');
  assert.equal(state(t), before, 'no record changed');
}

test('a round trip without recordings brings the session, the filter, the blocks and the host files', async () => {
  const s = await full();
  const gz = await pack(s, { recordings: false });
  const t = await target();
  const done = await restore(t.store, t.media, chunked(gz));
  assert.deepEqual(done, { files: 2, recordings: 0 });
  const session = sessionLib.get(t.store);
  assert.equal(session.title, 'The Session');
  assert.equal(session.hostName, 'John Smith');
  assert.equal(session.accent, '#112233');
  assert.equal(session.logo, s.logo.id);
  assert.equal(session.studio.layout, 'spotlight');
  assert.deepEqual([session.youtube.url, session.youtube.key], [KEPT_YT, 'KEEP-ME'], 'a stream key stays with the server it was typed for');
  const live = liveState.get(t.store, session);
  assert.equal(live.chatFilter, 'stars');
  assert.deepEqual(live.chatWords, ['zork', 'blat']);
  assert.equal(live.chatDefault, false);
  assert.deepEqual(liveState.blocks(t.store, session.id).map((b) => b.name), ['Troll One']);
  assert.equal(settingsLib.read(t.store).origin, NEW_ORIGIN);
  assert.equal(t.store.all('recordings').length, 0);
  assert.deepEqual(filesIn(t), [s.logo.id, s.sound.id].sort());
  assert.deepEqual(fs.readFileSync(t.media.filePath(s.logo)), fs.readFileSync(s.media.filePath(s.logo)));
  const rec = t.media.get(s.sound.id);
  assert.equal(rec.role, 'sound');
  assert.equal(rec.sha256, s.sound.sha256);
  assert.equal(rec.accountId, 'owner');
  assert.equal(t.media.get(s.take.id), null, 'a recording file is left out without the switch');
});

test('a round trip with recordings brings the rows and their files, and a second restore adds nothing', async () => {
  const s = await full();
  const gz = await pack(s, { recordings: true });
  const t = await target();
  assert.deepEqual(await restore(t.store, t.media, chunked(gz)), { files: 3, recordings: 1 });
  const rec = t.store.get('recordings', 'rec1');
  assert.equal(rec.roomCode, '');
  assert.equal(rec.state, 'mixed');
  assert.equal(rec.extraField, undefined);
  assert.equal(rec.mix.mediaId, s.take.id);
  assert.equal(rec.tracks[0].tokenHash, '');
  assert.deepEqual(rec.tracks[0].upKeys, []);
  assert.equal(rec.tracks[0].upKey, undefined);
  assert.equal(rec.tracks[0].peerId, 'p1');
  assert.deepEqual(fs.readFileSync(t.media.filePath(s.take)), fs.readFileSync(s.media.filePath(s.take)));
  assert.deepEqual(await restore(t.store, t.media, chunked(gz)), { files: 0, recordings: 0 });
  assert.equal(t.store.all('media').length, 3);
  assert.equal(t.store.all('recordings').length, 1);
});

test('nothing tied to the old server or to a password is in the file', async () => {
  const s = await full();
  for (const recordings of [false, true]) {
    const raw = zlib.gunzipSync(await plainPack(s, { recordings }));
    for (const word of [...SECRETS, s.secret, s.hash, 'passkey', 'sign-in', 'studio-rooms', 'ROOM1', 'turnApiToken', 'iceServers', '"key"', 'password', 'totp']) {
      assert.equal(raw.includes(Buffer.from(word)), false, `${word} is not in the archive (recordings ${recordings})`);
    }
  }
});

test('the disk floor is kept', async () => {
  const s = await full();
  const gz = await pack(s, { recordings: false });
  const t = site({ freeFloor: Number.MAX_SAFE_INTEGER });
  await refused(t, gz, 507);
});

test('the storage cap is kept', async () => {
  const s = await full();
  const gz = await pack(s, { recordings: false });
  const t = site({ capBytes: 1 });
  await refused(t, gz, 507);
  assert.equal(t.store.all('media').length, 0);
});

test('hostile files are refused and leave nothing behind', async () => {
  const s = await full();
  const good = await plainPack(s, { recordings: false });
  const { header, files } = unpack(good);
  const ok = files.map((f) => entry(f.id, f.data));
  const t = await target();
  const clone = () => JSON.parse(JSON.stringify(header));

  await refused(t, build(header, ok, { magic: 'XXXXX\n' }));
  await refused(t, build(header, ok, { headerLen: backup.HEADER_MAX + 1 }));
  await refused(t, zlib.gzipSync(Buffer.from('TMBK1\n')));
  await refused(t, Buffer.from('this is plain text, not a gzip file at all'));
  await refused(t, good.subarray(0, good.length - 25));

  const badId = clone();
  badId.media[0].id = '../x';
  await refused(t, build(badId, [entry('../x', files[0].data), ok[1]]));

  const badRole = clone();
  badRole.media[0].role = 'tracks';
  await refused(t, build(badRole, ok));
  const badKind = clone();
  badKind.media[0].kind = 'document';
  await refused(t, build(badKind, ok));
  const svg = clone();
  svg.media[0].mime = 'image/svg+xml';
  await refused(t, build(svg, ok));
  const huge = clone();
  huge.media[1].bytes = 5 * 1024 * 1024 * 1024;
  await refused(t, build(huge, ok));

  await refused(t, build(header, [ok[0], entry('stranger01', Buffer.from('x')), ok[1]]));
  await refused(t, build(header, [ok[0], entry(files[1].id, files[1].data, files[1].data.length + 1)]));
  await refused(t, build(header, [ok[0], ok[0], ok[1]]));
  await refused(t, build(header, [ok[0]]));
  await refused(t, build(header, [ok[0], ok[1], Buffer.from([0])]), 413);

  const sum = clone();
  sum.media[1].sha256 = sha(Buffer.from('other'));
  await refused(t, build(sum, ok));
  const flipped = Buffer.from(files[1].data);
  flipped[flipped.length - 1] ^= 1;
  await refused(t, build(header, [ok[0], entry(files[1].id, flipped)]));

  const twice = clone();
  twice.media.push(twice.media[0]);
  await refused(t, build(twice, ok));
  const orphan = clone();
  orphan.media[0].role = '';
  await refused(t, build(orphan, ok));
  const tooMany = clone();
  tooMany.media = Array.from({ length: backup.FILES_MAX + 1 }, (_, i) => ({ ...header.media[0], id: `f${i}` }));
  await refused(t, build(tooMany, []));
  const badFilter = clone();
  badFilter.live.chatFilter = 'loud';
  await refused(t, build(badFilter, ok));
});

const form = (fields) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
const upload = (bytes, headers = {}) => ({ method: 'POST', headers: { 'content-type': 'application/octet-stream', ...headers }, body: bytes });

async function route(s, t) {
  pace.reset();
  const serve = (parts) => {
    const k = kit({ store: parts.store });
    return http.createServer(async (req, res) => {
      const p = new URL(req.url, 'http://x').pathname;
      const page = (errors, status) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(errors)); return true; };
      if (!(await hostBackup.backup(k, { ...parts, page }, req, res, p))) { res.writeHead(404); res.end(); }
    });
  };
  const src = serve({ store: s.store, media: s.media });
  const dst = serve({ store: t.store, media: t.media });
  await Promise.all([src, dst].map((x) => new Promise((r) => x.listen(0, '127.0.0.1', r))));
  const at = (x) => `http://127.0.0.1:${x.address().port}`;
  return { from: at(src), to: at(dst), stop: () => { src.close(); dst.close(); } };
}

test('the settings route: download sealed with a typed passphrase, restore needs it, nothing else answered', async () => {
  pace.reset();
  const s = await full();
  const t = await target();
  const r = await route(s, t);
  try {
    assert.equal((await fetch(`${r.from}/settings/backup?recordings=1`)).status, 404, 'no download by address');
    const get = await fetch(`${r.from}/settings/backup`, form({ recordings: '1', passphrase: PASSPHRASE, again: PASSPHRASE }));
    assert.equal(get.status, 200);
    assert.match(get.headers.get('content-disposition'), /^attachment; filename="talkmorphic-backup-\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.tmbk"$/);
    const bytes = Buffer.from(await get.arrayBuffer());
    assert.ok(bytes.subarray(0, 6).equals(Buffer.from('TMBK2\n')), 'sealed');
    for (const word of ['The Session', 'ding.wav', 'Troll One', 'RIFF']) assert.equal(bytes.includes(Buffer.from(word)), false, `${word} is not readable in the download`);
    assert.equal((await fetch(`${r.to}/settings/other`)).status, 404);
    const bad = await fetch(`${r.to}/settings/restore`, upload(Buffer.from('nope')));
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: 'Not a backup file' });
    const none = await fetch(`${r.to}/settings/restore`, upload(bytes));
    assert.equal(none.status, 422);
    assert.deepEqual(await none.json(), { error: 'Passphrase needed' });
    const wrong = await fetch(`${r.to}/settings/restore`, upload(bytes, { 'x-passphrase': encodeURIComponent('not the right one at all') }));
    assert.equal(wrong.status, 422);
    assert.deepEqual(await wrong.json(), { error: 'Wrong passphrase or damaged file' });
    assert.deepEqual(filesIn(t), [], 'a wrong passphrase leaves nothing behind');
    const put = await fetch(`${r.to}/settings/restore`, upload(bytes, { 'x-passphrase': encodeURIComponent(PASSPHRASE) }));
    assert.deepEqual(await put.json(), { ok: true, files: 3, recordings: 1 });
  } finally { r.stop(); }
});

test('a download is refused without a long enough passphrase, typed twice the same, and is paced', async () => {
  pace.reset();
  const s = await full();
  const r = await route(s, await target());
  try {
    const ask = async (fields) => { const res = await fetch(`${r.from}/settings/backup`, form(fields)); return [res.status, res.headers.get('content-type'), res.status === 200 ? '' : await res.json()]; };
    assert.deepEqual(await ask({ passphrase: '', again: '' }), [422, 'application/json', { passphrase: 'Minimum 12 characters.' }]);
    assert.deepEqual(await ask({ passphrase: 'short one', again: 'short one' }), [422, 'application/json', { passphrase: 'Minimum 12 characters.' }]);
    assert.deepEqual(await ask({ passphrase: PASSPHRASE, again: `${PASSPHRASE}x` }), [422, 'application/json', { passphrase: 'Passphrases differ' }]);
    assert.deepEqual(await ask({ passphrase: 'x'.repeat(201), again: 'x'.repeat(201) }), [422, 'application/json', { passphrase: 'Maximum 200 characters.' }]);
    for (let i = 0; i < 20; i++) await ask({ passphrase: '', again: '' });
    assert.equal((await ask({ passphrase: PASSPHRASE, again: PASSPHRASE }))[2].passphrase, pace.SLOW, 'tries are paced');
  } finally { r.stop(); }
});

test('a backup from before sealing is still restored through the route, and never written again', async () => {
  const s = await full();
  const old = await plainPack(s, { recordings: false });
  const t = await target();
  const r = await route(s, t);
  try {
    const put = await fetch(`${r.to}/settings/restore`, upload(old));
    assert.deepEqual(await put.json(), { ok: true, files: 2, recordings: 0 });
    await assert.rejects(backup.write(s.store, s.media, new PassThrough(), { recordings: false }), /sealed with/);
  } finally { r.stop(); }
});

test('a file sealed with the studio key restores here with no passphrase, and not under another key', async () => {
  const s = await full();
  const sealed = await pack(s, { recordings: false });
  const t = await target();
  const before = state(t);
  await assert.rejects(backup.restore(t.store, t.media, chunked(sealed), { seal: { key: crypto.randomBytes(32) } }), (e) => e.status === 422 && e.message === 'Wrong key or damaged file');
  assert.equal(state(t), before);
  assert.deepEqual(await restore(t.store, t.media, chunked(sealed)), { files: 2, recordings: 0 });
});

test('a sealed file that is cut, changed or added to is refused and leaves nothing', async () => {
  const s = await full();
  const sealed = await pack(s, { recordings: true });
  const t = await target();
  await refused(t, sealed.subarray(0, sealed.length - 5));
  await refused(t, sealed.subarray(0, 30));
  await refused(t, Buffer.concat([sealed, Buffer.from([1, 2, 3, 4, 5])]));
  const flip = (at) => { const b = Buffer.from(sealed); b[at] ^= 1; return b; };
  await refused(t, flip(sealed.length - 1), 422);
  await refused(t, flip(60), 422);
  await refused(t, flip(6), 400);
});

function swap(header, files, id, data, mime) {
  const h = JSON.parse(JSON.stringify(header));
  const m = h.media.find((x) => x.id === id);
  Object.assign(m, { bytes: data.length, sha256: sha(data), ...(mime ? { mime } : {}) });
  return build(h, files.map((f) => entry(f.id, f.id === id ? data : f.data)));
}

test('a picture is cleaned as an upload is, and bytes that are not what they say are refused', async () => {
  const s = await full();
  const { header, files } = unpack(await plainPack(s, { recordings: false }));
  const base = png();
  const text = Buffer.from('tEXtAuthor\0John Smith');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(text));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(text.length - 4);
  const dirty = Buffer.concat([base.subarray(0, 33), len, text, crc, base.subarray(33)]);
  const t = await target();
  assert.deepEqual(await restore(t.store, t.media, chunked(swap(header, files, s.logo.id, dirty))), { files: 2, recordings: 0 });
  const kept = fs.readFileSync(t.media.filePath(s.logo));
  assert.equal(kept.includes(Buffer.from('John Smith')), false, 'the picture is cleaned');
  assert.equal(t.media.get(s.logo.id).bytes, kept.length);
  assert.equal(t.media.get(s.logo.id).sha256, sha(kept));
  const u = await target();
  await refused(u, swap(header, files, s.sound.id, base, 'audio/wav'));
  await refused(u, swap(header, files, s.logo.id, wav(10), 'image/png'));
  await refused(u, swap(header, files, s.logo.id, Buffer.from('not a picture at all'), 'image/png'));
});

test('a recording row is rebuilt from known fields and may only name files in the list, of the right kind', async () => {
  const s = await full();
  const { header, files } = unpack(await plainPack(s, { recordings: true }));
  const ok = files.map((f) => entry(f.id, f.data));
  const t = await target();
  const edit = (fn) => { const h = JSON.parse(JSON.stringify(header)); fn(h.recordings[0]); return build(h, ok); };
  await refused(t, edit((r) => { r.mix.mediaId = 'neverSent_01'; }));
  await refused(t, edit((r) => { r.tracks[0].mediaId = s.logo.id; }));
  await refused(t, edit((r) => { r.video = { mediaId: s.take.id }; }));
  await refused(t, edit((r) => { r.id = '../up'; }));
  const done = await restore(t.store, t.media, chunked(edit((r) => {
    Object.assign(r, { state: 'live', roomCode: 'EVIL', accountId: 'someone', evil: 1 });
    Object.assign(r.tracks[0], { tokenHash: 'EVIL', linkHash: 'EVIL', upKeys: ['EVIL'], extra: 1 });
  })));
  assert.deepEqual(done, { files: 3, recordings: 1 });
  const row = t.store.get('recordings', 'rec1');
  assert.equal(row.state, 'stopped');
  assert.equal(row.roomCode, '');
  assert.equal(row.accountId, 'owner');
  assert.equal(row.evil, undefined);
  assert.equal(row.tracks[0].extra, undefined);
  assert.equal(row.tracks[0].tokenHash, '');
  assert.deepEqual(row.tracks[0].upKeys, []);
});

test('keys that reach the prototype are dropped, and the look is held to the look rules', async () => {
  const s = await full();
  const { header, files } = unpack(await plainPack(s, { recordings: true }));
  const ok = files.map((f) => entry(f.id, f.data));
  const t = await target();
  const h = JSON.parse(JSON.stringify(header));
  h.session.studio = { layout: 'evil', backdrop: { kind: 'colour', value: 'x'.repeat(1000) }, extra: { a: 1 }, title: { scale: 99, colour: 'red' }, ad: 'gone' };
  const json = JSON.stringify(h).replace('"look":{', '"look":{"__proto__":{"polluted":"yes"},');
  assert.ok(json.includes('"__proto__"'));
  await restore(t.store, t.media, chunked(build(json, ok)));
  assert.equal({}.polluted, undefined);
  const row = t.store.get('recordings', 'rec1');
  assert.equal(Object.hasOwn(row.look, '__proto__'), false);
  const studio = sessionLib.get(t.store).studio;
  assert.equal(studio.layout, 'grid');
  assert.equal(studio.backdrop.value.length, 200);
  assert.equal(studio.extra, undefined);
  assert.equal(studio.title.scale, 2.5);
  assert.equal(studio.ad, '', 'an ad picture that is not here is cleared');
  const long = JSON.parse(JSON.stringify(header));
  long.session.title = 'x'.repeat(500);
  await refused(await target(), build(long, ok));
});

test('a second restore while one runs is refused, and a stalled upload frees the place', async () => {
  const s = await full();
  const good = await pack(s, { recordings: false });
  const t = await target();
  const hang = new PassThrough();
  hang.write(good.subarray(0, 20));
  const first = restore(t.store, t.media, hang);
  await assert.rejects(restore(t.store, t.media, chunked(good)), (e) => e.status === 409);
  hang.destroy(new Error('gone'));
  await assert.rejects(first, (e) => e.status === 400);

  const stalled = new PassThrough();
  stalled.write(good.subarray(0, 20));
  await assert.rejects(restore(t.store, t.media, stalled, { idleMs: 30 }), (e) => e.status === 408);
  assert.deepEqual(await restore(t.store, t.media, chunked(good)), { files: 2, recordings: 0 });
  const slow = new PassThrough();
  slow.write(good.subarray(0, 20));
  await assert.rejects(restore(t.store, t.media, slow, { wholeMs: 30 }), (e) => e.status === 408);
});

test('a file that unpacks to more than the header says is cut off', async () => {
  const s = await full();
  const { header, files } = unpack(await plainPack(s, { recordings: false }));
  const ok = files.map((f) => entry(f.id, f.data));
  await refused(await target(), build(header, [...ok, Buffer.alloc(30 * 1024 * 1024)]), 413);
});

test('a restore that fails while saving puts everything back and says so', async (tc) => {
  const s = await full();
  const gz = await pack(s, { recordings: true });
  const t = await target();
  const save = t.store.save.bind(t.store);
  t.store.save = (n, rows) => { if (n === 'recordings') throw new Error('disk full'); return save(n, rows); };
  const said = tc.mock.method(console, 'error', () => {});
  await refused(t, gz, 500);
  assert.ok(said.mock.calls.some((c) => /recordings could not be put back/.test(String(c.arguments[0]))));
});

test('a file already on the disk under an id is not overwritten', async () => {
  const s = await full();
  const gz = await pack(s, { recordings: false });
  const t = await target();
  const orphan = path.join(t.dir, 'files', s.sound.id);
  fs.writeFileSync(orphan, 'orphan');
  await assert.rejects(restore(t.store, t.media, chunked(gz)), (e) => e.status === 409);
  assert.equal(fs.readFileSync(orphan, 'utf8'), 'orphan');
  assert.deepEqual(filesIn(t), [s.sound.id]);
  assert.equal(t.store.all('media').length, 0);
});

test('a download that is dropped part way lets go of its file', { timeout: 15000 }, async () => {
  const s = site();
  const data = crypto.randomBytes(20 * 1024 * 1024);
  fs.writeFileSync(path.join(s.dir, 'files', 'bigfile000001'), data);
  s.store.put('media', { id: 'bigfile000001', accountId: 'owner', kind: 'audio', role: 'sound', mime: 'audio/wav', bytes: data.length, name: 'big.wav', sha256: sha(data), createdAt: new Date(0).toISOString() });
  const gone = new Writable({ write(chunk, enc, cb) { cb(new Error('the browser went away')); } });
  await assert.rejects(backup.write(s.store, s.media, gone, { recordings: false, seal: SEAL }));
});

test('a refused upload still gets its answer when the file is large', async () => {
  pace.reset();
  const t = await target();
  const k = kit({ store: t.store });
  const srv = http.createServer(async (req, res) => { if (!(await hostBackup.backup(k, { store: t.store, media: t.media }, req, res, new URL(req.url, 'http://x').pathname))) res.end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/settings/restore`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: crypto.randomBytes(3 * 1024 * 1024) });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'Not a backup file' });
  } finally { srv.close(); srv.closeAllConnections(); }
});

test('the file box has its error line already in place', () => {
  assert.match(hostBackup.backupCard(), /<p class="error" id="f-file-error" role="alert">&nbsp;<\/p>/);
});

test('the YouTube server comes over only where no key is set, and only as an rtmp address', async () => {
  const s = await full();
  const t = await target();
  sessionLib.save(t.store, { youtube: { url: '', key: '' } });
  await restore(t.store, t.media, chunked(await pack(s, { recordings: false })));
  assert.equal(sessionLib.get(t.store).youtube.url, OLD_YT);
  sessionLib.save(s.store, { youtube: { url: 'http://elsewhere.example/x', key: '' } });
  sessionLib.save(t.store, { youtube: { url: '', key: '' } });
  await restore(t.store, t.media, chunked(await pack(s, { recordings: false })));
  assert.equal(sessionLib.get(t.store).youtube.url, '', 'not an rtmp address');
});

test('a logo must be a picture, or a backup could put a recording on the public watch page', async () => {
  const s = await full();
  sessionLib.save(s.store, { logo: s.sound.id });
  const t = await target();
  await restore(t.store, t.media, chunked(await pack(s, { recordings: false })));
  assert.equal(sessionLib.get(t.store).logo, '');
});

test('demo content and empty files stay out of a backup, so it always restores', async () => {
  const s = await full();
  s.store.put('media', { ...s.sound, demo: true });
  const empty = await s.media.save({ accountId: 'owner', source: wav(50), name: 'empty.wav', kind: 'audio', role: 'sound' });
  s.store.put('media', { ...empty, bytes: 0 });
  fs.writeFileSync(s.media.filePath(empty), '');
  const t = await target();
  await restore(t.store, t.media, chunked(await pack(s, { recordings: false })));
  assert.deepEqual(filesIn(t), [s.logo.id]);
});

test('a restore cut off by a crash leaves no part files after the next start', async () => {
  const t = await target();
  const stray = path.join(t.dir, 'files', 'abc.part');
  fs.writeFileSync(stray, 'half a file');
  new Media(t.store, path.join(t.dir, 'files'));
  assert.equal(fs.existsSync(stray), false);
});
