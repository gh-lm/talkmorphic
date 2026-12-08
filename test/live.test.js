'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const state = require('../live/state');
const ws = require('../studio/ws');
const sessionLib = require('../lib/session');
const { start } = require('../server');
const { portsFor } = require('./helpers/free-port');

const PORTS = portsFor(__filename, 4);

async function bench({ port = 0 } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-live-'));
  const app = await start({ dataDir, port, bind: '127.0.0.1' });
  sessionLib.save(app.store, { title: 'The Cheese Podcast', hostName: 'Wendy', accent: '#E0A526' });
  const session = sessionLib.get(app.store);
  const base = `http://127.0.0.1:${app.port}`;
  return {
    store: app.store, session, studio: app.studio, live: app.live, base, server: app.server,
    stop: async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); },
  };
}

const get = (base, p, headers = {}) => fetch(`${base}${p}`, { headers });
const post = (base, p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });


test('the live row is made on the way past and saved only when something changes', async () => {
  const b = await bench();
  try {
    assert.equal(b.store.all('live').length, 0, 'nothing written by reading it');
    const first = state.get(b.store, b.session);
    assert.equal(first.on, false);
    assert.equal(first.audience, undefined, 'anybody with the address may watch: there is no audience to choose');
    state.setNextAt(b.store, b.session, '2026-10-01T19:30:00Z');
    assert.equal(b.store.all('live').length, 1);
  } finally { await b.stop(); }
});

test('going live mints an airing, going off keeps it, and a second press changes nothing', async () => {
  const b = await bench();
  try {
    const on = state.goLive(b.store, b.session, { roomCode: 'abc' });
    assert.equal(on.live.on, true);
    assert.ok(on.live.airId);
    const again = state.goLive(b.store, b.session, {});
    assert.equal(again.already, true);
    assert.equal(again.live.airId, on.live.airId, 'the airing is not restarted by a second press');
    const off = state.goOff(b.store, b.session, {});
    assert.equal(off.live.on, false);
    assert.equal(off.live.airId, on.live.airId, 'the airing stays, so the chat can be read back');
    assert.ok(off.live.endedAt);
  } finally { await b.stop(); }
});

test('a name is cleaned, a blocked name is refused, and a pin is one at a time', async () => {
  const b = await bench();
  try {
    const s = state.goLive(b.store, b.session, {}).live;
    const one = state.say(b.store, b.session, { airId: s.airId, name: '  Ruth   Ayers ', text: 'Hello' });
    assert.equal(one.message.name, 'Ruth Ayers');
    state.setChatFilter(b.store, b.session, { mode: 'stars', words: ['zork'], defaults: false, allowed: [] });
    const rude = state.say(b.store, b.session, { airId: s.airId, name: 'Zork Fan', text: 'Hello' });
    assert.doesNotMatch(rude.message.name, /zork/i, 'the filter covers names as well as words');
    state.setChatFilter(b.store, b.session, { mode: 'edges', words: [], defaults: true, allowed: [] });
    assert.equal(state.say(b.store, b.session, { airId: s.airId, name: 'Ruth', text: '   ' }).problem, 'Enter a message.');
    assert.equal(state.say(b.store, b.session, { airId: s.airId, name: '', text: 'hi' }).problem, 'Enter a name.');

    const two = state.say(b.store, b.session, { airId: s.airId, name: 'Ruth Ayers', text: 'Again' });
    state.pin(b.store, b.session, one.message.id, true);
    state.pin(b.store, b.session, two.message.id, true);
    const pinned = state.messages(b.store, b.session.id, { all: true }).filter((m) => m.pinned);
    assert.equal(pinned.length, 1);
    assert.equal(pinned[0].id, two.message.id);

    state.block(b.store, b.session, 'RUTH ayers', 'Wendy');
    assert.equal(state.blocked(b.store, b.session.id, 'ruth   ayers'), true, 'case and spacing are the same person');
    assert.equal(state.say(b.store, b.session, { airId: s.airId, name: 'Ruth Ayers', text: 'One more' }).problem, 'Name blocked.');
    assert.ok(state.say(b.store, b.session, { airId: s.airId, name: 'Ruth Ayers', text: 'Answer', seat: 'host' }).message);
    state.unblock(b.store, b.session, 'Ruth Ayers');
    assert.ok(state.say(b.store, b.session, { airId: s.airId, name: 'Ruth Ayers', text: 'Back' }).message);
  } finally { await b.stop(); }
});

test('a hidden message is kept but not handed out', async () => {
  const b = await bench();
  try {
    const s = state.goLive(b.store, b.session, {}).live;
    const m = state.say(b.store, b.session, { airId: s.airId, name: 'Ruth', text: 'Oops' }).message;
    state.hide(b.store, b.session, m.id, true);
    assert.equal(state.messages(b.store, b.session.id).length, 0);
    assert.equal(state.messages(b.store, b.session.id, { all: true }).length, 1, 'the host can still read the airing back');
  } finally { await b.stop(); }
});


