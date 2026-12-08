'use strict';

const crypto = require('crypto');

const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

function oneTime({ ttl, max }) {
  if (!(ttl > 0) || !(max > 0)) throw new Error('oneTime needs a ttl and a max');
  const held = new Map();
  const sweep = (now = Date.now()) => {
    for (const [k, v] of held) if (v.expires < now) held.delete(k);
    while (held.size > max) held.delete(held.keys().next().value);
  };
  const live = (token, now) => { sweep(now); return token ? held.get(hash(token)) || null : null; };
  return {
    mint(value, { token = newToken(), now = Date.now() } = {}) {
      sweep(now);
      value.expires = now + ttl;
      held.set(hash(token), value);
      sweep(now);
      return token;
    },
    peek(token, now = Date.now()) { return live(token, now); },
    take(token, now = Date.now()) {
      const v = live(token, now);
      if (v) held.delete(hash(token));
      return v;
    },
    drop(token) { held.delete(hash(token)); },
    dropWhere(pick) { for (const [k, v] of held) if (pick(v)) held.delete(k); },
    values(now = Date.now()) { sweep(now); return [...held.values()]; },
    get size() { sweep(); return held.size; },
    clear() { held.clear(); },
  };
}

module.exports = { oneTime, hash, newToken };
