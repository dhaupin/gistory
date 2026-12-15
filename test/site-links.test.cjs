// The public-link guard: the website and docs surfaces advertise each other,
// and the root README names the product home and the workshop. These are
// content links, so a source-level assertion is the honest gate.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const DOCS = 'https://docs.creadev.org/gistory'
const WEBSITE = 'https://gistory.creadev.org'
const WORKSHOP = 'https://creadev.org'

test('the website footer links the docs', () => {
  assert.match(read('src/components/Footer.tsx'), new RegExp(DOCS.replace(/[.]/g, '\\.')))
})

test('the website nav links the docs as an external target', () => {
  const nav = read('src/components/SiteNav.tsx')
  assert.match(nav, new RegExp(`label: 'Docs', href: '${DOCS.replace(/[.]/g, '\\.')}'`))
  assert.match(nav, /external: true/)
})

test('the docs menu links the npm package', () => {
  assert.match(read('docs/_layouts/default.html'), /https:\/\/www\.npmjs\.com\/package\/gistory-sync/)
})

test('the root README names the website and Creadev.org', () => {
  const readme = read('README.md')
  assert.match(readme, new RegExp(WEBSITE.replace(/[.]/g, '\\.')))
  assert.match(readme, new RegExp(WORKSHOP.replace(/[.]/g, '\\.')))
})
