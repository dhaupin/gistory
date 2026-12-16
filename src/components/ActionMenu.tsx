// ActionMenu - dropdown menu component
import { MoreHorizontal, Folder, Check } from 'lucide-react'
import { Fragment, useState, useRef, useEffect } from 'react'

export interface ActionItem {
  label: string
  icon?: React.ReactNode
  onClick: () => void
  variant?: 'default' | 'danger'
  checked?: boolean
}

interface ActionMenuProps {
  items: ActionItem[]
  trigger?: React.ReactNode
  label?: string
}

export default function ActionMenu({ items, trigger, label = 'Actions' }: ActionMenuProps) {
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    if (!open) return
    const menu = menuRef.current
    const trigger = triggerRef.current
    const menuItems = Array.from(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
    const focusItem = (index: number) => {
      if (menuItems.length) menuItems[(index + menuItems.length) % menuItems.length].focus()
    }
    const focusFirst = window.setTimeout(() => focusItem(0), 0)
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        const current = menuItems.indexOf(document.activeElement as HTMLElement)
        focusItem(current < 0 ? 0 : current + 1)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        const current = menuItems.indexOf(document.activeElement as HTMLElement)
        focusItem(current < 0 ? menuItems.length - 1 : current - 1)
      } else if (e.key === 'Home') {
        e.preventDefault()
        focusItem(0)
      } else if (e.key === 'End') {
        e.preventDefault()
        focusItem(menuItems.length - 1)
      } else if (e.key === 'Tab') {
        e.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKey)
    return () => {
      window.clearTimeout(focusFirst)
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKey)
      if (menu?.contains(document.activeElement)) trigger?.focus()
    }
  }, [open])

  return (
    <div className="action-menu" ref={menuRef}>
      <button
        ref={triggerRef}
        className="action-menu-trigger"
        onClick={() => setOpen(!open)}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {trigger || <MoreHorizontal size={16} />}
      </button>

      {open && (
        <div className="action-menu-dropdown" role="menu">
          {items.map((item, i) => (
            <Fragment key={i}>
              {/* Destructive items always sit last and are separated by a
                  divider, so a Delete can never read as an ordinary action. */}
              {item.variant === 'danger' && i > 0 && items[i - 1].variant !== 'danger' && (
                <div className="dropdown-divider" role="separator" />
              )}
              <button
                role="menuitem"
                className={`action-menu-item ${item.variant || 'default'}`}
                onClick={() => {
                  setOpen(false)
                  triggerRef.current?.focus()
                  item.onClick()
                }}
              >
                {item.checked !== undefined && (
                  <span className="action-menu-check">
                    {item.checked ? <Check size={14} /> : <Folder size={14} />}
                  </span>
                )}
                {item.icon && !item.checked && <span className="action-menu-icon">{item.icon}</span>}
                {item.label}
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
}
