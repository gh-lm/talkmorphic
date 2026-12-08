/* The watch page in the browser: one socket, the chat on it, and one
   WebRTC connection to the host's machine for the session itself.

   Nothing is loaded from anywhere else and nothing is stored but the
   name the visitor typed, which stays in their own browser so they do
   not have to type it again. The page never reloads itself: when the
   host goes live the socket says so and the page becomes the session;
   when the host goes off it says that too. */
(function () {
  'use strict';
  var cfgEl = document.getElementById('live-config');
  if (!cfgEl) return;
  var cfg = JSON.parse(cfgEl.textContent);
  var $ = function (id) { return document.getElementById(id); };

  var ws = null;
  var pc = null;
  var me = null;
  var mine = Object.create(null);
  var tries = 0;
  var playing = false;

  var NAME_KEY = 'cm-live-name';
  function savedName() { try { return localStorage.getItem(NAME_KEY) || ''; } catch (e) { return ''; } }
  function keepName(n) { try { localStorage.setItem(NAME_KEY, n); } catch (e) { } }

  function note(text) { var el = $('stage-note'); if (el) { el.textContent = text; el.hidden = !text; } }
  function problem(text) {
    var el = $('say-problem');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }


  function seatWord(seat) { return seat === 'host' ? tmSay('main host') : seat === 'producer' ? tmSay('producer') : ''; }

  function draw(m) {
    var li = document.createElement('li');
    li.className = 'live-line' + (mine[m.id] ? ' mine' : '');
    li.id = 'line-' + m.id;
    var who = document.createElement('div');
    who.className = 'who';
    who.textContent = m.name;
    var seat = seatWord(m.seat);
    if (seat) {
      var tag = document.createElement('span');
      tag.className = 'seat';
      tag.textContent = seat;
      who.appendChild(tag);
    }
    var said = document.createElement('p');
    said.className = 'said';
    said.textContent = m.text;
    li.appendChild(who);
    li.appendChild(said);
    seen[m.id] = m;
    reactionsOf(li, m);
    return li;
  }


  var seen = Object.create(null);
  var myReaction = Object.create(null);
  var SMILE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/></svg>';

  function react(id, emoji) {
    var next = myReaction[id] === emoji ? '' : emoji;
    myReaction[id] = next;
    send({ type: 'react', id: id, emoji: next });
  }

  function reactionsOf(li, m) {
    var row = document.createElement('div');
    row.className = 'reacts';
    var counts = m.reactions || {};
    (cfg.reactions || []).forEach(function (e) {
      if (!counts[e]) return;
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'react-chip' + (myReaction[m.id] === e ? ' is-mine' : '');
      chip.textContent = e + ' ' + counts[e];
      chip.setAttribute('aria-label', e + ' ' + counts[e]);
      chip.disabled = Boolean(mine[m.id]);
      chip.addEventListener('click', function () { react(m.id, e); });
      row.appendChild(chip);
    });
    if (!mine[m.id] && cfg.chat !== false) {
      var open = document.createElement('button');
      open.type = 'button';
      open.className = 'react-open';
      open.setAttribute('aria-label', tmSay('React'));
      open.innerHTML = SMILE;
      open.addEventListener('click', function () { pick(li, m.id); });
      row.appendChild(open);
    }
    if (row.childNodes.length) li.appendChild(row);
  }

  function pick(li, id) {
    var was = document.querySelector('.react-pick');
    if (was) { var same = was.parentNode === li; was.remove(); if (same) return; }
    var bar = document.createElement('div');
    bar.className = 'react-pick';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', tmSay('Reactions'));
    (cfg.reactions || []).forEach(function (e) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = e;
      b.setAttribute('aria-label', e);
      b.addEventListener('click', function () { bar.remove(); react(id, e); });
      bar.appendChild(b);
    });
    li.appendChild(bar);
    bar.firstChild.focus();
  }

  function reacted(id, reactions) {
    var m = seen[id];
    var el = document.getElementById('line-' + id);
    if (!m || !el) return;
    m.reactions = reactions || {};
    el.replaceWith(draw(m));
  }

  function add(m) {
    var list = $('lines');
    if (!list || m.hidden) return;
    var already = document.getElementById('line-' + m.id);
    if (already) { already.replaceWith(draw(m)); return; }
    var stuck = list.scrollTop + list.clientHeight >= list.scrollHeight - 40;
    list.appendChild(draw(m));
    if (stuck) list.scrollTop = list.scrollHeight;
  }

  function drop(id) {
    var el = document.getElementById('line-' + id);
    if (el) el.remove();
  }

  function pinned(m) {
    var box = $('pinned');
    if (!box) return;
    if (!m || !m.pinned) { box.hidden = true; box.textContent = ''; return; }
    box.hidden = false;
    box.innerHTML = '';
    var wrap = document.createElement('div');
    wrap.className = 'live-pinned';
    var who = document.createElement('div');
    who.className = 'who';
    who.textContent = tmSay('Pinned · {name}', { name: m.name });
    var said = document.createElement('p');
    said.className = 'said';
    said.textContent = m.text;
    wrap.appendChild(who);
    wrap.appendChild(said);
    box.appendChild(wrap);
  }


  function send(msg) {
    if (cfg.chat === false && (msg.type === 'say' || msg.type === 'name')) return;
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  var leaving = false;
  function changed() {
    if (leaving) return;
    leaving = true;
    if (window.OffAir) window.OffAir.stop();
    location.reload();
  }
  var over = false;
  function ended() {
    if (over) return;
    over = true;
    stop();
    var tpl = $('lv-ended');
    var here = $('live');
    if (!tpl || !here) { note(tmSay('The session has ended.')); return; }
    here.replaceWith(tpl.content.cloneNode(true));
    var side = document.querySelector('.lv-bar .side');
    if (side) side.remove();
    document.title = (document.querySelector('.lv-bar .name') || {}).textContent || document.title;
    nextIn();
  }

  function kindOf(live) { return live.on ? 'on' : live.phase === 'countdown' ? 'countdown' : 'off'; }
  var page = cfg.page || (cfg.on ? 'on' : 'off');

  function offer(from, data) {
    if (!pc) start();
    if (data.sdp) {
      pc.setRemoteDescription(data.sdp).then(function () {
        if (data.sdp.type !== 'offer') return null;
        return pc.createAnswer().then(function (a) {
          return pc.setLocalDescription(a).then(function () { send({ type: 'signal', data: { sdp: pc.localDescription } }); });
        });
      }).catch(function () { note(tmSay('Could not join.')); });
    } else if (data.candidate) {
      pc.addIceCandidate(data.candidate).catch(function () { });
    }
  }

  function start() {
    if (pc) return pc;
    pc = new RTCPeerConnection({ iceServers: (window.__liveIce || []) });
    pc.ontrack = function (e) {
      var stream = e.streams[0];
      var video = $('stage');
      var audio = $('stage-audio');
      var hasPicture = stream.getVideoTracks().length > 0;
      var play = function (el) {
        if (!el) return;
        el.srcObject = stream;
        var go = el.play();
        if (!go || !go.catch) return;
        go.catch(function () {
          el.muted = true;
          el.play().catch(function () { });
          var on = $('sound-on');
          if (!on) return;
          on.hidden = false;
          on.onclick = function () { el.muted = false; el.play(); on.hidden = true; };
        });
      };
      if (video) video.hidden = !hasPicture;
      if (audio) audio.hidden = hasPicture;
      play(hasPicture ? video : (audio || video));
      playing = true;
      note(hasPicture ? '' : tmSay('Audio only.'));
    };
    pc.onicecandidate = function (e) { if (e.candidate) send({ type: 'signal', data: { candidate: e.candidate } }); };
    pc.onconnectionstatechange = function () {
      if (pc.connectionState === 'connected' && !playing) note('');
      if (pc.connectionState === 'failed') { playing = false; note(tmSay('Reconnecting')); }
    };
    return pc;
  }

  function stop() {
    if (pc) { try { pc.close(); } catch (e) { } pc = null; }
    playing = false;
    ['stage', 'stage-audio'].forEach(function (id) {
      var el = $(id);
      if (el) el.srcObject = null;
    });
  }


  function connect() {
    var proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(proto + '://' + location.host + '/live/ws?session=' + encodeURIComponent(cfg.sessionId));
    ws.onopen = function () { tries = 0; };
    ws.onmessage = function (e) {
      var m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      heard(m);
    };
    ws.onclose = function () {
      stop();
      tries += 1;
      setTimeout(connect, Math.min(30000, 1000 * Math.pow(2, Math.min(tries, 5))));
    };
  }

  function heard(m) {
    if (m.type === 'hello') {
      me = m.id;
      window.__liveIce = m.iceServers || [];
      watching(m.watching);
      var list = $('lines');
      if (list) {
        list.innerHTML = '';
        (m.messages || []).forEach(add);
        (m.messages || []).forEach(function (x) { if (x.pinned) pinned(x); });
        list.scrollTop = list.scrollHeight;
      }
      if (m.live && kindOf(m.live) !== page) { if (page === 'on' && kindOf(m.live) === 'off') ended(); else if (!over || m.live.on) changed(); }
      return;
    }
    if (m.type === 'watching') { watching(m.n); return; }
    if (m.type === 'said') { if (m.mine) mine[m.message.id] = true; add(m.message); return; }
    if (m.type === 'pinned') { pinned(m.message); add(m.message); return; }
    if (m.type === 'reacted') { reacted(m.id, m.reactions); return; }
    if (m.type === 'hidden') { if (m.on) drop(m.id); return; }
    if (m.type === 'signal') { offer(m.from, m.data || {}); return; }
    if (m.type === 'live') {
      var kind = kindOf(m.live);
      if (page === 'on' && kind === 'off') { ended(); return; }
      if (over) { if (m.live.on) changed(); return; }
      if (kind !== page || (page !== 'off' && (m.live.chat !== false) !== (cfg.chat !== false))) changed();
      return;
    }
    if (m.type === 'off') { if (page === 'countdown') { changed(); return; } ended(); return; }
    if (m.type === 'problem') { problem(tmSay(m.reason)); return; }
  }

  function watching(n) {
    var el = $('watching');
    if (!el) return;
    el.textContent = n > 0 ? tmSay.n(n, '{n} watching', '{n} watching') : '';
  }


  var form = cfg.chat === false ? null : $('say');
  if (form) {
    var name = $('say-name');
    var text = $('say-text');
    if (name && savedName()) name.value = savedName();
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      problem('');
      var who = (name.value || '').trim();
      var words = (text.value || '').trim();
      if (!who) { problem(tmSay('Enter a name.')); name.focus(); return; }
      if (!words) return;
      keepName(who);
      send({ type: 'name', name: who });
      send({ type: 'say', name: who, text: words });
      text.value = '';
      text.focus();
    });
    if (text) {
      text.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
      });
    }
  }

  function nextIn() {
    var el = $('next-in');
    if (!el || !(cfg.nextIn > 0)) return;
    var left = cfg.nextIn - (Date.now() - ZERO);
    if (left <= 0) { el.hidden = true; return; }
    var mins = Math.ceil(left / 60000);
    var d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
    var days = tmSay.n(d, '{n} day', '{n} days');
    var hours = tmSay.n(h, '{n} hour', '{n} hours');
    var minutes = tmSay.n(m, '{n} minute', '{n} minutes');
    el.textContent = tmSay('In {time}', { time: d ? days + (h ? ' ' + hours : '') : h ? hours + (m ? ' ' + minutes : '') : minutes });
    el.hidden = false;
    setTimeout(nextIn, (left % 60000) || 60000);
  }

  var game = $('game');
  if (game && window.OffAir && page === 'off' && !cfg.viewOnly) window.OffAir.start(game);

  var ZERO = Date.now();
  if (page === 'off') nextIn();
  if (page === 'off' && cfg.countdownIn > 0) setTimeout(changed, cfg.countdownIn + 300);
  if (page === 'countdown') {
    var total = Math.max(cfg.countdownMs || 0, cfg.startsIn || 0) || 1;
    var two = function (n) { return (n < 10 ? '0' : '') + n; };
    var tick = function () {
      var left = Math.max(0, cfg.startsIn - (Date.now() - ZERO));
      var secs = Math.ceil(left / 1000);
      var h = Math.floor(secs / 3600), mm = Math.floor((secs % 3600) / 60), ss = secs % 60;
      var num = $('count-num');
      if (num) num.textContent = (h ? h + ':' + two(mm) : two(mm)) + ':' + two(ss);
      var ring = $('count-ring');
      if (ring) {
        if (!ring.dataset.drawn) { ring.style.transition = 'none'; ring.style.strokeDashoffset = String(100 * (1 - left / total)); void ring.getBoundingClientRect(); ring.style.transition = ''; ring.dataset.drawn = '1'; }
        else ring.style.strokeDashoffset = String(100 * (1 - left / total));
      }
      if (left <= 0) { setTimeout(changed, 300); return; }
      setTimeout(tick, (left % 1000) || 1000);
    };
    tick();
  }

  connect();
  window.__live = { send: send, heard: heard, state: function () { return { me: me, pc: pc }; } };
}());
