/* Putting one person's take back together as one file, in their own
   browser, without opening the audio.

   Whoever joins late, leaves or comes back, their file starts at the
   start of the take. Any conversion happens in the browser, so nothing
   weighs down the server.

   This is the earlier studio's splice (server/src/recording/splice.js)
   moved into the browser. The recorded parts are copied
   through untouched, packet for packet, and the silence in front of and
   between them is manufactured:

     Opus          whole Opus packets. Silence is the three-byte packet
                   the standard reserves for it, and the file is an Ogg:
                   the same packets in a different envelope, which
                   Audacity opens on its own.

   Nothing looks at a sample value. A part is a Blob and a millisecond of
   the take it began at; the answer is a Blob and where the silence went.
   Blobs are read a window at a time, so a long take costs no more memory
   than a short one. The same file loads in Node for the tests. */
(function (root) {
  'use strict';

  const ID = {
    segment: 0x18538067, tracks: 0x1654ae6b, trackEntry: 0xae, codecId: 0x86, codecPrivate: 0x63a2,
    audio: 0xe1, samplingFrequency: 0xb5, channels: 0x9f,
    cluster: 0x1f43b675, simpleBlock: 0xa3, blockGroup: 0xa0, block: 0xa1,
  };

  function readVint(buf, pos, strip) {
    const first = buf[pos];
    if (first === undefined) return null;
    let len = 1;
    for (let mask = 0x80; mask && !(first & mask); mask >>= 1) len++;
    if (len > 8 || pos + len > buf.length) return null;
    let value = strip ? first & (0xff >> len) : first;
    let allOnes = (first & (0xff >> len)) === (0xff >> len);
    for (let i = 1; i < len; i++) {
      value = value * 256 + buf[pos + i];
      if (buf[pos + i] !== 0xff) allOnes = false;
    }
    return { value, len, unknown: strip && allOnes };
  }
  function readUint(buf) { let n = 0; for (const b of buf) n = n * 256 + b; return n; }
  function readFloat(buf) {
    const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (buf.length === 4) return v.getFloat32(0);
    if (buf.length === 8) return v.getFloat64(0);
    return 0;
  }
  function walk(buf, start, end, onElement) {
    let pos = start;
    while (pos < end) {
      const id = readVint(buf, pos, false);
      if (!id) return;
      const size = readVint(buf, pos + id.len, true);
      if (!size) return;
      const bodyAt = pos + id.len + size.len;
      const bodyEnd = size.unknown ? end : Math.min(end, bodyAt + size.value);
      onElement(id.value, bodyAt, bodyEnd, pos);
      pos = bodyEnd;
    }
  }
  const latin1 = (buf) => { let s = ''; for (const b of buf) s += String.fromCharCode(b); return s; };
  function readTracks(buf, at, end, out) {
    walk(buf, at, end, (id, a, e) => {
      if (id !== ID.trackEntry) return;
      walk(buf, a, e, (tid, ta, te) => {
        if (tid === ID.codecId) out.codec = latin1(buf.subarray(ta, te)).replace(/\0+$/, '');
        else if (tid === ID.codecPrivate) out.codecPrivate = buf.slice(ta, te);
        else if (tid === ID.audio) {
          walk(buf, ta, te, (aid, aa, ae) => {
            if (aid === ID.samplingFrequency) out.sampleRate = Math.round(readFloat(buf.subarray(aa, ae)));
            else if (aid === ID.channels) out.channels = readUint(buf.subarray(aa, ae));
          });
        }
      });
    });
  }
  function blockPayloads(buf, at, end) {
    const track = readVint(buf, at, true);
    if (!track) return [];
    let pos = at + track.len + 3;
    const flags = buf[at + track.len + 2];
    const lacing = (flags >> 1) & 3;
    if (lacing === 0) return [buf.subarray(pos, end)];
    const frames = buf[pos++] + 1;
    const sizes = [];
    if (lacing === 2) {
      const each = (end - pos) / frames;
      for (let i = 0; i < frames; i++) sizes.push(each);
    } else if (lacing === 1) {
      for (let i = 0; i < frames - 1; i++) {
        let n = 0;
        while (buf[pos] === 0xff) { n += 255; pos++; }
        n += buf[pos++];
        sizes.push(n);
      }
    } else {
      const first = readVint(buf, pos, true);
      pos += first.len;
      sizes.push(first.value);
      let prev = first.value;
      for (let i = 1; i < frames - 1; i++) {
        const d = readVint(buf, pos, true);
        pos += d.len;
        const bias = (1 << (7 * d.len - 1)) - 1;
        prev += d.value - bias;
        sizes.push(prev);
      }
    }
    const out = [];
    for (const n of sizes) { out.push(buf.subarray(pos, pos + n)); pos += n; }
    out.push(buf.subarray(pos, end));
    return out;
  }

  class BlockReader {
    constructor(blob, { window = 1 << 20 } = {}) {
      this.blob = blob;
      this.windowSize = window;
      this.buf = new Uint8Array(0);
      this.cursor = 0;
      this.filePos = 0;
      this.eof = false;
      this.info = { codec: '', sampleRate: 48000, channels: 1, codecPrivate: null };
    }
    async ensure(n) {
      while (!this.eof && this.buf.length - this.cursor < n) {
        if (this.cursor > 0) { this.buf = this.buf.subarray(this.cursor); this.filePos += this.cursor; this.cursor = 0; }
        const from = this.filePos + this.buf.length;
        const want = Math.max(this.windowSize, n);
        const chunk = new Uint8Array(await this.blob.slice(from, from + want).arrayBuffer());
        if (!chunk.length) { this.eof = true; break; }
        const joined = new Uint8Array(this.buf.length + chunk.length);
        joined.set(this.buf, 0);
        joined.set(chunk, this.buf.length);
        this.buf = joined;
      }
      return this.buf.length - this.cursor >= n;
    }
    async vint(strip) {
      if (!(await this.ensure(8)) && this.buf.length - this.cursor < 1) return null;
      const v = readVint(this.buf, this.cursor, strip);
      if (!v) return null;
      this.cursor += v.len;
      return v;
    }
    async forEachBlock(onPayload) {
      for (;;) {
        if (!(await this.ensure(12)) && this.buf.length - this.cursor < 2) return;
        const startCursor = this.cursor;
        const id = await this.vint(false);
        if (!id) return;
        const size = await this.vint(true);
        if (!size) return;
        if (id.value === ID.segment || id.value === ID.cluster || id.value === ID.blockGroup) continue;
        if (size.unknown) { this.cursor = startCursor + 1; continue; }
        const len = size.value;
        if (id.value === ID.tracks) {
          if (await this.ensure(len)) readTracks(this.buf, this.cursor, this.cursor + len, this.info);
          await this.skip(len);
          continue;
        }
        if (id.value === ID.simpleBlock || id.value === ID.block) {
          if (!(await this.ensure(len))) return;
          for (const payload of blockPayloads(this.buf, this.cursor, this.cursor + len)) await onPayload(payload.slice());
          this.cursor += len;
          continue;
        }
        await this.skip(len);
      }
    }
    async skip(n) {
      const have = this.buf.length - this.cursor;
      if (have >= n) { this.cursor += n; return; }
      this.filePos += this.buf.length + (n - have);
      this.buf = new Uint8Array(0);
      this.cursor = 0;
    }
  }

  async function info(blob) {
    const r = new BlockReader(blob, { window: 1 << 16 });
    await r.ensure(1 << 16);
    const out = { codec: '', sampleRate: 48000, channels: 1, codecPrivate: null };
    const buf = r.buf;
    walk(buf, 0, buf.length, (id, at, end) => {
      if (id !== ID.segment) return;
      walk(buf, at, end, (sid, sAt, sEnd) => { if (sid === ID.tracks) readTracks(buf, sAt, sEnd, out); });
    });
    return out;
  }
  const OGG_CRC = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let r = i << 24;
      for (let k = 0; k < 8; k++) r = r & 0x80000000 ? ((r << 1) ^ 0x04c11db7) >>> 0 : (r << 1) >>> 0;
      table[i] = r >>> 0;
    }
    return table;
  })();
  function oggCrc(buf) {
    let crc = 0;
    for (const b of buf) crc = ((crc << 8) ^ OGG_CRC[((crc >>> 24) & 0xff) ^ b]) >>> 0;
    return crc >>> 0;
  }
  function opusPacketSamples(packet) {
    if (!packet.length) return 0;
    const toc = packet[0];
    const config = toc >> 3;
    const code = toc & 3;
    let frameMs;
    if (config < 12) frameMs = [10, 20, 40, 60][config & 3];
    else if (config < 16) frameMs = [10, 20][config & 1];
    else frameMs = [2.5, 5, 10, 20][config & 3];
    let frames;
    if (code === 0) frames = 1;
    else if (code < 3) frames = 2;
    else frames = packet.length > 1 ? packet[1] & 0x3f : 1;
    return Math.round(frameMs * 48 * frames);
  }
  const opusSilencePacket = (channels) => new Uint8Array([channels > 1 ? 0xfc : 0xf8, 0xff, 0xfe]);
  const OPUS_SILENCE_MS = 20;

  class OggOpusWriter {
    constructor(write, { channels = 2, codecPrivate = null, serial = 0x434d5354 } = {}) {
      this.write = write;
      this.serial = serial >>> 0;
      this.sequence = 0;
      this.batch = [];
      this.batchBytes = 0;
      if (codecPrivate && codecPrivate.length >= 19) this.head = new Uint8Array(codecPrivate);
      else {
        const h = new Uint8Array(19);
        const v = new DataView(h.buffer);
        'OpusHead'.split('').forEach((c, i) => { h[i] = c.charCodeAt(0); });
        h[8] = 1; h[9] = channels;
        v.setUint16(10, 312, true); v.setUint32(12, 48000, true); v.setUint16(16, 0, true); h[18] = 0;
        this.head = h;
      }
      this.granule = new DataView(this.head.buffer, this.head.byteOffset).getUint16(10, true);
    }
    async begin() {
      await this.page([this.head], 0, 2);
      const vendor = new TextEncoder().encode('Talkmorphic');
      const tags = new Uint8Array(8 + 4 + vendor.length + 4);
      const v = new DataView(tags.buffer);
      'OpusTags'.split('').forEach((c, i) => { tags[i] = c.charCodeAt(0); });
      v.setUint32(8, vendor.length, true);
      tags.set(vendor, 12);
      v.setUint32(12 + vendor.length, 0, true);
      await this.page([tags], 0, 0);
    }
    async page(packets, granule, headerType) {
      const segments = [];
      for (const p of packets) {
        let left = p.length;
        while (left >= 255) { segments.push(255); left -= 255; }
        segments.push(left);
      }
      const bodyLen = packets.reduce((n, p) => n + p.length, 0);
      const whole = new Uint8Array(27 + segments.length + bodyLen);
      const v = new DataView(whole.buffer);
      'OggS'.split('').forEach((c, i) => { whole[i] = c.charCodeAt(0); });
      whole[5] = headerType;
      v.setUint32(6, granule >>> 0, true);
      v.setUint32(10, Math.floor(granule / 2 ** 32), true);
      v.setUint32(14, this.serial, true);
      v.setUint32(18, this.sequence++, true);
      whole[26] = segments.length;
      whole.set(segments, 27);
      let at = 27 + segments.length;
      for (const p of packets) { whole.set(p, at); at += p.length; }
      v.setUint32(22, oggCrc(whole), true);
      await this.write(whole);
    }
    async add(packet) {
      this.batch.push(packet);
      this.batchBytes += packet.length;
      this.granule += opusPacketSamples(packet);
      if (this.batch.length >= 50 || this.batchBytes > 40000) await this.flush(0);
    }
    async flush(headerType) {
      if (!this.batch.length) return;
      const packets = this.batch;
      this.batch = [];
      this.batchBytes = 0;
      await this.page(packets, this.granule, headerType);
    }
    async finish() {
      if (this.batch.length) await this.flush(4);
      else await this.page([new Uint8Array(0)], this.granule, 4);
    }
  }

  async function assemble(parts, { untilMs = 0 } = {}) {
    if (!parts || !parts.length) return null;
    const ordered = parts.slice().sort((a, b) => a.offsetMs - b.offsetMs);
    const i0 = await info(ordered[0].blob);
    const channels = Math.max(1, i0.channels || 1);
    const gaps = [];
    const chunks = [];
    const writer = new OggOpusWriter(async (buf) => { chunks.push(buf); }, { channels, codecPrivate: i0.codecPrivate });
    await writer.begin();
    const silence = opusSilencePacket(channels);
    const perPacket = OPUS_SILENCE_MS * 48;
    let samples = 0;
    const last = untilMs > 0 ? Math.round(untilMs * 48) : Infinity;
    for (const part of ordered) {
      const want = Math.min(last, Math.round((part.offsetMs / 1000) * 48000));
      if (want > samples + perPacket) {
        const packets = Math.round((want - samples) / perPacket);
        gaps.push({ atMs: Math.round(samples / 48), lengthMs: packets * OPUS_SILENCE_MS });
        for (let i = 0; i < packets; i++) { await writer.add(silence); samples += perPacket; }
      }
      let skip = Math.max(0, samples - Math.round((part.offsetMs / 1000) * 48000));
      await new BlockReader(part.blob).forEachBlock(async (payload) => {
        const n = opusPacketSamples(payload);
        if (skip > n / 2) { skip -= n; return; }
        skip = 0;
        if (samples < last) { await writer.add(payload); samples += n; }
      });
    }
    await writer.finish();
    return { blob: new Blob(chunks, { type: 'audio/ogg' }), format: 'opus', gaps };
  }

  const api = { assemble, info, opusPacketSamples, OggOpusWriter };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TalkmorphicSplice = api;
})(typeof window !== 'undefined' ? window : globalThis);
