'use strict'

// CLI handoff tests: the real `gistory-sync secrets open` binary against a
// local relay-shaped HTTP server. The ciphertext is built with the SAME client
// crypto the browser and library use, so this proves the CLI decrypts rather
// than testing a mock.

const test = require('node:test')
const assert = require('node:assert')
const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const root = path.resolve(__dirname, '..')
const cli = path.join(root, 'bin', 'gistory-sync.mjs')
const libPath = path.join(root, 'dist', 'lib', 'index.mjs')

function ensureLib() {
  if (fs.existsSync(libPath)) return
  const r = spawnSync('npm', ['run', 'build:lib'], { cwd: root, encoding: 'utf8', timeout: 300000 })
  assert.equal(r.status, 0, `npm run build:lib failed: ${r.stderr}`)
}

function runCli(args, env = {}) {
  return spawnSync('node', [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, ...env },
  })
}

// The local relay runs in THIS process, so spawnSync would block its event
// loop and the child could never reach it. Server-backed cases use async spawn.
function runCliAsync(args, env = {}) {
  return new Promise(resolve => {
    const child = spawn('node', [cli, ...args], {
      cwd: root,
      env: { ...process.env, ...env },
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), 30000)
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', error => {
      clearTimeout(timer)
      resolve({ status: null, signal: null, stdout, stderr, error })
    })
    child.on('close', (status, signal) => {
      clearTimeout(timer)
      resolve({ status, signal, stdout, stderr })
    })
  })
}

async function makeSecret(lib, password) {
  const id = lib.newSecretId()
  const urlKey = lib.newUrlKey()
  const fileKey = lib.newFileKey()
  const wrapKey = await lib.deriveWrapKey(urlKey, id, password)
  const wrappedKey = await lib.wrapFileKey(fileKey, wrapKey)
  const keyCheck = await lib.secretKeyCheck(fileKey)
  const ciphertext = await lib.sealSecret(
    {
      text: 'agent handoff payload',
      images: [
        {
          mime: 'image/png',
          name: '../hostile name.png',
          bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]),
        },
      ],
    },
    fileKey,
  )
  return { id, urlKey, wrappedKey, keyCheck, ciphertext, password }
}

async function closeServer(server) {
  await new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections?.()
  })
}

async function serveSecret(secret, state) {
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const base = `/api/secrets/${encodeURIComponent(secret.id)}`
      if (req.method === 'GET' && req.url === `${base}/key`) {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        res.end(JSON.stringify({
          wrappedKey: secret.wrappedKey,
          passwordRequired: Boolean(secret.password),
          version: 1,
          size: secret.ciphertext.byteLength,
          expiresAt: null,
          status: 'active',
        }))
        return
      }
      if (req.method === 'POST' && req.url === `${base}/claim`) {
        if (state.claimed) {
          res.writeHead(410, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'This secret has already been revealed' }))
          return
        }
        let body
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'Invalid JSON' }))
          return
        }
        if (body.keyCheck !== secret.keyCheck) {
          res.writeHead(403, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'The link key or password is wrong' }))
          return
        }
        state.claimed = true
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': String(secret.ciphertext.byteLength),
          'cache-control': 'no-store',
        })
        res.end(Buffer.from(secret.ciphertext))
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'not found' }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return { server, origin: `http://127.0.0.1:${port}` }
}

test('the CLI help path needs no built runtime', () => {
  const r = runCli(['--help'])
  assert.equal(r.status, 0)
  assert.match(r.stdout, /secrets open <url>/)
  assert.match(r.stdout, /Exit codes/)
})

test('--version prints the package version without a built runtime', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const r = runCli(['--version'])
  assert.equal(r.status, 0)
  assert.equal(r.stdout.trim(), pkg.version)
})

test('secrets open decrypts text and images, then exits 2 after the reveal', async () => {
  ensureLib()
  const lib = await import(pathToFileURL(libPath).href)
  const secret = await makeSecret(lib)
  const state = { claimed: false }
  const { server, origin } = await serveSecret(secret, state)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gistory-cli-'))
  try {
    const url = `${origin}/s/${secret.id}#k=${secret.urlKey}`
    const r = await runCliAsync(['secrets', 'open', url, '--json', '--output-dir', dir])
    assert.equal(r.status, 0, r.stderr)
    const out = JSON.parse(r.stdout)
    assert.equal(out.text, 'agent handoff payload')
    assert.equal(out.status, 'revealed')
    assert.equal(out.images.length, 1)
    assert.equal(out.images[0].mime, 'image/png')
    assert.ok(out.images[0].path.startsWith(dir))
    assert.ok(fs.existsSync(out.images[0].path))
    assert.deepEqual([...fs.readFileSync(out.images[0].path)], [137, 80, 78, 71, 1, 2, 3, 4])
    assert.ok(!out.images[0].name.includes('/'), 'image name is sanitized to a basename')

    const again = await runCliAsync(['secrets', 'open', url, '--json', '--output-dir', dir])
    assert.equal(again.status, 2)
  } finally {
    await closeServer(server)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a wrong password exits 3 without claiming the secret', async () => {
  ensureLib()
  const lib = await import(pathToFileURL(libPath).href)
  const secret = await makeSecret(lib, 'correct horse')
  const state = { claimed: false }
  const { server, origin } = await serveSecret(secret, state)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gistory-cli-'))
  try {
    const url = `${origin}/s/${secret.id}#k=${secret.urlKey}&p=1`
    const wrong = await runCliAsync(['secrets', 'open', url, '--password=wrong', '--json', '--output-dir', dir])
    assert.equal(wrong.status, 3)
    assert.equal(state.claimed, false)

    const right = await runCliAsync(['secrets', 'open', url, '--password', 'correct horse', '--json', '--output-dir', dir], {
      GISTORY_SECRET_PASSWORD: '',
    })
    assert.equal(right.status, 0, right.stderr)
    assert.equal(JSON.parse(right.stdout).text, 'agent handoff payload')
  } finally {
    await closeServer(server)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('an unreachable relay exits 4', () => {
  const r = runCli([
    'secrets',
    'open',
    'http://127.0.0.1:1/s/abcdefghijklmnop#k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    '--base-url',
    'http://127.0.0.1:1',
    '--json',
  ])
  assert.equal(r.status, 4)
})
