'use strict';

const stamp = require('../lib/stamp');
const { accentVars } = require('../lib/accent');
const zone = require('../lib/zone');
const { say, lang, box, clientWords } = require('../lib/say');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PATHS = {
  studio: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/>',
  media: '<path d="M4 4h16v16H4z"/><path d="M4 9h16"/><path d="M9 9v11"/>',
  settings: '<path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h8M16 18h4"/><circle cx="16" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="14" cy="18" r="2"/>',
  account: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  logout: '<path d="M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5"/><path d="M15 16l4-4-4-4"/><path d="M19 12H9"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  bin: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>',
  download: '<path d="M12 4v12"/><path d="M7 11l5 5 5-5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  open: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  play: '<path d="M8 5v14l11-7z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  view: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  live: '<circle cx="12" cy="12" r="2.2"/><path d="M8 8a5.6 5.6 0 0 0 0 8M16 8a5.6 5.6 0 0 1 0 8M5 5a9.9 9.9 0 0 0 0 14M19 5a9.9 9.9 0 0 1 0 14"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/>',
};
const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name] || ''}</svg>`;

const MARK = '<svg class="brand-mark" viewBox="0 0 36 36" width="28" height="28" aria-hidden="true"><rect width="36" height="36" rx="9" fill="var(--accent)"/><g fill="none" stroke="var(--on-accent)" stroke-width="2.4" stroke-linecap="round"><rect x="14" y="7" width="8" height="14" rx="4"/><path d="M10 17a8 8 0 0 0 16 0M18 25v4"/></g></svg>';

const MENU = [
  { key: 'room', label: say.key('Room'), href: '/room', icon: 'studio' },
  { key: 'recordings', label: say.key('Recordings'), href: '/recordings', icon: 'media' },
  { key: 'live', label: say.key('Going Live'), href: '/going-live', icon: 'live' },
  { key: 'settings', label: say.key('Settings'), href: '/settings', icon: 'settings' },
];

const ACCOUNT = { key: 'account', label: say.key('Account'), href: '/account', icon: 'account' };
const HOME = [...MENU, ACCOUNT].map((i) => i.href);

const demoBar = (active) => `<div class="demo-bar"><span class="demo-bar__label">${esc(say('Demo'))}</span>${action({ path: '/settings/demo/delete', label: say('Delete Demo'), icon: 'bin', confirm: say('Press Again'), fields: { back: ([...MENU, ACCOUNT].find((i) => i.key === active) || MENU[0]).href } })}</div>`;

const scripts = (names) => ['say', 'lang-pick', ...names].map((n) => `<script src="${stamp.ui().url(`/ui/js/${n}.js`)}" defer></script>`).join('\n');

function head(title, accent, js) {
  const vars = accentVars(accent);
  return `<!doctype html>
