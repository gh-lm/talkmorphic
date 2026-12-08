'use strict';
// What the operator of a hosted studio sets from outside, in the
// environment, never from a page: a cap on kept files, the trial's word
// about paid studios, and the one address the studio lives at. All three
// are absent on a self-hosted install.

const settingsLib = require('./settings');

const GB = 1e9;
const GB_MAX = 10000;

function wholeGb(env, name) {
  const raw = env[name];
  if (raw === undefined || raw === '') return 0;
  if (!/^[0-9]{1,5}$/.test(raw) || Number(raw) < 1 || Number(raw) > GB_MAX) throw new Error(`${name} must be a whole number from 1 to ${GB_MAX}`);
  return Number(raw);
}

// Throws, so the studio refuses to start on a wrong setting.
function fromEnv(env = process.env) {
  const hosted = env.TALKMORPHIC_HOSTED === '1';
  if (env.TALKMORPHIC_HOSTED && !hosted) throw new Error('TALKMORPHIC_HOSTED must be 1 or unset');
  const origin = settingsLib.originOf(env.TALKMORPHIC_ORIGIN);
  if (hosted && !origin) throw new Error('TALKMORPHIC_ORIGIN is required with TALKMORPHIC_HOSTED, for example https://name.example.com');
  const storageGb = wholeGb(env, 'TALKMORPHIC_STORAGE_GB');
  const trialPaidGb = wholeGb(env, 'TALKMORPHIC_TRIAL_GB_PAID');
  return { hosted, origin: origin || '', storageGb, capBytes: storageGb ? storageGb * GB : Infinity, trialPaidGb };
}

module.exports = { fromEnv };
