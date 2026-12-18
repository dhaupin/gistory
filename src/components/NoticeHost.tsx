import { useSyncExternalStore } from 'react'
import { AlertTriangle, X } from 'lucide-react'
import { dismissNotice, getNotice, subscribeNotice } from '../ui/notice'

export default function NoticeHost() {
  const notice = useSyncExternalStore(subscribeNotice, getNotice, getNotice)
  if (!notice) return null

  return (
    <div className="notice-host" role="alert">
      <AlertTriangle size={16} aria-hidden="true" />
      <span className="notice-text">{notice.message}</span>
      <button className="notice-dismiss" onClick={dismissNotice} aria-label="Dismiss notice">
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  )
}
