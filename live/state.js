'use strict';

const sayLib = require('../lib/say');
const crypto = require('node:crypto');
const badwords = require('./badwords');

const LIVE = 'live';
const CHAT = 'live-chat';
const BLOCKS = 'live-blocks';

const NAME_MAX = 24;
const REACTIONS = ['\u{1F44D}', '\u2764\uFE0F', '\u{1F602}', '\u{1F62E}', '\u{1F622}', '\u{1F44F}', '\u{1F525}', '\u{1F389}', '\u{1F9C0}', '\u{1F4AF}'];
const REACTORS_MAX = 2000;
const TEXT_MAX = 500;

const id = () => crypto.randomBytes(9).toString('base64url');

const INVISIBLE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
function cleanName(value) {
  return String(value ?? '').replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
}
const nameKey = (value) => cleanName(value).toLowerCase();

function cleanText(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').replace(INVISIBLE, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
    .slice(0, TEXT_MAX);
}

function get(store, session) {
  const row = store.get(LIVE, session.id);
  if (row) return row;
  return {
    id: session.id,
    accountId: session.accountId,
    sessionId: session.id,
    on: false,
    roomCode: null,
    airId: null,
    startedAt: null,
    endedAt: null,
    nextAt: '',
    startAt: '',
    countdownOn: false,
    countdown: 5,
    chatFilter: 'edges',
    chatWords: [],
    chatDefault: true,
    chatAllowed: [],
    recordingId: null,
  };
}

function save(store, row) {
  store.put(LIVE, row);
  return row;
}

function setChatFilter(store, session, { mode, words, defaults, allowed }) {
  if (!badwords.MODES.includes(mode)) return { problem: sayLib.say('Off, first and last letter, or all stars.') };
  const over = badwords.tooMuch(words);
  if (over) return { problem: over };
  const tooMany = allowed === undefined ? null : badwords.tooMuch(allowed);
  if (tooMany) return { problem: tooMany };
  const row = get(store, session);
  row.chatFilter = mode;
  row.chatWords = badwords.parseExtra(words);
  if (defaults !== undefined) row.chatDefault = Boolean(defaults);
  if (allowed !== undefined) {
    row.chatAllowed = badwords.parseAllowed(allowed);
  }
  return { live: save(store, row) };
}

const chatOn = (live) => live.chat !== false;

function setChat(store, session, on) {
  const row = get(store, session);
  row.chat = Boolean(on);
  return { live: save(store, row) };
}

function setNextAt(store, session, when, now = Date.now()) {
  const text = String(when || '').trim().slice(0, 40);
  if (text && Number.isNaN(Date.parse(text))) return { problem: sayLib.say('Enter a date and time.') };
  const row = get(store, session);
  row.nextAt = text ? new Date(text).toISOString() : '';
  if (row.on && Date.parse(row.startAt || '') > now && Date.parse(row.nextAt) > now) row.startAt = row.nextAt;
  return { live: save(store, row) };
}

const COUNTDOWNS = [1, 5, 10, 15, 30];
const BOOK_AHEAD_MS = 12 * 3600 * 1000;

function setCountdown(store, session, { on, minutes }) {
  const m = Number(minutes);
  if (!COUNTDOWNS.includes(m)) return { problem: sayLib.say('Choose 1, 5, 10, 15 or 30 minutes.') };
  const row = get(store, session);
  row.countdownOn = Boolean(on);
  row.countdown = m;
  return { live: save(store, row) };
}

function phase(live, now = Date.now()) {
  if (!live.on) return { phase: 'off' };
  const start = live.startAt ? Date.parse(live.startAt) : NaN;
  if (Number.isNaN(start) || now >= start) return { phase: 'on' };
  const from = start - (live.countdown || 0) * 60000;
  return { phase: now >= from ? 'countdown' : 'booked', startsIn: start - now, countdownIn: Math.max(0, from - now) };
}

function goLive(store, session, { roomCode = null, now = new Date() } = {}) {
  const row = get(store, session);
  if (row.on) return { live: save(store, row), already: true };
  const next = Date.parse(row.nextAt || '');
  const book = Boolean(row.countdownOn) && next > now.getTime();
  if (book && next - now.getTime() > BOOK_AHEAD_MS) return { problem: sayLib.say('The next session is more than 12 hours away.') };
  row.startAt = book ? new Date(next).toISOString() : '';
  row.on = true;
  row.roomCode = roomCode;
  row.airId = id();
  row.startedAt = row.startAt || now.toISOString();
  row.endedAt = null;
  row.recordingId = null;
  return { live: save(store, row) };
}

function goOff(store, session, { recordingId = null, now = new Date() } = {}) {
  const row = get(store, session);
  if (!row.on) return { live: row, already: true };
  row.on = false;
  row.startAt = '';
  row.endedAt = now.toISOString();
  row.roomCode = null;
  if (recordingId) row.recordingId = recordingId;
  return { live: save(store, row) };
}

function attachRecording(store, sessionId, recordingId) {
  const row = store.get(LIVE, sessionId);
  if (!row || !recordingId) return null;
  row.recordingId = recordingId;
  store.put(LIVE, row);
  for (const m of store.all(CHAT)) {
    if (m.sessionId !== sessionId || m.airId !== row.airId || m.recordingId) continue;
    m.recordingId = recordingId;
    store.put(CHAT, m);
  }
  return row;
}


