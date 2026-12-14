/**
 * Per-page title + robots meta for the standalone surfaces. These routes are
 * served the lander's HTML, so the existing robots tag must be overridden,
 * not duplicated.
 */
export function setNoIndexPage(title: string): () => void {
  const previousTitle = document.title
  document.title = title

  const existing = document.head.querySelector<HTMLMetaElement>('meta[name="robots"]')
  const previousContent = existing?.getAttribute('content') ?? null
  let created: HTMLMetaElement | null = null

  if (existing) {
    existing.setAttribute('content', 'noindex, nofollow')
  } else {
    created = document.createElement('meta')
    created.name = 'robots'
    created.content = 'noindex, nofollow'
    document.head.appendChild(created)
  }

  return () => {
    document.title = previousTitle
    if (existing) {
      if (previousContent === null) existing.removeAttribute('content')
      else existing.setAttribute('content', previousContent)
    }
    created?.remove()
  }
}
