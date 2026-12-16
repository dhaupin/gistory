/**
 * Copy text without assuming a secure context or a Clipboard API.
 *
 * `navigator.clipboard` is absent on plain HTTP and can reject after a
 * permission change. The prompt fallback keeps the action usable there instead
 * of throwing inside a click handler.
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined') {
    try {
      const clipboard = navigator.clipboard
      if (clipboard?.writeText) {
        await clipboard.writeText(text)
        return true
      }
    } catch {
      /* fall through to the prompt */
    }
  }
  if (typeof window !== 'undefined' && typeof window.prompt === 'function') {
    try {
      // A canceled prompt means the text never reached a copy surface.
      return window.prompt('Copy:', text) !== null
    } catch {
      return false
    }
  }
  return false
}
