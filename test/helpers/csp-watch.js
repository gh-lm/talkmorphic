'use strict';


const test = require('node:test');

let playwright = null;
if (!process.execArgv.includes('--test')) {
  try { playwright = require('playwright'); } catch { }
}

const seen = [];
let expecting = [];
async function expect(pattern, during) {
  expecting.push(pattern);
  try { return await during(); } finally { expecting = expecting.filter((p) => p !== pattern); }
}
const SAY = '__tm_csp__';
const REPORT = `addEventListener('securitypolicyviolation', function (e) { console.error('${SAY} ' + e.violatedDirective + ' refused ' + (e.blockedURI || 'inline') + ' on ' + location.href); });`;

function watchPage(page) {
  if (!page || page[SAY]) return;
  page[SAY] = true;
  page.on('console', (m) => {
    const text = m.text();
    if (expecting.some((p) => p.test(text))) return;
    if (m.type() === 'error' && (text.startsWith(SAY) || /Content Security Policy/.test(text))) seen.push(`${page.url()}: ${text.replace(SAY, '').trim()}`);
  });
}
async function watchContext(ctx) {
  if (!ctx || ctx[SAY]) return ctx;
  ctx[SAY] = true;
  await ctx.addInitScript(REPORT).catch(() => {});
  ctx.on('page', watchPage);
  ctx.pages().forEach(watchPage);
  return ctx;
}
function watchBrowser(browser) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => watchContext(await newContext(...a));
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...a) => {
    const page = await newPage(...a);
    await watchContext(page.context());
    watchPage(page);
    return page;
  };
  return browser;
}

if (playwright) {
  for (const type of [playwright.chromium, playwright.firefox, playwright.webkit].filter(Boolean)) {
    const launch = type.launch.bind(type);
    type.launch = async (...a) => watchBrowser(await launch(...a));
    const persistent = type.launchPersistentContext.bind(type);
    type.launchPersistentContext = async (...a) => watchContext(await persistent(...a));
  }
  test.after(() => {
    if (seen.length) throw new Error(`The Content-Security-Policy refused ${seen.length} thing(s):\n${[...new Set(seen)].slice(0, 20).join('\n')}`);
  });
}

module.exports = { seen, expect };
