// Guards: throttle, circuit breaking, and a small WAF for the /sync routes.
//
// Three separate concerns that all answer "what should this request not be
// allowed to do", kept in one module because they share the same vocabulary
// (policies, retry hints, guard responses) and the same failure mode: a guard
// that throws takes the sync down with it.
//
//   Throttle — fixed-window counters in D1. Bounds how *fast* a caller can
//              push/pull/handshake. `push` was already capped by SIZE
//              (MAX_PAYLOAD_BYTES) but not by RATE, so a device holding a valid
//              write secret could fill a chain as fast as the network allowed.
//              Every blob is a row that every other device must pull and try to
//              decrypt, so the cost lands on other people.
//
//   Breaker  — an in-isolate circuit breaker around D1. When the database is
//              down, every request that touches it fails slowly and expensively.
//              After N consecutive failures the breaker opens and requests are
//              refused immediately, so an outage is cheap instead of a pile of
//              timeouts. It is deliberately in-memory and per-isolate: the
//              breaker protects *this* isolate's connection pool, not a fleet,
//              and resetting it on a new isolate is harmless because it only
//              ever shortens the tail of an outage.
//
//   WAF      — cheap rejections that cost nothing when they pass: oversized
//              bodies, wrong content types, control characters in fields the
//              protocol says are base64/base64url, and prototype-pollution keys.
//              This is NOT a general SQL-injection defence — every statement in
//              the relay is already parameterised and no request field is ever
//              concatenated into SQL. It targets the two things that are true
//              here: requests that are not the protocol at all, and requests
//              big enough to be a denial-of-service.
//
// Every decision function in this file is pure so `sync:smoke` can test the
// exact rules without needing a running database to fail first.

import type { D1Database } from './sync'
import { CORS_HEADERS, MAX_BODY_BYTES, errorResponse } from './sync'

// --- Policies ---------------------------------------------------------------
//
// Limits are per (scope, subject) pair — a chain, a device, or a chain+device
// bucket. They are chosen to sit well above what the real client does and well
// below what a flood costs. The client's own debounce/coalescing is the first
// line of defence (see src/sync/qos.ts); these are the backstop for a client
// that ignores it, a loopback script, or an attacker.

export interface RatePolicy {
  /** Requests allowed per window. */
  limit: number
  /** Window length in ms. Fixed window: a client can burst across a boundary. */
  windowMs: number
}

