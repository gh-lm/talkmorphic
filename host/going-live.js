'use strict';

const net = require('node:net');
const sessionLib = require('../lib/session');
const zone = require('../lib/zone');
const liveState = require('../live/state');
const { body: readBody } = require('../lib/body');
const { WORDS } = require('../lib/chat-words-default');
const pages = require('./pages');
const { say } = require('../lib/say');

function livePage(k, live, res, errors = {}, status = 200) {
  const session = sessionLib.get(k.store);
  return k.send(res, status, pages.goingLive({
    ...k.shell(), session, state: liveState.get(k.store, session), blocked: liveState.blocks(k.store, session.id),
    addresses: live.addressesFor(), words: WORDS, errors,
  }));
}

const ASK_MS = 5000;

function saveYoutube(k, f) {
  const session = sessionLib.get(k.store);
  const url = f.get('url').trim();
  if (url && !sessionLib.RTMP.test(url)) return say.key('A server address starts with rtmp:// or rtmps://');
  const key = f.get('key').trim().slice(0, 200);
  sessionLib.save(k.store, { youtube: { ...session.youtube, url, key: key || session.youtube.key || '' } });
  return '';
}

function youtube(k, live, f, res) {
  const problem = saveYoutube(k, f);
  if (problem && f.get('live') !== '1') return livePage(k, live, res, { youtubeUrl: problem }, 422);
  return k.answer(f, res, problem, '/going-live#youtube');
}

function reach(url, { connect = net.connect } = {}) {
  let u;
  try { u = new URL(url); } catch { return Promise.resolve(false); }
  const port = Number(u.port) || (u.protocol === 'rtmps:' ? 443 : 1935);
  return new Promise((resolve) => {
    const sock = connect({ host: u.hostname, port, timeout: ASK_MS });
    const done = (ok) => { sock.destroy(); resolve(ok); };
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

async function youtubeTest(k, live, f, res) {
  const problem = saveYoutube(k, f);
  if (problem) return livePage(k, live, res, { youtubeUrl: problem }, 422);
  const session = sessionLib.get(k.store);
  if (!session.youtube.url || !session.youtube.key) return livePage(k, live, res, { youtubeTest: say('Server and stream key needed') }, 422);
  const ok = await reach(session.youtube.url);
  sessionLib.save(k.store, { youtube: { ...session.youtube, checked: new Date().toISOString(), ok } });
  if (!ok) return livePage(k, live, res, { youtubeTest: say('No response. Check the server address.') }, 422);
  return k.go(res, '/going-live#youtube');
}

async function goingLive(k, { live }, req, res, p) {
  if (p === '/going-live' && req.method === 'GET') return livePage(k, live, res);
  if (req.method !== 'POST') return false;
  const f = await readBody(req, { limit: 65536 });
  const session = sessionLib.get(k.store);
  if (p === '/going-live/youtube') return youtube(k, live, f, res);
  if (p === '/going-live/youtube/test') return youtubeTest(k, live, f, res);
  if (p === '/going-live/youtube/clear') { sessionLib.save(k.store, { youtube: { url: session.youtube.url || '' } }); return k.go(res, '/going-live#youtube'); }
  if (p === '/going-live/next') {
    const typed = f.get('nextAt');
    const at = typed ? zone.toUtc(typed, session.timeZone) : '';
    if (at === null) return k.answer(f, res, say.key('Enter a date and time'), '/going-live#next');
    const out = liveState.setNextAt(k.store, session, at);
    live.hub.changed(session);
    return k.answer(f, res, out.problem, '/going-live#next');
  }
  if (p === '/going-live/words') {
    const blocked = new Set(f.getAll('chatBlock'));
    const allowed = WORDS.filter((w) => !blocked.has(w));
    const out = liveState.setChatFilter(k.store, session, { mode: f.get('chatFilter'), words: f.get('chatWords'), defaults: f.get('chatDefault') === '1', allowed });
    if (out.problem && f.get('live') !== '1') return livePage(k, live, res, { words: out.problem }, 422);
    return k.answer(f, res, out.problem, '/going-live#words');
  }
  if (p === '/going-live/page') {
    const text = f.get('watchText').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
    if (text.length > sessionLib.WATCH_TEXT_MAX) return k.answer(f, res, say('Maximum {n} characters', { n: sessionLib.WATCH_TEXT_MAX }), '/going-live#page');
    sessionLib.save(k.store, { watchText: text, watchLogo: f.get('watchLogo') === '1' });
    return k.answer(f, res, null, '/going-live#page');
  }
  if (p === '/going-live/onscreen') {
    const secs = Number(f.get('chatSeconds'));
    if (!sessionLib.CHAT_SECONDS.includes(secs)) return k.answer(f, res, say.key('Choose a time'), '/going-live#onscreen');
    sessionLib.save(k.store, { chatSeconds: secs });
    return k.answer(f, res, null, '/going-live#onscreen');
  }
  if (p === '/going-live/unblock') {
    liveState.unblock(k.store, session, f.get('name'));
    return k.go(res, '/going-live#blocked');
  }
  return false;
}

module.exports = { goingLive, reach };
