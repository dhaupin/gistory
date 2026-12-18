const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.resolve(__dirname, '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')

test('public trust surface, security policy, and npm landing crosslinks are present', () => {
  const policy = read('SECURITY.md')
  for (const phrase of [
    'Reporting a vulnerability',
    'Supported versions',
    'Safe harbor',
    'no bug bounty',
    'security/advisories/new',
  ]) {
    assert.ok(policy.includes(phrase), `SECURITY.md is missing ${JSON.stringify(phrase)}`)
  }

  const readme = read('README.md')
  for (const link of [
    'https://gistory.creadev.org',
    'https://docs.creadev.org/gistory',
    'https://www.npmjs.com/package/gistory-sync',
    'https://github.com/dhaupin/gistory',
    'https://creadev.org',
    'https://gistory.creadev.org/security/',
    'SECURITY.md',
    'DEPLOY.md',
    'AGENTS.md',
  ]) {
    assert.ok(readme.includes(link), `README.md is missing ${link}`)
  }
  assert.ok(readme.includes('await agent.init()'), 'README quick start must init the agent')
  assert.ok(readme.includes('await agent.handshake()'), 'README quick start must handshake')

  const deploy = read('DEPLOY.md')
  for (const link of ['README.md', 'AGENTS.md', 'SECURITY.md', 'https://gistory.creadev.org/security/']) {
    assert.ok(deploy.includes(link), `DEPLOY.md is missing ${link}`)
  }

  const agents = read('AGENTS.md')
  for (const link of ['README.md', 'DEPLOY.md', 'SECURITY.md', 'https://gistory.creadev.org/security/']) {
    assert.ok(agents.includes(link), `AGENTS.md is missing ${link}`)
  }

  const securityPage = read('src/components/SecurityPage.tsx')
  assert.ok(securityPage.includes('SECURITY.md'), 'security page must link the policy')
  assert.ok(securityPage.includes('/.well-known/security.txt'), 'security page must link security.txt')
  assert.ok(securityPage.includes('security/advisories/new'), 'security page must link private reporting')

  const docsLayout = read('docs/_layouts/default.html')
  assert.ok(docsLayout.includes('https://gistory.creadev.org/security/'), 'docs sidebar must link the trust center')
  assert.ok(docsLayout.includes('security/advisories/new'), 'docs sidebar must link private reporting')
  assert.ok(fs.existsSync(path.join(root, 'docs/security.md')), 'docs/security.md must exist')

  const txt = read('public/.well-known/security.txt')
  for (const field of ['Contact:', 'Expires:', 'Canonical:', 'Policy:']) {
    assert.ok(txt.includes(field), `security.txt is missing ${field}`)
  }
  assert.ok(txt.includes('https://gistory.creadev.org/.well-known/security.txt'), 'security.txt canonical is wrong')

  const pkg = JSON.parse(read('package.json'))
  assert.ok(pkg.files.includes('DEPLOY.md'), 'npm tarball must include DEPLOY.md')
  assert.ok(pkg.files.includes('SECURITY.md'), 'npm tarball must include SECURITY.md')
  assert.ok(pkg.scripts.prepublishOnly.includes('lint:packs'), 'prepublish gate must lint shipped packs')
})
