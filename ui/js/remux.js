// MKV downloads, repackaged in this browser with no re-encode. A Chromium recording is a fragmented MP4 (H.264 and
(function () {
  'use strict';
  const tmSay = (typeof window !== 'undefined' && window.tmSay) || ((w) => w);


  function size(n) {
    for (let len = 1; len <= 8; len++) {
      if (n < 2 ** (7 * len) - 1) {
        const out = new Uint8Array(len);
        let v = n;
        for (let i = len - 1; i >= 0; i--) { out[i] = v % 256; v = Math.floor(v / 256); }
        out[0] |= 1 << (8 - len);
        return out;
      }
    }
    throw new Error(tmSay('Too big'));
  }

  function idBytes(id) {
    const out = [];
    for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v % 256);
    return Uint8Array.from(out);
  }

  const uint = (n) => { const out = []; for (let v = n; v > 0 || !out.length; v = Math.floor(v / 256)) out.unshift(v % 256); return Uint8Array.from(out); };
  const float = (n) => { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, n); return new Uint8Array(b.buffer); };
  const text = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

  function cat(parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }

  function el(id, ...body) {
    const inner = cat(body.flat());
    return cat([idBytes(id), size(inner.length), inner]);
  }

  const ID = {
    EBML: 0x1A45DFA3, DocType: 0x4282, DocTypeVersion: 0x4287, DocTypeReadVersion: 0x4285,
    Segment: 0x18538067, Info: 0x1549A966, TimecodeScale: 0x2AD7B1, Duration: 0x4489, MuxingApp: 0x4D80, WritingApp: 0x5741,
    Tracks: 0x1654AE6B, TrackEntry: 0xAE, TrackNumber: 0xD7, TrackUID: 0x73C5, TrackType: 0x83, CodecID: 0x86, CodecPrivate: 0x63A2,
    Video: 0xE0, PixelWidth: 0xB0, PixelHeight: 0xBA, Audio: 0xE1, SamplingFrequency: 0xB5, Channels: 0x9F, CodecDelay: 0x56AA, SeekPreRoll: 0x56BB,
    Cluster: 0x1F43B675, Timecode: 0xE7, SimpleBlock: 0xA3,
  };

  const ebmlHeader = (doc) => el(ID.EBML, el(ID.DocType, text(doc)), el(ID.DocTypeVersion, uint(4)), el(ID.DocTypeReadVersion, uint(2)));


  const u32 = (b, at) => ((b[at] << 24) >>> 0) + (b[at + 1] << 16) + (b[at + 2] << 8) + b[at + 3];
  const u16 = (b, at) => (b[at] << 8) + b[at + 1];
  const type = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

  function boxes(b, from = 0, to = b.length) {
    const out = [];
    for (let at = from; at + 8 <= to;) {
      let len = u32(b, at);
      let head = 8;
      if (len === 1) { len = u32(b, at + 8) * 4294967296 + u32(b, at + 12); head = 16; }
      if (len === 0) len = to - at;
      if (len < head || at + len > to) break;
      out.push({ type: type(b, at + 4), start: at, end: at + len, body: at + head });
      at += len;
    }
    return out;
  }
  const child = (b, box, name) => boxes(b, box.body, box.end).find((x) => x.type === name);
  const path = (b, box, names) => names.reduce((x, n) => x && child(b, x, n), box);

  function readMoov(b, moov) {
    const tracks = [];
    for (const trak of boxes(b, moov.body, moov.end).filter((x) => x.type === 'trak')) {
      const tkhd = child(b, trak, 'tkhd');
      const id = u32(b, tkhd.body + (b[tkhd.body] === 1 ? 20 : 12));
      const mdhd = path(b, trak, ['mdia', 'mdhd']);
      const scale = u32(b, mdhd.body + (b[mdhd.body] === 1 ? 20 : 12));
      const stsd = path(b, trak, ['mdia', 'minf', 'stbl', 'stsd']);
      const entry = boxes(b, stsd.body + 8, stsd.end)[0];
      if (entry.type === 'avc1' || entry.type === 'avc3') {
        const avcC = boxes(b, entry.body + 78, entry.end).find((x) => x.type === 'avcC');
        tracks.push({ id, scale, kind: 'video', width: u16(b, entry.body + 24), height: u16(b, entry.body + 26), priv: b.slice(avcC.body, avcC.end) });
      } else if (entry.type === 'Opus') {
        const dOps = boxes(b, entry.body + 28, entry.end).find((x) => x.type === 'dOps');
        tracks.push({ id, scale, kind: 'audio', ...opusFromDops(b.subarray(dOps.body, dOps.end)) });
      } else throw new Error(tmSay('Cannot repackage this recording'));
    }
    return tracks;
  }

  function opusFromDops(d) {
    const channels = d[1];
    const preSkip = (d[2] << 8) + d[3];
    const rate = u32(d, 4);
    const head = new Uint8Array(19 + (d[10] ? d.length - 11 : 0));
    head.set(text('OpusHead'), 0);
    head[8] = 1; head[9] = channels;
    head[10] = preSkip & 255; head[11] = preSkip >> 8;
    new DataView(head.buffer).setUint32(12, rate, true);
    head[16] = d[9]; head[17] = d[8]; head[18] = d[10];
    if (d[10]) head.set(d.subarray(11), 19);
    return { channels, rate: rate || 48000, preSkip, priv: head };
  }

  function readFragment(b, moof, mdat, tracks, clock) {
    const out = [];
    for (const traf of boxes(b, moof.body, moof.end).filter((x) => x.type === 'traf')) {
      const tfhd = child(b, traf, 'tfhd');
      const flags = (b[tfhd.body + 1] << 16) | (b[tfhd.body + 2] << 8) | b[tfhd.body + 3];
      const id = u32(b, tfhd.body + 4);
      const track = tracks.find((t) => t.id === id);
      let at = tfhd.body + 8;
      let base = moof.start;
      if (flags & 1) { base = u32(b, at) * 4294967296 + u32(b, at + 4); at += 8; }
      if (flags & 2) at += 4;
      let defDur = 0, defSize = 0, defFlags = 0;
      if (flags & 8) { defDur = u32(b, at); at += 4; }
      if (flags & 0x10) { defSize = u32(b, at); at += 4; }
      if (flags & 0x20) { defFlags = u32(b, at); }
      const tfdt = child(b, traf, 'tfdt');
      if (tfdt) clock[id] = b[tfdt.body] === 1 ? u32(b, tfdt.body + 4) * 4294967296 + u32(b, tfdt.body + 8) : u32(b, tfdt.body + 4);
      for (const trun of boxes(b, traf.body, traf.end).filter((x) => x.type === 'trun')) {
        const tf = (b[trun.body + 1] << 16) | (b[trun.body + 2] << 8) | b[trun.body + 3];
        const count = u32(b, trun.body + 4);
        let p = trun.body + 8;
        let data = base;
        if (tf & 1) { data = base + (u32(b, p) | 0); p += 4; }
        let firstFlags = null;
        if (tf & 4) { firstFlags = u32(b, p); p += 4; }
        for (let i = 0; i < count; i++) {
          const dur = tf & 0x100 ? u32(b, (p += 4) - 4) : defDur;
          const len = tf & 0x200 ? u32(b, (p += 4) - 4) : defSize;
          const sf = tf & 0x400 ? u32(b, (p += 4) - 4) : i === 0 && firstFlags !== null ? firstFlags : defFlags;
          const cto = tf & 0x800 ? (u32(b, (p += 4) - 4) | 0) : 0;
          const t = clock[id] || 0;
          if (data + len > mdat.end) throw new Error(tmSay('Recording cut short'));
          const ms = (x) => Math.max(0, Math.round((x * 1000) / track.scale));
          out.push({ track: tracks.indexOf(track) + 1, decode: ms(t), ms: ms(t + cto), end: ms(t + cto + dur), key: track.kind === 'audio' || !(sf & 0x10000), bytes: b.subarray(data, data + len) });
          clock[id] = t + dur;
          data += len;
        }
      }
    }
    return out.sort((x, y) => x.decode - y.decode);
  }

  function clusters(samples) {
    const out = [];
    let start = null, blocks = [];
    const close = () => { if (blocks.length) out.push(el(ID.Cluster, el(ID.Timecode, uint(start)), ...blocks)); blocks = []; };
    for (const s of samples) {
      if (start === null || Math.abs(s.ms - start) > 30000) { close(); start = s.ms; }
      const head = new Uint8Array(4);
      head[0] = 0x80 | s.track;
      new DataView(head.buffer).setInt16(1, s.ms - start);
      head[3] = s.key ? 0x80 : 0;
      blocks.push(el(ID.SimpleBlock, head, s.bytes));
    }
    close();
    return out;
  }

  function trackEntries(tracks) {
    return el(ID.Tracks, ...tracks.map((t, i) => el(ID.TrackEntry,
      el(ID.TrackNumber, uint(i + 1)), el(ID.TrackUID, uint(i + 1)),
      ...(t.kind === 'video'
        ? [el(ID.TrackType, uint(1)), el(ID.CodecID, text('V_MPEG4/ISO/AVC')), el(ID.CodecPrivate, t.priv), el(ID.Video, el(ID.PixelWidth, uint(t.width)), el(ID.PixelHeight, uint(t.height)))]
        : [el(ID.TrackType, uint(2)), el(ID.CodecID, text('A_OPUS')), el(ID.CodecPrivate, t.priv), el(ID.CodecDelay, uint(Math.round(t.preSkip * 1e9 / 48000))), el(ID.SeekPreRoll, uint(80000000)), el(ID.Audio, el(ID.SamplingFrequency, float(t.rate)), el(ID.Channels, uint(t.channels)))]))));
  }

  async function mp4ToMkv(next) {
    let buf = new Uint8Array(0), tracks = null, moof = null, last = 0;
    const clock = {};
    const body = [];
    for (;;) {
      const { done, value } = await next();
      if (value) buf = cat([buf, value]);
      let used = 0;
      for (const box of boxes(buf)) {
        if (box.end > buf.length) break;
        if (box.type === 'moov') tracks = readMoov(buf, box);
        else if (box.type === 'moof') moof = buf.slice(box.start, box.end);
        else if (box.type === 'mdat' && moof && tracks) {
          const joined = cat([moof, buf.subarray(box.start, box.end)]);
          const m = boxes(joined, 0, moof.length)[0];
          const d = { end: joined.length };
          const samples = readFragment(joined, m, d, tracks, clock).map((s) => ({ ...s, bytes: s.bytes.slice() }));
          body.push(...clusters(samples));
          for (const x of samples) last = Math.max(last, x.end);
          moof = null;
        }
        used = box.end;
      }
      buf = buf.slice(used);
      if (done) break;
    }
    if (!tracks) throw new Error(tmSay('Not an MP4 recording'));
    const info = el(ID.Info, el(ID.TimecodeScale, uint(1000000)), el(ID.Duration, float(last)), el(ID.MuxingApp, text('Talkmorphic')), el(ID.WritingApp, text('Talkmorphic')));
    const inner = [info, trackEntries(tracks), ...body];
    let n = 0;
    for (const p of inner) n += p.length;
    return [ebmlHeader('matroska'), idBytes(ID.Segment), size(n), ...inner];
  }

  async function webmToMkv(next) {
    const first = await next();
    let head = first.value || new Uint8Array(0);
    while (head.length < 64) { const more = await next(); if (more.done) break; head = cat([head, more.value]); }
    if (head[0] !== 0x1A || head[1] !== 0x45 || head[2] !== 0xDF || head[3] !== 0xA3) throw new Error(tmSay('Not a WebM recording'));
    const lenBytes = 8 - Math.floor(Math.log2(head[4]));
    let len = head[4] & ((1 << (8 - lenBytes)) - 1);
    for (let i = 1; i < lenBytes; i++) len = len * 256 + head[4 + i];
    const rest = [head.slice(4 + lenBytes + len)];
    for (;;) { const { done, value } = await next(); if (done) break; rest.push(value); }
    return [ebmlHeader('matroska'), ...rest];
  }

  async function toMkv(read) {
    let held = await read();
    const next = () => { if (held) { const h = held; held = null; return Promise.resolve(h); } return read(); };
    const v = held.value || new Uint8Array(0);
    return v[0] === 0x1A && v[1] === 0x45 ? webmToMkv(next) : mp4ToMkv(next);
  }

  if (typeof window !== 'undefined') window.TalkmorphicRemux = { toMkv };
  if (typeof module !== 'undefined') module.exports = { toMkv };
}());
