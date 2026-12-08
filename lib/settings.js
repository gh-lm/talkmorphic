'use strict';

const ID = 'settings';

const read = (store) => ({ ...(store.get('settings', ID) || {}) });
const write = (store, patch) => store.put('settings', { ...read(store), ...patch, id: ID });

const passkeysOn = (store) => read(store).passkeys !== false;
const relayOn = (store) => read(store).relay !== false;

function originOf(value) {
  const v = String(value || '').trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.origin : null;
  } catch { return null; }
}

module.exports = { read, write, originOf, passkeysOn, relayOn };
