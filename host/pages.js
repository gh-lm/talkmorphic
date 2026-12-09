'use strict';

const ui = require('./ui');
const stamp = require('../lib/stamp');
const totp = require('../lib/totp');
const { LIMIT } = require('../lib/field-limit');

const { esc, field, button, card, cards, problem } = ui;
const CODE_MAX = 16;
const { WATCH_TEXT_MAX: LIMIT_WATCH, CHAT_SECONDS } = require('../lib/session');
const { backupCard } = require('./backup');
const zone = require('../lib/zone');
const { OPEN_MAX } = require('../studio/signal');
const { say } = require('../lib/say');

const oops = (words) => (words ? say(words) : '');


function setup({ accent, email = '', errors = {}, link = '', locked = false }) {
  return ui.door({
    title: say('Set Up the Studio'),
    accent,
    body: `<form method="post" action="/setup" class="stacked-form">
<input type="hidden" name="t" value="${esc(link)}">${field({ label: say('Email'), name: 'email', type: 'email', value: email, autocomplete: 'username', required: true, maxlength: 254, placeholder: 'john@example.com', error: oops(errors.email), readonly: locked })}
${field({ label: say('Password'), name: 'password', type: 'password', autocomplete: 'new-password', required: true, maxlength: 200, error: oops(errors.password) })}
${button({ label: say('Set Up') })}
</form>`,
  });
}

function setupClosed({ accent }) {
  return ui.door({ title: say('Link Needed'), accent, tip: say('Open the setup link.'), body: '' });
}

function secretBlock(secret) {
  return `<p class="addr-label">${esc(say('Key'))}</p>
<p><code class="totp-secret">${esc(secret.replace(/(.{4})/g, '$1 ').trim())}</code></p>
<p class="hint"><a href="${esc(totp.otpauth(secret, 'host'))}">${esc(say('Open Authenticator'))}</a></p>`;
}

function signIn({ accent, code = false, passkeys = false, email = '', error = '', passkeyError = '' }) {
  const door = passkeys ? `<div class="passkey-door">
<button type="button" class="btn btn-primary" data-passkey="get" data-form="passkey-form" data-options="/sign-in/passkey/options"><span>${esc(say('Use Passkey'))}</span></button>
${problem(oops(passkeyError))}
</div>
<form method="post" action="/sign-in/passkey" id="passkey-form" hidden>
<input type="hidden" name="id"><input type="hidden" name="clientDataJSON"><input type="hidden" name="authenticatorData"><input type="hidden" name="signature"><input type="hidden" name="userHandle">
</form>
<p class="door-or">${esc(say('Or'))}</p>
` : '';
  return ui.door({
    title: say('Sign In'),
    accent,
    js: passkeys ? ['passkey'] : [],
    body: `${door}<form method="post" action="/sign-in" class="stacked-form">
${field({ label: say('Email'), name: 'email', type: 'email', value: email, autocomplete: 'username', required: true, maxlength: 254, placeholder: 'john@example.com' })}
${field({ label: say('Password'), name: 'password', type: 'password', autocomplete: 'current-password', required: true, maxlength: 200, error: code ? '' : oops(error) })}
${code ? field({ label: say('Code'), name: 'code', autocomplete: 'one-time-code', maxlength: CODE_MAX, placeholder: '123456', required: true, error: oops(error) }) : ''}
${button({ label: say('Sign In'), kind: passkeys ? 'secondary' : 'primary' })}
</form>`,
  });
}

