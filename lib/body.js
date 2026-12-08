'use strict';

const { say } = require('./say');
const IDLE_MS = 30 * 1000;

function readRaw(req, limit = 6 * 1024 * 1024, { drain = true, idleMs = IDLE_MS } = {}) {
  const cut = say('Upload interrupted');
  const big = say('File too big. Maximum {n} MB.', { n: Math.round(limit / 1e6) });
  return new Promise((resolve, reject) => {
    let idle = null;
    const quiet = () => {
      clearTimeout(idle);
      idle = setTimeout(() => {
        const err = new Error(cut);
        err.status = 408;
        reject(err); req.destroy();
      }, idleMs);
    };
    quiet();
    const tooBig = () => {
      const err = new Error(big);
      err.code = 'TOO_BIG'; err.status = 413;
      return err;
    };
    const chunks = []; let n = 0; let over = Number((req.headers || {})['content-length']) > limit;
    const stop = () => { clearTimeout(idle); reject(tooBig()); req.destroy(); };
    if (over && !drain) return stop();
    req.on('data', (c) => {
      quiet();
      n += c.length;
      if (n > limit) { if (!drain && !over) { over = true; return stop(); } over = true; }
      if (!over) chunks.push(c);
    });
    req.on('end', () => { clearTimeout(idle); return over ? reject(tooBig()) : resolve(Buffer.concat(chunks)); });
    req.on('error', (err) => { clearTimeout(idle); reject(err); });
  });
}

const FILE_LIMIT = 100 * 1000 * 1000;

function parseMultipart(raw, boundary) {
  const fields = new Map(); const all = []; const files = [];
  const sep = Buffer.from(`--${boundary}`);
  let start = raw.indexOf(sep);
  while (start !== -1) {
    start += sep.length;
    if (raw.subarray(start, start + 2).toString() === '--') break;
    const end = raw.indexOf(sep, start);
    if (end === -1) break;
    const part = raw.subarray(start + 2, end - 2);
    const headEnd = part.indexOf('\r\n\r\n');
    if (headEnd !== -1) {
      const head = part.subarray(0, headEnd).toString('utf8');
      const body = part.subarray(headEnd + 4);
      const name = (/name="([^"]*)"/.exec(head) || [])[1];
      const filename = (/filename="([^"]*)"/.exec(head) || [])[1];
      const type = (/Content-Type:\s*([^\r\n]+)/i.exec(head) || [])[1] || '';
      if (filename !== undefined) { if (filename) files.push({ field: name, filename, type, data: Buffer.from(body) }); } else if (name) { fields.set(name, body.toString('utf8')); all.push([name, body.toString('utf8')]); }
    }
    start = end;
  }
  return { fields, all, files };
}

async function body(req, { limit } = {}) {
  if (req._body) return req._body;
  const type = String(req.headers['content-type'] || '');
  const raw = await readRaw(req, limit);
  let out;
  if (type.startsWith('application/json')) {
    let j = {}; try { j = JSON.parse(raw.toString('utf8') || '{}'); } catch { j = {}; }
    out = { fields: new Map(Object.entries(j).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])), files: [], json: j, raw };
  } else if (type.startsWith('multipart/form-data')) {
    const b = (/boundary=([^;]+)/.exec(type) || [])[1];
    out = { ...parseMultipart(raw, b ? b.replace(/^"|"$/g, '') : ''), raw };
  } else {
    const pairs = [...new URLSearchParams(raw.toString('utf8'))];
    out = { fields: new Map(pairs), all: pairs, files: [], raw };
  }
  out.get = (k) => out.fields.get(k) || '';
  out.getAll = (k) => (out.all || []).filter(([n]) => n === k).map(([, v]) => v);
  req._body = out;
  return out;
}

module.exports = { body, readRaw, FILE_LIMIT };
