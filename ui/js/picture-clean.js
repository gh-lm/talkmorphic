// Picture cleaning: where a photograph was taken, when, and on whose camera come off in the person's own browser, before it goes up.
(function (root) {
  'use strict';

  function u16(b, i) { return (b[i] << 8) | b[i + 1]; }
  function u32be(b, i) { return ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3]; }
  function u32le(b, i) { return ((b[i + 3] << 24) >>> 0) + (b[i + 2] << 16) + (b[i + 1] << 8) + b[i]; }
  function ascii(b, i, n) { var s = ''; for (var k = 0; k < n && i + k < b.length; k += 1) s += String.fromCharCode(b[i + k]); return s; }
  function join(parts) {
    var n = 0; var at = 0;
    for (var i = 0; i < parts.length; i += 1) n += parts[i].length;
    var out = new Uint8Array(n);
    for (var j = 0; j < parts.length; j += 1) { out.set(parts[j], at); at += parts[j].length; }
    return out;
  }

  var JPEG_DROP = { 0xe1: 1, 0xec: 1, 0xed: 1, 0xee: 1, 0xfe: 1 };

  function jpeg(b) {
    if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
    var parts = [b.subarray(0, 2)];
    var i = 2;
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) return null;
      var at = i + 1;
      while (at < b.length && b[at] === 0xff) at += 1;
      if (at >= b.length) { parts.push(b.subarray(i)); return join(parts); }
      if (at > i + 1) { parts.push(b.subarray(i, at - 1)); i = at - 1; }
      var marker = b[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { parts.push(b.subarray(i, i + 2)); i += 2; continue; }
      if (marker === 0xda) {
        var eoi = i + 2;
        while (eoi + 1 < b.length && !(b[eoi] === 0xff && b[eoi + 1] === 0xd9)) eoi += 1;
        parts.push(b.subarray(i, eoi + 1 >= b.length ? b.length : eoi + 2));
        return join(parts);
      }
      if (i + 4 > b.length) return null;
      var size = u16(b, i + 2);
      if (size < 2 || i + 2 + size > b.length) return null;
      if (!JPEG_DROP[marker]) parts.push(b.subarray(i, i + 2 + size));
      i += 2 + size;
    }
    if (i < b.length) parts.push(b.subarray(i));
    return join(parts);
  }

  var PNG_DROP = { eXIf: 1, tEXt: 1, zTXt: 1, iTXt: 1, tIME: 1 };
  var PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  function png(b) {
    if (b.length < 8) return null;
    for (var s = 0; s < 8; s += 1) if (b[s] !== PNG_SIG[s]) return null;
    var parts = [b.subarray(0, 8)];
    var i = 8;
    while (i + 8 <= b.length) {
      var len = u32be(b, i);
      var name = ascii(b, i + 4, 4);
      var end = i + 12 + len;
      if (len > b.length || end > b.length) return null;
      if (!PNG_DROP[name]) parts.push(b.subarray(i, end));
      i = end;
      if (name === 'IEND') break;
    }
    return join(parts);
  }

  var WEBP_EXIF = 0x08;
  var WEBP_XMP = 0x04;

  function webp(b) {
    if (b.length < 12 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== 'WEBP') return null;
    var parts = [];
    var i = 12;
    var stop = 8 + u32le(b, 4);
    if (stop > b.length) return null;
    while (i + 8 <= stop) {
      var name = ascii(b, i, 4);
      var len = u32le(b, i + 4);
      var end = i + 8 + len + (len % 2);
      if (end > stop) return null;
      if (name === 'VP8X' && len >= 1) {
        var head = new Uint8Array(b.subarray(i, end));
        head[8] &= ~(WEBP_EXIF | WEBP_XMP) & 0xff;
        parts.push(head);
      } else if (name !== 'EXIF' && name !== 'XMP ') parts.push(b.subarray(i, end));
      i = end;
    }
    var body = join(parts);
    var out = new Uint8Array(12 + body.length);
    var size = 4 + body.length;
    out.set([0x52, 0x49, 0x46, 0x46, size & 0xff, (size >>> 8) & 0xff, (size >>> 16) & 0xff, (size >>> 24) & 0xff, 0x57, 0x45, 0x42, 0x50]);
    out.set(body, 12);
    return out;
  }

  var GIF_KEEP_APP = { 'NETSCAPE2.0': 1, 'ANIMEXTS1.0': 1, 'ICCRGBG1012': 1 };

  function blocks(b, i) {
    while (i < b.length) {
      var n = b[i];
      i += 1 + n;
      if (n === 0) return i;
    }
    return -1;
  }

  function gif(b) {
    if (b.length < 13 || ascii(b, 0, 3) !== 'GIF') return null;
    var i = 13;
    if (b[10] & 0x80) i += 3 * (1 << ((b[10] & 7) + 1));
    if (i > b.length) return null;
    var parts = [b.subarray(0, i)];
    while (i < b.length) {
      var start = i;
      var t = b[i];
      if (t === 0x3b) { parts.push(b.subarray(i, i + 1)); return join(parts); }
      if (t === 0x2c) {
        if (i + 11 > b.length) return null;
        var local = b[i + 9];
        i += 10;
        if (local & 0x80) i += 3 * (1 << ((local & 7) + 1));
        i = blocks(b, i + 1);
        if (i < 0) return null;
        parts.push(b.subarray(start, i));
        continue;
      }
      if (t !== 0x21 || i + 2 > b.length) return null;
      var label = b[i + 1];
      var drop = label === 0xfe || (label === 0xff && !(b[i + 2] === 11 && GIF_KEEP_APP[ascii(b, i + 3, 11)]));
      i = blocks(b, i + 2);
      if (i < 0) return null;
      if (!drop) parts.push(b.subarray(start, i));
    }
    return null;
  }

  function strip(b) {
    if (!b || !b.length) return b;
    var out = null;
    try {
      if (b[0] === 0xff && b[1] === 0xd8) out = jpeg(b);
      else if (b[0] === 0x89 && b[1] === 0x50) out = png(b);
      else if (b[0] === 0x52 && b[1] === 0x49) out = webp(b);
      else if (b[0] === 0x47 && b[1] === 0x49) out = gif(b);
    } catch (e) { out = null; }
    return out && out.length ? out : b;
  }

  var api = { strip: strip, jpeg: jpeg, png: png, webp: webp, gif: gif };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }


  var MAX = 50 * 1000 * 1000;
  var LOOKS = /\.(?:jpe?g|png|webp|gif)$/i;
  var done = new WeakSet();
  var pending = new WeakMap();

  function wants(file) {
    if (!file || done.has(file) || file.size > MAX) return false;
    return /^image\//i.test(file.type || '') || LOOKS.test(file.name || '');
  }

  function clean(file) {
    if (!wants(file) || typeof file.arrayBuffer !== 'function') return Promise.resolve(file);
    return file.arrayBuffer().then(function (buf) {
      var raw = new Uint8Array(buf);
      var out = strip(raw);
      if (out === raw) { done.add(file); return file; }
      var made = new File([out], file.name, { type: file.type, lastModified: file.lastModified });
      done.add(made);
      return made;
    }, function () { done.add(file); return file; });
  }

  function onChange(e) {
    var input = e.target;
    if (!input || input.tagName !== 'INPUT' || input.type !== 'file' || !input.files) return;
    var list = Array.prototype.slice.call(input.files);
    if (!list.some(wants)) return;
    e.stopImmediatePropagation();
    var job = Promise.all(list.map(clean)).then(function (cleaned) {
      var dt = new DataTransfer();
      cleaned.forEach(function (f) { dt.items.add(f); });
      input.files = dt.files;
    }).catch(function () {
      list.forEach(function (f) { done.add(f); });
    }).then(function () {
      pending.delete(input);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    pending.set(input, job);
  }

  function onSubmit(e) {
    var form = e.target;
    if (!form || !form.elements) return;
    var waits = [];
    Array.prototype.forEach.call(form.elements, function (el) { if (pending.has(el)) waits.push(pending.get(el)); });
    if (!waits.length) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    var by = e.submitter && e.submitter.form === form ? e.submitter : undefined;
    Promise.all(waits).then(function () { if (form.requestSubmit) form.requestSubmit(by); else form.submit(); });
  }

  if (typeof DataTransfer === 'function' && typeof document !== 'undefined') {
    document.addEventListener('change', onChange, true);
    document.addEventListener('submit', onSubmit, true);
  }
  api.clean = clean;
  root.TalkmorphicPictureClean = api;
}(typeof window !== 'undefined' ? window : this));