export const POLICIES = {
  /**
   * One device pushing.
   *
   * Sized from the client's own debounce rather than from a guess about human
   * typing: `SyncQos` pushes at most once per `PUSH_DEBOUNCE_MS` (1.5s), so the
   * theoretical worst case for a user who keeps touching the app is ~40 pushes
   * a minute. The limit sits at 3x that so an ordinary client never sees a
   * throttle, while a runaway loop still hits it within seconds.
   */
  push: { limit: 120, windowMs: 60_000 },
  /**
   * A whole chain pushing, summed across devices. Higher than the per-device
   * limit on purpose: a legitimate chain of 4 devices should not have 3 of them
   * throttled because the 4th is spamming. This is the anti-junk-blob guard.
   */
  pushChain: { limit: 600, windowMs: 60_000 },
  /**
   * Pulls are cheap (an indexed range scan) and are how a device notices other
   * devices' edits, so this is the loosest limit of the data routes. One
   * `pull()` is up to 20 HTTP requests when paging, so the allowance has to
   * cover a paged sync plus the periodic and focus-driven refreshes. It exists
   * mainly to stop a pull loop from starving pushes of D1 time.
   */
  pull: { limit: 240, windowMs: 60_000 },
  /**
   * Handshakes write a row and are only done on setup / reconnect, so the limit
   * is tight. A tight limit here is the anti-enumeration guard: it makes
   * walking chain ids to discover which chains exist expensive.
   */
  handshake: { limit: 20, windowMs: 60_000 },
  /**
   * Repeated write-secret failures for one chain. This is the guess-the-secret
   * guard: the secret is 256 bits of base64url, so guessing is hopeless, but
   * this also throttles a wrong-pairing loop from burning D1 writes forever.
   * A MISSING or malformed secret is charged here too — omitting the field is
   * the cheapest possible flood, and it must not be free.
   */
  writeFailures: { limit: 20, windowMs: 60_000 },
  /**
   * One device writing attachment bytes (/sync/attach) or reading them.
   *
   * A save with images is at most 6 PUTs (MAX_ATTACHMENTS_PER_MESSAGE), and a
   * replication pass on boot is one GET per referenced-but-missing id — a few
   * dozen in a busy library. 120/min keeps an ordinary client throttle-free;
   * a loops hits it in under a minute of round-trips.
   */
  attach: { limit: 120, windowMs: 60_000 },
  /**
   * A whole chain talking attachment bytes, summed across devices. Same shape
   * as pushChain: protects the resource every device in the chain shares
   * (this table's rows) from one identity being throttled for the sins of
   * another.
   */
  attachChain: { limit: 600, windowMs: 60_000 },
  /**
   * Per-chain BYTE budget for attachment storage, per day. The same echo-loop
   * class push-chain-bytes exists for: two devices re-uploading the same
   * attachments at each other would pass every request counter while filling
   * D1 with pixels. 96MB/day mirrors the push budget; legitimate uploads are
   * a few MB at most. Charged after write auth, only for admitted writes.
   */
  attachChainBytes: { limit: 96_000_000, windowMs: 24 * 60 * 60_000 },
  /**
   * Wake fan-out per chain (background-sync step 4, labs/prd-sync.md).
   *
   * Every successful push triggers at most one wake per subscribed device;
   * a chain of 8 with all devices subscribed costs 7 wakes per push. The
   * per-device push limit already bounds how FAST a device can push (~40/min
   * worst case via SyncQos), so ~120 wakes/min per chain sits far above any
   * legitimate chain's ceiling while bounding a push-storm's ping cost to the
   * push services. Over-budget wakes are skipped, never queued: the catch-up
   * pull is the correctness net, and a skipped wake costs a few seconds, not
   * a lost change.
   */
  fanout: { limit: 120, windowMs: 60_000 },
  /**
   * Per-chain BYTE budget per day — the storage-cost backstop.
   *
   * Every other push guard counts REQUESTS; this one counts the `data` bytes
   * actually written, which is the resource the relay sells (full-state
   * snapshots are sizeable, so 24 pushes with 400 KB payloads can pass every
   * request-rate limit in a morning and still fill the database). Policy:
   * sits far above any legitimate day (the busiest real chain this app has
   * seen pushes a few MB/day; the runaway SW echo loop that filled 500 MB did
   * it in ~15 minutes) and far below what a day of a runaway loop costs.
   *
   * Scoped per chain, not per device, on purpose: an echo loop ping-pongs
   * between TWO devices, halving each device's share — a per-device byte
   * budget would be out-run by exactly the shape it is meant to stop.
   *
   * Charged only for admitted writes (a refused push costs nothing, same
   * rule as every other bucket), and a refusal is a 429 + Retry-After pause,
   * so a loop that eats the budget stalls itself rather than dying loudly —
   * the catch-up pull is the correctness net; nothing is lost.
   */
  pushChainBytes: { limit: 96_000_000, windowMs: 24 * 60 * 60_000 },
  /**
   * Per-IP backstop across ALL /sync routes, checked FIRST in `guardRoute`.
   * Every other bucket is keyed by a client-supplied id (deviceId, chainId),
   * so a flood that rotates identities gets a fresh budget per request. The
   * connecting IP is set by Cloudflare and cannot be rotated or spoofed by the
   * caller (inbound values are stripped). 1200/min sits far above any
   * legitimate client — the app debounces pushes to ~40/min per device and a
   * paged sync is ~20 requests, so even a small office behind one NAT is safe —
   * and far below what a flood costs in D1 operations. A missing header (unit
   * tests, `wrangler dev`) skips the bucket rather than guessing.
   */
  flood: { limit: 1200, windowMs: 60_000 },
  /**
   * One-time-secret routes. The per-IP flood bucket still runs first; these
   * buckets bound the work a single subject or secret id can ask for.
   */
  secretCreate: { limit: 30, windowMs: 60_000 },
  secretEnroll: { limit: 10, windowMs: 60_000 },
  /** Passkey options/verify are unauthenticated until the assertion lands. */
  passkeyOptions: { limit: 30, windowMs: 60_000 },
  passkeyVerify: { limit: 30, windowMs: 60_000 },
  passkeyLink: { limit: 10, windowMs: 60_000 },
  secretLink: { limit: 10, windowMs: 60_000 },
  secretSession: { limit: 20, windowMs: 60_000 },
  secretKey: { limit: 120, windowMs: 60_000 },
  secretClaim: { limit: 30, windowMs: 60_000 },
  secretPassword: { limit: 20, windowMs: 60_000 },
  secretStatus: { limit: 120, windowMs: 60_000 },
  secretRevoke: { limit: 30, windowMs: 60_000 },
  billingStatus: { limit: 120, windowMs: 60_000 },
  billingCheckout: { limit: 10, windowMs: 60_000 },
  billingPortal: { limit: 10, windowMs: 60_000 },
} as const satisfies Record<string, RatePolicy>

// Fixed windows need eviction or the table grows without bound. One bucket row
// per (scope, subject) pair; prune anything whose window closed long ago.
const PRUNE_AFTER_MS = 10 * 60_000

