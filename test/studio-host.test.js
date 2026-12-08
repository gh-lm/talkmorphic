'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../studio/serve');
const { portsFor } = require('./helpers/free-port');
const { kept } = require('./helpers/kept');
const { wav, png } = require('./helpers/sounds');

const PORTS = portsFor(__filename, 11);
let nextPort = 0;

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { }
const skip = !chromium && 'playwright not on NODE_PATH';

async function bench(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-host-'));
  const s = await start({ dataDir: dir, port: PORTS[nextPort++], ...opts });
  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const errors = [];
  const open = async (url) => {
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'], viewport: { width: 1300, height: 950 }, colorScheme: 'dark' });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    await page.goto(url);
    return page;
  };
  const close = async () => { await browser.close(); await s.close(); };
  return { s, open, errors, close };
}

async function hostIn(b) {
  const host = await b.open(b.s.hostUrl);
  await host.waitForSelector('#start:not([disabled])', { timeout: 20000 });
  await host.click('#start');
  await host.waitForSelector('#live:not([hidden])');
  return host;
}

async function pastAbout(page) {
  await page.waitForSelector('#about-skip, #ready', { timeout: 20000 });
  if (await page.$('#about-skip')) await page.click('#about-skip');
}

async function guestIn(b, host, name) {
  const before = await host.$$eval('#seats li:not(.empty)', (els) => els.length);
  await host.evaluate(() => { if (document.getElementById('pop-guests').hidden) document.getElementById('hp-invite').click(); });
  await host.fill('#seat-name', name);
  await host.click('#seat-make');
  await host.waitForFunction((n) => document.querySelectorAll('#seats li:not(.empty)').length > n, before);
  const url = await host.evaluate((n) => {
    const seat = window.__studio.seats.find((x) => x.name === n);
    return window.__studio.seatUrls[seat.id];
  }, name);
  const guest = await b.open(url);
  await pastAbout(guest);
  await guest.waitForSelector('#ready:not([disabled])', { timeout: 20000 });
  await guest.click('#ready');
  await guest.waitForFunction(() => window.__studio.inRoom === true, null, { timeout: 15000 });
  await host.waitForFunction((n) => [...window.__studio.peers.values()].some((p) => p.name === n && p.admitted), name, { timeout: 10000 });
  return { guest, url };
}
const peerIdOf = (page, name) => page.evaluate((n) => ([...window.__studio.peers.values()].find((p) => p.name === n) || {}).id, name);
const rowOf = (id) => `#people .person[data-peer="${id}"]`;