function secondStep({ accent, secret, passkeys = false, errors = {} }) {
  const key = passkeys ? `<form method="post" action="/second-step/passkey" class="stacked-form" data-passkey="create" data-options="/second-step/passkey/options">
<input type="hidden" name="id"><input type="hidden" name="clientDataJSON"><input type="hidden" name="attestationObject">
${field({ label: say('Name'), name: 'name', placeholder: say('Laptop'), maxlength: 60, error: oops(errors.passkey) })}
${button({ label: say('Add Passkey'), icon: 'plus' })}
</form>
<p class="door-or">${esc(say('Or'))}</p>
` : '';
  return ui.door({
    title: say('Second Step'),
    accent,
    js: passkeys ? ['passkey'] : [],
    body: `${key}${secretBlock(secret)}<form method="post" action="/second-step/authenticator" class="stacked-form">
${field({ label: say('Code'), name: 'code', autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: 8, placeholder: '123456', required: true, error: oops(errors.code) })}
${button({ label: say('Add Authenticator'), kind: passkeys ? 'secondary' : 'primary' })}
</form>`,
  });
}

const CODES_TIP = say.key('Each code works once, in place of a code.\nNew codes void the old ones.\nCodes are not shown again.');

const codeList = (codes, id) => `<ul class="recovery-codes">${codes.map((c) => `<li><code>${esc(c)}</code></li>`).join('')}</ul>
<code id="${id}" hidden>${esc(codes.join('\n'))}</code>${ui.copyButton(`#${id}`, say('Copy recovery codes'))}`;

function recoveryCodes({ accent, codes }) {
  return ui.door({
    title: say('Recovery Codes'),
    accent,
    tip: say(CODES_TIP),
    js: ['copy'],
    body: `${codeList(codes, 'recovery-all')}\n<p><a class="btn btn-primary btn-small" href="/room"><span>${esc(say('Open Studio'))}</span></a></p>`,
  });
}

function recover({ accent, error = '', expired = false }) {
  if (expired) {
    return ui.door({ title: say('Link Expired'), accent, tip: say('Create a new one on the server.'), body: '' });
  }
  return ui.door({
    title: say('Recover Access'),
    accent,
    tip: say('Other browsers are signed out. Passkeys and authenticator are removed.'),
    body: `<form method="post" action="/recover" class="stacked-form">
${field({ label: say('New Password'), name: 'password', type: 'password', autocomplete: 'new-password', required: true, maxlength: 200, error: oops(error) })}
${button({ label: say('Save') })}
</form>`,
  });
}


const linkRow = (id, link, label) => `<code id="${id}" class="link-text">${esc(link)}</code>${ui.copyButton(`#${id}`, label)}`;

function peopleList(people) {
  if (!people.length) return `<p class="empty">${esc(say('No people yet'))}</p>`;
  return `<ul class="host-list">${people.map((x, i) => `<li class="host-row person-row">
  <strong class="person-name">${esc(x.name)}</strong>
  <div class="code-row">${linkRow(`link-${i}`, x.link, say('Copy {name}\'s link', { name: x.name }))}</div>
  <div class="button-row">${ui.action({ path: `/room/people/${encodeURIComponent(x.id)}/reset`, label: say('Reset'), icon: 'close', confirm: say('Press Again') })}${ui.action({ path: `/room/people/${encodeURIComponent(x.id)}/remove`, label: say('Remove'), icon: 'bin', confirm: say('Press Again') })}</div>
</li>`).join('')}</ul>`;
}

