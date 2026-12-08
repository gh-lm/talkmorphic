'use strict';

const POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function guard(res) {
  const writeHead = res.writeHead;
  res.writeHead = function guarded(status, ...rest) {
    const last = rest[rest.length - 1];
    const given = last && typeof last === 'object' && !Array.isArray(last) ? last : null;
    let type = res.getHeader('content-type');
    if (given) for (const k of Object.keys(given)) if (k.toLowerCase() === 'content-type') type = given[k];
    if (/^text\/html/i.test(String(type || ''))) res.setHeader('Content-Security-Policy', POLICY);
    return writeHead.call(this, status, ...rest);
  };
}

module.exports = { POLICY, guard };
