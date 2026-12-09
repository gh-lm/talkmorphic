'use strict';

const settingsLib = require('../lib/settings');
const sessionLib = require('../lib/session');
const nightly = require('../lib/nightly');
const host = require('../lib/host');
const turn = require('../lib/turn');
const demo = require('../lib/demo');
const zone = require('../lib/zone');
const { backup } = require('./backup');
const { body: readBody, FILE_LIMIT } = require('../lib/body');
const { LIMIT, firstOver } = require('../lib/field-limit');
const pages = require('./pages');
const ui = require('./ui');
const { say } = require('../lib/say');

const ROLES = { logo: 'image', backdrop: 'image', ad: 'image', sound: 'audio', intro: 'video' };
const CARD = { logo: 'logo', backdrop: 'pictures', ad: 'pictures', sound: 'sounds', intro: 'intros' };
const ERROR_KEY = { logo: 'logo', backdrop: 'picture', ad: 'picture', sound: 'sound', intro: 'intro' };
const ROLE_FILES_MAX = 40;
const BAD_COLOR = say.key('Use a colour like #FF5721.');
const BAD_ORIGIN = say.key('Start with https:// or http://');
const KEYS_HELD = say.key('Remove passkeys on Account first.');
const RESTART = say.key('Saved. Restart Talkmorphic to apply.');

function settingsPage(k, media, res, errors = {}, status = 200) {
  const files = media.byAccount(sessionLib.OWNER).filter((m) => m.role);
  const backups = { list: nightly.list(k.dataDir, sessionLib.get(k.store).timeZone), skipped: nightly.skipped(k.store) };
  return k.send(res, status, pages.settings({ ...k.shell(), session: sessionLib.get(k.store), s: settingsLib.read(k.store), files, errors, bundled: turn.bundled(k.store), passkeys: settingsLib.passkeysOn(k.store), backups }));
}

async function upload(k, media, req, res) {
  const f = await readBody(req, { limit: FILE_LIMIT });
  const role = f.get('role');
  if (!ROLES[role]) return settingsPage(k, media, res, {}, 400);
  const problem = (words) => settingsPage(k, media, res, { [ERROR_KEY[role]]: words }, 422);
  const file = f.files.find((x) => x.field === 'file');
  if (!file || !file.data.length) return problem(say('Choose a file'));
  if (media.byAccount(sessionLib.OWNER).filter((m) => m.role === role).length >= ROLE_FILES_MAX) return problem(say('Limit {n}. Delete one first.', { n: ROLE_FILES_MAX }));
  let m;
  try {
    m = await media.save({ accountId: sessionLib.OWNER, source: file.data, name: file.filename, kind: ROLES[role], mime: file.type, role, browser: true });
  } catch (err) { return problem(err.status ? say(err.message) : say('File not saved')); }
  const session = sessionLib.get(k.store);
  if (role === 'logo') {
    if (session.logo) media.remove(session.logo);
    sessionLib.save(k.store, { logo: m.id });
  }
  if (role === 'ad') sessionLib.save(k.store, { studio: { ...session.studio, ad: m.id } });
  return k.go(res, `/settings#${CARD[role]}`);
}

function removeFile(k, media, id) {
  const m = media.get(id);
  if (!m || !m.role || m.accountId !== sessionLib.OWNER) return;
  const session = sessionLib.get(k.store);
  if (session.logo === m.id) sessionLib.save(k.store, { logo: '' });
  if (session.studio.ad === m.id) sessionLib.save(k.store, { studio: { ...session.studio, ad: '' } });
  media.remove(m.id);
}

function saveSession(k, media, f, res) {
  const title = f.get('title').trim();
  const hostName = f.get('hostName').trim();
  const accent = f.get('accent').trim();
  const refuse = (key, words) => (f.get('live') === '1' ? k.json(res, 422, { error: say(words) }) : settingsPage(k, media, res, { [key]: words }, 422));
  const over = firstOver([[say.key('Session name'), title, LIMIT.sessionTitle], [say.key('Main host name'), hostName, LIMIT.greenRoomName]]);
  if (over) return refuse('title', over);
  const color = accent ? (accent.startsWith('#') ? accent : `#${accent}`) : sessionLib.ACCENT;
  if (!sessionLib.HEX6.test(color)) return refuse('accent', BAD_COLOR);
  sessionLib.save(k.store, { title, hostName, accent: color.toUpperCase() });
  return k.answer(f, res, null, '/settings#session');
}

