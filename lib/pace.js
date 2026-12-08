'use strict';

const { say } = require('./say');
const MAX_PER_DOOR = 20000;
const doors = new Map();

const level = (b, now) => Math.min(b.burst, b.tokens + ((now - b.at) * b.perHour) / 3600000);

function room(m, now) {
  if (m.size < MAX_PER_DOOR) return true;
  if (now - (m.swept || 0) < 1000) return false;
  m.swept = now;
  for (const [k, b] of m) if (level(b, now) >= b.burst) m.delete(k);
  return m.size < MAX_PER_DOOR;
}

function limited(door, key, { burst = 5, perHour = 20, cost = 1, now = Date.now() } = {}) {
  let m = doors.get(door);
  if (!m) { m = new Map(); doors.set(door, m); }
  let b = m.get(key);
  if (!b) {
    if (!room(m, now)) return true;
    b = { tokens: burst, at: now, burst, perHour };
    m.set(key, b);
  }
  b.tokens = level({ ...b, burst, perHour }, now);
  b.at = now; b.burst = burst; b.perHour = perHour;
  if (b.tokens < cost) return true;
  b.tokens -= cost;
  return false;
}

function reset() { doors.clear(); }

const SLOW = say.key('Too many from here. Wait a minute and try again.');

module.exports = { limited, reset, SLOW, MAX_PER_DOOR };
