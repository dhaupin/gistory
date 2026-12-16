// Client plumbing for background sync (rollout step 3, labs/prd-sync.md).
//
// Step 3 wires the CLIENT side of wake targets: the Settings toggle asks the
// relay whether push wiring exists yet (GET /sync/subscribe), and if it does,
// requests notification permission, creates a PushSubscription (which NEEDS a
// service worker — that is step 2's registration), and stores the wake target
// on the relay under this chain + deviceId. Fan-out is step 4, so a
// subscription stored now wakes nobody; the row sits ready for it.
//
// This module deliberately does NOT touch permissions beyond asking once:
// permission state needs a user gesture and re-checks render the toggle's
// state rather than spam the browser. Every awkward browser (iOS without
// install) falls back to capability detection and the row simply does not
// render there — keeping the old catch-up behavior untouched is the
// requirement, not a compromise.

import { SYNC_BASE } from './identity'
import { stGetString, stSetString } from './idb'

const ENDPOINT_KEY = 'gistory_push_endpoint'

/** Endpoint for the wake target we set on the relay; null = never subscribed. */
export function getStoredEndpoint(): string | null {
  return stGetString(ENDPOINT_KEY)
}

/**
 * The persisted device id, straight from storage. Deliberately not read off
 * the live agent: this device's registration may be mid-handshake (offline,
 * relay restarting) while the row still needs an identity to store the wake
 * target under — the id is written by `agent.init()` during that same boot,
 * so it is current whenever the app is.
 */
export function getStoredDeviceId(): string | null {
  return stGetString('gistory_device_id')
}

/** The chain write secret; wake-target writes are gated on it. */
function getStoredWriteSecret(): string {
  return stGetString('gistory_write_secret') || ''
}

function setStoredEndpoint(endpoint: string | null): void {
  stSetString(ENDPOINT_KEY, endpoint)
}

/** Whether this device could ever use background sync at all. */
export function backgroundSyncSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    window.isSecureContext === true
  )
}

/**
 * Ask the relay whether push wiring is on (VAPID configured + fan-out).
 * Returns the whole config object, or null when the relay is unreachable or
 * outdated — callers must treat null as "cannot subscribe now".
 */
export async function fetchSyncConfig(): Promise<{ enabled: boolean; publicKey: string | null } | null> {
  try {
    const res = await fetch(`${SYNC_BASE}/sync/subscribe`, { method: 'GET' })
    if (!res.ok) return null
    const body = (await res.json()) as { enabled?: unknown; publicKey?: unknown }
    return {
      enabled: body.enabled === true,
      publicKey: typeof body.publicKey === 'string' ? body.publicKey : null,
    }
  } catch {
    return null
  }
}

/**
 * Subscribe this device: user prompt -> PushSubscription -> store on relay.
 * The relay requires the chain write secret for wake targets, so a device
 * missing its secret is refused before the permission prompt. Throws Error with a SHORT user-facing message;
 * the Settings row displays everything it says.
 */
