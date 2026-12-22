const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')

const root = join(__dirname, '..')
const read = (file) => readFileSync(join(root, file), 'utf8')

test('the shell declares the one-time-secret agent contract', () => {
  const html = read('index.html')
  assert.match(html, /<meta name="gistory-secret" content="aes-gcm;v1;one-time;needs-js" \/>/)
})

test('the reveal page exposes a stable text hook', () => {
  const page = read('src/components/SharePage.tsx')
  assert.match(page, /id="gistory-secret-value"/)
  assert.match(page, /data-gistory-secret=""/)
})

test('the docs name the URL grammar, the destructive reveal, and the no-curl rule', () => {
  const docs = read('docs/one-time-secrets.md')
  assert.match(docs, /## For agents/)
  assert.match(docs, /https:\/\/gistory\.example\/s\/<id>#k=<base64url-url-key>/)
  assert.match(docs, /Reveal is destructive/)
  assert.match(docs, /cannot be consumed with `curl`/)
})
