'use strict';
const { LIMIT } = require('../lib/field-limit');
const { counter } = require('../lib/char-count');
const stamp = require('../lib/stamp');
const { TITLE_TEXT_MAX } = require('./look');
const { say, lang, box, clientWords } = require('../lib/say');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const shellAccent = require('../lib/accent').accentVars;
const accentVars = (hex) => { const v = shellAccent(hex); return v ? ` style="${v}"` : ''; };

function shell({ basePath, title, body, config }) {
  return `<!doctype html>
<html lang="${lang()}"${config ? accentVars(config.theme) : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${esc(title)}</title>
<link rel="icon" href="/assets/mark.svg" type="image/svg+xml">
<link rel="stylesheet" href="${stamp.studio().url(`${basePath}/assets/style.css`)}">
</head>
<body class="studio-page">
${body}
<script src="${stamp.studio().url(`${basePath}/assets/lang-pick.js`)}"></script>
${config ? `<script id="studio-config" type="application/json">${JSON.stringify(config).replace(/</g, '\\u003c')}</script>
${clientWords(['ui/js', 'studio/web', 'live/web', 'studio/signal.js', 'studio/youtube.js', 'studio/relay.js', 'live/hub.js', 'live/state.js'])}
<script src="${stamp.studio().url(`${basePath}/assets/say.js`)}"></script>
<script src="${stamp.studio().url(`${basePath}/assets/tip.js`)}"></script>
<script src="${stamp.studio().url(`${basePath}/assets/count.js`)}"></script>
<script src="${stamp.studio().url(`${basePath}/assets/steady.js`)}"></script>
<script src="${stamp.studio().url(`${basePath}/assets/splice.js`)}"></script>
<script src="${stamp.studio().url(`${basePath}/assets/mixer.js`)}"></script>
<script src="${stamp.studio().url(`${basePath}/assets/studio.js`)}"></script>` : ''}
</body>
</html>`;
}

const ICON = {
  record: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/></svg>',
  stop: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/></svg>',
  live: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="2.2"/><path d="M8 8a5.6 5.6 0 0 0 0 8M16 8a5.6 5.6 0 0 1 0 8M5 5a9.9 9.9 0 0 0 0 14M19 5a9.9 9.9 0 0 1 0 14"/></svg>',
  youtube: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="5.5" width="19" height="13" rx="3.5"/><path d="M10 9.2v5.6l4.8-2.8z" fill="currentColor"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="chev"><path d="M6 9l6 6 6-6"/></svg>',
  level: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 18V14M8 18V9M12 18V5M16 18v-7M20 18v-4"/></svg>',
  bell: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>',
  ad: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10v4a1 1 0 0 0 1 1h2l6 4V5L7 9H5a1 1 0 0 0-1 1z"/><path d="M17 9a4 4 0 0 1 0 6"/></svg>',
  layout: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16M15 4v16"/></svg>',
  columns: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="9.5" y="4" width="5" height="16" rx="1.5"/><rect x="16" y="4" width="5" height="16" rx="1.5"/></svg>',
  chapter: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>',
  more: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5.5" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="18.5" cy="12" r="1.4" fill="currentColor"/></svg>',
  mic: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  camera: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="6" width="13" height="12" rx="2.5"/><path d="M15.5 11l6-3.2v8.4l-6-3.2z"/></svg>',
  headphones: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="13" width="4" height="7" rx="1.5"/><rect x="17" y="13" width="4" height="7" rx="1.5"/></svg>',
  people: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4.5-6.2"/></svg>',
  link: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13.5a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.3 1.3"/><path d="M14 10.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.3-1.3"/></svg>',
  flag: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4M5 4h12l-2.5 4L17 12H5"/></svg>',
  play: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M10 8.5v7l5.5-3.5z"/></svg>',
  info: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>',
  grid: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="8" height="7" rx="1.5"/><rect x="13" y="4" width="8" height="7" rx="1.5"/><rect x="3" y="13" width="8" height="7" rx="1.5"/><rect x="13" y="13" width="8" height="7" rx="1.5"/></svg>',
  spotlight: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="10" rx="1.5"/><rect x="3" y="16" width="5" height="4" rx="1.2"/><rect x="9.5" y="16" width="5" height="4" rx="1.2"/><rect x="16" y="16" width="5" height="4" rx="1.2"/></svg>',
  mic2: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  micoff: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 9v5a3 3 0 0 0 5.1 2.1M15 10V6a3 3 0 0 0-5.6-1.5M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.9 3.4M12 18v3M4 4l16 16"/></svg>',
  hand: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 11V5.5a1.5 1.5 0 0 1 3 0V11V4a1.5 1.5 0 0 1 3 0v7V5.5a1.5 1.5 0 0 1 3 0V13a7 7 0 0 1-7 7h-.5a6 6 0 0 1-5.2-3L3 13.5a1.6 1.6 0 0 1 2.6-1.8L8 14"/></svg>',
  dim: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8"/></svg>',
  leave: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10"/></svg>',
  end: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v8M6.3 6.8a8 8 0 1 0 11.4 0"/></svg>',
  reclight: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="6"/></svg>',
  info2: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>',
  mirror: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18" stroke-dasharray="2 3"/><path d="M8 8L4 12l4 4M16 8l4 4-4 4"/></svg>',
  sound: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10.5h2.5L15 5.5v13l-8.5-5H4a1 1 0 0 1-1-1v-1a1 1 0 0 1 1-1z"/><path d="M19 9.5a4 4 0 0 1 0 5"/></svg>',
  clip: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M10 9.5l5 2.5-5 2.5z"/></svg>',
  sliders: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 21v-7M4 10V3M12 21v-4M12 13V3M20 21v-9M20 8V3"/><path d="M1 14h6M9 17h6M17 12h6"/></svg>',
  backdrop: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M3.4 16.2l4.6-4.6 3.5 3.5 3-3 6.1 6.1"/><circle cx="9" cy="9" r="1.4"/></svg>',
  nameblock: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 9.5h6M7 14h10"/></svg>',
  muteall: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 9v5a3 3 0 0 0 5.1 2.1M15 10V6a3 3 0 0 0-5.6-1.5M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.9 3.4M12 18v3M4 4l16 16"/></svg>',
  soundboard: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 17V5l11-2v12"/><circle cx="6" cy="17" r="3"/><circle cx="17" cy="15" r="3"/></svg>',
  palette: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.8 1.6-1.6 0-.5-.2-.9-.5-1.2-.3-.4-.5-.8-.5-1.3 0-.9.8-1.6 1.6-1.6H16a5 5 0 0 0 5-5c0-4-4-7.3-9-7.3z"/><circle cx="7.5" cy="11.5" r="1.2"/><circle cx="10.5" cy="7.5" r="1.2"/><circle cx="15" cy="7.8" r="1.2"/></svg>',
  reset: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/></svg>',
  screen: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8.5 20.5h7M12 9.5v4M12 9.5l-2 2M12 9.5l2 2"/></svg>',
};