// The per-chain BYTE budgets are 24-hour windows, not one-minute request
// buckets. A single 10-minute horizon deleted their rows ten minutes in, so
// the "96MB/day" cap silently reset to 96MB per sweep — exactly the echo-loop
// defence this table exists for. Long-window buckets are kept for the whole
// window (plus a day of grace) and swept separately.
const LONG_WINDOW_SCOPES = ['push-chain-bytes', 'attach-chain-bytes'] as const
const LONG_WINDOW_KEEP_MS = 48 * 60 * 60_000
const LONG_WINDOW_KEY_MATCH = LONG_WINDOW_SCOPES.map(scope => `key LIKE '${scope}:%'`).join(' OR ')

/**
 * Bind a client-supplied identity to the connecting IP for read-only routes.
 *
 * A device id is public in every pull row, so a per-device bucket keyed by the
 * bare id is exhaustible by anyone who can read one. The IP is set by the edge
 * and cannot be chosen by the caller; combining them keeps one device's budget
 * separate from another caller using its id.
 */
export function scopedSubject(id: string, request?: Request): string {
  const ip = request ? clientIp(request) : ''
  return ip ? `${id}|${ip}` : id
}

// --- Throttle ---------------------------------------------------------------

export interface LimitRow {
  window_start: number
  count: number
}

export interface LimitDecision {
  /** Requests left in this window after this one. Never negative. */
  remaining: number
  /** The window this request lands in, for assertions and tests. */
  windowStart: number
}

export type LimitOutcome =
  | { ok: true; decision: LimitDecision }
  | { ok: false; retryAfterMs: number }

/**
 * Decide whether a request is allowed, given the stored row and a policy.
 *
 * A fixed window rather than a sliding log on purpose: a log would grow per
 * request and need a read-modify-write of every recent hit, and this throttle
 * is a backstop behind Cloudflare's edge rate limiting, not a billing meter.
 * The known consequence is that a caller can send `2 * limit` requests either
 * side of a boundary; the limits above are set so that is still far below the
 * cost of a real flood.
 *
 * Pure, and `now` is a parameter so the smoke test can step across window
 * boundaries without sleeping.
 */
export function evaluateLimit(
  row: LimitRow | null,
  policy: RatePolicy,
  now: number,
): LimitOutcome {
  // A window that has not started yet (`window_start` in the future) is treated
  // as absent, not as an open window. That case is real: these timestamps are
  // written by whichever Cloudflare PoP served the request, so a device can
  // legitimately see a window start a few seconds ahead of its own clock. If we
  // counted that as "inside the window", a row stored 10 minutes in the future
  // would refuse every request until real time caught up — a self-inflicted
  // outage for that chain that no amount of waiting in the client would fix.
  const usable =
    row !== null && now - row.window_start < policy.windowMs && row.window_start <= now

  if (!usable) {
    // Either the first ever hit, the previous window closed, or the stored
    // window is unusable: this request opens a fresh one and is always allowed.
    // Resetting the count here is also what stops a long flood from inflating
    // the stored count without bound.
    return {
      ok: true,
      decision: { remaining: Math.max(policy.limit - 1, 0), windowStart: now },
    }
  }

  // `row.count` is the number already spent in this window.
  if (row!.count >= policy.limit) {
    return {
      ok: false,
      retryAfterMs: Math.max(policy.windowMs - (now - row!.window_start), 1),
    }
  }

  return {
    ok: true,
    decision: {
      remaining: Math.max(policy.limit - row!.count - 1, 0),
      windowStart: row!.window_start,
    },
  }
}

/** Seconds, rounded up, for a `Retry-After` header. */
export function retryAfterSeconds(retryAfterMs: number): number {
  return Math.max(1, Math.ceil(retryAfterMs / 1000))
}

/**
 * Read a bucket's row, for assertions and for the failure-budget path.
 */
export async function readLimit(
  db: D1Database,
  scope: string,
  subject: string,
): Promise<LimitRow | null> {
  const row = await db
    .prepare('SELECT window_start, count FROM rate_limits WHERE key = ?')
    .bind(`${scope}:${subject}`)
    .first<LimitRow>()
  if (!row) return null
  return { window_start: Number(row.window_start), count: Number(row.count) }
}

/**
 * The retry hint for a refused request. The row is read only after the atomic
 * admission statement has already refused it, so this cannot admit anyone.
 */
async function limitDenied(
  db: D1Database,
  scope: string,
  subject: string,
  policy: RatePolicy,
  now: number,
): Promise<LimitOutcome> {
  const row = await readLimit(db, scope, subject)
  const inside =
    row !== null && row.window_start <= now && now - row.window_start < policy.windowMs
  return {
    ok: false,
    retryAfterMs: inside
      ? Math.max(policy.windowMs - (now - row!.window_start), 1)
      : 1,
  }
}

