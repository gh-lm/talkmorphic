'use strict';
const fs = require('node:fs');

function kept(s, id) {
  const record = s.media.get(id);
  return record ? { record, bytes: fs.readFileSync(s.media.filePath(record)) } : null;
}

module.exports = { kept };
