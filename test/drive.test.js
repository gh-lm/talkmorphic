'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../studio/serve');
const { portFor, portsFor } = require('./helpers/free-port');
const { kept } = require('./helpers/kept');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch {}

const SCREENS = path.join(__dirname, 'screens');
const EBML = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

test('the green room, the room, the video and the mix - in a real browser with a fake camera and microphone', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-drive-'));
  const s = await start({ dataDir: dir, port: portFor(__filename) });
  const browser = await chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const errors = [];
  const open = async (url) => {
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera'], viewport: { width: 1200, height: 1000 }, colorScheme: 'dark' });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(url);
    return page;
  };
  try {
    fs.mkdirSync(SCREENS, { recursive: true });
    const intro = await s.media.save({ accountId: 'owner', source: fs.readFileSync(path.join(__dirname, 'fixtures', 'intro.webm')), name: 'welcome.webm', kind: 'video', role: 'intro' });
    const host = await open(s.hostUrl);
    await host.waitForFunction(() => {
      const why = document.getElementById('start-why');
      return why && /^Speak to turn on Join Session\.$/.test(why.textContent || '');
    }, null, { timeout: 15000 });
    await host.waitForSelector('#start:not([disabled])', { timeout: 15000 });
    assert.equal(await host.$eval('#start-why', (e) => e.textContent.trim()), '', 'and the reason goes once it is ready');
    assert.equal(await host.$eval('#cam-on', (e) => e.checked), true, 'the camera starts on');
    await host.waitForFunction(() => {
      const v = document.getElementById('self-view');
      return v && !v.hidden && v.videoWidth > 0;
    }, null, { timeout: 15000 });
    await host.$eval('#cam-on', (e) => { e.checked = false; e.dispatchEvent(new Event('change', { bubbles: true })); });
    await host.waitForFunction(() => !window.__studio.camStream, null, { timeout: 10000 });
    await host.$eval('#cam-on', (e) => { e.checked = true; e.dispatchEvent(new Event('change', { bubbles: true })); });
    await host.waitForFunction(() => {
      const v = document.getElementById('self-view');
      return v && !v.hidden && v.videoWidth > 0;
    }, null, { timeout: 15000 });
    await host.screenshot({ path: path.join(SCREENS, 'studio-1-green-room.png'), fullPage: true });

    await host.click('#mirror');
    assert.equal(await host.getAttribute('#mirror', 'aria-pressed'), 'true');
    assert.ok(await host.$eval('#self-view', (v) => v.classList.contains('mirrored')));
    await host.$eval('#zoom', (el) => { el.value = '1.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(await host.$eval('#zoom-said', (e) => e.textContent), '1.5x');
    assert.equal(await host.evaluate(() => window.__studio.zoom), 1.5);

    assert.equal(await host.isVisible('#pop-guests'), false, 'guest links are not on the join screen');
    await host.click('#start');
    await host.waitForSelector('#live:not([hidden])');
    await host.evaluate(() => { if (document.getElementById('pop-guests').hidden) document.getElementById('hp-invite').click(); });
    await host.fill('#seat-name', 'Greta');
    await host.click('#seat-make');
    await host.waitForSelector('#seats li:not(.empty)');
    assert.equal(await host.$eval('#seats li .s-name', (e) => e.textContent), 'Greta');
    const guestUrl = await host.evaluate(() => Object.values(window.__studio.seatUrls)[0]);
    assert.ok(guestUrl && guestUrl.includes('/studio/r/'), 'a copyable link for that seat');

    const guest = await open(s.guestUrl);
    await guest.waitForSelector('#my-name', { timeout: 15000 });
    await guest.fill('#my-name', 'Greta');
    await guest.waitForSelector('#ready:not([disabled])', { timeout: 15000 });
    await guest.$eval('#cam-on', (e) => { e.checked = true; e.dispatchEvent(new Event('change', { bubbles: true })); });
    await guest.waitForFunction(() => {
      const v = document.getElementById('self-view');
      return v && !v.hidden && v.videoWidth > 0;
    }, null, { timeout: 15000 });
    await guest.click('#ready');
    assert.equal(await guest.$eval('#start-note', (e) => e.textContent), 'Waiting for the main host');
    assert.equal(await guest.evaluate(() => window.__studio.admitted), false, 'still outside');

    await host.waitForSelector('#people [data-admit]', { timeout: 10000 });
    await host.screenshot({ path: path.join(SCREENS, 'studio-2-waiting.png'), fullPage: true });
    await host.click('#people [data-admit]');
    await guest.waitForFunction(() => window.__studio.admitted === true, null, { timeout: 10000 });
    await guest.waitForFunction(() => window.__studio.inRoom === true, null, { timeout: 10000 });
    assert.equal(await guest.evaluate(() => window.__studio.micTrack.enabled), false, 'a guest joins with the sound off');
    await guest.click('#mic-toggle');
    assert.equal(await guest.evaluate(() => window.__studio.micTrack.enabled), true);
    await host.waitForFunction(() => [...window.__studio.pcs.values()].some((e) => e.pc.connectionState === 'connected'), null, { timeout: 20000 });
    await host.waitForFunction(() => {
      const v = [...window.__studio.remoteVideo.values()][0];
      return v && v.videoWidth > 0;
    }, null, { timeout: 20000 });

    await guest.click('#leave');
    await guest.waitForSelector('#preflight:not([hidden])');
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(await guest.evaluate(() => window.__studio.inRoom), false, 'still outside after a wait');
    assert.equal(await guest.evaluate(() => !!window.__studio.left), true);
    await guest.waitForFunction(() => {
      const v = document.getElementById('self-view');
      return v && !v.hidden && v.videoWidth > 0 && !v.paused;
    }, null, { timeout: 10000 });
    assert.equal(await guest.$eval('#self-view', (v) => v.parentElement.classList.contains('preview-video-wrap')), true, 'the preview is back in the green room');
    await guest.click('#ready');
    await host.waitForSelector('#people [data-admit]', { timeout: 10000 });
    await host.click('#people [data-admit]');
    await guest.waitForFunction(() => window.__studio.inRoom === true, null, { timeout: 10000 });
    await guest.click('#mic-toggle');
    await host.waitForFunction(() => [...window.__studio.remoteVideo.values()].some((v) => v.videoWidth > 0), null, { timeout: 20000 });

    for (const box of ['banner-swatches', 'title-swatches']) {
      const colours = await host.$$eval(`#${box} .swatch`, (els) => els.map((e) => e.dataset.colour.toLowerCase()));
      assert.ok(colours.length > 1, `${box} drawn`);
      assert.equal(new Set(colours).size, colours.length, `${box}: no color twice`);
    }

    await guest.waitForSelector('#live:not([hidden])');
    assert.equal(await host.$eval('#rec-state', (e) => e.textContent), 'Not recording');
    assert.equal(await guest.$eval('#rec-state', (e) => e.textContent), 'Not recording');
    assert.equal(await host.evaluate(() => window.__studio.recording), false);
    assert.equal(await host.$eval('#stop', (e) => e.hidden), true, 'nothing to stop yet');
    await host.screenshot({ path: path.join(SCREENS, 'studio-3-in-the-room.png'), fullPage: true });
    assert.equal(await host.isVisible('#banner'), false, 'no block until it is switched on');
    await host.click('#open-colours');
    await host.click('label[for="title-on"]');
    await host.selectOption('#title-image', 'logo');
    await host.fill('#title-text', 'The Cheese Podcast');
    await host.waitForFunction(() => { const t = window.__studio.look.title; return t.show === true && t.image === 'logo' && t.text === 'The Cheese Podcast'; }, null, { timeout: 10000 });
    await host.click('#open-colours');
    await host.waitForSelector('#banner:not([hidden])', { timeout: 10000 });
    const box = await host.$eval('#banner', (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await host.mouse.click(box.x, box.y);
    assert.equal(await host.isVisible('#title-menu'), true, 'a click opens the block\'s controls');
    await host.screenshot({ path: path.join(SCREENS, 'studio-3b-block-menu.png') });
    await host.mouse.click(box.x, box.y);
    assert.equal(await host.isVisible('#title-menu'), false, 'a second click closes them');
    const before = await host.evaluate(() => JSON.stringify((window.__studio.look.title || {}).pos || null));
    await host.mouse.move(box.x, box.y);
    await host.mouse.down();
    await host.mouse.move(box.x + 80, box.y + 60, { steps: 6 });
    await host.mouse.up();
    assert.equal(await host.isVisible('#title-menu'), false, 'a drag opens nothing');
    const after = await host.evaluate(() => JSON.stringify((window.__studio.look.title || {}).pos || null));
    assert.notEqual(after, before, 'and it moved the block');
    await host.click('#open-colours');
    await host.click('[data-banners="guests"]');
    await guest.waitForSelector('#my-colour-btn:not([hidden])', { timeout: 10000 });
    await guest.click('#my-colour-btn');
    await guest.click('#my-colour-pop .swatch[data-colour="#03A8F3"]');
    await host.waitForFunction(() => [...window.__studio.peers.values()].some((p) => p.colour === '#03A8F3'), null, { timeout: 10000 });
    assert.equal(await host.isVisible('#media-warning'), false, 'no warning while everything arrives');
    await host.click('[data-banners="each"]');
    await host.waitForFunction(() => {
      const me = window.__studio.myColour;
      return typeof me === 'string' && me.length === 7;
    }, null, { timeout: 5000 });
    await host.click('#soundboard');
    assert.equal(await host.isVisible('#sound-bar'), true, 'the soundboard opens');
    await host.screenshot({ path: path.join(SCREENS, 'studio-3c-soundboard.png') });
    await host.waitForFunction(() => window.__studio.introReady === 1, null, { timeout: 10000 });
    await host.evaluate(() => { window.__fades = []; window.__fadeWatch = setInterval(() => { const o = document.getElementById('intro-overlay'); if (o && !o.hidden) window.__fades.push(Number(o.style.opacity)); }, 25); });
    const pressed = Date.now();
    await host.click('.sb-intro');
    await host.waitForFunction(() => window.__studio.clip && window.__studio.clip.el.currentTime > 0, null, { timeout: 5000, polling: 20 });
    const waited = Date.now() - pressed;
    assert.ok(waited < 1000, `the intro starts at once, not after ${waited}ms`);
    assert.equal(await host.$$eval('#intro-overlay video', (els) => els.length), 1, 'one picture in the overlay');
    const where = await host.$eval('#intro-overlay video', (v) => { const r = v.getBoundingClientRect(); return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, w: innerWidth, h: innerHeight }; });
    assert.ok(Math.abs(where.cx - where.w / 2) < 4 && Math.abs(where.cy - where.h / 2) < 4, `the intro is in the middle, not at ${JSON.stringify(where)}`);
    await host.screenshot({ path: path.join(SCREENS, 'studio-3f-intro.png') });
    const apart = await host.evaluate(() => new Promise((resolve) => setTimeout(() => {
      const st = window.__studio;
      const small = (src) => { const t = document.createElement('canvas'); t.width = 8; t.height = 8; const x = t.getContext('2d'); x.drawImage(src, 0, 0, 8, 8); return x.getImageData(0, 0, 8, 8).data; };
      const a = small(st.mixer.canvas), b = small(st.clip.el);
      let d = 0; for (let i = 0; i < a.length; i += 4) d += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      resolve(d / (64 * 3));
    }, 900)));
    assert.ok(apart < 40, `the recorded picture is the intro while it plays (average difference ${apart.toFixed(1)})`);
    assert.equal(await host.evaluate(() => window.__studio.mixer.titleBox), null, 'no title block over the intro');
    assert.equal(await host.evaluate(() => window.__studio.micTrack.enabled), false, 'the host is muted while it plays');
    await guest.waitForFunction(() => window.__studio.micTrack.enabled === false, null, { timeout: 5000 });
    await host.waitForFunction(() => !window.__studio.clip, null, { timeout: 10000 });
    assert.equal(await host.isVisible('#intro-overlay'), false, 'gone when it ends');
    const fades = await host.evaluate(() => { clearInterval(window.__fadeWatch); return window.__fades; });
    const top = fades.indexOf(Math.max(...fades));
    assert.ok(fades[top] === 1, `it reaches full strength (${fades[top]})`);
    assert.ok(fades.slice(0, top).some((v) => v > 0 && v < 1), `it fades in, not cuts in: ${fades.slice(0, top).join(',')}`);
    assert.ok(fades.slice(top).some((v) => v > 0 && v < 1), `it fades out, not cuts out: ${fades.slice(top).join(',')}`);
    assert.equal(await host.evaluate(() => window.__studio.micTrack.enabled), true, 'the host back on after');
    await guest.waitForFunction(() => window.__studio.micTrack.enabled === true, null, { timeout: 5000 });
    await host.click('#sound-bar-close');
    assert.equal(await host.isVisible('#sound-bar'), false, 'and closes');
    const words = await host.$$eval('.controls .ctl:not([hidden]) .ctl-word', (els) => els.map((e) => e.textContent));
    assert.ok(words.length >= 12 && words.every(Boolean), `a word under every button: ${words.join(', ')}`);
    const tipUp = () => host.waitForFunction(() => {
      const t = document.getElementById('tipBubble');
      return !t.hidden && /title colours/i.test(t.textContent);
    }, null, { timeout: 3000 });
    await host.hover('#open-colours');
    await tipUp();
    await host.waitForTimeout(6000);
    assert.equal(await host.isVisible('#tipBubble'), true, 'still there while the mouse rests on it');
    await host.mouse.move(5, 5);
    await host.waitForSelector('#tipBubble', { state: 'hidden', timeout: 2000 });
    await host.hover('#open-colours');
    await tipUp();
    await host.mouse.move(5, 5);
    await host.click('#hp-sub');
    assert.equal(await host.evaluate(() => window.__studio.overlay.kind), 'subscribe');
    await host.waitForTimeout(400);
    await host.screenshot({ path: path.join(SCREENS, 'studio-3d-subscribe.png') });
    await host.click('#hp-sub');
    assert.equal(await host.evaluate(() => window.__studio.overlay), null, 'and down again');
    await host.click('#hp-yt');
    assert.equal(await host.$('#yt-go'), null, 'nothing to start');
    assert.equal(await host.getAttribute('#pop-yt a.hp-btn', 'href'), '/going-live#youtube');
    assert.equal(await host.evaluate(() => Boolean(window.__studio.youtube)), false, 'nothing started');
    assert.equal(await host.evaluate(() => window.__studio.autoLevel), true, 'on from the start');
    assert.equal(await host.getAttribute('#auto-level', 'aria-pressed'), 'true');
    await host.click('#auto-level');
    assert.equal(await host.evaluate(() => window.__studio.autoLevel), false, 'and off when pressed');
    await host.click('#auto-level');
    if (await host.$eval('#pop-colours', (e) => e.hidden)) await host.click('#open-colours');
    await host.click('#title-swatches .swatch[data-colour="#3D51B4"]');
    await host.waitForFunction(() => (window.__studio.look.title || {}).colour === '#3D51B4');
    await host.click('#record');
    await host.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    await guest.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    assert.equal(await host.$eval('#rec-state', (e) => e.textContent), 'Recording');
    assert.equal(await host.$$eval('#people .person', (els) => els.length), 2);
    await host.waitForFunction(() => {
      const el = document.querySelector('#people .person:nth-child(2) .meter-fill');
      return el && parseFloat(el.style.width) > 0;
    }, null, { timeout: 10000 });
    await guest.waitForFunction(() => {
      const v = document.getElementById('programme');
      return v && !v.hidden && v.videoWidth > 0;
    }, null, { timeout: 20000 });

    await host.waitForTimeout(1500);
    await host.click('#open-marks');
    await host.fill('#mark-label', 'The cheese round');
    await host.click('#mark');
    await host.waitForSelector('#marks li');
    await host.waitForTimeout(1000);
    await host.click('#mark');

    await host.click('#people .person:nth-child(2) [data-spot]');
    await host.waitForFunction(() => window.__studio.look.layout === 'spotlight');
    await guest.waitForFunction(() => window.__studio.look.layout === 'spotlight', null, { timeout: 10000 });
    await host.click('#open-backdrop');
    await host.fill('#backdrop-hex', '#1d3f5e');
    await host.waitForFunction(() => window.__studio.look.backdrop.value === '#1d3f5e');
    await host.screenshot({ path: path.join(SCREENS, 'studio-backdrop-reset.png'), clip: await host.$eval('#pop-backdrop', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }) });
    await host.click('#backdrop-reset');
    await host.waitForFunction(() => window.__studio.look.backdrop.value !== '#1d3f5e');
    assert.equal(await host.$eval('#backdrop-hex', (e) => e.value), await host.evaluate(() => window.__studio.look.backdrop.value));
    await host.fill('#backdrop-hex', '#1d3f5e');
    await host.waitForFunction(() => window.__studio.look.backdrop.value === '#1d3f5e');

    await host.click('#people .person:nth-child(2) [data-cue]');
    await guest.waitForSelector('#cue:not([hidden])');
    await host.click('#people .person:nth-child(2) [data-mute]');
    await guest.waitForFunction(() => window.__studio.micTrack.enabled === false);
    await host.click('#people .person:nth-child(2) [data-mute]');
    await guest.waitForFunction(() => window.__studio.micTrack.enabled === true);
    await guest.waitForFunction(() => window.__studio.noise !== null, null, { timeout: 15000 });
    assert.equal(await host.$eval('#people .person:nth-child(2) [data-noise]', (b) => b.classList.contains('on')), false);
    assert.equal(await guest.$eval('#problem', (p) => p.hidden), true, 'no complaint from the guest\'s browser');
    await host.waitForFunction(() => {
      const el = document.querySelector('#people .person:nth-child(2) .meter-fill');
      return el && parseFloat(el.style.width) > 0;
    }, null, { timeout: 10000 });
    await host.click('#people .person:nth-child(2) [data-noise]');
    await host.waitForFunction(() => document.querySelector('#people .person:nth-child(2) [data-noise]').classList.contains('on'));
    await host.click('#people .person:nth-child(2) [data-noise]');
    await host.waitForFunction(() => !document.querySelector('#people .person:nth-child(2) [data-noise]').classList.contains('on'));
    assert.equal(await guest.$eval('#share', (e) => e.disabled), true);
    await host.click('#people .person:nth-child(2) [data-sharer]');
    await guest.waitForFunction(() => document.getElementById('share').disabled === false, null, { timeout: 10000 });
    await guest.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const c = document.createElement('canvas');
        c.width = 1280; c.height = 720;
        const g = c.getContext('2d');
        setInterval(() => { g.fillStyle = '#2a6f97'; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#fafafa'; g.font = '64px sans-serif'; g.fillText('A shared screen ' + Date.now() % 1000, 80, 360); }, 100);
        return c.captureStream(10);
      };
    });
    await guest.click('#share');
    await host.waitForFunction(() => { const v = document.querySelector('#tiles [data-share] video'); return v && v.videoWidth > 0; }, null, { timeout: 15000 });
    await host.waitForTimeout(1500);
    assert.equal(await host.evaluate(() => [...window.__studio.peers.values()].every((p) => p.cam === true)), true, 'the sharer\'s camera still shows under their screen');
    const shareLayout = await host.evaluate(() => {
      const r = (e) => e.getBoundingClientRect();
      const shot = r(document.querySelector('#tiles [data-share]'));
      const faces = [...document.querySelectorAll('#tiles [data-tile]')].map(r);
      return { shot: { top: shot.top, bottom: shot.bottom, w: shot.width }, faces: faces.map((f) => ({ top: f.top, w: f.width })) };
    });
    assert.equal(shareLayout.faces.length, 2, 'both people stay in the picture while one shares');
    for (const f of shareLayout.faces) {
      assert.ok(f.top >= shareLayout.shot.bottom - 1, 'every face sits under the screen');
      assert.ok(f.w < shareLayout.shot.w / 3, 'and is a small tile, as in the spotlight');
    }
    await host.screenshot({ path: path.join(SCREENS, 'studio-3c-screen-share.png'), fullPage: true });
    await guest.click('#share');
    await host.waitForFunction(() => !document.querySelector('#tiles [data-share]'), null, { timeout: 10000 });
    await guest.click('#cam-toggle');
    await host.waitForFunction(() => [...window.__studio.peers.values()].some((p) => p.cam === false), null, { timeout: 10000 });
    await guest.click('#cam-toggle');
    await host.waitForFunction(() => [...window.__studio.peers.values()].some((p) => p.cam === true), null, { timeout: 10000 });

    await host.waitForTimeout(1200);
    await host.screenshot({ path: path.join(SCREENS, 'studio-3-recording.png'), fullPage: true });
    await guest.screenshot({ path: path.join(SCREENS, 'studio-4-guest.png'), fullPage: true });

    const painted = await host.evaluate(() => {
      const c = window.__studio.mixer.canvas;
      const x = c.getContext('2d');
      const px = x.getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 0; i < px.length; i += 4 * 97) if (px[i] + px[i + 1] + px[i + 2] > 90) lit++;
      return { w: c.width, h: c.height, lit, people: window.__studio.peers.size + 1 };
    });
    assert.equal(painted.w, 1280);
    assert.equal(painted.h, 720);
    assert.ok(painted.lit > 100, `the session is drawn, not black (${painted.lit} lit samples)`);

    await host.click('#stop');
    assert.equal(await host.$eval('#stop > span', (e) => e.textContent), 'Press Again', 'the armed button says so itself');
    assert.equal(await host.$eval('#stop', (e) => e.classList.contains('armed')), true);
    await host.click('#stop');
    await host.waitForSelector('#take-files:not([hidden])');
    await guest.waitForSelector('#take-files:not([hidden])');
    assert.equal(await host.isVisible('#live'), true, 'the host is still in the room');
    assert.equal(await guest.isVisible('#live'), true, 'the guest is still in the room');
    assert.equal(await host.$eval('#record', (e) => !e.hidden && !e.disabled), true, 'Record is ready for another take');
    await host.waitForFunction(() => [...document.querySelectorAll('#uploads .u-state')].filter((e) => e.textContent === 'Uploaded').length === 4, null, { timeout: 30000 });
    if (await host.$eval('#pop-marks', (e) => e.hidden)) await host.click('#open-marks');
    await host.fill('#marks li:nth-child(2) input', 'Wrapping up');
    for (let i = 0; i < 100 && (s.studio.store.all()[0].chapters[2] || {}).title !== 'Wrapping up'; i++) await new Promise((r) => setTimeout(r, 50));
    await host.screenshot({ path: path.join(SCREENS, 'studio-5-after-stop.png'), fullPage: true });

    const rec = s.studio.store.all()[0];
    assert.equal(rec.tracks.length, 2);
    assert.ok(['complete', 'mixed'].includes(rec.state), rec.state);
    for (const t of rec.tracks) {
      assert.ok(t.mediaId, `${t.seat} track uploaded`);
      assert.ok(t.bytes > 1000, `${t.seat} track has audio in it (${t.bytes} bytes)`);
      const got = kept(s, t.mediaId);
      assert.equal(got.bytes.subarray(0, 4).toString('latin1'), 'OggS', `${t.seat} track is an Ogg Opus file`);
      assert.equal(t.offsetMs, 0, `${t.seat} track starts at the start of the take`);
    }
    assert.ok(rec.video, 'a video was kept');
    assert.ok(rec.video.bytes > 20000, `the video has pictures in it (${rec.video.bytes} bytes)`);
    const vid = kept(s, rec.video.mediaId);
    const isMp4 = vid.bytes.subarray(4, 8).toString('latin1') === 'ftyp';
    assert.ok(isMp4 || vid.bytes.subarray(0, 4).equals(EBML), 'the video is an MP4 or a WebM file');
    assert.equal(vid.record.kind, 'video', 'it lands in Media as a video');
    assert.equal(rec.look.layout, 'spotlight');
    assert.equal(rec.look.backdrop.value, '#1d3f5e');

    assert.equal(rec.chapters.length, 3);
    assert.equal(rec.chapters[1].title, 'The cheese round');
    assert.equal(rec.chapters[2].title, 'Wrapping up');
    assert.ok(rec.chapters[1].startTime >= 1 && rec.chapters[1].startTime < 10, `chapter at ${rec.chapters[1].startTime}s`);
    assert.ok(rec.chapters[2].startTime > rec.chapters[1].startTime);

    let mixed;
    for (let i = 0; i < 300; i++) {
      mixed = s.studio.store.all()[0];
      if (mixed.state === 'mixed') break;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    assert.equal(mixed.state, 'mixed');
    assert.ok(mixed.mix.bytes > 1000, `mix has audio (${mixed.mix.bytes} bytes)`);
    const mixFile = kept(s, mixed.mix.mediaId);
    assert.ok(mixFile.bytes.subarray(0, 4).equals(EBML), 'the mix is a WebM file');
    assert.equal(mixed.chapters.length, 3);

    await host.click('#record');
    await host.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    await host.waitForSelector('#take-files', { state: 'hidden' });
    await host.waitForTimeout(2500);
    await host.click('#stop');
    await host.click('#stop');
    await host.waitForFunction(() => [...document.querySelectorAll('#uploads .u-state')].filter((e) => e.textContent === 'Uploaded').length === 4, null, { timeout: 30000 });
    let takes;
    for (let i = 0; i < 300; i++) {
      takes = s.studio.store.all();
      if (takes.length === 2 && takes.every((r) => r.state === 'mixed' && r.tracks.every((t) => t.mediaId))) break;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    assert.equal(takes.length, 2, 'two takes, two recordings');
    const second = takes.find((r) => r.id !== mixed.id);
    assert.equal(second.state, 'mixed');
    assert.notEqual(second.mix.mediaId, mixed.mix.mediaId);
    for (const t of second.tracks) assert.ok(t.mediaId && !mixed.tracks.some((x) => x.mediaId === t.mediaId), `${t.seat} has its own file in the second take`);
    assert.equal(s.studio.store.get(mixed.id).mix.mediaId, mixed.mix.mediaId, 'the first take kept its mix');

    assert.ok((await guest.$$eval('#uploads .u-state', (els) => els.map((e) => e.textContent))).includes('Uploaded'));
    assert.deepEqual(errors, [], 'no errors in either browser');
  } finally {
    await browser.close();
    await s.close();
  }
});

test('a withdrawn link stops working, and blocking stops every one of them', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-links-'));
  const s = await start({ dataDir: dir, port: portsFor(__filename, 2)[1] });
  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const open = async (url) => {
    const ctx = await browser.newContext({ permissions: ['microphone', 'camera'], viewport: { width: 1200, height: 900 }, colorScheme: 'dark' });
    const page = await ctx.newPage();
    await page.goto(url);
    return page;
  };
  try {
    const host = await open(s.hostUrl);
    await host.waitForSelector('#start:not([disabled])', { timeout: 15000 });
    await host.click('#start');
    await host.waitForSelector('#live:not([hidden])');
    const linkFor = async (name) => {
      const before = await host.$$eval('#seats li:not(.empty)', (els) => els.length);
      await host.evaluate(() => { if (document.getElementById('pop-guests').hidden) document.getElementById('hp-invite').click(); });
      await host.fill('#seat-name', name);
      await host.click('#seat-make');
      await host.waitForFunction((n) => document.querySelectorAll('#seats li:not(.empty)').length > n, before);
      return host.evaluate((n) => {
        const rows = [...document.querySelectorAll('#seats li:not(.empty)')];
        const i = rows.findIndex((r) => r.querySelector('.s-name').textContent === n);
        const ids = Object.keys(window.__studio.seatUrls);
        return window.__studio.seatUrls[ids[i]];
      }, name);
    };
    const one = await linkFor('Greta');
    const two = await linkFor('Sam');

    await host.click('#seats li:nth-child(1) [data-drop]');
    await host.waitForSelector('#seats li:nth-child(1).gone');
    const gone = await open(one);
    await gone.waitForSelector('.studio h2');
    assert.match(await gone.$eval('.studio h2', (e) => e.textContent), /Link Expired/);

    const still = await open(two);
    await still.waitForFunction(() => window.__studio && window.__studio.peerId, null, { timeout: 15000 });
    await host.evaluate(() => { if (document.getElementById('pop-guests').hidden) document.getElementById('hp-invite').click(); });
    await host.click('#block');
    assert.match(await host.$eval('#block-note', (e) => e.textContent), /Press Again/);
    await host.evaluate(() => { if (document.getElementById('pop-guests').hidden) document.getElementById('hp-invite').click(); });
    await host.click('#block');
    await still.waitForFunction(() => {
      const p = document.getElementById('problem');
      return p && !p.hidden && /blocked/.test(p.textContent);
    }, null, { timeout: 10000 });
    await host.waitForSelector('#seats li:nth-child(2).gone');
    const after = await open(two);
    assert.match(await after.$eval('.studio h2', (e) => e.textContent), /Link Expired/);
  } finally {
    await browser.close();
    await s.close();
  }
});

