'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypt = require('./lib/crypt');
const { Store } = require('./lib/store');
const { Media } = require('./lib/media');
const csp = require('./lib/csp');
const host = require('./lib/host');
const pageFiles = require('./lib/page-files');
const turn = require('./lib/turn');
const settingsLib = require('./lib/settings');
const stamp = require('./lib/stamp');
const liveState = require('./live/state');
const demo = require('./lib/demo');
const sessionLib = require('./lib/session');
const limitsLib = require('./lib/limits');
const upgrade = require('./lib/upgrade');
const nightly = require('./lib/nightly');
const { createStudio } = require('./studio/index');
const { createLive } = require('./live/index');
const { createHost, keepLook } = require('./host/routes');
const sayLib = require('./lib/say');
const { body: readBody } = require('./lib/body');

const UI = path.join(__dirname, 'ui');
const STATIC = {
  '/ui/css/style.css': ['css/style.css', 'text/css; charset=utf-8'],
  '/ui/css/host.css': ['css/host.css', 'text/css; charset=utf-8'],
  '/ui/fonts/Manrope-Variable.woff2': ['fonts/Manrope-Variable.woff2', 'font/woff2'],
  '/assets/mark.svg': ['mark.svg', 'image/svg+xml'],
  '/ui/vendor/lame.js': ['vendor/lame.js', 'text/javascript; charset=utf-8'],
  '/ui/vendor/lame-license.txt': ['vendor/LICENSE-lame.txt', 'text/plain; charset=utf-8'],
};
const SCRIPTS = new Set(['say', 'lang-pick', 'autosave', 'confirm', 'copy', 'passkey', 'picture-clean', 'restore', 'preview', 'convert', 'remux', 'tip']);
const DAY = 24 * 3600 * 1000;

function chores(dataDir, store, media) {
  const daily = setInterval(() => { host.sweep(store); liveState.sweep(store); }, DAY);
  let backingUp = false;
  const night = setInterval(() => {
    if (backingUp || !nightly.due(dataDir, store, Date.now())) return;
    backingUp = true;
    nightly.run(dataDir, store, media, Date.now()).catch((err) => console.error(`talkmorphic: the nightly backup failed (${err.message})`)).finally(() => { backingUp = false; });
  }, 10 * 60 * 1000);
  daily.unref();
  night.unref();
  return () => { clearInterval(daily); clearInterval(night); };
}

