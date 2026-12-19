import type { BillingTier } from './plans'
import type {
  BillingLink,
  NormalizedBillingEvent,
  PlanGrant,
  PlanSource,
  PlanStatus,
} from './types'

export interface BillingStatement {
  bind(...values: unknown[]): BillingStatement
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  run(): Promise<{ success?: boolean; changes?: number; meta?: { changes?: number } }>
}

export interface BillingDb {
  prepare(query: string): BillingStatement
}

export interface AttachmentUsage {
  rows: number
  bytes: number
}

const PAST_DUE_GRACE_MS = 7 * 24 * 60 * 60 * 1000

function affected(result: { changes?: number; meta?: { changes?: number } } | null | undefined): number {
  return Number(result?.meta?.changes ?? result?.changes ?? 0)
}

function sourceForProvider(provider: string): PlanSource {
  if (provider === 'stripe') return 'stripe'
  if (provider === 'license') return 'license'
  return 'manual'
}

function normalizePlan(value: unknown): BillingTier {
  return value === 'pro' ? 'pro' : 'free'
}

function normalizeStatus(value: unknown): PlanStatus {
  if (value === 'past_due' || value === 'canceled') return value
  return 'active'
}

function rowToGrant(row: Record<string, unknown> | null): PlanGrant | null {
  if (!row) return null
  return {
    subject: String(row.subject),
    plan: normalizePlan(row.plan),
    source: (row.source === 'stripe' || row.source === 'license' || row.source === 'manual'
      ? row.source
      : 'default') as PlanSource,
    status: normalizeStatus(row.status),
    currentPeriodEnd: row.current_period_end == null ? null : Number(row.current_period_end),
    updatedAt: Number(row.updated_at) || 0,
  }
}

export async function getPlanGrant(db: BillingDb, subject: string): Promise<PlanGrant | null> {
  const row = await db
    .prepare(
      'SELECT subject, plan, source, status, current_period_end, updated_at FROM subject_plans WHERE subject = ?',
    )
    .bind(subject)
    .first<Record<string, unknown>>()
  return rowToGrant(row)
}

/**
 * The plan a subject is entitled to right now. A canceled plan keeps its paid
 * tier until the paid period ends; past-due plans get a bounded grace window.
 * A missing row falls back to the session token's tier for pre-billing data.
 */
export async function resolveTier(
  db: BillingDb,
  subject: string,
  fallback: BillingTier = 'free',
  now = Date.now(),
): Promise<BillingTier> {
  const grant = await getPlanGrant(db, subject)
  if (!grant) return fallback
  if (grant.plan !== 'pro') return 'free'
  if (grant.status === 'active') return 'pro'
  const end = grant.currentPeriodEnd
  if (grant.status === 'canceled') return end != null && end > now ? 'pro' : 'free'
  if (grant.status === 'past_due') {
    return end != null && end + PAST_DUE_GRACE_MS > now ? 'pro' : 'free'
  }
  return 'free'
}

export async function upsertPlanGrant(db: BillingDb, grant: PlanGrant): Promise<void> {
  await db
    .prepare(
      `INSERT INTO subject_plans
         (subject, plan, source, status, current_period_end, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(subject) DO UPDATE SET
         plan = excluded.plan,
         source = excluded.source,
         status = excluded.status,
         current_period_end = excluded.current_period_end,
         updated_at = excluded.updated_at
       WHERE excluded.updated_at >= subject_plans.updated_at`,
    )
    .bind(
      grant.subject,
      grant.plan,
      grant.source,
      grant.status,
      grant.currentPeriodEnd,
      grant.updatedAt,
    )
    .run()
}

export async function grantManualPlan(
  db: BillingDb,
  subject: string,
  plan: BillingTier,
  now = Date.now(),
): Promise<void> {
  await upsertPlanGrant(db, {
    subject,
    plan,
    source: 'manual',
    status: 'active',
    currentPeriodEnd: null,
    updatedAt: now,
  })
}