export async function enableAndSubscribe(chainId: string, deviceId: string): Promise<void> {
  if (!backgroundSyncSupported()) throw new Error('Background sync unsupported on this device')
  const writeSecret = getStoredWriteSecret()
  if (!writeSecret) {
    throw new Error('This device is missing its chain write secret. Pair it again with a current code to enable background sync.')
  }

  // Start the permission request inside the click's user-activation window.
  // Awaiting the relay probe first can let that activation lapse, which makes
  // Chrome treat the prompt as unsolicited and eventually flag the site's
  // notifications as spam. The config fetch still runs in parallel; the
  // subscription below waits for both.
  const permissionPromise = Notification.requestPermission().catch(
    () => 'denied' as NotificationPermission,
  )
  const config = await fetchSyncConfig()
  if (!config || !config.enabled || !config.publicKey) {
    throw new Error('This Gistory server does not have background sync configured yet')
  }

  const permission = await permissionPromise
  if (permission !== 'granted') throw new Error('Notifications permission was denied')

  const registration = await navigator.serviceWorker.getRegistration()
  if (!registration) throw new Error('Service worker is not available yet')

  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true, // Chrome hard-requires the flag; the worker keeps a quiet notice for it
    // Copy into an ArrayBuffer-backed view (TS 5.9's Uint8Array<ArrayBufferLike>
    // is not a BufferSource); the key is ~65 bytes.
    applicationServerKey: new Uint8Array(urlBase64ToUint8Array(config.publicKey)),
  })

  const json = subscription.toJSON() as {
    endpoint?: string
    keys?: Record<string, string>
  }
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    throw new Error('The browser issued an unusable push subscription')
  }

  const res = await fetch(`${SYNC_BASE}/sync/subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chainId,
      deviceId,
      writeSecret,
      endpoint: json.endpoint,
      keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    }),
  })
  if (!res.ok) {
    // Surface the relay's own words — they are already user-shaped strings.
    const body = (await res.json().catch(() => null)) as { error?: string } | null
    throw new Error(body?.error || `Could not store the wake target (${res.status})`)
  }
  setStoredEndpoint(json.endpoint)
}

/**
 * Remove the worker's quiet background notice. Called when an app page opens
 * (a visible tab satisfies Chrome's userVisibleOnly requirement) and when
 * background sync is turned off.
 */
export async function clearWakeNotice(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    const notices = await registration?.getNotifications({ tag: 'gistory' })
    for (const notice of notices ?? []) notice.close()
  } catch {
    /* no notice is fine */
  }
}

/**
 * Unsubscribe both sides: on the relay (needs the chain id, write secret,
 * stored endpoint, and this device id), then in the browser. Best-effort — a
 * device leaving a chain should stop being woken, but a failed DELETE never
 * blocks the flow.
 */
export async function unsubscribeBackground(chainId: string, deviceId: string): Promise<void> {
  const endpoint = getStoredEndpoint()
  const writeSecret = getStoredWriteSecret()
  // A teardown is best-effort end to end: a rejected registration lookup must
  // not leave the caller with an unhandled rejection.
  const registration = typeof navigator !== 'undefined' && navigator.serviceWorker
    ? await navigator.serviceWorker.getRegistration().catch(() => null)
    : null

  if (endpoint && deviceId) {
    try {
      await fetch(`${SYNC_BASE}/sync/subscribe`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chainId, deviceId, writeSecret, endpoint }),
      })
    } catch {
      /* relay unreachable: the browser-side unsubscribe below still runs */
    }
  }

  try {
    const sub = await registration?.pushManager.getSubscription()
    // Only the subscription this call is leaving; a re-subscribe that landed
    // while the DELETE was in flight owns the new endpoint.
    if (sub && endpoint && sub.endpoint === endpoint) await sub.unsubscribe()
  } catch {
    /* the row ages out via the relay's own failure pruning */
  }
  // Do not erase a subscription that was created while this teardown was in
  // flight (disable then quickly re-enable). Only the endpoint we started with
  // belongs to this call.
  if (getStoredEndpoint() === endpoint) setStoredEndpoint(null)
  await clearWakeNotice()
}

/**
 * Re-post the stored wake target (rollout step 5). Background:
 *
 * The relay's maintenance sweep drops wake targets that have received no
 * confirmed wake in STALE_WAKE_DAYS — a browser that was purged, a phone
 * that wiped the site, junk. A well device whose row got swept would
 * otherwise sit 'enabled' locally and push while being woken by nobody.
 * Re-posting on app open heals it in one hop: the POST is an upsert by
 * endpoint that refreshes last_seen AND the keys, and the browser's own
 * subscription is reused — this never re-prompts for permission.
 *
 * Best-effort everywhere: called fire-and-forget from the app's restore
 * effect, throws nothing the caller has to handle.
 */
export async function revalidateWakeTarget(chainId: string): Promise<void> {
  const deviceId = getStoredDeviceId()
  const endpoint = getStoredEndpoint()
  const writeSecret = getStoredWriteSecret()
  if (!chainId || !deviceId || !endpoint || !writeSecret) return
  if (!backgroundSyncSupported()) return

  try {
    const registration = await navigator.serviceWorker.getRegistration()
    const sub = await registration?.pushManager.getSubscription()
    if (!sub || sub.endpoint !== endpoint) {
      // The browser no longer holds this subscription (data cleared, or the
      // registration was recreated): the local marker is fiction — clear it
      // so the Settings row states the truth until the user re-enables.
      setStoredEndpoint(null)
      return
    }
    const json = sub.toJSON() as {
      endpoint?: string
      keys?: Record<string, string>
    }
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return

    const res = await fetch(`${SYNC_BASE}/sync/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chainId,
        deviceId,
        writeSecret,
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      }),
    })
    // A definitive refusal means the relay no longer accepts this target
    // (chain gone, keys malformed): drop the marker so the row reads
    // disabled rather than silently broken. Throttles/pauses (or anything
    // transient) are left alone — the next open can simply retry.
    if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404 || res.status === 409) {
      setStoredEndpoint(null)
    }
  } catch {
    /* offline or worker busy: catch-up polling is the fallback, as ever */
  }
}

// Wire-format helper: the browser wants an ArrayBuffer for VAPID keys.
function urlBase64ToUint8Array(base64url: string): Uint8Array {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4)
  const base64 = (base64url + pad).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}
