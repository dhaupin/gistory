/**
 * Payments ledger smoke test — `bun run payments:smoke`
 *
 * Real SQLite, the real @creadev.org/payments conformance suite, and the D1
 * PaymentStore implementation. No network and no provider account.
 */

import { Database } from 'bun:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { createPayments, money, storeConformance } from '@creadev.org/payments'
import { createD1Store } from '@creadev.org/payments/store-d1'
import type { BillingDb, BillingStatement } from '../srv/billing/store'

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

function makeDb(): { db: BillingDb; sqlite: Database } {
  const sqlite = new Database(':memory:')
  const migrationsDir = new URL('../migrations/', import.meta.url)
  for (const file of readdirSync(migrationsDir).filter(name => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(new URL(file, migrationsDir), 'utf8'))
  }

  const db: BillingDb = {
    prepare(query: string): BillingStatement {
      let bound: unknown[] = []
      const statement: BillingStatement = {
        bind(...values: unknown[]) {
          bound = values
          return statement
        },
        async first<T>() {
          return (sqlite.query(query).get(...(bound as never[])) ?? null) as T | null
        },
        async all<T>() {
          return { results: sqlite.query(query).all(...(bound as never[])) as T[] }
        },
        async run() {
          const result = sqlite.query(query).run(...(bound as never[]))
          return { success: true, meta: { changes: Number(result.changes) } }
        },
      }
      return statement
    },
  }
  return { db, sqlite }
}

section('Schema')
{
  const { sqlite } = makeDb()
  const tables = sqlite
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('payments', 'payment_ledger')")
    .all() as Array<{ name: string }>
  check('the D1 migration creates payments and payment_ledger',
    tables.map(row => row.name).sort().join(',') === 'payment_ledger,payments')
  const indexes = sqlite
    .query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'payments_idempotency_key_key'")
    .all() as Array<{ name: string }>
  check('the idempotency key has a unique index', indexes.length === 1)

  const triggers = sqlite
    .query("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN ('payment_ledger_no_update', 'payment_ledger_no_delete')")
    .all() as Array<{ name: string }>
  check('the ledger has both append-only triggers', triggers.length === 2)

  sqlite.query("INSERT INTO payments (id, status, amount, currency, refunded, version, idempotency_key, created_at, updated_at) VALUES ('pay_trigger', 'created', 100, 'USD', 0, 1, 'trigger-key', 1, 1)").run()
  sqlite.query("INSERT INTO payment_ledger (payment_id, seq, at, type, data) VALUES ('pay_trigger', 1, 1, 'payment.created', '{}')").run()
  let updateRefused = false
  let deleteRefused = false
  try {
    sqlite.query("UPDATE payment_ledger SET data = 'changed' WHERE payment_id = 'pay_trigger'").run()
  } catch {
    updateRefused = true
  }
  try {
    sqlite.query("DELETE FROM payment_ledger WHERE payment_id = 'pay_trigger'").run()
  } catch {
    deleteRefused = true
  }
  check('the database refuses a ledger update', updateRefused)
  check('the database refuses a ledger delete', deleteRefused)
}

section('Store conformance')
{
  const cases = storeConformance(() => createD1Store(makeDb().db))
  for (const testCase of cases) {
    try {
      await testCase.run()
      check(testCase.name, true)
    } catch (error) {
      check(testCase.name, false, error instanceof Error ? error.message : String(error))
    }
  }
}

section('D1 store round trip')
{
  const { db } = makeDb()
  const store = createD1Store(db)
  await store.insert({
    id: 'pay_round_trip',
    status: 'created',
    amount: money(1_299, 'USD'),
    refunded: money(0, 'USD'),
    version: 1,
    createdAt: 1_000,
    updatedAt: 1_000,
    idempotencyKey: 'round-trip-key',
    providerRef: 'pi_round_trip',
    metadata: { subject: 'chain:round-trip', plan: 'pro-lifetime' },
  })

  const found = await store.get('pay_round_trip')
  check('the payment round-trips money and status',
    found?.amount.amount === 1_299 && found.status === 'created')
  check('the payment round-trips the provider reference and metadata',
    found?.providerRef === 'pi_round_trip'
    && found.metadata?.subject === 'chain:round-trip'
    && found.metadata?.plan === 'pro-lifetime')
  const byKey = await store.findByIdempotencyKey('round-trip-key')
  check('the idempotency key resolves to the same payment', byKey?.id === found?.id)
}

section('Facade over the D1 store')
{
  const { db } = makeDb()
  const store = createD1Store(db)
  const payments = createPayments({
    store,
    provider: {
      async charge({ payment, idempotencyKey }) {
        check('the provider receives the payment and its idempotency key',
          payment.id === 'pay_facade' && idempotencyKey === 'pay_facade:charge')
        return { providerRef: 'pi_facade', status: 'succeeded' as const }
      },
    },
    now: () => 2_000,
    newId: () => 'pay_facade',
  })

  const created = await payments.create({
    amount: money(500, 'USD'),
    idempotencyKey: 'order-facade',
    metadata: { subject: 'chain:facade' },
  })
  const charged = await payments.charge(created.id)
  check('the facade moves the D1 payment to succeeded',
    charged.status === 'succeeded' && charged.providerRef === 'pi_facade')
  const ledger = (await payments.ledger(created.id)) as Array<{ type: string; seq: number }>
  check('the facade writes the expected ledger entries',
    ledger.map(entry => entry.type).join(',') === 'payment.created,payment.processing,payment.succeeded')
  check('the ledger sequence is 1..3', ledger.map(entry => entry.seq).join(',') === '1,2,3')
}

section('Concurrent ledger appends')
{
  const { db } = makeDb()
  const store = createD1Store(db)
  await store.insert({
    id: 'pay_append',
    status: 'created',
    amount: money(100, 'USD'),
    refunded: money(0, 'USD'),
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    idempotencyKey: 'append-key',
  })

  const entries = await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      store.append({ paymentId: 'pay_append', at: index, type: 'tick', data: { index } }),
    ),
  )
  const seqs = entries.map(entry => entry.seq).sort((a, b) => a - b)
  check('concurrent appends allocate unique, gapless sequences',
    seqs.every((seq, index) => seq === index + 1))
  check('the stored ledger has all 20 entries', (await store.ledger('pay_append')).length === 20)
}

if (failures.length > 0) {
  console.error(`\n\x1b[31mPAYMENTS SMOKE FAILED\x1b[0m — ${failures.length} failure(s)`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`\n\x1b[32mPAYMENTS SMOKE PASS\x1b[0m — ${passed} checks`)
