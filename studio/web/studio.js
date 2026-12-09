'use strict';
(() => {
  const TITLE_COLOUR = '#1E2028';
  const PALETTE = [TITLE_COLOUR, '#F34236', '#FE9700', '#FFEA3A', '#4BAE4F', '#019587', '#03A8F3', '#3D51B4', '#9B26AE', '#E8207E', '#795649', '#607C8B'];
  const cfg = JSON.parse(document.getElementById('studio-config').textContent);
  const STEADY = window.TalkmorphicSteady;
  const $ = (id) => document.getElementById(id);
  const isHost = cfg.seat === 'host';
  const isProducer = cfg.seat === 'producer';
  const canDirect = isHost || isProducer;
  const demoIds = new Set((cfg.demo || []).map((d) => d.id));

  const state = {
    ws: null, peerId: null, name: cfg.name || (() => { try { return localStorage.getItem(`talkmorphic.studio.name.${cfg.code}`) || ''; } catch { return ''; } })(),
    peers: new Map(),
    previews: new Map(),
    controls: {},
    noise: null,
    look: cfg.look,
    share: { allowed: {}, sharing: null },
    seats: cfg.seats || [],
    clockOffset: 0,
    recording: false, startedAt: null, recordingId: null,
    admitted: !(cfg.seat === 'guest'),
    autoLevel: true,
    markers: [],
    micStream: null, micTrack: null, ctx: null, micSource: null, micGain: null, micAnalyser: null,
    camStream: null, camTrack: null, camOn: true,
    screenStream: null, screenTrack: null,
    earsDest: null,
    recorder: null, chunks: [], recorderStartedServerT: null,
    mixRecorder: null, mixChunks: [], mixDest: null,
    takeDest: null, delivery: null, shortWarned: false, shortSeconds: 0,
    awake: null, graphClock: null,
    short: null,
    shorts: new Map(),
    videoRecorder: null, videoChunks: [], videoBlob: null, videoUpload: null, wantVideo: !cfg.quick && !(cfg.look && cfg.look.video === false),
    inRoom: false, roomOpen: false, livePanelHome: null, micMuted: false, hand: false,
    sound: null, clip: null,
    mirrored: false, zoom: 1,
    tagline: '', myColour: '', banners: { mode: 'one', colour: '' },
    mixer: null, selfVideo: null, remoteVideo: new Map(), screenVideo: null,
    pcs: new Map(),
    demo: new Map(),
    uploads: new Map(),
    myUpload: null,
    use: 'audio',
    stopArmedUntil: 0, blockArmedUntil: 0, endArmedUntil: 0,
    headphones: false,
  };
  const upHeader = () => (state.upKey ? { 'x-studio-up-key': state.upKey } : {});

  const serverNow = () => Date.now() + state.clockOffset;
  const takeT = () => (state.startedAt ? Math.max(0, serverNow() - state.startedAt) : 0);
  const fmt = (ms) => {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    const mm = String(m).padStart(2, '0'), ss = String(x).padStart(2, '0');
    return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  };
  const problem = (text) => { const p = $('problem'); p.textContent = text || ''; p.hidden = !text; };
  const setStatus = (t) => { $('status-word').textContent = t; };
  const flash = (btn) => { if (!btn) return; btn.classList.add('is-on'); setTimeout(() => btn.classList.remove('is-on'), 1500); };

  function connect(back) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}${cfg.basePath}/ws?code=${encodeURIComponent(cfg.code)}&t=${encodeURIComponent(cfg.token)}${back ? '&back=1' : ''}`);
    state.ws = ws;
    let beat = null;
    const stopBeat = () => { if (beat) { clearInterval(beat); beat = null; } };
    ws.onopen = () => {
      state.retryMs = 0;
      problem(''); sync(); if (state.name) send({ type: 'name', name: state.name });
      if (state.camStream) send({ type: 'cam', on: true });
      stopBeat();
      beat = setInterval(() => {
        if (ws.readyState !== 1) return stopBeat();
        ws.send(JSON.stringify({ type: 'ping', sent: Date.now(), beat: true }));
      }, 25000);
    };
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } onMessage(m); };
    ws.onclose = (e) => {
      stopBeat();
      if (e.code === 4001) { problem(tmSay('Opened in another tab.')); return; }
      if (e.code === 4002) { problem(tmSay('Room full. Limit {n} guests.', { n: Number(cfg.voices) || 10 })); return; }
      if (e.code === 4003) { problem(tmSay('Link withdrawn. Ask the main host for a new one.')); return; }
      if (e.code === 4004) { problem(tmSay('Session blocked. Ask the main host for a new link.')); return; }
      if (e.code === 4005) { problem(tmSay('Entry refused.')); return; }
      if (e.code === 4008) { stepBack(); return; }
      if (e.code === 4006) {
        const words = tmSay('Removed by the main host. Your link still works.');
        if (state.recording && !isProducer && state.recorder) { state.leaveWords = words; state.leavingAfterUpload = true; stopTake(); return; }
        leaveRoom(words);
        return;
      }
      if (e.code === 4007) { shutOut(tmSay('Blocked'), tmSay('Blocked by the main host.')); return; }
      if (e.code === 4009) {
        if (isHost && !cfg.coHost && cfg.roomsPath) { location.href = cfg.roomsPath; return; }
        shutOut(tmSay('Room Ended'), tmSay('Try again at session time.'));
        return;
      }
      if (e.code === 1001) return;
      if (state.left) { setStatus(tmSay('Left')); return; }
      setStatus(tmSay('Reconnecting'));
      state.retryMs = Math.min(30000, (state.retryMs || 750) * 2);
      setTimeout(() => connect(state.admitted), state.retryMs);
    };
  }
  const send = (m) => { if (demoLocal(m)) return; if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(m)); };
  function sync() {
    let best = Infinity;
    const once = () => {
      const sent = Date.now();
      const h = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.type !== 'pong' || m.sent !== sent) return;
        state.ws.removeEventListener('message', h);
        const rtt = Date.now() - sent;
        if (rtt < best) { best = rtt; state.clockOffset = m.now + rtt / 2 - Date.now(); }
      };
      state.ws.addEventListener('message', h);
      send({ type: 'ping', sent });
    };
    once(); setTimeout(once, 300); setTimeout(once, 600);
  }

  function onWelcome(m) {
    state.peerId = m.peerId;
    if (m.groupLink) state.openUrl = new URL(`${cfg.basePath}/j/${cfg.code}?t=${m.groupLink}`, location.href).href;
    if (m.seatLinks) {
      state.seatUrls = state.seatUrls || {};
      for (const [id, t] of Object.entries(m.seatLinks)) state.seatUrls[id] = new URL(`${cfg.basePath}/r/${cfg.code}?t=${t}`, location.href).href;
    }
    state.upKey = m.upKey || '';
    state.peers.clear();
    for (const p of m.room.peers) if (p.id !== m.peerId) state.peers.set(p.id, p);
    state.controls = m.room.controls || {};
    state.markers = m.room.markers || [];
    state.iceServers = m.iceServers || [];
    state.openLink = m.room.openLink || null;
    state.recordingId = m.room.recordingId || null;
    state.look = m.room.look || state.look;
    state.share = m.room.share || state.share;
    state.banners = m.room.banners || state.banners;
    state.chatShown = m.room.chatShown || null;
    chatCountdown(m.room.chatLeft);
    const me = (m.room.peers || []).find((p) => p.id === m.peerId);
    if (me) { state.tagline = me.tagline || state.tagline; state.myColour = me.colour || ''; state.moderator = !!me.moderator; state.screener = !!me.screener; state.coHost = !!me.coHost; }
    renderChatShown();
    applyModeration();
    if (me && me.admitted) state.admitted = true;
    if (me && cfg.seat === 'producer' && !me.admitted) state.admitted = false;
    state.seats = m.room.seats || [];
    if (isHost && m.tookBack) for (const id of [...state.pcs.keys()]) closePc(id);
    if (isHost) for (const p of state.peers.values()) if (p.admitted) offerTo(p.id);
    addDemoPeople();
    renderSeats();
    renderOpenLink();
    renderLook();
    renderPeople();
    resumeAfterWelcome(m);
  }

  function resumeAfterWelcome(m) {
    state.roomOpen = !!m.room.open;
    if (state.micMuted) send({ type: 'mic', off: true });
    if (isHost && !state.roomOpen && (state.enteredOnce || wasInRoom())) { send({ type: 'open' }); state.roomOpen = true; }
    const sameTake = m.room.recording && m.room.startedAt === state.startedAt;
    if (isHost && m.tookBack && state.recording && sameTake) afterHandBack(m.tookBack.lostAt);
    if (!isHost && m.room.recording && m.room.handover && !m.room.peers.some((p) => p.seat === 'host')) stageNote(tmSay('{name} is recording.', { name: m.room.handover.name || tmSay('The co-host') }));
    else stageNote('');
    if (state.recording && !sameTake && m.room.recordingId) {
      stopTake(m.room.recordingId, m.room.stoppedAt);
      state.pendingTakeAt = null;
    }
    if (m.room.recording && !state.recording && !state.admitted) state.pendingTakeAt = m.room.startedAt;
    if (isHost && !m.room.recording && !state.recording) sendUnsent();
    if (m.room.recording && !state.recording && state.admitted) startTake(m.room.startedAt);
    else if (state.roomOpen && state.admitted && (state.enteredOnce || wasInRoom())) enterRoom();
    setStatus(state.recording ? tmSay('Recording') : state.inRoom ? tmSay('In the room') : tmSay('Ready'));
    if (state.afterWelcome) { const then = state.afterWelcome; state.afterWelcome = null; then(); }
  }

  function onPeer(m) {
    state.peers.set(m.peer.id, m.peer);
    if (m.peer.seat === 'host') stageNote('');
    if (isHost && m.peer.admitted) offerTo(m.peer.id);
    renderPeople();
  }

  function onPeerUpdate(m) {
    if (m.peer.id === state.peerId) {
      state.myColour = m.peer.colour || '';
      state.screener = !!m.peer.screener;
      renderChatShown();
      if (!m.peer.hand && state.hand) { state.hand = false; if ($('hand')) $('hand').classList.remove('active'); }
      renderBanners();
      if (state.inRoom) renderTiles();
      return;
    }
    const was = state.peers.get(m.peer.id);
    state.peers.set(m.peer.id, m.peer);
    if (isHost && m.peer.admitted && (!was || !was.admitted)) offerTo(m.peer.id);
    renderPeople();
  }

  function onPreview(m) {
    state.previews.set(m.id, m.image);
    for (const img of document.querySelectorAll(`img[data-preview="${m.id}"]`)) { img.src = m.image; img.hidden = false; }
  }

  function onPeerLeft(m) {
    state.peers.delete(m.id);
    state.previews.delete(m.id);
    closePc(m.id);
    renderPeople();
  }

  function onAdmitted() {
    state.admitted = true;
    setStatus(state.recording ? tmSay('Recording') : tmSay('In the room'));
    $('start-note').textContent = tmSay('Waiting for the main host to record.');
    if (state.pendingTakeAt && !state.recording) startTake(state.pendingTakeAt);
    else if (state.roomOpen) enterRoom();
  }

  function onRoomOpen() {
    state.roomOpen = true;
    if (state.admitted) enterRoom();
  }

  function onShare(m) {
    state.share = m.share;
    renderShare();
    renderPeople();
    renderTiles();
  }

  function onHostAway(m) {
    stageNote(m.coHost
      ? (m.coHost === state.name && state.coHost
        ? tmSay('Main host disconnected. You record in {n} seconds if they do not return.', { n: Math.round((m.waitMs || 0) / 1000) })
        : tmSay('Main host disconnected. {name} records in {n} seconds if they do not return.', { name: m.coHost, n: Math.round((m.waitMs || 0) / 1000) }))
      : tmSay('Main host disconnected. Your recording continues.'));
  }

  function onControl(m) {
    state.controls[m.peer] = { muted: m.muted, level: m.level, noise: m.noise !== false };
    applyControl(m.peer);
    renderPeople();
    renderMuteAll();
  }

  function onUploaded(m) {
    state.uploads.set(m.peer, m.mediaId ? 'done' : 'none');
    renderUploads();
  }

  function onShort(m) {
    if (Number.isFinite(m.seconds) && m.seconds > 0) state.shorts.set(m.peer, Math.round(m.seconds));
    renderUploads();
  }

  const MESSAGE_HANDLERS = Object.assign(Object.create(null), {
    welcome: onWelcome,
    peer: onPeer,
    'peer-update': onPeerUpdate,
    preview: onPreview,
    'peer-left': onPeerLeft,
    admitted: onAdmitted,
    signal: (m) => onSignal(m.from, m.data),
    open: onRoomOpen,
    record: (m) => { if (state.admitted) startTake(m.at); else state.pendingTakeAt = m.at; },
    stop: (m) => { state.pendingTakeAt = null; stageNote(''); stopTake(m.recordingId); },
    marks: (m) => { state.markers = m.markers; renderMarks(); renderRecord(); },
    seats: (m) => { state.seats = m.seats; renderSeats(); },
    'seat-made': onSeatMade,
    'open-link-made': onOpenLinkMade,
    'open-link': (m) => { state.openLink = m.openLink; renderOpenLink(); },
    blocked: () => renderSeats(),
    look: (m) => { const demoTalk = state.demo.has(state.look.speaker) && !m.look.speaker; state.look = demoTalk ? { ...m.look, speaker: state.look.speaker } : m.look; renderLook(); },
    banners: (m) => { state.banners = m.banners; renderBanners(); },
    share: onShare,
    'share-stop': () => { stopShare(); renderTiles(); },
    moderation: (m) => { state.moderator = !!m.on; applyModeration(); },
    'chat-screen': (m) => { state.chatShown = m.line || null; chatCountdown(m.left); renderChatShown(); },
    'co-host': (m) => {
      state.coHost = !!m.on;
      showCue(m.on ? tmSay('You are co-host. You record if the main host disconnects.') : tmSay('You are no longer co-host.'));
    },
    'host-away': onHostAway,
    'handing-over': (m) => stageNote(tmSay('{name} is recording.', { name: m.name || tmSay('The co-host') })),
    'host-back': () => stageNote(''),
    'take-over': (m) => takeOver(m.token),
    control: onControl,
    cue: (m) => showCue(tmSay('{name}: you are up next', { name: m.from })),
    uploaded: onUploaded,
    short: onShort,
    error: (m) => problem(tmSay(m.reason)),
  });

  function onMessage(m) {
    const handler = MESSAGE_HANDLERS[m.type];
    if (handler) handler(m);
  }

  function makeContext() {
    if (state.ctx) return state.ctx;
    state.ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
    state.micGain = state.ctx.createGain();
    state.micAnalyser = state.ctx.createAnalyser();
    state.micAnalyser.fftSize = 512;
    state.micGain.connect(state.micAnalyser);
    state.extras = state.ctx.createGain();
    state.earsDest = state.ctx.createMediaStreamDestination();
    const ears = document.createElement('audio');
    ears.id = 'ears';
    ears.autoplay = true;
    ears.srcObject = state.earsDest.stream;
    ears.setAttribute('aria-hidden', 'true');
    ears.style.display = 'none';
    document.body.appendChild(ears);
    ears.play().catch(() => {});
    state.earsEl = ears;
    state.takeDest = STEADY.steadyDestination(state.ctx, null);
    state.awake = STEADY.keepRunning(state.ctx);
    state.graphClock = STEADY.graphClock(state.ctx);
    if (isHost || isProducer) {
      state.mix = STEADY.steadyDestination(state.ctx, isHost ? state.micGain : null);
      state.mixDest = state.mix.dest;
      if (isHost && state.extras) { state.mix.add(state.extras); state.extras.connect(state.earsDest); }
      if (isHost) routeLevels();
    }
    return state.ctx;
  }

  const CAM_KEY = `talkmorphic.studio.cam.${cfg.code}`;
  const camWish = (want) => {
    if (want === undefined) { try { return localStorage.getItem(CAM_KEY) !== 'off'; } catch { return true; } }
    try { localStorage.setItem(CAM_KEY, want ? 'on' : 'off'); } catch { }
    return want;
  };

  const savedDev = (kind) => { try { return localStorage.getItem(`talkmorphic.studio.dev.${kind}`) || ''; } catch { return ''; } };
  const saveDev = (kind, id) => { try { if (id) localStorage.setItem(`talkmorphic.studio.dev.${kind}`, id); } catch { } };
  const said = (id, text) => { const p = $(id); if (p) { p.textContent = text || ''; p.hidden = !text; } };
  const camWhy = (name) => name === 'NotAllowedError' ? tmSay('Camera blocked. Allow it in the address bar.')
    : name === 'NotReadableError' ? tmSay('Camera in use by another app.')
      : name === 'OverconstrainedError' || name === 'NotFoundError' ? tmSay('Camera not found. Choose another.') : tmSay('Camera unavailable. Choose another.');
  const micWhy = (name) => name === 'NotAllowedError' ? tmSay('Microphone blocked. Allow it in the address bar.')
    : name === 'NotReadableError' ? tmSay('Microphone in use by another app.')
      : name === 'OverconstrainedError' || name === 'NotFoundError' ? tmSay('Microphone not found. Choose another.') : tmSay('Microphone unavailable. Choose another.');
  const camSwitch = (on) => { const c = $('cam-on'); if (c) { c.checked = !!on; c.setAttribute('aria-checked', on ? 'true' : 'false'); } };
  const trackLive = (t) => !!t && t.readyState === 'live';

  function watchMicSound() {
    clearInterval(state.silentTimer);
    said('mic-silent', '');
    const an = state.micAnalyser;
    if (!an) return;
    const buf = new Uint8Array(an.fftSize);
    const t0 = performance.now();
    state.silentTimer = setInterval(() => {
      an.getByteTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i] - 128); if (v > peak) peak = v; }
      const now = performance.now() - t0;
      if (peak > 4) { clearInterval(state.silentTimer); said('mic-silent', ''); }
      else if (now > 4000) said('mic-silent', tmSay('No sound from microphone. Check it or choose another.'));
      if (now > 60000) clearInterval(state.silentTimer);
    }, 100);
  }

  async function openMic(deviceId, switching = false) {
    const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    const ids = deviceId ? [deviceId] : (savedDev('mic') ? [savedDev('mic'), ''] : ['']);
    let stream;
    let why = '';
    for (const id of ids) {
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { ...base, ...(id ? { deviceId: { exact: id } } : {}) } }); break; }
      catch (e) { why = e && e.name; }
    }
    if (!stream) {
      said('mic-problem', micWhy(why));
      if (switching && trackLive(state.micTrack)) { const id = state.micTrack.getSettings().deviceId; if (id && $('mic-pick')) $('mic-pick').value = id; }
      else if ($('start-note')) $('start-note').textContent = tmSay('Microphone blocked. Allow it in the address bar.');
      throw new Error(why || 'microphone');
    }
    said('mic-problem', '');
    if (state.micStream) for (const t of state.micStream.getTracks()) t.stop();
    state.micStream = stream;
    state.micTrack = stream.getAudioTracks()[0];
    saveDev('mic', state.micTrack.getSettings().deviceId);
    state.micTrack.onended = () => { said('mic-problem', tmSay('Microphone stopped. Choose it again.')); };
    makeContext();
    if (state.ctx.state === 'suspended') state.ctx.resume();
    if (state.micSource) state.micSource.disconnect();
    state.micSource = state.ctx.createMediaStreamSource(stream);
    wireMic();
    if (state.delivery) {
      if (state.recording) {
        state.deliveredCarry = (state.deliveredCarry || 0) + (state.delivery.seconds() || 0);
        const now = mySeconds();
        state.missedCarry = (state.missedCarry || 0) + (state.delivery.missedShare() || 0) * Math.max(0, now - (state.carryUntil || 0));
        state.carryUntil = now;
      }
      state.delivery.stop();
    }
    state.delivery = STEADY.watchDelivery(state.micTrack, () => [...state.pcs.values()].map((e) => e.pc));
    if (state.recording) state.delivery.mark();
    if (state.recording && !isProducer && !(state.recorder && state.recorder.state !== 'inactive')) startRecorder();
    applyControl(state.peerId);
    listDevices();
    if (switching) watchMicSound();
  }

  function sendTrack() {
    return state.noise ? state.noise.dest.stream.getAudioTracks()[0] : state.micTrack;
  }
  function wireMic() {
    const src = state.micSource;
    if (!src) return;
    src.disconnect();
    let head = src;
    if (state.noise) {
      state.noise.node.disconnect();
      src.connect(state.noise.node);
      state.noise.node.connect(state.noise.dest);
      head = state.noise.node;
    }
    head.connect(state.micGain);
    if (state.takeDest) state.takeDest.add(head);
    const track = sendTrack();
    for (const e of state.pcs.values()) {
      const sender = e.pc.getSenders().find((x) => x._isMic);
      if (sender) sender.replaceTrack(track);
    }
  }
  async function setNoise(on) {
    if (!state.ctx || !state.micSource) return;
    if (!state.noise) {
      if (!on) return;
      try {
        await state.ctx.audioWorklet.addModule(`${cfg.basePath}/assets/noise-worklet.js`);
        const node = new AudioWorkletNode(state.ctx, 'rnnoise');
        state.noise = { node, dest: state.ctx.createMediaStreamDestination() };
      } catch (e) {
        problem(tmSay('Noise cleaning unavailable in this browser.'));
        return;
      }
      wireMic();
    }
    state.noise.node.port.postMessage({ enabled: !!on });
  }

  async function probeCam(stream) {
    const t = stream.getVideoTracks()[0];
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.srcObject = stream;
    try { await v.play(); } catch { }
    await new Promise((r) => setTimeout(r, 700));
    let bad = '';
    if (!t || t.readyState === 'ended') bad = tmSay('Camera stopped. Choose it again.');
    else if (v.videoWidth) {
      const c = document.createElement('canvas'); c.width = 8; c.height = 8;
      const g = c.getContext('2d');
      g.drawImage(v, 0, 0, 8, 8);
      const px = g.getImageData(0, 0, 8, 8).data;
      let sum = 0;
      for (let i = 0; i < px.length; i += 4) sum += px[i] + px[i + 1] + px[i + 2];
      if (sum / (64 * 3) < 2) bad = tmSay('Camera shows black. Check its cover.');
    }
    v.srcObject = null;
    return bad;
  }

  async function openCam(deviceId, switching = false) {
    if (isProducer) return;
    const keep = switching && trackLive(state.camTrack);
    const ids = deviceId ? [deviceId] : (savedDev('cam') ? [savedDev('cam'), ''] : ['']);
    let stream;
    let why = '';
    for (const id of ids) {
      const want = { video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, ...(id ? { deviceId: { exact: id } } : {}) } };
      for (let go = 0; go < 2 && !stream; go++) {
        if (go) await new Promise((r) => setTimeout(r, 1000));
        try { stream = await navigator.mediaDevices.getUserMedia(want); }
        catch (e) { why = e && e.name; if (why !== 'NotReadableError') break; }
      }
      if (stream) break;
    }
    let bad = '';
    if (stream && keep) bad = await probeCam(stream);
    if (bad) { for (const t of stream.getTracks()) t.stop(); stream = null; }
    if (!stream) {
      said('cam-problem', bad || camWhy(why));
      if (keep) { const id = state.camTrack.getSettings().deviceId; if (id && $('cam-pick')) $('cam-pick').value = id; return; }
      state.camOn = false;
      camSwitch(false);
      showSelf();
      if ($('self-off')) $('self-off').textContent = why === 'NotAllowedError'
        ? tmSay('Camera blocked. Allow it in the address bar.')
        : why === 'NotReadableError' ? tmSay('Camera in use.') : tmSay('Camera unavailable.');
      return;
    }
    said('cam-problem', '');
    if (state.camStream) for (const t of state.camStream.getTracks()) t.stop();
    state.camStream = stream;
    state.camTrack = stream.getVideoTracks()[0];
    saveDev('cam', state.camTrack.getSettings().deviceId);
    state.camTrack.onended = () => { state.camOn = false; camSwitch(false); showSelf(); send({ type: 'cam', on: false }); said('cam-problem', tmSay('Camera stopped. Choose it again.')); };
    for (const e of state.pcs.values()) if (e.camSender) e.camSender.replaceTrack(state.camTrack);
    showSelf();
    send({ type: 'cam', on: true });
    listDevices();
  }

  function stopCam() {
    if (state.camStream) for (const t of state.camStream.getTracks()) t.stop();
    state.camStream = null;
    state.camTrack = null;
    for (const e of state.pcs.values()) if (e.camSender) e.camSender.replaceTrack(null);
    showSelf();
    send({ type: 'cam', on: false });
  }

  function showSelf() {
    const v = $('self-view');
    if (!v) return;
    const live = state.camOn && state.camStream;
    if (v.srcObject !== (live ? state.camStream : null)) v.srcObject = live ? state.camStream : null;
    v.hidden = !live;
    if (live) v.play().catch(() => { });
    if ($('self-off')) { $('self-off').hidden = !!live; if (live) $('self-off').textContent = tmSay('Camera off'); }
    if (!state.selfVideo) state.selfVideo = v;
    const btn = $('cam-toggle');
    if (btn) {
      btn.classList.toggle('on', !!live);
      btn.classList.toggle('is-off', !live);
      const words = live ? tmSay('Camera Off') : tmSay('Camera On');
      btn.dataset.tip = words;
      btn.setAttribute('aria-label', words);
    }
  }

  async function listDevices() {
    let devs = [];
    try { devs = await navigator.mediaDevices.enumerateDevices(); } catch {}
    const fill = (sel, kind, current, fallback) => {
      if (!sel) return;
      const rows = devs.filter((d) => d.kind === kind);
      const keep = sel.value;
      sel.innerHTML = '';
      for (const d of rows) {
        const o = document.createElement('option');
        o.value = d.deviceId;
        o.textContent = d.label || fallback;
        sel.appendChild(o);
      }
      if (current && rows.some((d) => d.deviceId === current)) sel.value = current;
      else if (keep && rows.some((d) => d.deviceId === keep)) sel.value = keep;
    };
    fill($('mic-pick'), 'audioinput', state.micTrack && state.micTrack.getSettings().deviceId, tmSay('Microphone'));
    fill($('cam-pick'), 'videoinput', state.camTrack && state.camTrack.getSettings().deviceId, tmSay('Camera'));
    fill($('spk-pick'), 'audiooutput', state.speaker, tmSay('Speaker'));
    if ($('spk-pick') && !$('spk-pick').options.length) $('check-spk').hidden = true;
    return devs;
  }
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', async () => {
    const devs = await listDevices();
    const has = (kind, t) => !t || !t.getSettings().deviceId || devs.some((d) => d.kind === kind && d.deviceId === t.getSettings().deviceId);
    if (devs.length && state.camOn && !has('videoinput', state.camTrack)) said('cam-problem', tmSay('Camera unplugged. Choose another.'));
    if (devs.length && !has('audioinput', state.micTrack)) said('mic-problem', tmSay('Microphone unplugged. Choose another.'));
  });

  const meters = new Map();
  function meterLoop() {
    for (const m of meters.values()) {
      if (!m.el || !m.el.isConnected) continue;
      m.analyser.getByteTimeDomainData(m.buf);
      let peak = 0;
      for (let i = 0; i < m.buf.length; i++) { const v = Math.abs(m.buf[i] - 128); if (v > peak) peak = v; }
      const pct = Math.min(100, Math.round((peak / 128) * 160));
      m.el.style.width = pct + '%';
      m.el.classList.toggle('hot', pct > 12);
      if (pct > 6 && !m.heard) { m.heard = true; if (m.onHeard) m.onHeard(); }
    }
    requestAnimationFrame(meterLoop);
  }
  function addMeter(key, analyser, el, onHeard) {
    meters.set(key, { analyser, el, buf: new Uint8Array(analyser.fftSize), heard: false, onHeard });
  }

  function newPc(peerId) {
    const pc = new RTCPeerConnection({ iceServers: state.iceServers || [] });
    const entry = { pc, gain: null, analyser: null, monitor: null, audioEl: null, camTr: null, screenTr: null, camSender: null, screenSender: null };
    state.pcs.set(peerId, entry);
    pc.onicecandidate = (e) => { if (e.candidate) send({ type: 'signal', to: peerId, data: { candidate: e.candidate } }); };
    pc.ontrack = (e) => onRemoteTrack(peerId, e);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' && isHost) offerTo(peerId, true);
      renderPeople();
    };
    return entry;
  }
  function closePc(peerId) {
    const e = state.pcs.get(peerId);
    if (!e) return;
    try { e.pc.close(); } catch {}
    if (e.gain) e.gain.disconnect();
    if (e.audioEl) { e.audioEl.srcObject = null; e.audioEl.remove(); }
    const v = state.remoteVideo.get(peerId);
    if (v) { v.srcObject = null; state.remoteVideo.delete(peerId); }
    meters.delete(peerId);
    state.pcs.delete(peerId);
    if (isHost) rebuildMonitors();
  }

  async function offerTo(peerId, restart = false) {
    if (!state.ctx) { state.pendingOffers = state.pendingOffers || new Set(); state.pendingOffers.add(peerId); return; }
    const who = state.peers.get(peerId);
    let e = state.pcs.get(peerId);
    if (e && !restart) return;
    if (e) closePc(peerId);
    e = newPc(peerId);
    const toProducer = who && who.seat === 'producer';
    if (toProducer) {
      e.pc.addTransceiver(state.mixDest.stream.getAudioTracks()[0], { direction: 'sendonly' });
    } else {
      e.monitor = state.ctx.createMediaStreamDestination();
      const audioTr = e.pc.addTransceiver(e.monitor.stream.getAudioTracks()[0], { direction: 'sendrecv' });
      audioTr.sender._isMonitor = true;
      rebuildMonitors();
    }
    const progTr = e.pc.addTransceiver(programmeTrack(), { direction: 'sendonly' });
    e.progSender = progTr.sender;
    if (!toProducer) {
      e.camTr = e.pc.addTransceiver('video', { direction: 'recvonly' });
      e.screenTr = e.pc.addTransceiver('video', { direction: 'recvonly' });
    }
    const offer = await e.pc.createOffer();
    await e.pc.setLocalDescription(offer);
    try {
      const params = e.progSender.getParameters();
      params.encodings = [{ maxBitrate: 900000, maxFramerate: 20, scaleResolutionDownBy: 2 }];
      await e.progSender.setParameters(params);
    } catch {}
    send({ type: 'signal', to: peerId, data: { sdp: e.pc.localDescription } });
  }

  function rebuildMonitors() {
    for (const [id, e] of state.pcs) {
      if (!e.monitor) continue;
      try { state.micGain.disconnect(e.monitor); } catch {}
      state.micGain.connect(e.monitor);
      if (state.extras) { try { state.extras.disconnect(e.monitor); } catch {} state.extras.connect(e.monitor); }
      for (const [oid, o] of state.pcs) {
        if (!o.gain) continue;
        try { o.gain.disconnect(e.monitor); } catch {}
        if (oid !== id) o.gain.connect(e.monitor);
      }
    }
  }

  async function onSignal(from, data) {
    if (!isProducer && !state.micTrack && data.sdp) { (state.pendingSignals = state.pendingSignals || []).push([from, data]); return; }
    let e = state.pcs.get(from);
    if (data.sdp) {
      if (data.sdp.type === 'offer') {
        if (e) closePc(from);
        e = newPc(from);
        await e.pc.setRemoteDescription(data.sdp);
        const trs = e.pc.getTransceivers();
        if (isProducer) {
          if (trs[0]) trs[0].direction = 'recvonly';
          if (trs[1]) trs[1].direction = 'recvonly';
        } else {
          if (trs[0]) { trs[0].direction = 'sendrecv'; await trs[0].sender.replaceTrack(sendTrack()); trs[0].sender._isMic = true; }
          if (trs[1]) trs[1].direction = 'recvonly';
          if (trs[2]) {
            trs[2].direction = 'sendonly';
            e.camSender = trs[2].sender;
            if (state.camOn && state.camTrack) await trs[2].sender.replaceTrack(state.camTrack);
          }
          if (trs[3]) {
            trs[3].direction = 'sendonly';
            e.screenSender = trs[3].sender;
            if (state.screenTrack) await trs[3].sender.replaceTrack(state.screenTrack);
          }
        }
        const answer = await e.pc.createAnswer();
        await e.pc.setLocalDescription(answer);
        send({ type: 'signal', to: from, data: { sdp: e.pc.localDescription } });
      } else if (e) {
        await e.pc.setRemoteDescription(data.sdp);
      }
    } else if (data.candidate && e) {
      try { await e.pc.addIceCandidate(data.candidate); } catch {}
    }
  }

  function onRemoteTrack(peerId, ev) {
    const e = state.pcs.get(peerId);
    if (!e) return;
    if (ev.track.kind === 'audio') return attachRemoteAudio(peerId, ev.streams[0] || new MediaStream([ev.track]));
    const stream = ev.streams[0] || new MediaStream([ev.track]);
    if (isHost && e.screenTr && ev.transceiver === e.screenTr) return attachRemoteScreen(peerId, stream, ev.track);
    if (isHost) return attachRemoteCamera(peerId, stream);
    const v = $('programme');
    v.srcObject = stream;
    v.hidden = false;
    v.play().catch(() => {});
  }

  function leveler() {
    if (state.leveler || !state.ctx || !state.mixDest) return state.leveler;
    const c = state.ctx.createDynamicsCompressor();
    c.threshold.value = -26; c.knee.value = 18; c.ratio.value = 4; c.attack.value = 0.01; c.release.value = 0.3;
    const makeup = state.ctx.createGain();
    makeup.gain.value = 1.6;
    c.connect(makeup);
    makeup.connect(state.mixDest);
    state.leveler = c;
    return c;
  }
  function routeLevels() {
    if (!isHost || !state.ctx || !state.mixDest) return;
    const into = state.autoLevel ? leveler() : state.mixDest;
    const voices = [state.micGain, ...[...state.pcs.values(), ...state.demo.values()].map((e) => e.gain)].filter(Boolean);
    for (const g of voices) {
      try { g.disconnect(state.mixDest); } catch { }
      if (state.leveler) { try { g.disconnect(state.leveler); } catch { } }
      g.connect(into);
    }
  }

  function attachRemoteAudio(peerId, stream) {
    const e = state.pcs.get(peerId);
    if (!e || !state.ctx) return;
    if (!e.audioEl) {
      const a = document.createElement('audio');
      a.srcObject = stream; a.muted = true; a.autoplay = true;
      a.setAttribute('aria-hidden', 'true'); a.style.display = 'none';
      document.body.appendChild(a);
      a.play().catch(() => {});
      e.audioEl = a;
    }
    const src = state.ctx.createMediaStreamSource(stream);
    e.gain = state.ctx.createGain();
    e.analyser = state.ctx.createAnalyser();
    e.analyser.fftSize = 512;
    src.connect(e.gain);
    e.gain.connect(e.analyser);
    e.gain.connect(state.earsDest);
    if (isHost) { e.gain.connect(state.autoLevel ? leveler() : state.mixDest); rebuildMonitors(); }
    applyControl(peerId);
    const el = document.querySelector(`[data-meter="${peerId}"]`);
    if (el) addMeter(peerId, e.analyser, el);
    renderPeople();
  }

  function attachRemoteCamera(peerId, stream) {
    let v = state.remoteVideo.get(peerId);
    if (!v) {
      v = document.createElement('video');
      v.autoplay = true; v.playsInline = true; v.muted = true;
      v.setAttribute('aria-hidden', 'true'); v.style.display = 'none';
      document.body.appendChild(v);
      state.remoteVideo.set(peerId, v);
    }
    v.srcObject = stream;
    v.play().catch(() => {});
  }

  const voiceOf = (id) => state.pcs.get(id) || state.demo.get(id);
  function addDemoPeople() {
    for (const d of cfg.demo || []) {
      state.peers.set(d.id, { id: d.id, name: d.name, tagline: d.tagline, seat: 'guest', ready: true, admitted: true, cam: true, demo: true, colour: (state.demo.get(d.id) || {}).colour || '' });
      if (state.demo.has(d.id)) { applyControl(d.id); continue; }
      const v = document.createElement('video');
      v.src = d.src; v.preload = 'auto'; v.playsInline = true;
      v.setAttribute('aria-hidden', 'true'); v.style.display = 'none';
      document.body.appendChild(v);
      state.demo.set(d.id, { video: v, gain: null, analyser: null });
      state.remoteVideo.set(d.id, v);
    }
  }
  function playDemo() {
    if (!state.demo.size || !makeContext()) return;
    for (const [id, d] of state.demo) {
      if (d.gain) continue;
      const src = state.ctx.createMediaElementSource(d.video);
      d.gain = state.ctx.createGain();
      d.analyser = state.ctx.createAnalyser();
      d.analyser.fftSize = 512;
      src.connect(d.gain);
      d.gain.connect(d.analyser);
      d.gain.connect(state.earsDest);
      applyControl(id);
    }
    routeLevels();
    const all = [...state.demo.values()].map((d) => d.video);
    const start = () => {
      for (const v of all) v.currentTime = 0;
      Promise.all(all.map((v) => v.play())).catch(() => document.addEventListener('pointerdown', start, { once: true }));
    };
    all[0].onended = start;
    start();
  }
  function demoLocal(m) {
    const spot = m.type === 'look' && 'spotlight' in m;
    const id = spot ? m.spotlight || (demoIds.has(state.look.spotlight) && state.look.spotlight) : m.peer || m.to;
    if (!demoIds.has(id)) return false;
    const p = state.peers.get(id);
    if (m.type === 'control') {
      const { muted, level } = m;
      state.controls[id] = { muted: false, level: 1, ...state.controls[id], ...(muted !== undefined && { muted }), ...(level !== undefined && { level }) };
      applyControl(id);
    } else if (spot) {
      state.look = { ...state.look, layout: m.layout, spotlight: m.spotlight };
      renderLook();
    } else if (m.type === 'my-colour' && p) {
      p.colour = m.colour;
      state.demo.get(id).colour = m.colour;
    }
    renderPeople();
    return true;
  }

  function attachRemoteScreen(peerId, stream, track) {
    if (!state.screenVideo) {
      const v = document.createElement('video');
      v.autoplay = true; v.playsInline = true; v.muted = true;
      v.setAttribute('aria-hidden', 'true'); v.style.display = 'none';
      document.body.appendChild(v);
      state.screenVideo = v;
    }
    state.screenVideo.srcObject = stream;
    state.screenVideo.play().catch(() => {});
    track.onended = () => { if (state.share.sharing === peerId) send({ type: 'share', on: false }); };
  }

  function applyControl(peerId) {
    const c = state.controls[peerId] || { muted: false, level: 1, noise: true };
    if (peerId === state.peerId) {
      if (state.micTrack) state.micTrack.enabled = !c.muted;
      if (state.micGain) state.micGain.gain.value = c.level;
      if (c.noise !== false || state.noise) setNoise(c.noise !== false);
    } else {
      const e = voiceOf(peerId);
      if (e && e.gain) e.gain.gain.value = demoIds.has(peerId) && c.muted ? 0 : c.level;
    }
  }

  const PCT = (v, of) => `${(v / of) * 100}%`;
  const bigOne = () => state.look.spotlight || state.look.speaker || (isHost ? state.peerId : ([...state.peers.values()].find((p) => p.seat === 'host') || {}).id) || null;

  const LEAD_MS = 700;
  const STAY_MS = 2000;
  const follow = { id: null, since: 0, shown: 0, bufs: new Map() };
  function loudness(an) {
    let buf = follow.bufs.get(an);
    if (!buf) { buf = new Uint8Array(an.fftSize); follow.bufs.set(an, buf); }
    an.getByteTimeDomainData(buf);
    let peak = 0;
    for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i] - 128); if (v > peak) peak = v; }
    return peak;
  }
  function followSpeaker() {
    if (state.look.layout !== 'spotlight' || state.look.spotlight || state.share.sharing) { follow.id = null; return; }
    const ears = [];
    if (state.micAnalyser && state.peerId && !state.micMuted) ears.push([state.peerId, state.micAnalyser]);
    for (const [id, e] of state.pcs) {
      const p = state.peers.get(id);
      if (e.analyser && p && p.admitted && p.seat !== 'producer' && !(state.controls[id] || {}).muted) ears.push([id, e.analyser]);
    }
    for (const [id, d] of state.demo) if (d.analyser && !(state.controls[id] || {}).muted) ears.push([id, d.analyser]);
    let lead = null;
    let best = 10;
    for (const [id, an] of ears) { const v = loudness(an); if (v > best) { best = v; lead = id; } }
    const now = performance.now();
    if (!lead) return;
    if (lead === state.look.speaker) { follow.id = null; return; }
    if (follow.id !== lead) { follow.id = lead; follow.since = now; return; }
    if (now - follow.since < LEAD_MS || now - follow.shown < STAY_MS) return;
    follow.shown = now;
    follow.id = null;
    if (state.demo.has(lead)) { state.look = { ...state.look, speaker: lead }; renderLook(); }
    else send({ type: 'look', speaker: lead });
  }
  if (isHost) setInterval(followSpeaker, 150);

  function renderTiles() {
    const wrap = $('tiles');
    if (!wrap || !isHost || !window.TalkmorphicMixer) return;
    const M = window.TalkmorphicMixer;
    const rows = picture();
    const sharing = state.share.sharing && shareVideoFor(state.share.sharing);
    let boxes;
    let screenBox = null;
    if (sharing) {
      const sl = M.shareBoxes(rows.length);
      boxes = sl.faces;
      screenBox = sl.screen;
    } else {
      const spot = state.look.layout === 'spotlight' ? rows.findIndex((p) => p.id === bigOne()) : -1;
      boxes = M.boxesFor(rows.length, spot, state.look.layout);
    }
    const seen = new Set();
    rows.forEach((p, i) => {
      const b = boxes[i];
      if (!b) return;
      seen.add(p.id);
      drawTile(wrap, M, p, b, sharing, rows.length);
    });
    dropGoneTiles(wrap, seen);
    drawShareTile(wrap, M, screenBox);
    renderBanner();
  }

  function drawTile(wrap, M, p, b, sharing, n) {
    let tile = wrap.querySelector(`[data-tile="${p.id}"]`);
    if (!tile) {
      tile = document.createElement('div');
      tile.className = 'tile';
      tile.dataset.tile = p.id;
      tile.innerHTML = '<div class="tile-face"></div><div class="lower-third"><div class="t-name"></div><div class="t-tagline"></div></div>'
        + '<span class="tile-muted" hidden role="img" aria-label="' + tmSay('Muted') + '"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M4 4l16 16"/></svg></span>';
      wrap.appendChild(tile);
    }
    tile.style.left = PCT(b.x, M.W);
    tile.style.top = PCT(b.y, M.H);
    tile.style.width = PCT(b.w, M.W);
    tile.style.height = PCT(b.h, M.H);
    tile.style.setProperty('--strip-k', String(sharing ? 1 : M.stripWidth(state.look.layout, n, b) / b.w));
    if (p.video && p.video.parentNode !== tile) {
      p.video.style.display = '';
      p.video.hidden = false;
      p.video.classList.add('tile-video');
      tile.appendChild(p.video);
    }
    if (!p.video) {
      const stray = tile.querySelector('video');
      if (stray) { stray.style.display = 'none'; document.body.appendChild(stray); }
    }
    paintTile(tile, p, sharing);
  }

  function paintTile(tile, p, sharing) {
    const face = tile.querySelector('.tile-face');
    face.hidden = !!p.video;
    if (!face.firstChild) face.innerHTML = '<span class="tile-face-name"></span>';
    face.firstChild.textContent = p.video || state.look.lowerThirds === false ? '' : String(p.name || '').trim();
    face.style.background = '#1e2127';
    const lower = tile.querySelector('.lower-third');
    lower.hidden = state.look.lowerThirds === false || !String(p.name || '').trim() || !p.video;
    const colour = p.colour || roomColour();
    lower.style.background = colour;
    lower.style.color = readableOn(colour);
    lower.classList.remove('plain');
    tile.querySelector('.t-name').textContent = p.name || '';
    const tag = tile.querySelector('.t-tagline');
    tag.textContent = p.tagline || '';
    tag.hidden = !p.tagline;
    tile.classList.toggle('self', p.id === state.peerId);
    const ctl = state.controls[p.id] || {};
    tile.querySelector('.tile-muted').hidden = !(ctl.muted || (p.id === state.peerId ? state.micMuted : (state.peers.get(p.id) || {}).micOff));
    tile.classList.toggle('strip', !!sharing || (state.look.layout === 'spotlight' && p.id !== bigOne()));
    if (p.video) p.video.style.transform = p.zoom && p.zoom !== 1 ? `scale(${p.zoom})` : '';
  }

  function dropGoneTiles(wrap, seen) {
    for (const tile of [...wrap.querySelectorAll('[data-tile]')]) {
      if (seen.has(tile.dataset.tile)) continue;
      const stray = tile.querySelector('video');
      if (stray) { stray.style.display = 'none'; document.body.appendChild(stray); }
      tile.remove();
    }
  }

  function drawShareTile(wrap, M, screenBox) {
    let shot = wrap.querySelector('[data-share]');
    if (screenBox) {
      if (!shot) {
        shot = document.createElement('div');
        shot.className = 'tile tile-share';
        shot.dataset.share = '1';
        wrap.appendChild(shot);
      }
      shot.style.left = PCT(screenBox.x, M.W);
      shot.style.top = PCT(screenBox.y, M.H);
      shot.style.width = PCT(screenBox.w, M.W);
      shot.style.height = PCT(screenBox.h, M.H);
      const v = shareVideoFor(state.share.sharing);
      if (v && v.parentNode !== shot) { v.style.display = ''; v.hidden = false; v.classList.add('tile-video', 'fit'); shot.appendChild(v); }
    } else if (shot) {
      const v = shot.querySelector('video');
      if (v) { v.style.display = 'none'; document.body.appendChild(v); }
      shot.remove();
    }
  }

  function readableOn(hex) {
    const n = parseInt(String(hex).slice(1), 16);
    if (!Number.isFinite(n)) return '#fafafa';
    const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
    return (l + 0.05) / 0.05278 > 1.006 / (l + 0.05) ? '#09090b' : '#fafafa';
  }

  function renderBanner() {
    const el = $('banner');
    if (!el) return;
    const t = state.look.title || {};
    const imageId = titleImageId(t);
    const wantLogo = Boolean(imageId);
    const wantName = String(t.text || '').trim();
    el.hidden = t.show !== true || (!wantLogo && !wantName);
    if (el.hidden) return;
    el.className = `banner place-${t.place || 'left'}`;
    el.style.setProperty('--block-scale', String(Math.min(2.5, Math.max(0.5, Number(t.scale) || 1))));
    el.style.left = `${(Number(t.pos && t.pos.x) || 0) * 100}%`;
    el.style.top = `${(Number(t.pos && t.pos.y) || 0) * 100}%`;
    el.style.transform = `translate(${-(Number(t.pos && t.pos.x) || 0) * 100}%, ${-(Number(t.pos && t.pos.y) || 0) * 100}%)`;
    const slab = /^#[0-9a-fA-F]{6}$/.test(String(t.colour || '')) ? t.colour : TITLE_COLOUR;
    el.style.background = slab;
    el.style.color = readableOn(slab);
    const img = $('banner-logo');
    img.hidden = !wantLogo;
    const url = imageId ? `${cfg.basePath}/rooms/${encodeURIComponent(cfg.code)}/picture/${encodeURIComponent(imageId)}?t=${encodeURIComponent(cfg.token)}` : '';
    if (wantLogo && img.getAttribute('src') !== url) img.src = url;
    const words = $('banner-title');
    words.hidden = !wantName;
    words.textContent = wantName;
  }

  function titleImageId(t) {
    if (t.image === 'logo') return cfg.logo || '';
    return t.image && t.image !== 'none' ? t.image : '';
  }

  function placeTitleHandle() {
    const el = $('banner');
    const box = state.mixer && state.mixer.titleBox;
    if (!el) return;
    if (!box) { el.hidden = true; return; }
    const M = window.TalkmorphicMixer;
    el.hidden = false;
    el.classList.add('handle');
    el.style.transform = 'none';
    el.style.left = `${(box.x / M.W) * 100}%`;
    el.style.top = `${(box.y / M.H) * 100}%`;
    el.style.width = `${(box.w / M.W) * 100}%`;
    el.style.height = `${(box.h / M.H) * 100}%`;
    el.style.maxWidth = 'none';
  }

  function wireTitle() {
    const put = (patch) => {
      state.look.title = { ...(state.look.title || {}), ...patch };
      renderBanner();
      send({ type: 'look', title: patch });
    };
    const on = $('title-on');
    if (on) on.onchange = () => { on.setAttribute('aria-checked', String(on.checked)); put({ show: on.checked }); };
    const ti = $('title-image');
    if (ti) ti.onchange = () => put({ image: ti.value });
    const tt = $('title-text');
    let wait = null;
    if (tt) tt.oninput = () => { clearTimeout(wait); wait = setTimeout(() => put({ text: tt.value.trim() }), 400); };
  }

  function titleTools() {
    const el = $('banner');
    const menu = $('title-menu');
    const stage = $('frame') || $('stage');
    if (!el || !menu || !stage) return;
    const step = (by) => {
      const t = state.look.title || {};
      const scale = Math.min(2.5, Math.max(0.5, Math.round(((Number(t.scale) || 1) + by) * 10) / 10));
      state.look.title = { ...t, scale };
      renderBanner();
      send({ type: 'look', title: { scale } });
    };
    const put = (patch) => {
      state.look.title = { ...(state.look.title || {}), ...patch };
      renderBanner();
      send({ type: 'look', title: patch });
    };
    let grab = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const r = stage.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      grab = { dx: e.clientX - b.left, dy: e.clientY - b.top, w: b.width, h: b.height, r, x0: e.clientX, y0: e.clientY, moved: false, wasOpen: !menu.hidden };
      el.setPointerCapture(e.pointerId);
      el.classList.add('dragging');
      e.preventDefault();
    });
    el.addEventListener('pointermove', (e) => {
      if (!grab) return;
      if (!grab.moved && Math.hypot(e.clientX - grab.x0, e.clientY - grab.y0) < 5) return;
      grab.moved = true;
      const spanX = grab.r.width - grab.w;
      const spanY = grab.r.height - grab.h;
      const pos = {
        x: spanX > 0 ? Math.min(1, Math.max(0, (e.clientX - grab.dx - grab.r.left) / spanX)) : 0,
        y: spanY > 0 ? Math.min(1, Math.max(0, (e.clientY - grab.dy - grab.r.top) / spanY)) : 0,
      };
      state.look.title = { ...(state.look.title || {}), pos };
      renderBanner();
      send({ type: 'look', title: { pos } });
    });
    const drop = () => { grab = null; el.classList.remove('dragging'); };
    el.addEventListener('pointerup', (e) => {
      const clicked = grab && !grab.moved && !grab.wasOpen;
      drop();
      if (clicked) openMenu(e);
    });
    el.addEventListener('pointercancel', drop);
    function openMenu(e) {
      const r = stage.getBoundingClientRect();
      menu.hidden = false;
      menu.style.left = `${Math.min(r.width - menu.offsetWidth - 8, e.clientX - r.left)}px`;
      menu.style.top = `${Math.min(r.height - menu.offsetHeight - 8, e.clientY - r.top)}px`;
      const t = state.look.title || {};
      for (const b of menu.querySelectorAll('.tm-place')) b.classList.toggle('active', (t.place || 'left') === b.dataset.place);
    }
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu(e); });
    document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target)) menu.hidden = true; });
    $('tm-bigger').onclick = () => { step(0.1); menu.hidden = true; };
    $('tm-smaller').onclick = () => { step(-0.1); menu.hidden = true; };
    for (const b of menu.querySelectorAll('.tm-place')) b.onclick = () => { put({ place: b.dataset.place }); menu.hidden = true; };
  }

  const playUrl = (id) => `${cfg.basePath}/rooms/${encodeURIComponent(cfg.code)}/play/${encodeURIComponent(id)}?t=${encodeURIComponent(cfg.token)}`;

  function stopSound() {
    if (state.sound) {
      try { state.sound.el.pause(); } catch { }
      try { state.sound.node.disconnect(); } catch { }
      state.sound.el.remove();
      state.sound = null;
    }
    renderPlaying();
  }

  function playSound(id, name) {
    makeContext();
    stopSound();
    const el = document.createElement('audio');
    el.src = playUrl(id);
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    el.style.display = 'none';
    document.body.appendChild(el);
    const node = state.ctx.createMediaElementSource(el);
    node.connect(state.extras);
    state.sound = { id, name, el, node };
    el.onended = () => { if (state.sound && state.sound.id === id) stopSound(); };
    el.play().catch(() => { problem(tmSay('Sound failed.')); stopSound(); });
    renderPlaying();
  }

  const CLIP_FADE = 0.4;
  function clipLevel(clip) {
    if (!clip || !clip.el) return 0;
    const el = clip.el;
    let v = Math.min(1, el.currentTime / CLIP_FADE);
    if (Number.isFinite(el.duration) && el.duration > 0) v = Math.min(v, (el.duration - el.currentTime) / CLIP_FADE);
    if (clip.leaving) v = Math.min(v, 1 - (performance.now() - clip.leaving) / (CLIP_FADE * 1000));
    return Math.max(0, Math.min(1, v));
  }
  function fadeClip() {
    const c = state.clip;
    if (!c) return;
    const v = clipLevel(c);
    c.gain.gain.setTargetAtTime(v, state.ctx.currentTime, 0.015);
    if ($('intro-overlay')) $('intro-overlay').style.opacity = String(v);
  }
  function endClip() {
    const c = state.clip;
    if (!c || c.leaving) return;
    c.leaving = performance.now();
    setTimeout(() => { if (state.clip === c) stopClip(); }, CLIP_FADE * 1000);
  }

  function stopClip(keepHush = false) {
    if (state.clip) {
      clearInterval(state.clip.fading);
      try { state.clip.el.pause(); } catch { }
      try { state.clip.node.disconnect(); } catch { }
      try { state.clip.gain.disconnect(); } catch { }
      state.clip.el.remove();
      state.clip = null;
    }
    if ($('intro-overlay')) { $('intro-overlay').hidden = true; $('intro-overlay').style.opacity = ''; }
    if (!keepHush) unhushAfterClip();
    renderPlaying();
    renderTiles();
  }

  function hushForClip() {
    if (state.hushed) return;
    const was = { me: state.micTrack ? state.micTrack.enabled : true, peers: {} };
    for (const p of state.peers.values()) {
      if (p.seat === 'producer' || !p.admitted) continue;
      const c = state.controls[p.id] || {};
      was.peers[p.id] = !!c.muted;
      send({ type: 'control', peer: p.id, muted: true, level: c.level ?? 1 });
    }
    if (state.micTrack) state.micTrack.enabled = false;
    state.hushed = was;
  }
  function unhushAfterClip() {
    const was = state.hushed;
    if (!was) return;
    state.hushed = null;
    for (const [id, muted] of Object.entries(was.peers)) {
      if (!state.peers.has(id)) continue;
      send({ type: 'control', peer: id, muted, level: (state.controls[id] || {}).level ?? 1 });
    }
    if (state.micTrack && !state.micMuted) state.micTrack.enabled = was.me;
  }

  const clipBlobs = new Map();
  function preloadClips() {
    for (const b of document.querySelectorAll('[data-play][data-kind="clip"]')) {
      const id = b.dataset.play;
      if (clipBlobs.has(id)) continue;
      clipBlobs.set(id, null);
      fetch(playUrl(id)).then((r) => (r.ok ? r.blob() : null)).then((blob) => {
        if (blob) clipBlobs.set(id, URL.createObjectURL(blob)); else clipBlobs.delete(id);
        state.introReady = [...clipBlobs.values()].filter(Boolean).length;
      }).catch(() => clipBlobs.delete(id));
    }
  }

  function playClip(id, name) {
    makeContext();
    stopClip(true);
    hushForClip();
    const el = document.createElement('video');
    el.src = clipBlobs.get(id) || playUrl(id);
    el.crossOrigin = 'anonymous';
    el.playsInline = true;
    el.preload = 'auto';
    el.className = 'clip-video';
    const overlay = $('intro-overlay');
    const frame = $('frame');
    if (overlay) { overlay.style.opacity = '0'; overlay.appendChild(el); overlay.hidden = false; }
    else if (frame) frame.appendChild(el); else document.body.appendChild(el);
    const node = state.ctx.createMediaElementSource(el);
    const gain = state.ctx.createGain();
    gain.gain.value = 0;
    node.connect(gain).connect(state.extras);
    state.clip = { id, name, el, node, gain, fading: setInterval(fadeClip, 30) };
    el.onended = () => { if (state.clip && state.clip.id === id) stopClip(); };
    el.play().catch(() => { problem(tmSay('Video failed.')); stopClip(); });
    renderPlaying();
    renderTiles();
  }

  function renderPlaying() {
    const said = $('playing-said');
    if (said) said.textContent = state.clip ? tmSay('Playing {name}', { name: state.clip.name }) : state.sound ? tmSay('Playing {name}', { name: state.sound.name }) : tmSay('Nothing playing');
    const stop = $('play-stop');
    if (stop) stop.hidden = !state.sound && !state.clip;
    for (const b of document.querySelectorAll('[data-play]')) {
      b.classList.toggle('active', Boolean((state.sound && state.sound.id === b.dataset.play) || (state.clip && state.clip.id === b.dataset.play)));
    }
  }

  function programmeTrack() {
    startMixer();
    return state.mixer.videoTrack();
  }
  function startMixer() {
    if (state.mixer) return state.mixer;
    state.mixer = window.TalkmorphicMixer.create({
      facts: () => ({
        people: picture(),
        layout: state.look.layout,
        spotlight: bigOne(),
        backdrop: state.look.backdrop,
        lowerThirds: state.look.lowerThirds,
        title: state.look.title,
        clip: state.clip && state.clip.el && !state.clip.el.paused ? { video: state.clip.el, alpha: clipLevel(state.clip) } : null,
        overlay: state.overlay && state.overlay.until > Date.now() ? state.overlay.kind : null,
        chatLine: state.chatShown,
        ad: (state.look && state.look.ad) || (cfg.look && cfg.look.ad) || '',
        logo: cfg.logo || '',
        accent: cfg.theme || '#FF5721',
        share: state.share.sharing ? { peerId: state.share.sharing, video: shareVideoFor(state.share.sharing) } : null,
      }),
      pictureUrl: (id) => (id ? `${cfg.basePath}/rooms/${encodeURIComponent(cfg.code)}/picture/${encodeURIComponent(id)}?t=${encodeURIComponent(cfg.token)}` : ''),
    });
    state.mixer.start();
    const stage = $('stage');
    const frame = $('frame');
    if (frame && isHost) { state.mixer.canvas.className = 'programme-canvas'; frame.appendChild(state.mixer.canvas); }
    else if (stage && isHost) { state.mixer.canvas.className = 'off-stage'; stage.appendChild(state.mixer.canvas); }
    if (isHost) setInterval(placeTitleHandle, 100);
    return state.mixer;
  }
  const roomColour = () => (state.banners.mode === 'one' ? state.banners.colour || TITLE_COLOUR : TITLE_COLOUR);
  function picture() {
    const rows = [{ id: state.peerId, name: state.name || tmSay('Main host'), tagline: state.tagline || '', colour: state.myColour || roomColour(), zoom: state.zoom, video: state.camOn && state.camStream ? state.selfVideo : null }];
    for (const p of state.peers.values()) {
      if (p.seat === 'producer' || !p.admitted) continue;
      rows.push({ id: p.id, name: p.name || tmSay('Host'), tagline: p.tagline || '', colour: p.colour || roomColour(), zoom: Number(p.zoom) || 1, video: p.cam ? state.remoteVideo.get(p.id) : null });
    }
    return rows;
  }
  const shareVideoFor = (peerId) => (peerId === state.peerId ? state.selfScreenVideo : state.screenVideo);

  async function startShare() {
    if (state.screenTrack) return;
    let stream;
    try { stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false }); }
    catch { return; }
    state.screenStream = stream;
    state.screenTrack = stream.getVideoTracks()[0];
    state.screenTrack.onended = () => { stopShare(); send({ type: 'share', on: false }); };
    if (isHost) {
      if (!state.selfScreenVideo) {
        const v = document.createElement('video');
        v.autoplay = true; v.playsInline = true; v.muted = true; v.style.display = 'none';
        document.body.appendChild(v);
        state.selfScreenVideo = v;
      }
      state.selfScreenVideo.srcObject = stream;
      state.selfScreenVideo.play().catch(() => {});
    }
    for (const e of state.pcs.values()) if (e.screenSender) e.screenSender.replaceTrack(state.screenTrack);
    send({ type: 'share', on: true });
    renderShare();
  }
  function stopShare() {
    if (state.screenStream) for (const t of state.screenStream.getTracks()) t.stop();
    state.screenStream = null;
    state.screenTrack = null;
    if (state.selfScreenVideo) state.selfScreenVideo.srcObject = null;
    for (const e of state.pcs.values()) if (e.screenSender) e.screenSender.replaceTrack(null);
    renderShare();
  }

  const IN_KEY = `talkmorphic.studio.in.${cfg.code}`;
  function wasInRoom(set) {
    try {
      if (set === undefined) return sessionStorage.getItem(IN_KEY) === '1';
      if (set) sessionStorage.setItem(IN_KEY, '1'); else sessionStorage.removeItem(IN_KEY);
    } catch { }
    return false;
  }
  function enterRoom() {
    if (state.inRoom) return;
    state.inRoom = true;
    wasInRoom(true);
    playDemo();
    if (!isHost && !isProducer && !state.enteredOnce) {
      state.micMuted = true;
      send({ type: 'mic', off: true });
      if (state.micTrack) state.micTrack.enabled = false;
      const btn = $('mic-toggle');
      if (btn) {
        btn.classList.add('off');
        btn.setAttribute('aria-label', tmSay('Unmute'));
        btn.dataset.tip = tmSay('Unmute');
      }
    }
    state.enteredOnce = true;
    document.querySelector('.studio').dataset.inRoom = '1';
    $('preflight').hidden = true;
    $('live').hidden = false;
    setStatus(state.recording ? tmSay('Recording') : tmSay('In the room'));
    const livePanel = document.getElementById('live-panel');
    const liveHome = $('pop-live') || $('host-panel');
    if (livePanel && liveHome) { state.livePanelHome = livePanel.parentNode; liveHome.appendChild(livePanel); livePanel.hidden = false; }
    showSelf();
    renderPeople();
    renderMarks();
    renderShare();
    renderBanners();
    renderRecord();
    renderTiles();
    for (const id of state.peers.keys()) {
      const el = document.querySelector(`[data-meter="${id}"]`);
      const e = voiceOf(id);
      if (el && e && e.analyser) addMeter(id, e.analyser, el);
    }
    const mine = document.querySelector(`[data-meter="${state.peerId}"]`);
    if (mine && state.micAnalyser) addMeter('me', state.micAnalyser, mine);
  }

  function renderRecord() {
    const dot = $('rec-state');
    if (dot) dot.textContent = state.recording ? tmSay('Recording') : tmSay('Not recording');
    const start = $('record');
    if (start) start.hidden = state.recording;
    if (start) start.disabled = false;
    const stop = $('stop');
    if (stop) { stop.hidden = !state.recording; stop.disabled = false; }
    const lamp = $('rec-light');
    if (lamp) lamp.classList.toggle('on', state.recording);
    const marks = $('mark-row');
    if (marks) marks.hidden = !state.recording;
    const markPart = $('mark-part');
    if (markPart) markPart.hidden = !state.recording && !state.markers.length;
    const markBtn = $('mark');
    if (markBtn) markBtn.closest('.hp-row').hidden = !state.recording;
  }

  function startTake(at) {
    state.pendingTakeAt = null;
    enterRoom();
    state.recording = true;
    state.startedAt = at;
    state.takeFrom = serverNow();
    state.recordingId = null;
    state.record = null;
    state.myUpload = null;
    state.videoUpload = null;
    state.short = null;
    state.uploads = new Map();
    state.mixUpload = null;
    state.lastMix = null;
    state.markers = [];
    renderMarks();
    const files = $('take-files');
    if (files) files.hidden = true;
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    document.querySelector('.studio').dataset.recording = '1';
    setStatus(tmSay('Recording'));
    if (!isProducer && state.micStream) startRecorder();
    if (isHost) { makeContext(); startMixRecorder(); startVideoRecorder(); }
    watchShortfall();
    renderPeople();
    renderRecord();
  }

  function mySeconds() { return (state.takeFrom ? Math.max(0, serverNow() - state.takeFrom) : takeT()) / 1000; }
  function holesIn(take) {
    const share = state.delivery ? state.delivery.missedShare() : null;
    if (typeof share !== 'number') return null;
    return (state.missedCarry || 0) + share * Math.max(0, take - (state.carryUntil || 0));
  }
  function missedSeconds() {
    const take = mySeconds();
    const holes = holesIn(take);
    const counted = state.delivery && holes === null ? state.delivery.seconds() : null;
    const byMic = typeof holes === 'number' ? take - holes
      : typeof counted === 'number' ? counted + (state.deliveredCarry || 0) : null;
    const byGraph = state.graphClock ? state.graphClock.rendered() : null;
    let worst = null;
    if (typeof byMic === 'number') worst = byMic;
    if (typeof byGraph === 'number') worst = worst === null ? byGraph : Math.min(worst, byGraph);
    return { take, delivered: worst };
  }

  let shortTimer = null;
  function watchShortfall() {
    state.deliveredCarry = 0;
    state.missedCarry = 0;
    state.carryUntil = 0;
    if (state.delivery) state.delivery.mark();
    if (state.graphClock) state.graphClock.mark();
    state.shortWarned = false;
    state.shortSeconds = 0;
    clearInterval(shortTimer);
    if (state.myUpload === 'none') return;
    shortTimer = setInterval(() => {
      if (!state.recording) return;
      const now = missedSeconds();
      const said = STEADY.shortfall(state.name, now.take, now.delivered);
      if (!said) return;
      state.shortSeconds = said.seconds;
      if (!state.shortWarned && said.missing >= 3) {
        state.shortWarned = true;
        problem(said.mine);
        send({ type: 'short', seconds: said.seconds });
      }
    }, 10000);
  }
  function stopShortfall() { clearInterval(shortTimer); shortTimer = null; }

  function pickMime() {
    const wants = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    return wants.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
  }
  const MP4_MIMES = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1,opus', 'video/mp4'];
  function pickVideoMime() {
    const wants = MP4_MIMES.concat(['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4']);
    return wants.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
  }
  function startRecorder() {
    if (!window.MediaRecorder) {
      state.recorder = null;
      state.myUpload = 'none';
      problem(tmSay('This browser cannot save a local copy. The main host still records you.'));
      return;
    }
    state.recorderStartedServerT = null;
    laneStart(lanes.voice);
  }
  const PIECE_MS = 60000;
  const lanes = {
    voice: { name: 'voice', stream: () => state.takeDest.stream },
    mix: { name: 'mix', stream: () => state.mixDest.stream },
  };
  function laneStart(lane) {
    if (!lane.take || lane.take.startedAt !== state.startedAt) lane.take = { startedAt: state.startedAt, list: [], waits: [] };
    lane.clock = null;
    laneOpen(lane);
    clearInterval(lane.timer);
    lane.timer = setInterval(() => laneRotate(lane), PIECE_MS);
  }
  function laneOpen(lane) {
    const mime = pickMime();
    const rec = new MediaRecorder(lane.stream(), mime ? { mimeType: mime, audioBitsPerSecond: 128000 } : undefined);
    const piece = { chunks: [], offsetMs: null, started: null };
    piece.started = new Promise((resolve) => {
      rec.onstart = () => {
        const ctxT = state.ctx.currentTime;
        if (!lane.clock) {
          const now = serverNow();
          if (lane === lanes.voice) state.recorderStartedServerT = now;
          lane.clock = { ctxT, offsetMs: Math.max(0, now - state.startedAt) };
        }
        piece.offsetMs = lane.clock.offsetMs + (ctxT - lane.clock.ctxT) * 1000;
        resolve();
      };
    });
    rec.ondataavailable = (e) => { if (e.data && e.data.size) piece.chunks.push(e.data); };
    rec.start(1000);
    lane.recorder = rec;
    lane.piece = piece;
    if (lane === lanes.voice) { state.recorder = rec; state.chunks = piece.chunks; }
    else { state.mixRecorder = rec; state.mixChunks = piece.chunks; }
  }
  function laneRotate(lane) {
    const old = lane.recorder;
    const oldPiece = lane.piece;
    if (!state.recording || !old || old.state === 'inactive' || oldPiece.offsetMs === null) return;
    const take = lane.take;
    laneOpen(lane);
    take.waits.push(new Promise((resolve) => {
      old.onstop = () => {
        take.list.push({ blob: new Blob(oldPiece.chunks, { type: old.mimeType || 'audio/webm' }), offsetMs: oldPiece.offsetMs, id: null });
        resolve();
        laneSend(lane);
      };
      lane.piece.started.then(() => { try { old.stop(); } catch { resolve(); } });
    }));
  }
  function laneEnd(lane) {
    clearInterval(lane.timer);
    return { rec: lane.recorder, piece: lane.piece, take: lane.take };
  }
  function laneSend(lane) {
    if (!lane.sendP) lane.sendP = sendPieces(lane).finally(() => { lane.sendP = null; });
    return lane.sendP;
  }
  async function sendPieces(lane) {
    const take = lane.take;
    for (const p of take.list) {
      if (p.id || !state.recording || take.startedAt !== state.startedAt) continue;
      try {
        const out = await upload(p.blob, {
          to: `${cfg.basePath}/rooms/${cfg.code}/tracks?t=${encodeURIComponent(cfg.token)}`,
          headers: { ...upHeader(), 'x-studio-kind': 'piece', 'x-studio-lane': lane.name, 'x-studio-offset-ms': String(Math.round(p.offsetMs)) },
        });
        p.id = out.mediaId;
      } catch { break; }
    }
  }
  async function flushLane(lane) {
    clearInterval(lane.timer);
    const { recorder: rec, piece, take } = lane;
    if (!take) return;
    if (rec && rec.state !== 'inactive' && piece && piece.offsetMs !== null) {
      await new Promise((resolve) => {
        rec.onstop = () => {
          if (piece.chunks.length) take.list.push({ blob: new Blob(piece.chunks, { type: rec.mimeType || 'audio/webm' }), offsetMs: piece.offsetMs, id: null });
          resolve();
        };
        try { rec.stop(); } catch { resolve(); }
      });
    }
    await Promise.all(take.waits);
    await laneSend(lane);
    if (take.list.some((p) => !p.id)) await laneSend(lane);
  }
  async function laneParts(lane, { take, blob, offsetMs, recId, durationMs }) {
    if (take) await Promise.all(take.waits);
    const held = take ? take.list.slice() : [];
    const earlier = (await earlierPieces(recId, new Set(held.map((p) => p.id).filter(Boolean)), lane.name)).concat(held);
    const parts = earlier.concat(blob && blob.size ? [{ blob, offsetMs }] : []);
    if (!parts.length) return blob;
    if (lane === lanes.mix && !earlier.length && !((offsetMs || 0) >= 1000)) return blob;
    try {
      const made = window.TalkmorphicSplice && await window.TalkmorphicSplice.assemble(parts, { untilMs: durationMs });
      if (made && made.blob && made.blob.size) return made.blob;
    } catch { }
    return blob;
  }
  function startMixRecorder() {
    laneStart(lanes.mix);
  }
  function startVideoRecorder() {
    if (!state.wantVideo) return;
    const mime = pickVideoMime();
    if (!mime) return;
    let rec;
    try {
      startMixer();
      rec = new MediaRecorder(state.mixer.stream(state.mixDest.stream.getAudioTracks()), {
        mimeType: mime, videoBitsPerSecond: 2500000, audioBitsPerSecond: 128000,
      });
    } catch { return; }
    state.videoChunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) state.videoChunks.push(e.data); };
    rec.start(1000);
    state.videoRecorder = rec;
    const vt = state.videoTake && state.videoTake.startedAt === state.startedAt ? state.videoTake : { startedAt: state.startedAt, list: [] };
    Object.assign(vt, { stream: Math.random().toString(36).slice(2, 12), cut: 0, seq: 0, fromMs: Math.max(0, serverNow() - state.startedAt) });
    state.videoTake = vt;
    clearInterval(videoPieceTimer);
    videoPieceTimer = setInterval(videoPiece, PIECE_MS);
  }
  let videoPieceTimer = null;
  function videoPiece() {
    const vt = state.videoTake;
    const rec = state.videoRecorder;
    const chunks = state.videoChunks;
    if (!vt || !rec || !state.recording || chunks.length <= vt.cut) return;
    const blob = new Blob(chunks.slice(vt.cut), { type: (rec.mimeType || 'video/webm').split(';')[0] });
    vt.cut = chunks.length;
    vt.list.push({ blob, stream: vt.stream, seq: vt.seq++, endMs: Math.max(0, serverNow() - state.startedAt), id: null });
    videoSend(vt);
  }
  let videoSending = null;
  function videoSend(vt) {
    if (!videoSending) videoSending = videoPieces(vt).finally(() => { videoSending = null; });
    return videoSending;
  }
  async function videoPieces(vt) {
    for (const p of vt.list) {
      if (p.id || !state.recording || vt.startedAt !== state.startedAt) continue;
      try {
        const out = await upload(p.blob, {
          to: `${cfg.basePath}/rooms/${cfg.code}/tracks?t=${encodeURIComponent(cfg.token)}`,
          headers: { 'x-studio-kind': 'piece', 'x-studio-lane': 'video', 'x-studio-stream': p.stream, 'x-studio-seq': String(p.seq), 'x-studio-from-ms': String(Math.round(vt.fromMs)), 'x-studio-offset-ms': String(Math.round(p.endMs)) },
        });
        p.id = out.mediaId;
        p.blob = null;
      } catch { break; }
    }
  }
  async function earlierVideo({ recId, current }) {
    let list = [];
    try {
      const r = await fetch(`${cfg.basePath}/rooms/${cfg.code}/my-pieces?t=${encodeURIComponent(cfg.token)}&lane=video${recQuery(recId)}`);
      if (r.ok) list = (await r.json()).pieces || [];
    } catch { return; }
    const streams = new Map();
    for (const x of list) {
      if (!x.stream || x.stream === current) continue;
      if (!streams.has(x.stream)) streams.set(x.stream, []);
      streams.get(x.stream).push(x);
    }
    for (const got of streams.values()) {
      got.sort((a, b) => a.seq - b.seq);
      const blobs = [];
      for (const x of got) {
        try {
          const r = await fetch(`${cfg.basePath}/rooms/${cfg.code}/my-pieces/${encodeURIComponent(x.id)}?t=${encodeURIComponent(cfg.token)}`);
          if (!r.ok) break;
          blobs.push(await r.blob());
        } catch { break; }
      }
      if (!blobs.length) continue;
      const fromMs = got[0].fromMs;
      const kind = /mp4/.test(got[0].mime || '') ? 'video/mp4' : 'video/webm';
      const toMs = got[blobs.length - 1].offsetMs;
      try {
        await upload(new Blob(blobs, { type: kind }), {
          to: `${cfg.basePath}/rooms/${cfg.code}/video?t=${encodeURIComponent(cfg.token)}${recQuery(recId)}`,
          headers: { 'x-studio-part': 'earlier', 'x-studio-from-ms': String(Math.round(fromMs || 0)), 'x-studio-to-ms': String(Math.round(toMs || 0)) },
        });
      } catch { }
    }
  }

  function stopTake(recordingId, stoppedAt) {
    if (!state.recording) return;
    state.recording = false;
    state.takeDurationMs = stoppedAt && state.startedAt ? Math.max(0, stoppedAt - state.startedAt) : takeT();
    state.recordingId = recordingId || null;
    const take = { recId: state.recordingId, durationMs: state.takeDurationMs, mix: null, video: undefined };
    delete document.querySelector('.studio').dataset.recording;
    stopShortfall();
    setStatus(tmSay('In the room'));
    const files = $('take-files');
    if (files && !isProducer) files.hidden = false;
    for (const p of state.peers.values()) if (p.seat !== 'producer' && p.admitted && !p.demo) state.uploads.set(p.id, 'waiting');
    if (!isProducer) state.myUpload = state.myUpload === 'none' && !window.MediaRecorder ? 'none' : 'waiting';
    if (state.myUpload === 'none') send({ type: 'uploaded', mediaId: null, none: true });
    renderRecord();
    renderUploads();
    stopTakeVoice(take);
    if (!isHost) return;
    stopTakeHost(take);
    renderMarks();
    pollRecord();
  }

  function stopTakeVoice(take) {
    if (state.recorder && state.recorder.state !== 'inactive') {
      const rec = state.recorder;
      const chunks = state.chunks;
      const { piece, take: pieces } = laneEnd(lanes.voice);
      const startedAt = state.startedAt;
      const began = Math.max(0, (state.recorderStartedServerT || startedAt) - startedAt);
      rec.onstop = () => {
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        const seconds = Math.max(0, take.durationMs - began) / 1000;
        const byGraph = state.graphClock ? state.graphClock.rendered() : null;
        const carry = state.deliveredCarry || 0;
        const holes = holesIn(seconds);
        const finish = (byMic) => {
          let delivered = typeof holes === 'number' ? seconds - holes
            : typeof byMic === 'number' ? byMic + carry : null;
          if (typeof byGraph === 'number') delivered = delivered === null ? byGraph : Math.min(delivered, byGraph);
          const said = STEADY.shortfall(state.name, seconds, delivered);
          state.short = said;
          if (said) { state.shortSeconds = said.seconds; send({ type: 'short', seconds: said.seconds }); }
          renderUploads();
          state.lastTrack = { blob, shortMs: said ? Math.round(said.missing * 1000) : 0, recId: take.recId, offset: piece.offsetMs === null ? began : piece.offsetMs, durationMs: take.durationMs, pieces };
          uploadTrack(state.lastTrack);
        };
        const read = state.delivery && state.delivery.settled();
        if (read && read.then) read.then(finish, () => finish(null)); else finish(null);
      };
      rec.stop();
    }
  }

  function stopTakeHost(take) {
    const mixReady = new Promise((resolve) => {
      const { rec, piece, take: pieces } = laneEnd(lanes.mix);
      if (!rec || rec.state === 'inactive') return resolve(null);
      rec.onstop = () => {
        const blob = new Blob(piece.chunks, { type: rec.mimeType || 'audio/webm' });
        laneParts(lanes.mix, { take: pieces, blob, offsetMs: piece.offsetMs || 0, recId: take.recId, durationMs: take.durationMs })
          .then((whole) => resolve(whole), () => resolve(blob));
      };
      rec.stop();
    });
    clearInterval(videoPieceTimer);
    const current = state.videoTake && state.videoTake.stream;
    const videoReady = new Promise((resolve) => {
      const rec = state.videoRecorder;
      if (!rec || rec.state === 'inactive') return resolve(null);
      const chunks = state.videoChunks;
      rec.onstop = () => resolve(new Blob(chunks, { type: (rec.mimeType || 'video/webm').split(';')[0] }));
      rec.stop();
    });
    const earlierReady = state.wantVideo ? earlierVideo({ recId: take.recId, current }) : Promise.resolve();
    Promise.all([videoReady, earlierReady]).then(([blob]) => { state.lastVideo = { blob, recId: take.recId, durationMs: take.durationMs }; return uploadVideo(state.lastVideo); })
      .then(() => mixReady)
      .then((blob) => uploadMix(blob, take))
      .then(() => sendUnsent());
  }

  async function upload(blob, { to, headers = {} }) {
    const type = String(blob.type || 'application/octet-stream').split(';')[0];
    const r = await fetch(to, { method: 'POST', headers: { ...headers, 'Content-Type': type }, body: blob });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
    return r.json();
  }

  async function earlierPieces(recId, have = new Set(), lane = 'voice') {
    try {
      const r = await fetch(`${cfg.basePath}/rooms/${cfg.code}/my-pieces?t=${encodeURIComponent(cfg.token)}&lane=${lane}${recId ? `&rec=${encodeURIComponent(recId)}` : ''}`);
      if (!r.ok) return [];
      const list = (await r.json()).pieces || [];
      const out = [];
      for (const x of list) {
        if (have.has(x.id)) continue;
        const got = await fetch(`${cfg.basePath}/rooms/${cfg.code}/my-pieces/${encodeURIComponent(x.id)}?t=${encodeURIComponent(cfg.token)}`);
        if (got.ok) out.push({ blob: await got.blob(), offsetMs: x.offsetMs, id: x.id });
      }
      return out;
    } catch { return []; }
  }

  let unsentP = null;
  function sendUnsent() {
    if (!isHost || !window.TalkmorphicSplice) return Promise.resolve();
    if (!unsentP) unsentP = buildUnsent().finally(() => { unsentP = null; });
    return unsentP;
  }
  async function buildUnsent() {
    const q = `t=${encodeURIComponent(cfg.token)}`;
    let voices = [];
    try {
      const r = await fetch(`${cfg.basePath}/rooms/${cfg.code}/unsent?${q}`);
      if (r.ok) voices = (await r.json()).voices || [];
    } catch { return; }
    for (const v of voices) {
      const ownTake = (state.lastTrack && state.lastTrack.recId === v.rec) || (state.recordingId === v.rec && state.myUpload && state.myUpload !== 'none');
      if (v.mine && ownTake) continue;
      try {
        const parts = [];
        for (const x of v.pieces) {
          const got = await fetch(`${cfg.basePath}/rooms/${cfg.code}/my-pieces/${encodeURIComponent(x.id)}?${q}`);
          if (!got.ok) throw new Error(got.status);
          parts.push({ blob: await got.blob(), offsetMs: x.offsetMs });
        }
        const made = await window.TalkmorphicSplice.assemble(parts, { untilMs: v.durationMs });
        if (!made || !made.blob || !made.blob.size) continue;
        await upload(made.blob, {
          to: `${cfg.basePath}/rooms/${cfg.code}/tracks?${q}${recQuery(v.rec)}`,
          headers: { 'x-studio-kind': 'file', 'x-studio-for': v.peer },
        });
      } catch { }
    }
  }

  const recQuery = (rec) => (rec ? `&rec=${encodeURIComponent(rec)}` : '');

  async function uploadTrack({ blob, shortMs = 0, recId, offset = 0, durationMs = 0, pieces = null }) {
    state.myUpload = 'uploading';
    renderUploads();
    const to = `${cfg.basePath}/rooms/${cfg.code}/tracks?t=${encodeURIComponent(cfg.token)}${recQuery(recId)}`;
    const headers = {
      ...upHeader(),
      'x-studio-short-ms': String(Math.max(0, Math.round(shortMs))),
    };
    try {
      const file = await laneParts(lanes.voice, { take: pieces, blob, offsetMs: offset, recId, durationMs });
      if (state.leavingAfterUpload) {
        const out = await upload(blob, { to, headers: { ...headers, 'x-studio-kind': 'piece', 'x-studio-lane': 'voice', 'x-studio-offset-ms': String(Math.round(offset)) } });
        if (pieces) pieces.list.push({ blob, offsetMs: offset, id: out.mediaId });
      }
      const out = await upload(file, { to, headers: { ...headers, 'x-studio-kind': 'file' } });
      state.myUpload = 'done';
      state.myMediaId = out.mediaId;
      send({ type: 'uploaded', mediaId: out.mediaId });
      if (!isHost) setStatus(tmSay('Done'));
      if (state.leavingAfterUpload) {
        state.leavingAfterUpload = false;
        const words = state.leaveWords;
        state.leaveWords = '';
        leaveRoom(words || tmSay('Recording saved. Your link still works.'));
      }
    } catch (e) {
      state.myUpload = 'failed';
      problem(tmSay('Upload failed ({reason}). Keep this tab open and Retry.', { reason: e.message }));
      renderUploads();
      return;
    }
    renderUploads();
  }

  async function uploadVideo({ blob, recId, durationMs }) {
    if (!blob || !blob.size) { state.videoUpload = 'none'; renderUploads(); return; }
    state.videoUpload = 'uploading';
    renderUploads();
    try {
      const out = await upload(blob, {
        to: `${cfg.basePath}/rooms/${cfg.code}/video?t=${encodeURIComponent(cfg.token)}${recQuery(recId)}`,
        headers: { 'x-studio-duration-ms': String(Math.round(durationMs || 0)) },
      });
      state.videoMediaId = out.mediaId;
      state.videoUpload = 'done';
    } catch (e) {
      state.videoUpload = 'failed';
      problem(tmSay('Video upload failed ({reason}). Audio is saved.', { reason: e.message }));
    }
    renderUploads();
  }

  let pollTimer = null;
  async function pollRecord() {
    if (!state.recordingId) return;
    try {
      const r = await fetch(`${cfg.basePath}/recordings/${encodeURIComponent(state.recordingId)}?t=${encodeURIComponent(cfg.token)}`);
      if (r.ok) {
        const rec = await r.json();
        state.record = rec;
        for (const t of rec.tracks) if (t.mediaId && t.peerId !== state.peerId) state.uploads.set(t.peerId, 'done');
        renderUploads();
        if (rec.tracks.every((t) => t.mediaId)) return;
      }
    } catch {}
    pollTimer = setTimeout(pollRecord, 3000);
  }

  async function uploadMix(blob, take) {
    if (!blob || !blob.size) { state.mixUpload = 'none'; renderUploads(); return; }
    state.lastMix = { blob, take };
    state.mixUpload = 'uploading';
    renderUploads();
    try {
      await upload(blob, {
        to: `${cfg.basePath}/rooms/${cfg.code}/mix?t=${encodeURIComponent(cfg.token)}${recQuery(take.recId)}`,
        headers: { 'x-studio-duration-ms': String(Math.round(take.durationMs || 0)) },
      });
      state.mixUpload = 'done';
    } catch (e) {
      state.mixUpload = 'failed';
      problem(tmSay('Mix upload failed ({reason}). Voices are saved.', { reason: e.message }));
    }
    renderUploads();
  }

  let previewTimer = null;
  function sendPreviews() {
    if (previewTimer) return;
    const c = document.createElement('canvas');
    c.width = 192; c.height = 108;
    previewTimer = setInterval(() => {
      if (state.admitted || !state.ws || state.ws.readyState > 1) { clearInterval(previewTimer); previewTimer = null; return; }
      const v = $('self-view');
      if (!v || !state.camOn || !state.camStream || !v.videoWidth) return;
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      send({ type: 'preview', image: c.toDataURL('image/jpeg', 0.6) });
    }, 1000);
  }

  function seatWord(s) { return s === 'host' ? tmSay('main host') : s === 'producer' ? tmSay('producer') : tmSay('host'); }
  function everyone() {
    const me = { id: state.peerId, name: state.name || tmSay('You'), seat: cfg.seat, ready: true, admitted: true, me: true };
    return [me, ...[...state.peers.values()].filter((p) => p.admitted)];
  }

  function renderPeople() {
    renderMuteAll();
    const hereKey = [...state.peers.values()].filter((p) => p.admitted && p.seatId).map((p) => p.seatId).sort().join();
    if (hereKey !== state.seatsHere) { state.seatsHere = hereKey; renderSeats(); }
    if (state.inRoom) renderTiles();
    const others = renderArrived();
    updateStart();
    renderLiveList(others);
  }

  function renderArrived() {
    const arrived = $('arrived');
    const others = [...state.peers.values()];
    if (arrived) arrived.innerHTML = '';
    for (const p of arrived ? others : []) {
      const li = document.createElement('li');
      li.className = p.admitted ? 'ready' : p.ready ? 'knocking' : '';
      li.innerHTML = '<span class="dot"></span><span class="n"></span> <span class="seat"></span><span class="door"></span>';
      li.querySelector('.n').textContent = p.name || tmSay('Someone');
      li.querySelector('.seat').textContent = p.admitted ? seatWord(p.seat) : p.ready ? tmSay('ready') : tmSay('getting ready');
      if (isHost && p.seat !== 'host' && !p.admitted) {
        if (p.ready && p.seat === 'guest') li.insertBefore(previewImg(p), li.querySelector('.door'));
        const door = li.querySelector('.door');
        door.innerHTML = `<button type="button" class="btn-tiny" data-admit>${tmSay('Admit')}</button>`
          + `<button type="button" class="btn-tiny" data-refuse>${tmSay('Refuse')}</button>`;
        door.querySelector('[data-admit]').onclick = () => send({ type: 'admit', peer: p.id });
        door.querySelector('[data-refuse]').onclick = () => send({ type: 'refuse', peer: p.id });
      }
      arrived.appendChild(li);
    }
    if (arrived && !others.length) {
      const li = document.createElement('li');
      li.textContent = isHost ? tmSay('No guests yet') : tmSay('Waiting for main host');
      arrived.appendChild(li);
    }
    return others;
  }

  function renderLiveList(others) {
    const ul = $('people');
    if (!ul) return;
    const seen = new Set();
    for (const p of everyone()) {
      if (!p.id) continue;
      seen.add(p.id);
      let li = ul.querySelector(`[data-peer="${p.id}"]`);
      if (!li) li = addPersonRow(ul, p);
      updatePersonRow(li, p);
    }
    if (isHost) renderDoorRows(ul, others, seen);
    for (const li of [...ul.children]) if (!seen.has(li.dataset.peer)) li.remove();
    const count = $('people-count');
    if (count) count.textContent = String(everyone().filter((p) => p.id).length);
  }

  function addPersonRow(ul, p) {
    const li = document.createElement('li');
    li.className = 'person';
    li.dataset.peer = p.id;
    li.innerHTML = `<span class="person-name"><span class="n"></span><span class="seat"></span></span>
      <div class="meter" aria-hidden="true"><div class="meter-fill" data-meter="${p.id}"></div></div>
      <span class="person-tools"></span>`;
    ul.appendChild(li);
    if (p.me && state.micAnalyser) addMeter('me', state.micAnalyser, li.querySelector('.meter-fill'));
    const e = voiceOf(p.id);
    if (e && e.analyser) addMeter(p.id, e.analyser, li.querySelector('.meter-fill'));
    if (canDirect && p.seat !== 'producer') buildTools(li, p.id, p.me, p.seat);
    return li;
  }

  function updatePersonRow(li, p) {
    li.querySelector('.n').textContent = p.me ? (state.name || tmSay('You')) : (p.name || tmSay('Someone'));
    const co = p.me ? Boolean(cfg.coHost || state.coHost) : !!(state.peers.get(p.id) || {}).coHost;
    li.querySelector('.seat').textContent = co ? tmSay('co-host') : seatWord(p.seat);
    const coBtn = li.querySelector('[data-cohost]');
    if (coBtn) {
      coBtn.classList.toggle('on', co);
      coBtn.setAttribute('aria-pressed', co ? 'true' : 'false');
      setTip(coBtn, co ? tmSay('Remove co-host') : tmSay('Make co-host'), PT.coHost);
    }
    const c = state.controls[p.id] || {};
    li.classList.toggle('muted', !!c.muted);
    li.classList.toggle('hand', !!(state.peers.get(p.id) || {}).hand);
    const muteBtn = li.querySelector('[data-mute]');
    if (muteBtn) { muteBtn.classList.toggle('on', !!c.muted); setTip(muteBtn, c.muted ? tmSay('Unmute') : tmSay('Mute'), c.muted ? PT.micOff : PT.mic); }
    const cleanBtn = li.querySelector('[data-noise]');
    if (cleanBtn) { const off = c.noise === false; cleanBtn.classList.toggle('on', off); setTip(cleanBtn, off ? tmSay('Start Noise Cleaning') : tmSay('Stop Noise Cleaning'), PT.clean); }
    const lvl = li.querySelector('[data-level]');
    if (lvl && document.activeElement !== lvl) lvl.value = c.level ?? 1;
    const spot = li.querySelector('[data-spot]');
    if (spot) {
      const lit = state.look.spotlight === p.id;
      spot.classList.toggle('on', lit);
      spot.setAttribute('aria-pressed', lit ? 'true' : 'false');
    }
    const scr = li.querySelector('[data-screener]');
    if (scr) {
      const on = !!(state.peers.get(p.id) || {}).screener;
      scr.classList.toggle('on', on);
      scr.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    const mod = li.querySelector('[data-moderator]');
    if (mod) {
      const on = !!(state.peers.get(p.id) || {}).moderator;
      mod.classList.toggle('on', on);
      mod.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    const lower = li.querySelector('[data-lower]');
    if (lower) lower.hidden = !(state.peers.get(p.id) || {}).hand;
    const colours = li.querySelector('.person-colours');
    if (colours) markSwatch(colours, (state.peers.get(p.id) || {}).colour || '');
    const sh = li.querySelector('[data-sharer]');
    if (sh) {
      const on = !!state.share.allowed[p.id];
      sh.classList.toggle('on', on);
      sh.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function renderDoorRows(ul, others, seen) {
    for (const p of others) {
      if (p.admitted || !p.ready || p.seat !== 'guest') continue;
      const key = 'door-' + p.id;
      seen.add(key);
      let li = ul.querySelector(`[data-peer="${key}"]`);
      if (!li) {
        li = document.createElement('li');
        li.className = 'person knocking';
        li.dataset.peer = key;
        li.innerHTML = `<span class="person-name"><span class="n"></span><span class="seat">${tmSay('Waiting')}</span></span><span></span>
          <span class="person-tools"><button type="button" class="btn-tiny" data-admit>${tmSay('Admit')}</button>
          <button type="button" class="btn-tiny" data-refuse>${tmSay('Refuse')}</button></span>`;
        li.querySelector('[data-admit]').onclick = () => send({ type: 'admit', peer: p.id });
        li.querySelector('[data-refuse]').onclick = () => send({ type: 'refuse', peer: p.id });
        li.insertBefore(previewImg(p), li.querySelector('.person-tools'));
        ul.appendChild(li);
      }
      li.querySelector('.n').textContent = p.name || tmSay('Someone');
    }
  }

  function previewImg(p) {
    const img = document.createElement('img');
    img.className = 'knock-preview';
    img.dataset.preview = p.id;
    img.width = 96; img.height = 54;
    img.alt = p.name || tmSay('Guest');
    const still = state.previews.get(p.id);
    if (still) img.src = still; else img.hidden = true;
    return img;
  }

  const svg = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const MIC = '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>';
  const PT = {
    mic: svg(MIC),
    micOff: svg(MIC + '<path d="M4 4l16 16"/>'),
    bell: svg('<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>'),
    clean: svg('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 17v4M17 19h4"/>'),
    spot: svg('<rect x="3" y="4" width="18" height="10" rx="1.5"/><rect x="3" y="16" width="5" height="4" rx="1.2"/><rect x="9.5" y="16" width="5" height="4" rx="1.2"/><rect x="16" y="16" width="5" height="4" rx="1.2"/>'),
    screen: svg('<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8.5 20.5h7M12 17v3.5"/>'),
    shield: svg('<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/>'),
    onScreen: svg('<rect x="2.5" y="4" width="19" height="14" rx="2"/><path d="M6 14h12"/>'),
    handDown: svg('<path d="M12 4v12M7 11l5 5 5-5M5 20h14"/>'),
    palette: svg('<path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.8 1.6-1.6 0-.5-.2-.9-.5-1.2-.3-.4-.5-.8-.5-1.3 0-.9.8-1.6 1.6-1.6H16a5 5 0 0 0 5-5c0-4-4-7.3-9-7.3z"/><circle cx="7.5" cy="11.5" r="1.2"/><circle cx="10.5" cy="7.5" r="1.2"/><circle cx="15" cy="7.8" r="1.2"/>'),
    remove: svg('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M17 11h5"/>'),
    block: svg('<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>'),
    tick: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
    coHost: svg('<circle cx="8.5" cy="8" r="3"/><circle cx="16.5" cy="9" r="2.5"/><path d="M2.5 19.5a6 6 0 0 1 12 0M14.5 19.5a5 5 0 0 1 7-4.6"/>'),
  };
  function setTip(btn, words, icon) {
    btn.dataset.tip = words;
    btn.setAttribute('aria-label', words);
    if (btn._icon !== icon) { btn.innerHTML = icon; btn._icon = icon; }
  }

  function buildTools(li, peerId, isMe, seat) {
    const tools = li.querySelector('.person-tools');
    const pb = (attr, tip, icon, extra = '') => `<button type="button" class="btn-quiet pt-icon" ${attr} data-tip="${tip}" aria-label="${tip}"${extra}>${icon}</button>`;
    tools.innerHTML = `
      ${isMe ? '' : `${pb('data-mute', tmSay('Mute'), PT.mic)}
      <input type="range" data-level min="0" max="2" step="0.05" value="1" data-tip="${tmSay('Level')}" aria-label="${tmSay('Level')}">
      ${pb('data-cue', tmSay('Cue'), PT.bell)}`}
      ${pb('data-noise', tmSay('Stop Noise Cleaning'), PT.clean)}
      ${isHost ? pb('data-spot', tmSay('Spotlight'), PT.spot, ' aria-pressed="false"') : ''}
      ${isHost && !isMe ? pb('data-sharer', tmSay('Allow Screen Share'), PT.screen, ' aria-pressed="false"') : ''}
      ${isHost && !isMe && seat === 'guest' ? pb('data-screener', tmSay('Allow Chat on Screen'), PT.onScreen, ' aria-pressed="false"') : ''}
      ${isHost && !isMe && seat === 'guest' ? pb('data-moderator', tmSay('Chat Moderator'), PT.shield, ' aria-pressed="false"') : ''}
      ${isHost && !cfg.coHost && !isMe && seat === 'guest' ? pb('data-cohost', tmSay('Make co-host'), PT.coHost, ' aria-pressed="false"') : ''}
      ${isHost && !isMe ? `${pb('data-lower', tmSay('Lower Hand'), PT.handDown, ' hidden')}
      ${pb('data-colour-for', tmSay('Banner Colour'), PT.palette, ' aria-expanded="false"')}
      ${pb('data-remove', tmSay('Remove. They can rejoin with their link.'), PT.remove)}
      ${pb('data-block-person', tmSay('Block. Their link stops working.'), PT.block)}
      <span class="person-colours" hidden role="group" aria-label="${tmSay('Banner colour')}"></span>` : ''}`;
    if (demoIds.has(peerId)) for (const b of tools.querySelectorAll('[data-cue],[data-noise],[data-sharer],[data-screener],[data-moderator],[data-cohost],[data-lower],[data-remove],[data-block-person]')) b.remove();
    wirePersonVerbs(tools, peerId);
    wirePersonRemoval(tools, peerId);
  }

  function wirePersonVerbs(tools, peerId) {
    const mute = tools.querySelector('[data-mute]');
    if (mute) mute.onclick = () => {
      const c = state.controls[peerId] || { muted: false };
      send({ type: 'control', peer: peerId, muted: !c.muted });
    };
    const lvl = tools.querySelector('[data-level]');
    if (lvl) lvl.oninput = (e) => send({ type: 'control', peer: peerId, level: Number(e.target.value) });
    const cue = tools.querySelector('[data-cue]');
    if (cue) cue.onclick = () => send({ type: 'control', peer: peerId, cue: true });
    const clean = tools.querySelector('[data-noise]');
    if (clean) clean.onclick = () => {
      const c = state.controls[peerId] || {};
      send({ type: 'control', peer: peerId, noise: c.noise === false });
    };
    const spot = tools.querySelector('[data-spot]');
    if (spot) spot.onclick = () => {
      const on = state.look.spotlight === peerId;
      send({ type: 'look', layout: 'spotlight', spotlight: on ? null : peerId });
    };
    const coHost = tools.querySelector('[data-cohost]');
    if (coHost) coHost.onclick = () => send({ type: 'co-host', peer: peerId, on: !coHost.classList.contains('on') });
    const screener = tools.querySelector('[data-screener]');
    if (screener) screener.onclick = () => send({ type: 'chat-screen-allow', peer: peerId, allowed: !screener.classList.contains('on') });
    const moderator = tools.querySelector('[data-moderator]');
    if (moderator) moderator.onclick = () => {
      send({ type: 'moderate-allow', peer: peerId, allowed: !moderator.classList.contains('on') });
    };
    const sharer = tools.querySelector('[data-sharer]');
    if (sharer) sharer.onclick = () => {
      const on = sharer.classList.contains('on');
      send({ type: 'share-allow', peer: peerId, allowed: !on });
    };
  }

  function wirePersonRemoval(tools, peerId) {
    const lower = tools.querySelector('[data-lower]');
    if (lower) lower.onclick = () => send({ type: 'lower-hand', peer: peerId });
    const colourFor = tools.querySelector('[data-colour-for]');
    const colours = tools.querySelector('.person-colours');
    if (colourFor && colours) {
      for (const colour of PALETTE) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'swatch';
        b.style.background = colour;
        b.dataset.colour = colour;
        b.setAttribute('aria-label', tmSay('Banner colour {colour}', { colour }));
        b.onclick = () => send({ type: 'my-colour', peer: peerId, colour });
        colours.appendChild(b);
      }
      colourFor.onclick = () => {
        colours.hidden = !colours.hidden;
        colourFor.classList.toggle('on', !colours.hidden);
        colourFor.setAttribute('aria-expanded', colours.hidden ? 'false' : 'true');
      };
    }
    const remove = tools.querySelector('[data-remove]');
    if (remove) remove.onclick = () => send({ type: 'remove', peer: peerId });
    const block = tools.querySelector('[data-block-person]');
    if (block) {
      let armedUntil = 0;
      const blockTip = block.dataset.tip;
      block.onclick = () => {
        if (Date.now() < armedUntil) { armedUntil = 0; send({ type: 'block-person', peer: peerId }); return; }
        armedUntil = Date.now() + 4000;
        block.classList.add('armed');
        setTip(block, tmSay('Press Again'), PT.tick);
        setTimeout(() => { if (Date.now() >= armedUntil) { block.classList.remove('armed'); setTip(block, blockTip, PT.block); } }, 4100);
      };
    }
  }

  const adPicture = () => (state.look && state.look.ad) || (cfg.look && cfg.look.ad) || '';
  function renderAdButton() {
    const btn = $('hp-ad');
    if (!btn) return;
    const has = !!adPicture();
    btn.setAttribute('aria-disabled', has ? 'false' : 'true');
    btn.classList.toggle('is-off', !has);
    const words = has ? tmSay('Show ad for 18 seconds') : tmSay('No ad. Add one in Settings');
    btn.dataset.tip = words;
    btn.setAttribute('aria-label', words);
  }
  function renderLook() {
    renderTiles();
    renderBanner();
    renderAdButton();
    const panel = $('host-panel') && document.querySelector('.session');
    if (!panel) return;
    for (const chip of panel.querySelectorAll('[data-layout]')) { const on = chip.dataset.layout === state.look.layout; chip.classList.toggle('on', on); chip.setAttribute('aria-pressed', on ? 'true' : 'false'); }
    const b = state.look.backdrop || {};
    const picture = b.kind === 'picture';
    paintBackdrop(b);
    for (const btn of panel.querySelectorAll('[data-style]')) btn.setAttribute('aria-pressed', btn.dataset.style === (b.kind === 'pattern' ? 'pattern' : 'colour') ? 'true' : 'false');
    if ($('backdrop-styles')) $('backdrop-styles').hidden = picture || !cfg.logo;
    if ($('backdrop-kind-colour')) $('backdrop-kind-colour').setAttribute('aria-pressed', picture ? 'false' : 'true');
    if ($('backdrop-kind-picture')) $('backdrop-kind-picture').setAttribute('aria-pressed', picture ? 'true' : 'false');
    if ($('backdrop-colour-tools')) $('backdrop-colour-tools').hidden = picture;
    const pic = $('backdrop-picture');
    if (pic) { pic.hidden = !picture; if (document.activeElement !== pic) pic.value = picture ? b.value : ''; }
    const hex = $('backdrop-hex');
    if (hex && document.activeElement !== hex && !picture) hex.value = b.value || '';
    markSwatch($('backdrop-swatches'), picture ? '' : b.value);
    const t = state.look.title || {};
    const on = $('title-on');
    if (on) { on.checked = t.show === true; on.setAttribute('aria-checked', String(on.checked)); }
    const ti = $('title-image');
    if (ti && document.activeElement !== ti) ti.value = [...ti.options].some((o) => o.value === t.image) ? t.image : 'none';
    const tt = $('title-text');
    if (tt && document.activeElement !== tt) tt.value = t.text || '';
    const th = $('title-hex');
    if (th && document.activeElement !== th) th.value = t.colour || TITLE_COLOUR;
    markSwatch($('title-swatches'), t.colour || TITLE_COLOUR);
  }
  const roomPicture = (id) => `${cfg.basePath}/rooms/${encodeURIComponent(cfg.code)}/picture/${encodeURIComponent(id)}?t=${encodeURIComponent(cfg.token)}`;
  function paintBackdrop(b) {
    const frame = $('frame');
    if (!frame) return;
    const colour = /^#[0-9a-fA-F]{6}$/.test(String(b.value || '')) ? b.value : '#09090b';
    frame.style.background = b.kind === 'picture' && b.value ? `#09090b url("${roomPicture(b.value)}") center / cover no-repeat` : colour;
    const layer = $('bd-pattern');
    if (layer) {
      const on = b.kind === 'pattern' && !!cfg.logo;
      layer.hidden = !on;
      if (on) layer.style.backgroundImage = `url("${roomPicture(cfg.logo)}")`;
    }
  }
  function markSwatch(box, colour) {
    if (!box) return;
    for (const sw of box.querySelectorAll('.swatch')) sw.classList.toggle('active', String(sw.dataset.colour).toLowerCase() === String(colour || '').toLowerCase());
  }

  function renderBanners() {
    for (const b of document.querySelectorAll('[data-banners]')) b.classList.toggle('on', b.dataset.banners === state.banners.mode);
    markSwatch($('banner-swatches'), state.banners.mode === 'one' ? state.banners.colour : '');
    const bh = $('banner-hex');
    if (bh && document.activeElement !== bh && state.banners.mode === 'one') bh.value = state.banners.colour || '';
    const mine = $('my-colours');
    if (mine) mine.hidden = state.banners.mode !== 'guests';
    const barBtn = $('my-colour-btn');
    if (barBtn) {
      barBtn.hidden = state.banners.mode !== 'guests';
      if (barBtn.hidden && $('my-colour-pop')) $('my-colour-pop').hidden = true;
    }
  }

  function renderShare() {
    const btn = $('share');
    if (!btn) return;
    const mayShare = isHost || !!state.share.allowed[state.peerId];
    const mine = state.share.sharing === state.peerId;
    const someoneElse = state.share.sharing && !mine;
    btn.disabled = !mayShare || someoneElse;
    btn.classList.toggle('on', mine);
    const words = mine ? tmSay('Stop Sharing') : someoneElse ? tmSay('Screen in use') : mayShare ? tmSay('Share Screen') : tmSay('Sharing not allowed');
    btn.dataset.tip = words;
    btn.setAttribute('aria-label', words);
  }

  function renderSeats() {
    const ul = $('seats');
    if (!ul) return;
    ul.innerHTML = '';
    const here = new Set([...state.peers.values()].filter((p) => p.admitted && p.seatId).map((p) => p.seatId));
    for (const s of state.seats) {
      if (here.has(s.id)) continue;
      const li = document.createElement('li');
      li.className = s.withdrawn ? 'gone' : '';
      li.innerHTML = '<span class="s-name"></span><span class="s-state"></span><span class="s-tools"></span>';
      li.querySelector('.s-name').textContent = s.name || tmSay('A host');
      li.querySelector('.s-state').textContent = s.withdrawn ? tmSay('withdrawn') : tmSay('link made');
      if (!s.withdrawn) {
        const tools = li.querySelector('.s-tools');
        tools.innerHTML = `<button type="button" class="btn-tiny" data-copy data-tip="${tmSay('Copy')}" aria-label="${tmSay('Copy')}">${tmSay('Copy')}</button>`
          + `<button type="button" class="btn-tiny" data-drop data-tip="${tmSay('Remove')}" aria-label="${tmSay('Remove')}">${tmSay('Remove')}</button>`
          + '<span class="inline-mark"></span>';
        tools.querySelector('[data-copy]').onclick = async () => {
          const url = state.seatUrls && state.seatUrls[s.id];
          if (!url) { tools.querySelector('.inline-mark').textContent = tmSay('Made in another tab'); return; }
          try { await navigator.clipboard.writeText(url); flash(tools.querySelector('[data-copy]')); }
          catch { tools.querySelector('.inline-mark').textContent = url; }
        };
        tools.querySelector('[data-drop]').onclick = () => send({ type: 'seat-withdraw', id: s.id });
        const url = state.seatUrls && state.seatUrls[s.id];
        if (url) {
          const box = document.createElement('code');
          box.className = 's-link';
          box.textContent = url;
          li.appendChild(box);
        }
      }
      ul.appendChild(li);
    }
    if (!ul.children.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = tmSay('No links yet');
      ul.appendChild(li);
    }
  }

  function onSeatMade(m) {
    state.seatUrls = state.seatUrls || {};
    state.seatUrls[m.seat.id] = new URL(`${cfg.basePath}/r/${cfg.code}?t=${m.token}`, location.href).href;
    $('seat-name').value = '';
    renderSeats();
    const ul = $('seats');
    const row = [...ul.children].find((li) => li.querySelector('.s-name') && li.querySelector('.s-name').textContent === (m.seat.name || tmSay('A host')));
    const btn = row && row.querySelector('[data-copy]');
    if (btn) btn.click();
  }

  function onOpenLinkMade(m) {
    state.openLink = m.openLink;
    state.openUrl = new URL(`${cfg.basePath}/j/${cfg.code}?t=${m.token}`, location.href).href;
    renderOpenLink();
    copyOpen();
  }
  async function copyOpen(btn) {
    if (!state.openUrl) return;
    try { await navigator.clipboard.writeText(state.openUrl); flash(btn); }
    catch { $('copy-mark').textContent = state.openUrl; }
  }
  function renderOpenLink() {
    const live = $('open-live');
    if (!live) return;
    const o = state.openLink;
    const on = !!(o && !o.closed);
    live.hidden = !on;
    if ($('open-copy')) $('open-copy').hidden = !state.openUrl;
    if ($('open-url')) { $('open-url').hidden = !(on && state.openUrl); $('open-url').textContent = state.openUrl || ''; }
    if ($('open-make')) $('open-make').textContent = on ? tmSay('New Group Link') : tmSay('Group Link');
    if ($('open-limit')) $('open-limit').hidden = !!cfg.lasting;
    if ($('open-count')) {
      $('open-count').textContent = !o ? '' : o.closed
        ? tmSay('Closed')
        : tmSay('{used} of {limit} taken', { used: o.used, limit: o.limit });
    }
  }

  function renderMarks() {
    for (const id of ['marks']) {
      const ol = $(id);
      if (!ol) continue;
      state.markers.forEach((m, i) => {
        let li = ol.children[i];
        if (!li) {
          li = document.createElement('li');
          li.innerHTML = `<span class="t"></span><input type="text" maxlength="120" aria-label="${tmSay('Chapter title')}">`;
          const input = li.querySelector('input');
          let timer;
          input.oninput = () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
              send({ type: 'relabel', i: Number(li.dataset.i), label: input.value });
            }, 400);
          };
          ol.appendChild(li);
        }
        li.dataset.i = i;
        li.querySelector('.t').textContent = fmt(m.t);
        const input = li.querySelector('input');
        const isNote = m.kind === 'note';
        li.classList.toggle('note', isNote);
        input.placeholder = isNote ? tmSay('Note') : tmSay('Chapter {n}', { n: state.markers.slice(0, i + 1).filter((x) => x.kind !== 'note').length });
        input.setAttribute('aria-label', isNote ? tmSay('Note') : tmSay('Chapter title'));
        if (document.activeElement !== input && input.value !== (m.label || '')) input.value = m.label || '';
      });
      while (ol.children.length > state.markers.length) ol.lastChild.remove();
    }
  }

  function shortWords(peerId, name) {
    const seconds = state.shorts.get(peerId);
    return seconds ? STEADY.words(name, seconds).sentence : '';
  }

  function renderUploads() {
    const ul = $('uploads');
    if (!ul) return;
    const rows = [];
    if (!isProducer) rows.push({ name: state.name || tmSay('You'), st: state.myUpload || 'waiting', short: state.short ? state.short.mine : '' });
    for (const p of state.peers.values()) if (p.seat !== 'producer' && p.admitted && !p.demo) rows.push({ name: p.name || tmSay('Someone'), st: state.uploads.get(p.id) || 'waiting', short: shortWords(p.id, p.name) });
    if (state.record) for (const t of state.record.tracks) if (t.peerId !== state.peerId && !state.peers.has(t.peerId)) rows.push({ name: t.name || tmSay('Someone'), st: t.mediaId ? 'done' : 'left', short: shortWords(t.peerId, t.name) });
    if (isHost && state.videoUpload) rows.push({ name: tmSay('Video'), st: state.videoUpload });
    if (isHost && state.mixUpload) rows.push({ name: tmSay('Mix'), st: state.mixUpload });
    ul.innerHTML = '';
    for (const r of rows) {
      const li = document.createElement('li');
      li.innerHTML = '<span class="u-name"></span><span class="u-state"></span>';
      li.querySelector('.u-name').textContent = r.name;
      li.querySelector('.u-state').textContent = { waiting: tmSay('Uploading'), uploading: tmSay('Uploading'), done: tmSay('Uploaded'), failed: tmSay('Failed'), left: tmSay('Left'), none: tmSay('None') }[r.st] || r.st;
      ul.appendChild(li);
      if (r.short) {
        const note = document.createElement('li');
        note.className = 'u-short';
        note.textContent = r.short;
        ul.appendChild(note);
      }
    }
    if (state.myUpload === 'failed') {
      const li = document.createElement('li');
      li.innerHTML = `<button type="button" class="btn-quiet" id="retry">${tmSay('Retry Upload')}</button>`;
      li.querySelector('#retry').onclick = () => state.lastTrack && uploadTrack(state.lastTrack);
      ul.appendChild(li);
    }
    if (state.videoUpload === 'failed') {
      const li = document.createElement('li');
      li.innerHTML = `<button type="button" class="btn-quiet" id="retry-video">${tmSay('Retry Video')}</button>`;
      li.querySelector('#retry-video').onclick = () => state.lastVideo && uploadVideo(state.lastVideo).then(() => state.lastMix && uploadMix(state.lastMix.blob, state.lastMix.take));
      ul.appendChild(li);
    }
    if (state.mixUpload === 'failed') {
      const li = document.createElement('li');
      li.innerHTML = `<button type="button" class="btn-quiet" id="retry-mix">${tmSay('Retry Mix')}</button>`;
      li.querySelector('#retry-mix').onclick = () => state.lastMix && uploadMix(state.lastMix.blob, state.lastMix.take);
      ul.appendChild(li);
    }
  }

  function updateStart() {
    const btn = isHost ? $('start') : $('ready');
    if (!btn) return;
    const heard = !!state.micHeard;
    const named = !!(state.name || '').trim();
    btn.disabled = !heard;
    const np = $('name-problem');
    if (np) { const session = !named && !!state.nameAsked; np.textContent = session ? tmSay('Banner title needed') : ''; np.hidden = !session; }
    const why = $('start-why');
    if (why) why.textContent = heard ? '' : tmSay('Speak to turn on {button}.', { button: btn.textContent.trim() });
  }

  function nameReady() {
    if ((state.name || '').trim() || !$('my-name')) return true;
    state.nameAsked = true;
    updateStart();
    $('my-name').focus();
    return false;
  }

  let cueTimer;
  function showCue(text) {
    const c = $('cue');
    c.textContent = text; c.hidden = false;
    clearTimeout(cueTimer);
    cueTimer = setTimeout(() => { c.hidden = true; }, 6000);
  }

  function twoPress(btn, noteEl, armedKey, words, act) {
    const label = noteEl ? null : btn.querySelector('.ctl-word, span');
    const was = label && label.textContent;
    const disarm = () => { btn.classList.remove('armed'); if (noteEl) noteEl.textContent = ''; if (label) label.textContent = was; };
    btn.onclick = () => {
      const now = Date.now();
      if (now < state[armedKey]) { state[armedKey] = 0; disarm(); act(); return; }
      state[armedKey] = now + 4000;
      btn.classList.add('armed');
      if (noteEl) noteEl.textContent = words;
      if (label) label.textContent = words;
      setTimeout(() => { if (Date.now() >= state[armedKey]) disarm(); }, 4100);
    };
  }

  function stageNote(text) {
    const el = $('stage-note');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }
  const BACK_KEY = `talkmorphic.studio.back.${cfg.code}`;
  async function takeOver(token) {
    if (state.changingPage || typeof token !== 'string' || !token) return;
    state.changingPage = true;
    stageNote(tmSay('Main host disconnected. You are recording.'));
    try { sessionStorage.setItem(BACK_KEY, location.href); } catch { }
    if (state.recording && state.recorder) await flushLane(lanes.voice).catch(() => {});
    state.left = true;
    location.replace(`${cfg.basePath}/r/${encodeURIComponent(cfg.code)}?t=${encodeURIComponent(token)}`);
  }
  async function stepBack() {
    if (state.changingPage) return;
    state.changingPage = true;
    state.left = true;
    stageNote(tmSay('Main host returned.'));
    if (state.recording) {
      const jobs = [];
      if (state.recorder) jobs.push(flushLane(lanes.voice));
      if (lanes.mix.recorder) jobs.push(flushLane(lanes.mix));
      if (state.videoRecorder && state.videoTake) { videoPiece(); jobs.push(videoSend(state.videoTake)); }
      await Promise.all(jobs.map((j) => j.catch(() => {})));
    }
    let back = '';
    try { back = sessionStorage.getItem(BACK_KEY) || ''; } catch { back = ''; }
    try { if (back && new URL(back, location.href).origin !== location.origin) back = ''; } catch { back = ''; }
    if (back) { location.replace(back); return; }
    problem(tmSay('Main host returned. Reopen your link to rejoin.'));
  }
  function afterHandBack(lostAt) {
    const lostMs = Math.max(0, Number(lostAt) - state.startedAt);
    const lane = lanes.mix;
    if (lane.take) lane.take.list = lane.take.list.filter((p) => p.id || p.offsetMs + PIECE_MS <= lostMs);
    const old = lane.recorder;
    if (old && old.state !== 'inactive') {
      old.ondataavailable = null;
      old.onstop = null;
      laneOpen(lane);
      try { old.stop(); } catch { }
    }
    if (state.videoTake) state.videoTake.list = state.videoTake.list.filter((p) => p.id);
    const vrec = state.videoRecorder;
    if (vrec && vrec.state !== 'inactive') {
      vrec.ondataavailable = null;
      vrec.onstop = null;
      try { vrec.stop(); } catch { }
      startVideoRecorder();
    }
  }

  function shutOut(status, words) {
    state.left = true;
    for (const id of [...state.pcs.keys()]) closePc(id);
    for (const st of [state.micStream, state.camStream]) if (st) for (const t of st.getTracks()) t.stop();
    $('live').hidden = true;
    $('preflight').hidden = true;
    setStatus(status);
    problem(words);
  }

  function leaveRoom(words) {
    state.left = true;
    wasInRoom(false);
    try { state.ws.close(1000, 'left'); } catch { }
    for (const id of [...state.pcs.keys()]) closePc(id);
    for (const d of state.demo.values()) d.video.pause();
    if (state.micStream) for (const t of state.micStream.getTracks()) t.stop();
    if (state.camStream) for (const t of state.camStream.getTracks()) t.stop();
    document.querySelector('.studio').dataset.inRoom = '';
    state.inRoom = false;
    state.admitted = cfg.seat !== 'guest';
    $('live').hidden = true;
    $('preflight').hidden = false;
    const join = isHost ? $('start') : $('ready');
    if (join) { join.textContent = cfg.quick ? tmSay('Start Recording') : tmSay('Join Session'); join.disabled = false; }
    if ($('start-note')) $('start-note').textContent = '';
    updateStart();
    setStatus(tmSay('Left'));
    problem(words);
    previewHome();
    openMic().then(() => { if (state.camOn) return openCam(); }).catch(() => { });
    if (isHost && state.recordingId) afterClose();
  }

  function previewHome() {
    const v = $('self-view');
    const frame = document.querySelector('.preview-video-wrap');
    if (!v || !frame || v.parentNode === frame) return;
    v.classList.remove('tile-video', 'fit');
    v.style.display = '';
    v.style.transform = '';
    frame.prepend(v);
  }

  function afterClose() {
    const recId = state.recordingId;
    const settled = (v) => v === 'done' || v === 'none' || v === 'failed';
    if ($('see-recording-row')) $('see-recording-row').hidden = false;
    const wait = async () => {
      if (!settled(state.myUpload) || !settled(state.mixUpload)) { setTimeout(wait, 500); return; }
      if ([state.myUpload, state.mixUpload, state.videoUpload].includes('failed')) {
        problem(tmSay('Upload incomplete. Rejoin and Retry.'));
        return;
      }
      try { await fetch(`${cfg.basePath}/rooms/${encodeURIComponent(cfg.code)}/close?t=${encodeURIComponent(cfg.token)}${recQuery(recId)}`, { method: 'POST' }); } catch { }
    };
    wait();
  }
  function wireDevicePickers() {
    if ($('mic-pick')) $('mic-pick').onchange = (e) => openMic(e.target.value, true).catch(() => {});
    if ($('cam-pick')) $('cam-pick').onchange = (e) => { state.camOn = camWish(true); camSwitch(true); openCam(e.target.value, true); };
    if ($('cam-on')) $('cam-on').onchange = (e) => { state.camOn = camWish(e.target.checked); camSwitch(state.camOn); if (state.camOn) openCam($('cam-pick').value); else stopCam(); };
    if ($('spk-pick')) $('spk-pick').onchange = (e) => {
      state.speaker = e.target.value;
      if (state.earsEl && state.earsEl.setSinkId) state.earsEl.setSinkId(state.speaker).catch(() => {});
    };
    if ($('spk-test')) $('spk-test').onclick = () => {
      const ctx = makeContext();
      if (ctx.state === 'suspended') ctx.resume();
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.frequency.value = 440;
      g.gain.value = 0.0001;
      g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.7);
      osc.connect(g); g.connect(state.earsDest);
      osc.start(); osc.stop(ctx.currentTime + 0.75);
    };
  }

  function wireName() {
    const nameInput = $('my-name');
    let nameTimer;
    if (!nameInput.value && state.name) nameInput.value = state.name;
    const sendName = () => { send({ type: 'name', name: state.name, tagline: state.tagline }); };
    nameInput.oninput = () => {
      state.name = nameInput.value.trim();
      try { localStorage.setItem(`talkmorphic.studio.name.${cfg.code}`, state.name); } catch { }
      clearTimeout(nameTimer);
      nameTimer = setTimeout(sendName, 300);
      updateStart();
    };
    const taglineInput = $('my-tagline');
    if (taglineInput) taglineInput.oninput = () => {
      state.tagline = taglineInput.value.trim();
      clearTimeout(nameTimer);
      nameTimer = setTimeout(sendName, 300);
    };
  }

  function wireView() {
    if ($('mirror')) $('mirror').onclick = () => {
      state.mirrored = !state.mirrored;
      const v = $('self-view');
      if (v) v.classList.toggle('mirrored', state.mirrored);
      $('mirror').setAttribute('aria-pressed', state.mirrored ? 'true' : 'false');
    };
    if ($('zoom')) $('zoom').oninput = (e) => {
      state.zoom = Math.min(3, Math.max(1, Number(e.target.value) || 1));
      const wrap = document.querySelector('.preview-video-wrap');
      if (wrap) wrap.style.setProperty('--zoom', String(state.zoom));
      if ($('zoom-said')) $('zoom-said').textContent = `${state.zoom.toFixed(1)}x`;
      send({ type: 'zoom', zoom: state.zoom });
      if (state.inRoom) renderTiles();
    };
    if ($('cam-toggle')) $('cam-toggle').onclick = () => {
      state.camOn = camWish(!state.camOn);
      camSwitch(state.camOn);
      if (state.camOn) openCam($('cam-pick') ? $('cam-pick').value : undefined); else stopCam();
    };
    if ($('share')) $('share').onclick = () => { if (state.share.sharing === state.peerId) { stopShare(); send({ type: 'share', on: false }); } else startShare(); };
  }

  function wireBar() {
    if ($('mic-toggle')) $('mic-toggle').onclick = () => {
      state.micMuted = !state.micMuted;
      if (state.micTrack) state.micTrack.enabled = !state.micMuted;
      send({ type: 'mic', off: state.micMuted });
      if (state.inRoom) renderTiles();
      const btn = $('mic-toggle');
      btn.classList.toggle('off', state.micMuted);
      const words = state.micMuted ? tmSay('Unmute') : tmSay('Mute');
      btn.dataset.tip = words;
      btn.setAttribute('aria-label', words);
    };
    if ($('hand')) $('hand').onclick = () => {
      state.hand = !state.hand;
      $('hand').classList.toggle('active', state.hand);
      send({ type: 'hand', up: state.hand });
    };
    if ($('dim')) $('dim').onclick = () => {
      const on = document.body.classList.toggle('dimmed');
      $('dim').classList.toggle('active', on);
    };
    if ($('leave')) $('leave').onclick = () => {
      if (state.recording && isHost) { problem(tmSay('Stop the recording first.')); return; }
      if (state.recording && !isProducer && state.recorder) {
        state.leavingAfterUpload = true;
        stopTake();
        return;
      }
      leaveRoom(tmSay('You left. Your link still works.'));
    };
  }

  function backIn(then) {
    if (!state.left) return false;
    state.left = false;
    state.afterWelcome = then;
    connect();
    return true;
  }

  const uploading = () => [state.myUpload, state.mixUpload, state.videoUpload].some((v) => v === 'waiting' || v === 'uploading');

  async function endRoom() {
    if (state.recording) { problem(tmSay('Stop the recording first.')); return; }
    if (uploading()) { problem(tmSay('Upload in progress')); return; }
    const r = await fetch(`${cfg.roomsPath}/end`, { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    if (r && r.ok) return;
    const why = r && r.status === 409 ? (await r.json().catch(() => ({}))).reason : '';
    problem(why === 'recording' ? tmSay('Stop the recording first.') : why === 'uploading' ? tmSay('Upload in progress') : r && r.status === 401 ? tmSay('Sign in first') : tmSay('Something went wrong here.'));
  }

  function wireBowOut() {
    if ($('bow-out')) $('bow-out').onclick = () => {
      if (uploading()) {
        problem(tmSay('Upload in progress'));
        return;
      }
      state.left = true;
      try { state.ws.close(1000, 'not joining'); } catch { }
      if (state.micStream) for (const t of state.micStream.getTracks()) t.stop();
      if (state.camStream) for (const t of state.camStream.getTracks()) t.stop();
      window.close();
      if (isHost && cfg.roomsPath) { setTimeout(() => { location.href = cfg.roomsPath; }, 300); return; }
      $('preflight').hidden = true;
      setStatus(tmSay('Not joined'));
      problem(tmSay('Not joined. Your link still works.'));
    };
  }

  function wireHostControls() {
    $('start').onclick = () => {
      if (!nameReady()) return;
      $('start').disabled = true;
      if (backIn(() => { send({ type: 'open' }); enterRoom(); })) return;
      send({ type: 'open' });
      enterRoom();
      if (cfg.quick) send({ type: 'record' });
    };
    $('record').onclick = () => { $('record').disabled = true; send({ type: 'record' }); };
    twoPress($('stop'), null, 'stopArmedUntil', tmSay('Press Again'), () => { $('stop').disabled = true; send({ type: 'stop' }); });
    window.addEventListener('beforeunload', (e) => { if (state.recording) e.preventDefault(); });
    if ($('end')) twoPress($('end'), null, 'endArmedUntil', tmSay('Press Again'), endRoom);
    twoPress($('block'), $('block-note'), 'blockArmedUntil', tmSay('Press Again'), () => send({ type: 'block' }));
    $('seat-make').onclick = () => send({ type: 'seat', name: $('seat-name').value.trim() });
    $('seat-name').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('seat-make').click(); } };
    if ($('open-make')) $('open-make').onclick = () => {
      const most = Number(cfg.voices) || 10;
      const n = cfg.lasting ? most : Math.max(1, Math.min(most, Math.floor(Number($('open-limit').value) || most)));
      $('open-limit').value = n;
      send({ type: 'open-link', limit: n });
    };
    if ($('open-copy')) $('open-copy').onclick = () => copyOpen($('open-copy'));
    if ($('open-close')) $('open-close').onclick = () => { state.openUrl = null; send({ type: 'open-link-close' }); };
    renderOpenLink();
    $('copy-producer').onclick = async () => {
      const url = cfg.links && cfg.links.producer ? new URL(cfg.links.producer, location.href).href : location.href;
      try { await navigator.clipboard.writeText(url); flash($('copy-producer')); }
      catch { $('copy-mark').textContent = url; }
    };
  }

  function wirePops(panel) {
    const placePop = (opener, pop) => {
      if (!pop.classList.contains('bar-pop')) return;
      const bar = pop.closest('.controls');
      const b = bar.getBoundingClientRect();
      const o = opener.getBoundingClientRect();
      pop.style.left = '0px';
      const w = pop.offsetWidth;
      const want = o.left + o.width / 2 - w / 2 - b.left;
      pop.style.left = `${Math.max(12, Math.min(b.width - w - 12, want))}px`;
    };
    const closePops = (except) => {
      for (const other of panel.querySelectorAll('.rail-drawer, .bar-pop')) if (other !== except && !other.contains(except)) other.hidden = true;
      for (const b of panel.querySelectorAll('[data-pop]')) {
        const open = !$(b.dataset.pop).hidden;
        b.setAttribute('aria-expanded', open ? 'true' : 'false');
      }
    };
    for (const opener of panel.querySelectorAll('[data-pop]')) {
      opener.onclick = () => {
        const pop = $(opener.dataset.pop);
        const opening = pop.hidden;
        const inMore = opener.closest('#pop-more');
        closePops(inMore ? $('pop-more') : null);
        pop.hidden = !opening;
        if (opening) placePop(inMore ? $('open-more') : opener, pop);
        closePops(opening ? pop : null);
      };
    }
    document.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.bar-pop, .controls [data-pop], .tip, .pick-list, .date-pop')) return;
      let any = false;
      for (const p of panel.querySelectorAll('.bar-pop')) if (!p.hidden) { p.hidden = true; any = true; }
      if (any) closePops(null);
    });
  }

  function wireMore() {
    const moreSet = $('more-set');
    const moreBtn = $('open-more');
    const footBar = moreSet && moreSet.closest('.controls');
    const fitBar = () => {
      if (!moreSet || !footBar) return;
      if (moreSet.parentNode !== footBar) { moreBtn.before(moreSet); moreBtn.hidden = true; }
      if (footBar.scrollWidth > footBar.clientWidth + 1) { $('more-home').appendChild(moreSet); moreBtn.hidden = false; }
      else $('pop-more').hidden = true;
    };
    fitBar();
    window.addEventListener('resize', fitBar);
  }

  function wireTips() {
    const tipsBtn = $('tips-toggle');
    if (tipsBtn) {
      const KEY = 'talkmorphic.studio.tips';
      const read = () => { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } };
      const paint = (on) => {
        document.body.classList.toggle('no-tips', !on);
        tipsBtn.classList.toggle('on', on);
        tipsBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
        tipsBtn.setAttribute('aria-label', on ? tmSay('Hide Tips') : tmSay('Show Tips'));
      };
      paint(read());
      tipsBtn.onclick = () => {
        const on = !document.body.classList.contains('no-tips');
        try { localStorage.setItem(KEY, on ? 'off' : 'on'); } catch { }
        paint(!on);
      };
    }
  }

  const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;
  function swatchPalette(box, label, pick, home) {
    if (!box) return;
    if (home && HEX_COLOUR.test(home)) {
      const d = document.createElement('button');
      d.type = 'button';
      d.className = 'swatch hp-swatch is-home';
      d.style.background = home;
      d.dataset.colour = home;
      d.dataset.home = '1';
      d.dataset.tip = tmSay('Reset colour ({colour})', { colour: home });
      d.setAttribute('aria-label', tmSay('{label}: back to the default, {colour}', { label, colour: home }));
      d.onclick = () => pick(home);
      box.appendChild(d);
    }
    for (const colour of PALETTE) {
      if (home && colour.toLowerCase() === home.toLowerCase()) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch hp-swatch';
      b.style.background = colour;
      b.dataset.colour = colour;
      b.dataset.tip = colour;
      b.setAttribute('aria-label', `${label} ${colour}`);
      b.onclick = () => pick(colour);
      box.appendChild(b);
    }
  }
  function hexBox(input, pick) {
    if (!input) return;
    input.oninput = () => { const v = input.value.trim(); if (HEX_COLOUR.test(v)) pick(v); };
  }

  function wireColours() {
    swatchPalette($('banner-swatches'), tmSay('Banner colour'), (colour) => send({ type: 'banners', mode: 'one', colour }), TITLE_COLOUR);
    hexBox($('banner-hex'), (colour) => send({ type: 'banners', mode: 'one', colour }));
    for (const b of document.querySelectorAll('[data-banners]')) {
      b.onclick = () => send({ type: 'banners', mode: b.dataset.banners, colour: state.banners.colour });
    }
    swatchPalette($('title-swatches'), tmSay('Title block colour'), (colour) => send({ type: 'look', title: { colour } }), TITLE_COLOUR);
    hexBox($('title-hex'), (colour) => send({ type: 'look', title: { colour } }));
    wireTitle();
  }

  function wireBackdrop() {
    const HOME_BACKDROP = '#14161a';
    const backdropKind = () => ((state.look.backdrop || {}).kind === 'pattern' ? 'pattern' : 'colour');
    swatchPalette($('backdrop-swatches'), tmSay('Backdrop colour'), (value) => send({ type: 'look', backdrop: { kind: backdropKind(), value } }), HOME_BACKDROP);
    hexBox($('backdrop-hex'), (value) => send({ type: 'look', backdrop: { kind: backdropKind(), value } }));
    $('backdrop-reset').onclick = () => {
      const saved = (cfg.look && cfg.look.backdrop) || {};
      const value = saved.kind !== 'picture' && HEX_COLOUR.test(String(saved.value || '')) ? saved.value : HOME_BACKDROP;
      send({ type: 'look', backdrop: { kind: backdropKind(), value } });
    };
    for (const btn of document.querySelectorAll('#backdrop-styles [data-style]')) {
      btn.onclick = () => {
        const b = state.look.backdrop || {};
        const value = b.kind === 'picture' ? '#14161a' : (b.value || '#14161a');
        send({ type: 'look', backdrop: { kind: btn.dataset.style, value } });
      };
    }
    $('backdrop-kind-colour').onclick = () => {
      const b = state.look.backdrop || {};
      send({ type: 'look', backdrop: { kind: 'colour', value: b.kind === 'colour' ? b.value : '#14161a' } });
    };
    $('backdrop-kind-picture').onclick = () => {
      const pic = $('backdrop-picture');
      const first = pic && [...pic.options].find((o) => o.value);
      if (!first) { pic.hidden = false; return; }
      send({ type: 'look', backdrop: { kind: 'picture', value: pic.value || first.value } });
    };
    $('backdrop-picture').onchange = (e) => {
      if (e.target.value) send({ type: 'look', backdrop: { kind: 'picture', value: e.target.value } });
    };
  }

  function wireSoundboard() {
    const bar = $('sound-bar');
    const sb = $('soundboard');
    if (sb && bar) {
      sb.onclick = () => { bar.hidden = !bar.hidden; sb.classList.toggle('active', !bar.hidden); };
      $('sound-bar-close').onclick = () => { bar.hidden = true; sb.classList.remove('active'); };
    }
    preloadClips();
    for (const b of document.querySelectorAll('[data-play]')) {
      b.onclick = () => {
        const id = b.dataset.play;
        const name = (b.querySelector('.sb-name') || b).textContent.trim();
        if (b.dataset.kind === 'clip') {
          if (state.clip && state.clip.id === id) endClip(); else playClip(id, name);
          return;
        }
        if (state.sound && state.sound.id === id) stopSound(); else playSound(id, name);
      };
    }
    const muteEverybody = (muted = true) => {
      for (const p of mutable()) send({ type: 'control', peer: p.id, muted, level: (state.controls[p.id] || {}).level ?? 1 });
    };
    for (const b of document.querySelectorAll('[data-solo]')) {
      b.onclick = () => {
        muteEverybody();
        const tile = b.closest('.sb-tile');
        const name = tile ? tile.querySelector('.sb-name').textContent.trim() : '';
        playSound(b.dataset.solo, name);
      };
    }
    $('mute-all').onclick = () => muteEverybody(!allMuted());
  }

  const mutable = () => [...state.peers.values()].filter((p) => p.seat !== 'producer' && p.admitted);
  const allMuted = () => { const list = mutable(); return list.length > 0 && list.every((p) => (state.controls[p.id] || {}).muted); };
  function renderMuteAll() {
    const b = $('mute-all');
    if (!b) return;
    const on = allMuted();
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.setAttribute('aria-label', on ? tmSay('Unmute everybody') : tmSay('Mute everybody'));
    const word = b.querySelector('.ctl-word');
    if (word) word.textContent = on ? tmSay('Unmute All') : tmSay('Mute All');
  }

  function wireOverlay() {
    const overlay = (kind) => {
      clearTimeout(state.overlayTimer);
      const box = $('stage-overlay');
      if (state.overlay && state.overlay.kind === kind && state.overlay.until > Date.now()) {
        state.overlay = null;
        if (box) box.hidden = true;
        $('hp-sub').classList.remove('on'); $('hp-ad').classList.remove('on');
        return;
      }
      const ad = adPicture();
      if (kind === 'ad' && !ad) return;
      state.overlay = { kind, until: Date.now() + 18000 };
      $('hp-sub').classList.toggle('on', kind === 'subscribe');
      $('hp-ad').classList.toggle('on', kind === 'ad');
      if (box) {
        box.className = `stage-overlay ${kind}`;
        box.innerHTML = kind === 'subscribe'
          ? `<span class="so-btn">${tmSay('Subscribe')}</span><span class="so-words"><span>${tmSay('Subscribe and turn on')}</span><b>${tmSay('Notifications')}</b></span>`
          : `<img alt="${tmSay('Ad')}" src="${cfg.basePath}/rooms/${encodeURIComponent(cfg.code)}/picture/${encodeURIComponent(ad)}?t=${encodeURIComponent(cfg.token)}">`;
        box.hidden = false;
      }
      state.overlayTimer = setTimeout(() => {
        state.overlay = null;
        if (box) box.hidden = true;
        $('hp-sub').classList.remove('on'); $('hp-ad').classList.remove('on');
      }, 18000);
    };
    $('hp-sub').onclick = () => overlay('subscribe');
    $('hp-ad').onclick = () => overlay('ad');
  }

  function wireYoutube() {
    const ytHead = $('hp-yt');
    const yt = $('yt-go');
    if (!yt) return;
    const ytWord = (w) => { const el = $('yt-word'); if (el) el.textContent = w; };
    const ytNote = (w) => { const el = $('yt-note'); if (el) el.textContent = w || ''; };
    const ytMime = () => ['video/webm;codecs=h264,opus', 'video/webm;codecs=avc1,opus', 'video/x-matroska;codecs=avc1,opus', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4']
      .find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
    const ytStop = (problemWords) => {
      const y = state.youtube;
      state.youtube = null;
      if (y) {
        clearInterval(y.clock);
        try { if (y.rec && y.rec.state !== 'inactive') y.rec.stop(); } catch { }
        try { y.sock.close(); } catch { }
      }
      ytHead.classList.remove('active');
      ytWord('YouTube');
      yt.textContent = tmSay('Start Streaming');
      ytNote(problemWords);
    };
    yt.onclick = () => {
      if (state.youtube) { ytStop(); return; }
      ytNote('');
      const mime = ytMime();
      if (!/h264|avc1/i.test(mime)) { ytNote(tmSay('Streaming needs Chrome, Edge or Safari.')); return; }
      makeContext();
      const stream = new MediaStream([programmeTrack(), ...state.mixDest.stream.getAudioTracks()]);
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const sock = new WebSocket(`${proto}://${location.host}${cfg.basePath}/youtube?code=${encodeURIComponent(cfg.code)}&t=${encodeURIComponent(cfg.token)}`);
      sock.binaryType = 'arraybuffer';
      const y = { sock, rec: null, started: 0, clock: null };
      state.youtube = y;
      ytHead.classList.add('active');
      ytWord(tmSay('YouTube: starting'));
      yt.textContent = tmSay('Stop Streaming');
      sock.onopen = () => sock.send(JSON.stringify({ type: 'start', mime }));
      sock.onmessage = (e) => {
        let m = null;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'ended') { ytStop(m.problem ? tmSay(m.problem) : ''); return; }
        if (m.type !== 'started' || state.youtube !== y) return;
        const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 3500000, audioBitsPerSecond: 128000, videoKeyFrameIntervalDuration: 2000 });
        rec.ondataavailable = (ev) => { if (ev.data && ev.data.size && sock.readyState === 1) sock.send(ev.data); };
        rec.start(1000);
        y.rec = rec;
        y.started = Date.now();
        y.clock = setInterval(() => { ytWord(`YouTube ${fmt(Date.now() - y.started)}`); }, 500);
      };
      sock.onclose = () => { if (state.youtube === y) ytStop(tmSay('YouTube stream stopped.')); };
    };
  }

  function wireAutoLevel() {
    $('auto-level').classList.toggle('on', state.autoLevel);
    $('auto-level').onclick = () => {
      state.autoLevel = !state.autoLevel;
      $('auto-level').setAttribute('aria-pressed', state.autoLevel ? 'true' : 'false');
      $('auto-level').classList.toggle('on', state.autoLevel);
      routeLevels();
    };
  }

  function wireHost() {
    wireHostControls();
    const panel = document.querySelector('.session');
    for (const chip of panel.querySelectorAll('[data-layout]')) {
      chip.onclick = () => send({ type: 'look', layout: chip.dataset.layout });
    }
    wirePops(panel);
    wireMore();
    wireTips();
    wireColours();
    wireBackdrop();
    wireSoundboard();
    wireYoutube();
    wireOverlay();
    wireAutoLevel();
    titleTools();
  }

  function wireGuest() {
    const mine = $('my-swatches');
    if (mine) {
      for (const colour of PALETTE) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'swatch';
        b.style.background = colour;
        b.dataset.tip = colour;
        b.setAttribute('aria-label', tmSay('Banner colour {colour}', { colour }));
        b.onclick = () => send({ type: 'my-colour', colour });
        mine.appendChild(b);
      }
    }
    const pop = $('my-colour-pop');
    const btn = $('my-colour-btn');
    if (pop && btn) {
      for (const colour of PALETTE) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'swatch';
        b.style.background = colour;
        b.dataset.colour = colour;
        b.setAttribute('aria-label', tmSay('Banner colour {colour}', { colour }));
        b.onclick = () => { send({ type: 'my-colour', colour }); pop.hidden = true; btn.classList.remove('active'); };
        pop.appendChild(b);
      }
      btn.onclick = () => { pop.hidden = !pop.hidden; btn.classList.toggle('active', !pop.hidden); };
    }
    $('ready').onclick = () => {
      if (!nameReady()) return;
      const b = $('ready');
      b.disabled = true;
      b.textContent = tmSay('Ready');
      $('start-note').textContent = tmSay('Waiting for the main host');
      if (cfg.seat === 'guest') sendPreviews();
      const producerIn = () => { if (isProducer && state.roomOpen && state.admitted) enterRoom(); };
      if (backIn(() => { send({ type: 'ready', ready: true }); producerIn(); })) return;
      send({ type: 'ready', ready: true });
      producerIn();
    };
  }

  function wireDirector() {
    if (canDirect) {
      const doMark = (kind = 'chapter') => {
        const label = $('mark-label').value.trim();
        send({ type: 'mark', t: takeT(), label, kind });
        $('mark-label').value = '';
      };
      $('mark').onclick = () => doMark('chapter');
      if ($('note')) $('note').onclick = () => doMark('note');
      $('mark-label').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); doMark(); } };
    }
  }

  function startClock() {
    setInterval(() => {
      if (!state.recording) return;
      const said = fmt(takeT());
      if ($('clock')) $('clock').textContent = said;
      if ($('clock-in-button')) $('clock-in-button').textContent = said;
    }, 250);
  }

  function wire() {
    wireDevicePickers();
    wireName();
    wireView();
    wireBar();
    wireBowOut();
    if (isHost) wireHost(); else wireGuest();
    wireDirector();
    startClock();
  }

  document.addEventListener('live-on-air', (e) => {
    const goLive = $('hp-live');
    if (goLive) goLive.classList.toggle('active', Boolean(e.detail && e.detail.on));
    const dock = $('host-chat');
    if (!dock) return;
    const body = document.querySelector('.session-body');
    const onAir = Boolean(e.detail && e.detail.on && e.detail.chat !== false);
    if (!isHost) {
      if (!state.moderator) return;
      dock.hidden = !onAir;
      if (body) { body.classList.toggle('with-chat', onAir); body.classList.toggle('guest-chat', onAir); }
      return;
    }
    const lines = document.getElementById('live-lines');
    const say = document.getElementById('live-say');
    if (onAir) {
      if (lines && say && lines.parentNode !== dock) {
        const head = lines.previousElementSibling;
        if (head && head.tagName === 'H3') head.hidden = true;
        state.chatHome = { parent: lines.parentNode, before: say.nextSibling, head };
        dock.appendChild(lines);
        dock.appendChild(say);
      }
      dock.hidden = false;
      if (body) body.classList.add('with-chat');
    } else {
      if (state.chatHome && lines && say) {
        state.chatHome.parent.insertBefore(lines, state.chatHome.before);
        state.chatHome.parent.insertBefore(say, state.chatHome.before);
        if (state.chatHome.head) state.chatHome.head.hidden = false;
        state.chatHome = null;
      }
      dock.hidden = true;
      if (body) body.classList.remove('with-chat');
    }
  });

  let modPanel = null;
  async function applyModeration() {
    const dock = $('host-chat');
    if (isHost || isProducer || !dock) return;
    if (!state.moderator) {
      if (!modPanel) return;
      if (window.__liveRoom && window.__liveRoom.stop) window.__liveRoom.stop();
      window.__liveRoom = undefined;
      modPanel.forEach((n) => n.remove());
      modPanel = null;
      dock.hidden = true;
      const body = document.querySelector('.session-body');
      if (body) body.classList.remove('with-chat', 'guest-chat');
      return;
    }
    if (modPanel) return;
    modPanel = [];
    try {
      const r = await fetch(`${cfg.basePath}/live/panel?code=${encodeURIComponent(cfg.code)}&t=${encodeURIComponent(cfg.token)}`);
      if (!r.ok) { modPanel = null; return; }
      const got = await r.json();
      if (!state.moderator) { modPanel = null; return; }
      const holder = document.createElement('div');
      holder.innerHTML = got.card + got.tail;
      for (const node of [...holder.childNodes]) {
        if (node.tagName === 'SCRIPT') {
          const live = document.createElement('script');
          for (const a of node.attributes) live.setAttribute(a.name, a.value);
          live.text = node.text;
          node.replaceWith(live);
          document.body.appendChild(live);
          modPanel.push(live);
        } else if (node.tagName === 'STYLE') {
          document.head.appendChild(node);
          modPanel.push(node);
        } else {
          dock.appendChild(node);
          modPanel.push(node);
        }
      }
    } catch { modPanel = null; }
  }

  const warned = new Set();
  function checkMedia() {
    if (!state.inRoom) return;
    const now = Date.now();
    const stuck = [];
    if (isHost || isProducer) {
      for (const [id, e] of state.pcs) {
        const p = state.peers.get(id);
        if (!p || !p.admitted || p.seat === 'producer') continue;
        e.since = e.since || now;
        const failed = e.pc && (e.pc.connectionState === 'failed' || (e.pc.connectionState === 'disconnected' && now - e.since > 8000));
        const silent = !e.gain && now - e.since > 15000;
        if (failed || silent) stuck.push(p.name || tmSay('A host'));
      }
    } else if (state.admitted) {
      state.admittedAt = state.admittedAt || now;
      const v = $('programme');
      if (now - state.admittedAt > 15000 && (!v || !v.srcObject || !v.videoWidth)) stuck.push(tmSay('the main host'));
    }
    const key = stuck.join(',');
    const box = $('media-warning');
    if (!box) return;
    if (!stuck.length) { box.hidden = true; return; }
    if (warned.has(key)) return;
    $('media-warning-text').textContent = tmSay('No media from {names}. Try another network or turn off your VPN.', { names: stuck.join(', ') });
    box.hidden = false;
    if ($('media-warning-close')) $('media-warning-close').onclick = () => { warned.add(key); box.hidden = true; };
  }
  setInterval(checkMedia, 3000);

  async function boot() {
    wire();
    meterLoop();
    renderLook();
    renderSeats();
    connect(wasInRoom());
    updateStart();
    if (isProducer) {
      state.micHeard = true;
      makeContext();
      updateStart();
      return;
    }
    try { await openMic(); } catch { return; }
    addMeter('mic', state.micAnalyser, $('mic-meter'), () => {
      state.micHeard = true;
      renderPeople();
    });
    state.camOn = camWish();
    camSwitch(state.camOn);
    if (state.camOn) await openCam();
    if (isHost) startMixer();
    if (state.pendingOffers) { for (const id of state.pendingOffers) offerTo(id); state.pendingOffers = null; }
    if (state.pendingSignals) { const q = state.pendingSignals; state.pendingSignals = null; for (const [from, data] of q) await onSignal(from, data); }
    updateStart();
    listDevices();
  }

  document.addEventListener('click', () => { if (state.ctx && state.ctx.state === 'suspended') state.ctx.resume(); }, { once: true });
  boot();
  let live = null;
  state.liveStream = () => {
    if (!isHost || !state.mixDest) return null;
    if (!live) live = new MediaStream([programmeTrack(), ...state.mixDest.stream.getAudioTracks()]);
    return live;
  };
  state.canScreen = () => isHost || isProducer || !!state.screener;
  state.showChat = (line) => send({ type: 'chat-screen', line });
  function renderChatShown() {
    const bar = $('chat-onscreen');
    if (!bar) return;
    const line = state.chatShown;
    bar.hidden = !(line && state.canScreen());
    const box = $('chat-onscreen-text');
    box.textContent = '';
    if (!line) return;
    const who = document.createElement('b');
    who.className = 'cos-name';
    who.textContent = line.name;
    box.append(who, document.createElement('br'), line.text);
  }
  if ($('chat-onscreen-x')) $('chat-onscreen-x').onclick = () => state.showChat(null);
  let chatEnd = null;
  function chatCountdown(left) {
    clearTimeout(chatEnd);
    chatEnd = left > 0 ? setTimeout(() => { if (state.canScreen()) send({ type: 'chat-screen-end' }); }, left) : null;
  }
  if ($('chat-onscreen')) {
    $('chat-onscreen').addEventListener('mouseenter', () => { if (state.chatShown && state.canScreen()) send({ type: 'chat-screen-hold', on: true }); });
    $('chat-onscreen').addEventListener('mouseleave', () => { if (state.chatShown && state.canScreen()) send({ type: 'chat-screen-hold', on: false }); });
  }
  window.__studio = state;
})();
