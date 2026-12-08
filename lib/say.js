'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');

const LANGUAGES = [
  ['en', 'English'], ['cs', 'Čeština'], ['da', 'Dansk'], ['de', 'Deutsch'], ['el', 'Ελληνικά'],
  ['es', 'Español'], ['fi', 'Suomi'], ['fr', 'Français'], ['id', 'Bahasa Indonesia'], ['it', 'Italiano'],
  ['ja', '日本語'], ['ko', '한국어'], ['nb', 'Norsk bokmål'], ['nl', 'Nederlands'], ['pl', 'Polski'],
  ['pt', 'Português'], ['ro', 'Română'], ['sv', 'Svenska'], ['tr', 'Türkçe'], ['zh', '简体中文'],
];
const CODES = LANGUAGES.map(([code]) => code);
const NAMES = Object.fromEntries(LANGUAGES);
const ALIASES = { no: 'nb', nn: 'nb' };
const DIR = path.join(__dirname, '..', 'words');
const ROOT = path.join(__dirname, '..');
const SIZE_MAX = 2 * 1024 * 1024;
const BLANK = /\{(\w+)\}/g;
const FORMS = ['zero', 'one', 'two', 'few', 'many', 'other'];
const COOKIE = 'tm_lang';
const REPORT = 'https://github.com/gh-lm/talkmorphic/issues/new';
const here = new AsyncLocalStorage();
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const known = (code) => typeof code === 'string' && CODES.includes(code);

const sheets = {};
function sheet(code) {
  if (!has(sheets, code)) {
    let out = {};
    try {
      const file = path.join(DIR, `${code}.json`);
      if (fs.statSync(file).size > SIZE_MAX) throw new Error('is over the size limit');
      out = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) { console.error(`say: words/${code}.json left out (${err.message})`); }
    sheets[code] = out && typeof out === 'object' && !Array.isArray(out) ? out : {};
  }
  return sheets[code];
}

const lang = () => { const l = here.getStore(); return known(l) ? l : 'en'; };
const run = (code, fn) => here.run(known(code) ? code : 'en', fn);

const fill = (text, blanks) => (blanks ? String(text).replace(BLANK, (m, k) => (has(blanks, k) ? String(blanks[k]) : m)) : String(text));
const lookup = (code, english) => (code !== 'en' && has(sheet(code), english) ? sheet(code)[english] : undefined);

function say(english, blanks) {
  const hit = lookup(lang(), String(english));
  return fill(typeof hit === 'string' ? hit : english, blanks);
}

say.n = (n, one, other, blanks = {}) => {
  const code = lang();
  const hit = lookup(code, other);
  const all = { n, ...blanks };
  if (hit && typeof hit === 'object') return fill(hit[new Intl.PluralRules(code).select(Number(n))] || hit.other, all);
  return fill(Number(n) === 1 ? one : other, all);
};

say.key = (english) => english;

function choose({ owner, cookie, accept }) {
  if (known(owner)) return owner;
  if (known(cookie)) return cookie;
  const tags = String(accept || '').slice(0, 500).split(',').slice(0, 20).map((t) => t.split(';')[0].trim().toLowerCase()).filter(Boolean);
  for (const tag of tags) {
    const hit = [tag, tag.split('-')[0]].map((c) => ALIASES[c] || c).find(known);
    if (hit) return hit;
  }
  return 'en';
}

const cookieOf = (req) => {
  const had = String(req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === COOKIE);
  return had ? had[1] || '' : '';
};
const cookie = (code, secure) => `${COOKIE}=${code}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${secure ? '; Secure' : ''}`;

const CALL = /\btmSay(?:\.n\([^,]+,\s*'(?:[^'\\\n]|\\.)*'\s*,|\()\s*'((?:[^'\\\n]|\\.)*)'/g;
const KEY = /\bsay\.key\(\s*'((?:[^'\\\n]|\\.)*)'/g;
const clientKeys = {};
function keysOf(entry) {
  if (!clientKeys[entry]) {
    clientKeys[entry] = new Set();
    const full = path.join(ROOT, entry);
    const files = entry.endsWith('.js') ? [full] : fs.readdirSync(full).filter((x) => x.endsWith('.js')).map((f) => path.join(full, f));
    for (const f of files) {
      for (const m of fs.readFileSync(f, 'utf8').matchAll(entry.endsWith('.js') ? KEY : CALL)) clientKeys[entry].add(m[1].replace(/\\(.)/g, (x, c) => ({ n: '\n', t: '\t' }[c] || c)));
    }
  }
  return clientKeys[entry];
}
function clientWords(entries) {
  const code = lang();
  if (code === 'en') return '';
  const words = {};
  for (const entry of entries) for (const k of keysOf(entry)) { const hit = lookup(code, k); if (hit !== undefined) words[k] = hit; }
  return `<script type="application/json" id="tm-words">${JSON.stringify({ lang: code, words }).replace(/</g, '\\u003c')}</script>`;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const flag = (code) => `<img class="flag" src="/ui/img/flags/${code}.svg" width="21" height="14" alt="">`;

function reportUrl(page, code) {
  const q = new URLSearchParams({ title: `Translation mistake (${code})`, body: `Page: ${page}\nLanguage: ${code} (${NAMES[code]})\n\nWhat is wrong:\n` });
  return `${REPORT}?${q}`;
}

function box(page) {
  const now = lang();
  const items = LANGUAGES.map(([code, name]) => `<button name="lang" value="${code}" lang="${code}"${code === now ? ' aria-current="true"' : ''}>${flag(code)}<span>${esc(name)}</span></button>`).join('');
  const ai = now === 'en' ? '' : `<p class="lang-ai">${esc(say('Translated by AI.'))} <a href="${esc(reportUrl(page, now))}" target="_blank" rel="noopener noreferrer">${esc(say('Report a Mistake'))}</a></p>`;
  return `<details class="lang-menu"><summary aria-label="${esc(say('Language'))}: ${esc(NAMES[now])}">${flag(now)}<span>${esc(NAMES[now])}</span></summary><div class="lang-box"><form method="post" action="/language" class="lang-list">${items}</form>${ai}</div></details>`;
}

module.exports = { say, run, lang, known, choose, cookieOf, cookie, clientWords, box, reportUrl, LANGUAGES, CODES, FORMS, COOKIE };
