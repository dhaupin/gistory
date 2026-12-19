#!/usr/bin/env node
// Zero-dependency maintenance for the Gistory D1 database.
//
// The relay is append-only by design, so three things grow forever without a
// periodic job: `rate_limits` buckets (one row per scope:subject ever seen),
// `blobs` (every push is a full-state snapshot), and test debris from
// `sync:live` (`live-test-*` chains have no delete endpoint to clean them up).
// This script is that periodic job. It runs:
//   • locally, against .wrangler state:      bun run db:maintain:local
//   • against the real database:             bun run db:maintain:remote
//                                            (needs wrangler.deploy.toml — the
//                                            daily GitHub workflow sets that up)
//   • report only, no writes:                append --status
//   • self-check on an in-memory database:   bun run db:maintain:check
//
// What it does, and why each rule is safe:
//
//   1. rate_limits — expired buckets are deleted, with TWO horizons. The
//      per-minute request buckets use the relay's own 10-minute sweep horizon
//      (guards.ts PRUNE_AFTER_MS + PRUNE_SAMPLE). The per-chain daily byte
//      budgets (push-chain-bytes / attach-chain-bytes) are 24-hour windows, so
//      they are kept for 48 hours; the old single horizon deleted them after
//      10 minutes, silently resetting the echo-loop defence. The job runs the
//      full sweep on a schedule instead of waiting for the Nth request.
//
//   2. blobs — per chain, only the most recent KEEP_BLOBS snapshots are kept.
//      Safe because every blob is a FULL state snapshot (including tombstones),
//      so any surviving snapshot is a complete restore point, and the client
//      jumps its watermark to `serverSeq` whenever a pull page comes back
//      empty (src/sync/agent.ts) — old sequence numbers disappearing costs a
//      device nothing. The newest blob per chain is ALWAYS kept even if the
//      chain is being abandoned: deleting it would leave a chain that cannot
//      be synced to or read from again.
//
//   3. live-test-* chains — created by scripts/live-sync.mjs on every run
//      (plus the `flood-*` device rows its throttle check registers). They
//      exist only to test the relay and are safe to remove whole: chains,
//      devices, blobs, and their rate-limit buckets together.
//
//   4. devices with last_seen older than --days (default 90) are dropped. A
//      device re-registers itself with one handshake, and nothing server-side
//      needs the row to exist: the pull filter compares device ids from the
//      request, not the table. Status lists at most 50 devices per chain, so
//      pruning ancient rows keeps that list honest too.
//
//   5. push_subscriptions last_seen older than --subs-days (default 30) are
//      dropped. The stamp is a confirmed successful wake (push-fanout.ts) or
//      a re-subscribe, and every app open re-posts the device's stored
//      target (src/sync/bg-sync.ts revalidateWakeTarget), so a row this old
//      belongs to a device that has neither been woken nor opened the app in
//      a month. Losing the row is cheap and self-healing: the device
//      re-subscribes from its own stored browser subscription on next open—the
//      only alternative, waking into a black hole forever, spends the chain's
//      fan budget every push.
//
// What it deliberately does NOT do:
//   • never deletes a real (non live-test) chain. The server cannot tell
//     "on holiday since March" from "abandoned", and guessing wrong destroys
//     the only server-side copy of someone's synced library.
//   • never touches the _migrations ledger, chains.push_hash, or devices on
//     live-test chains within their grace window (see below).
//
// live-test chains are only removed once BOTH of these hold:
//   • the chain's newest blob is older than LIVE_TEST_GRACE_DAYS (7), so a
//     test that just ran is never swept out from under a concurrent run; and
//   • the run that owns them says so — LIVE_TEST_MAX_AGE_DAYS (30) bounds how
//     long any debris can survive even if this job stops being scheduled.

import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const KEEP_BLOBS = 5
const STALE_DEVICE_DAYS = 90
const STALE_WAKE_DAYS = 30
const SECRET_METADATA_RETENTION_DAYS = 30
const SECRET_USAGE_RETENTION_DAYS = 90
const BILLING_EVENT_RETENTION_DAYS = 90
const PRUNE_HORIZON_MS = 10 * 60_000 // mirrors guards.ts PRUNE_AFTER_MS
// The daily byte budgets are 24h windows; mirrors guards.ts LONG_WINDOW_KEEP_MS.
const LONG_WINDOW_HORIZON_MS = 48 * 60 * 60_000
const LIVE_TEST_PREFIX = 'live-test-'
const LIVE_TEST_GRACE_DAYS = 7
const LIVE_TEST_MAX_AGE_DAYS = 30

const DAY_MS = 24 * 60 * 60 * 1000

function parseArgs(argv) {
  const remote = argv.includes('--remote')
  const local = argv.includes('--local')
  const check = argv.includes('--check')
  const statusOnly = argv.includes('--status')
  const census = argv.includes('--census')
  if (!check && remote === local) {
    console.error('  Pass exactly one of --local or --remote (or --check).')
    process.exit(2)
  }
  const daysIdx = argv.indexOf('--days')
  const keepIdx = argv.indexOf('--keep')
  const subsIdx = argv.indexOf('--subs-days')
  return {
    target: remote ? 'remote' : 'local',
    statusOnly,
    check,
    census,
    staleDeviceDays: daysIdx >= 0 ? Number(argv[daysIdx + 1]) || STALE_DEVICE_DAYS : STALE_DEVICE_DAYS,
    staleWakeDays: subsIdx >= 0 ? Number(argv[subsIdx + 1]) || STALE_WAKE_DAYS : STALE_WAKE_DAYS,
    keepBlobs: keepIdx >= 0 ? Number(argv[keepIdx + 1]) || KEEP_BLOBS : KEEP_BLOBS,
  }
}

