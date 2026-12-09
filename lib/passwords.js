'use strict';

const { say } = require('./say');
const crypto = require('crypto');

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 };

function hash(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(password), salt, SCRYPT.keylen, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('hex'), key.toString('hex')].join('$');
}

function check(password, stored) {
  try {
    const [kind, N, r, p, saltHex, hashHex] = String(stored).split('$');
    if (kind !== 'scrypt') return false;
    const expect = Buffer.from(hashHex, 'hex');
    const got = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expect.length, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
    });
    return crypto.timingSafeEqual(got, expect);
  } catch {
    return false;
  }
}

const MIN = 12;
const MAX = 200;
const LEFT_MIN = 6;
const WORN = ['password', 'passwort', 'passw0rd', 'letmein', 'welcome', 'iloveyou', 'admin', 'login', 'secret', 'monkey', 'dragon', 'football', 'show', 'talkmorphic', 'studio', 'changeme', 'trustno1'];
const ROWS = ['abcdefghijklmnopqrstuvwxyz', '01234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'qwertzuiop'];
const RUNS = ROWS.flatMap((row) => [row, [...row].reverse().join('')]);
const WEAK = say.key('Password too easy to guess.');

function left(password, about = []) {
  let rest = password.toLowerCase();
  const own = about.flatMap((a) => String(a || '').toLowerCase().split(/[^a-z0-9]+/)).filter((w) => w.length >= 3);
  for (const word of [...WORN, ...own]) rest = rest.split(word).join('');
  for (const run of RUNS) {
    for (let size = run.length; size >= 3; size--) {
      for (let at = 0; at + size <= run.length; at++) rest = rest.split(run.slice(at, at + size)).join('');
    }
  }
  return rest.replace(/(.)\1+/g, '$1').replace(/(.{2,4})\1+/g, '$1').replace(/[^\p{L}\p{N}]/gu, '');
}

function lengthProblem(value) {
  const p = String(value || '');
  if (p.length < MIN) return say('Minimum {n} characters.', { n: MIN });
  if (p.length > MAX) return say('Maximum {n} characters.', { n: MAX });
  return null;
}

function problem(password, about = []) {
  const p = String(password || '');
  const short = lengthProblem(p);
  if (short) return short;
  const rest = left(p, about);
  if (rest.length < LEFT_MIN || new Set(rest).size < 4) return WEAK;
  return null;
}

module.exports = { hash, check, problem, lengthProblem, MIN, MAX, WEAK };
