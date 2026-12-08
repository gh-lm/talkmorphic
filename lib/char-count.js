'use strict';
const { say } = require('./say');
const { length } = require('./field-limit');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function words(n, max) {
  return n > max ? say('{n} over the limit of {max}', { n: n - max, max }) : say('{n} of {max} characters', { n, max });
}

function counter(fid, max, value) {
  const n = length(value);
  return `<p class="hint count${n > max ? ' is-over' : n >= max * 0.9 ? ' is-near' : ''}" id="${esc(fid)}-count" data-count-for="${esc(fid)}" data-max="${max}">${words(n, max)}</p><span class="sr-only" id="${esc(fid)}-live" role="status" aria-live="polite"></span>`;
}

module.exports = { counter, words };
