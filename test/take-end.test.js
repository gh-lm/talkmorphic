'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { benchFor } = require('./helpers/host-bench');
const { signedIn } = require('./helpers/signed-in');

const bench = benchFor(__filename);

test('End puts everybody out and switches the room off, keeps every link, and waits for a take and its files', async () => {
  const b = await bench();
  try {
    assert.equal((await b.call('/room/end', { method: 'POST' })).status, 401, 'only the signed-in main host');
    b.useCookie(signedIn(b.app.store));
    assert.equal((await b.call('/room/end', { method: 'POST', origin: 'http://elsewhere.example' })).status, 403, 'only from this studio');
    await b.call('/room/people', { method: 'POST', form: { name: 'Greta' } });
    await b.call('/room/state', { method: 'POST', form: { on: '1' } });
    const { signal } = b.app.studio;
    const r = b.app.studio.theRoom();
    const link = /\/studio\/r\/[^?]+\?t=([^<"]+)/.exec((await b.call('/room')).text)[1];
    const closed = [];
    r.peers.set('p1', { id: 'p1', seat: 'guest', tokenHash: 'abc', conn: { close: (code) => closed.push(code), send() {} } });

    r.recording = true;
    const taking = await b.call('/room/end', { method: 'POST' });
    assert.equal(taking.status, 409);
    assert.deepEqual(JSON.parse(taking.text), { reason: 'recording' });
    r.recording = false;

    const rec = { id: 'rec1', roomCode: r.code, state: 'stopped', stoppedAt: new Date().toISOString(), tracks: [{ peerIds: ['p1'], tokenHash: 'abc', mediaId: null }] };
    b.app.studio.store.save(rec);
    const sending = await b.call('/room/end', { method: 'POST' });
    assert.equal(sending.status, 409);
    assert.deepEqual(JSON.parse(sending.text), { reason: 'uploading' });
    assert.equal(r.shut, false, 'nothing was ended');
    assert.deepEqual(closed, []);

    rec.tracks[0].mediaId = 'm1';
    b.app.studio.store.save(rec);
    const ended = await b.call('/room/end', { method: 'POST' });
    assert.equal(ended.status, 200);
    assert.deepEqual(closed, [4009], 'everybody is let go');
    assert.equal(r.peers.size, 0);
    assert.equal(r.shut, true, 'the same state as a room not yet opened');
    assert.equal(b.app.studio.theRoom(), r, 'not a reset: the room stays');
    assert.ok(signal.checkToken(decodeURIComponent(link), r.code), 'and so does every link');
    assert.match((await b.call(`/studio/r/${r.code}?t=${link}`)).text, /Room Closed/);
  } finally { await b.stop(); }
});

test('Recordings shows a running take at the top, and its Stop writes it through the same path', async () => {
  const b = await bench();
  try {
    b.useCookie(signedIn(b.app.store));
    await b.call('/room/state', { method: 'POST', form: { on: '1' } });
    const r = b.app.studio.theRoom();
    assert.doesNotMatch((await b.call('/recordings')).text, /action="\/recordings\/stop"/, 'no take, no Stop');
    r.recording = true;
    r.startedAt = Date.now() - 5000;
    r.inTake = new Map();
    r.markers = [];
    const page = (await b.call('/recordings')).text;
    assert.match(page, /action="\/recordings\/stop"/);
    assert.ok(page.indexOf('/recordings/stop') < page.indexOf('No recordings yet'), 'at the top');
    assert.equal((await b.call('/recordings/stop', { method: 'POST', origin: 'http://elsewhere.example' })).status, 403);
    assert.equal(r.recording, true);
    assert.equal((await b.call('/recordings/stop', { method: 'POST' })).where, '/recordings');
    assert.equal(r.recording, false);
    const made = b.app.studio.store.byRoom(r.code);
    assert.ok(made && made.state === 'stopped', 'the take reaches Recordings');
    assert.doesNotMatch((await b.call('/recordings')).text, /action="\/recordings\/stop"/);
  } finally { await b.stop(); }
});