function room({ accent, demo, on, group, people, error = '', resetError = '' }) {
  const state = `<div class="state-row">${autosave('/room/state', `<div class="field switch-row"><label class="switch" for="s-room-on"><input type="checkbox" id="s-room-on" name="on" value="1"${on ? ' checked' : ''}><span class="track" aria-hidden="true"></span><span>${esc(say('Room On'))}</span></label></div>`)}
${ui.action({ path: '/room/reset', label: say('Reset Room'), icon: 'bin', confirm: say('Press Again') })}</div>${problem(oops(resetError))}`;
  const groupBody = group
    ? `<div class="code-row">${linkRow('group-link', group, say('Copy group link'))}${ui.action({ path: '/room/group', label: say('Reset'), icon: 'close', confirm: say('Press Again') })}</div>`
    : ui.action({ path: '/room/group', label: say('Make Group Link'), icon: 'plus', kind: 'primary' });
  const add = `<form method="post" action="/room/people" class="field${error ? ' has-error' : ''}"><label for="f-person">${esc(say('Name'))}</label><div class="key-row"><input id="f-person" name="name" maxlength="${LIMIT.greenRoomName}" placeholder="Wendy Rind" required>${button({ label: say('Add Person'), icon: 'plus' })}</div>${error ? `<p class="error">${esc(oops(error))}</p>` : ''}</form>`;
  return ui.page({
    title: say('Room'),
    active: 'room',
    accent,
    demo,
    body: `<form method="post" action="/room/open" class="page-action" target="_blank">${button({ label: say('Open Room'), icon: 'open' })}</form>
${cards([
    `<div class="row-1-2">${card({ id: 'state', title: say('Status'), body: state, tip: say('Others can join only while Room On is on.\nReset Room removes everyone and every link.') })}${card({ id: 'group', title: say('Group Link'), body: groupBody, tip: say('Anyone with this link can ask to join; you let them in.\nUp to {n} people each session.\nIt works until you reset it.', { n: OPEN_MAX }) })}</div>`,
    card({ id: 'people', title: say('People'), body: `${add}\n${peopleList(people)}`, wide: true, tip: say('Each person gets a link of their own.\nIt works until you reset or remove it.') }),
  ])}`,
  });
}


function fileRow(recId, label, file) {
  if (!file || !file.mediaId) return '';
  const url = `/recordings/${encodeURIComponent(recId)}/files/${encodeURIComponent(file.mediaId)}`;
  const kind = String(file.mime || '').startsWith('video/') ? 'video' : 'audio';
  return `<li class="file-row"><span>${esc(label)}</span><span class="hint-inline">${esc(ui.bytesWords(file.bytes))}</span><span class="kind-word">${esc(kind === 'video' ? say('Video') : say('Audio'))}</span>${ui.preview(`${url}?play=1`, kind, label)}${kind === 'audio'
    ? `<a class="btn btn-secondary btn-small" href="${url}" download><span>OGG</span></a>${['MP3', 'WAV'].map((k) => `<button type="button" class="btn btn-secondary btn-small" data-convert="${k.toLowerCase()}" data-src="${url}" data-lame="${esc(stamp.ui().url('/ui/vendor/lame.js'))}"><span>${k}</span></button>`).join('')}`
    : /matroska/.test(file.mime) ? `<a class="btn btn-secondary btn-small" href="${url}" download><span>MKV</span></a>`
      : `<a class="btn btn-secondary btn-small" href="${url}" download><span>${/mp4/.test(file.mime) ? 'MP4' : 'WebM'}</span></a><button type="button" class="btn btn-secondary btn-small" data-convert="mkv" data-src="${url}"><span>MKV</span></button>`}</li>`;
}

const guestName = (t) => t.name || say('A host');

function timestamps(chapters) {
  const two = (n) => String(n).padStart(2, '0');
  return (chapters || []).map((c) => {
    const t = Math.max(0, Math.floor(Number(c.startTime) || 0));
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    return `${h ? `${h}:${two(m)}` : two(m)}:${two(t % 60)} ${c.title}`;
  }).join('\n');
}

