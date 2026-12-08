'use strict';

const { say } = require('./say');
const crypto = require('crypto');
const cbor = require('./cbor');
const { oneTime } = require('./one-time');

const ES256 = -7;
const RS256 = -257;
const FLAG = { UP: 0x01, UV: 0x04, AT: 0x40, ED: 0x80 };
const TTL = 5 * 60000;
const NAME_MAX = 60;
const PER_PERSON = 20;
const CAP = { id: 1023, clientData: 4096, attestation: 16384, authData: 4096, signature: 1024, handle: 128 };

const EXPIRED = say.key('Request expired. Try again.');
const UNKNOWN = say.key('Passkey not recognised. Sign in another way.');
const NOT_VERIFIED = say.key('Passkey needs fingerprint, face or PIN.');
const BACKWARDS = say.key('Passkey looks copied and was refused. Remove it on Account.');
const BAD = say.key('Passkey failed. Try again.');
const ELSEWHERE = say.key('Passkey is for another site.');

class Refused extends Error {}
const refuse = (words) => { throw new Refused(words); };

const b64u = (buf) => Buffer.from(buf).toString('base64url');
function bytes(s, cap) {
  if (typeof s !== 'string' || !s || s.length > Math.ceil((cap * 4) / 3) + 4 || !/^[A-Za-z0-9_-]+$/.test(s)) return null;
  const out = Buffer.from(s, 'base64url');
  return out.length && out.length <= cap ? out : null;
}
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
const handleOf = (realm, userId) => Buffer.from(`${realm}:${userId}`);

function rpFor(origin, name = 'Talkmorphic') {
  const u = new URL(origin);
  return { id: u.hostname, origin: u.origin, name };
}

function clientData(b64, type, rp, take) {
  const raw = bytes(b64, CAP.clientData);
  if (!raw) refuse(BAD);
  let cd;
  try { cd = JSON.parse(raw.toString('utf8')); } catch { refuse(BAD); }
  if (!cd || typeof cd.challenge !== 'string') refuse(BAD);
  const held = take(cd.challenge);
  if (!held) refuse(EXPIRED);
  if (cd.type !== type) refuse(BAD);
  const from = cd.origin === rp.origin || (Array.isArray(rp.alsoFrom) && rp.alsoFrom.includes(cd.origin));
  if (!from || cd.crossOrigin === true) refuse(ELSEWHERE);
  if (held.rpId !== rp.id) refuse(EXPIRED);
  return { raw, held };
}

function authData(buf, rp) {
  if (buf.length < 37) refuse(BAD);
  const out = { flags: buf[32], signCount: buf.readUInt32BE(33) };
  if (!same(buf.subarray(0, 32), sha256(Buffer.from(rp.id)))) refuse(ELSEWHERE);
  if (!(out.flags & FLAG.UP)) refuse(BAD);
  if (!(out.flags & FLAG.UV)) refuse(NOT_VERIFIED);
  let at = 37;
  try {
    if (out.flags & FLAG.AT) {
      if (buf.length < at + 18) refuse(BAD);
      const len = buf.readUInt16BE(at + 16);
      at += 18;
      if (!len || len > CAP.id || buf.length < at + len) refuse(BAD);
      out.credId = Buffer.from(buf.subarray(at, at + len));
      at += len;
      const key = cbor.decode(buf, at);
      out.cose = key.value;
      at = key.end;
    }
    if (out.flags & FLAG.ED) at = cbor.decode(buf, at).end;
  } catch (err) { if (err instanceof Refused) throw err; refuse(BAD); }
  if (at !== buf.length) refuse(BAD);
  return out;
}

function publicKey(cose) {
  if (!(cose instanceof Map)) refuse(BAD);
  const alg = cose.get(3);
  let jwk;
  if (alg === ES256) {
    const x = cose.get(-2); const y = cose.get(-3);
    if (cose.get(1) !== 2 || cose.get(-1) !== 1 || !Buffer.isBuffer(x) || x.length !== 32 || !Buffer.isBuffer(y) || y.length !== 32) refuse(BAD);
    jwk = { kty: 'EC', crv: 'P-256', x: b64u(x), y: b64u(y) };
  } else if (alg === RS256) {
    const n = cose.get(-1); const e = cose.get(-2);
    if (cose.get(1) !== 3 || !Buffer.isBuffer(n) || n.length < 256 || n.length > 512 || !Buffer.isBuffer(e) || !e.length || e.length > 8) refuse(BAD);
    jwk = { kty: 'RSA', n: b64u(n), e: b64u(e) };
  } else {
    refuse(say.key('Passkey type not supported.'));
  }
  try { return { alg, key: crypto.createPublicKey({ key: jwk, format: 'jwk' }) }; } catch { return refuse(BAD); }
}

function signedBy(row, data, sig) {
  let key;
  try { key = crypto.createPublicKey({ key: Buffer.from(row.publicKey, 'base64url'), format: 'der', type: 'spki' }); } catch { return false; }
  try {
    if (row.alg === ES256) return crypto.verify('sha256', data, { key, dsaEncoding: 'der' }, sig);
    if (row.alg === RS256) return crypto.verify('sha256', data, { key, padding: crypto.constants.RSA_PKCS1_PADDING }, sig);
  } catch { return false; }
  return false;
}

const newId = () => `pk_${crypto.randomBytes(9).toString('base64url')}`;
const cleanName = (s) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, NAME_MAX) || 'Passkey';

