'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const TEST_DIR = path.join(__dirname, '..', 'test');

const files = fs.readdirSync(TEST_DIR)
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => path.join('test', f));

const drivesABrowser = (rel) =>
  fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').includes('playwright');

const browser = files.filter(drivesABrowser);
const quiet = files.filter((f) => !browser.includes(f));

const only = process.argv.includes('--browser') ? 'browser'
  : process.argv.includes('--quiet') ? 'quiet'
    : 'both';

const passes = [];
if (only !== 'browser') passes.push({ name: 'quiet', at: 2, files: quiet });
const WATCH = path.join(TEST_DIR, 'helpers', 'csp-watch.js');
if (only !== 'quiet') passes.push({ name: 'browser', at: 1, files: browser, env: { NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(WATCH)}`.trim() } });

const LIMIT = process.env.TM_TEST_MEMORY || '6G';
const canCap = LIMIT !== '0' && process.platform === 'linux' && (() => {
  try {
    execFileSync('systemd-run', ['--user', '--scope', '-q', 'true'], { stdio: 'ignore' });
    return true;
  } catch { return false; }
})();

let failed = false;
for (const pass of passes) {
  if (!pass.files.length) continue;
  process.stderr.write(`# ${pass.name}: ${pass.files.length} files, ${pass.at} at a time${canCap ? `, at most ${LIMIT}` : ''}\n`);
  const run = [process.execPath, '--test', `--test-concurrency=${pass.at}`, ...pass.files];
  const [cmd, ...args] = canCap
    ? ['systemd-run', '--user', '--scope', '-q', '-p', `MemoryMax=${LIMIT}`, '-p', 'MemorySwapMax=0', '--', ...run]
    : run;
  try {
    execFileSync(cmd, args, { stdio: 'inherit', cwd: path.join(__dirname, '..'), env: { ...process.env, ...(pass.env || {}) } });
  } catch {
    failed = true;
    if (canCap) process.stderr.write(`# ${pass.name}: failed - if it stopped without a summary, it passed ${LIMIT} and was stopped\n`);
  }
}

process.exit(failed ? 1 : 0);
