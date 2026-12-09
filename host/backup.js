'use strict';

const backupLib = require('../lib/backup');
const crypt = require('../lib/crypt');
const pace = require('../lib/pace');
const passwords = require('../lib/passwords');
const { body: readBody } = require('../lib/body');
const ui = require('./ui');
const zone = require('../lib/zone');
const sessionLib = require('../lib/session');
const nightly = require('../lib/nightly');
const fs = require('node:fs');
const { say } = require('../lib/say');

const { card, field, button, esc } = ui;

const PASSPHRASE_HEADER = 'x-passphrase';
const DIFFER = say.key('Passphrases differ');
const DRAIN_MAX = 16 * 1024 * 1024;
const DRAIN_MS = 5000;

function drain(req) {
  return new Promise((resolve) => {
    if (req.readableEnded || req.destroyed) return resolve();
    let n = 0;
    const timer = setTimeout(done, DRAIN_MS);
    function done() { clearTimeout(timer); req.off('data', onData); resolve(); }
    function onData(c) { n += c.length; if (n > DRAIN_MAX) done(); }
    req.on('data', onData);
    req.once('end', done);
    req.once('close', done);
    req.resume();
  });
}

async function refuse(k, req, res, err) {
  const status = err.status || 500;
  const words = err.status ? say(err.message) : say('Failed');
  await drain(req);
  res.on('finish', () => req.destroy());
  return k.send(res, status, { error: words }, 'application/json; charset=utf-8', { Connection: 'close' });
}

const slow = () => pace.limited('backup', 'owner', { burst: 10, perHour: 60 });

function passphraseOf(req) {
  const raw = req.headers[PASSPHRASE_HEADER];
  if (typeof raw !== 'string' || !raw || raw.length > 8 * crypt.PASSPHRASE_MAX) return undefined;
  try { const p = decodeURIComponent(raw); return p.length <= crypt.PASSPHRASE_MAX ? p : undefined; } catch { return undefined; }
}

async function download(k, { store, media, page }, req, res) {
  const f = await readBody(req, { limit: 8192 });
  const passphrase = f.get('passphrase');
  const problem = slow() ? pace.SLOW : passwords.lengthProblem(passphrase) || (passphrase === f.get('again') ? '' : DIFFER);
  if (problem) return page({ passphrase: problem }, 422);
  const day = zone.fileStamp(new Date().toISOString(), sessionLib.get(store).timeZone, true);
  const ready = () => res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="talkmorphic-backup-${day}.tmbk"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  try {
    await backupLib.write(store, media, res, { recordings: f.get('recordings') === '1', ready, seal: { passphrase } });
  } catch (err) {
    if (res.headersSent) { res.destroy(); return true; }
    return page({ passphrase: err.status ? err.message : say.key('Failed') }, err.status || 500);
  }
  return true;
}

async function backup(k, parts, req, res, p) {
  if (p === '/settings/backup' && req.method === 'POST') return download(k, parts, req, res);
  const kept = /^\/settings\/backups\/([\w.-]+)(\/restore)?$/.exec(p);
  if (kept) return keptBackup(k, parts, req, res, kept[1], Boolean(kept[2]));
  if (p === '/settings/restore' && req.method === 'POST') {
    try {
      if (slow()) throw Object.assign(new Error(pace.SLOW), { status: 429 });
      const done = await backupLib.restore(parts.store, parts.media, req, { seal: { key: parts.store.key, passphrase: passphraseOf(req) } });
      return k.json(res, 200, { ok: true, files: done.files, recordings: done.recordings });
    } catch (err) { return refuse(k, req, res, err); }
  }
  return false;
}

async function keptBackup(k, parts, req, res, name, restoring) {
  const file = nightly.fileOf(k.dataDir, name);
  if (!file) return k.send(res, 404, say('Not found'), 'text/plain; charset=utf-8');
  if (!restoring && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${name}"`, 'Content-Length': fs.statSync(file).size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
    return true;
  }
  if (!restoring || req.method !== 'POST') return false;
  try { await backupLib.restore(parts.store, parts.media, fs.createReadStream(file), { seal: { key: parts.store.key } }); } catch (err) {
    return parts.page({ nightly: err.status ? err.message : say.key('Restore failed') }, err.status || 500);
  }
  return k.go(res, '/settings#backup');
}

function keptList({ list = [], skipped = '', session = {}, error = '' }) {
  const rows = list.map((b) => `<li class="file-row"><span>${esc(zone.dayText(b.at, session.timeZone || 'UTC', session.clock || '24'))}</span><span class="hint-inline">${esc(ui.bytesWords(b.bytes))}</span><a class="btn btn-secondary btn-small" href="/settings/backups/${esc(b.name)}" download><span>${esc(say('Download'))}</span></a>${ui.action({ path: `/settings/backups/${b.name}/restore`, label: say('Restore'), confirm: say('Wipe and Restore') }).replace('<button ', '<button data-wipe ')}</li>`).join('');
  return `<h3>${esc(say('On This Server'))}</h3>
${rows ? `<ul class="file-list">${rows}</ul>` : `<p class="empty">${esc(say('No nightly backups yet'))}</p>`}
${skipped ? `<p class="error">${esc(say('Skipped {day}: disk full', { day: zone.dateText(`${skipped}T12:00:00Z`, 'UTC') }))}</p>` : ''}${error ? `<p class="error">${esc(error)}</p>` : ''}`;
}

function backupCard(kept = {}) {
  const download = `<form method="post" action="/settings/backup" class="stacked-form backup-download">
<div class="field switch-row"><label class="switch" for="s-recordings"><input type="checkbox" id="s-recordings" name="recordings" value="1"><span class="track" aria-hidden="true"></span><span>${esc(say('Include Recordings'))}</span></label></div>
${field({ label: say('Passphrase'), name: 'passphrase', type: 'password', autocomplete: 'new-password', required: true, maxlength: crypt.PASSPHRASE_MAX, id: 'f-backup-passphrase', error: kept.passphrase })}
${field({ label: say('Repeat Passphrase'), name: 'again', type: 'password', autocomplete: 'new-password', required: true, maxlength: crypt.PASSPHRASE_MAX, id: 'f-backup-again' })}
${button({ label: say('Download Backup'), kind: 'secondary' })}
</form>`;
  const restore = `<form method="post" action="/settings/restore" class="stacked-form" data-restore>
${field({ label: say('Backup File'), name: 'file', type: 'file', accept: '.tmbk' })}
${field({ label: say('Passphrase'), name: 'passphrase', type: 'password', autocomplete: 'off', maxlength: crypt.PASSPHRASE_MAX, id: 'f-restore-passphrase' })}
${button({ label: say('Restore'), kind: 'secondary', confirm: say('Wipe and Restore') }).replace('<button ', '<button data-wipe ')}
<p class="error" id="f-file-error" role="alert">&nbsp;</p>
</form>`;
  return card({ id: 'backup', title: say('Backup'), wide: true, tip: say('Restore wipes everything here: recordings, settings and links.\nThe studio goes back to the moment the backup was made.\nA backup is made here every night at 03:00; the last 7 are kept.'), body: `<div class="two-col">${download}${restore}</div>\n${keptList(kept)}` });
}

module.exports = { backup, backupCard };
