// Gistory service worker — the real one, built via esbuild (scripts/build-sw.mjs)
// so it shares the EXACT agent crypto, merge logic, and IndexedDB layer with
// the page. `public/sw.js` stays the dev-time passive placeholder: in a dev
// preview without a build there is no fan-out to handle, and a placeholder
// registration keeps the workflow honest. After `bun run build`, dist/sw.js
// overwrites the placeholder at the same path.
//
// Wake contract (labs/prd-sync.md):
//   ping {chainId, n} → ensure IndexedDB hydration → passphrase from the
//   same store → pull (decrypt) → merge into the shared stores → notify any
//   open-page BroadcastChannel listeners → push the merged snapshot so
//   catch-up converges even with nobody watching.
//
// Everything here is best-effort: the watermark guarantees no device ever
// loses a blob, so a failed or skipped wake costs pacing, never data. An
// unhandled rejection inside a 'push' listener is counted against the
// subscription by browsers — swallow at every boundary.

/// <reference lib="webworker" />

import { ensureStorageReady, stGetString, stSetString } from '../sync/idb'
import { SyncAgent } from '../sync/agent'
import { emptyDeleted, mergePayload, normalizeDeleted, syncFingerprint, type SyncData } from '../sync/merge'
import { normalizeVariables } from '../lib/variables'
import { loadData } from '../lib/store'
import { loadView, saveView } from '../sync/view-state'
import { loadSecretDeletes, loadSecretRegistry, replaceSecretRegistry } from '../lib/secrets-registry'
import { addWakeNoticeCount, shouldShowWakeNotice, wakeNoticeBody } from './notify-policy'

const KEY_THREADS = 'gistory_threads'
const KEY_MESSAGES = 'gistory_messages'
const KEY_PROJECTS = 'gistory_projects'
const KEY_DELETED = 'gistory_deleted'
const KEY_SETTINGS = 'gistory_settings'
const KEY_VARS = 'gistory_vars'
const KEY_SYNC_KEY = 'gistory_sync_key'
const KEY_CHAIN = 'gistory_chain_id'
const KEY_DEVICE_NAME = 'gistory_device_name'
const KEY_WRITE_SECRET = 'gistory_write_secret'
// Step 6 opt-in: show a badge (a notification — this browser context has no
// installed app to badge) when a closed-tab wake merges genuinely new
// messages. Device-local UI state that rides the shared layer because the
// worker is the only reader on this path.
const KEY_NOTIFY = 'gistory_notify_wake'
const KEY_NOTIFY_LAST = 'gistory_notify_last'
const KEY_NOTIFY_PENDING = 'gistory_notify_pending'
const CHANNEL_NAME = 'gistory-sync'

/** The same snapshot read the page's App.snapshot() performs, from IDB. */
function loadSnapshot(): SyncData {
  const parse = <T>(key: string, fallback: T): T => {
    try {
      const raw = stGetString(key)
      const parsed: unknown = raw ? JSON.parse(raw) : null
      return parsed && typeof parsed === 'object' ? (parsed as T) : fallback
    } catch {
      return fallback
    }
  }
  // Use the page's loader so the worker and the page sanitize a corrupt or
  // hand-edited row the same way (nested messages included).
  const content = loadData()
  return {
    threads: content.threads,
    messages: content.messages,
    projects: content.projects,
    deleted: normalizeDeleted(parse(KEY_DELETED, emptyDeleted())),
    view: loadView(),
    settings: parse(KEY_SETTINGS, {} as SyncData['settings']),
    // Saved {{variables}} ride the same shared stores. Omitting them here once
    // meant a wake merged them and then silently dropped both the save AND
    // the pushed convergence snapshot's copy — every full-state push lost them
    // until the owning device pushed again.
    variables: normalizeVariables(parse(KEY_VARS, {})),
    secrets: loadSecretRegistry(),
    secretDeletes: loadSecretDeletes(),
  }
}

function saveSnapshot(data: SyncData): void {
  const put = (key: string, value: unknown) => stSetString(key, JSON.stringify(value))
  put(KEY_THREADS, data.threads)
  put(KEY_MESSAGES, data.messages)
  put(KEY_PROJECTS, data.projects)
  put(KEY_DELETED, data.deleted)
  saveView(data.view)
  put(KEY_SETTINGS, data.settings)
  // Only write when the merge actually produced a variables field: writing {}
  // unconditionally would erase a real pool on a payload that predates them.
  if (data.variables) put(KEY_VARS, data.variables)
  // Same optional-field rule for the secrets registry: an old payload must
  // not erase the local keys. The registry module owns the two storage keys
  // and their tombstones, so the worker writes through the same seam the page
  // uses rather than inventing a second format.
  if (data.secrets || data.secretDeletes) {
    replaceSecretRegistry(
      {
        records: data.secrets ?? loadSecretRegistry(),
        deleted: data.secretDeletes ?? loadSecretDeletes(),
      },
      false,
    )
  }
}