test('off air the page says so; the address is the same one', async () => {
  const b = await bench({ port: PORTS[0] });
  try {
    const page = await (await get(b.base, '/live')).text();
    assert.match(page, /class="lv-off"/);
    assert.match(page, /id="game"/, 'the waiting-room game');
    assert.match(page, /\/live\/assets\/offair\.js/);
    assert.doesNotMatch(page, /<header class="top|<footer/, 'a page of its own, without the site header and footer');
    assert.match(page, /--accent:#e0a526/);
    assert.doesNotMatch(page, /id="say-name"/, 'no chat while nothing is on');

    state.setNextAt(b.store, b.session, '2026-10-01T19:30:00Z');
    const soon = await (await get(b.base, '/live')).text();
    assert.match(soon, /Next session Thursday 1 October 2026 at 19:30 UTC/);
  } finally { await b.stop(); }
});

test('on air the page is the session and the chat, and the view-only address is the session alone', async () => {
  const b = await bench({ port: PORTS[1] });
  try {
    state.goLive(b.store, b.session, { roomCode: 'abc' });
    const page = await (await get(b.base, '/live')).text();
    assert.match(page, /class="on-air"/);
    assert.match(page, /id="stage"/);
    assert.match(page, /id="lines"/);
    assert.match(page, /<label for="say-name">Name<\/label>/);
    assert.match(page, /\/live\/assets\/watch\.js/);

    assert.doesNotMatch(page, /id="game"|offair\.js/, 'no game while the session is on');
    assert.match(page, /id="watching"/);

    const script2 = await get(b.base, '/live/assets/offair.js');
    assert.equal(script2.status, 200);
    assert.match(script2.headers.get('content-type'), /javascript/);

    const view = await (await get(b.base, '/live/view')).text();
    assert.match(view, /id="stage"/);
    assert.doesNotMatch(view, /id="lines"/, 'no chat on the view-only address');
    assert.match(view, /noindex/);

    const script = await get(b.base, '/live/assets/watch.js');
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type'), /javascript/);
  } finally { await b.stop(); }
});

test('with the chat turned off the page is the stage alone', async () => {
  const b = await bench({ port: PORTS[0] + 7 });
  try {
    state.goLive(b.store, b.session, { roomCode: 'abc' });
    b.store.put('live', { ...state.get(b.store, b.session), chat: false });
    const page = await (await get(b.base, '/live')).text();
    assert.match(page, /id="stage"/);
    assert.doesNotMatch(page, /id="lines"|id="say"|id="say-name"/, 'no chat column');
    assert.match(page, /"chat":false/);
  } finally { await b.stop(); }
});

test('there is no members-only door: /live is the page for anybody, and the door route is gone', async () => {
  const b = await bench({ port: PORTS[2] });
  try {
    const page = await (await get(b.base, '/live')).text();
    assert.match(page, /class="lv-off"/);
    assert.doesNotMatch(page, /for members|Email me the link|\/members/);
    assert.equal((await post(b.base, '/live/door', { email: 'ruth@example.test' })).status, 404, 'no door to post to');
  } finally { await b.stop(); }
});


test('only the host flicks the switch, and the page changes with it', async () => {
  const b = await bench({ port: PORTS[3] });
  try {
    const made = b.studio.signal.createRoom({ accountId: b.session.accountId, sessionId: b.session.id, sessionTitle: b.session.title, hostName: 'Wendy' });
    const q = (t) => `?code=${made.code}&t=${t}`;

    assert.equal((await post(b.base, `/studio/live/on${q(made.guestToken)}`)).status, 403, 'a guest cannot go live');
    assert.equal((await post(b.base, `/studio/live/on${q(made.producerToken)}`)).status, 403, 'nor can the producer');
    assert.equal((await post(b.base, `/studio/live/on${q('nonsense')}`)).status, 403);
    assert.equal(state.get(b.store, b.session).on, false, 'nothing broadcast by any of that');

    const on = await post(b.base, `/studio/live/on${q(made.hostToken)}`);
    assert.equal(on.status, 200);
    assert.equal((await on.json()).on, true);
    assert.equal(state.get(b.store, b.session).on, true);
    assert.match(await (await get(b.base, '/live')).text(), /class="on-air"/);

    const audience = await post(b.base, `/studio/live/audience${q(made.hostToken)}`, { audience: 'members' });
    assert.notEqual(audience.status, 200, 'who may watch is not the host\'s to choose any more');

    const next = await post(b.base, `/studio/live/next${q(made.hostToken)}`, { nextAt: '2026-10-01T19:30' });
    assert.equal(next.status, 200);
    assert.equal((await post(b.base, `/studio/live/next${q(made.hostToken)}`, { nextAt: 'soonish' })).status, 409);

    await post(b.base, `/studio/live/off${q(made.hostToken)}`);
    assert.equal(state.get(b.store, b.session).on, false);
    const after = await (await get(b.base, '/live')).text();
    assert.doesNotMatch(after, /class="on-air"/);
    assert.match(after, /Next session Thursday 1 October/, 'and it says when the next one is, because the host typed it');
  } finally { await b.stop(); }
});

test('the live panel is in the room page for the host and the producer, and never for a guest', async () => {
  const b = await bench();
  try {
    const made = b.studio.signal.createRoom({ accountId: b.session.accountId, sessionId: b.session.id, sessionTitle: b.session.title, hostName: 'Wendy' });
    const page = async (t) => {
      const res = await new Promise((resolve) => {
        const chunks = [];
        const fake = { writeHead() { return fake; }, end(c) { if (c) chunks.push(Buffer.from(c)); resolve(Buffer.concat(chunks).toString('utf8')); } };
        b.studio.handleRequest({ method: 'GET', url: `/studio/r/${made.code}?t=${t}`, headers: {} }, fake);
      });
      return res;
    };
    const host = await page(made.hostToken);
    assert.match(host, /id="live-panel"[\s\S]*<\/main>/, 'the card landed inside the page');
    assert.match(host, /live-panel-config[\s\S]*<\/body>/, 'the script landed before the end');
    assert.match(host, /id="live-go"/, 'the host has the switch');
    assert.match(host, /\/live<\/code>/, 'the address to share is there to copy');
    assert.match(host, /\/live\/view<\/code>/, 'and the view-only one');

    const producer = await page(made.producerToken);
    assert.match(producer, /id="live-panel"/);
    assert.doesNotMatch(producer, /id="live-go"/, 'the producer does not decide to go live');

    const guest = await page(made.guestToken);
    assert.doesNotMatch(guest, /id="live-panel"/, 'a guest is not shown the live half at all');
  } finally { await b.stop(); }
});


test('a visitor writes over the socket, the room answers, pins and hides, and a block sticks', async () => {
  const b = await bench({ port: PORTS[0] + 8 });
  try {
    const made = b.studio.signal.createRoom({ accountId: b.session.accountId, sessionId: b.session.id, sessionTitle: b.session.title, hostName: 'Wendy' });
    state.goLive(b.store, b.session, { roomCode: made.code });
    const port = new URL(b.base).port;
    const dial = (extra = '') => ws.connect(`ws://127.0.0.1:${port}/live/ws?session=${encodeURIComponent(b.session.id)}${extra}`);

    const host = await dial(`&code=${made.code}&t=${made.hostToken}`);
    const visitor = await dial();
    const heardBy = (conn) => { const seen = []; conn.on('message', (raw) => { try { seen.push(JSON.parse(raw)); } catch { } }); return seen; };
    const atHost = heardBy(host);
    const atVisitor = heardBy(visitor);
    const settle = () => new Promise((r) => setTimeout(r, 120));
    await settle();

    assert.ok(atVisitor.find((m) => m.type === 'hello'), 'the page is told where it stands');
    assert.ok(atHost.find((m) => m.type === 'viewer'), 'the host is told somebody arrived, so it can offer them the session');

    visitor.send(JSON.stringify({ type: 'say', name: 'Ruth', text: 'Hello from the sofa' }));
    await settle();
    const said = atHost.find((m) => m.type === 'said');
    assert.equal(said.message.text, 'Hello from the sofa');
    assert.equal(said.message.seat, 'visitor');
    assert.equal(said.message.nameKey, undefined, 'the key a block is matched on never leaves the server');
    assert.equal(said.message.accountId, undefined, 'nor does the account');

    visitor.send(JSON.stringify({ type: 'pin', id: said.message.id, on: true }));
    visitor.send(JSON.stringify({ type: 'block', name: 'Wendy', on: true }));
    await settle();
    assert.equal(state.messages(b.store, b.session.id, { all: true }).some((m) => m.pinned), false);
    assert.equal(b.store.all('live-blocks').length, 0);
    assert.ok(atVisitor.filter((m) => m.type === 'problem').length >= 2, 'and is told why, in words');

    host.send(JSON.stringify({ type: 'pin', id: said.message.id, on: true }));
    host.send(JSON.stringify({ type: 'say', name: 'Wendy', text: 'Hello Ruth' }));
    await settle();
    assert.ok(atVisitor.find((m) => m.type === 'pinned'));
    assert.ok(atVisitor.find((m) => m.type === 'said' && m.message.seat === 'host'));

    host.send(JSON.stringify({ type: 'block', name: 'Ruth', on: true }));
    await settle();
    visitor.send(JSON.stringify({ type: 'say', name: 'Ruth', text: 'Once more' }));
    await settle();
    assert.equal(atVisitor.filter((m) => m.type === 'said' && m.message.text === 'Once more').length, 0);
    assert.ok(atVisitor.find((m) => m.type === 'problem' && m.reason === 'Name blocked.'));

    host.close();
    visitor.close();
  } finally { await b.stop(); }
});

test('a room token from another room buys nothing, and a viewer never reaches another viewer', async () => {
  const b = await bench({ port: PORTS[0] + 12 });
  try {
    const mine = b.studio.signal.createRoom({ accountId: b.session.accountId, sessionId: b.session.id, sessionTitle: b.session.title });
    const other = b.studio.signal.createRoom({ accountId: 'somebody-else', sessionId: 'not-this-session' });
    const port = new URL(b.base).port;
    await assert.rejects(
      ws.connect(`ws://127.0.0.1:${port}/live/ws?session=${b.session.id}&code=${mine.code}&t=${other.hostToken}`),
      /403/, 'a token minted for one room does not open another'
    );
    await assert.rejects(ws.connect(`ws://127.0.0.1:${port}/live/ws?session=nothing-like-it`), /404/);

    const one = await ws.connect(`ws://127.0.0.1:${port}/live/ws?session=${b.session.id}`);
    const two = await ws.connect(`ws://127.0.0.1:${port}/live/ws?session=${b.session.id}`);
    const seen = [];
    two.on('message', (raw) => { try { seen.push(JSON.parse(raw)); } catch { } });
    await new Promise((r) => setTimeout(r, 120));
    one.send(JSON.stringify({ type: 'signal', data: { sdp: { type: 'offer', sdp: 'v=0' } } }));
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(seen.filter((m) => m.type === 'signal').length, 0, 'one person watching cannot call another');
    one.close();
    two.close();
  } finally { await b.stop(); }
});


test('the chat goes when its recording goes, and a stopped name stays stopped', async () => {
  const b = await bench();
  try {
    const now = Date.now();
    const old = new Date(now - 200 * 86400000).toISOString();
    const kept = state.goLive(b.store, b.session, { roomCode: 'r1', now: new Date(old) }).live;
    state.say(b.store, b.session, { airId: kept.airId, name: 'Ruth', text: 'Kept' });
    b.store.put('recordings', { id: 'rec-1', accountId: b.session.accountId, sessionId: b.session.id, state: 'stopped', tracks: [] });
    state.goOff(b.store, b.session, { recordingId: 'rec-1', now: new Date(old) });
    state.attachRecording(b.store, b.session.id, 'rec-1');
    assert.equal(state.messages(b.store, b.session.id, { all: true })[0].recordingId, 'rec-1');

    const gone = state.goLive(b.store, b.session, { roomCode: 'r2', now: new Date(old) }).live;
    state.say(b.store, b.session, { airId: gone.airId, name: 'Ruth', text: 'Gone' });
    state.goOff(b.store, b.session, { now: new Date(old) });
    state.block(b.store, b.session, 'Ruth');

    assert.equal(state.sweep(b.store, { now }), 1, 'the airing with no recording went');
    assert.equal(state.messages(b.store, b.session.id, { all: true }).length, 1);
    assert.equal(state.messages(b.store, b.session.id, { all: true })[0].text, 'Kept');
    assert.equal(state.blocked(b.store, b.session.id, 'Ruth'), true, 'a block is a decision, not a row with a timer on it');

    b.store.remove('recordings', 'rec-1');
    state.sweep(b.store, { now });
    assert.equal(state.messages(b.store, b.session.id, { all: true }).length, 0);
  } finally { await b.stop(); }
});


const heardBy = (conn) => { const seen = []; conn.on('message', (raw) => { try { seen.push(JSON.parse(raw)); } catch { } }); return seen; };
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

test('a session with the chat off refuses a visitor message, says so in the live row, and keeps chat for old rows', async () => {
  const b = await bench({ port: PORTS[0] + 4 });
  try {
    const made = b.studio.signal.createRoom({ accountId: b.session.accountId, sessionId: b.session.id, sessionTitle: b.session.title, hostName: 'Wendy' });
    state.goLive(b.store, b.session, { roomCode: made.code });
    assert.equal(state.chatOn(state.get(b.store, b.session)), true, 'a row with no chat field keeps its chat');
    const port = new URL(b.base).port;
    const visitor = await ws.connect(`ws://127.0.0.1:${port}/live/ws?session=${encodeURIComponent(b.session.id)}`);
    const atVisitor = heardBy(visitor);
    await settle();
    assert.equal(atVisitor.find((m) => m.type === 'hello').live.chat, true);

    const asGuest = await post(b.base, `/studio/live/chat?code=${made.code}&t=${made.guestToken}`, { chat: false });
    assert.equal(asGuest.status, 403);
    const asProducer = await post(b.base, `/studio/live/chat?code=${made.code}&t=${made.producerToken}`, { chat: false });
    assert.equal(asProducer.status, 403);
    const off = await post(b.base, `/studio/live/chat?code=${made.code}&t=${made.hostToken}`, { chat: false });
    assert.equal(off.status, 200);
    assert.equal((await off.json()).chat, false);
    await settle();
    assert.equal(atVisitor.filter((m) => m.type === 'live').pop().live.chat, false, 'every page hears the change at once');

    visitor.send(JSON.stringify({ type: 'say', name: 'Ruth', text: 'Anybody there?' }));
    await settle();
    assert.ok(atVisitor.find((m) => m.type === 'problem' && /chat is off/i.test(m.reason)));
    assert.equal(state.messages(b.store, b.session.id, { all: true }).length, 0, 'nothing was written');

    const back = await post(b.base, `/studio/live/chat?code=${made.code}&t=${made.hostToken}`, { chat: true });
    assert.equal((await back.json()).chat, true);
    visitor.close();
  } finally { await b.stop(); }
});

test('the host drawer carries a Chat switch and no members-only switch, and the producer does not', async () => {
  const b = await bench();
  try {
    const live = state.get(b.store, b.session);
    const host = require('../live/room').panel({ seat: 'host', live, addresses: { watch: 'w', view: 'v' } });
    assert.match(host, /id="live-chat"[^>]*checked/);
    assert.doesNotMatch(host, /live-members|Members only/);
    state.setChat(b.store, b.session, false);
    const off = require('../live/room').panel({ seat: 'host', live: state.get(b.store, b.session), addresses: { watch: 'w', view: 'v' } });
    assert.doesNotMatch(off, /id="live-chat"[^>]*checked/);
    assert.doesNotMatch(require('../live/room').panel({ seat: 'producer', live, addresses: { watch: 'w', view: 'v' } }), /id="live-chat"/);
  } finally { await b.stop(); }
});

test('a guest moderates only while the host has switched it on, and only the host can switch it', async () => {
  const b = await bench({ port: PORTS[0] + 5 });
  try {
    const sig = b.studio.signal;
    const made = sig.createRoom({ accountId: b.session.accountId, sessionId: b.session.id, sessionTitle: b.session.title, hostName: 'Wendy' });
    const gary = sig.makeSeat(sig.room(made.code), 'Gary');
    const port = new URL(b.base).port;
    const studioWs = (t) => ws.connect(`ws://127.0.0.1:${port}/studio/ws?code=${made.code}&t=${t}`);
    const liveWs = (t) => ws.connect(`ws://127.0.0.1:${port}/live/ws?session=${encodeURIComponent(b.session.id)}&code=${made.code}&t=${t}`);
    state.goLive(b.store, b.session, { roomCode: made.code });

    const hostRoom = await studioWs(made.hostToken);
    const atHostRoom = heardBy(hostRoom);
    const garyRoom = await studioWs(gary.token);
    const atGaryRoom = heardBy(garyRoom);
    const producerRoom = await studioWs(made.producerToken);
    const atProducerRoom = heardBy(producerRoom);
    await settle();
    const garyId = atHostRoom.find((m) => m.type === 'peer' && m.peer.name === 'Gary').peer.id;

    await assert.rejects(liveWs(gary.token), /403/);
    const noPanel = await get(b.base, `/studio/live/panel?code=${made.code}&t=${gary.token}`);
    assert.equal(noPanel.status, 403);

    garyRoom.send(JSON.stringify({ type: 'moderate-allow', peer: garyId, allowed: true }));
    producerRoom.send(JSON.stringify({ type: 'moderate-allow', peer: garyId, allowed: true }));
    await settle();
    assert.ok(atGaryRoom.find((m) => m.type === 'error'), 'told why');
    assert.ok(atProducerRoom.find((m) => m.type === 'error'));
    await assert.rejects(liveWs(gary.token), /403/);

    const visitor = await ws.connect(`ws://127.0.0.1:${port}/live/ws?session=${encodeURIComponent(b.session.id)}`);
    const atVisitor = heardBy(visitor);
    visitor.send(JSON.stringify({ type: 'say', name: 'Ruth', text: 'Why did you lie?' }));
    await settle();
    const hard = state.messages(b.store, b.session.id, { all: true })[0];

    hostRoom.send(JSON.stringify({ type: 'moderate-allow', peer: garyId, allowed: true }));
    await settle();
    assert.ok(atGaryRoom.find((m) => m.type === 'moderation' && m.on === true), 'he is told');
    assert.equal(atHostRoom.filter((m) => m.type === 'peer-update').pop().peer.moderator, true, 'and the host sees it on his card');
    const panel = await (await get(b.base, `/studio/live/panel?code=${made.code}&t=${gary.token}`)).json();
    assert.match(panel.card, /id="live-lines"/);
    assert.doesNotMatch(panel.card, /live-say/, 'no answer box: moderators tidy, the host answers');
    assert.doesNotMatch(panel.tail + panel.card, /id="live-go"|id="live-address"/, 'none of the host controls');

    const garyHub = await liveWs(gary.token);
    const atGaryHub = heardBy(garyHub);
    await settle();
    assert.equal(atGaryHub.find((m) => m.type === 'hello').seat, 'moderator');
    garyHub.send(JSON.stringify({ type: 'say', name: 'Gary', text: 'Hello' }));
    garyHub.send(JSON.stringify({ type: 'signal', to: 'x', data: {} }));
    garyHub.send(JSON.stringify({ type: 'hide', id: hard.id, on: true }));
    await settle();
    assert.equal(state.messages(b.store, b.session.id, { all: true }).filter((m) => m.seat === 'guest' || m.name === 'Gary').length, 0, 'he cannot speak for the host');
    assert.equal(state.messages(b.store, b.session.id).length, 0, 'the hidden line is gone from the page');
    assert.ok(atVisitor.find((m) => m.type === 'hidden' && m.id === hard.id));

    hostRoom.send(JSON.stringify({ type: 'moderate-allow', peer: garyId, allowed: false }));
    await settle();
    assert.ok(atGaryRoom.find((m) => m.type === 'moderation' && m.on === false));
    assert.ok(atGaryHub.length > 0);
    const closed = await new Promise((r) => { if (garyHub.closed) return r(true); garyHub.on('close', () => r(true)); setTimeout(() => r(false), 500); });
    assert.equal(closed, true, 'the chat socket was closed');
    await assert.rejects(liveWs(gary.token), /403/, 'and he cannot come back in');
    assert.equal((await get(b.base, `/studio/live/panel?code=${made.code}&t=${gary.token}`)).status, 403);
    hostRoom.send(JSON.stringify({ type: 'moderate-allow', peer: garyId, allowed: true }));
    await settle();
    garyRoom.close();
    await settle();
    const again = await studioWs(gary.token);
    const atAgain = heardBy(again);
    await settle();
    const welcome = atAgain.find((m) => m.type === 'welcome');
    assert.equal(welcome.room.peers.find((p) => p.id === welcome.peerId).moderator, true, 'the switch is the link\'s, so a reconnect keeps it');
    await liveWs(gary.token).then((c) => c.close());

    sig.withdrawSeat(sig.room(made.code), gary.seat.id);
    assert.equal(sig.mayModerate(gary.token, made.code), false);
    [hostRoom, producerRoom, again, visitor].forEach((c) => c.close());
  } finally { await b.stop(); }
});

test('a reaction is one each, on somebody else\'s line, from the ten', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-react-'));
  const { Store } = require('../lib/store');
  const store = new Store(path.join(dir, 'store'), { key: require('../lib/crypt').newKey() });
  const session = sessionLib.get(store);
  const { message } = state.say(store, session, { name: 'Ruth', text: 'Hello', by: 'p1' });
  const [heart, laugh] = [state.REACTIONS[1], state.REACTIONS[2]];
  assert.equal(state.REACTIONS.length, 10);
  assert.match(state.react(store, session, message.id, 'p1', heart).problem, /your own/);
  assert.match(state.react(store, session, message.id, 'p2', 'x').problem, /Reaction not allowed/);
  state.react(store, session, message.id, 'p2', heart);
  state.react(store, session, message.id, 'p3', heart);
  assert.deepEqual(state.reactionCounts(store.get(state.CHAT, message.id)), { [heart]: 2 });
  state.react(store, session, message.id, 'p2', laugh);
  assert.deepEqual(state.reactionCounts(store.get(state.CHAT, message.id)), { [heart]: 1, [laugh]: 1 }, 'a second one replaces the first');
  state.react(store, session, message.id, 'p3', heart);
  assert.deepEqual(state.reactionCounts(store.get(state.CHAT, message.id)), { [laugh]: 1 }, 'the same one again takes it back');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('one writing page per address: a second tab from the same place watches but does not write', async () => {
  const b = await bench({ port: PORTS[3] + 8 });
  try {
    state.goLive(b.store, b.session, { roomCode: 'abc' });
    const port = new URL(b.base).port;
    const dial = (ip) => ws.connect(`ws://127.0.0.1:${port}/live/ws?session=${encodeURIComponent(b.session.id)}`, { 'X-Forwarded-For': ip });
    const heard = (conn) => { const seen = []; conn.on('message', (raw) => { try { seen.push(JSON.parse(raw)); } catch { } }); return seen; };
    const settle = () => new Promise((r) => setTimeout(r, 120));
    const one = await dial('203.0.113.7');
    const two = await dial('203.0.113.7');
    const elsewhere = await dial('198.51.100.9');
    const atTwo = heard(two);
    await settle();
    one.send(JSON.stringify({ type: 'say', name: 'Ruth', text: 'First tab' }));
    await settle();
    two.send(JSON.stringify({ type: 'say', name: 'Ruth', text: 'Second tab' }));
    elsewhere.send(JSON.stringify({ type: 'say', name: 'Sam', text: 'Another place' }));
    await settle();
    const texts = state.messages(b.store, b.session.id).map((m) => m.text);
    assert.deepEqual(texts.sort(), ['Another place', 'First tab']);
    assert.match(atTwo.find((m) => m.type === 'problem').reason, /Chat is open on another page/);
    one.close();
    await settle();
    two.send(JSON.stringify({ type: 'say', name: 'Ruth', text: 'Now me' }));
    await settle();
    assert.ok(state.messages(b.store, b.session.id).some((m) => m.text === 'Now me'), 'free again once the first page has gone');
    two.close(); elsewhere.close();
  } finally { await b.stop(); }
});

test('the next session is typed and shown on the main host\'s own clock', () => {
  const zone = require('../lib/zone');
  assert.equal(zone.toUtc('2026-12-04T20:00', 'Europe/London'), '2026-12-04T20:00:00.000Z');
  assert.equal(zone.toUtc('2026-07-04T20:00', 'Europe/London'), '2026-07-04T19:00:00.000Z', 'summer time');
  assert.equal(zone.toUtc('2026-12-04T20:00', 'America/New_York'), '2026-12-05T01:00:00.000Z');
  assert.equal(zone.toLocal('2026-07-04T19:00:00.000Z', 'Europe/London'), '2026-07-04T20:00');
  assert.equal(zone.toUtc('soonish', 'Europe/London'), null);
  assert.equal(zone.toUtc('2026-12-04T20:00', 'Mars/Olympus'), null);
  const { whenWords } = require('../live/watch');
  assert.equal(whenWords('2026-07-04T19:00:00.000Z', 'Europe/London'), 'Saturday 4 July 2026 at 20:00 BST');
});

test('a page that floods the chat or sends huge messages is held back, and reactions stop with the chat', async () => {
  const b = await bench({ port: PORTS[1] + 8 });
  try {
    state.goLive(b.store, b.session, { roomCode: 'abc' });
    const port = new URL(b.base).port;
    const dial = (ip) => ws.connect(`ws://127.0.0.1:${port}/live/ws?session=${encodeURIComponent(b.session.id)}`, { 'X-Forwarded-For': ip });
    const settle = () => new Promise((r) => setTimeout(r, 120));
    const one = await dial('198.51.100.20');
    const two = await dial('198.51.100.21');
    await settle();
    for (let i = 0; i < 10; i++) one.send(JSON.stringify({ type: 'say', name: 'Ruth', text: `line ${i}` }));
    await settle();
    assert.equal(state.messages(b.store, b.session.id).length, 5, 'five at once, then a wait');
    const target = state.messages(b.store, b.session.id)[0];
    state.setChat(b.store, b.session, false);
    two.send(JSON.stringify({ type: 'react', id: target.id, emoji: state.REACTIONS[0] }));
    await settle();
    assert.equal(Object.keys(b.store.get(state.CHAT, target.id).reactedBy || {}).length, 0, 'no reactions while the chat is off');
    let closed = false;
    two.on('close', () => { closed = true; });
    two.send(JSON.stringify({ type: 'signal', data: 'x'.repeat(64 << 10) }));
    await settle();
    assert.equal(closed, true, 'a watcher has no reason to send this much');
    one.close();
  } finally { await b.stop(); }
});

test('a countdown books the session for the next session\'s time: off air, then counting, then on', async () => {
  const b = await bench();
  try {
    const at = Date.parse('2026-10-01T19:30:00Z');
    const now = new Date(at - 20 * 60000);
    assert.equal(state.setCountdown(b.store, b.session, { on: true, minutes: 7 }).problem, 'Choose 1, 5, 10, 15 or 30 minutes.');
    state.setCountdown(b.store, b.session, { on: true, minutes: 10 });
    state.setNextAt(b.store, b.session, '2026-10-01T19:30:00Z', now.getTime());
    const live = state.goLive(b.store, b.session, { roomCode: 'abc', now }).live;
    assert.equal(live.startAt, '2026-10-01T19:30:00.000Z', 'booked for the next session');
    assert.deepEqual(state.phase(live, at - 20 * 60000), { phase: 'booked', startsIn: 20 * 60000, countdownIn: 10 * 60000 });
    assert.equal(state.phase(live, at - 5 * 60000).phase, 'countdown');
    assert.equal(state.phase(live, at).phase, 'on');

    const { view, Hub } = require('../live/hub');
    const v = view(live, at - 5 * 60000);
    assert.equal(v.on, false, 'nobody gets the session before the start');
    assert.equal(v.booked, true);
    assert.equal(v.startsIn, 5 * 60000);
    let t = at - 60000;
    const hub = new Hub({ store: b.store, sessionFor: () => b.session, now: () => t });
    assert.equal(hub._airing(b.session), false, 'no viewer is offered the room during the countdown');
    t = at + 1;
    assert.equal(hub._airing(b.session), true);

    state.setNextAt(b.store, b.session, '2026-10-01T19:45:00Z', now.getTime());
    assert.equal(state.get(b.store, b.session).startAt, '2026-10-01T19:45:00.000Z');
    const off = state.goOff(b.store, b.session, {}).live;
    assert.equal(off.startAt, '', 'stopping cancels the booking');
    assert.equal(state.phase(off).phase, 'off');

    state.setNextAt(b.store, b.session, '2026-10-02T19:30:00Z', now.getTime());
    assert.equal(state.goLive(b.store, b.session, { now }).problem, 'The next session is more than 12 hours away.');
    state.setCountdown(b.store, b.session, { on: false, minutes: 10 });
    assert.equal(state.phase(state.goLive(b.store, b.session, { now }).live, now.getTime()).phase, 'on');
  } finally { await b.stop(); }
});

test('the watch page counts down in the live frame, then becomes the session', async () => {
  const b = await bench();
  try {
    const watch = require('../live/watch');
    const at = Date.parse('2026-10-01T19:30:00Z');
    const now = new Date(at - 20 * 60000);
    state.setCountdown(b.store, b.session, { on: true, minutes: 5 });
    state.setNextAt(b.store, b.session, '2026-10-01T19:30:00Z', now.getTime());
    const live = state.goLive(b.store, b.session, { now }).live;

    const booked = watch.watchPage(b.session, { live, now: at - 20 * 60000 });
    assert.match(booked, /class="lv-off"/, 'before the countdown it is still off air');
    assert.match(booked, /"countdownIn":900000/, 'and knows when to turn');

    const counting = watch.watchPage(b.session, { live, now: at - 2 * 60000 });
    assert.match(counting, /class="live-stage lv-count"/);
    assert.match(counting, /Starts at 19:30 UTC/);
    assert.match(counting, /Starting soon/);
    assert.match(counting, /"startsIn":120000/);
    assert.match(counting, /id="say-name"/, 'the chat is open while it counts');
    assert.doesNotMatch(counting, /<video/, 'no pictures yet');
    assert.doesNotMatch(counting, /offair\.js/);
    assert.match(watch.viewPage(b.session, { live, now: at - 2 * 60000 }), /lv-count/, 'the OBS view counts down too');

    const started = watch.watchPage(b.session, { live, now: at + 1000 });
    assert.match(started, /<video id="stage"/);
  } finally { await b.stop(); }
});

test('only the main host sets the countdown, and the room panel carries it', async () => {
  const b = await bench({ port: PORTS[1] });
  try {
    const made = b.studio.signal.createRoom({ accountId: b.session.accountId, sessionId: b.session.id, sessionTitle: b.session.title, hostName: 'Wendy' });
    const q = (t) => `?code=${made.code}&t=${t}`;
    assert.equal((await post(b.base, `/studio/live/countdown${q(made.guestToken)}`, { on: true, minutes: 5 })).status, 403);
    assert.equal((await post(b.base, `/studio/live/countdown${q(made.hostToken)}`, { on: true, minutes: 2 })).status, 409);
    const ok = await post(b.base, `/studio/live/countdown${q(made.hostToken)}`, { on: true, minutes: 15 });
    assert.deepEqual(await ok.json(), { on: true, minutes: 15 });
    const panel = require('../live/room').panel({ seat: 'host', live: state.get(b.store, b.session), addresses: { watch: 'w', view: 'v' } });
    assert.match(panel, /<option value="15" selected>15 min<\/option>/);
    assert.match(panel, /id="live-countdown-on" aria-label="Countdown" checked/);
    assert.doesNotMatch(panel, /Answer the room/);
  } finally { await b.stop(); }
});

test('times follow the main host\'s clock choice, and file names read 2026-12-01_19-30', () => {
  const zone = require('../lib/zone');
  const at = '2026-12-01T19:30:05.000Z';
  assert.equal(zone.timeText(at, 'UTC', '24'), '19:30');
  assert.equal(zone.timeText(at, 'UTC', '12'), '7:30 PM');
  assert.equal(zone.timeText('2026-12-01T09:05:00Z', 'UTC', '24'), '09:05');
  assert.equal(zone.dayText(at, 'Europe/London', '12'), 'Tuesday 1 December 2026 at 7:30 PM');
  assert.equal(zone.dateText(at, 'Europe/London'), 'Tuesday 1 December 2026', 'full day and month, no comma');
  assert.equal(zone.fileStamp(at, 'UTC'), '2026-12-01_19-30');
  assert.equal(zone.fileStamp(at, 'UTC', true), '2026-12-01_19-30-05');
  assert.equal(zone.fileStamp(at, 'America/New_York'), '2026-12-01_14-30', 'on the host\'s own clock');
  const { whenWords } = require('../live/watch');
  assert.equal(whenWords('2026-10-01T19:30:00Z', 'UTC', '12'), 'Thursday 1 October 2026 at 7:30 PM UTC');
  const { takeName } = require('../studio/helpers');
  assert.equal(takeName({ sessionTitle: 'The Cheese Podcast!', startedAt: at }, 'UTC'), 'The-Cheese-Podcast_2026-12-01_19-30');
  const sessionLib = require('../lib/session');
  assert.equal(sessionLib.get({ get: () => ({ clock: 'sundial' }) }).clock, '24', 'only the two clocks');
});

test('a session whose host has gone without pressing off ends by itself after a grace, unless the host comes back', async () => {
  const b = await bench();
  try {
    const { createLive } = require('../live');
    const made = b.studio.signal.createRoom({ accountId: b.session.accountId, sessionId: b.session.id, sessionTitle: b.session.title, hostName: 'Wendy' });
    const port = new URL(b.base).port;
    const gone = [];
    b.live.hub.on('host-gone', (id) => gone.push(id));
    const host = await ws.connect(`ws://127.0.0.1:${port}/live/ws?session=${encodeURIComponent(b.session.id)}&code=${made.code}&t=${made.hostToken}`);
    await new Promise((r) => setTimeout(r, 120));
    host.close();
    await new Promise((r) => setTimeout(r, 120));
    assert.deepEqual(gone, [b.session.id], 'the hub says when the last host socket closes');

    const timers = [];
    const live = createLive({ store: b.store, signal: b.studio.signal, later: (fn, ms) => { const t = { fn, ms, unref() {} }; timers.push(t); return t; } });
    state.goLive(b.store, b.session, { roomCode: made.code });
    live.hub.emit('host-gone', b.session.id);
    live.hub.emit('host-back', b.session.id);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 90000, 'a dropped line has a minute and a half to come back');
    live.hub.emit('host-gone', b.session.id);
    timers[1].fn();
    assert.equal(state.get(b.store, b.session).on, false, 'nobody left sending: the session ends');
    live.close();
  } finally { await b.stop(); }
});
