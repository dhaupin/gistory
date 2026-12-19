/**
 * Secrets smoke test — `bun run secrets:smoke`
 *
 * Real client crypto, real Pages Functions, real SQLite. No network, no
 * Cloudflare account, no R2 account (the fake bucket is in-memory; the D1
 * fallback is exercised separately).
 */

import { Database } from 'bun:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import {
  SecretsError,
  changeSecretPassword,
  createSecret,
  decodeSecretContainer,
  deleteSecretRecord,
  deriveWrapKey,
  encodeSecretContainer,
  fetchQuota,
  fetchSecretKey,
  fetchSecretStatus,
  linkLegacySecrets,
  newClaimId,
  newFileKey,
  newSecretId,
  newUrlKey,
  openSecret,
  parseSecretUrl,
  revealSecret,
  revokeSecret,
  sealSecret,
  secretKeyCheck,
  sessionChain,
  upgradeEntitlement,
  unwrapFileKey,
  wrapFileKey,
  type SecretPayload,
} from '../src/lib/secrets'
import { newWriteSecret } from '../src/sync/agent'
import { emptyDeleted, mergePayload, syncFingerprint, type SyncData, type SyncPayload } from '../src/sync/merge'
import { emptyView } from '../src/sync/view-state'
import {
  emptySecretRegistry,
  mergeSecretRegistrySnapshot,
  secretRegistryFingerprint,
  type SecretRecord,
} from '../src/lib/secrets-registry'
import { hashWriteSecret, readBytes } from '../functions/_shared/sync'
import { POLICIES } from '../functions/_shared/guards'
import { MAX_ACTIVE_ENTITLEMENTS, SECRET_LEASE_MS, issueEntitlement, readEntitlement } from '../functions/_shared/secrets'
import { getPlanGrant, grantManualPlan } from '../srv/billing/store'
import { onRequestPost as createPost } from '../functions/api/secrets/index'
import { onRequestPost as enrollPost } from '../functions/api/secrets/enroll'
import { onRequestPost as sessionPost } from '../functions/api/secrets/session'
import { onRequestGet as quotaGet } from '../functions/api/secrets/quota'
import { onRequestPost as statusPost } from '../functions/api/secrets/status'
import { onRequestGet as keyGet } from '../functions/api/secrets/[id]/key'
import { onRequestPost as claimPost } from '../functions/api/secrets/[id]/claim'
import { onRequestPost as passwordPost } from '../functions/api/secrets/[id]/password'
import { onRequestPost as revokePost } from '../functions/api/secrets/[id]/revoke'
import { onRequestPost as sweepPost } from '../functions/api/secrets/sweep'
import { onRequestPost as upgradePost } from '../functions/api/secrets/upgrade'
import { onRequestPost as linkPost } from '../functions/api/secrets/link'
import { onRequestDelete as deleteHandler } from '../functions/api/secrets/[id]'

// --- tiny harness ------------------------------------------------------------