function recordingCard(rec, session) {
  const missing = (rec.tracks || []).filter((t) => !t.mediaId);
  const files = [
    fileRow(rec.id, say('Video of Everyone'), rec.video),
    ...(rec.videoParts || []).map((p, i) => fileRow(rec.id, say('Video Part {n}', { n: i + 1 }), p)),
    fileRow(rec.id, say('Mix'), rec.mix),
    ...(rec.tracks || []).map((t) => fileRow(rec.id, t.name || (t.seat === 'host' ? say('Main Host') : say('Host')), t)),
  ].join('');
  const extras = [
    (rec.chapters || []).length > 1 ? `<a class="btn btn-secondary btn-small" href="/recordings/${encodeURIComponent(rec.id)}/chapters.json" download><span>${esc(say('Chapters (JSON)'))}</span></a><code id="ts-${esc(rec.id)}" hidden>${esc(timestamps(rec.chapters))}</code>${ui.copyButton(`#ts-${rec.id}`, say('Copy timestamps'), say('Copy Timestamps'))}` : '',
  ].join('');
  const short = (rec.tracks || []).filter((t) => t.shortMs > 0).map((t) => say('{name}\'s microphone missed {n} seconds, kept as silence.', { name: guestName(t), n: Math.round(t.shortMs / 100) / 10 }));
  return card({
    wide: true,
    title: `${rec.sessionTitle || say('Recording')}, ${ui.dayWords(rec.startedAt, session)}`,
    body: `<p class="hint">${esc(ui.minutesWords(rec.durationMs))}${rec.guests && rec.guests.length ? esc(say(', with {names}', { names: rec.guests.map((g) => g.name).filter(Boolean).join(', ') })) : ''}</p>
${files ? `<ul class="file-list">${files}</ul>` : `<p class="empty">${esc(say('No files yet'))}</p>`}
${missing.length ? `<p class="hint">${esc(say('Waiting for {names}', { names: missing.map((t) => t.name || say('a host')).join(', ') }))}</p>` : ''}
${short.map((s) => `<p class="hint">${esc(s)}</p>`).join('')}
<div class="button-row">${extras}${ui.action({ path: `/recordings/${encodeURIComponent(rec.id)}/delete`, label: say('Delete'), icon: 'bin', confirm: say('Press Again') })}</div>`,
  });
}

function storageNote(storage) {
  const lines = [say('{used} of {cap} used', { used: ui.bytesWords(storage.used), cap: ui.bytesWords(storage.cap) })];
  if (storage.trialPaidGb) lines.push(say('Trial {n} GB', { n: storage.capGb }), say('Paid studios {n} GB', { n: storage.trialPaidGb }));
  return lines.map((l, i) => `<p class="hint${i ? '' : ' page-action'}">${esc(l)}</p>`).join('');
}

const liveTake = () => card({ wide: true, title: say('Recording'), body: `<div class="button-row">${ui.action({ path: '/recordings/stop', label: say('Stop'), icon: 'stop', confirm: say('Press Again') })}</div>` });

function recordings({ accent, demo, live = false, list, free, storage, session }) {
  return ui.page({
    title: say('Recordings'),
    js: ['preview', 'remux', 'convert'],
    active: 'recordings',
    accent,
    demo,
    body: `${storage ? storageNote(storage) : free ? `<p class="hint page-action">${esc(say('{size} free', { size: ui.bytesWords(free) }))}</p>` : ''}${live ? cards([liveTake()]) : ''}${list.length ? cards(list.map((rec) => recordingCard(rec, session))) : `<p class="empty">${esc(say('No recordings yet'))}</p>`}`,
  });
}


const ORIGIN_EXAMPLE = 'https://studio.example.com';

const autosave = (action, inner) => `<form method="post" action="${esc(action)}" class="stacked-form" data-autosave>${inner}${button({ label: say('Save') })}</form>`;

function fileList(files) {
  if (!files.length) return `<p class="empty">${esc(say('No files yet'))}</p>`;
  return `<ul class="file-list">${files.map((f) => `<li class="file-row"><span>${esc(f.name)}</span><span class="hint-inline">${esc(ui.bytesWords(f.bytes))}</span>${ui.preview(`/settings/files/${encodeURIComponent(f.id)}`, f.kind, f.name)}${ui.action({ path: `/settings/files/${encodeURIComponent(f.id)}/delete`, label: say('Delete'), icon: 'bin', confirm: say('Press Again') })}</li>`).join('')}</ul>`;
}

function upload(role, accept, label, cls = 'inline-upload') {
  return `<form method="post" action="/settings/files" enctype="multipart/form-data" class="${cls}">
<input type="hidden" name="role" value="${esc(role)}">
${field({ label, name: 'file', type: 'file', accept, required: true })}
${button({ label: say('Upload'), kind: 'secondary' })}
</form>`;
}

