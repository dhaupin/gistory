import { useEffect, useRef } from 'react'

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/**
 * Keep keyboard focus inside an open dialog and give it back on close.
 *
 * The dialogs here are plain divs, not <dialog>, so the browser will not trap
 * Tab or restore the trigger for us. `initialFocusRef` wins over DOM order when
 * the first focusable is a close button but the useful target is a field.
 */
export function useDialogFocus<T extends HTMLElement>(
  open: boolean,
  {
    initialFocusRef,
    focusKey,
  }: { initialFocusRef?: { current: HTMLElement | null }; focusKey?: unknown } = {},
) {
  const dialogRef = useRef<T>(null)

  useEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    if (!dialog) return

    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusables = () =>
      Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) =>
          !el.hasAttribute('disabled') &&
          el.getAttribute('aria-hidden') !== 'true' &&
          (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0),
      )

    const initial = initialFocusRef?.current ?? focusables()[0] ?? dialog
    const timer = window.setTimeout(() => {
      if (!dialog.contains(document.activeElement)) initial.focus()
    }, 0)

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return
      const items = focusables()
      if (!items.length) {
        event.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const current = document.activeElement
      // A nested dialog owns Tab while focus is inside it; without this the
      // outer trap would pull focus back out of the confirmation.
      const nested = current instanceof Element ? current.closest('[role="dialog"]') : null
      if (nested && nested !== dialog) return
      if (event.shiftKey) {
        if (current === first || !dialog.contains(current)) {
          event.preventDefault()
          last.focus()
        }
      } else if (current === last || !dialog.contains(current)) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('keydown', onKeyDown)
      if (previous && previous.isConnected && !dialog.contains(previous)) previous.focus()
    }
  }, [open, initialFocusRef, focusKey])

  return dialogRef
}