/**
 * Run one SQL batch against the chosen target. Statements are separated by
 * ";\n-- statement --\n" so wrangler executes each separately and its JSON
 * output maps 1:1 to the statements — that is what makes D1's RETURNING
 * counts parseable below. Uses --command (not --file) so nothing is written
 * to disk, even in a temp directory.
 */
function execSql(target, statements, { file = false } = {}) {
  const args = ['--yes', 'wrangler', 'd1', 'execute', 'GISTRY_DB']
  if (target === 'remote') args.push('--remote', '--config', 'wrangler.deploy.toml')
  else args.push('--local')
  const batch = statements.join(';\n-- statement --\n')
  args.push(file ? `--file=${batch}` : `--command=${batch}`, '--json')
  let out
  try {
    out = execFileSync('npx', args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    })
  } catch (err) {
    // Wrangler's own stderr (the actual API error — 401/403 on a token that
    // can read but not write, a D1 outage, a version drift) used to die here
    // as an opaque 'Command failed' — two days of scheduled failures dug at
    // the wrong layer because of it. Surface the real text, loud, at cause.
    const stdoutSays = typeof err.stdout === 'string' ? err.stdout.trim().slice(-1200) : ''
    const stderrSays = typeof err.stderr === 'string' ? err.stderr.trim().slice(-1200) : ''
    const detail = [stderrSays && `stderr: ${stderrSays}`, stdoutSays && `stdout: ${stdoutSays}`]
      .filter(Boolean)
      .join(' | ')
    throw new Error(`wrangler d1 ${target} failed (exit ${err.status ?? 'unknown'}): ${detail || err.message}`, { cause: err })
  }
  // Wrangler prints its own progress lines around the JSON payload.
  const start = out.indexOf('[')
  const end = out.lastIndexOf(']')
  if (start < 0 || end < 0) throw new Error(`Unexpected wrangler output: ${out.slice(0, 400)}`)
  return JSON.parse(out.slice(start, end + 1))
}
// All deletes are guarded by this shape-check, which runs before any write in
// a real (non-check) target. If the database does not have exactly the relay's
// tables, this is not the database this script was written for — fail closed
// rather than DELETE against a guess.
function assertRelaySchema(tables) {
  const names = tables.map((t) => t.name || t.tablename || Object.values(t)[0]).sort()
  const required = ['_migrations', 'billing_accounts', 'billing_events', 'billing_links', 'blobs', 'chains', 'devices', 'passkey_challenges', 'passkey_link_codes', 'passkey_sessions', 'passkeys', 'push_subscriptions', 'rate_limits', 'secrets', 'secret_entitlements', 'secret_usage', 'subject_plans']
  for (const table of required) {
    if (!names.includes(table)) {
      throw new Error(`Table "${table}" is missing — not a Gistory relay database (found: ${names.join(', ')})`)
    }
  }
}

// --- Check mode: exercise the SQL against a real in-memory SQLite ----------

/** Same runtime detection as scripts/db-migrate.mjs: node:sqlite, else bun:sqlite. */
async function openSqlite() {
  try {
    const { DatabaseSync } = await import('node:sqlite')
    return new DatabaseSync(':memory:')
  } catch {
    const { Database } = await import('bun:sqlite')
    return new Database(':memory:')
  }
}