let passed = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++
    console.log(`  \x1b[32m✓\x1b[0m ${name}`)
  } else {
    failures.push(detail ? `${name} — ${detail}` : name)
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function section(title: string) {
  console.log(`\n\x1b[1m${title}\x1b[0m`)
}

async function expectStatus(promise: Promise<unknown>, status: number): Promise<SecretsError | null> {
  try {
    await promise
    return null
  } catch (err) {
    if (err instanceof SecretsError && err.status === status) return err
    return null
  }
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<SecretsError | null> {
  try {
    await promise
    return null
  } catch (err) {
    if (err instanceof SecretsError && err.code === code) return err
    return null
  }
}

/**
 * Direct entitlement fixture. The production enrollment path is passkey-only;
 * downstream quota/status/ownership tests need a token without a browser
 * authenticator, so they mint the same row the exchange would mint.
 */
async function testEnroll(input: { deviceId: string; proCode?: string }) {
  if (input.proCode && input.proCode !== 'SMOKE-PRO') {
    throw new SecretsError('invalid_pro_code', 'Invalid pro code', 403)
  }
  const tier: 'free' | 'pro' = input.proCode ? 'pro' : 'free'
  const issued = await issueEntitlement(db, `device:${input.deviceId}`, tier)
  return {
    token: issued.token,
    subject: issued.entitlement.subject,
    tier: issued.entitlement.tier,
    expiresAt: issued.entitlement.expiresAt,
    limits: issued.entitlement.limits,
  }
}

// --- real SQLite, built from the real migrations ----------------------------

const sqlite = new Database(':memory:')
const migrationsDir = new URL('../migrations/', import.meta.url)
for (const file of readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort()) {
  sqlite.exec(readFileSync(new URL(file, migrationsDir), 'utf8'))
}

const db = {
  prepare(query: string) {
    let bound: unknown[] = []
    const stmt = {
      bind(...values: unknown[]) {
        bound = values
        return stmt
      },
      async first<T>() {
        return (sqlite.query(query).get(...(bound as any[])) ?? null) as T | null
      },
      async all<T>() {
        return { results: sqlite.query(query).all(...(bound as any[])) as T[] }
      },
      async run() {
        const result = sqlite.query(query).run(...(bound as any[]))
        return { success: true, meta: { changes: Number(result.changes) } }
      },
    }
    return stmt
  },
  // Exercise the route's atomic-batch path against the real statements.
  async batch(statements: Array<{ run(): Promise<{ success: boolean; changes?: number }> }>) {
    return Promise.all(statements.map(statement => statement.run()))
  },
}

const env: Record<string, unknown> = { GISTRY_DB: db }

// --- route the client's fetch() at the real handlers ------------------------

function routeFor(method: string, pathname: string): { handler: any; params: Record<string, string> } | null {
  const parts = pathname.split('/').filter(Boolean)
  if (parts[0] !== 'api' || parts[1] !== 'secrets') return null

  if (parts.length === 2) {
    if (method === 'POST') return { handler: createPost, params: {} }
    return null
  }

  if (parts.length === 3) {
    const id = parts[2]
    if (method === 'DELETE' && !['enroll', 'session', 'quota', 'status'].includes(id)) {
      return { handler: deleteHandler, params: { id } }
    }
    if (id === 'enroll' && method === 'POST') return { handler: enrollPost, params: {} }
    if (id === 'session' && method === 'POST') return { handler: sessionPost, params: {} }
    if (id === 'quota' && method === 'GET') return { handler: quotaGet, params: {} }
    if (id === 'status' && method === 'POST') return { handler: statusPost, params: {} }
    if (id === 'sweep' && method === 'POST') return { handler: sweepPost, params: {} }
    if (id === 'upgrade' && method === 'POST') return { handler: upgradePost, params: {} }
    if (id === 'link' && method === 'POST') return { handler: linkPost, params: {} }
    return null
  }

  if (parts.length === 4) {
    const id = parts[2]
    const action = parts[3]
    if (action === 'key' && method === 'GET') return { handler: keyGet, params: { id } }
    if (action === 'claim' && method === 'POST') return { handler: claimPost, params: { id } }
    if (action === 'password' && method === 'POST') return { handler: passwordPost, params: { id } }
    if (action === 'revoke' && method === 'POST') return { handler: revokePost, params: { id } }
  }

  return null
}

;(globalThis as any).fetch = async (input: any, init?: any) => {
  const request =
    input instanceof Request
      ? input
      : new Request(new URL(String(input), 'https://local.test'), init)
  const url = new URL(request.url)
  const route = routeFor(request.method, url.pathname)
  if (!route) return new Response('not found', { status: 404 })
  return route.handler({ request, env, params: route.params })
}

const payload: SecretPayload = {
  text: 'hello one-time world',
  images: [
    { mime: 'image/png', name: 'one.png', bytes: new Uint8Array([1, 2, 3, 4]) },
    { mime: 'image/jpeg', name: 'two.jpg', bytes: new Uint8Array([9, 8, 7]) },
  ],
}

async function claimRaw(id: string, keyCheck: string, claimId: string): Promise<Response> {
  return fetch(`https://local.test/api/secrets/${id}/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keyCheck, claimId }),
  })
}

async function makeSecret(token: string, overrides: Record<string, unknown> = {}) {
  return createSecret({
    token,
    payload,
    origin: 'https://local.test',
    ...overrides,
  })
}

async function replayCreate(
  token: string,
  created: Awaited<ReturnType<typeof makeSecret>>,
  overrides: { wrappedKey?: string } = {},
) {
  const ciphertext = await sealSecret(payload, created.fileKey)
  return fetch('https://local.test/api/secrets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/octet-stream',
      'X-Gistry-Secret-Id': created.id,
      'X-Gistry-Key-Check': created.keyCheck,
      'X-Gistry-Wrapped-Key': overrides.wrappedKey || created.wrappedKey,
      'X-Gistry-Expires-At': '0',
      'X-Gistry-Password': '0',
    },
    body: new Blob([
      ciphertext.buffer.slice(
        ciphertext.byteOffset,
        ciphertext.byteOffset + ciphertext.byteLength,
      ) as ArrayBuffer,
    ]),
  })
}

// --- tests -------------------------------------------------------------------

section('Bounded raw body reader')
{
  const encoder = new TextEncoder()
  const makeRequest = (text: string, headers: Record<string, string> = {}) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(text.slice(0, 3)))
        controller.enqueue(encoder.encode(text.slice(3)))
        controller.close()
      },
    })
    return new Request('https://local.test/body', {
      method: 'POST',
      headers,
      body: stream,
      // @ts-expect-error — duplex is required by undici for a stream body
      duplex: 'half',
    })
  }

  const exact = await readBytes(makeRequest('abcdef'), 6)
  check('readBytes returns a body at the cap', exact?.byteLength === 6)
  const tooLarge = await readBytes(makeRequest('abcdef'), 5)
  check('readBytes cancels a chunked body over the cap', tooLarge === null)
  const declared = await readBytes(makeRequest('abcdef', { 'content-length': '6' }), 5)
  check('readBytes refuses a declared body over the cap', declared === null)
}

section('GSEC1 container')
{
  const encoded = encodeSecretContainer(payload)
  const decoded = decodeSecretContainer(encoded)
  check('text survives', decoded.text === payload.text)
  check('both images survive', decoded.images.length === 2)
  check('image bytes survive', decoded.images[0].bytes.length === 4 && decoded.images[0].bytes[3] === 4)
  check('image name survives', decoded.images[1].name === 'two.jpg')

  const corrupt = encoded.slice()
  corrupt[0] = 0
  let threw = false
  try {
    decodeSecretContainer(corrupt)
  } catch (err) {
    threw = err instanceof SecretsError && err.code === 'bad_container'
  }
  check('bad magic is refused', threw)
}

section('File-key wrap and payload seal')
{
  const id = newSecretId()
  const urlKey = newUrlKey()
  const fileKey = newFileKey()
  const wrapKey = await deriveWrapKey(urlKey, id)
  const wrapped = await wrapFileKey(fileKey, wrapKey)
  const unwrapped = await unwrapFileKey(wrapped, wrapKey)
  check('wrap round-trips', unwrapped.length === 32 && unwrapped.every((b, i) => b === fileKey[i]))

  const wrongWrap = await deriveWrapKey(newUrlKey(), id)
  const wrong = await expectCode(unwrapFileKey(wrapped, wrongWrap), 'wrong_password')
  check('wrong URL key cannot unwrap', wrong !== null)

  const passwordWrap = await deriveWrapKey(urlKey, id, 'correct horse')
  const passwordWrapped = await wrapFileKey(fileKey, passwordWrap)
  const passwordUnwrapped = await unwrapFileKey(passwordWrapped, passwordWrap)
  check('password wrap round-trips', passwordUnwrapped.length === 32)

  const ciphertext = await sealSecret(payload, fileKey)
  const opened = await openSecret(ciphertext, fileKey)
  check('seal round-trips', opened.text === payload.text && opened.images.length === 2)
  check('key check is a SHA-256 hex', /^[0-9a-f]{64}$/.test(await secretKeyCheck(fileKey)))
}

section('Entitlement token cap')
{
  const subject = 'device:cap-smoke'
  const now = Date.now()
  const tokens: string[] = []
  for (let i = 0; i < MAX_ACTIVE_ENTITLEMENTS + 1; i++) {
    tokens.push((await issueEntitlement(db, subject, 'free', now + i * 1000)).token)
  }
  const count = sqlite
    .query('SELECT COUNT(*) AS n FROM secret_entitlements WHERE subject = ?')
    .get(subject) as { n: number }
  check('active entitlement tokens are capped', count.n === MAX_ACTIVE_ENTITLEMENTS)
  const oldest = await readEntitlement(
    db,
    new Request('https://local.test', { headers: { authorization: `Bearer ${tokens[0]}` } }),
    now + 100_000,
  )
  check('the oldest token is pruned', oldest === null)
  const newest = await readEntitlement(
    db,
    new Request('https://local.test', {
      headers: { authorization: `Bearer ${tokens[tokens.length - 1]}` },
    }),
    now + 100_000,
  )
  check('the newest token still works', newest?.subject === subject)

  const tieSubject = 'device:cap-tie'
  let tiedToken = ''
  for (let i = 0; i < MAX_ACTIVE_ENTITLEMENTS + 1; i++) {
    tiedToken = (await issueEntitlement(db, tieSubject, 'free', now)).token
  }
  const tied = await readEntitlement(
    db,
    new Request('https://local.test', { headers: { authorization: `Bearer ${tiedToken}` } }),
    now + 100_000,
  )
  check('a same-millisecond token is never pruned on issue', tied?.subject === tieSubject)
}

section('Enrollment, create, reveal')
const ent = await testEnroll({ deviceId: 'device-smoke-1' })
{
  check('free enrollment returns a token', ent.token.length >= 20)
  check('free enrollment is free', ent.tier === 'free')
  check('free limits match the table', ent.limits.activeSecrets === 25)

  const big: SecretPayload = { text: 'x'.repeat(1_100_000), images: [] }
  const refused = await expectStatus(
    createSecret({ token: ent.token, payload: big, origin: 'https://local.test' }),
    413,
  )
  check('oversized D1 fallback is refused', refused !== null)

  // Lose the first create response after the relay has stored it, then prove
  // the client retries the same id and recovers the metadata.
  {
    const originalFetch = globalThis.fetch
    let swallowed = false
    ;(globalThis as any).fetch = async (input: any, init?: any) => {
      const request =
        input instanceof Request
          ? input
          : new Request(new URL(String(input), 'https://local.test'), init)
      if (!swallowed && request.method === 'POST' && new URL(request.url).pathname === '/api/secrets') {
        swallowed = true
        const response = await originalFetch(input, init)
        await response.clone().arrayBuffer()
        throw new TypeError('fetch failed')
      }
      return originalFetch(input, init)
    }
    try {
      const recovered = await makeSecret(ent.token)
      check('a lost create response is retried with the same id', swallowed)
      check(
        'the retried secret is active',
        (await fetchSecretKey(recovered.id)).status === 'active',
      )
    } finally {
      ;(globalThis as any).fetch = originalFetch
    }
  }

  const created = await makeSecret(ent.token)
  check('create returns a client id', /^[A-Za-z0-9_-]{16,64}$/.test(created.id))
  check('URL uses /s/<id>', created.url.includes(`/s/${created.id}`))
  check('URL keeps the key in the fragment', created.url.includes('#k='))
  const parts = parseSecretUrl(created.url)
  check('parseSecretUrl reads the id', parts.id === created.id)
  check('parseSecretUrl reads the key', parts.urlKey.length === 43)

  const key = await fetchSecretKey(created.id)
  check('key metadata has no payload', key.status === 'active' && !key.passwordRequired)
  check('key metadata has a version', key.version === 1)

  const replay = await replayCreate(ent.token, created)
  const replayBody = (await replay.json()) as { id?: string }
  check('a replayed create returns the same id', replay.status === 200 && replayBody.id === created.id)
  const otherCreator = await testEnroll({ deviceId: 'device-smoke-replay-other' })
  const foreignReplay = await replayCreate(otherCreator.token, created)
  check('a different creator cannot replay an id', foreignReplay.status === 409)
  const differentWrap = await wrapFileKey(
    created.fileKey,
    await deriveWrapKey('a'.repeat(43), created.id, 'different password'),
  )
  const wrongWrapReplay = await replayCreate(ent.token, created, { wrappedKey: differentWrap })
  check('a different wrapped key is not treated as a replay', wrongWrapReplay.status === 409)

  const revealed = await revealSecret({ id: created.id, urlKey: parts.urlKey })
  check('reveal returns the text', revealed.payload.text === payload.text)
  check('reveal returns both images', revealed.payload.images.length === 2)

  const second = await expectStatus(revealSecret({ id: created.id, urlKey: parts.urlKey }), 410)
  const claimedReplay = await replayCreate(ent.token, created)
  check('a claimed secret is not resurrected by replay', claimedReplay.status === 409)
  check('second reveal is gone', second !== null)

  const retry = await claimRaw(created.id, created.keyCheck, revealed.claimId)
  check('same-claim retry inside the lease is idempotent', retry.status === 200)
  check('claim response is not cacheable', retry.headers.get('cache-control') === 'no-store')
  const retryBytes = new Uint8Array(await retry.arrayBuffer())
  const retryPayload = await openSecret(retryBytes, created.fileKey)
  check('idempotent retry returns the same plaintext', retryPayload.text === payload.text)
}

section('Replay bypasses quota and refuses expired rows')
{
  const replayEnt = await testEnroll({ deviceId: 'device-smoke-replay-quota' })
  const active = await makeSecret(replayEnt.token)
  const expiring = await makeSecret(replayEnt.token, { expiresAt: Date.now() + 120_000 })
  sqlite
    .query('UPDATE secrets SET expires_at = ? WHERE id = ?')
    .run(Date.now() - 1, expiring.id)
  sqlite
    .query('INSERT INTO secret_usage (subject, bytes, created_at) VALUES (?, ?, ?)')
    .run(replayEnt.subject, replayEnt.limits.bytesPerDay + 1, Date.now())

  const activeReplay = await replayCreate(replayEnt.token, active)
  check('replay works after the daily byte budget is spent', activeReplay.status === 200)
  const expiredReplay = await replayCreate(replayEnt.token, expiring)
  check('replay refuses an expired active row', expiredReplay.status === 409)
}

section('Wrong key does not burn')
{
  const created = await makeSecret(ent.token)
  const keyFrom = (ip: string) =>
    fetch(`https://local.test/api/secrets/${created.id}/key`, {
      headers: { 'cf-connecting-ip': ip },
    })
  let lastKey = 0
  for (let i = 0; i < POLICIES.secretKey.limit; i++) lastKey = (await keyFrom('198.51.100.20')).status
  check('the key route admits its full per-IP budget', lastKey === 200, String(lastKey))
  const exhausted = await keyFrom('198.51.100.20')
  check('the key route throttles one IP', exhausted.status === 429, String(exhausted.status))
  const otherIp = await keyFrom('198.51.100.21')
  check('another IP can still read a public secret id', otherIp.status === 200, String(otherIp.status))
  const wrong = await claimRaw(created.id, '0'.repeat(64), newClaimId())
  check('wrong key check is refused', wrong.status === 403)
  const wrongLink = await expectCode(
    revealSecret({ id: created.id, urlKey: 'a'.repeat(43) }),
    'wrong_key',
  )
  check('wrong URL key cannot unwrap', wrongLink !== null)
  const status = await fetchSecretStatus(ent.token, [created.id])
  check('wrong key leaves the secret active', status[0]?.status === 'active')
  const parts = parseSecretUrl(created.url)
  const revealed = await revealSecret({ id: created.id, urlKey: parts.urlKey })
  check('right key still reveals', revealed.payload.text === payload.text)
}

section('Password wrap and password change')
{
  const created = await makeSecret(ent.token, { password: 'old password' })
  const parts = parseSecretUrl(created.url)
  check('password flag rides the URL', parts.passwordRequired)

  const noPassword = await expectCode(
    revealSecret({ id: created.id, urlKey: parts.urlKey }),
    'password_required',
  )
  check('missing password is refused', noPassword !== null)

  const wrongPassword = await expectCode(
    revealSecret({ id: created.id, urlKey: parts.urlKey, password: 'wrong' }),
    'wrong_password',
  )
  check('wrong password cannot unwrap', wrongPassword !== null)

  const passwordStatus = await fetchSecretStatus(ent.token, [created.id])
  check('status carries the password flag', passwordStatus[0]?.passwordRequired === true)

  const changedVersion = await changeSecretPassword({
    token: ent.token,
    id: created.id,
    urlKey: parts.urlKey,
    fileKey: created.fileKey,
    password: 'new password',
    version: created.version,
  })
  check('password change bumps the version', changedVersion === 2)

  const oldPassword = await expectCode(
    revealSecret({ id: created.id, urlKey: parts.urlKey, password: 'old password' }),
    'wrong_password',
  )
  check('old password stops working', oldPassword !== null)

  const revealed = await revealSecret({
    id: created.id,
    urlKey: parts.urlKey,
    password: 'new password',
  })
  check('new password reveals', revealed.payload.text === payload.text)
}

section('Password version conflict')
{
  const created = await makeSecret(ent.token, { password: 'first' })
  const parts = parseSecretUrl(created.url)
  const first = await changeSecretPassword({
    token: ent.token,
    id: created.id,
    urlKey: parts.urlKey,
    fileKey: created.fileKey,
    password: 'second',
    version: created.version,
  })
  check('first change wins', first === 2)
  const stale = await expectStatus(
    changeSecretPassword({
      token: ent.token,
      id: created.id,
      urlKey: parts.urlKey,
      fileKey: created.fileKey,
      password: 'third',
      version: created.version,
    }),
    409,
  )
  check('stale version is refused', stale !== null)
}

section('Creator status and cross-subject isolation')
{
  const created = await makeSecret(ent.token)
  const before = await fetchSecretStatus(ent.token, [created.id])
  check('creator sees active', before[0]?.status === 'active')
  check('creator sees version 1', before[0]?.version === 1)

  const other = await testEnroll({ deviceId: 'device-smoke-other' })
  const invisible = await fetchSecretStatus(other.token, [created.id])
  check('another subject cannot list it', invisible.length === 0)
  const otherRevoke = await expectStatus(revokeSecret(other.token, created.id), 403)
  check('another subject cannot revoke it', otherRevoke !== null)

  const parts = parseSecretUrl(created.url)
  await revealSecret({ id: created.id, urlKey: parts.urlKey })
  const after = await fetchSecretStatus(ent.token, [created.id])
  check('creator sees claimed', after[0]?.status === 'claimed')
  check('creator sees a claim timestamp', Number(after[0]?.claimedAt) > 0)
  check('creator sees views', Number(after[0]?.views) === 1)
}

section('Revoke and delete')
{
  const created = await makeSecret(ent.token)
  await revokeSecret(ent.token, created.id)
  const key = await expectStatus(fetchSecretKey(created.id), 410)
  check('revoked key endpoint is gone', key !== null)
  const status = await fetchSecretStatus(ent.token, [created.id])
  check('creator sees revoked', status[0]?.status === 'revoked')

  await deleteSecretRecord(ent.token, created.id)
  const gone = await fetchSecretStatus(ent.token, [created.id])
  check('delete removes the record', gone.length === 0)
}

section('Expiry')
{
  const created = await makeSecret(ent.token, { expiresAt: Date.now() + 120_000 })
  await db
    .prepare('UPDATE secrets SET expires_at = ? WHERE id = ?')
    .bind(Date.now() - 1, created.id)
    .run()
  const key = await expectStatus(fetchSecretKey(created.id), 410)
  check('expired key endpoint is gone', key !== null)
  const parts = parseSecretUrl(created.url)
  const reveal = await expectStatus(revealSecret({ id: created.id, urlKey: parts.urlKey }), 410)
  check('expired claim is gone', reveal !== null)
  const change = await expectStatus(
    changeSecretPassword({
      token: ent.token,
      id: created.id,
      urlKey: parts.urlKey,
      fileKey: created.fileKey,
      version: created.version,
    }),
    410,
  )
  check('expired password change is refused', change !== null)
}

section('Sweep')
{
  const unauthorised = await fetch('https://local.test/api/secrets/sweep', { method: 'POST' })
  check('sweep is hidden without a token', unauthorised.status === 404)

  env.GISTRY_MAINTENANCE_TOKEN = 'smoke-maintenance'
  const created = await makeSecret(ent.token)
  const parts = parseSecretUrl(created.url)
  await revealSecret({ id: created.id, urlKey: parts.urlKey })
  await db
    .prepare('UPDATE secrets SET claimed_at = ? WHERE id = ?')
    .bind(Date.now() - SECRET_LEASE_MS - 1000, created.id)
    .run()

  const swept = await fetch('https://local.test/api/secrets/sweep', {
    method: 'POST',
    headers: { Authorization: 'Bearer smoke-maintenance' },
  })
  check('authorised sweep runs', swept.status === 200)
  const row = (await db
    .prepare('SELECT payload, payload_deleted_at FROM secrets WHERE id = ?')
    .bind(created.id)
    .first()) as { payload: string | null; payload_deleted_at: number | null } | null
  check('sweep clears the claimed payload', row !== null && row.payload === null)
  check('sweep stamps payload_deleted_at', row !== null && row.payload_deleted_at !== null)

  const revoked = await makeSecret(ent.token)
  await revokeSecret(ent.token, revoked.id)
  await fetch('https://local.test/api/secrets/sweep', {
    method: 'POST',
    headers: { Authorization: 'Bearer smoke-maintenance' },
  })
  const revokedRow = (await db
    .prepare('SELECT payload, payload_deleted_at FROM secrets WHERE id = ?')
    .bind(revoked.id)
    .first()) as { payload: string | null; payload_deleted_at: number | null } | null
  check('sweep clears a revoked payload', revokedRow !== null && revokedRow.payload === null)

  const expired = await makeSecret(ent.token)
  await db
    .prepare('UPDATE secrets SET expires_at = ? WHERE id = ?')
    .bind(Date.now() - 1, expired.id)
    .run()
  await fetch('https://local.test/api/secrets/sweep', {
    method: 'POST',
    headers: { Authorization: 'Bearer smoke-maintenance' },
  })
  const expiredRow = (await db
    .prepare('SELECT status, payload FROM secrets WHERE id = ?')
    .bind(expired.id)
    .first()) as { status: string; payload: string | null } | null
  check('sweep marks an expired secret', expiredRow !== null && expiredRow.status === 'expired')
  check('sweep clears an expired payload', expiredRow !== null && expiredRow.payload === null)

  delete env.GISTRY_MAINTENANCE_TOKEN
}

section('Claim race')
{
  const created = await makeSecret(ent.token)
  const [a, b] = await Promise.all([
    claimRaw(created.id, created.keyCheck, newClaimId()),
    claimRaw(created.id, created.keyCheck, newClaimId()),
  ])
  const statuses = [a.status, b.status].sort((x, y) => x - y)
  check('one racer wins', statuses[0] === 200 && statuses[1] === 410, statuses.join(','))
}


section('Synced creator registry')

const secretRecord = (
  id: string,
  updatedAt: number,
  patch: Partial<SecretRecord> = {},
): SecretRecord => ({
  id,
  urlKey: 'u'.repeat(43),
  fileKey: 'f'.repeat(43),
  label: id,
  createdAt: 1,
  expiresAt: null,
  passwordRequired: false,
  version: 1,
  status: 'active',
  updatedAt,
  ...patch,
})

{
  const local = { records: [secretRecord('a', 100, { label: 'local' })], deleted: {} }
  const remote = { records: [secretRecord('a', 200, { label: 'remote' })], deleted: {} }
  const merged = mergeSecretRegistrySnapshot(local, remote)
  check('registry merge keeps the newer record', merged.records[0]?.label === 'remote')
  check(
    'registry merge keeps a newer local record',
    mergeSecretRegistrySnapshot(
      { records: [secretRecord('a', 300, { label: 'local' })], deleted: {} },
      { records: [secretRecord('a', 200, { label: 'remote' })], deleted: {} },
    ).records[0]?.label === 'local',
  )

  const left = { records: [secretRecord('a', 100, { label: 'a' })], deleted: {} }
  const right = { records: [secretRecord('a', 100, { label: 'z' })], deleted: {} }
  const forward = mergeSecretRegistrySnapshot(left, right)
  const backward = mergeSecretRegistrySnapshot(right, left)
  check(
    'equal registry clocks converge on the deterministic winner',
    forward.records[0]?.label === backward.records[0]?.label,
  )
}

{
  const deleted = mergeSecretRegistrySnapshot(
    { records: [secretRecord('a', 100)], deleted: {} },
    { records: [], deleted: { a: 200 } },
  )
  check('a newer secret tombstone hides the record', deleted.records.length === 0)
  check('a secret tombstone is retained', deleted.deleted.a === 200)
}

{
  const resurrected = mergeSecretRegistrySnapshot(
    { records: [secretRecord('a', 300)], deleted: {} },
    { records: [], deleted: { a: 200 } },
  )
  check('a record edited after the tombstone survives', resurrected.records.length === 1)
  check('a superseded tombstone is dropped', resurrected.deleted.a == null)
  const maxed = mergeSecretRegistrySnapshot(
    { records: [], deleted: { a: 300 } },
    { records: [], deleted: { a: 200 } },
  )
  check('tombstones merge by max timestamp', maxed.deleted.a === 300)
  const prototypeName = mergeSecretRegistrySnapshot(
    { records: [secretRecord('propertyIsEnumerable', 100)], deleted: {} },
    { records: [], deleted: {} },
  )
  check(
    'a prototype-named record is not read as a tombstone',
    prototypeName.records.length === 1 && prototypeName.deleted.propertyIsEnumerable == null,
  )
}

{
  const local: SyncData = {
    threads: [],
    messages: {},
    projects: [],
    deleted: emptyDeleted(),
    view: emptyView(),
    secrets: [secretRecord('a', 100)],
    secretDeletes: {},
  }
  const payload: SyncPayload = {
    secrets: [secretRecord('a', 200, { label: 'from-chain' }), secretRecord('b', 150)],
    secretDeletes: { c: 250 },
  }
  const merged = mergePayload(local, payload)
  check('mergePayload merges the creator registry', merged.secrets?.length === 2)
  check(
    'mergePayload applies registry LWW',
    merged.secrets?.find(record => record.id === 'a')?.label === 'from-chain',
  )
  check('mergePayload carries secret tombstones', merged.secretDeletes?.c === 250)
  const oldPayload = mergePayload(local, {})
  check('an old payload does not erase local secrets', oldPayload.secrets?.length === 1)
}

{
  const base: SyncData = {
    threads: [],
    messages: {},
    projects: [],
    deleted: emptyDeleted(),
    view: emptyView(),
    secrets: [],
    secretDeletes: {},
  }
  const withSecret: SyncData = { ...base, secrets: [secretRecord('a', 100)] }
  check('the sync fingerprint includes secrets', syncFingerprint(base) !== syncFingerprint(withSecret))
  check(
    'the registry fingerprint includes tombstones',
    secretRegistryFingerprint(emptySecretRegistry()) !==
      secretRegistryFingerprint({ records: [], deleted: { a: 1 } }),
  )
}

{
  const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const swSource = readFileSync(new URL('../src/sw/sw.ts', import.meta.url), 'utf8')
  const syncSource = readFileSync(new URL('../src/lib/secrets-sync.ts', import.meta.url), 'utf8')
  const pageSource = readFileSync(new URL('../src/components/SecretsPage.tsx', import.meta.url), 'utf8')
  const shareSource = readFileSync(new URL('../src/components/SharePage.tsx', import.meta.url), 'utf8')
  check(
    'App snapshot carries secrets and tombstones',
    /secrets: secretsRef\.current[\s\S]*secretDeletes: secretDeletesRef\.current/.test(appSource),
  )
  check(
    'the scheduler reacts to registry changes',
    /secrets, secretDeletes, syncEnabled/.test(appSource),
  )
  check(
    'the service worker loads and saves the registry',
    /secrets: loadSecretRegistry\(\)/.test(swSource) && /replaceSecretRegistry\(/.test(swSource),
  )
  check(
    'the standalone desk starts registry sync',
    /startSecretsRegistrySync/.test(pageSource) && /mergeSecretRegistrySnapshot/.test(syncSource),
  )
  check(
    'a stopped registry sync cannot install its pull timer',
    /await pullRegistry\(\)[\s\S]{0,260}if \(stopped\) return[\s\S]{0,120}pullTimer = window\.setInterval/.test(
      syncSource,
    ),
  )
  check(
    'the created panel offers a QR code for the link',
    /QRCodeSVG/.test(pageSource) && /value=\{createdUrl\}/.test(pageSource),
  )
  check(
    'the share copy confirmation timer is cleared on unmount',
    /copiedTimerRef[\s\S]{0,400}window\.clearTimeout\(copiedTimerRef\.current\)/.test(shareSource),
  )
  check(
    'share copy re-checks mount after the clipboard await',
    /await copyToClipboard\(payload\.text\)[\s\S]{0,120}if \(!mountedRef\.current\) return/.test(shareSource),
  )
}

section('Client wiring')
{
  const page = readFileSync(new URL('../src/components/SecretsPage.tsx', import.meta.url), 'utf8')
  const helper = readFileSync(new URL('../src/lib/image-normalize.ts', import.meta.url), 'utf8')
  const client = readFileSync(new URL('../src/lib/secrets.ts', import.meta.url), 'utf8')
  const normalizeAt = page.indexOf('normalizeSecretImage(file)')
  const encryptAt = page.indexOf('const created = await createSecret')
  check('creator desk normalizes each image', normalizeAt >= 0)
  check('normalization happens before encryption', normalizeAt >= 0 && encryptAt > normalizeAt)
  check(
    'normalization re-encodes through a canvas',
    helper.includes('createImageBitmap') &&
      helper.includes('drawImage') &&
      helper.includes('toBlob'),
  )
  check('GIF animation is passed through', helper.includes("file.type === 'image/gif'"))
  check(
    'standalone creator hydrates IndexedDB before reading the registry',
    page.includes('ensureStorageReady') &&
      /void ensureStorageReady\(\)\.then\(\(\) => \{[\s\S]*loadSecretRegistry\(\)/.test(page),
  )
  check(
    'secrets connect waits for storage before reading the chain',
    /await ensureStorageReady\(\)[\s\S]*stGetString\('gistory_chain_id'\)/.test(page),
  )
  check(
    'creator status refresh chunks ids below the D1 parameter cap',
    client.includes('offset += 99') && client.includes('ids.slice(offset, offset + 99)'),
  )
  check(
    'a late status response cannot outlive the token that asked for it',
    /const requestToken = tokenRef\.current[\s\S]{0,700}requestToken !== tokenRef\.current/.test(page),
  )
  check(
    'a late quota response is scoped to the account that asked for it',
    /const quota = await fetchQuota\(current\)[\s\S]{0,220}current !== tokenRef\.current/.test(page),
  )
  check(
    'a token change during a status request queues the new pass',
    /if \(refreshBusyRef\.current\) \{\s*pendingStatusRefreshRef\.current = true/.test(page) &&
      /refreshBusyRef\.current = false[\s\S]{0,500}pendingStatusRefreshRef\.current[\s\S]{0,200}refreshStatusesRef\.current\(true\)/.test(
        page,
      ),
  )
  check(
    'a stale quota 401 cannot expire the newer session',
    /async function refreshQuota[\s\S]{0,800}catch \(err\)[\s\S]{0,160}current !== tokenRef\.current[\s\S]{0,160}expireSession/.test(page),
  )
  check(
    'the desk stops async writes after unmount',
    /mountedRef\.current = false/.test(page),
  )
  check(
    'a stale create cannot expire the newer session',
    /async function handleCreate[\s\S]{0,300}const requestToken = token[\s\S]{0,2600}requestToken !== tokenRef\.current[\s\S]{0,1000}expireSession/.test(
      page,
    ),
  )
  check(
    'stale revoke and delete cannot expire the newer session',
    /async function handleRevoke[\s\S]{0,300}const requestToken = token[\s\S]{0,900}requestToken !== tokenRef\.current[\s\S]{0,1000}expireSession/.test(
      page,
    ) &&
      /async function handleDelete[\s\S]{0,300}const requestToken = token[\s\S]{0,900}requestToken !== tokenRef\.current[\s\S]{0,1000}expireSession/.test(
        page,
      ),
  )
  check(
    'stale password and pro-code changes cannot expire the newer session',
    /async function handleSavePassword[\s\S]{0,300}const requestToken = token[\s\S]{0,900}requestToken !== tokenRef\.current[\s\S]{0,1000}expireSession/.test(
      page,
    ) &&
      /async function applyProCode[\s\S]{0,400}const requestToken = token[\s\S]{0,500}requestToken !== tokenRef\.current[\s\S]{0,1000}expireSession/.test(
        page,
      ),
  )
  check(
    'the desk clears its copy-confirmation timer',
    /copiedTimerRef[\s\S]{0,500}window\.clearTimeout\(copiedTimerRef\.current\)/.test(page),
  )
  check(
    'token changes update the ref before the next async read',
    /function commitToken[\s\S]{0,120}tokenRef\.current = next[\s\S]{0,80}setToken\(next\)/.test(page),
  )
  check(
    'the desk wires passkey account linking',
    page.includes('passkeyRegisterOptions({ linkToken: token })') &&
      page.includes("err.code !== 'unknown_passkey'") &&
      page.includes("deskNoticeBad ? ' bad' : ' ok'") &&
      page.includes('enrollWithPasskey(turnstileToken, proCode, linkCodeInput.trim())') &&
      page.includes('linkLegacySecrets(issued.token, token)') &&
      page.includes('passkeyLinkCode(token)'),
  )
  check(
    'the link client reaches the relay routes',
    client.includes("apiJson('/link'") && client.includes("passkeyApi('/link/code'"),
  )
  const linkRoute = readFileSync(new URL('../functions/api/secrets/link.ts', import.meta.url), 'utf8')
  check('legacy linking throttles per connecting IP', /scopedSubject\(/.test(linkRoute))
  const registerOptionsRoute = readFileSync(
    new URL('../functions/api/passkey/register/options.ts', import.meta.url),
    'utf8',
  )
  check(
    'account-bound passkey registration reads the account bearer',
    registerOptionsRoute.includes('readEntitlement') &&
      registerOptionsRoute.includes('readPasskeyLinkCode'),
  )
  const statusRoute = readFileSync(new URL('../functions/api/secrets/status.ts', import.meta.url), 'utf8')
  check(
    'the status route leaves room for the creator subject',
    statusRoute.includes('.slice(0, 99)'),
  )
  for (const [route, label] of [
    ['[id]/key', 'secret key'],
    ['[id]/claim', 'secret claim'],
    ['enroll', 'enrollment'],
    ['session', 'chain session'],
  ] as const) {
    const source = readFileSync(new URL(`../functions/api/secrets/${route}.ts`, import.meta.url), 'utf8')
    check(
      `${label} throttles public ids per connecting IP`,
      /scopedSubject\(/.test(source),
    )
  }
}

section('Thread and message attachment')
{
  const page = readFileSync(new URL('../src/components/SecretsPage.tsx', import.meta.url), 'utf8')
  const threadView = readFileSync(new URL('../src/components/ThreadView.tsx', import.meta.url), 'utf8')
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const menu = readFileSync(new URL('../src/components/BurgerMenu.tsx', import.meta.url), 'utf8')
  const palette = readFileSync(new URL('../src/components/CommandPalette.tsx', import.meta.url), 'utf8')
  check(
    'the desk reads thread/message query context',
    page.includes('shareContextFromLocation') &&
      page.includes("params.get('thread')") &&
      page.includes("params.get('message')"),
  )
  check(
    'the desk prefills text and device-local image bytes',
    page.includes('getAttachmentBytes') &&
      page.includes('new File([bytes], attachment.name') &&
      /setText\(prev => prev \|\| message\.content\)/.test(page),
  )
  check(
    'the created record carries thread, message, name, and size context',
    /threadId: shareContext\.threadId/.test(page) &&
      /messageId: shareContext\.messageId/.test(page) &&
      /threadName: contextName/.test(page) &&
      /size: created\.size/.test(page),
  )
  check(
    'the thread header links to its secrets and shows the active count',
    threadView.includes('secret-thread-link') && threadView.includes('threadSecretCount'),
  )
  check(
    'each message can be shared once and shows its secret badge',
    threadView.includes('Share this message once') &&
      threadView.includes('secret-badge') &&
      threadView.includes('msgSecrets'),
  )
  check(
    'the app passes the registry and the open-secrets callback to ThreadView',
    /secrets=\{secrets\}/.test(app) &&
      /onOpenSecrets=\{openSecrets\}/.test(app) &&
      /highlightMessageId=\{route\.params\.msg\}/.test(app),
  )
  check('the sidebar footer exposes Secrets', menu.includes('onSecrets') && menu.includes('Secrets'))
  check('the command palette exposes Secrets', palette.includes('nav-secrets') && palette.includes('Open one-time secrets'))
}

section('R2 payload path')
{
  const bucket = {
    store: new Map<string, { data: ArrayBuffer; uploaded: Date }>(),
    async put(key: string, value: ArrayBuffer) {
      this.store.set(key, { data: value, uploaded: new Date() })
    },
    async get(key: string) {
      const value = this.store.get(key)
      return value ? { arrayBuffer: async () => value.data } : null
    },
    async delete(key: string) {
      this.store.delete(key)
    },
    async list({ prefix = '', cursor = '', limit = 500 }: { prefix?: string; cursor?: string; limit?: number } = {}) {
      const objects = [...this.store.entries()]
        .filter(([key]) => key.startsWith(prefix) && key > cursor)
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(0, limit)
        .map(([key, value]) => ({ key, uploaded: value.uploaded }))
      return { objects, truncated: false, cursor: objects.at(-1)?.key }
    },
  }
  env.GISTRY_SECRETS = bucket

  const created = await makeSecret(ent.token)
  const row = (await db
    .prepare('SELECT object_key, payload FROM secrets WHERE id = ?')
    .bind(created.id)
    .first()) as { object_key: string; payload: string | null } | null
  check('R2 stores the bytes', row !== null && bucket.store.has(row.object_key))
  check('R2 row has no D1 payload', row !== null && row.payload === null)

  const parts = parseSecretUrl(created.url)
  const revealed = await revealSecret({ id: created.id, urlKey: parts.urlKey })
  check('R2 claim decrypts', revealed.payload.text === payload.text)

  // A payload read failure must not burn the secret. The old order marked it
  // claimed first, so a transient R2 miss returned 500 and every retry after
  // the 60s lease answered 410 even though no bytes were ever served.
  const fragile = await makeSecret(ent.token)
  const fragileRow = (await db
    .prepare('SELECT object_key FROM secrets WHERE id = ?')
    .bind(fragile.id)
    .first()) as { object_key: string } | null
  const originalGet = bucket.get.bind(bucket)
  let hidePayload = true
  bucket.get = async (key: string) =>
    hidePayload && key === fragileRow?.object_key ? null : originalGet(key)
  const fragileParts = parseSecretUrl(fragile.url)
  const failedClaim = await expectStatus(
    revealSecret({ id: fragile.id, urlKey: fragileParts.urlKey }),
    500,
  )
  check('an unavailable payload returns 500', failedClaim !== null)
  const fragileState = (await db
    .prepare('SELECT status FROM secrets WHERE id = ?')
    .bind(fragile.id)
    .first()) as { status: string } | null
  check('a payload read failure leaves the secret active', fragileState?.status === 'active', String(fragileState?.status))
  hidePayload = false
  const retried = await revealSecret({ id: fragile.id, urlKey: fragileParts.urlKey })
  check('the retry after the payload returns reveals the secret', retried.payload.text === payload.text)
  bucket.get = originalGet

  env.GISTRY_MAINTENANCE_TOKEN = 'smoke-maintenance'
  await db
    .prepare('UPDATE secrets SET claimed_at = ? WHERE id = ?')
    .bind(Date.now() - SECRET_LEASE_MS - 1000, created.id)
    .run()
  const sweep = await fetch('https://local.test/api/secrets/sweep', {
    method: 'POST',
    headers: { Authorization: 'Bearer smoke-maintenance' },
  })
  check('sweep runs with the maintenance token', sweep.status === 200)
  check('sweep deletes the R2 object', !bucket.store.has(row!.object_key))

  bucket.store.set('secrets/orphan-old', {
    data: new ArrayBuffer(8),
    uploaded: new Date(Date.now() - 2 * 60_000),
  })
  bucket.store.set('secrets/orphan-fresh', {
    data: new ArrayBuffer(8),
    uploaded: new Date(),
  })
  const orphanSweep = await fetch('https://local.test/api/secrets/sweep', {
    method: 'POST',
    headers: { Authorization: 'Bearer smoke-maintenance' },
  })
  const orphanBody = (await orphanSweep.json()) as { orphans?: number }
  check('orphan sweep removes an unreferenced old object', !bucket.store.has('secrets/orphan-old'))
  check('orphan sweep leaves an in-flight object alone', bucket.store.has('secrets/orphan-fresh'))
  check('orphan sweep reports its deletions', Number(orphanBody.orphans) === 1, JSON.stringify(orphanBody))
  delete env.GISTRY_MAINTENANCE_TOKEN
  delete env.GISTRY_SECRETS
}

section('Quota and tiers')
{
  const quota = await fetchQuota(ent.token)
  check('quota reports free', quota.tier === 'free')
  check('quota reports the free cap', quota.limits.activeSecrets === 25)
  check('quota reports usage', Number(quota.usage.activeSecrets) >= 0)

  env.GISTRY_PRO_CODE = 'SMOKE-PRO'
  const pro = await testEnroll({ deviceId: 'device-smoke-pro', proCode: 'SMOKE-PRO' })
  check('pro code upgrades the tier', pro.tier === 'pro')
  check('pro limits are larger', pro.limits.activeSecrets > quota.limits.activeSecrets)
  const badPro = await expectStatus(
    testEnroll({ deviceId: 'device-smoke-bad-pro', proCode: 'NOPE' }),
    403,
  )
  check('wrong pro code is refused', badPro !== null)

  const upgraded = await upgradeEntitlement(ent.token, 'SMOKE-PRO')
  check('existing entitlement upgrades in place', upgraded.tier === 'pro')
  check('upgraded limits are larger', upgraded.limits.activeSecrets > quota.limits.activeSecrets)
  const afterUpgrade = await fetchQuota(ent.token)
  check('quota reflects the upgrade', afterUpgrade.tier === 'pro')
  const badUpgrade = await expectStatus(upgradeEntitlement(ent.token, 'NOPE'), 403)
  check('wrong upgrade code is refused', badUpgrade !== null)
  delete env.GISTRY_PRO_CODE

  const chainId = 'smoke-chain-1234'
  const writeSecret = newWriteSecret()
  await db
    .prepare('INSERT INTO chains (id, created_at, version, push_hash) VALUES (?, ?, ?, ?)')
    .bind(chainId, Date.now(), 1, await hashWriteSecret(writeSecret))
    .run()
  const session = await sessionChain({ chainId, writeSecret })
  check('session returns a chain subject', session.subject === `chain:${chainId}`)
  const badSession = await expectStatus(
    sessionChain({ chainId, writeSecret: 'a'.repeat(43) }),
    403,
  )
  check('wrong chain write secret is refused', badSession !== null)
}

section('Daily usage ledger')
{
  const ledgerEnt = await testEnroll({ deviceId: 'device-smoke-ledger' })
  const first = await makeSecret(ledgerEnt.token)
  const before = await fetchQuota(ledgerEnt.token)
  check('an admitted create is charged to the ledger', before.usage.createsToday >= 1, JSON.stringify(before.usage))
  await deleteSecretRecord(ledgerEnt.token, first.id)
  const afterDelete = await fetchQuota(ledgerEnt.token)
  check(
    'deleting the secret does not refund the daily create',
    afterDelete.usage.createsToday === before.usage.createsToday,
    `${before.usage.createsToday} -> ${afterDelete.usage.createsToday}`,
  )

  const ledgerSubject = 'device:device-smoke-ledger'
  for (let i = 0; i < 25; i++) {
    await db
      .prepare('INSERT INTO secret_usage (subject, bytes, created_at) VALUES (?, 0, ?)')
      .bind(ledgerSubject, Date.now())
      .run()
  }
  const blocked = await expectStatus(makeSecret(ledgerEnt.token), 403)
  check('the daily create ledger blocks the next create', blocked?.code === 'creates_per_day', blocked?.code)
  await db.prepare('DELETE FROM secret_usage WHERE subject = ?').bind(ledgerSubject).run()
  await db.prepare('DELETE FROM secrets WHERE creator_subject = ?').bind(ledgerSubject).run()
}

section('Active-secret quota is enforced')
{
  const quotaEnt = await testEnroll({ deviceId: 'device-smoke-quota' })
  const subject = 'device:device-smoke-quota'
  for (let i = 0; i < 25; i++) {
    await db
      .prepare(
        `INSERT INTO secrets
           (id, object_key, payload, size, key_check, wrapped_key, password_required,
            creator_subject, status, version, created_at, expires_at)
         VALUES (?, ?, NULL, 0, ?, ?, 0, ?, 'active', 1, ?, NULL)`,
      )
      .bind(
        `quota-secret-${String(i).padStart(4, '0')}`,
        `secrets/quota-${i}`,
        'a'.repeat(64),
        'a'.repeat(20) + '.' + 'b'.repeat(20),
        subject,
        Date.now(),
      )
      .run()
  }
  const blocked = await expectStatus(makeSecret(quotaEnt.token), 403)
  check('25 active secrets blocks the 26th', blocked !== null)
  check('the quota error names the limit', blocked?.code === 'active_secrets', blocked?.code)
  await db.prepare('DELETE FROM secrets WHERE creator_subject = ? AND id LIKE ?').bind(subject, 'quota-secret-%').run()
}

section('Unauthenticated create')
{
  const unauth = await expectStatus(
    createSecret({ token: 'not-a-real-token', payload, origin: 'https://local.test' }),
    401,
  )
  check('missing entitlement is refused', unauth !== null)
}

section('Pre-auth flood guard')
{
  // The entitlement lookup is a D1 read, so it must sit BEHIND the per-IP
  // flood bucket: otherwise a token-guessing flood reaches the database on
  // every request without ever touching a guard.
  const ip = '203.0.113.77'
  const key = `flood:${ip}`
  await db
    .prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, ?)')
    .bind(key, Date.now(), 1200)
    .run()
  const res = await fetch('https://local.test/api/secrets', {
    method: 'POST',
    headers: {
      'cf-connecting-ip': ip,
      'content-type': 'application/octet-stream',
      authorization: 'Bearer not-a-real-token',
    },
    body: new Uint8Array([1, 2, 3]),
  })
  check('an exhausted flood bucket refuses before entitlement lookup', res.status === 429, String(res.status))
  check('the pre-auth 429 is no-store', res.headers.get('cache-control') === 'no-store')
  await db.prepare('DELETE FROM rate_limits WHERE key = ?').bind(key).run()
}

section('Legacy device subject migration')
{
  const legacy = await testEnroll({ deviceId: 'legacy-link-01' })
  const legacySecret = await makeSecret(legacy.token)
  await grantManualPlan(db, legacy.subject, 'pro')
  const account = await issueEntitlement(db, `passkey:${'L'.repeat(43)}`, 'free')

  const linked = await linkLegacySecrets(account.token, legacy.token)
  check('a legacy device token folds into a passkey account', linked.subject === account.entitlement.subject, linked.subject)
  check('the legacy secret moves with it', linked.moved.secrets === 1, String(linked.moved.secrets))
  check('the legacy usage row moves with it', linked.moved.usage >= 1, String(linked.moved.usage))
  check('the legacy token itself moves', linked.moved.tokens >= 1, String(linked.moved.tokens))

  const oldQuota = await fetchQuota(legacy.token)
  const newQuota = await fetchQuota(account.token)
  check('the old token now resolves to the account subject', oldQuota.subject === account.entitlement.subject, oldQuota.subject)
  check('both tokens see the same account quota', newQuota.subject === oldQuota.subject)
  const oldStatus = await fetchSecretStatus(legacy.token, [legacySecret.id])
  const newStatus = await fetchSecretStatus(account.token, [legacySecret.id])
  check('the account can read the moved secret metadata', oldStatus.length === 1 && newStatus.length === 1, `${oldStatus.length}/${newStatus.length}`)
  const movedPlan = await getPlanGrant(db, account.entitlement.subject)
  check('the legacy plan grant moves with the subject', movedPlan?.plan === 'pro')
  check('the old subject no longer carries a plan grant', (await getPlanGrant(db, legacy.subject)) === null)

  const noPlanLegacy = await testEnroll({ deviceId: 'legacy-link-03' })
  const noPlanAccount = await issueEntitlement(db, `passkey:${'N'.repeat(43)}`, 'free')
  const noPlanLinked = await linkLegacySecrets(noPlanAccount.token, noPlanLegacy.token)
  check('a legacy subject with no plan grant still links', noPlanLinked.moved.tokens === 1,
    String(noPlanLinked.moved.tokens))
  check('a missing legacy plan grant does not invent one',
    (await getPlanGrant(db, noPlanAccount.entitlement.subject)) === null)

  const wrongAccount = await issueEntitlement(db, `passkey:${'M'.repeat(43)}`, 'free')
  const otherDevice = await testEnroll({ deviceId: 'legacy-link-02' })
  const nonDeviceTarget = await expectStatus(linkLegacySecrets(otherDevice.token, legacy.token), 403)
  check('a device token cannot be the link target', nonDeviceTarget !== null)
  const passkeyAsLegacy = await expectStatus(linkLegacySecrets(wrongAccount.token, account.token), 400)
  check('a passkey token is not a legacy device token', passkeyAsLegacy !== null)
  const alreadyLinked = await expectStatus(linkLegacySecrets(wrongAccount.token, legacy.token), 400)
  check('a token already moved is not a device subject', alreadyLinked !== null)
  const retry = await linkLegacySecrets(account.token, legacy.token)
  check('a lost link response can be retried idempotently', retry.moved.tokens === 0, String(retry.moved.tokens))

  const expired = await testEnroll({ deviceId: 'legacy-link-expired' })
  const expiredHash = await (await import('../functions/_shared/secrets')).hashToken(expired.token)
  await db.prepare('UPDATE secret_entitlements SET expires_at = 1 WHERE token_hash = ?').bind(expiredHash).run()
  const expiredLink = await expectStatus(linkLegacySecrets(wrongAccount.token, expired.token), 401)
  check('an expired legacy token cannot be linked', expiredLink !== null)

  const unauth = await expectStatus(
    linkLegacySecrets('not-a-real-token', legacy.token),
    401,
  )
  check('linking needs the authenticated account token', unauth !== null)
}

// --- report ------------------------------------------------------------------

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) {
  console.error(failures.map(f => `- ${f}`).join('\n'))
  process.exit(1)
}