function serveFile(req, res, file, type) {
  let buf;
  try { buf = fs.readFileSync(path.join(UI, file)); } catch { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': stamp.ui().cache(req.url), 'X-Content-Type-Options': 'nosniff' });
  res.end(req.method === 'HEAD' ? undefined : buf);
}

function languageDoor(store, door) {
  async function choose(req, res) {
    const code = String((await readBody(req, { limit: 1024 })).get('lang') || '');
    let back = '/';
    try { const ref = new URL(String(req.headers.referer || '')); if (ref.host === req.headers.host) back = ref.pathname + ref.search; } catch { }
    if (!sayLib.known(code) || !door.fromHere(req)) { res.writeHead(303, { Location: back }); return res.end(); }
    if (door.signedIn(req)) host.setLang(store, code);
    const secure = Boolean(req.socket.encrypted) || req.headers['x-forwarded-proto'] === 'https';
    res.writeHead(303, { Location: back, 'Cache-Control': 'no-store', 'Set-Cookie': sayLib.cookie(code, secure) });
    return res.end();
  }
  const langOf = (req) => sayLib.choose({ owner: door.signedIn(req) ? (host.owner(store) || {}).lang : '', cookie: sayLib.cookieOf(req), accept: req.headers['accept-language'] });
  return { choose, langOf };
}

function guardHeaders(res) {
  csp.guard(res);
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=()');
}

function start({ dataDir = process.env.DATA_DIR || path.join(__dirname, 'data'), port = Number(process.env.PORT) || 3000, bind = process.env.BIND || '0.0.0.0', spawn, freeFloor, withDemo = false, limits = limitsLib.fromEnv() } = {}) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const store = new Store(path.join(dataDir, 'store'), { key: crypt.loadKey(dataDir) });
  upgrade.store(store, path.join(dataDir, 'store'));
  const media = new Media(store, path.join(dataDir, 'files'), { capBytes: limits.capBytes, ...(freeFloor === undefined ? {} : { freeFloor }) });
  const settings = () => settingsLib.read(store);
  if (turn.bundled(store)) {
    try { turn.writeConfig(dataDir, store); } catch (err) { console.error(`talkmorphic: the relay's settings could not be written (${err.message}); data/turn must belong to user 1000`); }
  }
  const iceServers = () => (turn.bundled(store) ? turn.servers(store) : []);

  const studio = createStudio({ store, media, basePath: '/studio', iceServers, host: (req) => hostDoor.signedIn(req) && hostDoor.fromHere(req), spawn });
  const live = createLive({ store, signal: studio.signal, basePath: '/studio', iceServers, publicUrl: () => settings().origin || '' });
  studio.useLive(live);
  studio.signal.on('stop', (room, snap) => keepLook(store, snap.look));
  const hostDoor = createHost({ store, media, studio, live, dataDir, limits });

  const words = languageDoor(store, hostDoor);

  async function handle(req, res) {
    guardHeaders(res);
    const p = new URL(req.url, 'http://x').pathname;
    if ((req.method === 'GET' || req.method === 'HEAD') && STATIC[p]) return serveFile(req, res, ...STATIC[p]);
    const js = /^\/ui\/js\/([a-z-]+)\.js$/.exec(p);
    if (js && SCRIPTS.has(js[1])) return serveFile(req, res, `js/${js[1]}.js`, 'text/javascript; charset=utf-8');
    const flag = /^\/ui\/img\/flags\/([a-z]{2})\.svg$/.exec(p);
    if (flag && sayLib.known(flag[1])) return serveFile(req, res, `img/flags/${flag[1]}.svg`, 'image/svg+xml');
    if (p === '/language' && req.method === 'POST') return words.choose(req, res);
    return sayLib.run(words.langOf(req), () => route(req, res, p));
  }

  async function route(req, res, p) {
    if (p.startsWith('/ui/gen/')) return pageFiles.serve(req, res, p.slice('/ui/gen/'.length));
    if (p === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('ok\n'); }
    if (p === '/robots.txt') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('User-agent: *\nDisallow: /\n'); }
    if (p === '/live/logo' && req.method === 'GET') {
      const session = sessionLib.get(store);
      if (session.watchLogo && (media.get(session.logo) || {}).kind === 'image') return media.serve(req, res, session.logo);
    }
    if (await studio.handleRequest(req, res)) return;
    if (await live.handleSession(req, res)) return;
    if (await live.handleRoom(req, res)) return;
    if (await hostDoor.handle(req, res)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(sayLib.say('Not found'));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(`talkmorphic: ${req.method} ${req.url.split('?')[0]}: ${err.message}`);
      if (!res.headersSent) { res.writeHead(err.status || 500, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(sayLib.run(words.langOf(req), () => (err.status ? sayLib.say(err.message) : sayLib.say('Something went wrong here.')))); }
    });
  });
  server.requestTimeout = 6 * 3600 * 1000;
  server.on('upgrade', (req, socket, head) => {
    if (studio.handleUpgrade(req, socket, head)) return;
    if (live.handleUpgrade(req, socket, head)) return;
    socket.destroy();
  });

  const stopChores = chores(dataDir, store, media);

  const sealed = nightly.sealKept(dataDir, store.key).catch((err) => console.error(`talkmorphic: a kept backup could not be sealed (${err.message})`));
  const ready = withDemo ? demo.seed(store, media).then((laid) => laid || demo.refresh(store, media)).catch((err) => console.error(`talkmorphic: the demo could not be laid out (${err.message})`)) : Promise.resolve();
  return Promise.all([sealed, ready]).then(() => new Promise((resolve) => {
    server.listen(port, bind, () => {
      resolve({
        server, store, media, studio, live, port: server.address().port,
        close: () => new Promise((r) => { stopChores(); studio.close(); live.close(); server.close(r); server.closeAllConnections(); }),
      });
    });
  }));
}

function setupLink(dataDir, email, env = process.env) {
  const limits = limitsLib.fromEnv(env);
  if (!limits.hosted) throw new Error('setup-link is for a hosted studio: set TALKMORPHIC_HOSTED=1');
  const store = new Store(path.join(dataDir, 'store'), { key: crypt.loadKey(dataDir) });
  const made = host.writeSetupLink(store, email);
  if (made.problem) throw new Error(made.problem);
  return `${limits.origin}/setup?t=${made.token}`;
}

function announceSetup(store, { limits, port, log = console.log }) {
  if (limits.hosted || host.owner(store)) return '';
  const url = `${settingsLib.read(store).origin || `http://localhost:${port}`}/setup?t=${host.writeSetupLink(store, null).token}`;
  log(`Talkmorphic setup link, good for one use within a day: ${url}`);
  return url;
}

if (require.main === module) {
  const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
  if (process.argv[2] === 'setup-link') {
    try { console.log(setupLink(dataDir, process.argv[3])); } catch (err) { console.error(`talkmorphic: ${err.message}`); process.exitCode = 1; }
  } else if (process.argv[2] === 'sign-in-link') {
    const store = new Store(path.join(dataDir, 'store'), { key: crypt.loadKey(dataDir) });
    const origin = settingsLib.read(store).origin || 'http://localhost:3000';
    console.log(`${origin}/recover?t=${host.writeLink(dataDir)}`);
    console.log('Open it within fifteen minutes. It works once.');
  } else {
    const refuse = (err) => { console.error(`talkmorphic: ${err.message}`); process.exitCode = 1; };
    try {
      const limits = limitsLib.fromEnv();
      start({ dataDir, withDemo: true, limits }).then((s) => {
        console.log(`Talkmorphic is listening on port ${s.port}`);
        announceSetup(s.store, { limits, port: s.port });
      }, refuse);
    } catch (err) { refuse(err); }
  }
}

module.exports = { start, setupLink, announceSetup };