async function runCheck() {
  const db = await openSqlite()

  const migrationsDir = join(ROOT, 'migrations')
  const { readdirSync, readFileSync } = await import('node:fs')
  for (const f of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(migrationsDir, f), 'utf8'))
  }

  // A live-test chain that is old enough to sweep, with three blobs.
  const now = Date.now()
  db.prepare(
    `INSERT INTO chains (id, created_at, version) VALUES (?, ?, 1)`,
  ).run(`${LIVE_TEST_PREFIX}ancient`, now - 40 * DAY_MS)
  for (let i = 1; i <= 3; i++) {
    db.prepare(
      `INSERT INTO blobs (chain_id, seq, device_id, data, created_at) VALUES (?, ?, 'dev', 'x', ?)`,
    ).run(`${LIVE_TEST_PREFIX}ancient`, i, now - 40 * DAY_MS)
  }
  db.prepare(`INSERT INTO devices (id, chain_id, name, last_seen) VALUES ('ltdev', ?, 'LT', ?)`).run(
    `${LIVE_TEST_PREFIX}ancient`,
    now - 40 * DAY_MS,
  )

  // A live-test chain inside the grace window (a test that just ran).
  db.prepare(`INSERT INTO chains (id, created_at, version) VALUES (?, ?, 1)`).run(`${LIVE_TEST_PREFIX}fresh`, now)

  // A blobless live-test chain (handshake-only debris). MAX(created_at) over
  // its blobs is NULL — it must still be removed, judged by its own age.
  db.prepare(`INSERT INTO chains (id, created_at, version) VALUES (?, ?, 1)`).run(`${LIVE_TEST_PREFIX}bare`, now - 40 * DAY_MS)
  db.prepare(
    `INSERT INTO blobs (chain_id, seq, device_id, data, created_at) VALUES (?, 1, 'dev', 'x', ?)`,
  ).run(`${LIVE_TEST_PREFIX}fresh`, now)

  // A real chain with 8 old blobs; retention keeps the newest KEEP_BLOBS.
  db.prepare(`INSERT INTO chains (id, created_at, version) VALUES ('real-chain-01', ?, 1)`).run(now - 100 * DAY_MS)
  for (let i = 1; i <= 8; i++) {
    db.prepare(
      `INSERT INTO blobs (chain_id, seq, device_id, data, created_at) VALUES ('real-chain-01', ?, 'dev', 'x', ?)`,
    ).run(i, now - 100 * DAY_MS + i)
  }
  // Its newest blob must survive retention even though it is old.
  db.prepare(
    `INSERT INTO blobs (chain_id, seq, device_id, data, created_at) VALUES ('real-chain-01', 9, 'dev', 'x', ?)`,
  ).run(now - DAY_MS)
  // An ancient device row on a real chain.
  db.prepare(
    `INSERT INTO devices (id, chain_id, name, last_seen) VALUES ('ancient-dev', 'real-chain-01', 'Old', ?)`,
  ).run(now - STALE_DEVICE_DAYS * 2 * DAY_MS)

  // Wake targets on the real chain: one confirmed alive seconds before the
  // run (a successful wake re-stamps it), one silent for 40 days — past the
  // 30-day horizon of rule 5. Both live on a chain that survives everything
  // else, so the sub rule is the only thing that can touch them.
  db.prepare(
    `INSERT INTO push_subscriptions (chain_id, device_id, endpoint, p256dh, auth, created_at, last_seen)
     VALUES ('real-chain-01', 'wake-fresh', 'https://fcm.googleapis.com/fcm/send/fresh-target', ?, ?, ?, ?)`,
  ).run('K'.repeat(87), 'k'.repeat(43), now, now)
  db.prepare(
    `INSERT INTO push_subscriptions (chain_id, device_id, endpoint, p256dh, auth, created_at, last_seen)
     VALUES ('real-chain-01', 'wake-stale', 'https://fcm.googleapis.com/fcm/send/stale-target', ?, ?, ?, ?)`,
  ).run('K'.repeat(87), 'k'.repeat(43), now - 90 * DAY_MS, now - 40 * DAY_MS)

  // Secret metadata: an old tombstone (safe to drop), a fresh tombstone, and a
  // live active row (never touched). The usage ledger and entitlements each get
  // one side of their horizon.
  const insertSecret = db.prepare(
    `INSERT INTO secrets
       (id, object_key, payload, size, key_check, wrapped_key, password_required,
        creator_subject, status, version, created_at, expires_at, claimed_at, payload_deleted_at)
     VALUES (?, ?, NULL, 12, ?, ?, 0, 'device:maintain', ?, 1, ?, NULL, ?, ?)`,
  )
  insertSecret.run('secret-old', 'secrets/old', 'a'.repeat(64), 'a'.repeat(20) + '.' + 'b'.repeat(20), 'claimed', now - 50 * DAY_MS, now - 40 * DAY_MS, now - 40 * DAY_MS)
  insertSecret.run('secret-fresh', 'secrets/fresh', 'a'.repeat(64), 'a'.repeat(20) + '.' + 'b'.repeat(20), 'claimed', now - 2 * DAY_MS, now - DAY_MS, now)
  insertSecret.run('secret-live', 'secrets/live', 'a'.repeat(64), 'a'.repeat(20) + '.' + 'b'.repeat(20), 'active', now, null, null)
  db.prepare(`INSERT INTO secret_entitlements (token_hash, subject, tier, created_at, expires_at) VALUES ('old-token', 'device:maintain', 'free', ?, ?)`).run(now - 40 * DAY_MS, now - 40 * DAY_MS)
  db.prepare(`INSERT INTO secret_entitlements (token_hash, subject, tier, created_at, expires_at) VALUES ('fresh-token', 'device:maintain', 'free', ?, ?)`).run(now, now + DAY_MS)
  db.prepare(`INSERT INTO secret_usage (subject, bytes, created_at) VALUES ('device:maintain', 12, ?)`).run(now - 100 * DAY_MS)
  db.prepare(`INSERT INTO secret_usage (subject, bytes, created_at) VALUES ('device:maintain', 12, ?)`).run(now)
  db.prepare(`INSERT INTO billing_events (provider, event_id, payload_hash, received_at) VALUES ('stripe', 'old-event', NULL, ?)`).run(now - 100 * DAY_MS)
  db.prepare(`INSERT INTO billing_events (provider, event_id, payload_hash, received_at) VALUES ('stripe', 'fresh-event', NULL, ?)`).run(now)

  // Rate-limit rows: one long-expired, one current, and the two daily byte
  // budgets on each side of their own 48h horizon. A one-hour-old byte bucket
  // is LIVE (the 24h budget is still counting) and must survive; a 49-hour-old
  // one is expired. The old single 10-minute horizon deleted both, resetting
  // the 96MB/day cap on every sweep.
  const insertLimit = db.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)')
  insertLimit.run('push:stale', 1)
  insertLimit.run('push:live', now)
  insertLimit.run('push-chain-bytes:recent', now - 60 * 60_000)
  insertLimit.run('push-chain-bytes:ancient', now - 49 * 60 * 60_000)
  insertLimit.run('attach-chain-bytes:recent', now - 60 * 60_000)
  insertLimit.run('attach-chain-bytes:ancient', now - 49 * 60 * 60_000)

  // Passkey challenges, sessions, and link codes are short-lived bearer rows.
  // One of each on either side of the expiry horizon proves rule 9 without
  // touching the passkey identity itself.
  db.prepare(
    `INSERT INTO passkey_challenges (id, challenge, kind, created_at, expires_at) VALUES ('old-challenge', 'c', 'login', ?, ?)`,
  ).run(now - 10 * 60_000, now - 5 * 60_000)
  db.prepare(
    `INSERT INTO passkey_challenges (id, challenge, kind, created_at, expires_at) VALUES ('fresh-challenge', 'c', 'login', ?, ?)`,
  ).run(now, now + 5 * 60_000)
  db.prepare(
    `INSERT INTO passkey_sessions (token_hash, credential_id, created_at, expires_at) VALUES ('old-session', 'credential', ?, ?)`,
  ).run(now - 10 * 60_000, now - 5 * 60_000)
  db.prepare(
    `INSERT INTO passkey_sessions (token_hash, credential_id, created_at, expires_at) VALUES ('fresh-session', 'credential', ?, ?)`,
  ).run(now, now + 5 * 60_000)
  db.prepare(
    `INSERT INTO passkey_link_codes (token_hash, account_id, created_at, expires_at) VALUES ('old-link', 'account', ?, ?)`,
  ).run(now - 10 * 60_000, now - 5 * 60_000)
  db.prepare(
    `INSERT INTO passkey_link_codes (token_hash, account_id, created_at, expires_at) VALUES ('fresh-link', 'account', ?, ?)`,
  ).run(now, now + 5 * 60_000)

  const counts = () => {
    const q = (sql) => db.prepare(sql).get().n
    return {
      chains: q('SELECT COUNT(*) AS n FROM chains'),
      blobs: q('SELECT COUNT(*) AS n FROM blobs'),
      devices: q('SELECT COUNT(*) AS n FROM devices'),
      rate_limits: q('SELECT COUNT(*) AS n FROM rate_limits'),
      push_subscriptions: q('SELECT COUNT(*) AS n FROM push_subscriptions'),
      passkey_challenges: q('SELECT COUNT(*) AS n FROM passkey_challenges'),
      passkey_link_codes: q('SELECT COUNT(*) AS n FROM passkey_link_codes'),
      passkey_sessions: q('SELECT COUNT(*) AS n FROM passkey_sessions'),
    }
  }
  const before = counts()
  const report = maintenanceSql({
    now,
    keepBlobs: KEEP_BLOBS,
    staleDeviceDays: STALE_DEVICE_DAYS,
    staleWakeDays: STALE_WAKE_DAYS,
  })
  for (const stmt of report.statements) db.exec(stmt)
  const after = counts()

  let failed = 0
  const expect = (name, cond, detail) => {
    if (cond) console.log(`  \x1b[32m✓\x1b[0m ${name}`)
    else {
      failed++
      console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`)
    }
  }

  expect(
    'the fixture starts with debris to clean (4 chains, 13 blobs)',
    before.chains === 4 && before.blobs === 13,
    JSON.stringify(before),
  )
  expect('the blobless live-test chain is removed too (NULL MAX trap)',
    db.prepare(`SELECT COUNT(*) AS n FROM chains WHERE id = '${LIVE_TEST_PREFIX}bare'`).get().n === 0)
  expect('the ancient live-test chain is removed', after.chains === 2, `${before.chains} -> ${after.chains}`)
  expect('the live-test chain inside the grace window survives',
    db.prepare(`SELECT COUNT(*) AS n FROM chains WHERE id = '${LIVE_TEST_PREFIX}fresh'`).get().n === 1)
  expect('blob retention keeps exactly KEEP_BLOBS of the real chain',
    db.prepare(`SELECT COUNT(*) AS n FROM blobs WHERE chain_id = 'real-chain-01'`).get().n === KEEP_BLOBS)
  expect(
    'retention kept the right snapshots (seq 5..9 of real-chain-01)',
    db.prepare(`SELECT COUNT(*) AS n FROM blobs WHERE chain_id = 'real-chain-01' AND seq BETWEEN 5 AND 9`).get().n === KEEP_BLOBS,
  )
  expect(
    'retention never touches another chain\'s newest blob (the regression)',
    db.prepare(`SELECT COUNT(*) AS n FROM blobs WHERE chain_id = '${LIVE_TEST_PREFIX}fresh'`).get().n === 1,
  )
  expect('the ancient live-test chain\'s blobs and device are gone with it',
    db.prepare(`SELECT COUNT(*) AS n FROM blobs WHERE chain_id = '${LIVE_TEST_PREFIX}ancient'`).get().n === 0 &&
      db.prepare(`SELECT COUNT(*) AS n FROM devices WHERE id = 'ltdev'`).get().n === 0)
  expect('stale request-rate buckets are swept', after.rate_limits === 3, `${before.rate_limits} -> ${after.rate_limits}`)
  expect('current request-rate buckets survive', db.prepare(`SELECT COUNT(*) AS n FROM rate_limits WHERE key = 'push:live'`).get().n === 1)
  expect(
    'a live daily byte budget survives the sweep (the echo-loop reset)',
    db.prepare(`SELECT COUNT(*) AS n FROM rate_limits WHERE key IN ('push-chain-bytes:recent', 'attach-chain-bytes:recent')`).get().n === 2,
  )
  expect(
    'an expired daily byte budget is swept',
    db.prepare(`SELECT COUNT(*) AS n FROM rate_limits WHERE key IN ('push-chain-bytes:ancient', 'attach-chain-bytes:ancient')`).get().n === 0,
  )
  expect('ancient device rows on real chains are dropped',
    db.prepare(`SELECT COUNT(*) AS n FROM devices WHERE id = 'ancient-dev'`).get().n === 0)
  expect('the long-silent wake target is swept',
    db.prepare(`SELECT COUNT(*) AS n FROM push_subscriptions WHERE endpoint LIKE '%stale-target'`).get().n === 0)
  expect('the freshly-stamped wake target survives',
    db.prepare(`SELECT COUNT(*) AS n FROM push_subscriptions WHERE endpoint LIKE '%fresh-target'`).get().n === 1)
  expect('old secret metadata tombstones are swept',
    db.prepare(`SELECT COUNT(*) AS n FROM secrets WHERE id = 'secret-old'`).get().n === 0)
  expect('fresh tombstones and live secrets survive',
    db.prepare(`SELECT COUNT(*) AS n FROM secrets WHERE id IN ('secret-fresh', 'secret-live')`).get().n === 2)
  expect('expired secret entitlements are swept',
    db.prepare(`SELECT COUNT(*) AS n FROM secret_entitlements WHERE token_hash = 'old-token'`).get().n === 0)
  expect('live secret entitlements survive',
    db.prepare(`SELECT COUNT(*) AS n FROM secret_entitlements WHERE token_hash = 'fresh-token'`).get().n === 1)
  expect('old usage ledger rows are swept',
    db.prepare(`SELECT COUNT(*) AS n FROM secret_usage WHERE created_at < ?`).get(now - 90 * DAY_MS).n === 0)
  expect('current usage ledger rows survive',
    db.prepare(`SELECT COUNT(*) AS n FROM secret_usage WHERE created_at >= ?`).get(now - DAY_MS).n === 1)
  expect('old billing events are swept',
    db.prepare(`SELECT COUNT(*) AS n FROM billing_events WHERE event_id = 'old-event'`).get().n === 0)
  expect('fresh billing events survive',
    db.prepare(`SELECT COUNT(*) AS n FROM billing_events WHERE event_id = 'fresh-event'`).get().n === 1)
  expect('expired passkey challenges, sessions, and link codes are swept',
    db.prepare(`SELECT COUNT(*) AS n FROM passkey_challenges WHERE id = 'old-challenge'`).get().n === 0 &&
      db.prepare(`SELECT COUNT(*) AS n FROM passkey_sessions WHERE token_hash = 'old-session'`).get().n === 0 &&
      db.prepare(`SELECT COUNT(*) AS n FROM passkey_link_codes WHERE token_hash = 'old-link'`).get().n === 0)
  expect('fresh passkey challenges, sessions, and link codes survive',
    db.prepare(`SELECT COUNT(*) AS n FROM passkey_challenges WHERE id = 'fresh-challenge'`).get().n === 1 &&
      db.prepare(`SELECT COUNT(*) AS n FROM passkey_sessions WHERE token_hash = 'fresh-session'`).get().n === 1 &&
      db.prepare(`SELECT COUNT(*) AS n FROM passkey_link_codes WHERE token_hash = 'fresh-link'`).get().n === 1)

  // --- Hostile knob values (the workflow_dispatch edge) ---------------------
  // --keep/--days come from CLI flags and a manual dispatch input. They are
  // quoted, so the shell cannot be injected — the risk is a NEGATIVE number
  // sailing through `Number(x) || default` (truthy!) into the SQL, where
  // `rn > -1` matches every blob of every chain. Run the hostile statements
  // last: they mutate the fixture, but every earlier check is already done.
  const fresh = maintenanceSql({ now, keepBlobs: -1, staleDeviceDays: -1, staleWakeDays: -1 })
  expect('hostile knobs are clamped in the generated SQL (no negative bounds)',
    !fresh.statements.join('\n').match(/> -\d/),
    fresh.statements.find((s) => s.includes('rn >'))?.slice(-120))

  db.prepare(
    `INSERT INTO devices (id, chain_id, name, last_seen) VALUES ('recent-dev', 'real-chain-01', 'New', ?)`,
  ).run(now)
  const staleDelete = fresh.statements.find((s) => s.startsWith('DELETE FROM devices') && s.includes('last_seen'))
  db.exec(staleDelete)
  expect('a negative device horizon does not delete current device rows',
    db.prepare(`SELECT COUNT(*) AS n FROM devices WHERE id = 'recent-dev'`).get().n === 1)

  const retentionDelete = fresh.statements.find((s) => s.startsWith('DELETE FROM blobs') && s.includes('rn >'))
  db.exec(retentionDelete)
  expect('a negative keep count still keeps the newest snapshot of every chain',
    db.prepare(`SELECT COUNT(*) AS n FROM blobs WHERE chain_id = 'real-chain-01' AND seq = 9`).get().n === 1)

  // A negative wake horizon clamps to the default — unlike `last_seen <
  // now+X` nonsense, the clamp alone must keep the fresh row alive.
  const wakeDelete = fresh.statements.find((s) => s.startsWith('DELETE FROM push_subscriptions'))
  db.exec(wakeDelete)
  expect('a negative subs horizon does not delete current wake targets',
    db.prepare(`SELECT COUNT(*) AS n FROM push_subscriptions WHERE endpoint LIKE '%fresh-target'`).get().n === 1,
    wakeDelete?.slice(-100))

  const fractional = maintenanceSql({ now, keepBlobs: 2.9, staleDeviceDays: 1.5, staleWakeDays: 2.9 })
  expect('fractional knobs floor to whole rows',
    fractional.statements.some((s) => s.includes('rn > 2')) &&
      fractional.statements.some((s) => s.includes(`last_seen < ${now - 1 * DAY_MS}`)))
  expect('the subs horizon floors too',
    fractional.statements.some((s) => s.startsWith('DELETE FROM push_subscriptions') &&
      s.includes(`last_seen < ${now - 2 * DAY_MS}`)))

  console.log('')
  if (failed) {
    console.log(`\x1b[31m${failed} maintenance check(s) failed.\x1b[0m`)
    process.exit(1)
  }
  console.log('\x1b[32mMaintenance SQL verified against the real schema on in-memory SQLite.\x1b[0m')
}

// --- The SQL, as data, so check mode and real runs cannot drift -------------

export function maintenanceSql({ now, keepBlobs, staleDeviceDays, staleWakeDays }) {
  // Clamp the caller-controlled knobs before they reach the SQL. They
  // arrive from CLI flags and a workflow_dispatch input, so a typo must
  // degrade to "safe", never to "delete everything": `rn > -1` would wipe
  // every chain's blobs — the only server-side copy of the data — and a
  // negative device horizon would drop every device row. 0 and non-numeric
  // fall back to the defaults (the `||` below), negatives clamp to the
  // smallest safe value, and fractions floor to a whole number of snapshots.
  const keep = Math.max(1, Math.floor(Number(keepBlobs) || KEEP_BLOBS))
  const staleDays = Math.max(1, Math.floor(Number(staleDeviceDays) || STALE_DEVICE_DAYS))
  const wakeDays = Math.max(1, Math.floor(Number(staleWakeDays) || STALE_WAKE_DAYS))

  const statements = []
  const report = []

  // Each rule is built from ONE WHERE fragment used for both the DELETE and
  // its dry-run COUNT — so `--status` reports exactly what `--apply` would
  // delete, and the two can never drift apart.
  const pushRule = (table, where, label) => {
    statements.push(`DELETE FROM ${table} WHERE ${where}`)
    report.push({ label, sql: `SELECT COUNT(*) AS n FROM ${table} WHERE ${where}` })
  }

  // 1a. rate_limits: the per-chain daily byte budgets are 24h windows. Keep
  // them for 48h so the sweep can never reset a live day's budget; a bucket
  // older than that belongs to a chain with no writes in two days.
  pushRule(
    'rate_limits',
    `window_start < ${now - LONG_WINDOW_HORIZON_MS}
       AND (key LIKE 'push-chain-bytes:%' OR key LIKE 'attach-chain-bytes:%')`,
    'expired daily byte-budget buckets',
  )

  // 1b. rate_limits: every per-minute request bucket uses the short horizon.
  pushRule(
    'rate_limits',
    `window_start < ${now - PRUNE_HORIZON_MS}
       AND key NOT LIKE 'push-chain-bytes:%'
       AND key NOT LIKE 'attach-chain-bytes:%'`,
    'expired request-rate buckets',
  )

  // 2. blobs: keep the newest `keepBlobs` per chain.
  //    The newest blob is covered by the same rule because the ranking is
  //    oldest-first — the newest `keepBlobs` rows are always inside the keep
  //    set, so "always keep the newest snapshot" needs no special case.
  //    The outer DELETE must match (chain_id, seq) as a ROW: seq is only
  //    unique per chain, so `WHERE seq IN (...)` would delete one chain's
  //    victims from EVERY chain — including the newest blob of a quiet chain.
  const retention = `(chain_id, seq) IN (
  SELECT chain_id, seq FROM (
    SELECT chain_id, seq, ROW_NUMBER() OVER (
      PARTITION BY chain_id ORDER BY seq DESC
    ) AS rn FROM blobs
  ) WHERE rn > ${keep}
)`
  pushRule('blobs', retention, `blobs beyond the newest ${keep} per chain`)

  // 3. live-test chains: past the per-run grace AND the absolute age bound.
  //    Chains first (their children would otherwise dangle), then children.
  // COALESCE matters: a chain with NO blobs (handshake-only debris — a
  // chain-creation flood makes nothing else) has MAX(created_at) = NULL, and
  // NULL < cutoff is NULL, so the row would survive forever. Fall back to the
  // chain's own creation time.
  const liveTestChainsGone = `id LIKE '${LIVE_TEST_PREFIX}%'
  AND COALESCE((SELECT MAX(created_at) FROM blobs WHERE blobs.chain_id = chains.id), chains.created_at) < ${now - LIVE_TEST_GRACE_DAYS * DAY_MS}
  AND created_at < ${now - LIVE_TEST_MAX_AGE_DAYS * DAY_MS}`
  statements.push(`DELETE FROM chains WHERE ${liveTestChainsGone}`)
  report.push({ label: 'live-test chains past grace + age', sql: `SELECT COUNT(*) AS n FROM chains WHERE ${liveTestChainsGone}` })
  pushRule(
    'devices',
    `chain_id LIKE '${LIVE_TEST_PREFIX}%'
  AND chain_id NOT IN (SELECT id FROM chains)`,
    'devices of removed live-test chains',
  )
  pushRule(
    'blobs',
    `chain_id LIKE '${LIVE_TEST_PREFIX}%'
  AND chain_id NOT IN (SELECT id FROM chains)`,
    'blobs of removed live-test chains',
  )

  // 4. Stale device rows on real chains (live-test devices went with #3).
  pushRule(
    'devices',
    `last_seen < ${now - staleDays * DAY_MS}
  AND chain_id NOT LIKE '${LIVE_TEST_PREFIX}%'`,
    `devices unseen for ${staleDays} days`,
  )

  // 5. Stale wake targets — push_subscriptions rows no successful wake has
  //    stamped within wakeDays. Failed wakes do NOT stamp (the staleness is
  //    the signal), and every app open re-posts the stored target, so a row
  //    this old is a device that has neither been woken nor opened the app
  //    in a month. Applied AFTER the live-test child rules so any sub row on
  //    a removed chain is already gone.
  pushRule(
    'push_subscriptions',
    `last_seen < ${now - wakeDays * DAY_MS}`,
    `wake targets unseen for ${wakeDays} days`,
  )

  // 6. Secret metadata tombstones. The payload sweep route runs first and
  //    marks payload_deleted_at; a row without that mark may still own bytes
  //    in R2, so it is never removed here. Thirty days is the same retention
  //    the creator desk uses for receipts.
  pushRule(
    'secrets',
    `payload_deleted_at IS NOT NULL
  AND COALESCE(claimed_at, expires_at, created_at) < ${now - SECRET_METADATA_RETENTION_DAYS * DAY_MS}`,
    `secret metadata older than ${SECRET_METADATA_RETENTION_DAYS} days`,
  )

  // 7. Expired bearer tokens. An entitlement is reissued by one enroll/session
  //    call, so an expired row has no value.
  pushRule('secret_entitlements', `expires_at < ${now}`, 'expired secret entitlements')

  // 9. Passkey challenges, sessions, and link codes are bearer rows with a
  //    five-minute life. Every options/issue call also prunes expired rows, so
  //    this is the no-traffic backstop rather than the primary cleanup.
  pushRule('passkey_challenges', `expires_at < ${now}`, 'expired passkey challenges')
  pushRule('passkey_sessions', `expires_at < ${now}`, 'expired passkey sessions')
  pushRule('passkey_link_codes', `expires_at < ${now}`, 'expired passkey link codes')

  // 8. The usage ledger only needs the current day for quota. Ninety days keeps
  //    a bounded audit trail without growing forever. Provider webhook IDs are
  //    kept on the same horizon so replay protection has a useful window.
  pushRule(
    'secret_usage',
    `created_at < ${now - SECRET_USAGE_RETENTION_DAYS * DAY_MS}`,
    `secret usage rows older than ${SECRET_USAGE_RETENTION_DAYS} days`,
  )
  pushRule(
    'billing_events',
    `received_at < ${now - BILLING_EVENT_RETENTION_DAYS * DAY_MS}`,
    `billing events older than ${BILLING_EVENT_RETENTION_DAYS} days`,
  )

  // 9. Report — what the Actions log shows every week.
  statements.push(`SELECT
  (SELECT COUNT(*) FROM chains) AS chains,
  (SELECT COUNT(*) FROM blobs) AS blobs,
  (SELECT COUNT(*) FROM devices) AS devices,
  (SELECT COUNT(*) FROM rate_limits) AS rate_limits,
  (SELECT COUNT(*) FROM push_subscriptions) AS subs,
  (SELECT COUNT(*) FROM secrets) AS secrets,
  (SELECT COUNT(*) FROM secret_entitlements) AS entitlements,
  (SELECT COUNT(*) FROM secret_usage) AS usage_rows`)

  return { statements, report }
}

// --- Census: read-only byte map of where the storage went -------------------
// Reads still succeed on a database that refuses writes (error 7500), which
// is what makes a census possible at exactly the moment maintenance is
// failing. Every statement runs separately and a refusal is reported, not
// fatal — the PRAGMAs may be unavailable on some D1 states, but the bytes-
// per-chain breakdown works off plain SELECTs.
const MB = 1024 * 1024
function censusStatements() {
  return [
    { label: 'page geometry (pages, free, page_size)', sql: "PRAGMA page_count" },
    { label: 'page geometry — freelist', sql: "PRAGMA freelist_count" },
    { label: 'page geometry — page size', sql: "PRAGMA page_size" },
    { label: 'total blob bytes', sql: "SELECT COUNT(*) AS n, SUM(LENGTH(data)) AS bytes, MAX(LENGTH(data)) AS max_blob FROM blobs" },
    { label: 'blobs by chain, heaviest first', sql: "SELECT chain_id, COUNT(*) AS n, SUM(LENGTH(data)) AS bytes FROM blobs GROUP BY chain_id ORDER BY bytes DESC LIMIT 15" },
    { label: 'single-blob size distribution', sql: "SELECT CASE WHEN LENGTH(data) < 65536 THEN '<64KB' WHEN LENGTH(data) < 262144 THEN '64-256KB' WHEN LENGTH(data) < 1048576 THEN '256KB-1MB' ELSE '>=1MB' END AS bucket, COUNT(*) AS n, SUM(LENGTH(data)) AS bytes FROM blobs GROUP BY bucket ORDER BY bytes DESC" },
    { label: 'live-test debris', sql: `SELECT COUNT(*) AS chains FROM chains WHERE id LIKE '${LIVE_TEST_PREFIX}%'` },
    { label: 'other tables', sql: "SELECT 'devices' AS t, COUNT(*) AS rows, SUM(LENGTH(id)+LENGTH(chain_id)+LENGTH(name)) AS bytes FROM devices UNION ALL SELECT 'rate_limits', COUNT(*), SUM(LENGTH(key)+8) FROM rate_limits UNION ALL SELECT 'push_subscriptions', COUNT(*), SUM(LENGTH(endpoint)+LENGTH(p256dh)+LENGTH(auth)) FROM push_subscriptions" },
  ]
}
function fmtBytes(n) {
  const v = Number(n ?? 0)
  if (v >= MB) return `${(v / MB).toFixed(1)}MB`
  if (v >= 1024) return `${(v / 1024).toFixed(1)}KB`
  return `${v}B`
}
function runCensus(opts) {
  console.log(`\n  Gistory census -> ${opts.target} (read-only, writes skipped)\n`)
  for (const { label, sql } of censusStatements()) {
    console.log(`-- ${label}`)
    try {
      const result = execSql(opts.target, [sql])
      for (const row of result[0]?.results || []) {
        console.log(
          '  ' +
            Object.entries(row)
              .map(([k, v]) => (/bytes|max_blob/.test(k) ? `${k}=${fmtBytes(v)}` : `${k}=${v}`))
              .join('  '),
        )
      }
    } catch (err) {
      console.log(`  (refused: ${String(err.message).slice(0, 240)})`)
    }
  }
  console.log('')
}

// --- Main -------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.check) return runCheck()
  if (opts.census) return runCensus(opts)

  console.log(`\n  Gistory maintenance -> ${opts.target === 'remote' ? 'remote D1' : 'local D1'}`)

  const schema = execSql(opts.target, [
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
  ])
  assertRelaySchema(schema[0]?.results || [])

  const beforeRows = execSql(opts.target, [
    `SELECT
  (SELECT COUNT(*) FROM chains) AS chains,
  (SELECT COUNT(*) FROM blobs) AS blobs,
  (SELECT COUNT(*) FROM devices) AS devices,
  (SELECT COUNT(*) FROM rate_limits) AS rate_limits,
  (SELECT COUNT(*) FROM push_subscriptions) AS subs`,
  ])
  const before = beforeRows[0]?.results?.[0] || {}
  console.log(`  before: chains=${before.chains} blobs=${before.blobs} devices=${before.devices} rate_limits=${before.rate_limits} subs=${before.subs}`)

  const { statements, report } = maintenanceSql({
    now: Date.now(),
    keepBlobs: opts.keepBlobs,
    staleDeviceDays: opts.staleDeviceDays,
    staleWakeDays: opts.staleWakeDays,
  })
  const writes = statements.slice(0, -1) // the last statement is the report query

  if (opts.statusOnly) {
    console.log(`  status-only: ${writes.length} maintenance statement(s) NOT executed.`)
    // Dry-run report: per-rule counts, computed from the SAME WHERE fragments
    // the apply path would run (see pushRule), so this cannot drift from it.
    console.log('  would prune:')
    for (const { label, sql } of report) {
      const rows = execSql(opts.target, [sql])
      console.log(`    ${String(rows[0]?.results?.[0]?.n ?? 0).padStart(6)}  ${label}`)
    }
    console.log('')
    return
  }

  // One statement per exec call so a mid-run failure leaves earlier work done
  // and later work unstarted — every statement here is idempotent, so the
  // daily run simply finishes the job.
  for (const stmt of writes) {
    execSql(opts.target, [stmt])
  }

  const afterRows = execSql(opts.target, [statements[statements.length - 1]])
  const after = afterRows[0]?.results?.[0] || {}
  console.log(`  after:  chains=${after.chains} blobs=${after.blobs} devices=${after.devices} rate_limits=${after.rate_limits} subs=${after.subs}`)
  const delta = (k) => Number(after[k] ?? 0) - Number(before[k] ?? 0)
  console.log(`  pruned: ${-delta('chains')} chain(s), ${-delta('blobs')} blob(s), ${-delta('devices')} device(s), ${-delta('rate_limits')} limit bucket(s), ${-delta('subs')} wake target(s)`)
  console.log('')
}

// Only run main() when executed directly — --check imports this module to
// exercise the exact SQL it will run in production.
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('db-maintain.mjs')) {
  main().catch((err) => {
    console.error(`\n  Maintenance failed: ${err?.stack || err}\n`)
    process.exit(1)
  })
}
