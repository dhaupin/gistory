import type { ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'

/** One-line, assertive error used where a native alert would otherwise interrupt. */
export default function InlineAlert({ children }: { children: ReactNode }) {
  return (
    <p className="sync-error" role="alert">
      <AlertTriangle size={14} aria-hidden="true" /> {children}
    </p>
  )
}