/**
 * Count this request against a bucket and report whether it is allowed.
 *
 * Admission and increment are ONE atomic conditional UPDATE. A SELECT followed
 * by a write looked atomic but was not: a concurrent burst could all read
 * count=0 and all be admitted, so the limit was exceeded by the burst size. The
 * UPDATE increments only while the current window still has room and matches no
 * row when it does not, so a refused request leaves the counter untouched.
 */
export async function consumeLimit(
  db: D1Database,
  scope: string,
  subject: string,
  policy: RatePolicy,
  now = Date.now(),
): Promise<LimitOutcome> {
  const key = `${scope}:${subject}`
  // Admission and increment are ONE atomic conditional UPDATE. A SELECT
  // followed by a write looked atomic but was not: a concurrent burst could
  // all read count=0 and all be admitted, so the limit was exceeded by the
  // burst size. The UPDATE's WHERE carries the decision; a denied request
  // matches no row and therefore leaves the counter untouched.
  //
  // The predicate is on a normal UPDATE rather than `ON CONFLICT ... DO UPDATE
  // ... WHERE`: the crashtest FakeD1 subset rejects a WHERE on the conflict
  // clause, and the adversarial campaign must exercise these exact statements.
  const update = () =>
    db
      .prepare(
        `UPDATE rate_limits
         SET count = CASE
               WHEN window_start <= ? AND ? - window_start < ? THEN count + 1
               ELSE 1 END,
             window_start = CASE
               WHEN window_start <= ? AND ? - window_start < ? THEN window_start
               ELSE ? END
         WHERE key = ?
           AND (window_start > ? OR ? - window_start >= ? OR count < ?)
         RETURNING count, window_start`,
      )
      .bind(
        now,
        now,
        policy.windowMs,
        now,
        now,
        policy.windowMs,
        now,
        key,
        now,
        now,
        policy.windowMs,
        policy.limit,
      )
      .first<LimitRow>()

  let row = await update()
  if (!row) {
    // No row means either "first request for this bucket" or "denied". The
    // INSERT OR IGNORE only creates the row; it never decides admission, so a
    // race between two first requests still resolves through the UPDATE above.
    // A denied bucket makes the INSERT a no-op and the retry still matches no
    // row, which is what tells limitDenied the counter is at its ceiling.
    await db
      .prepare(
        `INSERT OR IGNORE INTO rate_limits (key, window_start, count)
         VALUES (?, ?, 0)`,
      )
      .bind(key, now)
      .run()
    row = await update()
    if (!row) return limitDenied(db, scope, subject, policy, now)
  }

  const count = Number(row.count) || 0
  return {
    ok: true,
    decision: {
      remaining: Math.max(policy.limit - count, 0),
      windowStart: Number(row.window_start),
    },
  }
}

/**
 * Charge a WEIGHTED amount against a bucket — the byte-budget variant.
 *
 * Same conditional UPDATE and reset rule as `consumeLimit`; the only
 * difference is that one request can move the counter by more than 1, so the
 * stored `count` reads "units spent in this window" rather than requests.
 * The first charge of a window starts AT `units`, not 1.
 *
 * A denied request charges nothing, exactly like `consumeLimit`.
 */