class Passkeys {
  constructor({ store, ttl = TTL, max = 2000 }) {
    this.store = store;
    this.challenges = oneTime({ ttl, max });
  }

  mine(realm, userId) {
    return this.store.all('passkeys').filter((k) => k.realm === realm && k.userId === userId);
  }

  has(realm, userId) {
    return this.store.all('passkeys').some((k) => k.realm === realm && k.userId === userId);
  }

  list(realm, userId) { return listFor(this.store, realm, userId); }


  createOptions({ realm, user, rp }) {
    const challenge = this.challenges.mint({ purpose: 'create', realm, userId: user.id, rpId: rp.id });
    return {
      challenge,
      rp: { id: rp.id, name: rp.name },
      user: { id: b64u(handleOf(realm, user.id)), name: user.email, displayName: user.name || user.email },
      pubKeyCredParams: [{ type: 'public-key', alg: ES256 }, { type: 'public-key', alg: RS256 }],
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none',
      timeout: TTL,
      excludeCredentials: this.mine(realm, user.id).map((k) => ({ type: 'public-key', id: k.credId })),
    };
  }

  add({ realm, user, name, response, rp, now = new Date() }) {
    try {
      const r = response || {};
      const { held } = clientData(r.clientDataJSON, 'webauthn.create', rp, (c) => this.challenges.take(c));
      if (held.purpose !== 'create' || held.realm !== realm || held.userId !== user.id) refuse(EXPIRED);
      const att = bytes(r.attestationObject, CAP.attestation);
      if (!att) refuse(BAD);
      let obj;
      try { const d = cbor.decode(att); if (d.end !== att.length) refuse(BAD); obj = d.value; } catch (err) { if (err instanceof Refused) throw err; refuse(BAD); }
      if (!(obj instanceof Map) || typeof obj.get('fmt') !== 'string' || !Buffer.isBuffer(obj.get('authData'))) refuse(BAD);
      const ad = authData(obj.get('authData'), rp);
      if (!ad.credId || !ad.cose) refuse(BAD);
      const credId = b64u(ad.credId);
      if (r.id !== undefined && r.id !== credId) refuse(BAD);
      const { alg, key } = publicKey(ad.cose);
      if (this.store.all('passkeys').some((k) => k.credId === credId)) refuse(say.key('That passkey is already added.'));
      if (this.mine(realm, user.id).length >= PER_PERSON) refuse(say('Limit {n} passkeys. Remove one first.', { n: PER_PERSON }));
      const row = {
        id: newId(), realm, userId: user.id, credId, alg,
        publicKey: b64u(key.export({ type: 'spki', format: 'der' })),
        signCount: ad.signCount, name: cleanName(name), createdAt: now.toISOString(), lastUsedAt: null,
      };
      this.store.put('passkeys', row);
      return { passkey: row };
    } catch (err) {
      if (err instanceof Refused) return { problem: err.message };
      throw err;
    }
  }


  getOptions({ realm, rp }) {
    const challenge = this.challenges.mint({ purpose: 'get', realm, rpId: rp.id });
    return { challenge, rpId: rp.id, userVerification: 'required', timeout: TTL, allowCredentials: [] };
  }

  verify({ realm, response, rp, now = new Date() }) {
    try {
      const r = response || {};
      const { raw, held } = clientData(r.clientDataJSON, 'webauthn.get', rp, (c) => this.challenges.take(c));
      if (held.purpose !== 'get' || held.realm !== realm) refuse(EXPIRED);
      if (!bytes(r.id, CAP.id)) refuse(BAD);
      const row = this.store.all('passkeys').find((k) => k.realm === realm && k.credId === r.id);
      if (!row) refuse(UNKNOWN);
      const ad = bytes(r.authenticatorData, CAP.authData);
      const sig = bytes(r.signature, CAP.signature);
      if (!ad || !sig) refuse(BAD);
      const parsed = authData(ad, rp);
      if (r.userHandle) {
        const h = bytes(r.userHandle, CAP.handle);
        if (!h || !same(h, handleOf(realm, row.userId))) refuse(BAD);
      }
      if (!signedBy(row, Buffer.concat([ad, sha256(raw)]), sig)) refuse(BAD);
      if ((parsed.signCount !== 0 || row.signCount !== 0) && parsed.signCount <= row.signCount) refuse(BACKWARDS);
      const fresh = { ...row, signCount: parsed.signCount, lastUsedAt: now.toISOString() };
      this.store.put('passkeys', fresh);
      return { passkey: fresh };
    } catch (err) {
      if (err instanceof Refused) return { problem: err.message };
      throw err;
    }
  }


  remove(realm, userId, id) {
    const row = this.store.get('passkeys', String(id || ''));
    if (!row || row.realm !== realm || row.userId !== userId) return { problem: say.key('No such passkey.') };
    this.store.remove('passkeys', row.id);
    return { removed: row };
  }
}

function listFor(store, realm, userId) {
  return store.all('passkeys').filter((k) => k.realm === realm && k.userId === userId)
    .map((k) => ({ id: k.id, name: k.name, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt || null }));
}

module.exports = { Passkeys, rpFor, listFor, handleOf, ES256, RS256, FLAG, NAME_MAX, EXPIRED, UNKNOWN, NOT_VERIFIED, BACKWARDS, BAD };
