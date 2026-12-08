'use strict';

const stamp = require('../lib/stamp');
const pageFiles = require('../lib/page-files');
const { accentVars } = require('../lib/accent');
const { REACTIONS, phase: phaseOf } = require('./state');
const zone = require('../lib/zone');
const { say, lang, box, clientWords } = require('../lib/say');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const VL = `
.vl {
  --vl-void: #04060b;
  --vl-phosphor: #63f5e4;
  --vl-phosphor-dim: #2c7e77;
  --vl-ink: #c9d6e4;
  --vl-ink-dim: #6c7c90;
  --vl-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  position: relative;
  display: block;
  width: min(94vw, 61rem);
  margin: 0 auto;
  overflow: hidden;
  border-radius: 12px;
  touch-action: none; 
}
.vl-cabinet {
  position: absolute;
  left: 50%;
  top: 0;
  width: 976px;
  height: 488px;
  transform: translateX(-50%) scale(var(--fit, 1));
  transform-origin: 50% 0;
  display: flex;
  flex-direction: column;
  border: 1px solid #16202f;
  border-radius: 12px;
  background: radial-gradient(120% 140% at 50% 0%, #0a1220 0%, var(--vl-void) 62%);
  font-family: var(--vl-mono);
  color: var(--vl-ink);
}
.vl-hud {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 1.1rem;
  padding: 0.3rem 0.7rem;
  border-bottom: 1px solid #16202f;
  font-size: 0.7rem;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--vl-ink-dim);
  font-variant-numeric: tabular-nums;
}
.vl-hud > span { display: flex; align-items: center; gap: 0.4rem; }
.vl-hud b { color: var(--vl-phosphor); font-weight: 600; letter-spacing: 0.1em; }
.vl-val { font-size: 1.05rem; font-weight: 700; color: #e9f2fb; letter-spacing: 0.02em; }
.vl-spacer { flex: 1; }
.vl-btn {
  background: transparent;
  border: 1px solid #24354b;
  color: var(--vl-ink);
  font: inherit;
  font-size: 0.62rem;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  padding: 0.18rem 0.45rem;
  border-radius: 3px;
  cursor: pointer;
}
.vl-btn:hover { color: var(--vl-phosphor); border-color: var(--vl-phosphor-dim); }
.vl-btn:focus-visible { outline: 2px solid var(--vl-phosphor); outline-offset: 2px; }
.vl-lives { display: flex; gap: 0.3rem; align-items: center; }
.vl-lives svg { display: block; width: 10px; height: 12px; }
.vl-stage { position: relative; flex: 1 1 auto; min-height: 0; }
.vl-stage canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.vl-scan {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: repeating-linear-gradient(to bottom, rgba(0, 0, 0, 0.22) 0 1px, transparent 1px 3px);
  mix-blend-mode: multiply;
}
.vl-vig {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: radial-gradient(105% 80% at 50% 50%, transparent 55%, rgba(0, 0, 0, 0.72) 100%);
}
.vl-keys {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: nowrap;
  gap: 0.9rem;
  padding: 0.28rem 0.5rem;
  border-top: 1px solid #16202f;
  font-size: 0.68rem;
  color: var(--vl-ink);
  letter-spacing: 0.04em;
}
.vl-keys span { display: flex; align-items: center; gap: 0.3rem; white-space: nowrap; }
.vl-keys kbd {
  font: inherit;
  font-size: 0.64rem;
  color: var(--vl-phosphor);
  font-weight: 500;
  border: 1px solid var(--vl-phosphor-dim);
  border-radius: 3px;
  padding: 0.08rem 0.3rem;
  background: rgba(99, 245, 228, 0.08);
}
.vl-touch .vl-keys { display: none; }
.vl-pads {
  position: absolute;
  inset: auto 0 0 0;
  display: none;
  padding: 0.7rem;
  gap: 0.6rem;
  justify-content: space-between;
  pointer-events: none;
}
.vl-grp { display: flex; gap: 0.6rem; pointer-events: auto; }
.vl-pads button {
  width: 2.6rem;
  height: 2.6rem;
  border-radius: 50%;
  background: rgba(99, 245, 228, 0.07);
  border: 1px solid var(--vl-phosphor-dim);
  color: var(--vl-phosphor);
  font-family: var(--vl-mono);
  font-size: 0.6rem;
  touch-action: none;
  user-select: none;
}
.vl-touch .vl-pads { display: flex; }
@media (prefers-reduced-motion: reduce) { .vl-scan { display: none; } }
`;

