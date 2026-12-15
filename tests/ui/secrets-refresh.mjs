// The creator desk is live-ish: a 30s timer (and a visibility return) asks the
// relay for status again, so a recipient claim shows up without a manual
// Refresh. The timer is captured instead of waited on so the suite stays fast.

const ID = 'secretstatus00001'
const LIMITS = {
  textBytes: 262144,
  images: 6,
  imageBytes: 4194304,
  totalBytes: 12582912,
  activeSecrets: 25,
  activeBytes: 104857600,
  createsPerDay: 25,
  bytesPerDay: 157286400,
}

export const name = 'secrets-refresh'

export default async function run({ check, baseUrl, browser }) {
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  let statusCalls = 0
  let quotaCalls = 0
  let statusFails = false

  await page.evaluateOnNewDocument(({ id }) => {
    const now = Date.now()
    localStorage.setItem('gistory_secrets_token', 'test-token')
    localStorage.setItem(
      'gistory_secrets_registry',
      JSON.stringify([
        {
          id,
          urlKey: 'a'.repeat(43),
          fileKey: 'b'.repeat(43),
          label: 'Live status',
          createdAt: now,
          expiresAt: null,
          passwordRequired: false,
          version: 1,
          size: 0,
          status: 'active',
          updatedAt: now,
        },
      ]),
    )
    const originalSetInterval = window.setInterval.bind(window)
    const originalClearInterval = window.clearInterval.bind(window)
    window.__gistoryIntervals = []
    window.setInterval = (fn, ms, ...args) => {
      if (ms === 30000) {
        window.__gistoryIntervals.push({ fn, ms })
        return -12345
      }
      return originalSetInterval(fn, ms, ...args)
    }
    window.clearInterval = id => {
      if (id !== -12345) originalClearInterval(id)
    }
  }, { id: ID })

  await page.setRequestInterception(true)
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/secrets/status') {
      statusCalls++
      if (statusFails) {
        void request.respond({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'status unavailable' }),
        })
        return
      }
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          secrets: [
            {
              id: ID,
              status: 'claimed',
              version: 2,
              claimedAt: Date.now(),
              claimIp: '203.0.113.9',
              claimUa: 'refresh-test',
              claimCountry: 'US',
              views: 1,
            },
          ],
        }),
      })
      return
    }
    if (url.pathname === '/api/secrets/quota') {
      quotaCalls++
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          tier: 'free',
          limits: LIMITS,
          usage: {},
          subject: 'device:refresh-test',
          expiresAt: Date.now() + 60_000,
        }),
      })
      return
    }
    void request.continue()
  })

  await page.goto(`${baseUrl}/secrets`, { waitUntil: 'networkidle2', timeout: 60000 })
  await page.waitForFunction(
    () => document.body.textContent.includes('Live status') && window.__gistoryIntervals.length > 0,
    { timeout: 15000 },
  )
  // Let the mount-time refresh settle so the periodic tick is not skipped by
  // the in-flight gate. The mount refresh is what first shows "Claimed".
  await page.waitForFunction(() => document.querySelector('.secret-status.claimed'), { timeout: 15000 })
  check(
    'a status transition is announced',
    await page.evaluate(() => document.body.textContent.includes('Live status is now Revealed')),
  )
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 500)))
  const interval = await page.evaluate(() => window.__gistoryIntervals[0])
  check('the desk installs a 30s status timer', interval?.ms === 30000, String(interval?.ms))

  const before = statusCalls
  const beforeQuota = quotaCalls
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    // Other app timers also use 30s; invoke every captured callback so this
    // test does not depend on effect ordering.
    for (const entry of window.__gistoryIntervals) entry.fn()
  })
  // The counter lives in Node; poll it directly rather than waiting on a UI
  // change (the record is already claimed, so the second fetch looks the same).
  const deadline = Date.now() + 5000
  while (statusCalls <= before && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  check('the periodic tick refreshes creator status', statusCalls > before, `${before} -> ${statusCalls}`)
  check('the periodic tick also refreshes quota', quotaCalls > beforeQuota, `${beforeQuota} -> ${quotaCalls}`)

  // A failed tick must not silently leave the old state looking fresh.
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 500)))
  statusFails = true
  const failedAt = statusCalls
  await page.evaluate(() => {
    for (const entry of window.__gistoryIntervals) entry.fn()
  })
  const failDeadline = Date.now() + 5000
  while (statusCalls <= failedAt && Date.now() < failDeadline) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  await page.waitForFunction(
    () => document.body.textContent.includes('Could not check secret status'),
    { timeout: 5000 },
  )
  check('a failed status tick surfaces a stale-state warning', true)

  await page.close()
  await context.close()

  // A registry at the ceiling must not ask for 20 status pages every 30s.
  {
    const largeContext = await browser.createBrowserContext()
    const largePage = await largeContext.newPage()
    const records = Array.from({ length: 500 }, (_, index) => ({
      id: `secretlarge${String(index).padStart(5, '0')}`,
      urlKey: 'a'.repeat(43),
      fileKey: 'b'.repeat(43),
      label: `Large ${index}`,
      createdAt: Date.now(),
      expiresAt: null,
      passwordRequired: false,
      version: 1,
      size: 0,
      status: 'active',
      updatedAt: Date.now(),
    }))
    await largePage.evaluateOnNewDocument(({ records }) => {
      localStorage.setItem('gistory_secrets_token', 'test-token')
      localStorage.setItem('gistory_secrets_registry', JSON.stringify(records))
      const originalSetInterval = window.setInterval.bind(window)
      window.__gistoryIntervals = []
      window.setInterval = (fn, ms, ...args) => {
        if (ms >= 30000) {
          window.__gistoryIntervals.push({ fn, ms })
          return -12345
        }
        return originalSetInterval(fn, ms, ...args)
      }
    }, { records })
    await largePage.setRequestInterception(true)
    largePage.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname === '/api/secrets/status') {
        void request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ secrets: [] }),
        })
        return
      }
      if (url.pathname === '/api/secrets/quota') {
        void request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tier: 'free',
            limits: LIMITS,
            usage: {},
            subject: 'device:large-test',
            expiresAt: Date.now() + 60_000,
          }),
        })
        return
      }
      void request.continue()
    })
    await largePage.goto(`${baseUrl}/secrets`, { waitUntil: 'networkidle2', timeout: 60000 })
    await largePage.waitForFunction(
      () => window.__gistoryIntervals.some(entry => entry.ms === 120000),
      { timeout: 15000 },
    )
    const largeInterval = await largePage.evaluate(() =>
      window.__gistoryIntervals.find(entry => entry.ms === 120000),
    )
    check(
      'a large registry uses a slower status timer',
      largeInterval?.ms === 120000,
      String(largeInterval?.ms),
    )
    await largePage.close()
    await largeContext.close()
  }
}
