import { StrictMode } from 'react'
import { BrowserRouter } from 'react-router-dom'
import { createRoot, hydrateRoot } from 'react-dom/client'
import './index.css'
import AppLayout from './AppLayout'

// Prerendered pages (/, /terms, /privacy) carry data-server-rendered on #root:
// hydrate them so React attaches to the server HTML without discarding it —
// that is what keeps the lander and legal pages crawlable while staying
// interactive.
//
// The router WRAPS AppLayout (never the reverse, and never a prop):
// BrowserRouter owns the location context AppLayout's Routes/useLocation
// consume. During prerender, prerender.js swaps in a StaticRouter the same
// way — BrowserRouter itself touches `document` and would crash Node SSR.
//
// App hashes (bookmarks like /#/t1, or the lander CTA's #/) and the `/s/*`
// recipient path and `/secrets` creator alias are served the lander's PATH
// HTML, which can never match their tree: hydrating it is a guaranteed React
// error #418. Those entries render fresh, after clearing the stale server
// content so the static lander does not flash before the first commit. A
// secret fragment (`#k=...`) is data, not an app route, so it must not force
// the app shell either.
const rootEl = document.getElementById('root')!
// App routes are `#/...`. A secret link is `/s/<id>#k=...`, whose fragment is
// data, not a route — treating every hash as app territory would swallow the
// recipient page into the app shell.
const hashRouted = window.location.hash.startsWith('#/')
const standalonePath =
  /^\/s\/[^/]+\/?$/.test(window.location.pathname) ||
  /^\/secrets\/?$/.test(window.location.pathname)
const freshRender = hashRouted || standalonePath

// Rollout step 2 of labs/prd-sync.md: register the service worker so a device
// can be woken for background sync later. Deliberate in every detail:
//   • unconditional, but guarded on `'serviceWorker' in navigator` and a
//     secure context, so unsupported browsers and e.g. plain-http dev hosts
//     simply never register;
//   • NO fetch interception exists yet (public/sw.js is passive by design),
//     so registering early changes nothing about how the app loads;
//   • registration failure is a degradation, not a visible error — the
//     in-page sync loop is the correctness net either way;
//   • it runs before any React render so by the time the app is interactive
//     the registration reliably exists. The boot gate inside App does the
//     IndexedDB hydration; the two async paths know nothing of each other,
//     which is fine — the worker does not read IndexedDB until step 4.
if ('serviceWorker' in navigator && window.isSecureContext) {
  try {
    void navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.info('Gistory: service worker not registered', String(err))
    })
  } catch (err) {
    console.info('Gistory: service worker not registered', String(err))
  }
}

if (!freshRender && rootEl.dataset.serverRendered) {
  hydrateRoot(
    rootEl,
    <StrictMode>
      <BrowserRouter>
        <AppLayout />
      </BrowserRouter>
    </StrictMode>,
  )
} else {
  if (freshRender) rootEl.innerHTML = ''
  createRoot(rootEl).render(
    <StrictMode>
      <BrowserRouter>
        <AppLayout />
      </BrowserRouter>
    </StrictMode>,
  )
}
