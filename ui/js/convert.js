// Audio downloads made in this browser, never on the server. The Ogg file is read as it streams in, decoded here
(function () {
  'use strict';
  const tmSay = (typeof window !== 'undefined' && window.tmSay) || ((w) => w);


  const NO_GRANULE = 2 ** 64 - 1;

  function OggReader() {
    this.buf = new Uint8Array(0);
    this.partial = [];
    this.granule = 0;
  }
  OggReader.prototype.push = function (bytes) {
    const joined = new Uint8Array(this.buf.length + bytes.length);
    joined.set(this.buf, 0);
    joined.set(bytes, this.buf.length);
    const out = [];
    let at = 0;
    for (;;) {
      if (joined.length - at < 27) break;
      if (joined[at] !== 0x4f || joined[at + 1] !== 0x67 || joined[at + 2] !== 0x67 || joined[at + 3] !== 0x53) throw new Error(tmSay('Not an Ogg file'));
      const segments = joined[at + 26];
      if (joined.length - at < 27 + segments) break;
      let body = 0;
      for (let i = 0; i < segments; i++) body += joined[at + 27 + i];
      if (joined.length - at < 27 + segments + body) break;
      const view = new DataView(joined.buffer, joined.byteOffset + at + 6, 8);
      const granule = view.getUint32(0, true) + view.getUint32(4, true) * 4294967296;
      if (granule !== NO_GRANULE) this.granule = Math.max(this.granule, granule);
      let p = at + 27 + segments;
      for (let i = 0; i < segments; i++) {
        const len = joined[at + 27 + i];
        this.partial.push(joined.subarray(p, p + len));
        p += len;
        if (len < 255) { out.push(join(this.partial)); this.partial = []; }
      }
      at += 27 + segments + body;
    }
    this.buf = joined.slice(at);
    return out;
  };

  function join(parts) {
    let n = 0;
    for (const x of parts) n += x.length;
    const out = new Uint8Array(n);
    let at = 0;
    for (const x of parts) { out.set(x, at); at += x.length; }
    return out;
  }

  function opusHead(packet) {
    const tag = String.fromCharCode.apply(null, packet.subarray(0, 8));
    if (tag !== 'OpusHead' || packet.length < 19) throw new Error(tmSay('Not an Opus file'));
    return { channels: packet[9], preSkip: packet[10] | (packet[11] << 8) };
  }


  function wavWriter(channels, rate) {
    const parts = [];
    let bytes = 0;
    return {
      write(planes, frames) {
        const out = new Int16Array(frames * channels);
        for (let f = 0; f < frames; f++) {
          for (let c = 0; c < channels; c++) out[f * channels + c] = toInt16(planes[c][f]);
        }
        parts.push(new Uint8Array(out.buffer));
        bytes += out.byteLength;
      },
      end() { return new Blob([wavHeader(channels, rate, bytes), ...parts], { type: 'audio/wav' }); },
    };
  }

  function wavHeader(channels, rate, dataBytes) {
    const h = new DataView(new ArrayBuffer(44));
    const text = (at, s) => { for (let i = 0; i < s.length; i++) h.setUint8(at + i, s.charCodeAt(i)); };
    text(0, 'RIFF'); h.setUint32(4, 36 + dataBytes, true); text(8, 'WAVE');
    text(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, channels, true);
    h.setUint32(24, rate, true); h.setUint32(28, rate * channels * 2, true); h.setUint16(32, channels * 2, true); h.setUint16(34, 16, true);
    text(36, 'data'); h.setUint32(40, dataBytes, true);
    return new Uint8Array(h.buffer);
  }

  const toInt16 = (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)));

  function mp3Writer(channels, rate) {
    const enc = new window.lamejs.Mp3Encoder(Math.min(2, channels), rate, channels > 1 ? 192 : 128);
    const parts = [];
    const take = (b) => { if (b.length) parts.push(new Uint8Array(b)); };
    return {
      write(planes, frames) {
        const l = new Int16Array(frames);
        const r = channels > 1 ? new Int16Array(frames) : null;
        for (let f = 0; f < frames; f++) {
          l[f] = toInt16(planes[0][f]);
          if (r) r[f] = toInt16(planes[1][f]);
        }
        take(r ? enc.encodeBuffer(l, r) : enc.encodeBuffer(l));
      },
      end() { take(enc.flush()); return new Blob(parts, { type: 'audio/mpeg' }); },
    };
  }


  const RATE = 48000;

  async function decode(next, total, makeWriter, seen) {
    const reader = new OggReader();
    let head = null, writer = null, skip = 0, written = 0, decoder = null, failed = null, packetNo = 0, queued = 0;
    const outputs = [];
    const take = (data) => {
      const frames = data.numberOfFrames;
      const planes = [];
      for (let c = 0; c < head.channels; c++) {
        const plane = new Float32Array(frames);
        data.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
        planes.push(plane);
      }
      data.close();
      outputs.push({ planes, frames });
    };
    const drain = (limit) => {
      for (const o of outputs.splice(0)) {
        let { planes, frames } = o;
        if (skip > 0) {
          const drop = Math.min(skip, frames);
          planes = planes.map((p) => p.subarray(drop));
          frames -= drop;
          skip -= drop;
        }
        if (limit !== undefined) frames = Math.max(0, Math.min(frames, limit - written));
        if (frames > 0) { writer.write(planes, frames); written += frames; }
      }
    };
    let got = 0;
    for (;;) {
      const { done, value } = await next();
      if (done) break;
      got += value.length;
      for (const packet of reader.push(value)) {
        packetNo += 1;
        if (packetNo === 1) {
          head = opusHead(packet);
          skip = head.preSkip;
          writer = await makeWriter(head.channels, RATE);
          decoder = new window.AudioDecoder({ output: take, error: (e) => { failed = e; } });
          decoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: head.channels, description: packet });
          continue;
        }
        if (packetNo === 2) continue;
        decoder.decode(new window.EncodedAudioChunk({ type: 'key', timestamp: packetNo * 20000, data: packet }));
        queued += 1;
        if (queued >= 250) { await decoder.flush(); queued = 0; if (failed) throw failed; drain(); }
      }
      if (seen && total) seen(got / total);
    }
    if (!decoder) throw new Error(tmSay('Not an Opus file'));
    await decoder.flush();
    if (failed) throw failed;
    decoder.close();
    drain(Math.max(0, reader.granule - head.preSkip));
    return writer.end();
  }

  async function decodeWhole(next, makeWriter) {
    const parts = [];
    for (;;) { const { done, value } = await next(); if (done) break; parts.push(value); }
    const ctx = new window.OfflineAudioContext(1, 1, RATE);
    const sound = await ctx.decodeAudioData(join(parts).buffer);
    const writer = await makeWriter(sound.numberOfChannels, sound.sampleRate);
    const planes = [];
    for (let c = 0; c < sound.numberOfChannels; c++) planes.push(sound.getChannelData(c));
    const STEP = 1152 * 64;
    for (let at = 0; at < sound.length; at += STEP) {
      const frames = Math.min(STEP, sound.length - at);
      writer.write(planes.map((p) => p.subarray(at, at + frames)), frames);
    }
    return writer.end();
  }

  async function convert(res, make, seen) {
    const stream = res.body.getReader();
    const first = await stream.read();
    let held = first;
    const next = () => { if (held) { const h = held; held = null; return Promise.resolve(h); } return stream.read(); };
    const v = first.value || new Uint8Array(0);
    const ogg = v[0] === 0x4f && v[1] === 0x67 && v[2] === 0x67 && v[3] === 0x53;
    if (ogg && window.AudioDecoder) return decode(next, Number(res.headers.get('Content-Length')) || 0, make, seen);
    return decodeWhole(next, make);
  }

  async function remux(res, seen) {
    const stream = res.body.getReader();
    const total = Number(res.headers.get('Content-Length')) || 0;
    let got = 0;
    const read = async () => {
      const r = await stream.read();
      if (r.value && total) { got += r.value.length; seen(Math.min(got / total, 0.99)); }
      return r;
    };
    return new Blob(await window.TalkmorphicRemux.toMkv(read), { type: 'video/x-matroska' });
  }

  let lame = null;
  function loadLame(src) {
    if (window.lamejs) return Promise.resolve();
    if (!lame) {
      lame = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => resolve();
        s.onerror = () => { lame = null; reject(new Error(tmSay('MP3 encoder did not load'))); };
        document.head.appendChild(s);
      });
    }
    return lame;
  }

  function fileName(res, kind) {
    const m = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '');
    return `${(m ? m[1] : 'recording').replace(/\.[^.]*$/, '')}.${kind}`;
  }

  function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  if (typeof document !== 'undefined') document.addEventListener('click', async (e) => {
    const b = e.target.closest && e.target.closest('[data-convert]');
    if (!b || b.disabled) return;
    const kind = b.dataset.convert;
    const word = b.querySelector('span');
    const label = word.textContent;
    const said = b.parentElement.querySelector('.convert-problem');
    if (said) said.remove();
    b.disabled = true;
    try {
      if (kind === 'mp3') await loadLame(b.dataset.lame);
      const res = await fetch(b.dataset.src, { credentials: 'same-origin' });
      if (!res.ok || !res.body) throw new Error(tmSay('Download failed'));
      const seen = (f) => { word.textContent = `${Math.floor(f * 100)}%`; };
      const blob = kind === 'mkv' ? await remux(res, seen) : await convert(res, kind === 'mp3' ? mp3Writer : wavWriter, seen);
      save(blob, fileName(res, kind));
    } catch (err) {
      const p = document.createElement('span');
      p.className = 'error convert-problem';
      p.setAttribute('role', 'alert');
      p.textContent = err.message || tmSay('Conversion failed');
      b.after(p);
    } finally {
      word.textContent = label;
      b.disabled = false;
    }
  });

  if (typeof module !== 'undefined') module.exports = { OggReader, opusHead, wavHeader, toInt16 };
}());
