'use strict';

const { say } = require('../lib/say');
const BUILT_IN = require('../lib/chat-words-default').WORDS;

const INNOCENT = /^a+s{2,}e+s{2,}(?:ed|es)?$/;

const SWAPS = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i' };

const TOKEN = /[@$]?[\p{L}\p{N}]+(?:[@$!.\-_*'’]+[\p{L}\p{N}]+)*/gu;
const SEPARATORS = /[.\-_*'’]/g;

function fold(s, one = 'i') {
  return String(s).toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(SEPARATORS, '')
    .replace(/[0-9@$!]/g, (c) => (c === '1' ? one : SWAPS[c]));
}

function pattern(word) {
  const w = fold(word).replace(/[^a-z]/g, '');
  if (w.length < 2) return null;
  return w.replace(/(.)\1*/g, (run, c) => `${c}{${run.length},}`);
}

function compile(words) {
  const parts = [...new Set(words.map(pattern).filter(Boolean))];
  return parts.length ? new RegExp(`^(?:${parts.join('|')})$`) : null;
}

const compiled = new Map();
function readyMade(allowed) {
  const key = allowed.join('\n');
  if (!compiled.has(key)) {
    if (compiled.size > 50) compiled.clear();
    const skip = new Set(allowed);
    compiled.set(key, compile(BUILT_IN.filter((w) => !skip.has(w))));
  }
  return compiled.get(key);
}

function listed(re, token) {
  if (!re || INNOCENT.test(fold(token))) return false;
  const parts = token.split(SEPARATORS).filter(Boolean);
  for (const one of ['i', 'l']) {
    if (re.test(fold(token, one))) return true;
    if (parts.length > 1 && parts.some((p) => re.test(fold(p, one)))) return true;
  }
  return false;
}

function hide(token, mode) {
  const letters = [...token];
  if (mode === 'stars' || letters.length < 3) return '*'.repeat(letters.length);
  return letters[0] + '*'.repeat(letters.length - 2) + letters[letters.length - 1];
}

function mask(text, { mode = 'edges', extra = [], defaults = true, allowed = [] } = {}) {
  if (mode !== 'edges' && mode !== 'stars') return String(text);
  const ready = defaults === false ? null : readyMade(allowed);
  const own = extra.length ? compile(extra) : null;
  return String(text).replace(TOKEN, (token) => (listed(ready, token) || listed(own, token) ? hide(token, mode) : token));
}

function parseAllowed(value) {
  const on = new Set(BUILT_IN);
  return parseExtra(value).filter((w) => on.has(w));
}

const WORD_MAX = 30;
const WORDS_MAX = 200;

function tooMuch(value) {
  const list = (Array.isArray(value) ? value : String(value ?? '').split(/[\n,]+/)).map((w) => String(w).trim()).filter(Boolean);
  if (list.length > WORDS_MAX) return say('There are {n} words, the limit is {max}.', { n: list.length, max: WORDS_MAX });
  const long = list.find((w) => w.length > WORD_MAX);
  return long ? `"${long.slice(0, 40)}" is ${long.length} characters, the limit is ${WORD_MAX}.` : null;
}

function parseExtra(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[\n,]+/);
  const out = [];
  for (const item of list) {
    const w = String(item).trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 30);
    if (w.replace(/[^\p{L}\p{N}]/gu, '').length >= 2 && !out.includes(w)) out.push(w);
    if (out.length >= 200) break;
  }
  return out;
}

module.exports = { mask, parseExtra, parseAllowed, tooMuch, BUILT_IN, MODES: ['off', 'edges', 'stars'], WORD_MAX, WORDS_MAX };
