'use strict';

const { say } = require('../lib/say');
const state = require('./state');
const stamp = require('../lib/stamp');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STYLE = `
.live-panel{margin-top:20px}
.live-panel .live-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:0 0 12px}
.live-panel .live-where{display:grid;grid-template-columns:1fr auto;gap:8px 10px;align-items:center;margin:0 0 12px}
.live-panel .live-where > span{grid-column:1/-1;opacity:.75;font-size:.9rem}
.live-panel code.live-address{word-break:break-all;background:rgba(255,255,255,.04);border-radius:8px;padding:10px 12px;font-size:.9rem}
.live-panel .live-lines{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;max-height:40vh;overflow-y:auto}
.live-panel .live-line{align-self:flex-start;max-width:85%;background:var(--raised);border-radius:var(--radius) var(--radius) var(--radius) 2px;padding:6px 10px}
.live-panel .live-line[tabindex]{cursor:context-menu}
.live-panel .live-line:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.live-panel .live-line .who{font-weight:700;font-size:.8rem;color:var(--accent)}
.live-panel .live-line .who .seat{color:var(--muted-fg);font-weight:400;margin-left:6px}
.live-panel .live-line .said{margin:2px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}
.chat-menu{position:fixed;z-index:60;min-width:12rem;padding:5px;background:var(--raised);border:1px solid var(--raised-border);border-radius:10px;box-shadow:var(--shadow-float);display:flex;flex-direction:column}
.chat-menu button{font:inherit;font-size:14px;text-align:left;background:none;border:0;border-radius:6px;color:var(--fg);padding:7px 10px;cursor:pointer}
.chat-menu button:hover,.chat-menu button:focus-visible{background:var(--panel)}
.chat-menu button.is-on{color:var(--accent)}
.live-panel .live-say{display:flex;gap:8px;margin-top:12px}
.live-panel .live-say input{flex:1}
.live-panel .live-note{opacity:.75;margin:6px 0 0;font-size:.9rem}
.live-panel .on-air{font-weight:700}
.live-panel .live-countdown label{margin-right:auto;cursor:pointer}
.live-panel .live-countdown select{width:auto;min-width:0;padding:4px 8px;font-size:.8125rem}
`;

const ARROW_L = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
const ARROW_R = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
const OPEN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';
const COPY = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';

