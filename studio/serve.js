'use strict';
const http = require('node:http');
const path = require('node:path');
const { createStudio } = require('./index');
const { Store } = require('../lib/store');
const { Media } = require('../lib/media');
const crypt = require('../lib/crypt');
const sessionLib = require('../lib/session');

const FONT = path.join(__dirname, '..', 'ui', 'fonts', 'Manrope-Variable.woff2');
const FLAGS = path.join(__dirname, '..', 'ui', 'img', 'flags');
const { known } = require('../lib/say');

function start({ port = 0, dataDir = process.env.DATA_DIR, sessionTitle = 'The Cheese Podcast', hostName = 'John', iceServers = [], trackLimit, spawn, handoverMs, freeFloor = 0, key = crypt.newKey(), keepRoom = false } = {}) {
  if (!dataDir) throw new Error('DATA_DIR required');
  const store = new Store(path.join(dataDir, 'store'), { key });
  const media = new Media(store, path.join(dataDir, 'files'), { freeFloor });
  sessionLib.save(store, { title: sessionTitle, hostName });
  const studio = createStudio({ store, media, host: () => true, iceServers, basePath: '/studio', spawn, handoverMs, ...(trackLimit ? { trackLimit } : {}) });
  const server = http.createServer(async (req, res) => {
    if (await studio.handleRequest(req, res)) return;
    if (req.url === '/ui/fonts/Manrope-Variable.woff2') { res.writeHead(200, { 'Content-Type': 'font/woff2' }); return res.end(require('node:fs').readFileSync(FONT)); }
    const flag = /^\/ui\/img\/flags\/([a-z]{2})\.svg$/.exec(req.url);
    if (flag && known(flag[1])) { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); return res.end(require('node:fs').readFileSync(path.join(FLAGS, `${flag[1]}.svg`))); }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });
  server.on('upgrade', (req, socket, head) => { if (!studio.handleUpgrade(req, socket, head)) socket.destroy(); });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const p = server.address().port;
      const kept = keepRoom && [...studio.signal.rooms.values()][0];
      const made = kept ? { code: kept.code } : studio.openRoom();
      const link = (t) => `http://127.0.0.1:${p}/studio/r/${made.code}?t=${t}`;
      resolve({
        server, studio, store, media, port: p, code: made.code,
        hostUrl: link(made.hostToken), guestUrl: link(made.guestToken), producerUrl: link(made.producerToken),
        close: () => new Promise((r) => { studio.close(); server.close(r); server.closeAllConnections(); }),
      });
    });
  });
}

if (require.main === module) {
  start({ port: Number(process.env.PORT) || 0 }).then((s) => {
    console.log(`host:     ${s.hostUrl}`);
    console.log(`guest:    ${s.guestUrl}`);
    console.log(`producer: ${s.producerUrl}`);
  });
}

module.exports = { start };