/** Nudge any open tab so it re-renders the merged state without waiting for
 *  its own 60s timer. Broadcasts are fire-and-forget; a closed listener is
 *  a no-op. */
function notifyOpenPages(count: number): void {
  try {
    // BroadcastChannel exists in every strict-mode service worker context.
    const channel = new BroadcastChannel(CHANNEL_NAME)
    channel.postMessage({ type: 'sync', count })
    channel.close()
  } catch {
    /* an open page was presumably on screen; it will pull on its own timer */
  }
}

/**
 * Is a LIVE app tab open for this origin? Only the app (hash-routed) pages
 * pull on their own; a prerendered landing page counts as a controlled client
 * but has no sync loop, so it can never carry the redirect. A frozen
 * background page (Chrome suspends it after minutes) is also a poor redirect
 * target — but its unfreeze path has its own visibilitychange handler that
 * catches up on focus, so correctness is never lost, only paced.
 */
const swGlobal = self as unknown as {
  clients: {
    matchAll: (opts?: {
      type?: string
      includeUncontrolled?: boolean
    }) => Promise<{ url: string }[]>
    openWindow: (url: string) => Promise<void>
  }
  registration: {
    showNotification: (title: string, opts?: {
      body?: string
      tag?: string
      silent?: boolean
      renotify?: boolean
    }) => Promise<void>
    getNotifications?: (opts?: { tag?: string }) => Promise<unknown[]>
  }
}

/**
 * Messages in the merged snapshot the device had NEVER held before — the
 * honest meaning of the badge, and computable ONLY here: the relay is blind
 * to chain data, so "how many messages" can never ride the wake payload.
 * Edits/pins/collapses are not new messages; dropped orphans don't count.
 */
function newMessageCount(before: SyncData, after: SyncData): number {
  const known = new Set<string>()
  for (const [threadId, list] of Object.entries(before.messages)) {
    for (const m of list) known.add(`${threadId}/${m.id}`)
  }
  let n = 0
  for (const [threadId, list] of Object.entries(after.messages)) {
    for (const m of list) if (!known.has(`${threadId}/${m.id}`)) n++
  }
  return n
}

/**
 * The visible half of a wake — strictly opt-in. Chrome's `userVisibleOnly`
 * flag demanded notification permission at subscribe time, so the permission
 * already exists here; still, show it only when the toggle is on AND the
 * permission survives (it can be revoked from OS settings), and never throw:
 * a broken badge is pacing, not data.
 *
 * The notice is deliberately coalesced. Replacing one notification on every
 * wake still looks like a notification stream to Chrome and to the user, and
 * Chrome may label the site's notifications as spam. Keep one visible notice
 * until it is dismissed, then allow at most one new notice per cooldown; count
 * the messages skipped in the meantime so the next notice is honest.
 */
async function showBadge(count: number): Promise<void> {
  try {
    const notif = (self as unknown as { Notification?: { permission: string } }).Notification
    if (!notif || notif.permission !== 'granted') return

    const pending = addWakeNoticeCount(Number(stGetString(KEY_NOTIFY_PENDING) || 0), count)
    stSetString(KEY_NOTIFY_PENDING, String(pending))

    let visible = 0
    try {
      visible = (await swGlobal.registration.getNotifications?.({ tag: 'gistory' }))?.length ?? 0
    } catch {
      /* older browser: the cooldown below is still enough to stop a stream */
    }
    const now = Date.now()
    if (!shouldShowWakeNotice({
      optedIn: true,
      visible,
      lastShownAt: Number(stGetString(KEY_NOTIFY_LAST) || 0),
      now,
    })) return

    await swGlobal.registration.showNotification('Gistory', {
      body: wakeNoticeBody(pending),
      tag: 'gistory', // one notice, never a stack
      silent: true,
      renotify: false,
    })
    stSetString(KEY_NOTIFY_PENDING, null)
    stSetString(KEY_NOTIFY_LAST, String(now))
  } catch {
    /* best effort by contract */
  }
}

