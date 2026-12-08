'use strict';

const OWNER = 'owner';
const ID = 'main';
const ACCENT = '#FF5721';
const zone = require('./zone');

const HEX6 = /^#[0-9a-fA-F]{6}$/;
const RTMP = /^rtmps?:\/\/[^\s]{1,300}$/i;
const WATCH_TEXT_MAX = 1000;
const CHAT_SECONDS = [10, 20, 30, 60, 0];

function get(store) {
  const row = store.get('sessions', ID) || {};
  return {
    id: ID,
    accountId: OWNER,
    title: typeof row.title === 'string' ? row.title : '',
    hostName: typeof row.hostName === 'string' ? row.hostName : '',
    accent: HEX6.test(String(row.accent || '')) ? row.accent : ACCENT,
    logo: typeof row.logo === 'string' ? row.logo : '',
    studio: row.studio && typeof row.studio === 'object' ? row.studio : {},
    youtube: row.youtube && typeof row.youtube === 'object' ? row.youtube : {},
    watchText: typeof row.watchText === 'string' ? row.watchText : '',
    watchLogo: row.watchLogo === true,
    chatSeconds: CHAT_SECONDS.includes(row.chatSeconds) ? row.chatSeconds : 20,
    timeZone: typeof row.timeZone === 'string' && zone.ok(row.timeZone) ? row.timeZone : 'UTC',
    clock: zone.CLOCKS.includes(row.clock) ? row.clock : '24',
  };
}

function save(store, patch) {
  const next = { ...get(store), ...patch, id: ID, accountId: OWNER };
  store.put('sessions', next);
  return next;
}

module.exports = { get, save, OWNER, ID, ACCENT, HEX6, RTMP, WATCH_TEXT_MAX, CHAT_SECONDS };
