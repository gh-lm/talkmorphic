'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const NOT_SHIPPED = new Set(['data', 'docs', 'node_modules', 'scripts', 'test']);

test('every folder the program can read is copied into the image', () => {
  const copied = new Set([...fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8').matchAll(/^COPY (\S+) \.\/\1$/gm)].map((m) => m[1]));
  const folders = fs.readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
  for (const folder of folders) if (!NOT_SHIPPED.has(folder)) assert.ok(copied.has(folder), `${folder} is not copied into the image`);
});