function settings({ accent, demo, session, s, files, errors = {}, bundled = false, passkeys = true, backups = { list: [], skipped: '' } }) {
  const logo = files.find((f) => f.id === session.logo);
  return ui.page({
    title: say('Settings'),
    active: 'settings',
    accent,
    demo,
    js: ['picture-clean', 'restore', 'preview'],
    body: cards([
      `<div class="row-even">${card({ id: 'session', title: say('Session'), body: autosave('/settings/session', `
${field({ label: say('Session Name'), name: 'title', value: session.title, maxlength: LIMIT.sessionTitle, placeholder: 'The Cheese Podcast', error: oops(errors.title) })}
${field({ label: say('Main Host Name'), name: 'hostName', value: session.hostName, maxlength: LIMIT.greenRoomName, placeholder: 'Tom Curd' })}
${field({ label: say('Colour'), name: 'accent', value: session.accent, maxlength: 7, placeholder: '#FF5721', error: oops(errors.accent) })}`) })}${card({ id: 'logo', title: say('Logo'), body: `<div class="logo-row">${logo ? `<img class="logo-preview" src="/settings/files/${encodeURIComponent(logo.id)}" alt="${esc(say('Logo'))}" width="96" height="96">${ui.action({ path: '/settings/logo/clear', label: say('Remove'), icon: 'close' })}` : ''}</div>
${upload('logo', 'image/png,image/jpeg,image/webp,image/gif', say('Logo File'))}${problem(oops(errors.logo))}` })}</div>`,
      `<div class="row-2-1">${card({ id: 'address', title: say('Address'), body: autosave('/settings/address', `
${field({ label: say('Studio Address'), name: 'origin', type: 'url', value: s.origin || '', placeholder: ORIGIN_EXAMPLE, error: oops(errors.origin) })}
${bundled ? field({ label: say('Public IP'), name: 'relayIp', value: s.relayIp || '', placeholder: '203.0.113.7', maxlength: 15, inputmode: 'decimal', error: oops(errors.relayIp) }) : ''}`) })}${card({ id: 'time', title: say('Time'), body: autosave('/settings/time', `
${ui.select({ label: say('Time Zone'), name: 'timeZone', value: session.timeZone, options: zone.ZONES.map((z) => [z, z.replace(/_/g, ' ')]) })}
${ui.select({ label: say('Clock'), name: 'clock', value: session.clock, options: [['24', say('24-Hour')], ['12', say('AM/PM')]] })}`) })}</div>`,
      card({ id: 'options', title: say('Options'), body: autosave('/settings/options', `
${[['passkeys', say('Passkeys'), passkeys], ['relay', say('Relay'), bundled]].map(([name, label, on]) => `<div class="field switch-row"><label class="switch" for="s-${name}"><input type="checkbox" id="s-${name}" name="${name}" value="1"${on ? ' checked' : ''}><span class="track" aria-hidden="true"></span><span>${esc(label)}</span></label></div>`).join('')}${problem(oops(errors.options))}`) }),
      card({ id: 'sounds', title: say('Sound Bites'), body: `${fileList(files.filter((f) => f.role === 'sound'))}${upload('sound', 'audio/*', say('Sound Bite'))}${problem(oops(errors.sound))}` }),
      card({ id: 'intros', title: say('Video Clips'), body: `${fileList(files.filter((f) => f.role === 'intro'))}${upload('intro', 'video/*', say('Video Clip'))}${problem(oops(errors.intro))}` }),
      card({ id: 'pictures', title: say('Pictures'), wide: true, body: `<div class="two-col">
<div class="col-stack"><h3>${esc(say('Backdrops'))}</h3>${fileList(files.filter((f) => f.role === 'backdrop'))}${upload('backdrop', 'image/png,image/jpeg,image/webp,image/gif', say('Backdrop'))}</div>
<div class="col-stack"><h3>${esc(say('Ad Banners'))}</h3>${fileList(files.filter((f) => f.role === 'ad'))}${upload('ad', 'image/png,image/jpeg,image/webp,image/gif', say('Ad Banner'))}</div>
</div>${problem(oops(errors.picture))}` }),
      backupCard({ ...backups, session, error: oops(errors.nightly), passphrase: oops(errors.passphrase) }),
    ]),
  });
}


