/**
 * Shared sync conformance vectors — `bun run sync:vectors`
 *
 * The JSON under tests/vectors/ is language-neutral: the browser client here
 * and the Python dialect in python/ must pass the same cases.
 * No relay, Cloudflare, or D1 is involved; relay cases use a fake fetch.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import {
  SyncAgent,
  SyncError,
  chainIdFromToken,
  decryptPayload,
  deriveKey,
  encryptPayload,
  nextWatermark,
  pairingTokenFromChain,
} from '../src/sync/agent'

const VECTOR_DIR = fileURLToPath(new URL('./vectors/', import.meta.url))
const REQUIRED_FAMILIES = ['token', 'crypto', 'payload', 'relay', 'unknown-fields', 'watermark'] as const
const SCHEMA = 'gistory-vector@1'
const PROTOCOL = 'gistory-sync@1'
const SOURCE_COMMIT = '1b6a454'

interface VectorCase {
  id: string
  kind: string
  input: Record<string, unknown>
  expect: Record<string, unknown>
  why?: string
}

interface VectorFile {
  schema: string
  family: string
  protocol: string
  source_commit: string
  cases: VectorCase[]
}

interface RelayResponse {
  status: number
  body?: unknown
  headers?: Record<string, string>
}

interface RecordedRequest {
  method: string
  path: string
  headers: Record<string, string>
  body: unknown
}

let passed = 0
const failures: string[] = []

function fail(id: string, message: string): void {
  failures.push(`${id}: ${message}`)
  console.error(`FAIL ${id}\n  ${message}`)
}

function check(id: string, condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

function deepEqual(actual: unknown, expected: unknown, path = '$'): void {
  if (Array.isArray(expected)) {
    check(path, Array.isArray(actual), `${path}: expected an array, got ${typeof actual}`)
    const actualArray = actual as unknown[]
    check(path, actualArray.length === expected.length, `${path}: expected ${expected.length} item(s), got ${actualArray.length}`)
    expected.forEach((item, i) => deepEqual(actualArray[i], item, `${path}[${i}]`))
    return
  }
  if (expected && typeof expected === 'object') {
    check(path, actual !== null && typeof actual === 'object', `${path}: expected an object`)
    const a = actual as Record<string, unknown>
    for (const [key, value] of Object.entries(expected as Record<string, unknown>)) {
      deepEqual(a[key], value, `${path}.${key}`)
    }
    return
  }
  check(path, Object.is(actual, expected), `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

function subset(actual: unknown, expected: unknown, path = '$'): void {
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    check(path, actual !== null && typeof actual === 'object', `${path}: expected an object`)
    for (const [key, value] of Object.entries(expected as Record<string, unknown>)) {
      subset((actual as Record<string, unknown>)[key], value, `${path}.${key}`)
    }
    return
  }
  if (Array.isArray(expected)) {
    check(path, Array.isArray(actual), `${path}: expected an array`)
    const actualArray = actual as unknown[]
    check(path, actualArray.length === expected.length, `${path}: expected ${expected.length} item(s), got ${actualArray.length}`)
    expected.forEach((item, i) => subset(actualArray[i], item, `${path}[${i}]`))
    return
  }
  check(path, Object.is(actual, expected), `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

function str(input: Record<string, unknown>, key: string): string {
  const value = input[key]
  check(key, typeof value === 'string', `input.${key} must be a string`)
  return value as string
}

function hexToBytes(value: string): Uint8Array {
  check('hex', /^[0-9a-f]*$/i.test(value) && value.length % 2 === 0, `invalid hex: ${value}`)
  const out = new Uint8Array(value.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16)
  return out
}

function bytesToHex(value: Uint8Array): string {
  return [...value].map(b => b.toString(16).padStart(2, '0')).join('')
}

function toBase64(value: ArrayBuffer | Uint8Array): string {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

async function deriveKeyHex(passphrase: string, chainId: string): Promise<string> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: new TextEncoder().encode(chainId), iterations: 100000, hash: 'SHA-256' },
    material,
    256,
  )
  return bytesToHex(new Uint8Array(bits))
}

async function runTokenCase(c: VectorCase): Promise<void> {
  if (c.kind === 'token-parse') {
    const actual = chainIdFromToken(str(c.input, 'token'))
    if (c.expect.error) {
      check(c.id, actual === null, 'expected the token to be refused')
      return
    }
    deepEqual(actual, c.expect)
    return
  }
  if (c.kind === 'token-emit') {
    const token = pairingTokenFromChain(str(c.input, 'chainId'), str(c.input, 'writeSecret'))
    deepEqual({ token }, c.expect)
    return
  }
  throw new Error(`unknown token kind: ${c.kind}`)
}

async function runCryptoCase(c: VectorCase): Promise<void> {
  const passphrase = str(c.input, 'passphrase')
  const chainId = str(c.input, 'chainId')
  if (c.kind === 'crypto-key') {
    deepEqual({ keyHex: await deriveKeyHex(passphrase, chainId) }, c.expect)
    return
  }
  const key = await deriveKey(passphrase, chainId)
  if (c.kind === 'crypto-aes') {
    const iv = hexToBytes(str(c.input, 'ivHex'))
    const plaintext = hexToBytes(str(c.input, 'plaintextHex'))
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(iv) }, key, new Uint8Array(plaintext))
    const payload = `${toBase64(iv)}.${toBase64(ciphertext)}`
    deepEqual({ payload }, { payload: c.expect.payload })
    const [vectorIv, vectorCiphertext] = str(c.expect, 'payload').split('.')
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(fromBase64(vectorIv)) },
      key,
      new Uint8Array(fromBase64(vectorCiphertext)),
    )
    deepEqual({ plaintextHex: bytesToHex(new Uint8Array(decrypted)) }, { plaintextHex: c.expect.plaintextHex })
    return
  }
  if (c.kind === 'crypto-error') {
    try {
      await decryptPayload(str(c.input, 'payload'), key)
    } catch {
      return
    }
    throw new Error('expected decryption to fail')
  }
  throw new Error(`unknown crypto kind: ${c.kind}`)
}

async function runPayloadCase(c: VectorCase): Promise<void> {
  const key = await deriveKey(str(c.input, 'passphrase'), str(c.input, 'chainId'))
  if (c.kind === 'payload-decrypt') {
    const actual = await decryptPayload(str(c.input, 'payload'), key)
    deepEqual(actual, c.expect.data)
    return
  }
  if (c.kind === 'payload-roundtrip') {
    const data = c.input.data
    const actual = await decryptPayload(await encryptPayload(data, key), key)
    deepEqual(actual, c.expect.data)
    return
  }
  if (c.kind === 'payload-error') {
    try {
      await decryptPayload(str(c.input, 'payload'), key)
    } catch {
      return
    }
    throw new Error('expected payload decoding to fail')
  }
  throw new Error(`unknown payload kind: ${c.kind}`)
}

function makeStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    get length() { return map.size },
    key: (i: number) => [...map.keys()][i] ?? null,
  }
}

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: makeStorage(),
})

let recorded: RecordedRequest[] = []

function installFetch(): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const text = await request.text()
    recorded.push({
      method: request.method,
      path: new URL(request.url).pathname,
      headers: Object.fromEntries(request.headers.entries()),
      body: text ? JSON.parse(text) : null,
    })
    const reply = currentReply
    return new Response(reply.body === undefined ? '' : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'content-type': 'application/json', ...(reply.headers || {}) },
    })
  }) as typeof fetch
}

let currentReply: RelayResponse = { status: 200 }

function newAgent(input: Record<string, unknown>): SyncAgent {
  return new SyncAgent({
    baseUrl: 'https://relay.vector.test',
    passphrase: str(input, 'passphrase'),
    chainId: str(input, 'chainId'),
    deviceName: str(input, 'deviceName'),
    writeSecret: typeof input.writeSecret === 'string' ? input.writeSecret : undefined,
  })
}

async function runRelayCase(c: VectorCase): Promise<void> {
  if (c.kind !== 'relay' && c.kind !== 'relay-error') throw new Error(`unknown relay kind: ${c.kind}`)
  const input = c.input
  const action = str(input, 'action')
  const response = input.response as RelayResponse
  currentReply = response
  recorded = []
  installFetch()
  const agent = newAgent(input)
  await agent.init()

  const call = async (): Promise<unknown> => {
    if (action === 'handshake') return agent.handshake()
    if (action === 'push') return { seq: await agent.push((input.data as object) || {}) }
    if (action === 'pull') return agent.pull()
    if (action === 'status') return agent.status()
    throw new Error(`unknown relay action: ${action}`)
  }

  if (c.kind === 'relay-error') {
    try {
      await call()
    } catch (err) {
      check(c.id, err instanceof SyncError, `expected SyncError, got ${String(err)}`)
      const syncErr = err as SyncError
      const expected = c.expect.error as { status?: number; retryAfterMs?: number }
      if (expected.status !== undefined) deepEqual({ status: syncErr.status }, { status: expected.status })
      if (expected.retryAfterMs !== undefined) deepEqual({ retryAfterMs: syncErr.retryAfterMs }, { retryAfterMs: expected.retryAfterMs })
      assertRequest(c, recorded, c.expect.request)
      return
    }
    throw new Error('expected the relay call to fail')
  }

  const actual = await call()
  assertRequest(c, recorded, c.expect.request)
  if (c.expect.result && typeof c.expect.result === 'object') {
    subset(actual, c.expect.result)
  }
}

function assertRequest(c: VectorCase, requests: RecordedRequest[], expected: unknown): void {
  if (!expected || typeof expected !== 'object') return
  const wanted = expected as Record<string, unknown>
  check(c.id, requests.length > 0, 'no request was sent')
  const req = requests[0]
  if (wanted.method !== undefined) deepEqual(req.method, wanted.method, '$.request.method')
  if (wanted.path !== undefined) deepEqual(req.path, wanted.path, '$.request.path')
  if (wanted.body !== undefined) subset(req.body, wanted.body, '$.request.body')
  if (wanted.header !== undefined) {
    const headers = wanted.header as Record<string, string | null>
    for (const [key, value] of Object.entries(headers)) {
      const actual = req.headers[key.toLowerCase()]
      if (value === null) check(c.id, actual === undefined, `$.request.header.${key}: expected no header`)
      else deepEqual(actual, value, `$.request.header.${key}`)
    }
  }
}

function runWatermarkCase(c: VectorCase): void {
  const blobs = (c.input.blobs as { seq: number }[]) || []
  const failedSeqs = (c.input.decrypt_failures as number[]) || []
  const step = nextWatermark({
    since: Number(c.input.since),
    serverSeq: Number(c.input.serverSeq),
    seqs: blobs.map(blob => blob.seq),
    failedSeqs,
    limit: Number(c.input.limit),
  })
  deepEqual({ next_since: step.since, done: step.done, failed: step.failed }, c.expect)
}

function runOne(c: VectorCase): Promise<void> {
  if (c.kind.startsWith('token-')) return runTokenCase(c)
  if (c.kind.startsWith('crypto-')) return runCryptoCase(c)
  if (c.kind.startsWith('payload-')) return runPayloadCase(c)
  if (c.kind === 'relay' || c.kind === 'relay-error') return runRelayCase(c)
  if (c.kind === 'watermark') {
    runWatermarkCase(c)
    return Promise.resolve()
  }
  throw new Error(`unknown vector kind: ${c.kind}`)
}

const files = readdirSync(VECTOR_DIR).filter(name => name.endsWith('.json')).sort()
const families = new Set<string>()
const ids = new Set<string>()
const cases: VectorCase[] = []

for (const name of files) {
  const path = join(VECTOR_DIR, name)
  let file: VectorFile
  try {
    file = JSON.parse(readFileSync(path, 'utf8')) as VectorFile
  } catch (err) {
    fail(name, `unreadable JSON: ${String(err)}`)
    continue
  }
  if (file.schema !== SCHEMA) fail(name, `expected schema ${SCHEMA}, got ${String(file.schema)}`)
  if (file.protocol !== PROTOCOL) fail(name, `expected protocol ${PROTOCOL}, got ${String(file.protocol)}`)
  if (file.source_commit !== SOURCE_COMMIT) fail(name, `expected source_commit ${SOURCE_COMMIT}, got ${String(file.source_commit)}`)
  if (typeof file.family !== 'string') fail(name, 'family must be a string')
  else families.add(file.family)
  if (!Array.isArray(file.cases) || file.cases.length === 0) {
    fail(name, 'cases must be a non-empty array')
    continue
  }
  for (const c of file.cases) {
    if (typeof c.id !== 'string' || !c.id) fail(name, 'case id must be a non-empty string')
    else if (ids.has(c.id)) fail(c.id, 'duplicate case id')
    else ids.add(c.id)
    if (typeof c.kind !== 'string') fail(c.id || name, 'kind must be a string')
    if (!c.input || typeof c.input !== 'object') fail(c.id || name, 'input must be an object')
    if (!c.expect || typeof c.expect !== 'object') fail(c.id || name, 'expect must be an object')
    cases.push(c)
  }
}

for (const family of REQUIRED_FAMILIES) {
  if (!families.has(family)) fail('vectors', `missing required family: ${family}`)
}

for (const c of cases) {
  if (!c.id || !c.kind || !c.input || !c.expect) continue
  try {
    await runOne(c)
    passed++
    console.log(`PASS ${c.id}`)
  } catch (err) {
    fail(c.id, err instanceof Error ? err.message : String(err))
  }
}

console.log(`\nsync:vectors: ${passed} pass, ${failures.length} fail, ${cases.length} case(s)`)
if (failures.length > 0) process.exit(1)
