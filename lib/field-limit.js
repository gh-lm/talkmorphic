'use strict';

const { say } = require('./say');
const LIMIT = {
  sessionTitle: 120, greenRoomName: 24, greenRoomTagline: 32,
};

const length = (value) => String(value == null ? '' : value).replace(/\r\n/g, '\n').length;

function firstOver(rows) {
  for (const [label, value, max] of rows) {
    if (value === undefined || value === null) continue;
    const n = length(value);
    if (n > max) return say('{label} is {n} characters, the limit is {max}.', { label: say(label), n, max });
  }
  return null;
}

module.exports = { LIMIT, length, firstOver };