function blocks(store, sessionId) {
  return store.all(BLOCKS).filter((b) => b.sessionId === sessionId);
}
function blocked(store, sessionId, name) {
  const key = nameKey(name);
  return key ? blocks(store, sessionId).some((b) => b.nameKey === key) : false;
}
function block(store, session, name, by = '') {
  const key = nameKey(name);
  if (!key) return { problem: sayLib.say.key('Name needed.') };
  if (blocked(store, session.id, name)) return { blocked: true };
  store.put(BLOCKS, {
    id: id(), accountId: session.accountId, sessionId: session.id,
    name: cleanName(name), nameKey: key, by: String(by).slice(0, 40), at: new Date().toISOString(),
  });
  return { blocked: true };
}
function unblock(store, session, name) {
  const key = nameKey(name);
  for (const b of blocks(store, session.id)) if (b.nameKey === key) store.remove(BLOCKS, b.id);
  return { blocked: false };
}

function messages(store, sessionId, { airId = null, all = false } = {}) {
  return store.all(CHAT)
    .filter((m) => m.sessionId === sessionId && (!airId || m.airId === airId) && (all || !m.hidden))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

function say(store, session, { airId, name, text, seat = 'visitor', by = '', now = new Date() } = {}) {
  const who = cleanName(name);
  const words = cleanText(text);
  if (!who) return { problem: sayLib.say.key('Enter a name.') };
  if (!words) return { problem: sayLib.say.key('Enter a message.') };
  if (seat === 'visitor' && blocked(store, session.id, who)) return { problem: sayLib.say.key('Name blocked.') };
  const row = get(store, session);
  const filter = { mode: row.chatFilter || 'edges', extra: row.chatWords || [], defaults: row.chatDefault !== false, allowed: row.chatAllowed || [] };
  const clean = badwords.mask(words, filter);
  const message = {
    id: id(),
    accountId: session.accountId,
    sessionId: session.id,
    airId: airId || null,
    recordingId: null,
    at: now.toISOString(),
    name: badwords.mask(who, filter),
    nameKey: nameKey(who),
    text: clean,
    seat: seat === 'host' || seat === 'producer' ? seat : 'visitor',
    pinned: false,
    hidden: false,
    by: String(by),
    reactedBy: {},
  };
  store.put(CHAT, message);
  return { message };
}

function pin(store, session, messageId, on = true) {
  const message = store.get(CHAT, messageId);
  if (!message || message.sessionId !== session.id) return { problem: sayLib.say.key('No such message.') };
  if (on) {
    for (const m of messages(store, session.id, { all: true })) {
      if (m.pinned && m.id !== messageId) { m.pinned = false; store.put(CHAT, m); }
    }
  }
  message.pinned = Boolean(on);
  store.put(CHAT, message);
  return { message };
}

function react(store, session, messageId, by, emoji) {
  const message = store.get(CHAT, messageId);
  if (!message || message.sessionId !== session.id || message.hidden) return { problem: sayLib.say.key('No such message.') };
  if (emoji && !REACTIONS.includes(emoji)) return { problem: sayLib.say.key('Reaction not allowed.') };
  if (message.by && message.by === by) return { problem: sayLib.say.key('That is your own message.') };
  const all = { ...(message.reactedBy || {}) };
  if (!emoji || all[by] === emoji) delete all[by];
  else if (!(by in all) && Object.keys(all).length >= REACTORS_MAX) return { problem: sayLib.say.key('Reaction limit reached.') };
  else all[by] = emoji;
  message.reactedBy = all;
  store.put(CHAT, message);
  return { message };
}

function reactionCounts(m) {
  const out = {};
  for (const e of Object.values(m.reactedBy || {})) out[e] = (out[e] || 0) + 1;
  return out;
}

function hide(store, session, messageId, on = true) {
  const message = store.get(CHAT, messageId);
  if (!message || message.sessionId !== session.id) return { problem: sayLib.say.key('No such message.') };
  message.hidden = Boolean(on);
  if (message.hidden) message.pinned = false;
  store.put(CHAT, message);
  return { message };
}

function sweep(store, { now = Date.now(), days = 90 } = {}) {
  const alive = new Set(store.all('recordings').map((r) => r.id));
  const airEnded = new Map();
  for (const row of store.all(LIVE)) {
    if (row.airId && row.endedAt) airEnded.set(row.airId, Date.parse(row.endedAt));
  }
  const before = store.all(CHAT);
  const keep = before.filter((m) => {
    if (m.recordingId) return alive.has(m.recordingId);
    const when = airEnded.get(m.airId) || Date.parse(m.at);
    return !(when < now - days * 86400000);
  });
  if (keep.length !== before.length) store.save(CHAT, keep);
  return before.length - keep.length;
}

module.exports = {
  LIVE, CHAT, BLOCKS, NAME_MAX, TEXT_MAX, REACTIONS,
  cleanName, cleanText, nameKey,
  COUNTDOWNS, get, save, chatOn, setChat, setNextAt, setCountdown, phase, goLive, goOff, attachRecording,
  blocks, blocked, block, unblock, setChatFilter,
  messages, say, react, reactionCounts, pin, hide, sweep,
};
