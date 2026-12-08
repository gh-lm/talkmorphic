'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DIRS = ['host', 'lib', 'studio', 'studio/web', 'live', 'live/web', 'ui/js'];
const FILES = ['server.js'];
const STR = String.raw`'((?:[^'\\\n]|\\.)*)'`;
const ONE = new RegExp(String.raw`\b(?:say|tmSay)(?:\.key)?\(\s*${STR}`, 'g');
const MANY = new RegExp(String.raw`\b(?:say|tmSay)\.n\([^,]+,\s*${STR}\s*,\s*${STR}`, 'g');
const unescape = (s) => s.replace(/\\(.)/g, (m, c) => ({ n: '\n', t: '\t' }[c] || c));

function sources() {
  const out = FILES.map((f) => path.join(ROOT, f));
  for (const d of DIRS) for (const f of fs.readdirSync(path.join(ROOT, d))) if (f.endsWith('.js')) out.push(path.join(ROOT, d, f));
  return out;
}

function english() {
  const sheet = {};
  for (const file of sources()) {
    const src = fs.readFileSync(file, 'utf8').split('\n').filter((l) => !/^\s*(?:\/\/|\/\*|\*)/.test(l)).join('\n');
    for (const m of src.matchAll(MANY)) sheet[unescape(m[2])] = { one: unescape(m[1]), other: unescape(m[2]) };
    for (const m of src.matchAll(ONE)) { const k = unescape(m[1]); if (typeof sheet[k] !== 'object') sheet[k] = k; }
  }
  return Object.fromEntries(Object.keys(sheet).sort().map((k) => [k, sheet[k]]));
}

if (require.main === module) {
  const en = english();
  fs.writeFileSync(path.join(ROOT, 'words', 'en.json'), `${JSON.stringify(en, null, 1)}\n`);
  console.log(`words/en.json: ${Object.keys(en).length} sentences`);
  const { CODES } = require('../lib/say');
  for (const code of CODES.filter((c) => c !== 'en')) {
    let sheet = {};
    try { sheet = JSON.parse(fs.readFileSync(path.join(ROOT, 'words', `${code}.json`), 'utf8')); } catch { }
    const missing = Object.keys(en).filter((k) => !Object.prototype.hasOwnProperty.call(sheet, k)).length;
    const extra = Object.keys(sheet).filter((k) => !Object.prototype.hasOwnProperty.call(en, k)).length;
    if (missing || extra) console.log(`words/${code}.json: ${missing} missing, ${extra} no longer said`);
  }
}

module.exports = { english };
