// SiteNav — the one nav the public pages share (lander + why/what/security/
// about/terms/privacy).
//
// It lives in the AppLayout graph, which the prestruct engine renders in Node
// during prerender, so it must be SSR-safe: no window/document at render time
// and no router. The links are plain <a href> on purpose — each public page is
// its own prerendered document served by Cloudflare Pages, so a full page load
// is the correct navigation (the app itself is entered through the "#/" hash
// route). The drawer is closed on first render, so the prerendered HTML never
// ships an open menu.
//
// On phones the link row would overflow, so it collapses behind a burger
// that opens the same drawer shape the in-app sidebar uses: a right-side slide
// over a dimming overlay, Escape to dismiss. Mirrors coreforge's site nav canon
// (the family's mobile-nav receipt).

import { useEffect, useRef, useState } from 'react'

type NavItem = { label: string; href: string; external?: boolean }

const NAV_ITEMS: NavItem[] = [
  { label: 'Home', href: '/' },
  { label: 'Why', href: '/why/' },
  { label: 'What it is', href: '/what/' },
  { label: 'Security', href: '/security/' },
  { label: 'Secrets', href: '/secrets' },
  { label: 'Pricing', href: '/pricing/' },
  { label: 'Docs', href: 'https://docs.creadev.org/gistory', external: true },
  { label: 'About', href: '/about/' },
  { label: 'Terms', href: '/terms/' },
  { label: 'Privacy', href: '/privacy/' },
]

export default function SiteNav() {
  const [open, setOpen] = useState(false)
  const burgerRef = useRef<HTMLButtonElement>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  const firstLinkRef = useRef<HTMLAnchorElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        return
      }
      if (e.key !== 'Tab') return
      const sidebar = sidebarRef.current
      if (!sidebar) return
      const links = Array.from(sidebar.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'))
        .filter((el) => el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0)
      if (!links.length) return
      const first = links[0]
      const last = links[links.length - 1]
      const current = document.activeElement
      if (e.shiftKey) {
        if (current === first || !sidebar.contains(current)) {
          e.preventDefault()
          last.focus()
        }
      } else if (current === last || !sidebar.contains(current)) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  // A transformed-off-screen drawer is still in the tab order. Make it inert
  // while closed, and move focus into it on open / back to the burger on close.
  useEffect(() => {
    const sidebar = sidebarRef.current
    if (!sidebar) return
    const hadFocus = sidebar.contains(document.activeElement)
    sidebar.inert = !open
    if (!open) {
      if (hadFocus) burgerRef.current?.focus()
      return
    }
    // The drawer is visibility:hidden until its open transition starts, and a
    // hidden element cannot take focus. Focus once the 220ms slide has landed;
    // closing before that clears the timer.
    const timer = window.setTimeout(() => firstLinkRef.current?.focus(), 250)
    return () => window.clearTimeout(timer)
  }, [open])

  return (
    <>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="lander-nav">
        <a href="/" className="lander-brand">Gistory</a>
        <div className="lander-nav-right">
          <nav className="lander-nav-links">
            {NAV_ITEMS.map(item => (
              <a
                key={item.label}
                href={item.href}
                className="lander-link"
                target={item.external ? '_blank' : undefined}
                rel={item.external ? 'noopener noreferrer' : undefined}
              >
                {item.label}
              </a>
            ))}
            <a href="#/" className="btn btn-primary btn-small lander-cta">Open the app</a>
          </nav>
          <button
            type="button"
            ref={burgerRef}
            className="nav-burger"
            aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open}
            onClick={() => setOpen(v => !v)}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              {open
                ? <path d="M6 6l12 12M6 18L18 6" />
                : <path d="M3 6h18M3 12h18M3 18h18" />}
            </svg>
          </button>
        </div>
      </header>

      <div className={'nav-overlay' + (open ? ' open' : '')} onClick={() => setOpen(false)} aria-hidden="true" />
      <aside ref={sidebarRef} className={'nav-sidebar' + (open ? ' open' : '')} aria-label="Site menu" aria-hidden={!open}>
        <div className="nav-sidebar-title">Menu</div>
        <ul className="nav-sidebar-nav">
          {NAV_ITEMS.map((item, index) => (
            <li key={item.label}>
              <a
                ref={index === 0 ? firstLinkRef : undefined}
                href={item.href}
                onClick={() => setOpen(false)}
                target={item.external ? '_blank' : undefined}
                rel={item.external ? 'noopener noreferrer' : undefined}
              >
                {item.label}
              </a>
            </li>
          ))}
        </ul>
        <div className="nav-sidebar-title">Open</div>
        <ul className="nav-sidebar-nav">
          <li><a href="#/" onClick={() => setOpen(false)}>Open the app</a></li>
        </ul>
      </aside>
    </>
  )
}
