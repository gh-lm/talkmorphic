'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readRaw } = require('../lib/body');

function slowReq() {
  const req = new EventEmitter();
  req.headers = {};
  req.destroyed = false;
  req.destroy = () => { req.destroyed = true; };
  return req;
}

test('a body that goes quiet is refused and its socket closed', async () => {
  const req = slowReq();
  const got = readRaw(req, 1000, { idleMs: 20 });
  req.emit('data', Buffer.from('a'));
  await assert.rejects(got, (err) => err.status === 408);
  assert.equal(req.destroyed, true);
});

test('a body that keeps arriving is read whole', async () => {
  const req = slowReq();
  const got = readRaw(req, 1000, { idleMs: 50 });
  for (const c of ['a', 'b', 'c']) { await new Promise((r) => setTimeout(r, 10)); req.emit('data', Buffer.from(c)); }
  req.emit('end');
  assert.equal((await got).toString(), 'abc');
});