function saveTime(k, f, res) {
  const session = sessionLib.get(k.store);
  const timeZone = zone.ok(f.get('timeZone')) ? f.get('timeZone') : session.timeZone;
  const clock = zone.CLOCKS.includes(f.get('clock')) ? f.get('clock') : session.clock;
  sessionLib.save(k.store, { timeZone, clock });
  return k.answer(f, res, null, '/settings#time');
}

function saveOptions(k, dataDir, f, res, media) {
  const kept = f.get('passkeys') === '1' ? '' : host.keysOffProblem(k.store);
  if (kept) return f.get('live') === '1' ? k.json(res, 422, { error: say(kept) }) : settingsPage(k, media, res, { options: kept }, 422);
  settingsLib.write(k.store, { passkeys: f.get('passkeys') === '1', relay: f.get('relay') === '1' });
  try { if (turn.bundled(k.store)) turn.writeConfig(dataDir, k.store); } catch {
    return f.get('live') === '1' ? k.json(res, 422, { error: say(RESTART) }) : settingsPage(k, media, res, { options: RESTART }, 422);
  }
  return k.answer(f, res, null, '/settings#options');
}

async function settings(k, { media, dataDir }, req, res, p) {
  if (p === '/settings' && req.method === 'GET') return settingsPage(k, media, res);
  if (await backup(k, { store: k.store, media, page: (errors, status) => settingsPage(k, media, res, errors, status) }, req, res, p)) return true;
  if (req.method === 'GET' && /^\/settings\/files\/[\w-]+$/.test(p)) {
    const m = media.get(p.split('/')[3]);
    if (!m || !m.role || m.accountId !== sessionLib.OWNER) return k.send(res, 404, pages.notFound(k.accent()));
    media.serve(req, res, m.id);
    return true;
  }
  if (req.method !== 'POST') return false;
  if (p === '/settings/files') return upload(k, media, req, res);
  const del = /^\/settings\/files\/([\w-]+)\/delete$/.exec(p);
  if (del) { removeFile(k, media, del[1]); return k.go(res, '/settings'); }
  if (p === '/settings/logo/clear') { removeFile(k, media, sessionLib.get(k.store).logo); return k.go(res, '/settings#logo'); }
  const f = await readBody(req, { limit: 16384 });
  if (p === '/settings/demo/delete') {
    demo.clear(k.store, media);
    return k.go(res, ui.HOME.includes(f.get('back')) ? f.get('back') : '/room');
  }
  if (p === '/settings/session') return saveSession(k, media, f, res);
  if (p === '/settings/time') return saveTime(k, f, res);
  if (p === '/settings/options') return saveOptions(k, dataDir, f, res, media);
  if (p === '/settings/address') {
    const origin = settingsLib.originOf(f.get('origin'));
    const was = settingsLib.read(k.store).origin;
    const moved = origin && was && new URL(origin).hostname !== new URL(was).hostname && k.store.all('passkeys').length > 0;
    const problem = !origin ? BAD_ORIGIN : moved ? KEYS_HELD : '';
    if (problem) return f.get('live') === '1' ? k.json(res, 422, { error: say(problem) }) : settingsPage(k, media, res, { origin: problem }, 422);
    const ip = turn.bundled(k.store) ? f.get('relayIp').trim() : '';
    const badIp = turn.publicIpProblem(ip);
    if (badIp) return f.get('live') === '1' ? k.json(res, 422, { error: say(badIp) }) : settingsPage(k, media, res, { relayIp: badIp }, 422);
    settingsLib.write(k.store, { origin, ...(turn.bundled(k.store) ? { relayIp: ip } : {}) });
    let relayProblem = '';
    try { if (turn.bundled(k.store)) turn.writeConfig(dataDir, k.store); } catch { relayProblem = RESTART; }
    if (relayProblem) return f.get('live') === '1' ? k.json(res, 422, { error: say(relayProblem) }) : settingsPage(k, media, res, { relayIp: relayProblem }, 422);
    return k.answer(f, res, null, '/settings#address');
  }
  return false;
}

module.exports = { settings };
