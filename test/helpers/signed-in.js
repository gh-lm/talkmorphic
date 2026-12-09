'use strict';
const host = require('../../lib/host');

const EMAIL = 'john@example.com';
const PASSWORD = 'a long quiet morning by the sea';

function addSecondStep(store) {
  store.put('passkeys', {
    id: 'pk_helper', realm: host.REALM, userId: host.ID, credId: 'aGVscGVy', alg: -7, publicKey: '', signCount: 0,
    name: 'Helper', createdAt: new Date(0).toISOString(), lastUsedAt: null,
  });
}

function signedIn(store) {
  if (!host.owner(store)) host.claim(store, { email: EMAIL, password: PASSWORD });
  if (!host.secondOn(store)) addSecondStep(store);
  return `${host.COOKIE}=${host.open(store, 'full')}`;
}

module.exports = { signedIn, addSecondStep, EMAIL, PASSWORD };
