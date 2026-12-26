'use strict'

const { test, before } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const script = path.join(__dirname, '..', 'scripts', 'normalize-cloudflare-secrets.mjs')
const account = '0123456789abcdef0123456789abcdef'
const database = '01234567-89ab-cdef-0123-456789abcdef'
let mod

before(async () => {
  mod = await import(pathToFileURL(script).href)
})

test('normalization strips quotes and whitespace, and extracts ids from pasted URLs', () => {
  const normalized = mod.normalizeCloudflareEnv({
    CLOUDFLARE_API_TOKEN: ' " token value " \n',
    CLOUDFLARE_ACCOUNT_ID: `https://dash.cloudflare.com/${account.toUpperCase()}/workers`,
    D1_DATABASE_ID: `Database ID: ${database.toUpperCase()}\n`,
  })

  assert.equal(normalized.CLOUDFLARE_API_TOKEN, 'tokenvalue')
  assert.equal(normalized.CLOUDFLARE_ACCOUNT_ID, account)
  assert.equal(normalized.D1_DATABASE_ID, database)
})

test('normalization leaves a value it cannot recognize for the verifier to refuse', () => {
  const normalized = mod.normalizeCloudflareEnv({
    CLOUDFLARE_API_TOKEN: 'token',
    CLOUDFLARE_ACCOUNT_ID: 'the wrong account',
    D1_DATABASE_ID: 'gistory',
  })

  assert.equal(normalized.CLOUDFLARE_ACCOUNT_ID, 'thewrongaccount')
  assert.equal(normalized.D1_DATABASE_ID, 'gistory')
})

test('GITHUB_ENV receives all three normalized values', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudflare-env-'))
  const file = path.join(dir, 'github-env')
  mod.writeGithubEnv({
    CLOUDFLARE_API_TOKEN: 'token',
    CLOUDFLARE_ACCOUNT_ID: account,
    D1_DATABASE_ID: database,
  }, file)

  assert.equal(fs.readFileSync(file, 'utf8'), [
    'CLOUDFLARE_API_TOKEN=token',
    `CLOUDFLARE_ACCOUNT_ID=${account}`,
    `D1_DATABASE_ID=${database}`,
    '',
  ].join('\n'))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('an invalid account is refused before any network call', async () => {
  let called = false
  await assert.rejects(
    mod.verifyCloudflareD1({
      CLOUDFLARE_API_TOKEN: 'token',
      CLOUDFLARE_ACCOUNT_ID: 'not-an-account',
      D1_DATABASE_ID: database,
    }, async () => {
      called = true
      throw new Error('fetch should not run')
    }),
    /32-character hex account id/,
  )
  assert.equal(called, false)
})

test('verification proves the database is visible in the account', async () => {
  const calls = []
  const result = await mod.verifyCloudflareD1({
    CLOUDFLARE_API_TOKEN: 'token',
    CLOUDFLARE_ACCOUNT_ID: account,
    D1_DATABASE_ID: database,
  }, async (url, options) => {
    calls.push({ url, options })
    return {
      ok: true,
      json: async () => ({ success: true, result: [{ name: 'gistory', uuid: database }] }),
    }
  })

  assert.deepEqual(result, { name: 'gistory', account, database })
  assert.equal(calls.length, 1)
  assert.ok(calls[0].url.includes(`/accounts/${account}/d1/database`))
  assert.equal(calls[0].options.headers.Authorization, 'Bearer token')
})

test('a visible account that lacks the database is refused by name', async () => {
  await assert.rejects(
    mod.verifyCloudflareD1({
      CLOUDFLARE_API_TOKEN: 'token',
      CLOUDFLARE_ACCOUNT_ID: account,
      D1_DATABASE_ID: database,
    }, async () => ({
      ok: true,
      json: async () => ({
        success: true,
        result: [{ name: 'another-relay', uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }],
      }),
    })),
    /another-relay/,
  )
})