async function hasLiveAppPage(): Promise<boolean> {
  try {
    const clients = await swGlobal.clients.matchAll({ type: 'window', includeUncontrolled: true })
    return clients.some((c) => {
      try {
        return new URL(c.url).hash.startsWith('#/')
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}

/** One wake at a time: two pushes a second apart would otherwise run two
 *  concurrent pull→merge→push rounds with the SAME watermark — duplicate
 *  blobs and interleaved idb writes for nothing. A skip is free: the skipped
 *  ping's data is still above the watermark, and browsers keep delivering
 *  pings (budget-bounded, budget skips, catch-up covers skips). */
let waking = false

async function handleWake(chainId: string): Promise<void> {
  if (waking) return
  waking = true
  try {
    await runWake(chainId)
  } finally {
    waking = false
  }
}

async function runWake(chainId: string): Promise<void> {
  // An OPEN page owns this wake: it does its own pull → merge → render (that
  // is exactly what the BroadcastChannel ping below triggers), and letting
  // the SW do the same work would make two processes write the shared
  // IndexedDB stores — the page's next local save then overwrites the SW's
  // merge with its stale snapshot, bouncing the same data around the chain.
  // With no live app page this branch is skipped and the SW does the work.
  if (await hasLiveAppPage()) {
    notifyOpenPages(0)
    return
  }

  await ensureStorageReady()

  // A device runs exactly one configured chain; a wake for anything else
  // targets a subscription from an earlier life. Also guards a device that
  // turned sync off: no key material, nothing to pull, nothing to write.
  const passphrase = stGetString(KEY_SYNC_KEY)
  const storedChain = stGetString(KEY_CHAIN)
  if (!passphrase || !storedChain) return
  if (chainId && chainId !== storedChain) return

  const agent = new SyncAgent({
    // Same-origin: a service worker's fetches carry the origin automatically.
    baseUrl: '',
    passphrase,
    deviceName: stGetString(KEY_DEVICE_NAME) || 'Gistory Worker',
    chainId: storedChain,
    writeSecret: stGetString(KEY_WRITE_SECRET) ?? undefined,
  })
  await agent.init()

  const { blobs, failures } = await agent.pull()

  if (blobs.length > 0) {
    const before = loadSnapshot()
    let data = before
    for (const blob of blobs) {
      data = mergePayload(data, blob as Parameters<typeof mergePayload>[1], agent.getDeviceId())
    }
    saveSnapshot(data)
    // The badge counts what THIS wake actually delivered, from the snapshot
    // diff, exactly here where the data is decryptable.
    const newCount = newMessageCount(before, data)
    if (newCount > 0 && stGetString(KEY_NOTIFY) === '1') void showBadge(newCount)

    // An undecryptable blob parked the watermark this pull (poisoned chain or
    // wrong passphrase); the next open page re-reports it. Push only a clean
    // merge — a poisoned pull's snapshot is identical to other devices'
    // anyway, and that push would buy the chain another wake round for it.
    //
    // And push only a merge that actually CHANGED content: the push-away
    // exists to converge a half-synced chain, but pushing an unchanged
    // snapshot is exactly how a full-state echo loop is born — every push
    // carries a fresh `sentAt`, so the other device always has "something
    // new" to pull, wakes us back, and two closed-tab workers can pong a full
    // 400 KB state at each other for an hour without any request-rate limit
    // noticing. The fingerprint (which ignores the envelope: sentAt,
    // senderDeviceId) is what makes "this merge changed nothing" knowable
    // without decrypting anyone's payloads. A skipped push is free: the next
    // real edit re-arms it, and the page's periodic sync owns pacing.
    if (failures === 0 && syncFingerprint(before) !== syncFingerprint(data)) {
      try {
        await agent.push(data)
      } catch {
        /* the periodic page sync retries; the merge already persisted */
      }
    }
    notifyOpenPages(blobs.length)
  }
}

export {}; // esbuild entry: bundle side-effect only, no exports

// --- The badge is also a deep link: click focuses (or opens) the app --------

const swClick = self as unknown as {
  addEventListener: (
    type: 'notificationclick',
    listener: (event: {
      notification: { close: () => void }
      waitUntil: (promise: Promise<unknown>) => void
    }) => void,
  ) => void
}

swClick.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    (async () => {
      try {
        const clients = await swGlobal.clients.matchAll({ type: 'window', includeUncontrolled: true })
        const app = clients.find((c) => {
          try {
            return new URL(c.url).hash.startsWith('#/')
          } catch {
            return false
          }
        })
        if (app) {
          await (app as unknown as { focus?: () => Promise<unknown> }).focus?.()
          return
        }
        await swGlobal.clients.openWindow('#/')
      } catch {
        /* nothing more to do */
      }
    })().catch(() => undefined),
  )
})

// --- Events -------------------------------------------------------------------
// Typed loosely: this file is bundled by esbuild (not vite's lib), and the
// web-worker DOM mappings differ between tsconfig runs, so the push event is
// its narrowest honest shape rather than a sweep-in of lib.d.ts.

interface SWPushEvent {
  data?: { json: () => unknown }
  waitUntil: (promise: Promise<unknown>) => void
}

const sw = self as unknown as {
  addEventListener: (type: 'push', listener: (event: SWPushEvent) => void) => void
}

sw.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let chainId = ''
      try {
        // The ping format is always {chainId[, n]}; an unreadable payload is
        // still a valid wake for "the stored chain".
        const body: { chainId?: unknown } | null = event.data ? (event.data.json() as { chainId?: unknown }) : null
        if (body && typeof body.chainId === 'string') chainId = body.chainId
      } catch {
        /* empty body falls through to the stored chain below */
      }
      const target = chainId || stGetString(KEY_CHAIN) || ''
      await handleWake(target)
    })().catch(() => {
      /* a failed wake is pacing, not data — never an unhandled rejection */
    })
  )
})