const { info } = require('../host/ui');

function greenRoom({ isProducer, name }) {
  if (isProducer) {
    return `
    <label class="prow"><span class="lab">${esc(say('Your name'))} ${info(say('About your name'), say('Shown to the room. Producers are never on camera.'))}</span>
      <input id="my-name" type="text" maxlength="${LIMIT.greenRoomName}" autocomplete="name" placeholder="Tom Curd" value="${esc(name || '')}" aria-describedby="my-name-count">
      ${counter('my-name', LIMIT.greenRoomName, name)}
    </label>
    <span id="name-mark" hidden></span>`;
  }
  return `
    <div class="preview-video-wrap">
      <video id="self-view" autoplay playsinline muted aria-label="${esc(say('What your camera sees'))}"></video>
      <p class="self-off" id="self-off" hidden>${esc(say('Camera off'))}</p>
      <div class="mic-meter" aria-hidden="true"><div class="meter-fill" id="mic-meter"></div></div>
    </div>
    <div class="cam-cell">
      <div class="prow-pair">
        <label class="prow"><span class="lab">${esc(say('Camera'))} ${info(say('About the camera setting'), say('Camera used in the session. Check the preview.'))}</span>
          <select id="cam-pick" aria-label="${esc(say('Camera'))}"></select>
        </label>
        <button type="button" class="small-btn" id="mirror" aria-pressed="false" data-tip="${esc(say('Mirror Preview'))}" aria-label="${esc(say('Mirror Preview'))}">${ICON.mirror}</button>
        <label class="switch" for="cam-on" data-tip="${esc(say('Camera On'))}">
          <input type="checkbox" id="cam-on" role="switch" aria-checked="true" checked><span class="track" aria-hidden="true"></span><span class="sr-only">${esc(say('Camera on'))}</span>
        </label>
      </div>
      <span class="error" id="cam-problem" role="alert" hidden></span>
    </div>
    <label class="prow"><span class="lab">${esc(say('Zoom'))} <span class="soft" id="zoom-said">1.0x</span> ${info(say('About the zoom setting'), say('Crops your video so you fill more of the frame. Others see the change.'))}</span>
      <input type="range" id="zoom" min="1" max="3" step="0.1" value="1" aria-label="${esc(say('Camera zoom'))}">
    </label>
    <label class="prow"><span class="lab">${esc(say('Microphone'))} ${info(say('About the microphone setting'), say('Speak and check the level bar.'))}</span>
      <select id="mic-pick" aria-label="${esc(say('Microphone'))}"></select>
      <span class="error" id="mic-problem" role="alert" hidden></span>
      <span class="error" id="mic-silent" role="status" hidden></span>
    </label>
    <div class="prow-pair" id="check-spk">
      <label class="prow"><span class="lab">${esc(say('Speaker'))} ${info(say('About the speaker setting'), say('Use headphones to avoid echo.'))}</span>
        <select id="spk-pick" aria-label="${esc(say('Speaker'))}"></select>
      </label>
      <button type="button" class="small-btn" id="spk-test" data-tip="${esc(say('Test Sound'))}" aria-label="${esc(say('Test Sound'))}">${ICON.play}</button>
    </div>
    <div class="prow-pair banner-row">
      <label class="prow"><span class="lab">${esc(say('Banner title'))} ${info(say('About the banner title'), say('Main line of your name banner. Appears in the recording and stream.'))}</span>
        <input id="my-name" type="text" maxlength="${LIMIT.greenRoomName}" autocomplete="name" placeholder="Tom Curd" value="${esc(name || '')}" required aria-describedby="name-problem my-name-count">
        ${counter('my-name', LIMIT.greenRoomName, name)}
        <span class="error" id="name-problem" role="alert" hidden></span>
      </label>
      <label class="prow"><span class="lab">${esc(say('Banner subtitle'))} ${info(say('About the banner subtitle'), say('Optional. Second line of the banner, such as a website or handle.'))}</span>
        <input id="my-tagline" type="text" maxlength="${LIMIT.greenRoomTagline}" autocomplete="off" placeholder="Cheesemonger" aria-describedby="my-tagline-count">
        ${counter('my-tagline', LIMIT.greenRoomTagline, '')}
      </label>
    </div>
    <div class="prow" id="my-colours" hidden>
      <span class="lab">${esc(say('Banner Colour'))}</span>
      <div class="swatches" id="my-swatches"></div>
    </div>`;
}

