'use strict';
const core = require('../ui/js/picture-clean');

const asBuffer = (u) => (u ? Buffer.from(u.buffer, u.byteOffset, u.length) : u);

function strip(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) return buf;
  const out = core.strip(buf);
  return out === buf ? buf : asBuffer(out);
}

const each = (fn) => (buf) => asBuffer(fn(buf));

module.exports = { strip, jpeg: each(core.jpeg), png: each(core.png), webp: each(core.webp), gif: each(core.gif) };
