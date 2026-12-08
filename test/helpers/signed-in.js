'use strict';
const host = require('../../lib/host');

const EMAIL = 'john@example.com';
const PASSWORD = 'a long quiet morning by the sea';

function signedIn(store) {
  if (!host.owner(store)) host.claim(store, { email: EMAIL, password: PASSWORD });
  return `${host.COOKIE}=${host.open(store, 'full')}`;
}

module.exports = { signedIn, EMAIL, PASSWORD };