function wordsCard(state, words, errors) {
  const allowed = new Set(state.chatAllowed || []);
  return card({ id: 'words', title: say('Chat Filter'), wide: true, body: `<form method="post" action="/going-live/words" class="stacked-form" data-autosave>
<input type="hidden" name="chatForm" value="1">
<div class="filter-grid">
${ui.select({ label: say('Filter'), name: 'chatFilter', value: state.chatFilter || 'edges', options: [['off', say('Off')], ['edges', say('First and Last (F**K)')], ['stars', say('Whole Word (****)')]] })}
<div class="field${errors.words ? ' has-error' : ''}"><label for="f-chatWords">${esc(say('Custom Words'))}</label><textarea id="f-chatWords" name="chatWords" rows="4" placeholder="${esc(say('One per line'))}">${esc((state.chatWords || []).join('\n'))}</textarea>${errors.words ? `<p class="error">${esc(oops(errors.words))}</p>` : ''}</div>
<div class="col-stack">
<div class="field switch-row"><label class="switch" for="s-chatDefault"><input type="checkbox" id="s-chatDefault" name="chatDefault" value="1"${state.chatDefault !== false ? ' checked' : ''}><span class="track" aria-hidden="true"></span><span>${esc(say('Use Default List'))}</span></label></div>
<details class="word-list"><summary>${esc(say('Default Words (may offend)'))}</summary>
<fieldset><legend class="visually-hidden">${esc(say('Blocked Words'))}</legend>
<div class="word-grid">${words.map((w, n) => `<label for="cw-${n}"><input type="checkbox" id="cw-${n}" name="chatBlock" value="${esc(w)}"${allowed.has(w) ? '' : ' checked'}> ${esc(w)}</label>`).join('')}</div>
</fieldset></details>
</div>
</div>
${button({ label: say('Save') })}
</form>` });
}

const youtubeCard = (yt, errors, session) => card({ id: 'youtube', title: say('YouTube'), body: `<form method="post" action="/going-live/youtube" class="stacked-form" data-autosave>
<div class="yt-row">${field({ label: say('Server'), name: 'url', value: yt.url || '', placeholder: 'rtmp://a.rtmp.youtube.com/live2', error: oops(errors.youtubeUrl) })}
<div class="field${errors.youtubeTest ? ' has-error' : ''}"><label for="f-key">${esc(say('Stream Key'))} ${ui.masked(yt.key)}</label><div class="key-row"><input type="password" id="f-key" name="key" autocomplete="off" maxlength="200" placeholder="abcd-1234-efgh-5678-ijkl">${button({ label: say('Test'), kind: 'secondary', formaction: '/going-live/youtube/test' })}${yt.key ? button({ label: say('Clear'), kind: 'secondary', formaction: '/going-live/youtube/clear' }) : ''}</div>${errors.youtubeTest ? `<p class="error">${esc(oops(errors.youtubeTest))}</p>` : ''}</div></div>
${yt.checked ? `<p class="hint">${esc(yt.ok ? say('YouTube OK') : say('No YouTube response'))} ${esc(ui.dayWords(yt.checked, session))}</p>` : ''}
${button({ label: say('Save') })}
</form>` });