function inviteTools(voices = 10) {
  return `
    <div class="rail-drawer rail-invite" id="pop-guests" hidden>
      <div class="hp-seat-new">
        <input id="seat-name" type="text" maxlength="40" placeholder="Tom Curd" aria-label="${esc(say('Host name'))}">
        <button type="button" class="hp-btn" id="seat-make" aria-label="${esc(say('Create host link'))}">${esc(say('Create Link'))}</button>
      </div>
      <ul class="seats" id="seats" aria-label="${esc(say('Host links'))}"></ul>
      <div class="hp-open" id="open-part">
        <div class="hp-seat-new">
          <input id="open-limit" type="number" min="1" max="${esc(voices)}" value="${esc(voices)}" aria-label="${esc(say('Places'))}">
          <button type="button" class="hp-btn" id="open-make" aria-label="${esc(say('Create group link'))}">${esc(say('Group Link'))}</button>
          ${info(say('About the open link'), say('Share one link with many people. Each person who opens it takes a place, up to your limit (maximum {n}). You admit each person at the door. Closing the link keeps existing places.', { n: Number(voices) || 10 }))}
        </div>
        <div class="hp-open-live" id="open-live" hidden>
          <code class="s-link" id="open-url" hidden></code>
          <span class="hp-open-count" id="open-count" aria-live="polite"></span>
          <button type="button" class="hp-btn" id="open-copy" aria-label="${esc(say('Copy the link for anybody'))}">${esc(say('Copy'))}</button>
          <button type="button" class="hp-btn" id="open-close" aria-label="${esc(say('Close the link for anybody'))}">${esc(say('Close'))}</button>
        </div>
      </div>
      <div class="hp-row">
        <button type="button" class="hp-btn" id="copy-producer" aria-label="${esc(say('Copy the producer link'))}">${esc(say('Copy Producer Link'))}</button>
        <button type="button" class="hp-btn" id="block" aria-label="${esc(say('Block this session'))}">${esc(say('Block Links'))}</button>
        ${info(say('About host links'), say('Host link: one per host, no account needed.\nProducer link: mutes and cues, never on camera.\nBlock links: stops every host link at once.'))}
      </div>
      <span class="inline-mark" id="copy-mark" aria-live="polite"></span>
      <p class="hp-note" id="block-note" aria-live="polite"></p>
    </div>`;
}

const ctl = (id, icon, word, label, { cls = '', tip = '', attrs = '' } = {}) =>
  `<button type="button" class="ctl${cls ? ' ' + cls : ''}" id="${id}" aria-label="${esc(label)}"${tip ? ` data-tip="${esc(tip)}"` : ''}${attrs ? ' ' + attrs : ''}>${icon}<span class="ctl-word">${esc(word)}</span></button>`;