const STYLE = `
:root{--panel-2:#282b34;--ink:var(--text)}
html,body{height:100%}
body{background:var(--bg);margin:0}
.wrap{position:relative;display:flex;flex-direction:column;min-height:100dvh;box-sizing:border-box;margin:0 auto;padding:0 16px 16px;max-width:1800px}
.lv-lang{position:absolute;top:12px;right:16px;z-index:5}
.lv-bar{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:12px 20px;padding:12px 0}
.lv-bar .name{display:flex;align-items:center;gap:10px;font-weight:700;font-size:1.05rem;margin:0;min-width:0}
.lv-logo{width:40px;height:40px;border-radius:var(--radius);object-fit:contain}
.lv-about{max-width:40rem;margin:6px auto 0;line-height:1.6;color:var(--fg);overflow-wrap:anywhere}
.lv-about a{color:var(--accent);text-decoration:none;font-weight:600}
.lv-bar .side{display:flex;align-items:center;gap:16px;flex:0 0 auto}
.watching{color:var(--muted-fg);font-size:.85rem;font-variant-numeric:tabular-nums}
.on-air{display:inline-flex;align-items:center;gap:8px;font-weight:700;color:var(--ink);margin:0}
.on-air .dot{width:10px;height:10px;border-radius:50%;background:var(--accent);display:inline-block}
.lv-grid{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:16px;height:calc(100dvh - 72px)}
.lv-grid.nochat{grid-template-columns:minmax(0,1fr)}
.live-stage{position:relative;background:#000;border-radius:var(--radius);overflow:hidden;margin:0;min-height:0}
.live-stage video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;display:block}
.live-stage audio{position:absolute;inset:auto 16px 16px;width:calc(100% - 32px)}
.live-stage [hidden]{display:none}
.live-stage .live-note{position:absolute;left:16px;bottom:16px;margin:0;color:var(--muted-fg)}
.sound-on{position:absolute;right:16px;bottom:16px}
.live-chat{background:var(--panel);border-radius:var(--radius);margin:0;display:flex;flex-direction:column;min-height:0;overflow:hidden}
.live-lines{flex:1 1 auto;min-height:0;list-style:none;margin:0;padding:12px;display:flex;flex-direction:column;gap:6px;overflow-y:auto}
.live-line{align-self:flex-start;max-width:85%;background:var(--panel-2);border-radius:var(--radius) var(--radius) var(--radius) 2px;padding:6px 10px}
.live-line .who{font-weight:700;font-size:.8rem;color:var(--accent)}
.live-line .who .seat{color:var(--muted-fg);font-weight:400;margin-left:6px}
.live-line .said{margin:2px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}
.live-line.mine{align-self:flex-end;background:var(--accent);color:var(--on-accent);border-radius:var(--radius) var(--radius) 2px var(--radius)}
.live-line.mine .who{display:none}
.reacts{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;align-items:center}
.react-chip{font:inherit;font-size:.8rem;line-height:1;padding:3px 6px;border-radius:var(--radius);border:1px solid var(--border);background:var(--panel);color:var(--fg);cursor:pointer}
.react-chip.is-mine{border-color:var(--accent)}
.react-chip:disabled{cursor:default}
.react-open{display:inline-grid;place-items:center;width:24px;height:24px;padding:0;border:0;border-radius:var(--radius);background:transparent;color:var(--muted-fg);cursor:pointer;opacity:0}
.live-line:hover .react-open,.react-open:focus-visible{opacity:1}
@media (hover:none){.react-open{opacity:1}}
.react-pick{display:flex;flex-wrap:wrap;gap:2px;margin-top:6px;padding:4px;background:var(--panel);border:1px solid var(--border);border-radius:var(--radius)}
.react-pick button{font-size:1.25rem;line-height:1;padding:4px;border:0;border-radius:var(--radius);background:transparent;cursor:pointer}
.react-pick button:hover,.react-pick button:focus-visible{background:var(--panel-2)}
.live-pinned{margin:12px 12px 0;background:var(--panel-2);border-radius:var(--radius);padding:8px 10px;border-left:3px solid var(--accent)}
.live-pinned .who{font-weight:700;font-size:.8rem}
.live-say{flex:0 0 auto;display:grid;gap:8px;margin:0;padding:12px;border-top:1px solid var(--border)}
.live-say label{margin:0;font-weight:600;font-size:.85rem}
.live-say input,.live-say textarea{display:block;width:100%;box-sizing:border-box;font:inherit;line-height:1.4;color:var(--fg);background:var(--field);border:1.5px solid var(--field-border);border-radius:var(--radius);box-shadow:var(--shadow-field);padding:8px 10px;min-height:38px}
.live-say .row{display:flex;gap:8px;align-items:flex-end}
.live-say textarea{flex:1 1 auto;min-width:0;height:40px;max-height:8rem;resize:none;field-sizing:content}
.live-say .btn{flex:0 0 auto;min-height:40px}
.live-problem{color:var(--destructive,#ef4444);margin:0 12px 12px}
@media (max-width:900px){
  .wrap{min-height:100dvh}
  .lv-grid{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(320px,1fr);height:auto}
  .live-stage{aspect-ratio:16/9}
}
body:has(.lv-off),body:has(.lv-end){background:radial-gradient(1px 1px at 12% 18%,rgba(255,255,255,.5) 50%,transparent 51%),radial-gradient(1px 1px at 78% 12%,rgba(255,255,255,.4) 50%,transparent 51%),radial-gradient(1.5px 1.5px at 64% 72%,rgba(255,255,255,.35) 50%,transparent 51%),radial-gradient(1px 1px at 32% 84%,rgba(255,255,255,.4) 50%,transparent 51%),radial-gradient(1px 1px at 90% 58%,rgba(255,255,255,.3) 50%,transparent 51%),radial-gradient(120% 70% at 50% -10%,color-mix(in srgb,var(--accent) 28%,transparent) 0%,transparent 60%),var(--bg);background-attachment:fixed}
.lv-off{display:grid;gap:28px;justify-items:center;padding:40px 0 24px}
.lv-hero{display:grid;justify-items:center;gap:10px;text-align:center}
.lv-chip{display:inline-flex;align-items:center;gap:8px;margin:0;padding:5px 12px;border-radius:999px;background:rgba(255,255,255,.06);color:var(--muted-fg);font-size:.8rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase}
.lv-chip .dot{width:8px;height:8px;border-radius:50%;background:var(--muted-fg)}
.lv-title{display:inline-flex;align-items:center;gap:16px;margin:0;font-size:clamp(2rem,6vw,3.6rem);line-height:1.05;letter-spacing:-.02em;color:#fff;text-shadow:0 0 40px color-mix(in srgb,var(--accent) 45%,transparent)}
.lv-title .lv-logo{width:64px;height:64px}
.lv-next{margin:0;font-size:1.1rem;color:var(--fg)}
.lv-next-in{margin:0;font-size:.95rem;font-weight:700;color:var(--accent);font-variant-numeric:tabular-nums}
.lv-frame{background:var(--panel);border-radius:var(--panel-radius,22px);padding:12px;width:100%;max-width:63.5rem;box-sizing:border-box;box-shadow:0 0 0 1px color-mix(in srgb,var(--accent) 25%,transparent),0 30px 80px -30px color-mix(in srgb,var(--accent) 55%,transparent)}
.lv-frame .vl{width:100%;max-width:none}
.lv-frame-head{margin:2px 6px 10px;font-size:.75rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--accent)}
.lv-hero .lv-about{margin:6px 0 0;color:var(--muted-fg)}
.lv-end{flex:1 1 auto;display:grid;align-content:center;justify-items:center;gap:20px;padding:40px 0}
.lv-end-card{display:grid;justify-items:center;gap:12px;text-align:center;padding:48px 56px;background:var(--panel);border-radius:var(--panel-radius,22px);box-shadow:0 30px 80px -30px color-mix(in srgb,var(--accent) 55%,transparent);max-width:36rem}
.lv-end-card h1{margin:0;font-size:clamp(1.8rem,5vw,2.8rem);letter-spacing:-.02em;color:#fff}
.lv-end-sub{margin:0;font-size:1.15rem;color:var(--muted-fg)}
.lv-end-logo{width:80px;height:80px;border-radius:var(--radius);object-fit:contain}
@media (max-width:900px){.lv-off{padding-top:24px}.lv-end-card{padding:32px 24px}}
.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.lv-count{display:grid;place-items:center;background:radial-gradient(ellipse at 50% 42%,color-mix(in srgb,var(--accent) 22%,#000) 0%,#07090d 62%,#000 100%)}
.lv-count-face{display:grid;justify-items:center;gap:14px;padding:24px;text-align:center}
.lv-dial{position:relative;width:min(56vmin,340px);aspect-ratio:1;display:grid;place-items:center;border-radius:50%;box-shadow:0 0 60px -10px color-mix(in srgb,var(--accent) 45%,transparent)}
.lv-ring{position:absolute;inset:0;width:100%;height:100%;transform:rotate(-90deg)}
.lv-ring circle{fill:none;stroke-width:5;stroke-linecap:round}
.lv-ring .track{stroke:rgba(255,255,255,.1)}
.lv-ring .left{stroke:var(--accent);stroke-dasharray:100 100;stroke-dashoffset:0;transition:stroke-dashoffset 1s linear}
.lv-count-num{margin:0;font-size:clamp(2.6rem,11vmin,5.2rem);font-weight:700;letter-spacing:.02em;font-variant-numeric:tabular-nums;color:#fff}
.lv-count-title{display:inline-flex;align-items:center;gap:12px;margin:0;font-weight:700;font-size:1.35rem;color:#fff}
.lv-count-at{margin:0;color:rgba(255,255,255,.72)}
@media (max-width:900px){.live-stage.lv-count{aspect-ratio:auto;min-height:420px}.lv-dial{width:min(64vw,300px)}}
@media (prefers-reduced-motion:reduce){.lv-ring .left{transition:none}}
${VL}
`;

