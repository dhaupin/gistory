// The public-link guard: the website and docs surfaces advertise each other,
// both READMEs name every public surface and registry, and the docs menu and
// footer carry both package links. These are content links, so a source-level
// assertion is the honest gate.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const DOCS = 'https://docs.creadev.org/gistory'
const WEBSITE = 'https://gistory.creadev.org'
const WORKSHOP = 'https://creadev.org'
const NPM = 'https://www.npmjs.com/package/gistory-sync'
const PYPI = 'https://pypi.org/project/gistory-sync/'

test('the website footer links the docs', () => {
  assert.match(read('src/components/Footer.tsx'), new RegExp(DOCS.replace(/[.]/g, '\\.')))
})

test('the website footer links both package registries', () => {
  const footer = read('src/components/Footer.tsx')
  assert.match(footer, new RegExp(NPM.replace(/[.]/g, '\\.')))
  assert.match(footer, new RegExp(PYPI.replace(/[.]/g, '\\.')))
})

test('the website nav links the docs as an external target', () => {
  const nav = read('src/components/SiteNav.tsx')
  assert.match(nav, new RegExp(`label: 'Docs', href: '${DOCS.replace(/[.]/g, '\\.')}'`))
  assert.match(nav, /external: true/)
})

test('the docs menu and footer link both package registries', () => {
  const layout = read('docs/_layouts/default.html')
  assert.match(layout, new RegExp(NPM.replace(/[.]/g, '\\.')))
  assert.match(layout, new RegExp(PYPI.replace(/[.]/g, '\\.')))
})

for (const rel of ['README.md', 'python/README.md']) {
  test(`${rel} names the website, docs, npm, PyPI, and Creadev.org`, () => {
    const readme = read(rel)
    for (const url of [WEBSITE, DOCS, NPM, PYPI, WORKSHOP]) {
      assert.match(readme, new RegExp(url.replace(/[.]/g, '\\.')), `${rel} is missing ${url}`)
    }
  })
}
