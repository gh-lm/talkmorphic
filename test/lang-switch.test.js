'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');
const host = require('../lib/host');
const pace = require('../lib/pace');
const sayLib = require('../lib/say');
const { portsFor } = require('./helpers/free-port');
const { signedIn } = require('./helpers/signed-in');

const PORTS = portsFor(__filename, 4);
let next = 0;
const sheet = (code) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'words', `${code}.json`), 'utf8'));
const DE = sheet('de');
const FR = sheet('fr');

async function bench() {
  pace.reset();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-lang-'));
  const app = await start({ dataDir, port: PORTS[next++], bind: '127.0.0.1', freeFloor: 0 });
  const base = `http://127.0.0.1:${app.port}`;
  const call = async (p, { cookie = '', method = 'GET', form, lang = '', origin = base, referer = '' } = {}) => {
    const headers = { ...(cookie ? { cookie } : {}), ...(lang ? { 'accept-language': lang } : {}), ...(referer ? { referer } : {}) };
    if (method === 'POST') { headers.origin = origin; headers['content-type'] = 'application/x-www-form-urlencoded'; }
    const res = await fetch(base + p, { method, headers, body: form ? new URLSearchParams(form).toString() : undefined, redirect: 'manual' });
    return { status: res.status, where: res.headers.get('location'), cookie: res.headers.get('set-cookie') || '', text: await res.text() };
  };
  return { app, base, call, stop: async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

const boxCount = (html) => (html.match(/<button name="lang" value="/g) || []).length;
const langOf = (html) => (/<html lang="([^"]*)"/.exec(html) || [])[1];
const wordsOf = (html) => { const m = /<script type="application\/json" id="tm-words">([^<]*)<\/script>/.exec(html); return m ? JSON.parse(m[1]) : null; };

test('the box names every language in its own words, in a fixed order, each with a flag', async () => {
  const b = await bench();
  try {
    signedIn(b.app.store);
    const page = (await b.call('/sign-in')).text;
    assert.equal(langOf(page), 'en');
    assert.equal(boxCount(page), 20);
    const shown = [...page.matchAll(/<button name="lang" value="([a-z]+)" lang="\1"[^>]*><img class="flag" src="\/ui\/img\/flags\/\1\.svg"[^>]*><span>([^<]+)<\/span>/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(shown, sayLib.LANGUAGES, 'each by its own name, beside its flag');
    assert.match(page, /<summary aria-label="Language: English">/, 'the box says what it is to a screen reader');
    assert.doesNotMatch(page, /lang-ai/, 'English is the original');
    assert.equal(wordsOf(page), null, 'an English page carries no words for its scripts');
    for (const [code] of sayLib.LANGUAGES) assert.equal((await fetch(`${b.base}/ui/img/flags/${code}.svg`)).status, 200);
    assert.equal((await fetch(`${b.base}/ui/img/flags/xx.svg`)).status, 404);
  } finally { await b.stop(); }
});

test('the main host\'s choice is kept on their account and follows them to another browser', async () => {
  const b = await bench();
  try {
    const cookie = signedIn(b.app.store);
    const picked = await b.call('/language', { method: 'POST', cookie, form: { lang: 'fr' }, referer: `${b.base}/settings` });
    assert.equal(picked.where, '/settings', 'back to the page it was chosen on');
    assert.match(picked.cookie, /^tm_lang=fr; Path=\/; Max-Age=31536000; SameSite=Lax; HttpOnly/);
    assert.equal(host.owner(b.app.store).lang, 'fr');

    const other = signedIn(b.app.store);
    const page = (await b.call('/settings', { cookie: other, lang: 'de' })).text;
    assert.equal(langOf(page), 'fr', 'the account wins over the browser');
    assert.match(page, new RegExp(`<h1>${FR.Settings}</h1>`));
    assert.match(page, /<summary aria-label="[^"]+: Français">/);
    const note = /<p class="lang-ai">([^<]+) <a href="([^"]+)" target="_blank" rel="noopener noreferrer">([^<]+)<\/a><\/p>/.exec(page);
    assert.ok(note, 'a translated page says AI wrote it');
    assert.equal(note[1], FR['Translated by AI.']);
    assert.equal(note[3], FR['Report a Mistake']);
    const report = new URL(note[2].replace(/&amp;/g, '&'));
    assert.equal(report.origin + report.pathname, 'https://github.com/gh-lm/talkmorphic/issues/new');
    assert.equal(report.searchParams.get('title'), 'Translation mistake (fr)');
    assert.equal(report.searchParams.get('body'), `Page: ${FR.Settings}\nLanguage: fr (Français)\n\nWhat is wrong:\n`, 'the page and the language, nothing personal');

    const words = wordsOf(page);
    assert.equal(words.lang, 'fr');
    for (const [k, v] of Object.entries(words.words)) assert.deepEqual(v, FR[k], 'only the French sheet reaches the browser');
    assert.ok(Object.keys(words.words).length > 0 && Object.keys(words.words).length < Object.keys(FR).length, 'and only what its scripts say');
  } finally { await b.stop(); }
});

test('a guest joining the studio gets the box, in their browser\'s language, and their choice is kept in their browser', async () => {
  const b = await bench();
  try {
    const cookie = signedIn(b.app.store);
    await b.call('/room/people', { method: 'POST', cookie, form: { name: 'Greta' } });
    const [, code, token] = /\/studio\/r\/([^?]+)\?t=([^<"]+)/.exec((await b.call('/room', { cookie })).text);
    const link = `/studio/r/${code}?t=${token}`;

    const closed = (await b.call(link, { lang: 'de-DE,de;q=0.9,en;q=0.8' })).text;
    assert.equal(boxCount(closed), 20, 'the room closed page has the box');
    assert.match(closed, new RegExp(DE['Room Closed']));

    await b.call('/room/state', { method: 'POST', cookie, form: { on: '1' } });
    const green = (await b.call(link, { lang: 'de-DE,de;q=0.9,en;q=0.8' })).text;
    assert.equal(langOf(green), 'de');
    assert.equal(boxCount(green), 20, 'the green room has the box');
    assert.match(green, new RegExp(`<div class="page-top"><h1 id="preflight-h">${DE['Green Room']}</h1><details class="lang-menu">`));
    assert.match(green, /body=Page%3A\+Studio%0A/, 'the report names the studio, never the link');
    const report = decodeURIComponent(/<p class="lang-ai">[^<]+<a href="([^"]+)"/.exec(green)[1]);
    assert.ok(!report.includes(token) && !report.includes(code), 'the guest\'s link is in no report');
    assert.equal(wordsOf(green).lang, 'de');

    const picked = await b.call('/language', { method: 'POST', form: { lang: 'ja' }, referer: `${b.base}${link}` });
    assert.equal(picked.where, link, 'back to the green room');
    assert.match(picked.cookie, /^tm_lang=ja;/);
    assert.equal(host.owner(b.app.store).lang, undefined, 'a guest changes nobody\'s account');
    assert.equal(langOf((await b.call(link, { cookie: 'tm_lang=ja', lang: 'de' })).text), 'ja', 'the browser\'s choice wins over its language');

    const watch = (await b.call('/live', { lang: 'fr' })).text;
    assert.equal(langOf(watch), 'fr');
    assert.equal(boxCount(watch), 20, 'viewers on the watch page have the box');
    assert.equal(boxCount((await b.call('/live/view', { lang: 'fr' })).text), 0, 'the view for OBS has none');
  } finally { await b.stop(); }
});

test('a code that is not one of the twenty is English, wherever it comes from', async () => {
  const b = await bench();
  try {
    const cookie = signedIn(b.app.store);
    for (const lang of ['xx', 'tlh-KX', '*', 'zz;q=1']) assert.equal(langOf((await b.call('/sign-in', { lang })).text), 'en', `Accept-Language ${lang}`);
    assert.equal(langOf((await b.call('/sign-in', { lang: 'pt-BR' })).text), 'pt');
    assert.equal(langOf((await b.call('/sign-in', { lang: 'no' })).text), 'nb');
    assert.equal(langOf((await b.call('/sign-in', { cookie: 'tm_lang=../../etc/passwd', lang: 'xx' })).text), 'en', 'a cookie that is no code');

    for (const lang of ['xx', 'EN', '__proto__', 'fr"><script>', 'de'.repeat(200)]) {
      const r = await b.call('/language', { method: 'POST', cookie, form: { lang }, referer: `${b.base}/room` });
      assert.equal(r.where, '/room');
      assert.equal(r.cookie, '', `${lang.slice(0, 20)} sets nothing`);
    }
    const huge = await b.call('/language', { method: 'POST', cookie, form: { lang: 'de'.repeat(1000) } });
    assert.equal(huge.status, 413);
    assert.equal(huge.cookie, '', 'an oversized choice sets nothing');
    assert.equal(host.owner(b.app.store).lang, undefined, 'and is not kept');
    assert.equal(host.setLang(b.app.store, 'xx').problem, 'unknown');
    host.setLang(b.app.store, 'de');
    const stored = host.owner(b.app.store);
    b.app.store.put('owner', { ...stored, lang: 'tlh' });
    assert.equal(langOf((await b.call('/room', { cookie })).text), 'en', 'a stored code that is not one of the twenty');

    const elsewhere = await b.call('/language', { method: 'POST', cookie, form: { lang: 'fr' }, origin: 'https://evil.example' });
    assert.equal(elsewhere.cookie, '', 'a post from another site changes nothing');
    assert.equal(host.owner(b.app.store).lang, 'tlh');
  } finally { await b.stop(); }
});
