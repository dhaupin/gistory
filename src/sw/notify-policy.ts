// Chrome enforces `userVisibleOnly` on Web Push: a push that shows no visible
// notification while no tab for the origin is visible spends a small silent
// budget, and once that budget is gone Chrome shows its own generic
// notification. The worker therefore keeps one quiet notice visible while no
// app tab is open. Updating that notice with new-message counts is optional and
// rate-limited so the notice does not become a stream.

export const WAKE_NOTICE_COOLDOWN_MS = 10 * 60_000
export const WAKE_NOTICE_MAX_COUNT = 99
export const WAKE_NOTICE_BASELINE = 'Gistory is syncing in the background'

export function addWakeNoticeCount(pending: number, count: number): number {
  const base = Number.isFinite(pending) ? Math.max(0, pending) : 0
  const add = Number.isFinite(count) ? Math.max(0, count) : 0
  return Math.min(WAKE_NOTICE_MAX_COUNT, base + add)
}

/**
 * A visible notice is the platform requirement. When one is already visible,
 * only a rate-limited update (the opt-in message count) may replace it.
 */
export function shouldShowWakeNotice({
  visible,
  lastShownAt,
  now,
}: {
  visible: number
  lastShownAt: number
  now: number
}): boolean {
  if (visible === 0) return true
  const last = Number.isFinite(lastShownAt) ? lastShownAt : 0
  return now - last >= WAKE_NOTICE_COOLDOWN_MS
}

export function wakeNoticeBody(count: number): string {
  const n = Number.isFinite(count) ? Math.trunc(count) : 0
  if (n <= 0) return WAKE_NOTICE_BASELINE
  return n === 1 ? '1 new message' : `${Math.min(WAKE_NOTICE_MAX_COUNT, n)} new messages`
}
