'use strict';
const crypto = require('node:crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OP = { CONT: 0x0, TEXT: 0x1, BINARY: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa };

function acceptKey(clientKey) {
  return crypto.createHash('sha1').update(clientKey + GUID).digest('base64');
}

function encodeFrame(opcode, payload, { mask = false, fin = true } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ''), 'utf8');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = (fin ? 0x80 : 0) | (opcode & 0x0f);
  if (!mask) return Buffer.concat([header, data]);
  header[1] |= 0x80;
  const key = crypto.randomBytes(4);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = data[i] ^ key[i & 3];
  return Buffer.concat([header, key, masked]);
}

function text(s, opts) { return encodeFrame(OP.TEXT, Buffer.from(String(s), 'utf8'), opts); }
function binary(b, opts) { return encodeFrame(OP.BINARY, b, opts); }
function close(code = 1000, reason = '', opts) {
  const r = Buffer.from(reason, 'utf8');
  const p = Buffer.alloc(2 + r.length);
  p.writeUInt16BE(code, 0);
  r.copy(p, 2);
  return encodeFrame(OP.CLOSE, p, opts);
}
function ping(b = Buffer.alloc(0), opts) { return encodeFrame(OP.PING, b, opts); }
function pong(b = Buffer.alloc(0), opts) { return encodeFrame(OP.PONG, b, opts); }

class FrameParser {
  constructor({ maxBytes = 1 << 20, requireMask = true } = {}) {
    this.buf = Buffer.alloc(0);
    this.maxBytes = maxBytes;
    this.requireMask = requireMask;
    this.fragments = [];
    this.fragOpcode = null;
  }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : Buffer.from(chunk);
    const out = [];
    for (;;) {
      const f = this._readFrame();
      if (!f) break;
      if (f.opcode >= 0x8) {
        if (!f.fin) throw protoError('control frame fragmented');
        out.push({ opcode: f.opcode, data: f.data });
        continue;
      }
      if (f.opcode === OP.CONT) {
        if (this.fragOpcode === null) throw protoError('continuation without start');
        this.fragments.push(f.data);
      } else {
        if (this.fragOpcode !== null) throw protoError('new message inside fragmented one');
        this.fragOpcode = f.opcode;
        this.fragments = [f.data];
      }
      const total = this.fragments.reduce((n, b) => n + b.length, 0);
      if (total > this.maxBytes) throw protoError('message too big', 1009);
      if (f.fin) {
        out.push({ opcode: this.fragOpcode, data: Buffer.concat(this.fragments) });
        this.fragments = [];
        this.fragOpcode = null;
      }
    }
    return out;
  }

  _readFrame() {
    const b = this.buf;
    if (b.length < 2) return null;
    const fin = !!(b[0] & 0x80);
    if (b[0] & 0x70) throw protoError('reserved bits set');
    const opcode = b[0] & 0x0f;
    const masked = !!(b[1] & 0x80);
    if (this.requireMask && !masked) throw protoError('client frame not masked');
    let len = b[1] & 0x7f;
    let off = 2;
    if (len === 126) {
      if (b.length < 4) return null;
      len = b.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (b.length < 10) return null;
      const big = b.readBigUInt64BE(2);
      if (big > BigInt(this.maxBytes)) throw protoError('frame too big', 1009);
      len = Number(big);
      off = 10;
    }
    if (len > this.maxBytes) throw protoError('frame too big', 1009);
    const need = off + (masked ? 4 : 0) + len;
    if (b.length < need) return null;
    let data;
    if (masked) {
      const key = b.subarray(off, off + 4);
      data = Buffer.allocUnsafe(len);
      const src = b.subarray(off + 4, off + 4 + len);
      for (let i = 0; i < len; i++) data[i] = src[i] ^ key[i & 3];
    } else {
      data = Buffer.from(b.subarray(off, off + len));
    }
    this.buf = b.subarray(need);
    return { fin, opcode, data };
  }
}

function protoError(msg, code = 1002) {
  const e = new Error(msg);
  e.code = code;
  return e;
}

class Connection {
  constructor(socket, { server = true } = {}) {
    this.socket = socket;
    this.server = server;
    this.parser = new FrameParser({ requireMask: server });
    this.handlers = { message: [], close: [], error: [] };
    this.closed = false;
    this.closing = false;
    socket.on('data', (chunk) => {
      let msgs;
      try { msgs = this.parser.push(chunk); } catch (e) { this._fail(e); return; }
      for (const m of msgs) this._dispatch(m);
    });
    socket.on('close', () => this._emit('close'));
    socket.on('error', (e) => this._emit('error', e));
    socket.on('end', () => socket.end());
  }
  on(ev, fn) { this.handlers[ev].push(fn); return this; }
  _emit(ev, ...a) {
    if (ev === 'close') { if (this.closed) return; this.closed = true; }
    for (const fn of this.handlers[ev]) fn(...a);
  }
  _dispatch(m) {
    switch (m.opcode) {
      case OP.TEXT: this._emit('message', m.data.toString('utf8'), false); break;
      case OP.BINARY: this._emit('message', m.data, true); break;
      case OP.PING: this._write(pong(m.data, { mask: !this.server })); break;
      case OP.PONG: break;
      case OP.CLOSE: {
        if (!this.closing) {
          const code = m.data.length >= 2 ? m.data.readUInt16BE(0) : 1005;
          this._write(close(code < 1000 ? 1000 : code, '', { mask: !this.server }));
        }
        this.socket.end();
        break;
      }
      default: this._fail(protoError('unknown opcode'));
    }
  }
  _fail(e) {
    try { this._write(close(e.code || 1002, e.message, { mask: !this.server })); } catch {}
    this.socket.destroy();
    this._emit('close');
  }
  _write(buf) {
    if (this.socket.destroyed || this.socket.writableEnded) return;
    this.socket.write(buf);
  }
  send(data) {
    if (Buffer.isBuffer(data)) this._write(binary(data, { mask: !this.server }));
    else this._write(text(typeof data === 'string' ? data : JSON.stringify(data), { mask: !this.server }));
  }
  close(code = 1000, reason = '') {
    if (this.closing) return;
    this.closing = true;
    this._write(close(code, reason, { mask: !this.server }));
    setTimeout(() => this.socket.destroy(), 200).unref();
  }
}

function accept(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if ((req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return null;
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`
  );
  socket.setNoDelay(true);
  const conn = new Connection(socket, { server: true });
  if (head && head.length) setImmediate(() => socket.emit('data', head));
  return conn;
}

function connect(url, extraHeaders = {}) {
  const http = require('node:http');
  const u = new URL(url);
  const key = crypto.randomBytes(16).toString('base64');
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET',
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket',
        'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13',
        ...extraHeaders,
      },
    });
    req.on('upgrade', (res, socket, head) => {
      if (res.headers['sec-websocket-accept'] !== acceptKey(key)) {
        socket.destroy();
        return reject(new Error('bad accept key'));
      }
      const conn = new Connection(socket, { server: false });
      if (head && head.length) setImmediate(() => socket.emit('data', head));
      resolve(conn);
    });
    req.on('response', (res) => reject(new Error(`upgrade refused: ${res.statusCode}`)));
    req.on('error', reject);
    req.end();
  });
}

module.exports = { OP, acceptKey, encodeFrame, text, binary, close, ping, pong, FrameParser, Connection, accept, connect };
