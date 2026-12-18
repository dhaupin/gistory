// App-level notice for feedback that must outlive the surface that raised it
// (a delete warning after the deleted thread has already navigated away).

export interface Notice {
  message: string
}

let current: Notice | null = null
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function notify(message: string) {
  current = { message }
  emit()
}

export function dismissNotice() {
  if (!current) return
  current = null
  emit()
}

export function getNotice() {
  return current
}

export function subscribeNotice(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