function hostRail({ quick = false, voices = 10, coHost = false, youtube = false }) {
  return `
    <section class="rail-session" aria-label="${esc(quick ? say('Quick record') : say('The session'))}">
      ${coHost ? `<p class="rail-say" id="co-host-say">${esc(say('You are recording for the main host. They resume when they return.'))}</p>` : ''}
      <button type="button" class="rail-btn rail-rec" id="record" aria-label="${esc(say('Start recording'))}">${ICON.record}<span>${esc(say('Record'))}</span></button>
      <button type="button" class="rail-btn rail-rec stop" id="stop" hidden aria-label="${esc(say('Stop recording'))}">${ICON.stop}<span>${esc(say('Stop'))}</span><span class="rail-clock" id="clock-in-button">00:00</span></button>
      <div class="take-files" id="take-files" hidden><h3 class="rail-h">${esc(say('Last Recording'))}</h3><ul class="uploads" id="uploads" aria-live="polite"></ul></div>
      <span id="rec-state" class="visually-hidden">${esc(say('Not recording'))}</span>
      <button type="button" class="rail-btn" id="hp-live" data-pop="pop-live" aria-expanded="false" aria-label="${esc(say('Go live'))}">${ICON.live}<span>${esc(say('Go Live'))}</span>${ICON.chevron}</button>
      <div class="rail-drawer hp-pop-live" id="pop-live" hidden></div>
      <button type="button" class="rail-btn" id="hp-yt" data-pop="pop-yt" aria-expanded="false" aria-label="YouTube">${ICON.youtube}<span id="yt-word">YouTube</span>${ICON.chevron}</button>
      <div class="rail-drawer" id="pop-yt" hidden>${youtube ? `
        <p class="rail-say rail-warn" id="yt-note" aria-live="polite"></p>
        <button type="button" class="hp-btn" id="yt-go" aria-label="${esc(say('Start streaming to YouTube'))}">${esc(say('Start Streaming'))}</button>` : `
        <p class="rail-say">${esc(say('Not set up'))}</p>
        <a class="hp-btn" href="/going-live#youtube" target="_blank" rel="noopener">${esc(say('Set Up YouTube'))}</a>`}
      </div>
    </section>
    ${quick ? `<section class="rail-sec rail-marks">${markTools()}</section>` : ''}
    <section class="rail-sec" aria-labelledby="people-h">
      <h3 class="rail-h" id="people-h">${esc(say('In the Room'))} <span class="rail-count" id="people-count"></span></h3>
      <ul class="people" id="people" aria-label="${esc(say('Who is here'))}"></ul>
    </section>
    <section class="rail-sec">
      <button type="button" class="rail-btn" id="hp-invite" data-pop="pop-guests" aria-expanded="false" aria-label="${esc(say('Invite'))}">${ICON.link}<span>${esc(say('Invite'))}</span>${ICON.chevron}</button>
      ${inviteTools(voices)}
    </section>`;
}

const markTools = () => `
      <h3 class="rail-h">${esc(say('Chapters'))}</h3>
      <div class="hp-part" id="mark-part" hidden>
        <div class="hp-row">
          <input id="mark-label" type="text" maxlength="120" placeholder="Intro" aria-label="${esc(say('Chapter title'))}">
          <button type="button" class="hp-btn" id="mark" aria-label="${esc(say('Add chapter'))}">${ICON.flag}</button>
          <button type="button" class="hp-btn" id="note" aria-label="${esc(say('Add note'))}">${esc(say('Note'))}</button>
        </div>
        <ol class="marks" id="marks" aria-label="${esc(say('Chapters marked so far'))}"></ol>
        <div class="mark-row" id="mark-row" hidden></div>
      </div>
`;

