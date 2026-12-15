// poststruct-config.test.cjs - the site audit's own settings.
//
// The dash rule was once silenced for a house voice that used em dashes, so
// the audit stayed green while 103 dashes shipped. This battery pins the
// settings that made the rule real again: dashes fail, docs source is in
// scope, and the prose packs are armed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const REPO_ROOT = resolve(__dirname, '..');
const CONFIG = join(REPO_ROOT, 'poststruct.config.js');

test('poststruct keeps dashes failing, docs in scope, and prose packs armed', async () => {
  const { default: config } = await import(pathToFileURL(CONFIG).href);

  assert.equal(config.checks['language/dash-class'], 'fail');
  assert.deepEqual(config.language.textDirs, ['docs']);
  assert.equal(config.maxWarnings, 0);
  assert.ok(config.packs.includes('node_modules/poststruct/packs/public/prose'));
  assert.ok(config.packs.includes('node_modules/poststruct/packs/public/voice-negative-echo'));
});