const watchCard = (session) => card({ id: 'page', title: say('Watch Page'), wide: true, body: `<form method="post" action="/going-live/page" class="stacked-form" data-autosave>
<div class="field switch-row"><label class="switch" for="s-watchLogo"><input type="checkbox" id="s-watchLogo" name="watchLogo" value="1"${session.watchLogo ? ' checked' : ''}><span class="track" aria-hidden="true"></span><span>${esc(say('Show Logo'))}</span></label></div>
<div class="field"><label for="f-watchText">${esc(say('Text'))}</label><textarea id="f-watchText" name="watchText" rows="4" maxlength="${LIMIT_WATCH}" placeholder="${esc(say('New episodes every Friday. More at https://example.com'))}">
${esc(session.watchText || '')}</textarea></div>
${button({ label: say('Save') })}
</form>` });

function goingLive({ accent, demo, session, state, blocked, addresses, words, errors = {} }) {
  const yt = session.youtube || {};
  const next = state.nextAt ? zone.toLocal(state.nextAt, session.timeZone) : '';
  return ui.page({
    title: say('Going Live'),
    active: 'live',
    accent,
    demo,
    body: cards([
      card({ id: 'state', title: say('On Air'), wide: true, body: `<p>${esc(state.on ? say('Live') : say('Off Air'))}</p>
<div class="two-col">
<div><p class="addr-label" id="watch-h">${esc(say('Watch'))}</p><p class="code-row"><code id="live-address" aria-labelledby="watch-h">${esc(addresses.watch)}</code>${ui.copyButton('#live-address', say('Copy watch address'))}<a class="btn btn-secondary" href="${esc(addresses.watch)}" target="_blank" rel="noopener" aria-label="${esc(say('Open watch page'))}"><span>${esc(say('Open'))}</span></a></p></div>
<div><p class="addr-label" id="obs-h">OBS</p><p class="code-row"><code id="live-view" aria-labelledby="obs-h">${esc(addresses.view)}</code>${ui.copyButton('#live-view', say('Copy OBS address'))}</p></div>
</div>` }),
      watchCard(session),
      `<div class="row-1-2">${card({ id: 'next', title: say('Next Session'), body: autosave('/going-live/next', `
<div class="field"><label for="f-nextAt">${esc(say('Date and Time ({zone})', { zone: session.timeZone }))}</label><input type="datetime-local" id="f-nextAt" name="nextAt" value="${esc(next)}"></div>`) })}
${youtubeCard(yt, errors, session)}</div>`,
      wordsCard(state, words, errors),
      `<div class="row-1-2">${card({ id: 'onscreen', title: say('Chat on Screen'), body: autosave('/going-live/onscreen', ui.select({
        label: say('Show For'), name: 'chatSeconds', value: session.chatSeconds,
        options: CHAT_SECONDS.map((n) => [n, n ? say.n(n, '{n} second', '{n} seconds') : say('Until closed')]),
      })) })}
${card({ id: 'blocked', title: say('Blocked From Chat'), body: blocked.length
        ? `<ul class="file-list">${blocked.map((n) => `<li class="file-row"><span>${esc(n.name)}</span>${ui.action({ path: '/going-live/unblock', label: say('Unblock'), fields: { name: n.name } })}</li>`).join('')}</ul>`
        : `<p class="empty">${esc(say('Nobody blocked'))}</p>` })}</div>`,
    ]),
  });
}


const sure = (id, codeOn) => `${field({ label: say('Password'), name: 'current', type: 'password', autocomplete: 'current-password', required: true, maxlength: 200, id: `${id}-current` })}${codeOn ? field({ label: say('Current Code'), name: 'oldCode', autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: 8, placeholder: '123456', required: true, id: `${id}-old` }) : ''}`;

