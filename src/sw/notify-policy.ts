// Wake notices are opt-in, but even an opted-in user can sync often enough
// that replacing the same notification every few seconds reads as spam to
// Chrome (and to the person holding the phone). This policy keeps the notice
// useful without turning it into a stream: one visible notification at a
// time, and at most one new notice per cooldown window.

export const WAKE_NOTICE_COOLDOWN_MS = 10 * 60_000
export const WAKE_NOTICE_MAX_COUNT = 99

export function addWakeNoticeCount(pending: number, count: number): number {
  const base = Number.isFinite(pending) ? Math.max(0, pending) : 0
  const add = Number.isFinite(count) ? Math.max(0, count) : 0
  return Math.min(WAKE_NOTICE_MAX_COUNT, base + add)
}

export function shouldShowWakeNotice({
  optedIn,
  visible,
  lastShownAt,
  now,
}: {
  optedIn: boolean
  visible: number
  lastShownAt: number
  now: number
}): boolean {
  if (!optedIn || visible > 0) return false
  const last = Number.isFinite(lastShownAt) ? lastShownAt : 0
  return now - last >= WAKE_NOTICE_COOLDOWN_MS
}

export function wakeNoticeBody(count: number): string {
  const n = Math.max(1, Math.min(WAKE_NOTICE_MAX_COUNT, Math.trunc(count)))
  return n === 1 ? '1 new message' : `${n} new messages`
}
