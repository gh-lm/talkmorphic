'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypt = require('../lib/crypt');
const { Store } = require('../lib/store');
const upgrade = require('../lib/upgrade');

const OLD = { id: 'showId', title: 'showTitle', table: 'shows', part: 'show' };

test('an older store: its table and every record move to the new names, once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-upgrade-'));
  const key = Buffer.from(crypt.newKey(), 'base64');
  fs.writeFileSync(path.join(dir, `${OLD.table}.json`), crypt.seal(JSON.stringify([{ id: 'main', title: 'The Cheese Podcast' }]), key));
  const write = (name, rows) => fs.writeFileSync(path.join(dir, `${name}.json`), crypt.seal(JSON.stringify(rows), key));
  write('recordings', [{ id: 'r1', [OLD.id]: 'main', [OLD.title]: 'The Cheese Podcast' }]);
  write('live', [{ id: 'main', [OLD.id]: 'main', sessionId: 'air1', on: false }]);
  write('live-chat', [{ id: 'c1', [OLD.id]: 'main', sessionId: 'air1', text: 'Hello' }]);
  write('studio-rooms', [{ id: 'room1', [OLD.id]: 'main', [OLD.title]: 'The Cheese Podcast' }]);
  const store = new Store(dir, { key });
  upgrade.store(store, dir);
  assert.equal(store.get('sessions', 'main').title, 'The Cheese Podcast');
  assert.equal(fs.existsSync(path.join(dir, `${OLD.table}.json`)), false);
  assert.deepEqual(store.get('recordings', 'r1'), { id: 'r1', sessionId: 'main', sessionTitle: 'The Cheese Podcast' });
  assert.deepEqual(store.get('live', 'main'), { id: 'main', sessionId: 'main', airId: 'air1', on: false }, 'the go-live id moves to airId first');
  assert.deepEqual(store.get('live-chat', 'c1'), { id: 'c1', sessionId: 'main', airId: 'air1', text: 'Hello' });
  assert.equal(store.get('studio-rooms', 'room1').sessionTitle, 'The Cheese Podcast');
  const before = JSON.stringify(store.all('live-chat'));
  upgrade.store(store, dir);
  assert.equal(JSON.stringify(store.all('live-chat')), before, 'a second start changes nothing');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an older backup header is read in the new names', () => {
  const h = upgrade.backup({ version: 1, [OLD.part]: { title: 'The Cheese Podcast' }, recordings: [{ id: 'r1', [OLD.title]: 'The Cheese Podcast' }] });
  assert.deepEqual(h.session, { title: 'The Cheese Podcast' });
  assert.equal(OLD.part in h, false);
  assert.equal(h.recordings[0].sessionTitle, 'The Cheese Podcast');
});
