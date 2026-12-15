#!/usr/bin/env node
// gistory-sync — CLI/agent handoff for one-time secrets.
//
// `gistory-sync secrets open <url>` does the same client-side work as the
// reveal page: fetch the wrapped key, derive the URL/password key, claim the
// ciphertext, and decrypt locally. The relay never receives the URL key or the
// password, and plain `curl` still gets only ciphertext.
//
// The runtime lives in dist/lib/index.mjs so the CLI and the browser share one
// crypto/container implementation. Build it with `npm run build:lib`.

import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { webcrypto } from 'node:crypto'
import { createInterface } from 'node:readline'

if (!globalThis.crypto) globalThis.crypto = webcrypto
if (typeof globalThis.btoa === 'undefined') {
  globalThis.btoa = value => Buffer.from(value, 'binary').toString('base64')
  globalThis.atob = value => Buffer.from(value, 'base64').toString('binary')
}

const EXIT_GONE = 2
const EXIT_PASSWORD = 3
const EXIT_ERROR = 4

const MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
}

function usage() {
  return `gistory-sync — one-time secret handoff

Usage:
  gistory-sync secrets open <url> [options]

Options:
  --password[=<value>]   Password for the secret (prompts when omitted)
  --output-dir <dir>     Where image files are written (default: .)
  --json                 Print a machine-readable result envelope
  --base-url <url>       Relay origin override (default: the secret link origin)
  --version, -v          Print the package version
  --help, -h             Show this help

Environment:
  GISTORY_SECRET_PASSWORD   Password fallback when --password is omitted

Exit codes:
  0 success
  2 already revealed, expired, or revoked
  3 wrong or missing password
  4 network or server error
`
}

function fail(message, code = EXIT_ERROR) {
  process.stderr.write(`gistory-sync: ${message}\n`)
  process.exitCode = code
}

function parseArgs(argv) {
  const args = argv.slice(2)
  if (args.includes('--help') || args.includes('-h') || args.length === 0) {
    return { help: true }
  }
  if (args[0] !== 'secrets' || args[1] !== 'open') {
    return { error: 'Only "secrets open" is supported' }
  }
  const out = {
    url: '',
    password: '',
    passwordProvided: false,
    passwordInArgv: false,
    outputDir: '.',
    json: false,
    baseUrl: '',
  }
  const rest = args.slice(2)
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (arg === '--json') {
      out.json = true
      continue
    }
    if (arg === '--password') {
      out.passwordProvided = true
      const next = rest[i + 1]
      if (next && !next.startsWith('-')) {
        out.password = next
        out.passwordInArgv = true
        i++
      }
      continue
    }
    if (arg.startsWith('--password=')) {
      out.passwordProvided = true
      out.password = arg.slice('--password='.length)
      out.passwordInArgv = Boolean(out.password)
      continue
    }
    if (arg === '--output-dir' || arg === '--base-url') {
      const value = rest[++i]
      if (!value) return { error: `${arg} needs a value` }
      if (arg === '--output-dir') out.outputDir = value
      else out.baseUrl = value
      continue
    }
    if (arg.startsWith('--output-dir=')) {
      out.outputDir = arg.slice('--output-dir='.length)
      continue
    }
    if (arg.startsWith('--base-url=')) {
      out.baseUrl = arg.slice('--base-url='.length)
      continue
    }
    if (arg.startsWith('-')) return { error: `Unknown option ${arg}` }
    if (out.url) return { error: 'Only one secret URL is accepted' }
    out.url = arg
  }
  if (!out.url) return { error: 'Missing secret URL' }
  return out
}

function promptHidden(question) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stderr })
      rl.question(question, answer => {
        rl.close()
        resolve(answer)
      })
      return
    }
    process.stderr.write(question)
    const stdin = process.stdin
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let value = ''
    const cleanup = () => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.removeListener('data', onData)
    }
    const onData = chunk => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          cleanup()
          process.stderr.write('\n')
          resolve(value)
          return
        }
        if (char === '\u0003') {
          cleanup()
          process.stderr.write('\n')
          reject(new Error('cancelled'))
          return
        }
        if (char === '\u007f' || char === '\b') {
          value = value.slice(0, -1)
          continue
        }
        if (char >= ' ') value += char
      }
    }
    stdin.on('data', onData)
  })
}

function safeImageName(name, mime, index) {
  const fallback = `image-${index + 1}${MIME_EXT[mime] || '.bin'}`
  const raw = basename(String(name || '').replace(/\\/g, '/'))
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '')
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback
  return extname(cleaned) ? cleaned : `${cleaned}${MIME_EXT[mime] || '.bin'}`
}

function exitForError(error) {
  if (error && typeof error === 'object' && 'status' in error) {
    const status = Number(error.status)
    if (status === 410) return EXIT_GONE
    if (status === 401 || status === 403) return EXIT_PASSWORD
  }
  return EXIT_ERROR
}

async function openSecret(options) {
  const { parseSecretUrl, revealSecret, setSecretsApiBase } = await import('../dist/lib/index.mjs')

  let parts
  try {
    parts = parseSecretUrl(options.url)
  } catch (error) {
    fail(error instanceof Error ? error.message : 'Invalid secret link', EXIT_ERROR)
    return
  }

  let password = options.password
  if (!options.passwordProvided) password = process.env.GISTORY_SECRET_PASSWORD || ''
  if (parts.passwordRequired && !password) {
    password = await promptHidden('Secret password: ')
  }
  if (options.passwordInArgv) {
    process.stderr.write('gistory-sync: warning: a password in argv can land in shell history\n')
  }

  const origin = options.baseUrl || new URL(options.url).origin
  setSecretsApiBase(origin)

  let revealed
  try {
    revealed = await revealSecret({
      id: parts.id,
      urlKey: parts.urlKey,
      password: password || undefined,
    })
  } catch (error) {
    fail(error instanceof Error ? error.message : 'Could not reveal the secret', exitForError(error))
    return
  }

  await mkdir(options.outputDir, { recursive: true })
  const images = []
  for (let i = 0; i < revealed.payload.images.length; i++) {
    const image = revealed.payload.images[i]
    let name = safeImageName(image.name, image.mime, i)
    let target = join(options.outputDir, name)
    if (existsSync(target)) {
      const ext = extname(name)
      name = `${basename(name, ext)}-${i + 1}${ext}`
      target = join(options.outputDir, name)
    }
    await writeFile(target, Buffer.from(image.bytes))
    images.push({ name, mime: image.mime, bytes: image.bytes.byteLength, path: target })
  }

  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({
        text: revealed.payload.text,
        images,
        claimId: revealed.claimId,
        status: 'revealed',
      }, null, 2)}\n`,
    )
    return
  }

  if (revealed.payload.text) process.stdout.write(`${revealed.payload.text}\n`)
  for (const image of images) process.stderr.write(`wrote ${image.path}\n`)
}

function packageVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  } catch {
    return '0.0.0'
  }
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--version') || argv.includes('-v')) {
    process.stdout.write(`${packageVersion()}\n`)
    return
  }
  const parsed = parseArgs(process.argv)
  if (parsed.help) {
    process.stdout.write(usage())
    return
  }
  if (parsed.error) {
    fail(parsed.error, EXIT_ERROR)
    process.stderr.write(usage())
    return
  }
  await openSecret(parsed)
}

main().catch(error => {
  fail(error instanceof Error ? error.message : String(error), EXIT_ERROR)
})
