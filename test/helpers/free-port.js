'use strict';

const BLOCK = 20;
const BASES = {
  'studio.test.js': 7100,
  'drive.test.js': 7120,
  'live.test.js': 7140,
  'live-drive.test.js': 7160,
  'studio-block.test.js': 7180,
  'studio-chat-browser.test.js': 7200,
  'studio-co-host.test.js': 7220,
  'studio-device.test.js': 7240,
  'studio-host.test.js': 7260,
  'studio-keep.test.js': 7280,
  'studio-rate.test.js': 7300,
  'studio-steady.test.js': 7320,
  'chat-filter.test.js': 7340,
  'host.test.js': 7360,
  'host-browser.test.js': 7380,
  'server.test.js': 7400,
  'studio-leave.test.js': 7420,
  'convert.test.js': 7440,
  'nightly.test.js': 7460,
  'studio-demo.test.js': 7480,
  'studio-demo-browser.test.js': 7500,
  'storage-cap.test.js': 7520,
  'hosted.test.js': 7540,
  'account-guard.test.js': 7560,
  'setup-link.test.js': 7580,
  'lang-switch.test.js': 7600,
  'lang-browser.test.js': 7620,
  'second-step.test.js': 7640,
  'take-end.test.js': 7660,
  'studio-end.test.js': 7680,
};

(() => {
  const spans = Object.entries(BASES).map(([name, base]) => [name, base, base + BLOCK - 1]).sort((a, b) => a[1] - b[1]);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i][1] <= spans[i - 1][2]) throw new Error(`test port blocks overlap: ${spans[i - 1][0]} and ${spans[i][0]}`);
  }
})();

function portsFor(file, count = 1) {
  const name = file.split('/').pop();
  const base = BASES[name];
  if (base === undefined) throw new Error(`${name} has no port block: add one to test/helpers/free-port.js`);
  if (count > BLOCK) throw new Error(`${name} wants ${count} ports; a block is ${BLOCK}`);
  return Array.from({ length: count }, (_, i) => base + i);
}

const portFor = (file) => portsFor(file, 1)[0];

module.exports = { portFor, portsFor, BLOCK, BASES };
