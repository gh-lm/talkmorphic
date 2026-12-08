'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { mask, parseExtra } = require('../live/badwords');
const { WORDS } = require('../lib/chat-words-default');
const state = require('../live/state');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');
const sessionLib = require('../lib/session');
const { portsFor } = require('./helpers/free-port');
const { signedIn } = require('./helpers/signed-in');

test('first and last letter kept, the rest starred', () => {
  assert.equal(mask('what the fuck is this'), 'what the f**k is this');
  assert.equal(mask('SHIT'), 'S**T');
  assert.equal(mask('ass'), 'a*s');
});

test('the whole word as stars', () => {
  assert.equal(mask('what the fuck', { mode: 'stars' }), 'what the ****');
});

test('off leaves the text alone', () => {
  assert.equal(mask('what the fuck', { mode: 'off' }), 'what the fuck');
});

test('common evasions are caught', () => {
  for (const word of ['fuuuuck', 'sh1t', 'a$$hole', 'f.u.c.k', 'f-u-c-k', 'SHIIIT', 'b!tch', 'fück', 'dumb-ass']) {
    assert.notEqual(mask(word), word, `${word} should be masked`);
  }
  assert.equal(mask('(fuck)!'), '(f**k)!');
  assert.equal(mask('well, shit.'), 'well, s**t.');
});

test('innocent words pass', () => {
  const clean = 'Scunthorpe class assume classic passage assess bass cockpit peacock Dickens hello as Essex grape analysis';
  assert.equal(mask(clean), clean);
  assert.equal(mask('I have 15 apples and 100 pears'), 'I have 15 apples and 100 pears');
});

test('the ready-made list is on by default and its size is sane', () => {
  assert.ok(WORDS.length >= 150 && WORDS.length <= 300, String(WORDS.length));
  assert.ok(WORDS.every((w) => w === w.toLowerCase() && /^[a-z]{2,}$/.test(w)));
  assert.equal(mask('you wanker'), 'you w****r');
  assert.equal(mask('what a n1gg3r', { mode: 'stars' }), 'what a ******');
});

test('swapped and repeated letters in the ready-made list are caught', () => {
  for (const w of ['wannnker', 'tw@t', 'b0ll0cks', 'blowj0b', 'p.o.r.n', 'jiiizz']) assert.notEqual(mask(w), w, w);
});

test('a word the session allowed passes, and the others still do not', () => {
  assert.equal(mask('oh piss off', { allowed: ['piss'] }), 'oh piss off');
  assert.equal(mask('oh piss off you twat', { allowed: ['piss'] }), 'oh piss off you t**t');
});

test('turning the ready-made list off lets its words through, own words still work', () => {
  assert.equal(mask('fuck heck', { defaults: false }), 'fuck heck');
  assert.equal(mask('fuck heck', { defaults: false, extra: ['heck'] }), 'fuck h**k');
});

test('innocent words with a bad word inside pass against the whole list', () => {
  const clean = 'Scunthorpe class assume classic passage assess bass cockpit peacock Dickens Penistone titan title cumin document therapist grape analysis Essex shitake mongoose hello';
  assert.equal(mask(clean).replace('shitake', 'shitake'), clean);
});

test('a session adds its own words', () => {
  const extra = parseExtra('Brussels sprouts\n  heck, , x ');
  assert.deepEqual(extra, ['brussels sprouts', 'heck']);
  assert.equal(mask('oh heck no', { extra }), 'oh h**k no');
  assert.equal(mask('oh heckle no', { extra }), 'oh heckle no');
});

test('a stored message is masked, and the Going Live card saves the choice', async (t) => {
  const port = portsFor(__filename, 2)[0];
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-words-'));
  const app = await start({ dataDir, port, bind: '127.0.0.1' });
  t.after(async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const { store } = app;
  const session = sessionLib.get(store);
  const said = (text) => state.say(store, session, { airId: 's1', name: 'Ruth', text }).message;

  assert.equal(said('well fuck me').text, 'well f**k me', 'the default keeps the first and last letter');
  state.setChatFilter(store, session, { mode: 'stars', words: 'heck' });
  assert.equal(said('fuck and heck').text, '**** and ****');
  state.setChatFilter(store, session, { mode: 'off', words: '' });
  assert.equal(said('fuck').text, 'fuck');
  state.setChatFilter(store, session, { mode: 'edges', words: '', allowed: [] });
  said('shit');
  assert.ok(!JSON.stringify(state.messages(store, session.id, { all: true }).filter((m) => !/^fuck( s\*\*t)?$/.test(m.text))).match(/fuck|shit/), 'no raw word kept');
  assert.ok(state.setChatFilter(store, session, { mode: 'loud', words: '' }).problem);
  state.setChatFilter(store, session, { mode: 'edges', words: '' });
  state.setChatFilter(store, session, { mode: 'edges', words: '', defaults: false });
  assert.equal(said('fuck').text, 'fuck', 'the list can be turned off');
  state.setChatFilter(store, session, { mode: 'edges', words: '', defaults: true, allowed: ['fuck', 'notalistword'] });
  assert.equal(said('fuck shit').text, 'fuck s**t', 'an allowed word passes');
  assert.deepEqual(state.get(store, session).chatAllowed, ['fuck'], 'only listed words are kept');
  state.setChatFilter(store, session, { mode: 'edges', words: '', defaults: true, allowed: [] });
  assert.equal(state.setChatFilter(store, session, { mode: 'stars', words: 'x'.repeat(31) }).problem, `"${'x'.repeat(31)}" is 31 characters, the limit is 30.`);
  assert.equal(state.setChatFilter(store, session, { mode: 'stars', words: Array.from({ length: 201 }, (_, i) => `w${i}`) }).problem, 'There are 201 words, the limit is 200.');

  const call = (p, { method = 'GET', body = '', cookie = '' } = {}) => new Promise((resolve, reject) => {
    const headers = { cookie, 'content-type': 'application/x-www-form-urlencoded' };
    if (body) headers['content-length'] = Buffer.byteLength(body);
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
  const cookie = signedIn(store);
  const saved = await call('/going-live/words', { method: 'POST', cookie, body: new URLSearchParams({ chatFilter: 'stars', chatWords: 'heck\nflipping' }).toString() });
  assert.equal(saved.status, 303, saved.text);
  const row = state.get(store, session);
  assert.equal(row.chatFilter, 'stars');
  assert.deepEqual(row.chatWords, ['heck', 'flipping']);
  const page = await call('/going-live', { cookie });
  assert.match(page.text, /<option value="stars" selected>/);
  assert.match(page.text, />heck\nflipping<\/textarea>/);
});