export async function consumeLimitUnits(
  db: D1Database,
  scope: string,
  subject: string,
  policy: RatePolicy,
  units: number,
  now = Date.now(),
): Promise<LimitOutcome> {
  const safeUnits = Number.isFinite(units) ? Math.max(1, Math.floor(units)) : 1
  if (safeUnits > policy.limit) {
    return { ok: false, retryAfterMs: policy.windowMs }
  }
  const key = `${scope}:${subject}`
  // Same conditional UPDATE as consumeLimit, weighted by `units`. The WHERE
  // both admits and bounds the stored value, so a denied charge never advances
  // the counter.
  const update = () =>
    db
      .prepare(
        `UPDATE rate_limits
         SET count = CASE
               WHEN window_start <= ? AND ? - window_start < ? THEN count + ?
               ELSE ? END,
             window_start = CASE
               WHEN window_start <= ? AND ? - window_start < ? THEN window_start
               ELSE ? END
         WHERE key = ?
           AND (window_start > ? OR ? - window_start >= ? OR count + ? <= ?)
         RETURNING count, window_start`,
      )
      .bind(
        now,
        now,
        policy.windowMs,
        safeUnits,
        safeUnits,
        now,
        now,
        policy.windowMs,
        now,
        key,
        now,
        now,
        policy.windowMs,
        safeUnits,
        policy.limit,
      )
      .first<LimitRow>()

  let row = await update()
  if (!row) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO rate_limits (key, window_start, count)
         VALUES (?, ?, 0)`,
      )
      .bind(key, now)
      .run()
    row = await update()
    if (!row) return limitDenied(db, scope, subject, policy, now)
  }

  const count = Number(row.count) || 0
  return {
    ok: true,
    decision: {
      remaining: Math.max(policy.limit - count, 0),
      windowStart: Number(row.window_start),
    },
  }
}

/**
 * Charge a *rejected* request — a wrong write secret, say — to its own budget.
 *
 * Kept separate from `consumeLimit` because these are different kinds of thing:
 * a wrong secret is not a request the chain wanted to serve, so it must not
 * spend the caller's normal push allowance, but twenty of them a minute is
 * someone guessing. This deliberately does not touch the push bucket, so a
 * legitimate device that has one stale secret cannot be pushed below its own
 * limit by the attempts of a third party hammering the same chain.
 */
export async function chargeFailure(
  db: D1Database,
  scope: string,
  subject: string,
  policy: RatePolicy,
  now = Date.now(),
): Promise<LimitOutcome> {
  return consumeLimit(db, scope, subject, policy, now)
}

/**
 * Drop buckets whose window closed long ago. Cheap, safe to run often.
 *
 * Two statements, because the table holds two window lengths: the daily byte
 * budgets must not be pruned at the request-bucket horizon (that reset the
 * budget every ten minutes), while the per-minute buckets must still be
 * evicted promptly or a flood of fresh device ids grows the table forever.
 */
export async function pruneLimits(db: D1Database, now = Date.now()): Promise<void> {
  await db
    .prepare(
      `DELETE FROM rate_limits
       WHERE window_start < ? AND (${LONG_WINDOW_KEY_MATCH})`,
    )
    .bind(now - LONG_WINDOW_KEEP_MS)
    .run()
  await db
    .prepare(
      `DELETE FROM rate_limits
       WHERE window_start < ? AND NOT (${LONG_WINDOW_KEY_MATCH})`,
    )
    .bind(now - PRUNE_AFTER_MS)
    .run()
}

// --- Opportunistic sweep -----------------------------------------------------
//
// `pruneLimits` is cheap but not free, and running it on every request would
// tax the hot path for work that is never urgent. Sampling keeps the table at
// roughly (live buckets + PRUNE_SAMPLE) rows between sweeps without adding a
// second service to run it. The sampling matters because a bucket row is
// created by the FIRST request from a new subject, and the per-subject limits
// do not bound how many new subjects arrive: a flood of fresh device ids
// creates one `rate_limits` row per request, so without eviction the table
// grows with the flood.

const PRUNE_SAMPLE = 256
let admissionsSinceSweep = 0

/** Test seam: forget sweep bookkeeping so a test starts from a known state. */
export function resetLimitSweep(): void {
  admissionsSinceSweep = 0
}

/**
 * Whether this admitted request should also run `pruneLimits`.
 *
 * Internal bookkeeping, exported for the smoke test. Every Nth call is true;
 * the counter resets when it fires, so a long-lived isolate sweeps forever.
 */
export function shouldSweepLimits(): boolean {
  admissionsSinceSweep += 1
  if (admissionsSinceSweep < PRUNE_SAMPLE) return false
  admissionsSinceSweep = 0
  return true
}

// --- Circuit breaker --------------------------------------------------------

export type BreakerState = 'closed' | 'open'

export interface BreakerPolicy {
  /** Consecutive failures before the breaker opens. */
  failures: number
  /** How long the breaker stays open before allowing a trial request. */
  cooldownMs: number
}

export const BREAKER_POLICY: BreakerPolicy = { failures: 5, cooldownMs: 15_000 }

export interface BreakerVerdict {
  state: BreakerState
  /** Failures left before the breaker opens. Zero once it is open. */
  budget: number
  /** Populated when the breaker is open. */
  retryAfterMs: number
}

export const BREAKER_CLOSED: BreakerState = 'closed'

/**
 * Advance the breaker for one observed outcome.
 *
 * `budget` is passed in rather than tracked internally, which keeps this pure
 * and therefore walkable in a test: the caller owns the running count, this
 * function owns the rule about what to do with it.
 *
 * The open case matters. A failure while already open does NOT re-arm the
 * cooldown — otherwise a dead database under continuous traffic would keep
 * pushing `openedAt` forward and the breaker would never serve a trial request.
 * It would just refuse everything, forever.
 */
export function advanceBreaker(
  state: BreakerState,
  budget: number,
  outcome: 'success' | 'failure',
  policy: BreakerPolicy = BREAKER_POLICY,
): BreakerVerdict & { next: BreakerState } {
  if (outcome === 'success') {
    // Any success proves the dependency is healthy again, so the full budget is
    // restored. This is what stops a database that flaps from spending most of
    // its life open.
    return { state, next: 'closed', budget: policy.failures, retryAfterMs: 0 }
  }

  if (state === 'open') {
    return { state, next: 'open', budget: 0, retryAfterMs: 0 }
  }

  const left = budget - 1
  if (left <= 0) return { state, next: 'open', budget: 0, retryAfterMs: policy.cooldownMs }
  return { state, next: 'closed', budget: left, retryAfterMs: 0 }
}

/**
 * Whether the breaker currently allows a request, and for how long it must
 * wait if not. Time is injected for the same reason as `advanceBreaker`.
 */
export function breakerAllows(
  state: BreakerState,
  openedAt: number,
  policy: BreakerPolicy,
  now: number,
): BreakerVerdict {
  if (state === 'closed') {
    return { state, budget: policy.failures, retryAfterMs: 0 }
  }
  const elapsed = now - openedAt
  if (elapsed >= policy.cooldownMs) {
    // Cooldown served: let one request through to test whether D1 is back.
    return { state, budget: 0, retryAfterMs: 0 }
  }
  return { state, budget: 0, retryAfterMs: Math.max(policy.cooldownMs - elapsed, 1) }
}

/**
 * The relay's own breaker instance.
 *
 * Module scope = one per isolate, which is exactly the scope a circuit breaker
 * is correct at: it protects this isolate's database connection pool. A new
 * isolate starts closed and simply re-discovers an outage, which costs a few
 * failed requests and no correctness.
 *
 * D1 does not expose per-request error classification, so "failure" here means
 * "the database call threw". A caller that wants a guard for a narrower failure
 * class should count it into the breaker explicitly.
 */
let breakerState: BreakerState = BREAKER_CLOSED
let breakerBudget = BREAKER_POLICY.failures
let breakerOpenedAt = 0

export function breakerPeek(now = Date.now()): BreakerVerdict {
  const verdict = breakerAllows(breakerState, breakerOpenedAt, BREAKER_POLICY, now)
  // Report the live budget, not the policy default, so the number reflects
  // the failures actually seen so far.
  return breakerState === 'closed' ? { ...verdict, budget: breakerBudget } : verdict
}

export function breakerRecord(outcome: 'success' | 'failure', now = Date.now()): BreakerState {
  if (outcome === 'success') {
    // Any success proves the dependency is healthy again, so reset both the
    // budget and the cooldown — otherwise a database that flaps would spend
    // most of its time open.
    breakerBudget = BREAKER_POLICY.failures
    breakerOpenedAt = 0
    breakerState = 'closed'
    return breakerState
  }

  // While the cooldown is still running, failures are absorbed but change
  // nothing: not the timer, not the budget.
  if (breakerAllows(breakerState, breakerOpenedAt, BREAKER_POLICY, now).retryAfterMs > 0) {
    return breakerState
  }

  // Only reached when the breaker is closed, or open with its cooldown served
  // (the trial request). A failed trial re-opens from this instant.
  const transition = advanceBreaker(breakerState, breakerBudget, 'failure')
  breakerState = transition.next
  breakerBudget = transition.budget
  if (transition.next === 'open') breakerOpenedAt = now
  return breakerState
}

/** Test seam: forget any breaker state recorded so far. */
export function resetBreaker(): void {
  breakerState = BREAKER_CLOSED
  breakerBudget = BREAKER_POLICY.failures
  breakerOpenedAt = 0
}

// --- WAF --------------------------------------------------------------------

export { MAX_BODY_BYTES }

export type WafVerdict = { ok: true } | { ok: false; reason: string }

/**
 * Reject a request that is not shaped like the protocol.
 *
 * Deliberately conservative: it only rejects what is *structurally* impossible
 * for a legitimate client, so it cannot produce a false positive that blocks a
 * user's sync. Device names and the encrypted payload are passed through —
 * `data` is checked for size only, because it is opaque ciphertext by design.
 */
export function inspectBody(body: unknown, policy: { maxDataBytes: number }): WafVerdict {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, reason: 'Body must be a JSON object' }
  }

  // Prototype pollution: `__proto__`/`constructor` keys in a parsed body are a
  // way to make downstream merges do surprising things. No legitimate client
  // sends them at this level, so refuse rather than sanitise.
  const record = body as Record<string, unknown>
  const keys = Object.keys(record)
  for (const key of keys) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return { ok: false, reason: 'Body contains a forbidden key' }
    }

    // Control characters have no legitimate place in any field of this
    // protocol: chainId and writeSecret are base64url, deviceId is base64url,
    // `data` is base64 ciphertext, and deviceName is a short human label. A
    // NUL or a newline in any of them is either an attempt at log injection or
    // a request that is not this protocol at all.
    const value = record[key]
    if (typeof value === 'string' && hasControlChars(value)) {
      return { ok: false, reason: 'Body contains a control character' }
    }
  }

  // Reject an object whose declared field count is absurd. A JSON body of
  // `{"a":1,"b":1,...}` repeated a few million times is a cheap way to burn
  // parse time; the protocol has a handful of fields.
  if (Object.keys(record).length > 32) {
    return { ok: false, reason: 'Body has too many fields' }
  }

  const data = record.data
  if (data !== undefined && typeof data !== 'string') {
    return { ok: false, reason: 'Field "data" must be a string' }
  }
  if (typeof data === 'string' && data.length > policy.maxDataBytes) {
    return { ok: false, reason: 'Encrypted payload is too large' }
  }

  return { ok: true }
}

/**
 * `chainId`/`deviceId`/secret fields must not carry control characters. These
 * are matched against strict regexes elsewhere, so this is belt-and-braces for
 * the paths that only trim the value.
 */
export function hasControlChars(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001F\u007F]/.test(value)
}
// --- Guard responses --------------------------------------------------------

/**
 * 429 with a `Retry-After` header.
 *
 * The header is the part that matters: it is how a standards-compliant client
 * knows when to come back, and `src/sync/agent.ts` reads it to schedule its
 * backoff instead of guessing. The message is written for a human reading the
 * sync panel, so it says what happened and what to do, not just "rate limited".
 */
export function throttledResponse(retryAfterMs: number, message: string): Response {
  return new Response(JSON.stringify({ error: message, retryAfterMs }), {
    status: 429,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS,
      'Retry-After': String(retryAfterSeconds(retryAfterMs)),
      'X-RateLimit-Remaining': '0',
    },
  })
}

/**
 * 503 while the breaker is open.
 *
 * 503 (not 429) because the client should back off but this is not the caller's
 * fault, and `Retry-After` still tells it when to try again.
 */
export function breakerResponse(retryAfterMs: number): Response {
  return new Response(
    JSON.stringify({ error: 'Sync storage is temporarily unavailable', retryAfterMs }),
    {
      status: 503,
      headers: {
        'Content-Type': 'application/json',
        ...CORS_HEADERS,
        'Retry-After': String(retryAfterSeconds(retryAfterMs)),
      },
    },
  )
}

// --- The one call a route makes ---------------------------------------------

/**
 * The caller's connecting IP, from the one header a caller cannot control.
 * Cloudflare sets `CF-Connecting-IP` on every request it proxies and strips
 * any inbound value, so this cannot be rotated by a flood the way a deviceId
 * can. `X-Forwarded-For` is deliberately ignored — it is attacker-chosen. A
 * missing header (unit tests, `wrangler dev`) means "no IP bucket".
 */
export function clientIp(request?: Request): string | null {
  if (!request) return null
  const ip = request.headers.get('cf-connecting-ip')?.trim()
  return ip ? ip.slice(0, 64) : null
}

/**
 * Run the breaker and the per-IP flood bucket, in that order. Returns the
 * response to send when the request must be refused, or `{ ok: true }`.
 *
 * Split out from `guardRoute` for routes whose own bucket needs an
 * authenticated subject (the secrets routes): they must check the IP bucket
 * BEFORE the entitlement lookup, then pass `skipFlood: true` to avoid charging
 * the same request twice. `guardRoute` calls this itself for every other route.
 *
 * Breaker first because it is free: when the database is down the throttle's
 * own read would also fail, so checking the breaker first is what turns an
 * outage into a fast 503 instead of a slow pile of errors.
 *
 * Deliberately never throws. A guard that throws takes sync down with it, so
 * every failure path here degrades to "allow", and the route's own logic is
 * still the thing that decides. `guardRoute` is not a security boundary on its
 * own — write auth in `push.ts` is.
 */
export async function guardFlood(
  db: D1Database,
  request?: Request,
): Promise<{ ok: true } | { ok: false; response: Response }> {
  const verdict = breakerPeek()
  if (verdict.retryAfterMs > 0) {
    return { ok: false, response: breakerResponse(verdict.retryAfterMs) }
  }

  // The per-IP flood bucket, FIRST — before the route's own bucket. Identity
  // buckets are all keyed by client-supplied values, so this is the only guard
  // a rotating flood cannot walk around. See POLICIES.flood.
  const ip = clientIp(request)
  if (ip) {
    try {
      const flood = await consumeLimit(db, 'flood', ip, POLICIES.flood)
      if (!flood.ok) {
        return {
          ok: false,
          response: throttledResponse(
            flood.retryAfterMs,
            'Too many sync requests — slow down and try again shortly.',
          ),
        }
      }
    } catch {
      // D1 unavailable: degrade to allow and let the route's own work hit the
      // same wall — the breaker is what turns an outage into fast 503s.
    }
  }
  return { ok: true }
}

export async function guardRoute(
  db: D1Database,
  options: {
    scope: string
    subject: string
    policy: RatePolicy
    request?: Request
    /** The caller already ran `guardFlood` before auth; do not charge it twice. */
    skipFlood?: boolean
  },
): Promise<{ ok: true } | { ok: false; response: Response }> {
  // Breaker first even when the caller already checked the flood bucket: a
  // route that passed `skipFlood` must still get the fast 503 on an outage.
  const verdict = breakerPeek()
  if (verdict.retryAfterMs > 0) {
    return { ok: false, response: breakerResponse(verdict.retryAfterMs) }
  }

  if (!options.skipFlood) {
    const flood = await guardFlood(db, options.request)
    if (!flood.ok) return flood
  }

  try {
    const outcome = await consumeLimit(db, options.scope, options.subject, options.policy)
    if (!outcome.ok) {
      return {
        ok: false,
        response: throttledResponse(
          outcome.retryAfterMs,
          `Too many ${options.scope} requests — slow down and try again shortly.`,
        ),
      }
    }
  } catch {
    // If the throttle itself cannot run, do not fail the user's sync. The route
    // will hit the same broken database and record the failure against the
    // breaker, which is where it belongs.
    return { ok: true }
  }

  // Sampled eviction (see shouldSweepLimits). Runs only after an ADMITTED
  // request: a refusal means its bucket is hot, and this is maintenance, not
  // correctness. A failed sweep is swallowed — the throttle has already decided
  // to allow this request, and the next sampled one will retry the sweep.
  if (shouldSweepLimits()) {
    try {
      await pruneLimits(db)
    } catch {
      // ignored: the next sampled request retries
    }
  }

  return { ok: true }
}

/**
 * Wrap a route so an unexpected database error becomes a breaker failure.
 *
 * Without this, every route would need its own try/catch around every D1 call
 * purely to feed the breaker, and the ones that forgot would leave the breaker
 * starved of failures exactly when the database was down — the one situation it
 * exists for.
 *   * A thrown error means the storage layer itself failed: `push.ts`
   * already catches the specific errors it can describe, so this is the fallback
 * for the rest (and for a genuinely broken D1).
 *
 * The response is a 503 rather than a 500 because it is temporary and the
 * client should retry — which is precisely what `SyncQos` does with it.
 */
type RouteContext = {
  request: Request
  env: unknown
  params?: Record<string, string>
  /** Pages Functions extends the request lifetime with this; tests omit it. */
  waitUntil?: (promise: Promise<unknown>) => void
}

export function withBreaker(
  handler: (db: D1Database, context: RouteContext) => Promise<Response>,
  options: { maxBodyBytes?: number } = {},
): (context: RouteContext) => Promise<Response> {
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES
  return async (context) => {
    // Reject an oversized body on its declared length, before the handler runs.
    // Here because it is free and unconditional: every route goes through this,
    // so a new route cannot forget the cap the way a route can forget to call
    // `guardRoute`. `readJson` re-checks the real length for chunked requests
    // that declare nothing.
    const declared = Number(context.request.headers.get('content-length') ?? '0')
    if (Number.isFinite(declared) && declared > maxBodyBytes) {
      return errorResponse('Request body is too large', 413)
    }

    const db = (context.env as { GISTRY_DB?: D1Database } | undefined)?.GISTRY_DB ?? null
    if (!db) {
      // Missing binding is a configuration error, not an outage: it will not
      // fix itself, so charging it against the breaker would only ever delay
      // the (correct) 500 the route returns anyway.
      return errorResponse('Sync storage is not configured', 500)
    }

    try {
      const response = await handler(db, context)
      // A 500 the handler produced on purpose (e.g. "could not allocate a
      // sequence number") still means storage is not working. A 2xx is proof
      // it is: reset the consecutive-failure budget, otherwise four failures
      // spread across a healthy day would make the next one open the breaker.
      // 4xx is deliberately neutral — a validation refusal may never have
      // reached D1, so it is neither evidence of health nor of failure. 501 is
      // neutral for the same reason: it is a deliberate "this deployment does
      // not offer that capability", not a storage failure. Counting it would
      // let a manual-billing checkout open the breaker for every other route.
      if (response.status >= 500 && response.status !== 501) breakerRecord('failure')
      else if (response.status < 400) breakerRecord('success')
      return response
    } catch {
      breakerRecord('failure')
      return breakerResponse(BREAKER_POLICY.cooldownMs)
    }
  }
}
