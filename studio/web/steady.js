// A recording that is always the length of the take, and a plain
(function () {
  'use strict';

  var QUIET = 0.5;

  function keepRunning(ctx, onStall) {
    var stopped = false;
    var lost = 0;
    var wentDown = 0;
    var wake = function () {
      if (stopped || ctx.state === 'running' || ctx.state === 'closed') return;
      if (!wentDown) wentDown = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      var back = ctx.resume();
      if (back && back.then) back.then(seen, seen); else seen();
    };
    var seen = function () {
      if (!wentDown) return;
      lost += ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - wentDown) / 1000;
      wentDown = 0;
      if (onStall) onStall(lost);
    };
    ctx.addEventListener('statechange', wake);
    var timer = setInterval(wake, 500);
    return {
      lost: function () { return lost; },
      stop: function () {
        stopped = true;
        clearInterval(timer);
        ctx.removeEventListener('statechange', wake);
      },
    };
  }

  function steadyDestination(ctx, node) {
    var dest = ctx.createMediaStreamDestination();
    var quiet = ctx.createConstantSource();
    quiet.offset.value = 0;
    quiet.connect(dest);
    quiet.start();
    if (node) node.connect(dest);
    return {
      dest: dest,
      stream: dest.stream,
      quiet: quiet,
      add: function (other) { other.connect(dest); },
      stop: function () { try { quiet.stop(); } catch (e) { } },
    };
  }

  function graphClock(ctx) {
    var from = ctx.currentTime;
    return {
      mark: function () { from = ctx.currentTime; },
      rendered: function () { return Math.max(0, ctx.currentTime - from); },
    };
  }

  function countBlock(t, value) {
    var d = typeof value.duration === 'number' ? value.duration / 1e6 : 0;
    var at = typeof value.timestamp === 'number' ? value.timestamp / 1e6 : null;
    t.delivered += d;
    if (at !== null) {
      if (t.spanFrom === null) t.spanFrom = at;
      if (at > t.spanTo && t.spanTo > 0 && Math.abs(performance.now() / 1000 - at) > 50) t.spanIn += at - t.spanTo;
      if (at + d > t.spanTo) t.spanTo = at + d;
      t.spanIn += d;
    }
    value.close();
  }

  function openProcessor(track, t) {
    if (typeof window.MediaStreamTrackProcessor !== 'function' || !track) return;
    try {
      t.clone = track.clone();
      var processor = new window.MediaStreamTrackProcessor({ track: t.clone, maxBufferSize: 6000 });
      t.reading = processor.readable.getReader();
      (function pump() {
        t.reading.read().then(function (r) {
          if (r.done || t.stopped) return;
          if (r.value) countBlock(t, r.value);
          pump();
        }, function () { });
      })();
    } catch (e) { t.clone = null; t.reading = null; }
  }

  function watchDelivery(track, peerConnections) {
    var t = { delivered: 0, spanFrom: null, spanTo: 0, spanIn: 0, reading: null, stopped: false, clone: null };
    openProcessor(track, t);
    var base = 0;
    var since = function (n) { return typeof n === 'number' ? n - base : null; };
    return {
      mark: function () {
        var now = t.reading ? t.delivered : lastStat;
        base = typeof now === 'number' ? now : 0;
        t.spanFrom = null; t.spanTo = 0; t.spanIn = 0;
      },
      missedShare: function () {
        if (!t.reading) return null;
        var covered = t.spanFrom === null ? 0 : t.spanTo - t.spanFrom;
        if (covered < 1) return 0;
        return Math.min(1, Math.max(0, (covered - t.spanIn) / covered));
      },
      seconds: function () {
        if (t.reading) return since(t.delivered);
        return since(fromStats(peerConnections));
      },
      settled: function () {
        if (t.reading) return Promise.resolve(since(t.delivered));
        return fromStatsAsync(peerConnections).then(since);
      },
      stop: function () {
        t.stopped = true;
        if (t.reading) { try { t.reading.cancel(); } catch (e) { } }
        if (t.clone) { try { t.clone.stop(); } catch (e) { } }
      },
    };
  }

  var lastStat = null;
  function fromStats(pcs) {
    fromStatsAsync(pcs);
    return lastStat;
  }
  function fromStatsAsync(pcs) {
    var list = typeof pcs === 'function' ? (pcs() || []) : (pcs || []);
    if (!list.length) return Promise.resolve(lastStat);
    return list[0].getStats().then(function (report) {
      var found = null;
      report.forEach(function (s) {
        if (s.type === 'media-source' && s.kind === 'audio' && typeof s.totalSamplesDuration === 'number') {
          found = s.totalSamplesDuration;
        }
      });
      if (found !== null) lastStat = found;
      return lastStat;
    }, function () { return lastStat; });
  }

  function shortfall(name, take, delivered) {
    if (!(take > 0) || typeof delivered !== 'number' || !(delivered >= 0)) return null;
    var missing = take - delivered;
    if (!(missing > QUIET)) return null;
    var said = words(name, Math.round(missing));
    said.missing = missing;
    return said;
  }

  function words(name, seconds) {
    var whose = ((name || '') + '').trim() || tmSay('Someone');
    return {
      seconds: seconds,
      missing: seconds,
      sentence: tmSay.n(seconds, '{name}: {n} second missing.', '{name}: {n} seconds missing.', { name: whose }),
      mine: tmSay.n(seconds, 'Microphone missed {n} second.', 'Microphone missed {n} seconds.'),
    };
  }

  window.TalkmorphicSteady = {
    QUIET: QUIET,
    steadyDestination: steadyDestination,
    keepRunning: keepRunning,
    graphClock: graphClock,
    watchDelivery: watchDelivery,
    shortfall: shortfall,
    words: words,
  };
})();