function hostBar({ pictures, quick = false, canEnd = false }) {
  const options = pictures.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  const pops = `
    <div class="bar-pop" id="pop-layout" hidden role="group" aria-label="${esc(say('Layout'))}">
      <h3 class="rail-h">${esc(say('Layout'))}</h3>
      <div class="pop-choices">
        <button type="button" class="pop-choice" data-layout="grid" aria-label="${esc(say('Grid'))}">${ICON.grid}<span>${esc(say('Grid'))}</span></button>
        <button type="button" class="pop-choice" data-layout="spotlight" aria-label="${esc(say('Spotlight'))}">${ICON.spotlight}<span>${esc(say('Spotlight'))}</span></button>
        <button type="button" class="pop-choice" data-layout="columns" aria-label="${esc(say('Columns'))}">${ICON.columns}<span>${esc(say('Columns'))}</span></button>
      </div>
    </div>
    <div class="bar-pop" id="pop-colours" hidden>
      <h3 class="rail-h">${esc(say('Name Banners'))}</h3>
      <div class="hp-palette"><div id="banner-swatches" class="contents"></div>
        <input type="text" id="banner-hex" class="hp-hex" maxlength="7" spellcheck="false" placeholder="#FF5721" aria-label="${esc(say('Banner colour hex'))}"></div>
      <div class="hp-row">
        <button type="button" class="hp-btn" data-banners="each" aria-label="${esc(say('Random colours'))}">${esc(say('Random'))}</button>
        <button type="button" class="hp-btn" data-banners="guests" aria-label="${esc(say('Hosts Choose'))}">${esc(say('Hosts Choose'))}</button>
      </div>
      <h3 class="rail-h">${esc(say('Title Block'))}</h3>
      <label class="prow-pair title-on-row" for="title-on"><span class="lab">${esc(say('Show'))}</span>
        <span class="switch"><input type="checkbox" id="title-on" role="switch" aria-checked="false"><span class="track" aria-hidden="true"></span><span class="sr-only">${esc(say('Show title block'))}</span></span></label>
      <select id="title-image" aria-label="${esc(say('Title image'))}"><option value="none">${esc(say('No Image'))}</option><option value="logo">${esc(say('Logo'))}</option>${options}</select>
      <input type="text" id="title-text" maxlength="${TITLE_TEXT_MAX}" placeholder="Morning Coffee" aria-label="${esc(say('Title words'))}">
      <div class="hp-palette"><div id="title-swatches" class="contents"></div>
        <input type="text" id="title-hex" class="hp-hex" maxlength="7" spellcheck="false" placeholder="#FF5721" aria-label="${esc(say('Title block colour hex'))}"></div>
    </div>
    <div class="bar-pop" id="pop-backdrop" hidden>
      <h3 class="rail-h">${esc(say('Backdrop'))}</h3>
      <div class="hp-seg" role="group" aria-label="${esc(say('Backdrop kind'))}">
        <button type="button" class="hp-btn" id="backdrop-kind-colour" aria-pressed="true">${esc(say('Colour'))}</button>
        <button type="button" class="hp-btn" id="backdrop-kind-picture" aria-pressed="false">${esc(say('Picture'))}</button>
      </div>
      <div id="backdrop-colour-tools" class="hp-palette"><div id="backdrop-swatches" class="contents"></div>
        <input type="text" id="backdrop-hex" class="hp-hex" maxlength="7" spellcheck="false" placeholder="#FF5721" aria-label="${esc(say('Backdrop colour hex'))}">
        <button type="button" class="hp-reset" id="backdrop-reset" data-tip="${esc(say('Reset'))}" aria-label="${esc(say('Reset'))}">${ICON.reset}</button></div>
      <div class="hp-styles" id="backdrop-styles" role="group" aria-label="${esc(say('Backdrop style'))}">
        <button type="button" class="hp-btn" data-style="colour" aria-pressed="true">${esc(say('Solid'))}</button>
        <button type="button" class="hp-btn" data-style="pattern" aria-pressed="false">${esc(say('Logo'))}</button>
      </div>
      <select id="backdrop-picture" hidden aria-label="${esc(say('Picture'))}"><option value="">${esc(say('None'))}</option>${options}</select>
    </div>
    ${quick ? '' : `<div class="bar-pop" id="pop-marks" hidden>${markTools()}</div>`}
    <div class="bar-pop bar-pop-more" id="pop-more" hidden><div class="more-home" id="more-home"></div></div>`;
  const sep = '<span class="ctl-sep" aria-hidden="true"></span>';
  return `
    ${ctl('mic-toggle', ICON.mic2, say('Mic'), say('Mute'))}
    ${ctl('cam-toggle', ICON.camera, say('Camera'), say('Camera Off'))}
    ${ctl('share', ICON.screen, say('Share'), say('Share Screen'))}
    ${sep}
    ${ctl('mute-all', ICON.muteall, say('Mute All'), say('Mute everybody'))}
    ${ctl('auto-level', ICON.level, say('Auto Level'), say('Evens out voice levels'), { cls: 'on', attrs: 'aria-pressed="true"' })}
    ${ctl('soundboard', ICON.soundboard, say('Clips'), say('Clips'))}
    ${sep}
    ${ctl('open-layout', ICON.layout, say('Layout'), say('Layout'), { attrs: 'data-pop="pop-layout" aria-expanded="false"' })}
    <span class="more-set" id="more-set">
      ${ctl('hp-sub', ICON.bell, say('Subscribe'), say('Show Subscribe'))}
      ${ctl('hp-ad', ICON.ad, say('Ad'), say('Show Ad'))}
      ${ctl('open-colours', ICON.palette, say('Colours'), say('Banner and title colours'), { attrs: 'data-pop="pop-colours" aria-expanded="false"' })}
      ${ctl('open-backdrop', ICON.backdrop, say('Backdrop'), say('Backdrop'), { attrs: 'data-pop="pop-backdrop" aria-expanded="false"' })}
    </span>
    ${ctl('open-more', ICON.more, say('More'), say('More'), { attrs: 'data-pop="pop-more" aria-expanded="false" hidden' })}
    ${sep}
    ${quick ? '' : ctl('open-marks', ICON.chapter, say('Chapters'), say('Chapters'), { attrs: 'data-pop="pop-marks" aria-expanded="false"' })}
    ${ctl('tips-toggle', ICON.info, say('Tips'), say('Hide Tips'), { cls: 'on', attrs: 'aria-pressed="true"' })}
    ${ctl('dim', ICON.dim, say('Dim'), say('Dim'))}
    ${canEnd ? ctl('end', ICON.end, say('End'), say('End'), { cls: 'leave' }) : ''}
    ${ctl('leave', ICON.leave, say('Leave'), say('Leave'), { cls: 'leave' })}
    <div class="bar-pops">${pops}</div>`;
}

