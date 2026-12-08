'use strict';


const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const KEEP = 'public, max-age=31536000, immutable';
const ASK = 'no-cache';
const APP = path.join(__dirname, '..');
const at = (...p) => path.join(APP, ...p);

function files(dir) {
  let names = [];
  try { names = fs.readdirSync(dir).sort(); } catch { return []; }
  return names.filter((n) => /\.(?:m?js|css)$/.test(n)).map((n) => path.join(dir, n));
}

function stampOf(address) {
  const q = String(address || '').indexOf('?');
  return q < 0 ? '' : new URLSearchParams(String(address).slice(q + 1)).get('v') || '';
}

function group(list) {
  const h = crypto.createHash('sha256');
  for (const f of list) {
    h.update(path.relative(APP, f)); h.update('\0');
    try { h.update(fs.readFileSync(f)); } catch { h.update('-'); }
    h.update('\0');
  }
  const v = h.digest('hex').slice(0, 12);
  return {
    v,
    url: (address) => `${address}${String(address).includes('?') ? '&' : '?'}v=${v}`,
    cache: (address) => (stampOf(address) === v ? KEEP : ASK),
  };
}

const once = (make) => { let g = null; return () => g || (g = make()); };
const NOISE = at('studio', 'web', 'vendor', 'noise-worklet.js');
const named = {
  ui: once(() => group([...files(at('ui', 'js')), ...files(at('ui', 'css'))])),
  studio: once(() => group([...files(at('studio', 'web')), NOISE, at('ui', 'css', 'style.css'), at('ui', 'js', 'count.js')])),
  live: once(() => group(files(at('live', 'web')))),
};

module.exports = { KEEP, ASK, group, ui: named.ui, studio: named.studio, live: named.live };
