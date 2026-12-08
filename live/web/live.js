/* The live panel inside the recording room.

   Three jobs: the host's decision to go live, the chat the host and the
   producer answer, and - on the host's machine only - one WebRTC
   connection per person watching, carrying the same mix the recording
   gets. The server relays the offer and the answer and nothing else.

   Going live is two presses, three seconds apart, and the second one is
   the only thing that opens the page to anybody. Nothing on this page
   broadcasts on its own. */
(function () {
  'use strict';
  var el = document.getElementById('live-panel-config');
  if (!el) return;
  var cfg = JSON.parse(el.textContent);
  var $ = function (id) { return document.getElementById(id); };
  var isHost = cfg.seat === 'host';

  var ws = null;
  var viewers = Object.create(null);
  var ice = [];
  var armedUntil = 0;
  var on = cfg.on;
  var startAt = '';
  var chat = cfg.chat !== false;
  var stopped = false;
  var tries = 0;

  function problem(text) {
    var p = $('live-problem');
    if (!p) return;
    p.textContent = text || '';
    p.hidden = !text;
  }
  function say(text) { var s = $('live-state'); if (s) s.textContent = text; }

  function roomStream() {
    var s = window.__studio;
    if (!s) return null;
    var session = s.liveStream && s.liveStream();
    if (session) return session;
    if (s.mixDest && s.mixDest.stream && s.mixDest.stream.getTracks().length) return s.mixDest.stream;
    if (s.micStream && s.micStream.getTracks().length) return s.micStream;
    return null;
  }

  function offerTo(id) {
    if (!isHost || viewers[id]) return;
    var stream = roomStream();
    if (!stream) return;
    var pc = new RTCPeerConnection({ iceServers: ice });
    viewers[id] = pc;
    stream.getTracks().forEach(function (t) { pc.addTrack(t, stream); });
    pc.onicecandidate = function (e) { if (e.candidate) send({ type: 'signal', to: id, data: { candidate: e.candidate } }); };
    pc.onconnectionstatechange = function () {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') dropViewer(id);
    };
    pc.createOffer().then(function (o) {
      return pc.setLocalDescription(o).then(function () { sharp(pc); send({ type: 'signal', to: id, data: { sdp: pc.localDescription } }); });
    }).catch(function () { dropViewer(id); });
  }

  function sharp(pc) {
    pc.getSenders().forEach(function (s) {
      if (!s.track || s.track.kind !== 'video') return;
      var p = s.getParameters();
      if (!p.encodings || !p.encodings.length) return;
      p.encodings[0].maxBitrate = 2500000;
      p.encodings[0].maxFramerate = 30;
      p.encodings[0].scaleResolutionDownBy = 1;
      p.degradationPreference = 'maintain-resolution';
      s.setParameters(p).catch(function () { });
    });
  }

  function dropViewer(id) {
    var pc = viewers[id];
    if (!pc) return;
    try { pc.close(); } catch (e) { }
    delete viewers[id];
  }

  function allViewersGo() {
    for (var id in viewers) dropViewer(id);
  }

  function refreshTracks() {
    var stream = roomStream();
    if (!stream || !isHost) return;
    for (var id in viewers) {
      var pc = viewers[id];
      var have = pc.getSenders().map(function (s) { return s.track; });
      stream.getTracks().forEach(function (t) {
        if (have.indexOf(t) === -1) { try { pc.addTrack(t, stream); } catch (e) { } }
      });
    }
  }


  function seatWord(seat) { return seat === 'host' ? tmSay('main host') : seat === 'producer' ? tmSay('producer') : seat === 'guest' ? tmSay('guest') : seat; }

  function drawLine(m) {
    var li = document.createElement('li');
    li.className = 'live-line' + (m.pinned ? ' is-pinned' : '');
    li.id = 'room-line-' + m.id;
    var who = document.createElement('div');
    who.className = 'who';
    who.textContent = m.name;
    if (m.seat !== 'visitor' || m.pinned) {
      var seat = document.createElement('span');
      seat.className = 'seat';
      seat.textContent = [m.seat === 'visitor' ? '' : seatWord(m.seat), m.pinned ? tmSay('pinned') : ''].filter(Boolean).join(' · ');
      who.appendChild(seat);
    }
    var said = document.createElement('p');
    said.className = 'said';
    said.textContent = m.text;
    li.appendChild(who);
    li.appendChild(said);
    if (choices(m).length) {
      li.tabIndex = 0;
      li.setAttribute('aria-haspopup', 'menu');
      li.addEventListener('contextmenu', function (e) { e.preventDefault(); openMenu(m, li, e.clientX, e.clientY); });
      li.addEventListener('keydown', function (e) {
        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          e.preventDefault();
          var r = li.getBoundingClientRect();
          openMenu(m, li, r.left + 12, r.bottom);
        }
      });
    }
    return li;
  }

  function choices(m) {
    var list = [];
    var room = window.__studio;
    if (room && room.canScreen && room.canScreen()) {
      list.push({ key: 'screen', label: tmSay('Show on Screen'), run: function () { room.showChat({ name: m.name, text: m.text }); } });
    }
    if (m.seat === 'visitor') {
      list.push({ key: 'pin', label: m.pinned ? tmSay('Unpin') : tmSay('Pin'), twice: true, run: function () { send({ type: 'pin', id: m.id, on: !m.pinned }); } });
      list.push({ key: 'hide', label: tmSay('Hide'), twice: true, run: function () { send({ type: 'hide', id: m.id, on: true }); } });
      list.push({ key: 'block', label: tmSay('Block {name}', { name: m.name }), twice: true, run: function () { send({ type: 'block', name: m.name, on: true }); } });
    }
    return list;
  }

  var menu = null;
  var menuFrom = null;
  function closeMenu(back) {
    if (!menu) return;
    menu.remove();
    menu = null;
    if (back && menuFrom && document.contains(menuFrom)) menuFrom.focus();
    menuFrom = null;
  }

  function openMenu(m, from, x, y) {
    closeMenu(false);
    menuFrom = from;
    menu = document.createElement('div');
    menu.className = 'chat-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', tmSay('Message from {name}', { name: m.name }));
    choices(m).forEach(function (c) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.dataset.act = c.key;
      b.textContent = c.label;
      var armed = 0;
      b.addEventListener('click', function () {
        if (!c.twice || Date.now() < armed) { closeMenu(true); c.run(); return; }
        armed = Date.now() + 3000;
        b.textContent = tmSay('Press Again');
        b.classList.add('is-on');
        setTimeout(function () { if (menu && Date.now() >= armed) { b.textContent = c.label; b.classList.remove('is-on'); } }, 3000);
      });
      menu.appendChild(b);
    });
    menu.addEventListener('keydown', function (e) {
      var items = Array.prototype.slice.call(menu.querySelectorAll('button'));
      var at = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); items[(at + 1) % items.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(at - 1 + items.length) % items.length].focus(); }
      else if (e.key === 'Tab') closeMenu(false);
    });
    document.body.appendChild(menu);
    menu.style.left = Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, x)) + 'px';
    menu.style.top = Math.max(8, Math.min(window.innerHeight - menu.offsetHeight - 8, y)) + 'px';
    menu.querySelector('button').focus();
  }
  document.addEventListener('pointerdown', function (e) { if (menu && !menu.contains(e.target)) closeMenu(false); });
  window.addEventListener('blur', function () { closeMenu(false); });

  function add(m) {
    var list = $('live-lines');
    if (!list) return;
    var already = document.getElementById('room-line-' + m.id);
    if (already) { already.replaceWith(drawLine(m)); return; }
    if (m.hidden) return;
    var stuck = list.scrollTop + list.clientHeight >= list.scrollHeight - 40;
    list.appendChild(drawLine(m));
    if (stuck) list.scrollTop = list.scrollHeight;
  }


  function send(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

  function connect() {
    var proto = location.protocol === 'https:' ? 'wss' : 'ws';
    var q = new URL(location.href);
    var code = q.searchParams.get('code') || cfg.code || '';
    var t = q.searchParams.get('t') || '';
    if (!code) {
      var bits = location.pathname.split('/').filter(Boolean);
      code = bits[bits.length - 1] || '';
    }
    ws = new WebSocket(proto + '://' + location.host + '/live/ws?session=' + encodeURIComponent(cfg.sessionId)
      + '&code=' + encodeURIComponent(code) + '&t=' + encodeURIComponent(t));
    ws.onopen = function () { tries = 0; problem(''); if (cfg.name) send({ type: 'name', name: cfg.name }); };
    ws.onmessage = function (e) {
      var m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      heard(m);
    };
    ws.onclose = function (ev) {
      if (stopped || (ev && ev.code === 4003)) return;
      tries += 1;
      setTimeout(connect, Math.min(30000, 1000 * Math.pow(2, Math.min(tries, 5))));
    };
  }

  function heard(m) {
    if (m.type === 'hello') {
      ice = m.iceServers || [];
      took(m.live);
      chat = !m.live || m.live.chat !== false;
      paint();
      var list = $('live-lines');
      if (list) { list.innerHTML = ''; (m.messages || []).forEach(add); list.scrollTop = list.scrollHeight; }
      watching(m.watching);
      return;
    }
    if (m.type === 'viewer') { if (on) offerTo(m.id); return; }
    if (m.type === 'viewer-left') { dropViewer(m.id); return; }
    if (m.type === 'watching') { watching(m.n); return; }
    if (m.type === 'said') { add(m.message); return; }
    if (m.type === 'pinned') { add(m.message); return; }
    if (m.type === 'hidden') { var li = document.getElementById('room-line-' + m.id); if (li && m.on) li.remove(); return; }
    if (m.type === 'blocked') { problem(m.on ? m.name + ' blocked.' : m.name + ' unblocked.'); return; }
    if (m.type === 'live') { took(m.live); chat = m.live.chat !== false; paint(); if (!on) allViewersGo(); return; }
    if (m.type === 'signal') {
      var pc = viewers[m.from];
      if (!pc) return;
      var data = m.data || {};
      if (data.sdp) pc.setRemoteDescription(data.sdp).catch(function () { });
      else if (data.candidate) pc.addIceCandidate(data.candidate).catch(function () { });
      return;
    }
    if (m.type === 'problem') { problem(tmSay(m.reason)); return; }
  }

  function watching(n) {
    var w = $('live-watching');
    if (!w) return;
    w.textContent = !on ? '' : tmSay.n(n, '{n} watching', '{n} watching');
  }

  function took(live) {
    on = Boolean(live && (live.on || live.booked));
    startAt = live && live.booked ? live.startAt : '';
  }
  function clock(iso) {
    var d = new Date(iso);
    var two = function (n) { return (n < 10 ? '0' : '') + n; };
    var h = d.getHours();
    return cfg.clock === '12' ? ((h + 11) % 12 + 1) + ':' + two(d.getMinutes()) + (h < 12 ? ' AM' : ' PM') : two(h) + ':' + two(d.getMinutes());
  }

  function paint() {
    var go = $('live-go');
    if (go) go.textContent = Date.now() < armedUntil ? tmSay('Press Again') : on ? tmSay('Stop Live') : tmSay('Go Live');
    say(startAt ? tmSay('Starts at {time}', { time: clock(startAt) }) : on ? tmSay('Live') : '');
    try { document.dispatchEvent(new CustomEvent('live-on-air', { detail: { on: on, chat: chat } })); } catch (e) { }
    ['live-lines', 'live-say'].forEach(function (id) { var n = $(id); if (n) n.hidden = !chat; });
    var head = document.querySelector('.live-chat-h');
    var lines = $('live-lines');
    if (head) head.hidden = !chat || Boolean(lines && lines.parentNode && lines.parentNode.id === 'host-chat');
    var cs = $('live-chat');
    if (cs) cs.checked = chat;
  }


  function post(path, body) {
    return fetch(cfg.basePath + '/live/' + path + location.search, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); });
  }

  if (isHost) {
    var chatSwitch = $('live-chat');
    if (chatSwitch) {
      chatSwitch.addEventListener('change', function () {
        post('chat', { chat: chatSwitch.checked }).then(function (r) {
          if (!r.ok) { problem(r.body.error || tmSay('Not saved.')); chatSwitch.checked = chat; return; }
          chat = Boolean(r.body.chat);
          paint();
        });
      });
    }
    var cdOn = $('live-countdown-on');
    var cdMin = $('live-countdown-min');
    if (cdOn && cdMin) {
      var saveCountdown = function () {
        post('countdown', { on: cdOn.checked, minutes: Number(cdMin.value) }).then(function (r) {
          problem(r.ok ? '' : (r.body.error || tmSay('Not saved.')));
        });
      };
      cdOn.addEventListener('change', saveCountdown);
      cdMin.addEventListener('change', saveCountdown);
    }
    var nextDay = $('live-next-date');
    var nextTime = $('live-next-time');
    if (nextDay && nextTime) {
      var two = function (n) { return (n < 10 ? '0' : '') + n; };
      var locale = document.documentElement.lang === 'en' ? 'en-GB' : document.documentElement.lang;
      var at = cfg.nextAt ? new Date(cfg.nextAt) : null;
      if (!at || isNaN(at.getTime())) { at = new Date(); at.setMinutes(0, 0, 0); at.setHours(at.getHours() + 1); }
      var midnight = function (d) { var c = new Date(d.getTime()); c.setHours(0, 0, 0, 0); return c; };
      var paintNext = function () {
        var days = Math.round((midnight(at) - midnight(new Date())) / 86400000);
        var md = at.toLocaleDateString(locale, { day: 'numeric', month: 'long' });
        $('live-next-day-words').textContent = days === 0 ? tmSay('Today {date}', { date: md }) : days === 1 ? tmSay('Tomorrow {date}', { date: md })
          : at.toLocaleDateString(locale, { weekday: 'long' }) + ' ' + md;
        $('live-next-time-words').textContent = clock(at.toISOString());
        nextDay.value = at.getFullYear() + '-' + two(at.getMonth() + 1) + '-' + two(at.getDate());
        nextTime.value = two(at.getHours()) + ':' + two(at.getMinutes());
        var back = document.querySelector('[data-next-step="day"][data-dir="-1"]');
        if (back) back.disabled = days <= 0;
      };
      var saveTimer = null;
      var saveNext = function () {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(function () {
          post('next', { nextAt: at.toISOString() }).then(function (r) {
            var mark = $('live-next-mark');
            if (mark) mark.textContent = r.ok ? tmSay('Saved') : '';
            if (!r.ok) problem(r.body.error || tmSay('Not saved.'));
          });
        }, 700);
      };
      var step = function (kind, dir) {
        var was = at.getTime();
        if (kind === 'day') at.setDate(at.getDate() + dir);
        else { at.setMinutes(Math.round(at.getMinutes() / 15) * 15 + dir * 15, 0, 0); }
        if (midnight(at) < midnight(new Date())) at = new Date(was);
        paintNext();
        saveNext();
      };
      var holding = null;
      var stopHold = function () { clearTimeout(holding); holding = null; };
      document.querySelectorAll('[data-next-step]').forEach(function (b) {
        var kind = b.getAttribute('data-next-step');
        var dir = Number(b.getAttribute('data-dir'));
        b.addEventListener('pointerdown', function (e) {
          if (b.disabled) return;
          e.preventDefault();
          step(kind, dir);
          var again = function (wait) { holding = setTimeout(function () { step(kind, dir); again(90); }, wait); };
          again(450);
        });
        ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) { b.addEventListener(ev, stopHold); });
        b.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); step(kind, dir); } });
      });
      paintNext();
    }
    var go = $('live-go');
    if (go) {
      go.addEventListener('click', function () {
        problem('');
        if (!on && !roomStream()) { problem(tmSay('No sound yet. Allow the microphone first.')); return; }
        if (Date.now() < armedUntil) {
          armedUntil = 0;
          go.classList.remove('is-on');
          post(on ? 'off' : 'on', {}).then(function (r) {
            if (!r.ok) { problem(r.body.error || tmSay('Failed. Try again.')); return; }
            took(r.body.live);
            paint();
            if (!on) allViewersGo();
          });
          return;
        }
        armedUntil = Date.now() + 10000;
        go.classList.add('is-on');
        go.textContent = tmSay('Press Again');
        setTimeout(function () {
          if (Date.now() >= armedUntil) { go.classList.remove('is-on'); paint(); }
        }, 10000);
      });
    }
  }

  var form = $('live-say');
  if (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var t = $('live-text');
      var words = (t.value || '').trim();
      if (!words) return;
      send({ type: 'say', name: cfg.name, text: words });
      t.value = '';
    });
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-live-copy]') : null;
    if (!b) return;
    var target = document.querySelector(b.getAttribute('data-live-copy'));
    if (!target) return;
    var done = function () { b.classList.add('is-on'); setTimeout(function () { b.classList.remove('is-on'); }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(target.textContent).then(done, done);
    else done();
  });

  setInterval(refreshTracks, 4000);

  connect();
  paint();
  function stop() { stopped = true; try { if (ws) ws.close(); } catch (e) { } }
  window.__liveRoom = { stop: stop, send: send, heard: heard, viewers: viewers, go: function () { return on; } };
}());
