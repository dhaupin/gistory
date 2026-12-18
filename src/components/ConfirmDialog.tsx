// ConfirmDialog - modal confirmation dialog
import { useEffect, useRef } from 'react'
import { AlertTriangle } from 'lucide-react'
import { useInChain } from '../ui/chain-context'
import { useDialogFocus } from '../ui/dialog-focus'
import InlineAlert from './InlineAlert'

export interface ConfirmDialogOption {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}

export interface ConfirmDialogProps {
  open: boolean
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  destructive?: boolean
  /** Optional checkbox for an explicit secondary choice on confirm. */
  option?: ConfirmDialogOption
  /** Disables both actions while an async confirm is in flight. */
  busy?: boolean
  /** Inline failure from a previous confirm attempt; the dialog stays open. */
  error?: string
  /**
   * Explicit override for the chain-wide note. By default a destructive
   * dialog shows it whenever the device is in a sync chain — deleting a
   * synced item removes it on every device, so the dialog says so. Pass
   * `false` for destructive actions whose reach is only this device (the
   * dialog cannot know, because it was not told which action this is).
   */
  chainWide?: boolean
  onConfirm: () => void | Promise<void>
  onCancel: () => void
}

export default function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  option,
  busy = false,
  error,
  chainWide,
  onConfirm,
  onCancel
}: ConfirmDialogProps) {
  const inChain = useInChain()
  const showChainNote = destructive && (chainWide ?? inChain)
  const dialogRef = useDialogFocus<HTMLDivElement>(open)
  // A double click can land before `busy` renders, so hold the lock in a ref.
  const confirmLock = useRef(false)
  const handleConfirm = async () => {
    if (confirmLock.current) return
    confirmLock.current = true
    try {
      await onConfirm()
    } finally {
      confirmLock.current = false
    }
  }
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel()
    }
    if (open) {
      document.addEventListener('keydown', handleEsc)
      return () => document.removeEventListener('keydown', handleEsc)
    }
  }, [open, onCancel, busy])

  if (!open) return null

  return (
    <div className="modal-overlay" onClick={() => { if (!busy) onCancel() }}>
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-busy={busy}
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-message"
        onClick={e => e.stopPropagation()}
      >
        <div className="modal-icon">
          <AlertTriangle size={24} />
        </div>
        <h3 className="modal-title" id="confirm-dialog-title">{title}</h3>
        <p className="modal-message" id="confirm-dialog-message">{message}</p>
        {showChainNote && (
          <p className="modal-chain-note">
            <AlertTriangle size={13} /> This applies to all devices in your sync chain.
          </p>
        )}
        {option && (
          <label className="modal-option">
            <input
              type="checkbox"
              checked={option.checked}
              disabled={option.disabled || busy}
              onChange={e => option.onChange(e.target.checked)}
            />
            <span>{option.label}</span>
          </label>
        )}
        {error && <InlineAlert>{error}</InlineAlert>}
        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button 
            className={`btn ${destructive ? 'btn-danger' : 'btn-primary'}`} 
            onClick={handleConfirm}
            disabled={busy}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}