test('quick record: one press to start, a note and a chapter, and the wrap', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-quick-'));
  const s = await start({ dataDir: dir, port: 0 });
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1200, height: 900 }, colorScheme: 'dark' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${s.hostUrl}&quick=1`);
    assert.equal(await page.$eval('#preflight-h', (e) => e.textContent), 'Quick Record');
    await page.waitForSelector('#start:not([disabled])', { timeout: 15000 });
    await page.click('#start');
    await page.waitForFunction(() => window.__studio.recording === true, null, { timeout: 10000 });
    assert.equal(await page.isVisible('#stage'), false, 'no picture: just the recorder');
    await page.waitForTimeout(1200);
    await page.fill('#mark-label', 'Somebody coughed');
    await page.click('#note');
    await page.waitForTimeout(800);
    await page.click('#mark');
    await page.waitForFunction(() => document.querySelectorAll('#marks li').length === 2);
    assert.equal(await page.$$eval('#marks li.note', (els) => els.length), 1, 'the note is a note');
    await page.screenshot({ path: path.join(SCREENS, 'studio-quick-record.png') });
    await page.click('#stop');
    await page.click('#stop');
    await page.waitForSelector('#take-files:not([hidden])', { timeout: 15000 });
    const rec = await (async () => {
      for (let i = 0; i < 50; i += 1) {
        const all = s.store.all('recordings');
        if (all.length && (all[0].markers || []).length === 2) return all[0];
        await page.waitForTimeout(100);
      }
      return s.store.all('recordings')[0];
    })();
    const notes = (rec.markers || []).filter((m) => m.kind === 'note');
    assert.equal(notes.length, 1);
    assert.equal(notes[0].label, 'Somebody coughed');
    assert.equal((rec.chapters || []).some((c) => /coughed/.test(c.title || '')), false, 'a note is never a chapter');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a reload in the middle of a session brings the camera back', { skip: !chromium && 'playwright not on NODE_PATH' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-reload-'));
  const s = await start({ dataDir: dir, port: portsFor(__filename, 3)[2] });
  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const ctx = await browser.newContext({ permissions: ['microphone', 'camera'], viewport: { width: 1200, height: 900 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  const picture = () => page.waitForFunction(() => {
    const v = document.getElementById('self-view');
    return v && !v.hidden && v.videoWidth > 0;
  }, null, { timeout: 20000 });
  require('../lib/session').save(s.store, { accent: '#1E3A8A' });
  try {
    await page.goto(s.hostUrl);
    await page.waitForSelector('#start:not([disabled])', { timeout: 20000 });
    await picture();
    const join = await page.evaluate(() => { const c = getComputedStyle(document.getElementById('start')); return [c.backgroundColor, c.color]; });
    assert.deepEqual(join, ['rgb(30, 58, 138)', 'rgb(255, 255, 255)'], 'Join wears the session color with light words');
    await page.click('#start');
    await page.waitForSelector('#live:not([hidden])');
    await picture();

    await page.reload();
    await page.waitForSelector('#live:not([hidden])', { timeout: 20000 });
    await picture();
    assert.equal(await page.evaluate(() => window.__studio.camOn), true, 'the camera is on after a reload');
    assert.equal(await page.evaluate(() => Boolean(window.__studio.camStream)), true, 'and it is a real stream, not just the flag');

    await page.click('#cam-toggle');
    await page.waitForFunction(() => !window.__studio.camStream, null, { timeout: 10000 });
    await page.reload();
    await page.waitForSelector('#live:not([hidden])', { timeout: 20000 });
    await page.waitForFunction(() => window.__studio.micTrack, null, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__studio.camOn), false, 'a camera turned off stays off over a reload');
    assert.equal(await page.evaluate(() => Boolean(window.__studio.camStream)), false, 'and nothing opened one');

    await page.click('#cam-toggle');
    await page.waitForFunction(() => window.__studio.camStream, null, { timeout: 10000 });
    await page.close();
    const fresh = await ctx.newPage();
    await fresh.goto(s.hostUrl);
    await fresh.waitForSelector('#start:not([disabled])', { timeout: 20000 });
    await fresh.waitForTimeout(3000);
    assert.equal(await fresh.evaluate(() => window.__studio.inRoom), false, 'a fresh open waits in the green room');
    assert.equal(await fresh.evaluate(() => { const v = document.getElementById('self-view'); return !document.getElementById('preflight').hidden && v && !v.hidden && v.videoWidth > 0; }), true, 'with the picture still showing');
    await fresh.click('#start');
    await fresh.waitForSelector('#live:not([hidden])', { timeout: 20000 });
  } finally {
    await ctx.close().catch(() => {});
    await browser.close();
    await s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