function soundBar({ sounds = [], clips = [] }) {
  const tile = (m, kind) => kind === 'clip'
    ? `<button type="button" class="sb-intro" data-play="${esc(m.id)}" data-kind="clip" aria-label="${esc(say('Play {name}', { name: m.name }))}"><span class="sb-name">${esc(m.name)}</span><span class="sb-hint">${esc(say('Video'))}</span></button>`
    : `<div class="sb-tile"><button type="button" class="sb-play" data-play="${esc(m.id)}" data-kind="sound" aria-label="${esc(say('Play {name}', { name: m.name }))}"><span class="sb-name">${esc(m.name)}</span><span class="sb-hint">${esc(say('Overlay'))}</span></button><button type="button" class="sb-solo" data-solo="${esc(m.id)}" data-tip="${esc(say('Mute All and Play'))}" aria-label="${esc(say('Mute all and play {name}', { name: m.name }))}">${ICON.muteall}</button></div>`;
  const groups = [];
  if (clips.length) groups.push(`<div class="sb-group"><span class="sb-group-label" data-tip="${esc(say('Clips fill the screen and recording'))}">${ICON.clip}</span><div class="sb-group-row">${clips.map((m) => tile(m, 'clip')).join('')}</div></div>`);
  if (sounds.length) groups.push(`<div class="sb-group"><span class="sb-group-label" data-tip="${esc(say('Sound bites play over speakers or mute all first'))}">${ICON.sound}</span><div class="sb-group-row">${sounds.map((m) => tile(m, 'sound')).join('')}</div></div>`);
  return `<div class="sound-bar" id="sound-bar" hidden>
    <div class="sound-bar-list">${groups.join('') || `<span class="sb-empty">${esc(say('No clips yet'))}</span>`}</div>
    <button type="button" class="sound-bar-close" id="sound-bar-close" aria-label="${esc(say('Close'))}">&#x2715;</button>
  </div>`;
}

function preflightSection({ quick, isHost, isProducer, coHost, name, recordingsPath }) {
  return `<!-- The join card, the earlier studio's: one card in the middle of the
       screen, the preview at the top, a row for each setting, the one
       button at the foot. -->
  <section class="preview-card" id="preflight" aria-labelledby="preflight-h">
    <div class="page-top"><h1 id="preflight-h">${esc(quick ? say('Quick Record') : say('Green Room'))}</h1>${box()}</div>
    ${greenRoom({ isProducer, name })}
    <div class="join-row">
      ${isHost
        ? `<button type="button" class="btn-big" id="start" disabled>${esc(quick ? say('Start Recording') : say('Join Session'))}</button>`
        : `<button type="button" class="btn-big" id="ready" disabled>${esc(say('Join Session'))}</button>`}
      <button type="button" class="ctl leave" id="bow-out">${ICON.leave}<span class="ctl-word">${esc(say('Leave'))}</span></button>
    </div>
    <p class="big-note" id="start-why" aria-live="polite"></p>
    <p class="big-note" id="start-note" aria-live="polite"></p>
    ${isHost && !coHost ? `<p class="join-row" id="see-recording-row" hidden><a class="btn-quiet see-recording" id="see-recording" href="${esc(recordingsPath)}">${esc(say('View Recording'))}</a></p>` : ''}
  </section>`;
}

function hostChatAside({ isHost, isProducer }) {
  return isHost ? `<!-- The chat, docked beside the session while it is live. -->
      <aside class="host-chat" id="host-chat" hidden aria-label="${esc(say('Live chat'))}"><div class="chat-head">${esc(say('Chat'))} <span class="soft" id="host-chat-count"></span></div></aside>`
        : !isProducer ? `<!-- Empty, and filled only for a guest the main host gives the chat to. -->
      <aside class="host-chat" id="host-chat" hidden aria-label="${esc(say('Live chat'))}"><div class="chat-head">${esc(say('Chat'))}</div></aside>` : '';
}

const CHAT_ON_SCREEN = `<div class="chat-onscreen" id="chat-onscreen" hidden><span id="chat-onscreen-text"></span><button type="button" class="chat-onscreen-x" id="chat-onscreen-x" aria-label="${esc(say('Take it off the screen'))}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`;

