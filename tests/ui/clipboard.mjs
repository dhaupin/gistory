// Clipboard writes must not assume a secure context. Plain HTTP has no
// navigator.clipboard, and a denied permission rejects the promise; both
// paths must reach the prompt fallback instead of throwing in a click handler.

export const name = 'clipboard'

export default async function run({ check, eq, baseUrl, browser }) {
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    window.__promptCalls = []
    window.prompt = (message, value) => {
      window.__promptCalls.push({ message, value })
      return value
    }
  })
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 })

  const missing = await page.evaluate(async () => {
    const mod = await import('/src/lib/clipboard.ts')
    const ok = await mod.copyText('fallback text')
    return { ok, calls: window.__promptCalls }
  })
  check('a missing Clipboard API falls back to a prompt', missing.ok)
  eq('the fallback receives the text', missing.calls.at(-1)?.value, 'fallback text')

  const denied = await page.evaluate(async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async () => { throw new Error('denied') } },
      configurable: true,
    })
    const mod = await import('/src/lib/clipboard.ts')
    const ok = await mod.copyText('denied text')
    return { ok, calls: window.__promptCalls }
  })
  check('a rejected clipboard write falls back to a prompt', denied.ok)
  eq('the denied fallback receives the text', denied.calls.at(-1)?.value, 'denied text')

  const available = await page.evaluate(async () => {
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { copied = text } },
      configurable: true,
    })
    const mod = await import('/src/lib/clipboard.ts')
    const before = window.__promptCalls.length
    const ok = await mod.copyText('native text')
    return { ok, copied, prompted: window.__promptCalls.length > before }
  })
  check('the native Clipboard API still wins when available', available.ok && available.copied === 'native text')
  check('the native path does not prompt', !available.prompted)

  const canceled = await page.evaluate(async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    window.prompt = () => null
    const mod = await import('/src/lib/clipboard.ts')
    return mod.copyText('canceled text')
  })
  check('a canceled prompt reports false', canceled === false)

  const sandboxed = await page.evaluate(async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    window.prompt = () => { throw new Error('prompt blocked') }
    const mod = await import('/src/lib/clipboard.ts')
    return mod.copyText('blocked text')
  })
  check('a blocked prompt returns false instead of throwing', sandboxed === false)

  const getter = await page.evaluate(async () => {
    Object.defineProperty(navigator, 'clipboard', {
      get() { throw new Error('clipboard blocked') },
      configurable: true,
    })
    let prompted = ''
    window.prompt = (_message, value) => { prompted = value; return value }
    const mod = await import('/src/lib/clipboard.ts')
    return { ok: await mod.copyText('getter text'), prompted }
  })
  check('a throwing clipboard getter still reaches the prompt', getter.ok && getter.prompted === 'getter text')

  await page.close()
  await context.close()
}
