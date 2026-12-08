'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { english } = require('../scripts/words');
const { CODES } = require('../lib/say');

const WORDS = path.join(__dirname, '..', 'words');
const read = (code) => JSON.parse(fs.readFileSync(path.join(WORDS, `${code}.json`), 'utf8'));
const EN = read('en');
const blanks = (t) => (String(t).match(/\{\w+\}/g) || []).sort().join(' ');
const letters = (t) => [...String(t).replace(/\{\w+\}/g, '')].length;
const isLabel = (en) => en.length <= 40 && !/[.?!:]$/.test(en.trim());
const room = (en) => { const n = letters(en); return isLabel(en) ? Math.max(Math.ceil(n * 1.5), n + 10) : Math.max(n * 2, n + 20); };
const BANNED = /[<>"\u2014!\u00a1]/;

test('the English sheet is every sentence the code says, and nothing else', () => {
  assert.deepEqual(EN, english(), 'run node scripts/words.js');
});

test('every language has its flag and a sheet with every sentence', () => {
  assert.equal(CODES.length, 20);
  for (const code of CODES) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'ui', 'img', 'flags', `${code}.svg`)), `${code} has a flag`);
    assert.deepEqual(Object.keys(read(code)).sort(), Object.keys(EN).sort(), `words/${code}.json holds exactly the English keys`);
  }
});

function check(code, en, said, where) {
  assert.equal(typeof said, 'string', where);
  assert.ok(said.trim(), `${where} is empty`);
  assert.equal(blanks(said), blanks(en), `${where} keeps the blanks of "${en}"`);
  assert.ok(letters(said) <= room(en), `${where} is too long: "${said}" (${letters(said)} over ${room(en)})`);
  if (!BANNED.test(en)) assert.doesNotMatch(said, BANNED, `${where} brings in < > " an em dash or an exclamation`);
}

test('every translation keeps its blanks, fits its room and brings in no markup', () => {
  for (const code of CODES.filter((c) => c !== 'en')) {
    const sheet = read(code);
    const forms = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
    for (const [key, en] of Object.entries(EN)) {
      const said = sheet[key];
      if (typeof en === 'string') { check(code, en, said, `${code} "${key}"`); continue; }
      assert.ok(said && typeof said === 'object', `${code} "${key}" holds its plural forms`);
      for (const form of forms) check(code, en.other, said[form], `${code} "${key}" (${form})`);
    }
  }
});