test('the room\'s smaller controls, each pressed in a real browser', { skip }, async () => {
  const b = await bench();
  try {
    const pic = await b.s.media.save({ accountId: 'owner', source: png(64), name: 'mark.png', kind: 'image', role: 'backdrop' });
    b.s.studio.signal.room(b.s.code).logo = pic.id;
    const host = await hostIn(b);


    await host.evaluate(() => { if (document.getElementById('pop-guests').hidden) document.getElementById('hp-invite').click(); });
    await host.fill('#open-limit', '2');
    await host.click('#open-make');
    await host.waitForSelector('#open-live:not([hidden])');
    assert.equal(await host.$eval('#open-count', (e) => e.textContent), '0 of 2 taken');
    const openUrl = await host.evaluate(() => window.__studio.openUrl);
    assert.match(openUrl, /\/studio\/j\//, 'a door address, not a seat');
    const comer = await b.open(openUrl);
    await comer.waitForSelector('#ready', { timeout: 20000 });
    assert.match(comer.url(), /\/studio\/r\//, 'the door hands out a seat of their own');
    await host.waitForFunction(() => document.getElementById('open-count').textContent === '1 of 2 taken', null, { timeout: 10000 });
    await comer.fill('#my-name', 'Walk In');
    await comer.waitForSelector('#ready:not([disabled])', { timeout: 20000 });
    await comer.click('#ready');
    await host.waitForSelector('#people [data-refuse]', { timeout: 10000 });
    await host.click('#people [data-refuse]');
    await comer.waitForFunction(() => /Entry refused/.test(document.getElementById('problem').textContent), null, { timeout: 10000 });
    await host.click('#open-close');
    await host.waitForFunction(() => document.getElementById('open-count').textContent === 'Closed', null, { timeout: 10000 });
    const shut = await b.open(openUrl);
    assert.match(await shut.$eval('.studio h2', (e) => e.textContent), /Link Closed/);

    const before = await host.$$eval('#seats li:not(.empty)', (els) => els.length);
    await host.evaluate(() => { if (document.getElementById('pop-guests').hidden) document.getElementById('hp-invite').click(); });
    await host.fill('#seat-name', 'Maybe');
    await host.click('#seat-make');
    await host.waitForFunction((n) => document.querySelectorAll('#seats li:not(.empty)').length > n, before);
    const maybeUrl = await host.evaluate(() => window.__studio.seatUrls[window.__studio.seats.find((x) => x.name === 'Maybe').id]);
    const maybe = await b.open(maybeUrl);
    await pastAbout(maybe);
    await maybe.waitForSelector('#ready:not([disabled])', { timeout: 20000 });
    await maybe.click('#spk-test');
    const gone = maybe.waitForEvent('close', { timeout: 3000 }).then(() => true, () => false);
    await maybe.click('#bow-out');
    if (!(await gone)) {
      assert.equal(await maybe.isVisible('#preflight'), false);
      assert.match(await maybe.$eval('#problem', (e) => e.textContent), /Not joined/);
      assert.equal(await maybe.evaluate(() => window.__studio.micStream.getTracks().every((t) => t.readyState === 'ended')), true, 'the microphone is put down');
    }

    const { guest } = await guestIn(b, host, 'Greta');
    const gid = await peerIdOf(host, 'Greta');

    await guest.click('#hand');
    await host.waitForFunction((sel) => document.querySelector(sel).classList.contains('hand'), rowOf(gid), { timeout: 10000 });
    await guest.click('#hand');
    await host.waitForFunction((sel) => !document.querySelector(sel).classList.contains('hand'), rowOf(gid), { timeout: 10000 });

    await host.$eval(`${rowOf(gid)} [data-level]`, (el) => { el.value = '0.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await host.waitForFunction((id) => (window.__studio.controls[id] || {}).level === 0.5, gid, { timeout: 10000 });

    await host.click('#mute-all');
    await host.waitForFunction((id) => (window.__studio.controls[id] || {}).muted === true, gid, { timeout: 10000 });
    await guest.waitForFunction(() => window.__studio.micTrack.enabled === false, null, { timeout: 10000 });
    await host.waitForFunction(() => document.querySelector('#mute-all .ctl-word').textContent === 'Unmute All', null, { timeout: 10000 });
    assert.equal(await host.getAttribute('#mute-all', 'aria-pressed'), 'true');
    await host.click('#mute-all');
    await host.waitForFunction((id) => (window.__studio.controls[id] || {}).muted === false, gid, { timeout: 10000 });
    await guest.waitForFunction(() => window.__studio.micTrack.enabled === true, null, { timeout: 10000 });
    assert.equal(await host.$eval('#mute-all .ctl-word', (e) => e.textContent), 'Mute All');
    await host.click('#mute-all');
    await host.waitForFunction((id) => (window.__studio.controls[id] || {}).muted === true, gid, { timeout: 10000 });

    const producer = await b.open(b.s.producerUrl);
    await producer.fill('#my-name', 'Pat');
    await producer.waitForSelector('#ready:not([disabled])', { timeout: 20000 });
    await producer.click('#ready');
    await producer.waitForSelector('#live:not([hidden])', { timeout: 15000 });
    await producer.waitForSelector(`${rowOf(gid)} [data-mute]`, { timeout: 10000 });
    assert.equal(await producer.isVisible('#record'), false, 'the producer has no Record button');
    await producer.click(`${rowOf(gid)} [data-mute]`);
    await host.waitForFunction((id) => (window.__studio.controls[id] || {}).muted === false, gid, { timeout: 10000 });

    await host.click('#open-layout');
    await host.click('#pop-layout [data-layout="columns"]');
    await guest.waitForFunction(() => window.__studio.look.layout === 'columns', null, { timeout: 10000 });
    await host.click('#pop-layout [data-layout="grid"]');
    await guest.waitForFunction(() => window.__studio.look.layout === 'grid', null, { timeout: 10000 });
    await host.click('#open-layout');

    assert.equal(await host.isVisible('#banner'), false, 'no block until it is switched on');
    await host.click('#open-colours');
    await host.click('label[for="title-on"]');
    await host.selectOption('#title-image', 'logo');
    await host.fill('#title-text', 'The Cheese Podcast');
    await host.waitForFunction(() => { const t = window.__studio.look.title; return t.show === true && t.image === 'logo' && t.text === 'The Cheese Podcast'; }, null, { timeout: 10000 });
    await host.click('#open-colours');
    await host.waitForSelector('#banner:not([hidden])', { timeout: 10000 });
    const size = await host.evaluate(() => Number((window.__studio.look.title || {}).scale) || 1);
    await host.click('#banner', { position: { x: 10, y: 10 } });
    await host.waitForSelector('#title-menu:not([hidden])');
    await host.click('#tm-bigger');
    await host.waitForFunction((was) => Number((window.__studio.look.title || {}).scale) > was, size, { timeout: 10000 });
    await host.click('#open-colours');
    await host.selectOption('#title-image', 'none');
    await host.waitForFunction(() => window.__studio.look.title.image === 'none', null, { timeout: 10000 });
    await host.click('#open-colours');

    await host.click('#open-backdrop');
    await host.click('#backdrop-styles [data-style="pattern"]');
    await guest.waitForFunction(() => window.__studio.look.backdrop.kind === 'pattern', null, { timeout: 10000 });
    const asGuest = (id) => guest.evaluate((pid) => { const u = new URL(location.href); return fetch(u.pathname.replace(/\/r\/([^/]+)$/, `/rooms/$1/picture/${pid}`) + u.search).then((r) => r.status); }, id);
    assert.equal(await asGuest(pic.id), 200, 'the logo reaches a guest');
    assert.equal(await asGuest('another-picture'), 403, 'any other picture stays the host\'s');
    await host.click('#backdrop-styles [data-style="colour"]');
    await guest.waitForFunction(() => window.__studio.look.backdrop.kind === 'colour', null, { timeout: 10000 });
    await host.click('#backdrop-kind-picture');
    await host.selectOption('#backdrop-picture', pic.id);
    await guest.waitForFunction((id) => window.__studio.look.backdrop.kind === 'picture' && window.__studio.look.backdrop.value === id, pic.id, { timeout: 10000 });
    await host.click('#backdrop-kind-colour');
    await guest.waitForFunction(() => window.__studio.look.backdrop.kind === 'colour', null, { timeout: 10000 });
    await host.click('#open-backdrop');

    assert.match(await host.$eval('#hp-ad', (e) => e.dataset.tip || e.getAttribute('aria-label')), /No ad/);
    await host.click('#hp-ad', { force: true });
    assert.equal(await host.evaluate(() => window.__studio.overlay || null), null, 'nothing goes over the session');

    await host.click('#tips-toggle');
    assert.equal(await host.evaluate(() => document.body.classList.contains('no-tips')), true);
    await host.click('#tips-toggle');
    assert.equal(await host.evaluate(() => document.body.classList.contains('no-tips')), false);
    await host.click('#dim');
    assert.equal(await host.evaluate(() => document.body.classList.contains('dimmed')), true);
    await host.click('#dim');
    assert.equal(await host.evaluate(() => document.body.classList.contains('dimmed')), false);

    const known = (e) => /^403 \/studio\/rooms\/[^/]+\/picture\//.test(e) || /status of 403/.test(e);
    assert.deepEqual(b.errors.filter((e) => !known(e)), [], 'no errors in any browser');
  } finally {
    await b.close();
  }
});

const secondsOf = (page, bytes) => page.evaluate(async (b64) => {
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return (await new OfflineAudioContext(1, 1, 48000).decodeAudioData(raw.buffer)).duration;
}, bytes.toString('base64'));
const waitFor = async (fn, ms = 30000) => {
  for (let i = 0; i < ms / 100; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
  return fn();
};

test('a guest who leaves mid-take and comes back is one whole file', { skip }, async () => {
  const b = await bench();
  try {
    const host = await hostIn(b);
    const { guest } = await guestIn(b, host, 'Greta');
    await host.click('#record');
    await guest.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    await new Promise((r) => setTimeout(r, 4000));
    await guest.click('#leave');
    await guest.waitForSelector('#preflight:not([hidden])', { timeout: 30000 });
    assert.match(await guest.$eval('#problem', (e) => e.textContent), /Recording saved/);
    await new Promise((r) => setTimeout(r, 2000));
    await guest.click('#ready');
    await guest.waitForFunction(() => window.__studio.recording === true, null, { timeout: 15000 });
    await new Promise((r) => setTimeout(r, 4000));
    await host.click('#stop');
    await host.click('#stop');
    const rec = await waitFor(() => { const r = b.s.studio.store.all()[0]; return r && r.tracks.every((t) => t.mediaId) && r.state !== 'stopped' ? r : null; }, 60000);
    assert.ok(rec, 'every track arrived');
    assert.equal(rec.tracks.length, 2, 'one file for the guest, however often they came');
    const g = rec.tracks.find((t) => t.seat === 'guest');
    const got = kept(b.s, g.mediaId);
    const take = rec.durationMs / 1000;
    const real = await secondsOf(host, got.bytes);
    assert.ok(Math.abs(take - real) < 1, `the guest's file is the take's length (take ${take.toFixed(2)}s, file ${real.toFixed(2)}s)`);
    const known = (e) => /127\.0\.0\.1:9|ERR_CONNECTION_REFUSED|Failed to load resource/.test(e);
    assert.deepEqual(b.errors.filter((e) => !known(e)), [], 'no errors in either browser');
  } finally {
    await b.close();
  }
});

test('a second host tab takes over, and the first steps back', { skip }, async () => {
  const b = await bench();
  try {
    const first = await hostIn(b);
    const second = await b.open(b.s.hostUrl);
    await second.waitForSelector('#start', { timeout: 20000 });
    await first.waitForFunction(() => /Opened in another tab/.test(document.getElementById('problem').textContent), null, { timeout: 10000 });
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});

test('a sound from the soundboard plays into the session and stops when it ends', { skip }, async () => {
  const b = await bench();
  try {
    const sound = await b.s.media.save({ accountId: 'owner', source: wav(1500), name: 'sting.wav', kind: 'audio', role: 'sound' });
    const host = await hostIn(b);
    await host.click('#soundboard');
    await host.click(`.sb-play[data-play="${sound.id}"]`);
    await host.waitForFunction(() => window.__studio.sound && !window.__studio.sound.el.paused, null, { timeout: 10000 });
    await host.waitForFunction(() => !window.__studio.sound, null, { timeout: 30000 });
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});

test('the host lowers a hand, colors one banner, removes one person and blocks another', { skip }, async () => {
  const b = await bench();
  try {
    const host = await hostIn(b);
    const { guest: greta } = await guestIn(b, host, 'Greta');
    const { guest: hal, url: halUrl } = await guestIn(b, host, 'Hal');
    const gid = await peerIdOf(host, 'Greta');
    let hid = await peerIdOf(host, 'Hal');

    const bare = await host.evaluate(() => {
      const row = document.querySelector('#people li:has([data-remove])');
      const btns = [...row.querySelectorAll('.person-tools button.pt-icon')];
      return {
        titled: [...document.querySelectorAll('[title]')].filter((e) => e.tagName !== 'IFRAME').length,
        words: btns.filter((x) => x.textContent.trim() !== '' || !x.querySelector('svg') || !x.dataset.tip || !x.getAttribute('aria-label')).map((x) => x.outerHTML.slice(0, 80)),
        count: btns.length,
      };
    });
    assert.equal(bare.titled, 0, 'no title attribute anywhere in the room');
    assert.deepEqual(bare.words, [], 'each person button is an icon with a tip and a name');
    assert.ok(bare.count >= 8, 'the host sees the whole set');
    await host.screenshot({ path: path.join(__dirname, 'screens', 'studio-people-icons.png') });

    await host.waitForSelector(`${rowOf(gid)} [data-lower]`, { state: 'attached' });
    assert.equal(await host.isVisible(`${rowOf(gid)} [data-lower]`), false, 'no Lower hand while no hand is up');
    await greta.click('#hand');
    await host.waitForSelector(`${rowOf(gid)} [data-lower]:not([hidden])`, { timeout: 10000 });
    await host.click(`${rowOf(gid)} [data-lower]`);
    await greta.waitForFunction(() => window.__studio.hand === false && !document.getElementById('hand').classList.contains('active'), null, { timeout: 10000 });
    await host.waitForFunction((sel) => !document.querySelector(sel).classList.contains('hand'), rowOf(gid), { timeout: 10000 });
    assert.equal(await host.isVisible(`${rowOf(gid)} [data-lower]`), false, 'and the button goes');

    await host.click(`${rowOf(gid)} [data-colour-for]`);
    await host.click(`${rowOf(gid)} .person-colours .swatch[data-colour="#03A8F3"]`);
    await greta.waitForFunction(() => window.__studio.myColour === '#03A8F3', null, { timeout: 10000 });
    await host.waitForFunction((id) => window.__studio.peers.get(id).colour === '#03A8F3', gid, { timeout: 10000 });
    await host.waitForFunction((sel) => document.querySelector(`${sel} .person-colours .swatch.active`).dataset.colour === '#03A8F3', rowOf(gid), { timeout: 10000 });
    const hal0 = await host.evaluate((id) => window.__studio.peers.get(id).colour, hid);
    assert.notEqual(hal0, '#03A8F3', 'nobody else changes');
    await host.screenshot({ path: path.join(__dirname, 'screens', 'studio-host-controls-1300.png'), clip: await host.$eval('#people', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }) });
    await host.click(`${rowOf(gid)} [data-colour-for]`);

    await host.click(`${rowOf(hid)} [data-remove]`);
    await hal.waitForSelector('#preflight:not([hidden])', { timeout: 10000 });
    assert.match(await hal.$eval('#problem', (e) => e.textContent), /Removed by the main host/);
    await host.waitForFunction((id) => !window.__studio.peers.has(id), hid, { timeout: 10000 });
    await hal.click('#ready');
    await host.waitForSelector('#people [data-admit]', { timeout: 10000 });
    await host.click('#people [data-admit]');
    await hal.waitForFunction(() => window.__studio.inRoom === true, null, { timeout: 15000 });
    hid = await peerIdOf(host, 'Hal');

    await host.click(`${rowOf(hid)} [data-block-person]`);
    assert.equal(await host.$eval(`${rowOf(hid)} [data-block-person]`, (e) => e.classList.contains('armed') && /^Press Again/.test(e.dataset.tip) && !!e.querySelector('svg path[d^="M5 12.5"]') && e.textContent.trim() === ''), true, 'the first press arms it: a tick, and the tip says so');
    assert.equal(await host.evaluate((id) => window.__studio.peers.has(id), hid), true, 'one press blocks nobody');
    await host.click(`${rowOf(hid)} [data-block-person]`);
    await hal.waitForFunction(() => /Blocked by the main host/.test(document.getElementById('problem').textContent), null, { timeout: 10000 });
    assert.equal(await hal.isVisible('#preflight'), false, 'nothing to join again from');
    await host.waitForFunction((id) => !window.__studio.peers.has(id), hid, { timeout: 10000 });
    const again = await b.open(halUrl);
    assert.equal(await again.$eval('.studio h2', (e) => e.textContent), 'Access Removed');
    assert.equal(await host.evaluate((id) => window.__studio.peers.has(id), gid), true, 'Greta is still in');
    assert.equal(await greta.evaluate(() => window.__studio.inRoom), true);
    assert.deepEqual(b.errors, [], 'no errors in any browser');
  } finally {
    await b.close();
  }
});

async function recordAndLeave(host) {
  await host.click('#record');
  await host.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
  await host.waitForTimeout(3000);
  await host.click('#stop');
  await host.click('#stop');
  await host.waitForFunction(() => window.__studio.recording === false && !!window.__studio.recordingId, null, { timeout: 10000 });
  await host.click('#leave');
}

test('a host from the dashboard closes the room and the green room offers the recording', { skip }, async () => {
  const b = await bench();
  try {
    const host = await hostIn(b);
    assert.equal(await host.isVisible('#see-recording'), false, 'nothing to see before a take');
    await recordAndLeave(host);
    await host.waitForSelector('#preflight:not([hidden])');
    await host.waitForSelector('#see-recording', { state: 'visible', timeout: 10000 });
    assert.equal(await host.$eval('#see-recording', (a) => a.getAttribute('href')), '/recordings', 'the Recordings page');
    assert.equal(await host.$eval('#see-recording', (a) => a.textContent), 'View Recording');
    const rec = await waitFor(() => { const r = b.s.studio.store.all()[0]; return r && r.closedAt ? r : null; }, 60000);
    assert.ok(rec, 'the room was told it closed, once the files were up');
    assert.ok(['complete', 'mixed'].includes(rec.state), rec.state);
    await host.screenshot({ path: path.join(__dirname, 'screens', 'studio-closed-dashboard-1300.png') });
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});

test('a room a restart shut is opened again by the main host, and a guest gets in', { skip }, async () => {
  const b = await bench();
  try {
    const host = await hostIn(b);
    const room = b.s.studio.signal.room(new URL(b.s.hostUrl).pathname.split('/').pop());
    room.open = false;
    await host.reload();
    await host.waitForSelector('#live:not([hidden])', { timeout: 20000 });
    await host.waitForFunction(() => window.__studio.roomOpen === true);
    assert.equal(room.open, true, 'the server has it open again');
    const { token } = b.s.studio.signal.makeSeat(room, 'Bill', 86400000, { direct: true });
    const guest = await b.open(b.s.hostUrl.replace(/\?t=.*/, `?t=${encodeURIComponent(token)}`));
    await guest.waitForSelector('#ready:not([disabled])', { timeout: 20000 });
    await guest.click('#ready');
    await guest.waitForFunction(() => window.__studio.inRoom === true, null, { timeout: 15000 });
  } finally {
    await b.close();
  }
});

test('somebody in the room on a named link leaves the list of links still to come', { skip }, async () => {
  const b = await bench();
  try {
    const host = await hostIn(b);
    await host.evaluate(() => { if (document.getElementById('pop-guests').hidden) document.getElementById('hp-invite').click(); });
    await host.fill('#seat-name', 'Greta');
    await host.click('#seat-make');
    await host.waitForFunction(() => [...document.querySelectorAll('#seats .s-name')].some((n) => n.textContent === 'Greta'));
    const { guest } = await (async () => {
      const url = await host.evaluate(() => window.__studio.seatUrls[window.__studio.seats.find((x) => x.name === 'Greta').id]);
      const g = await b.open(url);
      await pastAbout(g);
      await g.waitForSelector('#ready:not([disabled])', { timeout: 20000 });
      await g.click('#ready');
      await g.waitForFunction(() => window.__studio.inRoom === true, null, { timeout: 15000 });
      return { guest: g };
    })();
    await host.waitForFunction(() => ![...document.querySelectorAll('#seats .s-name')].some((n) => n.textContent === 'Greta'), null, { timeout: 10000 });
    await guest.close();
    await host.waitForFunction(() => [...document.querySelectorAll('#seats .s-name')].some((n) => n.textContent === 'Greta'), null, { timeout: 15000 });
  } finally {
    await b.close();
  }
});

test('a muted person shows a small muted mark on their picture, and loses it when they speak', { skip }, async () => {
  const b = await bench();
  try {
    const host = await hostIn(b);
    const { guest } = await guestIn(b, host, 'Greta');
    const gid = await guest.evaluate(() => window.__studio.peerId);
    const mark = (on) => host.waitForFunction(([id, want]) => {
      const m = document.querySelector(`[data-tile="${id}"] .tile-muted`);
      return m && m.hidden === !want;
    }, [gid, on], { timeout: 10000 });
    await mark(true);
    await guest.click('#mic-toggle');
    await mark(false);
    await host.click('#people .person:nth-child(2) [data-mute]');
    await mark(true);
    assert.equal(await host.$eval(`#tiles [data-tile="${gid}"] .tile-muted`, (m) => m.getAttribute('aria-label')), 'Muted');
    assert.equal(await host.$eval(`#tiles [data-tile="${gid}"] .tile-muted`, (m) => getComputedStyle(m).visibility), 'visible', 'it shows over the drawn picture');
    await host.mouse.move(5, 5);
    await host.screenshot({ path: path.join(__dirname, 'screens', 'studio-muted-mark-1300.png') });
  } finally {
    await b.close();
  }
});