<html lang="${lang()}"${vars ? ` style="${vars}"` : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="robots" content="noindex">
<title>${esc(title)} - Talkmorphic</title>
${clientWords(['ui/js'])}
<link rel="icon" href="/assets/mark.svg" type="image/svg+xml">
<link rel="stylesheet" href="${stamp.ui().url('/ui/css/style.css')}">
<link rel="stylesheet" href="${stamp.ui().url('/ui/css/host.css')}">
${scripts(js)}
</head>`;
}

const navLink = (item, active) => {
  const on = item.key === active;
  return `<a class="nav-link${on ? ' is-active' : ''}" href="${esc(item.href)}"${on ? ' aria-current="page"' : ''}>${icon(item.icon)}<span>${esc(say(item.label))}</span></a>`;
};

function page({ title, active, accent, body, js = [], demo = false }) {
  const phone = MENU.map((i) => `<a class="phone-bar__item${i.key === active ? ' is-active' : ''}" href="${esc(i.href)}"${i.key === active ? ' aria-current="page"' : ''}><span class="phone-bar__icon">${icon(i.icon)}</span><span>${esc(say(i.label))}</span></a>`).join('');
  return `${head(title, accent, ['autosave', 'confirm', 'copy', 'tip', ...js])}
<body class="shell">
  <a class="skip-link" href="#main-content">${esc(say('Skip to Content'))}</a>
  <div class="app">
    <input type="checkbox" id="nav-toggle" class="nav-toggle" aria-hidden="true">
    <aside class="sidebar">
      <div class="sidebar-top">
        <a class="brand" href="/room" aria-label="${esc(say('Room'))}">${MARK}<span>Talkmorphic</span></a>
        <label for="nav-toggle" class="nav-burger" title="${esc(say('Menu'))}" aria-label="${esc(say('Menu'))}">${icon('menu')}</label>
      </div>
      <div class="sidebar-menu">
        <nav class="sidenav" aria-label="${esc(say('Main'))}">
${MENU.map((i) => navLink(i, active)).join('\n')}
        </nav>
        <div class="sidebar-bottom">
          ${navLink(ACCOUNT, active)}
          <form method="post" action="/sign-out" class="nav-form"><button class="nav-link" type="submit">${icon('logout')}<span>${esc(say('Sign Out'))}</span></button></form>
        </div>
      </div>
    </aside>
    <main id="main-content" class="content panel">
${demo ? demoBar(active) : ''}<div class="page-top"><h1>${esc(title)}</h1>${box()}</div>
${body}
    </main>
    <nav class="phone-bar" aria-label="${esc(say('Main, short'))}">${phone}<a class="phone-bar__item${active === 'account' ? ' is-active' : ''}" href="/account"><span class="phone-bar__icon">${icon('account')}</span><span>${esc(say('Account'))}</span></a></nav>
  </div>
</body>
</html>`;
}

function door({ title, accent, body, js = [], tip = '' }) {
  return `${head(title, accent, tip ? ['tip', ...js] : js)}
<body>
<main class="door" id="content"><section class="card">
<div class="door-top"><p class="door-brand">${MARK}<span>Talkmorphic</span></p>${box()}</div>
<h1>${esc(title)}${tip ? ` ${info(say('About {title}', { title }), tip)}` : ''}</h1>
${body}
</section></main>
</body>
</html>`;
}

const INFO_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.5h.01"/></svg>';
const info = (label, tip) => `<button type="button" class="info-btn" data-tip="${esc(tip)}" aria-label="${esc(label)}">${INFO_SVG}</button>`;

function card({ id, title, body, wide = false, tip = '' }) {
  const heading = title && tip ? `<div class="card-head"><h2>${esc(title)}</h2>${info(say('About {title}', { title }), tip)}</div>` : title ? `<h2>${esc(title)}</h2>` : '';
  return `<section class="card${wide ? ' card-wide' : ''}"${id ? ` id="${esc(id)}"` : ''}>
${heading}
${body}
</section>`;
}

const cards = (list) => `<div class="host-grid">${list.join('\n')}</div>`;

function field({ label, name, type = 'text', value = '', error = '', autocomplete, maxlength, placeholder, required, inputmode, id, accept, readonly }) {
  const fid = id || `f-${name}`;
  const attrs = [
    autocomplete ? ` autocomplete="${esc(autocomplete)}"` : '',
    maxlength ? ` maxlength="${Number(maxlength)}"` : '',
    placeholder ? ` placeholder="${esc(placeholder)}"` : '',
    inputmode ? ` inputmode="${esc(inputmode)}"` : '',
    accept ? ` accept="${esc(accept)}"` : '',
    required ? ' required' : '',
    readonly ? ' readonly' : '',
    error ? ` aria-invalid="true" aria-describedby="${fid}-error"` : '',
  ].join('');
  const val = type === 'password' || type === 'file' ? '' : ` value="${esc(value)}"`;
  return `<div class="field${error ? ' has-error' : ''}"><label for="${fid}">${esc(label)}</label><input type="${esc(type)}" id="${fid}" name="${esc(name)}"${val}${attrs}>${error ? `<p class="error" id="${fid}-error">${esc(error)}</p>` : ''}</div>`;
}

function select({ label, name, value, options, id }) {
  const fid = id || `f-${name}`;
  const opts = options.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(value) ? ' selected' : ''}>${esc(l)}</option>`).join('');
  return `<div class="field"><label for="${fid}">${esc(label)}</label><select id="${fid}" name="${esc(name)}">${opts}</select></div>`;
}

function button({ label, kind = 'primary', name, value, icon: ic, confirm, formaction }) {
  return `<button class="btn btn-${kind}" type="submit"${name ? ` name="${esc(name)}"` : ''}${value !== undefined ? ` value="${esc(value)}"` : ''}${confirm ? ` data-confirm="${esc(confirm)}"` : ''}${formaction ? ` formaction="${esc(formaction)}"` : ''}>${ic ? icon(ic) : ''}<span>${esc(label)}</span></button>`;
}

const copyButton = (target, label, word = say('Copy')) => `<button type="button" class="btn btn-secondary" data-copy="${esc(target)}" aria-label="${esc(label)}"><span>${esc(word)}</span></button>`;

function action({ path, label, kind = 'secondary', icon: ic, confirm, fields = {} }) {
  const hidden = Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
  return `<form method="post" action="${esc(path)}" class="inline-form">${hidden}${button({ label, kind, icon: ic, confirm })}</form>`;
}

function preview(url, kind, name) {
  const see = kind === 'image';
  return `<button type="button" class="btn btn-secondary btn-small" data-preview="${esc(url)}" data-kind="${esc(kind)}" data-name="${esc(name)}" aria-label="${esc(see ? say('View {name}', { name }) : say('Play {name}', { name }))}">${icon(see ? 'view' : 'play')}<span>${esc(see ? say('View') : say('Play'))}</span></button>`;
}

const problem = (words) => (words ? `<p class="error" role="alert">${esc(words)}</p>` : '');

function masked(value) {
  const v = String(value || '');
  if (!v) return `<span class="hint-inline">${esc(say('Not set'))}</span>`;
  const shown = v.length < 12 ? 'X'.repeat(8) : `${v.slice(0, 4)}${'X'.repeat(Math.min(16, v.length - 8))}${v.slice(-4)}`;
  return `<span class="secret-masked">${esc(shown)}</span>`;
}

const bytesWords = (n) => {
  const b = Number(n) || 0;
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(b / 1e3))} KB`;
};

const minutesWords = (ms) => {
  const s = Math.round((Number(ms) || 0) / 1000);
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
};

const dayWords = (iso, session = {}) => zone.dayText(iso, session.timeZone || 'UTC', session.clock || '24');

module.exports = { HOME, esc, icon, info, copyButton, MARK, page, door, card, cards, field, select, button, action, problem, masked, bytesWords, minutesWords, dayWords, preview };