function newBillingAccountId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `acct_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}

export async function linkBillingSubjects(
  db: BillingDb,
  input: {
    subjects: string[]
    provider: string
    externalCustomerId?: string | null
    externalSubscriptionId?: string | null
    accountId?: string
    now?: number
  },
): Promise<BillingLink[]> {
  const now = input.now ?? Date.now()
  let accountId = input.accountId
  if (!accountId) {
    for (const subject of input.subjects) {
      const existing = await findBillingLink(db, { provider: input.provider, subject })
      if (existing) {
        accountId = existing.accountId
        break
      }
    }
  }
  accountId = accountId || newBillingAccountId()
  await db
    .prepare('INSERT OR IGNORE INTO billing_accounts (id, created_at) VALUES (?, ?)')
    .bind(accountId, now)
    .run()
  const links: BillingLink[] = []
  for (const subject of input.subjects) {
    const existing = await findBillingLink(db, { provider: input.provider, subject })
    await db
      .prepare(
        `INSERT INTO billing_links
           (account_id, subject, provider, external_customer_id, external_subscription_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(subject, provider) DO UPDATE SET
           account_id = excluded.account_id,
           external_customer_id = COALESCE(excluded.external_customer_id, billing_links.external_customer_id),
           external_subscription_id = COALESCE(excluded.external_subscription_id, billing_links.external_subscription_id),
           updated_at = excluded.updated_at`,
      )
      .bind(
        accountId,
        subject,
        input.provider,
        input.externalCustomerId ?? null,
        input.externalSubscriptionId ?? null,
        now,
      )
      .run()
    links.push({
      accountId,
      subject,
      provider: input.provider,
      externalCustomerId: input.externalCustomerId ?? existing?.externalCustomerId ?? null,
      externalSubscriptionId:
        input.externalSubscriptionId ?? existing?.externalSubscriptionId ?? null,
      updatedAt: now,
    })
  }
  return links
}

export async function linkBillingSubject(
  db: BillingDb,
  input: {
    subject: string
    provider: string
    externalCustomerId?: string | null
    externalSubscriptionId?: string | null
    accountId?: string
    now?: number
  },
): Promise<BillingLink> {
  const [link] = await linkBillingSubjects(db, { ...input, subjects: [input.subject] })
  return link
}

function rowToLink(row: Record<string, unknown> | null): BillingLink | null {
  if (!row) return null
  return {
    accountId: String(row.account_id),
    subject: String(row.subject),
    provider: String(row.provider),
    externalCustomerId: row.external_customer_id == null ? null : String(row.external_customer_id),
    externalSubscriptionId:
      row.external_subscription_id == null ? null : String(row.external_subscription_id),
    updatedAt: Number(row.updated_at) || 0,
  }
}

export async function findBillingLinks(
  db: BillingDb,
  input: { provider: string; subject?: string; customerId?: string; subscriptionId?: string },
): Promise<BillingLink[]> {
  let rows: Array<Record<string, unknown>> = []
  if (input.subject) {
    const result = await db
      .prepare(
        'SELECT account_id, subject, provider, external_customer_id, external_subscription_id, updated_at FROM billing_links WHERE subject = ? AND provider = ?',
      )
      .bind(input.subject, input.provider)
      .all<Record<string, unknown>>()
    rows = result.results
  } else if (input.subscriptionId) {
    const result = await db
      .prepare(
        'SELECT account_id, subject, provider, external_customer_id, external_subscription_id, updated_at FROM billing_links WHERE provider = ? AND external_subscription_id = ?',
      )
      .bind(input.provider, input.subscriptionId)
      .all<Record<string, unknown>>()
    rows = result.results
  }
  if (rows.length === 0 && input.customerId) {
    const result = await db
      .prepare(
        'SELECT account_id, subject, provider, external_customer_id, external_subscription_id, updated_at FROM billing_links WHERE provider = ? AND external_customer_id = ?',
      )
      .bind(input.provider, input.customerId)
      .all<Record<string, unknown>>()
    rows = result.results
  }
  return rows.map(row => rowToLink(row)).filter((link): link is BillingLink => link != null)
}

export async function findBillingLink(
  db: BillingDb,
  input: { provider: string; subject?: string; customerId?: string; subscriptionId?: string },
): Promise<BillingLink | null> {
  const [link] = await findBillingLinks(db, input)
  return link ?? null
}

/**
 * The customer link for a subject, falling back to a sibling subject on the
 * same billing account. A checkout that binds a chain and an account writes
 * both links; either subject must be able to open the same portal.
 */
export async function findBillingCustomerLink(
  db: BillingDb,
  input: { provider: string; subject: string },
): Promise<BillingLink | null> {
  const own = await findBillingLink(db, input)
  if (!own) return null
  if (own.externalCustomerId) return own
  const result = await db
    .prepare(
      'SELECT account_id, subject, provider, external_customer_id, external_subscription_id, updated_at FROM billing_links WHERE provider = ? AND account_id = ?',
    )
    .bind(input.provider, own.accountId)
    .all<Record<string, unknown>>()
  const links = result.results
    .map(row => rowToLink(row))
    .filter((link): link is BillingLink => link != null)
  return links.find(link => link.externalCustomerId) ?? own
}

export async function recordBillingEvent(
  db: BillingDb,
  input: { provider: string; eventId: string; payloadHash?: string; receivedAt?: number },
): Promise<boolean> {
  const result = await db
    .prepare(
      'INSERT OR IGNORE INTO billing_events (provider, event_id, payload_hash, received_at) VALUES (?, ?, ?, ?)',
    )
    .bind(input.provider, input.eventId, input.payloadHash ?? null, input.receivedAt ?? Date.now())
    .run()
  return affected(result) > 0
}

async function deleteBillingEvent(db: BillingDb, provider: string, eventId: string): Promise<void> {
  await db
    .prepare('DELETE FROM billing_events WHERE provider = ? AND event_id = ?')
    .bind(provider, eventId)
    .run()
}

async function applyBillingEvent(db: BillingDb, event: NormalizedBillingEvent): Promise<void> {
  const linked = await findBillingLinks(db, {
    provider: event.provider,
    customerId: event.externalCustomerId ?? undefined,
    subscriptionId: event.externalSubscriptionId ?? undefined,
  })
  const subjects = new Set<string>()
  if (event.subject) subjects.add(event.subject)
  if (event.chainId) subjects.add(`chain:${event.chainId}`)
  for (const link of linked) subjects.add(link.subject)
  if (subjects.size === 0) throw new Error('Billing event has no mapped subject')

  if ((event.subject || event.chainId) && (event.externalCustomerId || event.externalSubscriptionId)) {
    await linkBillingSubjects(db, {
      subjects: [...subjects],
      provider: event.provider,
      externalCustomerId: event.externalCustomerId ?? null,
      externalSubscriptionId: event.externalSubscriptionId ?? null,
      now: event.createdAt,
    })
  }

  const plan = event.type === 'license.granted' ? 'pro' : (event.plan ?? 'pro')
  const status: PlanStatus =
    event.type === 'subscription.canceled'
      ? 'canceled'
      : event.status ?? 'active'

  for (const subject of subjects) {
    const current = await getPlanGrant(db, subject)
    if (event.type === 'payment.failed') {
      if (!current) continue
      await upsertPlanGrant(db, {
        ...current,
        status: 'past_due',
        updatedAt: event.createdAt,
      })
      continue
    }
    await upsertPlanGrant(db, {
      subject,
      plan,
      source: event.type === 'license.granted' ? 'license' : sourceForProvider(event.provider),
      status,
      currentPeriodEnd:
        event.type === 'license.granted'
          ? null
          : event.currentPeriodEnd ??
            (event.type === 'subscription.canceled'
              ? current?.currentPeriodEnd ?? event.createdAt
              : null),
      updatedAt: event.createdAt,
    })
  }
}

/**
 * Apply provider events in order. The event row is written first so a
 * redelivered webhook is a no-op; if applying fails the row is removed so the
 * provider's retry can try again.
 */
export async function applyBillingEvents(
  db: BillingDb,
  events: NormalizedBillingEvent[],
): Promise<{ applied: number; duplicate: number }> {
  let applied = 0
  let duplicate = 0
  for (const event of events) {
    const fresh = await recordBillingEvent(db, {
      provider: event.provider,
      eventId: event.eventId,
      receivedAt: event.createdAt,
    })
    if (!fresh) {
      duplicate++
      continue
    }
    try {
      await applyBillingEvent(db, event)
      applied++
    } catch (error) {
      await deleteBillingEvent(db, event.provider, event.eventId)
      throw error
    }
  }
  return { applied, duplicate }
}

export async function readAttachmentUsage(
  db: BillingDb,
  chainId: string,
): Promise<AttachmentUsage> {
  const row = await db
    .prepare(
      'SELECT COUNT(*) AS c, COALESCE(SUM(size), 0) AS b FROM attachments WHERE chain_id = ?',
    )
    .bind(chainId)
    .first<{ c: number; b: number }>()
  return {
    rows: Number(row?.c) || 0,
    bytes: Number(row?.b) || 0,
  }
}
