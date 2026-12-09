'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const passwords = require('./passwords');
const totp = require('./totp');
const sayLib = require('./say');
const settingsLib = require('./settings');

const { say } = sayLib;

const ID = 'owner';
const REALM = 'host';
const USER = { id: ID, email: 'main-host', name: 'Main Host' };
const RECOVERY = { count: 10, length: 12, alphabet: 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' };
const LAST_ONE = say.key('Add another second step first.');
const COOKIE = 'tm_host';
const DAY = 24 * 3600 * 1000;
const FULL_MS = 30 * DAY;
const HALF_MS = 15 * 60 * 1000;
const LINK_MS = 15 * 60 * 1000;
const LINK_FILE = 'sign-in-link';
const SETUP_ID = 'link';
const SETUP_MS = DAY;

const sha = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

const owner = (store) => store.get('owner', ID);
const ready = (store) => Boolean((owner(store) || {}).password);
const codeOn = (store) => Boolean(((owner(store) || {}).totp || {}).on);

const keysOn = (store) => (settingsLib.passkeysOn(store) ? store.all('passkeys').filter((k) => k.realm === REALM && k.userId === ID) : []);
const secondOn = (store) => codeOn(store) || keysOn(store).length > 0;

const EMAIL_MAX = 254;
const cleanEmail = (v) => String(v || '').trim().slice(0, EMAIL_MAX);
const emailProblem = (v) => {
  const s = String(v || '').trim();
  return s.length <= EMAIL_MAX && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? '' : say.key('Enter an email address.');
};
const sameEmail = (a, b) => {
  const x = Buffer.from(cleanEmail(a).toLowerCase());
  const y = Buffer.from(cleanEmail(b).toLowerCase());
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function claim(store, { email, password }) {
  if (owner(store)) return { problem: say.key('This studio already has a main host.') };
  const bad = emailProblem(email);
  if (bad) return { problem: bad, field: 'email' };
  const problem = passwords.problem(password, ['talkmorphic', cleanEmail(email)]);
  if (problem) return { problem, field: 'password' };
  store.put('owner', { id: ID, email: cleanEmail(email), password: passwords.hash(password), totp: { on: false }, createdAt: new Date().toISOString() });
  return { ok: true };
}

function reset(store, { password }) {
  const o = owner(store) || { id: ID, createdAt: new Date().toISOString() };
  const problem = passwords.problem(password, ['talkmorphic', o.email || '']);
  if (problem) return { problem, field: 'password' };
  store.put('owner', { ...o, password: passwords.hash(password), totp: { on: false }, recovery: { hashes: [] } });
  store.save('passkeys', store.all('passkeys').filter((k) => k.realm !== REALM));
  return { ok: true };
}

function newSecret(store) {
  const o = owner(store);
  store.put('owner', { ...o, totp: { ...o.totp, next: totp.newSecret() } });
  return owner(store).totp.next;
}
function swapSecret(store, code) {
  const o = owner(store);
  const next = o && o.totp && o.totp.next;
  if (!next) return { problem: say.key('Restart setup') };
  const step = totp.match(next, code);
  if (step === null) return { problem: say.key('Code not valid') };
  store.put('owner', { ...o, totp: { secret: next, on: true, lastStep: step } });
  return { ok: true };
}

function turnOff(store) {
  if (!keysOn(store).length) return { problem: LAST_ONE };
  store.put('owner', { ...owner(store), totp: { on: false } });
  return { ok: true };
}

const dropKeyProblem = (store, id) => (codeOn(store) || keysOn(store).some((k) => k.id !== id) ? '' : LAST_ONE);
const keysOffProblem = (store) => (codeOn(store) ? '' : LAST_ONE);


const recoveryKey = (code) => String(code || '').slice(0, 64).toUpperCase().replace(/[^A-Z0-9]/g, '');

function newRecoveryCodes(store) {
  const codes = Array.from({ length: RECOVERY.count }, () => {
    const c = Array.from(crypto.randomBytes(RECOVERY.length), (b) => RECOVERY.alphabet[b & 31]).join('');
    return c.match(/.{4}/g).join('-');
  });
  store.put('owner', { ...owner(store), recovery: { hashes: codes.map((c) => sha(recoveryKey(c))) } });
  return codes;
}

const recoveryLeft = (store) => (((owner(store) || {}).recovery || {}).hashes || []).length;

function useRecovery(store, code) {
  const o = owner(store);
  const given = recoveryKey(code);
  if (!o || given.length !== RECOVERY.length) return false;
  const want = Buffer.from(sha(given));
  const hashes = (o.recovery || {}).hashes || [];
  let at = -1;
  hashes.forEach((h, i) => { if (h.length === want.length && crypto.timingSafeEqual(Buffer.from(h), want)) at = i; });
  if (at < 0) return false;
  store.put('owner', { ...o, recovery: { hashes: hashes.filter((_, i) => i !== at) } });
  return true;
}

const passwordOk = (store, password) => { const o = owner(store); return Boolean(o && passwords.check(password, o.password)); };
const emailOk = (store, email) => { const o = owner(store); return Boolean(o && (!o.email || sameEmail(email, o.email))); };

function setEmail(store, email) {
  const bad = emailProblem(email);
  if (bad) return { problem: bad };
  store.put('owner', { ...owner(store), email: cleanEmail(email) });
  return { ok: true };
}

function setLang(store, code) {
  if (!sayLib.known(code) || !owner(store)) return { problem: 'unknown' };
  store.put('owner', { ...owner(store), lang: code });
  return { ok: true };
}

function dropUsername(store) {
  const o = owner(store);
  if (!o || !('username' in o)) return;
  const { username: _gone, ...rest } = o;
  store.put('owner', rest);
}

function codeOk(store, code) {
  const o = owner(store);
  if (!o || !o.totp || !o.totp.on) return false;
  const step = totp.match(o.totp.secret, code);
  if (step === null || step <= (o.totp.lastStep || 0)) return false;
  store.put('owner', { ...o, totp: { ...o.totp, lastStep: step } });
  return true;
}

const secondOk = (store, code) => codeOk(store, code) || useRecovery(store, code);

function setPassword(store, password) {
  const problem = passwords.problem(password, ['talkmorphic']);
  if (problem) return { problem };
  store.put('owner', { ...owner(store), password: passwords.hash(password) });
  return { ok: true };
}


function open(store, kind, extra = {}, now = Date.now()) {
  const token = newToken();
  store.put('sign-ins', { ...extra, id: sha(token), kind, createdAt: new Date(now).toISOString(), expires: now + (kind === 'full' ? FULL_MS : HALF_MS) });
  return token;
}

function seen(store, token, now = Date.now()) {
  if (!token) return null;
  const row = store.get('sign-ins', sha(token));
  if (!row) return null;
  if (!(row.expires > now)) { store.remove('sign-ins', row.id); return null; }
  return row;
}

const close = (store, token) => store.remove('sign-ins', sha(token));
function closeAll(store) { store.save('sign-ins', []); }

function sweep(store, now = Date.now()) {
  const all = store.all('sign-ins');
  const kept = all.filter((r) => r.expires > now);
  if (kept.length !== all.length) store.save('sign-ins', kept);
}

function cookieOf(req) {
  const had = String(req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === COOKIE);
  return had ? had[1] || '' : '';
}

function cookie(token, { secure, maxAgeMs }) {
  return `${COOKIE}=${token}; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}


function writeSetupLink(store, email, now = Date.now()) {
  if (owner(store)) return { problem: say.key('This studio already has a main host.') };
  const bad = email === null ? '' : emailProblem(email);
  if (bad) return { problem: bad };
  const token = newToken();
  store.put('setup-link', { id: SETUP_ID, hash: sha(token), email: email === null ? '' : cleanEmail(email), expires: now + SETUP_MS });
  return { token };
}

function setupLinkFor(store, token, now = Date.now()) {
  const held = store.get('setup-link', SETUP_ID);
  if (!held || !(held.expires > now) || typeof token !== 'string' || token.length > 200) return null;
  const a = Buffer.from(held.hash);
  const b = Buffer.from(sha(token));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? { email: held.email } : null;
}

const dropSetupLink = (store) => store.remove('setup-link', SETUP_ID);


function writeLink(dataDir, now = Date.now()) {
  const token = newToken();
  fs.writeFileSync(path.join(dataDir, LINK_FILE), JSON.stringify({ hash: sha(token), expires: now + LINK_MS }), { mode: 0o600 });
  return token;
}

function takeLink(dataDir, token, now = Date.now()) {
  const file = path.join(dataDir, LINK_FILE);
  let held = null;
  try { held = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return false; }
  const good = held && typeof held.hash === 'string' && held.expires > now
    && crypto.timingSafeEqual(Buffer.from(held.hash), Buffer.from(sha(token || '')));
  if (good) fs.rmSync(file, { force: true });
  return Boolean(good);
}

module.exports = {
  ID, REALM, USER, COOKIE, FULL_MS, HALF_MS, LINK_MS,
  owner, ready, codeOn, secondOn, claim, reset, newSecret, swapSecret, turnOff, dropKeyProblem, keysOffProblem, newRecoveryCodes, recoveryLeft, passwordOk, emailOk, setEmail, setLang, dropUsername, codeOk, secondOk, setPassword,
  open, seen, close, closeAll, sweep, cookieOf, cookie, writeLink, takeLink, writeSetupLink, setupLinkFor, dropSetupLink,
};