function stageBlock({ isHost, sounds, clips }) {
  return `<div class="stage" id="stage">
        <div class="stage-frame" id="frame">
        <div class="bd-pattern" id="bd-pattern" hidden aria-hidden="true"></div>
        <div class="tiles" id="tiles"></div>
        <video id="programme" autoplay playsinline ${isHost ? 'hidden' : ''} aria-label="${esc(say('Programme view'))}"></video>
        ${isHost ? `<header class="banner" id="banner" hidden>
          <img id="banner-logo" alt="">
          <div id="banner-title"></div>
        </header>
        <div class="title-menu" id="title-menu" hidden role="menu" aria-label="${esc(say('The session\'s block'))}">
          <button type="button" id="tm-bigger" role="menuitem">${esc(say('Bigger'))}</button>
          <button type="button" id="tm-smaller" role="menuitem">${esc(say('Smaller'))}</button>
          <hr>
          <div class="tm-label">${esc(say('Logo Position'))}</div>
          <button type="button" class="tm-place" data-place="left" role="menuitem">${esc(say('Left'))}</button>
          <button type="button" class="tm-place" data-place="right" role="menuitem">${esc(say('Right'))}</button>
          <button type="button" class="tm-place" data-place="top" role="menuitem">${esc(say('Above'))}</button>
          <button type="button" class="tm-place" data-place="bottom" role="menuitem">${esc(say('Below'))}</button>
        </div>
        <div class="stage-overlay" id="stage-overlay" hidden aria-live="polite"></div>
        <div class="intro-overlay" id="intro-overlay" hidden></div>` : ''}
        ${isHost ? CHAT_ON_SCREEN : ''}
        <div class="cue" id="cue" hidden aria-live="assertive"></div>
        <!-- Said over the picture while the main host is away, which is
             when the picture has stopped (docs/studio-co-host.md). -->
        <p class="stage-note" id="stage-note" role="status" hidden></p>
        </div>
        ${isHost ? soundBar({ sounds, clips }) : CHAT_ON_SCREEN}
      </div>`;
}

function sidePanel({ isHost, isProducer, quick, voices, coHost, youtube }) {
  return isHost ? `<aside class="host-panel rail" id="host-panel">${hostRail({ quick, voices, coHost, youtube })}</aside>`
        : isProducer ? `<aside class="host-panel" id="host-panel"><header class="hp-head">${ICON.sliders}<h2>${esc(say('Producer'))}</h2></header>
        <ul class="people" id="people" aria-label="${esc(say('Who is here'))}"></ul>
        <div class="hp-part" id="mark-part" hidden>
          <div class="hp-row">
            <input id="mark-label" type="text" maxlength="120" placeholder="Intro" aria-label="${esc(say('Chapter title'))}">
            <button type="button" class="hp-btn" id="mark" data-tip="${esc(say('Add Chapter'))}" aria-label="${esc(say('Add chapter'))}">${ICON.flag}</button>
            <button type="button" class="hp-btn" id="note" data-tip="${esc(say('Add Note'))}" aria-label="${esc(say('Add note'))}">${esc(say('Note'))}</button>
          </div>
          <ol class="marks" id="marks" aria-label="${esc(say('Chapters marked so far'))}"></ol>
          <div class="mark-row" id="mark-row" hidden></div>
        </div></aside>`
        : `<span id="rec-state" hidden>${esc(say('Not recording'))}</span>
      <aside class="host-panel" id="take-files" hidden aria-label="${esc(say('Your last recording'))}"><h3>${esc(say('Last Recording'))}</h3><ul class="uploads" id="uploads" aria-live="polite"></ul></aside>`;
}

function controlsFooter({ isHost, isProducer, pictures, quick, canEnd }) {
  return `<footer class="controls">
      ${isHost ? hostBar({ pictures, quick, canEnd }) : `
      <div class="my-colours-pop" id="my-colour-pop" hidden></div>
      ${!isProducer ? ctl('my-colour-btn', ICON.palette, say('Colour'), say('Banner colour'), { attrs: 'hidden' }) : ''}
      ${ctl('rec-light', ICON.reclight, say('Recording'), say('Recording'), { cls: 'rec-light', tip: say('Red while recording') })}
      ${!isProducer ? ctl('hand', ICON.hand, say('Hand'), say('Raise Hand')) : ''}
      ${!isProducer ? ctl('mic-toggle', ICON.mic2, say('Mic'), say('Mute')) : ''}
      ${!isProducer ? ctl('cam-toggle', ICON.camera, say('Camera'), say('Camera Off')) : ''}
      ${!isProducer ? ctl('share', ICON.screen, say('Share'), say('Share Screen'), { tip: say('Main host must allow sharing'), attrs: 'disabled' }) : ''}
      ${ctl('dim', ICON.dim, say('Dim'), say('Dim'))}
      ${ctl('leave', ICON.leave, say('Leave'), say('Leave'), { cls: 'leave' })}`}
    </footer>`;
}