function whenWords(iso, timeZone = 'UTC', clock = '24') {
  const day = zone.dateText(iso, timeZone);
  return day && say('{date} at {time}', { date: day, time: clockWords(iso, timeZone, clock) });
}

const LOGO = (session) => (session.watchLogo && session.logo ? '<img class="lv-logo" src="/live/logo" alt="" width="40" height="40">' : '');

const SCHEME = /^https?:\/\//;
const withoutScheme = (u) => u.replace(SCHEME, '');
const WEB_ADDRESS = /(https?:\/\/[^\s<]+[^\s<.,;:!?)'"])/;
function aboutHtml(text) {
  return esc(text).split(WEB_ADDRESS).map((bit, i) => (i % 2
    ? `<a href="${bit}" rel="noopener nofollow ugc" target="_blank">${withoutScheme(bit)}</a>`
    : bit.replace(/\n/g, '<br>'))).join('');
}

function bar(session, on, word = say('Live')) {
  return `<header class="lv-bar">
  <p class="name">${LOGO(session)}${esc(session.title || say('Live'))}</p>
  <div class="side">${on ? `<span class="watching" id="watching" aria-live="polite"></span><span class="on-air"><span class="dot" aria-hidden="true"></span>${esc(word)}</span>` : ''}${box('Watch page')}</div>
</header>`;
}

function clockWords(iso, timeZone = 'UTC', clock = '24') {
  const t = zone.timeText(iso, timeZone, clock);
  if (!t) return '';
  const name = new Date(iso).toLocaleTimeString('en-GB', { timeZone, timeZoneName: 'short' }).split(' ').pop();
  return `${t} ${name}`;
}

const RING = '<svg class="lv-ring" viewBox="0 0 120 120" aria-hidden="true"><circle class="track" cx="60" cy="60" r="54"/><circle class="left" id="count-ring" cx="60" cy="60" r="54" pathLength="100"/></svg>';
function countStage(session, live) {
  return `<section class="live-stage lv-count">
  <div class="lv-count-face">
    <div class="lv-dial">${RING}<p class="lv-count-num" id="count-num" role="timer" aria-live="off">--:--</p></div>
    <p class="lv-count-title">${LOGO(session)}${esc(session.title || say('Live'))}</p>
    <p class="lv-count-at">${esc(say('Starts at {time}', { time: clockWords(live.startAt, session.timeZone, session.clock) }))}</p>
  </div>
</section>`;
}
function countBody(session, live) {
  const chat = live.chat !== false;
  return `${bar(session, true, say('Starting soon'))}
<div class="lv-grid${chat ? '' : ' nochat'}" id="live">
${countStage(session, live)}
${chat ? chatBox() : ''}
</div>`;
}

const nextLine = (session, live) => {
  const next = live.nextAt ? whenWords(live.nextAt, session.timeZone, session.clock) : '';
  return next ? `<p class="lv-next">${esc(say('Next session {when}', { when: next }))}</p><p class="lv-next-in" id="next-in" hidden></p>` : '';
};
const about = (session) => (session.watchText ? `<p class="lv-about">${aboutHtml(session.watchText)}</p>` : '');

function offBody(session, live) {
  return `<div class="lv-lang">${box('Watch page')}</div>
<section class="lv-off" id="live">
  <header class="lv-hero">
    <p class="lv-chip"><span class="dot" aria-hidden="true"></span>${esc(say('Off Air'))}</p>
    <h1 class="lv-title">${LOGO(session)}<span>${esc(session.title || say('Live'))}</span></h1>
    ${nextLine(session, live) || `<p class="lv-next">${esc(say('No session booked'))}</p>`}
    ${about(session)}
  </header>
  <div class="lv-frame"><p class="lv-frame-head">Vendor Lock</p><div id="game" aria-label="${esc(say('Game'))}"></div></div>
</section>`;
}

function endTemplate(session, live) {
  return `<template id="lv-ended"><section class="lv-end" id="live">
  <div class="lv-end-card">
    ${session.watchLogo && session.logo ? '<img class="lv-end-logo" src="/live/logo" alt="">' : ''}
    <h1>${esc(say('Thanks for watching'))}</h1>
    <p class="lv-end-sub">${esc(say('See you next time.'))}</p>
    ${nextLine(session, live)}
    ${about(session)}
  </div>
</section></template>`;
}

const chatBox = () => `<section class="live-chat" aria-label="${esc(say('Chat'))}">
  <div id="pinned" hidden></div>
  <ul class="live-lines" id="lines" aria-live="polite"></ul>
  <p class="live-problem" id="say-problem" hidden role="alert"></p>
  <form class="live-say" id="say" autocomplete="off">
    <label for="say-name">${esc(say('Name'))}</label>
    <input id="say-name" name="name" maxlength="24" required placeholder="John Smith">
    <div class="row"><textarea id="say-text" name="text" maxlength="500" rows="1" placeholder="${esc(say('Message'))}" aria-label="${esc(say('Message'))}"></textarea><button class="btn btn-primary" type="submit">${esc(say('Send'))}</button></div>
  </form>
</section>`;

function onBody(session, live) {
  const chat = live.chat !== false;
  return `${bar(session, true)}
<div class="lv-grid${chat ? '' : ' nochat'}" id="live">
<section class="live-stage">
  <video id="stage" playsinline autoplay></video>
  <audio id="stage-audio" hidden></audio>
  <p class="live-note" id="stage-note">${esc(say('Joining…'))}</p>
  <button type="button" class="btn btn-primary sound-on" id="sound-on" hidden>${esc(say('Sound On'))}</button>
</section>
${chat ? chatBox() : ''}
</div>`;
}

function page(session, { title, sheet, body, noindex = false }) {
  const accent = accentVars(session.accent);
  return `<!doctype html>
<html lang="${lang()}"${accent ? ` style="${accent}"` : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
${noindex ? '<meta name="robots" content="noindex">\n' : ''}<title>${esc(title)}</title>
<link rel="icon" href="/assets/mark.svg" type="image/svg+xml">
<link rel="stylesheet" href="${stamp.ui().url('/ui/css/style.css')}">
${pageFiles.sheet(sheet)}
</head>
<body>
${clientWords(['live/web', 'live/hub.js', 'live/state.js'])}
<script src="${stamp.ui().url('/ui/js/say.js')}"></script>
<script src="${stamp.ui().url('/ui/js/lang-pick.js')}" defer></script>
<div class="wrap">
${body}
</div>
</body>
</html>`;
}

const pageKind = (p) => (p === 'booked' ? 'off' : p);

function stateJson(session, live, p, extra) {
  return JSON.stringify({ sessionId: session.id, on: p.phase === 'on', page: pageKind(p.phase), startsIn: p.startsIn || 0, countdownIn: p.countdownIn || 0, countdownMs: (live.countdown || 0) * 60000, chat: live.chat !== false, ...extra }).replace(/</g, '\\u003c');
}

function watchPage(session, { live, now = Date.now() }) {
  const p = phaseOf(live, now);
  const kind = pageKind(p.phase);
  const name = session.title || say('The session');
  const body = kind === 'on' ? onBody(session, live) : kind === 'countdown' ? countBody(session, live) : offBody(session, live);
  const ended = kind === 'off' ? '' : `\n${endTemplate(session, live)}`;
  return page(session, {
    title: kind === 'on' ? say('{name} is live', { name }) : kind === 'countdown' ? say('{name} starts soon', { name }) : say('{name} live', { name }),
    sheet: 'live-watch.css',
    body: `${body}${ended}
<script id="live-config" type="application/json">${stateJson(session, live, p, { reactions: REACTIONS, nextIn: live.nextAt ? Math.max(0, Date.parse(live.nextAt) - now) : 0 })}</script>
${kind === 'off' ? `<script src="${stamp.live().url('/live/assets/offair.js')}"></script>\n` : ''}<script src="${stamp.live().url('/live/assets/watch.js')}"></script>`,
  });
}

function viewPage(session, { live, now = Date.now() }) {
  const p = phaseOf(live, now);
  const stage = p.phase === 'countdown'
    ? countStage(session, live)
    : `<section class="live-stage">
<video id="stage" playsinline autoplay muted></video>
<p class="live-note" id="stage-note">${esc(p.phase === 'on' ? say('Joining…') : say('Not live'))}</p>
</section>`;
  return page(session, {
    title: say('{name} (view only)', { name: session.title || say('The session') }),
    sheet: 'live-view.css',
    noindex: true,
    body: `${stage}
<script id="live-config" type="application/json">${stateJson(session, live, p, { viewOnly: true })}</script>
<script src="${stamp.live().url('/live/assets/watch.js')}"></script>`,
  });
}

const VIEW_STYLE = `${STYLE}
body{background:#000}
.wrap{padding:0}
.live-stage{position:fixed;inset:0;border-radius:0}`;

module.exports = { watchPage, viewPage, whenWords, aboutHtml, STYLE, VIEW_STYLE };