function panel({ seat, live, addresses, sessionTitle = '' }) {
  if (seat === 'moderator') {
    return `<section class="live-panel" id="live-panel" aria-labelledby="live-panel-h">
  <h2 id="live-panel-h" class="visually-hidden">${esc(say('Live chat'))}</h2>
  <ul class="live-lines" id="live-lines" aria-live="polite"></ul>
  <p class="live-note" id="live-problem" hidden role="alert"></p>
</section>`;
  }
  const isHost = seat === 'host';
  return `<section class="card live-panel" id="live-panel" hidden aria-labelledby="live-panel-h">
  <h2 id="live-panel-h">${esc(say('Live'))}</h2>
  ${isHost ? `<button type="button" class="btn-big live-go" id="live-go" aria-label="${esc(say('Go live'))}">${esc(live.on ? say('Stop Live') : say('Go Live'))}</button>
  <p class="big-note" id="live-state">${live.on ? esc(say('Live')) : ''}</p>
  <label class="live-line-row live-who">
    <span>${esc(say('Chat'))}</span>
    <span class="switch" title="${esc(say('Let guests write in the chat'))}">
      <input type="checkbox" id="live-chat" aria-label="${esc(say('Let guests write in the chat'))}"${state.chatOn(live) ? ' checked' : ''}><span class="switch-track"></span>
    </span>
  </label>` : `<p class="big-note" id="live-state">${esc(live.on ? say('Live') : say('Not live'))}</p>`}

  <div class="live-where">
    <div class="live-link"><span class="live-link-name">${esc(say('Watch'))}</span><code class="live-address" id="live-address">${esc(addresses.watch)}</code><button type="button" class="live-copy" data-live-copy="#live-address" data-tip="${esc(say('Copy watch address'))}" aria-label="${esc(say('Copy watch address'))}">${COPY}</button><a class="live-copy" href="${esc(addresses.watch)}" target="_blank" rel="noopener" data-tip="${esc(say('Open the watch page in a new tab'))}" aria-label="${esc(say('Open the watch page in a new tab'))}">${OPEN}</a></div>
    <div class="live-link"><span class="live-link-name">OBS</span><code class="live-address" id="live-view">${esc(addresses.view)}</code><button type="button" class="live-copy" data-live-copy="#live-view" data-tip="${esc(say('Copy OBS address'))}" aria-label="${esc(say('Copy OBS address'))}">${COPY}</button></div>
  </div>
  ${isHost ? `<div class="live-next">
    <span class="live-link-name">${esc(say('Next session'))}</span>
    <div class="live-step" role="group" aria-label="${esc(say('The day of the next session'))}">
      <button type="button" class="live-step-btn" data-next-step="day" data-dir="-1" aria-label="${esc(say('A day earlier'))}">${ARROW_L}</button>
      <output class="live-step-say" id="live-next-day-words" aria-live="polite"></output>
      <button type="button" class="live-step-btn" data-next-step="day" data-dir="1" aria-label="${esc(say('A day later'))}">${ARROW_R}</button>
    </div>
    <div class="live-step" role="group" aria-label="${esc(say('The time of the next session'))}">
      <button type="button" class="live-step-btn" data-next-step="time" data-dir="-1" aria-label="${esc(say('A quarter of an hour earlier'))}">${ARROW_L}</button>
      <output class="live-step-say" id="live-next-time-words" aria-live="polite"></output>
      <button type="button" class="live-step-btn" data-next-step="time" data-dir="1" aria-label="${esc(say('A quarter of an hour later'))}">${ARROW_R}</button>
    </div>
    <input type="hidden" id="live-next-date">
    <input type="hidden" id="live-next-time">
    <span id="live-next-mark" class="visually-hidden" aria-live="polite"></span>
  </div>
  <div class="live-line-row live-countdown">
    <label for="live-countdown-on">${esc(say('Countdown'))}</label>
    <select id="live-countdown-min" aria-label="${esc(say('Countdown length'))}">${state.COUNTDOWNS.map((m) => `<option value="${m}"${m === (live.countdown || 5) ? ' selected' : ''}>${esc(say('{n} min', { n: m }))}</option>`).join('')}</select>
    <span class="switch" data-tip="${esc(say('Count down to the next session before it starts'))}">
      <input type="checkbox" id="live-countdown-on" aria-label="${esc(say('Countdown'))}"${live.countdownOn ? ' checked' : ''}><span class="switch-track"></span>
    </span>
  </div>` : ''}

  <h3 class="live-chat-h">${esc(say('Chat'))}</h3>
  <ul class="live-lines" id="live-lines" aria-live="polite"></ul>
  <form class="live-say" id="live-say" autocomplete="off">
    <input id="live-text" type="text" maxlength="500" placeholder="${esc(say('Thanks for watching'))}" aria-label="${esc(say('Chat message'))}">
    <button type="submit" class="btn-quiet">${esc(say('Send'))}</button>
  </form>
  <p class="live-note" id="live-watching"></p>
  <p class="live-note" id="live-problem" hidden role="alert"></p>
</section>`;
}

function tail({ basePath, sessionId, seat, name, addresses, live, clock = '24' }) {
  const cfg = { basePath, sessionId, seat, name: name || '', addresses, on: Boolean(live.on), chat: state.chatOn(live), nextAt: live.nextAt || '', clock };
  return `${require('../lib/page-files').sheet('live-room.css')}
<script id="live-panel-config" type="application/json">${JSON.stringify(cfg).replace(/</g, '\\u003c')}</script>
<script src="${stamp.live().url(`${basePath}/assets/live.js`)}"></script>`;
}

module.exports = { panel, tail, STYLE, esc };
