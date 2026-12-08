'use strict';

const NEAR = /^(127\.|::1$|::ffff:127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::ffff:(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.|f[cd][0-9a-f]{2}:)/i;

function clientOf(req) {
  const peer = req.socket.remoteAddress || '';
  if (!NEAR.test(peer)) return peer;
  const said = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean).pop();
  return said ? said.slice(0, 64) : peer;
}

module.exports = { clientOf };
