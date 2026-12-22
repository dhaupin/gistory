// A D1-backed PaymentStore for @creadev.org/payments.
//
// The payments core deliberately has no database dependency and no transaction
// requirement. D1 fits that port: unique indexes give the idempotency key its
// one winner, an optimistic UPDATE gives the version its conflict, and the
// ledger allocates seq per payment. The SQLite DDL lives in
// migrations/0012_payments.sql; the Postgres schema shipped by the package is
// a different dialect and is not applied here.

import {
  DuplicateIdempotencyKeyError,
  VersionConflictError,
  money,
  type LedgerEntry,
  type Payment,
  type PaymentStatus,
  type PaymentStore,
} from '@creadev.org/payments'
import type { BillingDb } from './store'

const APPEND_ATTEMPTS = 20

interface PaymentRow {
  id: string
  status: string
  amount_minor: number
  currency: string
  refunded_minor: number
  version: number
  idempotency_key: string
  provider_ref: string | null
  metadata: string | null
  created_at: number
  updated_at: number
}

interface LedgerRow {
  payment_id: string
  seq: number
  at: number
  type: string
  data: string | null
}

function affected(result: { changes?: number; meta?: { changes?: number } } | null | undefined): number {
  return Number(result?.meta?.changes ?? result?.changes ?? 0)
}

function parseMetadata(value: string | null): Record<string, string> | undefined {
  if (value == null || value === '') return undefined
  const parsed = JSON.parse(value) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('payment-store: metadata is not an object')
  }
  return Object.fromEntries(Object.entries(parsed).map(([key, item]) => [key, String(item)]))
}

function serializeMetadata(metadata: Readonly<Record<string, string>> | undefined): string | null {
  return metadata === undefined ? null : JSON.stringify(metadata)
}

function rowToPayment(row: PaymentRow | null): Payment | null {
  if (!row) return null
  const currency = String(row.currency)
  return {
    id: String(row.id),
    status: String(row.status) as PaymentStatus,
    amount: money(Number(row.amount_minor), currency),
    refunded: money(Number(row.refunded_minor ?? 0), currency),
    version: Number(row.version),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    idempotencyKey: String(row.idempotency_key),
    ...(row.provider_ref == null ? {} : { providerRef: String(row.provider_ref) }),
    ...(row.metadata == null ? {} : { metadata: parseMetadata(row.metadata) }),
  }
}

function parseData(value: string | null): unknown {
  return value == null ? null : JSON.parse(value)
}

function isUniqueConstraint(error: unknown): boolean {
  return /unique constraint failed|constraint failed/i.test(
    error instanceof Error ? error.message : String(error),
  )
}

export class D1PaymentStore implements PaymentStore {
  /** D1 writes are serialized; keep this store instance's appends in order too. */
  private appendTail: Promise<void> = Promise.resolve()

  constructor(private readonly db: BillingDb) {}

  async insert(payment: Payment): Promise<void> {
    try {
      await this.db
        .prepare(
          `INSERT INTO payments
             (id, status, amount_minor, currency, refunded_minor, version,
              idempotency_key, provider_ref, metadata, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        )
        .bind(
          payment.id,
          payment.status,
          payment.amount.amount,
          payment.amount.currency,
          payment.refunded.amount,
          payment.idempotencyKey,
          payment.providerRef ?? null,
          serializeMetadata(payment.metadata),
          payment.createdAt,
          payment.updatedAt,
        )
        .run()
    } catch (error) {
      // The unique index is the authority. A racing insert loses here and
      // replays the winner, exactly as the port describes.
      if (await this.findByIdempotencyKey(payment.idempotencyKey)) {
        throw new DuplicateIdempotencyKeyError(payment.idempotencyKey)
      }
      throw error
    }
  }

  async get(id: string): Promise<Payment | null> {
    const row = await this.db
      .prepare('SELECT * FROM payments WHERE id = ?')
      .bind(id)
      .first<PaymentRow>()
    return rowToPayment(row)
  }

  async findByIdempotencyKey(key: string): Promise<Payment | null> {
    const row = await this.db
      .prepare('SELECT * FROM payments WHERE idempotency_key = ?')
      .bind(key)
      .first<PaymentRow>()
    return rowToPayment(row)
  }

  async update(payment: Omit<Payment, 'version'>, expectedVersion: number): Promise<Payment> {
    const result = await this.db
      .prepare(
        `UPDATE payments
            SET status = ?, amount_minor = ?, currency = ?, refunded_minor = ?,
                provider_ref = ?, metadata = ?, updated_at = ?, version = version + 1
          WHERE id = ? AND version = ?`,
      )
      .bind(
        payment.status,
        payment.amount.amount,
        payment.amount.currency,
        payment.refunded.amount,
        payment.providerRef ?? null,
        serializeMetadata(payment.metadata),
        payment.updatedAt,
        payment.id,
        expectedVersion,
      )
      .run()

    if (affected(result) === 0) {
      const current = await this.get(payment.id)
      if (!current) throw new Error(`payment-store: ${payment.id} is not stored`)
      throw new VersionConflictError(payment.id, expectedVersion, current.version)
    }

    const stored = await this.get(payment.id)
    if (!stored) throw new Error(`payment-store: ${payment.id} disappeared after update`)
    return stored
  }

  append(entry: Omit<LedgerEntry, 'seq'>): Promise<LedgerEntry> {
    const run = this.appendTail.then(
      () => this.appendOnce(entry),
      () => this.appendOnce(entry),
    )
    this.appendTail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async appendOnce(entry: Omit<LedgerEntry, 'seq'>): Promise<LedgerEntry> {
    const data = entry.data === undefined ? null : JSON.stringify(entry.data)
    for (let attempt = 0; attempt < APPEND_ATTEMPTS; attempt++) {
      const next = await this.db
        .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM payment_ledger WHERE payment_id = ?')
        .bind(entry.paymentId)
        .first<{ seq: number }>()
      const seq = Number(next?.seq ?? 1)

      try {
        await this.db
          .prepare(
            'INSERT INTO payment_ledger (payment_id, seq, at, type, data) VALUES (?, ?, ?, ?, ?)',
          )
          .bind(entry.paymentId, seq, entry.at, entry.type, data)
          .run()
        return { ...entry, seq }
      } catch (error) {
        // Two appenders can read the same MAX before either writes. The
        // primary key makes one lose; re-read and try again.
        if (isUniqueConstraint(error) && attempt < APPEND_ATTEMPTS - 1) continue
        throw error
      }
    }
    throw new Error('payment-store: could not allocate a ledger sequence')
  }

  async ledger(paymentId: string): Promise<LedgerEntry[]> {
    const result = await this.db
      .prepare('SELECT payment_id, seq, at, type, data FROM payment_ledger WHERE payment_id = ? ORDER BY seq ASC')
      .bind(paymentId)
      .all<LedgerRow>()
    return result.results.map(row => ({
      paymentId: String(row.payment_id),
      seq: Number(row.seq),
      at: Number(row.at),
      type: String(row.type),
      data: parseData(row.data),
    }))
  }
}