function sessionSection(a) {
  return `<section class="session" id="live" hidden aria-labelledby="live-h">
    <h2 id="live-h" class="visually-hidden">${esc(say('Session'))}</h2>
    <!-- Said when the call connects but nothing comes through, so a
         black tile never sits there unexplained (the earlier studio's). -->
    <div class="media-warning" id="media-warning" role="status" hidden>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 16.5h.01"/></svg>
      <div><b>${esc(say('No video or audio'))}</b> <span id="media-warning-text"></span></div>
      <button type="button" class="media-warning-close" id="media-warning-close" aria-label="${esc(say('Close'))}">&#x2715;</button>
    </div>
    <div class="session-body">
      ${hostChatAside(a)}
      ${stageBlock(a)}
      ${sidePanel(a)}
    </div>
    ${controlsFooter(a)}
  </section>`;
}

function recordPage({ basePath, code, token, seat, name, sessionTitle, links, theme, look, logo = '', seats = [], pictures = [], sounds = [], clips = [], youtube = false, quick = false, voices = 10, recordingsPath = '', roomsPath = '', coHost = false, lasting = false, demo = [] }) {
  const isHost = seat === 'host';
  const isProducer = seat === 'producer';
  const seatWord = isHost ? (coHost ? say('Co-host') : say('Main host')) : isProducer ? say('Producer') : say('Host');
  const a = { isHost, isProducer, quick, coHost, canEnd: isHost && !coHost && lasting, name, sounds, clips, voices, pictures, recordingsPath, youtube };
  const body = `
<main class="studio${quick ? ' quick' : ''}" data-seat="${seat}">
  <span id="seat-word" hidden>${esc(seatWord)}</span><span id="status-word" hidden>${esc(say('Getting ready'))}</span><span id="clock" hidden>00:00</span>


  ${preflightSection(a)}

  <!-- The room: the picture, the main host's column beside it, the round
       controls along the foot. -->
  ${sessionSection(a)}

  <p class="studio-problem" id="problem" hidden aria-live="polite"></p>
</main>`;
  return shell({
    basePath,
    title: say('Record · {title}', { title: sessionTitle || 'Talkmorphic' }),
    body,
    config: {
      basePath, code, token, seat, name: name || '', sessionTitle: sessionTitle || '',
      links: links || null,
      theme: theme || '#FF5721',
      look: look || { layout: 'grid', spotlight: null, backdrop: { kind: 'colour', value: theme || '#09090b' }, lowerThirds: true, video: true },
      logo: logo || '',
      seats, pictures, youtube: Boolean(youtube), quick: Boolean(quick), voices: Number(voices) || 10, lasting: Boolean(lasting),
      recordingsPath: recordingsPath || '', roomsPath: roomsPath || '', coHost: Boolean(coHost), demo,
    },
  });
}

function expiredPage({ basePath }) {
  return shell({
    basePath,
    title: say('This link has expired'),
    body: `<main class="studio"><section class="card"><div class="page-top"><h2>${esc(say('Link Expired'))}</h2>${box()}</div>
<p class="big-note">${esc(say('Ask the main host for a new link.'))}</p></section></main>`,
  });
}

function roomOffPage({ basePath }) {
  return shell({
    basePath,
    title: say('Room Closed'),
    body: `<main class="studio"><section class="card"><div class="page-top"><h2>${esc(say('Room Closed'))}</h2>${box()}</div>
<p class="big-note">${esc(say('Try again at session time.'))}</p></section></main>`,
  });
}

function blockedPage({ basePath }) {
  return shell({
    basePath,
    title: say('You cannot join this room'),
    body: `<main class="studio"><section class="card"><div class="page-top"><h2>${esc(say('Access Removed'))}</h2>${box()}</div>
<p class="big-note">${esc(say('The main host removed you. This link no longer works.'))}</p></section></main>`,
  });
}

function openLinkPage({ basePath, problem, limit }) {
  const full = problem === 'full';
  return shell({
    basePath,
    title: full ? say('Round Table Full') : say('Link Closed'),
    body: `<main class="studio"><section class="card"><div class="page-top"><h2>${esc(full ? say('Round Table Full') : say('Link Closed'))}</h2>${box()}</div>
<p class="big-note">${esc(full
    ? say('All {n} places are taken. Ask the main host for your own link.', { n: limit })
    : say('The main host closed this link. Ask for a new one.'))}</p></section></main>`,
  });
}

module.exports = { accentVars, recordPage, expiredPage, blockedPage, openLinkPage, esc, ICON, roomOffPage };
