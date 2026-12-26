#!/usr/bin/env node
// Normalize the Cloudflare values a maintainer pastes into GitHub secrets, then
// prove the account and D1 database belong together before wrangler runs.

import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const ACCOUNT_RE = /[0-9a-fA-F]{32}/
const D1_RE = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/
const ACCOUNT_EXACT_RE = /^[0-9a-f]{32}$/

export function normalizeSecret(value) {
  let text = String(value ?? '').trim()
  if (text.length >= 2 && text[0] === text.at(-1) && (text[0] === '"' || text[0] === "'")) {
    text = text.slice(1, -1)
  }
  return text.replace(/\s+/g, '')
}

export function normalizeCloudflareEnv(env = process.env) {
  const token = normalizeSecret(env.CLOUDFLARE_API_TOKEN)
  const account = normalizeSecret(env.CLOUDFLARE_ACCOUNT_ID)
  const database = normalizeSecret(env.D1_DATABASE_ID)

  return {
    CLOUDFLARE_API_TOKEN: token,
    CLOUDFLARE_ACCOUNT_ID: account.match(ACCOUNT_RE)?.[0].toLowerCase() ?? account,
    D1_DATABASE_ID: database.match(D1_RE)?.[0].toLowerCase() ?? database,
  }
}

export function writeGithubEnv(values, path = process.env.GITHUB_ENV) {
  if (!path) throw new Error('GITHUB_ENV is not set')
  appendFileSync(path, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(''))
}

export async function verifyCloudflareD1(env, fetchImpl = fetch) {
  const values = normalizeCloudflareEnv(env)
  const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, D1_DATABASE_ID: database } = values

  if (!ACCOUNT_EXACT_RE.test(account)) {
    throw new Error(`CLOUDFLARE_ACCOUNT_ID is not a 32-character hex account id (got ${account.length} characters)`)
  }
  if (!D1_RE.test(database) || database.length !== 36) {
    throw new Error('CLOUDFLARE_D1_DATABASE_ID is not a D1 database id (expected a UUID)')
  }

  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database?per_page=100`
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(`Cloudflare API GET /accounts/${account}/d1/database failed with HTTP ${response.status}`)
  }
  const payload = await response.json()
  if (!payload.success) {
    throw new Error(`Cloudflare API rejected the request: ${JSON.stringify(payload.errors ?? [])}`)
  }
  const match = (payload.result ?? []).find(item => String(item.uuid).toLowerCase() === database)
  if (!match) {
    const visible = (payload.result ?? []).map(item => `${item.name} (${item.uuid})`).join(', ') || 'none'
    throw new Error(`CLOUDFLARE_D1_DATABASE_ID is not a D1 database in this account. Visible: ${visible}`)
  }
  return { name: match.name, account, database }
}

async function main() {
  const env = process.env
  const values = normalizeCloudflareEnv(env)
  writeGithubEnv(values)
  console.log('Cloudflare secret values normalized (whitespace and wrapping quotes removed).')

  if (process.argv.includes('--verify')) {
    const result = await verifyCloudflareD1({ ...env, ...values })
    console.log(`Cloudflare account and D1 database verified: ${result.name}.`)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch(error => {
    console.error(`::error::${error.message}`)
    process.exit(1)
  })
}