function account({ accent, demo, keys, errors = {}, nextSecret = '', codeOn = false, email = '', passkeys = false, session = {}, codes = [], codesLeft = 0 }) {
  return ui.page({
    title: say('Account'),
    active: 'account',
    accent,
    demo,
    js: ['copy', ...(passkeys ? ['passkey'] : [])],
    body: cards([
      `<div class="row-3">${[
        card({ id: 'password', title: say('Sign-In'), body: `<form method="post" action="/account/email" class="stacked-form" id="email" data-autosave>
${field({ label: say('Email'), name: 'email', type: 'email', value: email, autocomplete: 'username', required: true, maxlength: 254, placeholder: 'john@example.com', error: oops(errors.email) })}
${button({ label: say('Save') })}
</form>
<form method="post" action="/account/password" class="stacked-form">
${field({ label: say('Current Password'), name: 'current', type: 'password', autocomplete: 'current-password', required: true, maxlength: 200, error: oops(errors.current) })}
${field({ label: say('New Password'), name: 'password', type: 'password', autocomplete: 'new-password', required: true, maxlength: 200, error: oops(errors.password) })}
${button({ label: say('Change Password') })}
</form>` }),
        card({ id: 'authenticator', title: say('Authenticator'), body: nextSecret
        ? `${secretBlock(nextSecret)}<form method="post" action="/account/authenticator" class="stacked-form">${sure('swap', codeOn)}${field({ label: codeOn ? say('New Code') : say('Code'), name: 'code', autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: 8, placeholder: '123456', required: true, error: oops(errors.code) })}${button({ label: codeOn ? say('Replace') : say('Turn On') })}</form>`
        : codeOn
          ? `<p>${esc(say('On'))}</p><div class="button-row">${ui.action({ path: '/account/authenticator/new', label: say('Replace') })}</div><form method="post" action="/account/authenticator/off" class="stacked-form">${sure('off', false)}${field({ label: say('Code'), name: 'code', autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: 8, placeholder: '123456', required: true, error: oops(errors.off) })}${button({ label: say('Turn Off') })}</form>`
          : `<p>${esc(say('Off'))}</p>${ui.action({ path: '/account/authenticator/new', label: say('Turn On'), kind: 'primary' })}` }),
        card({ id: 'browsers', title: say('Signed-In Browsers'), body: ui.action({ path: '/account/sign-out-all', label: say('Sign Out Everywhere'), confirm: say('Press Again') }) }),
      ].join('')}</div>`,
      ...(passkeys ? [card({ id: 'passkeys', title: say('Passkeys'), wide: true, body: `${keys.length ? `<ul class="file-list">${keys.map((k) => `<li class="file-row"><span>${esc(k.name)}</span><span class="hint-inline">${esc(say('Added {when}', { when: ui.dayWords(k.createdAt, session) }))}</span>${ui.action({ path: `/account/passkeys/${encodeURIComponent(k.id)}/delete`, label: say('Remove'), icon: 'bin', confirm: say('Press Again') })}</li>`).join('')}</ul>` : `<p class="empty">${esc(say('No passkeys yet'))}</p>`}
<form method="post" action="/account/passkeys" class="stacked-form" data-passkey="create" data-options="/account/passkeys/options">
<input type="hidden" name="id"><input type="hidden" name="clientDataJSON"><input type="hidden" name="attestationObject">
${sure('key', codeOn)}${field({ label: say('Name'), name: 'name', placeholder: say('Laptop'), maxlength: 60, error: oops(errors.passkey) })}
${button({ label: say('Add Passkey'), icon: 'plus' })}
</form>` })] : []),
      card({ id: 'recovery', title: say('Recovery Codes'), wide: true, tip: say(CODES_TIP), body: `${codes.length ? codeList(codes, 'recovery-new') : ''}<p>${esc(say('Codes left: {n}', { n: codesLeft }))}</p>
<form method="post" action="/account/recovery" class="stacked-form">
${sure('codes', codeOn)}${problem(oops(errors.codes))}
${button({ label: say('New Codes') })}
</form>` }),
    ]),
  });
}

function notFound(accent) {
  return ui.door({ title: say('Not Found'), accent, body: `<p><a href="/">${esc(say('Open Studio'))}</a></p>` });
}

module.exports = { setup, setupClosed, signIn, secondStep, recoveryCodes, recover, room, recordings, settings, goingLive, account, notFound, timestamps };
