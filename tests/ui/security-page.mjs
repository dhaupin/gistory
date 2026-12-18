// The public security page must render its static trust model even when no
// relay is present, and show the live health card when /api/health answers.
// The browser harness has no Pages Functions, so both states are stubbed.

export const name = 'security-page'

const HEALTH = {
  ok: true,
  service: 'gistory-relay',
  checkedAt: new Date().toISOString(),
  checks: [
    { id: 'relay', label: 'Relay route', ok: true, detail: 'Answered this request' },
    { id: 'd1', label: 'D1 database', ok: true, detail: 'Query completed' },
  ],
  capabilities: {
    sync: true,
    oneTimeSecrets: true,
    objectStorage: true,
    turnstile: true,
    backgroundWake: true,
  },
}

async function openSecurity(browser, baseUrl, respond) {
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  await page.setViewport({ width: 1280, height: 900 })
  await page.setRequestInterception(true)
  let healthCalls = 0
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/health') {
      healthCalls += 1
      void request.respond(respond)
      return
    }
    void request.continue()
  })
  await page.goto(`${baseUrl}/security/`, { waitUntil: 'networkidle2', timeout: 60000 })
  return { context, page, healthCalls: () => healthCalls }
}

export default async function run({ check, eq, baseUrl, browser }) {
  {
    const { context, page, healthCalls } = await openSecurity(browser, baseUrl, {
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(HEALTH),
    })
    await page.waitForSelector('.security-state.ok', { timeout: 10000 })

    eq('the security page renders one h1', (await page.$$('h1')).length, 1)
    check(
      'the h1 names security, audits, and status',
      (await page.$eval('h1', el => el.textContent || '')).includes('Security, audits, and status'),
    )
    eq('the page carries three audit tables', (await page.$$('.security-table')).length, 3)
    check(
      'the live card names the relay checks',
      (await page.$eval('.security-health', el => el.textContent || '')).includes('D1 database'),
    )
    check(
      'the live card names configured capabilities',
      (await page.$eval('.security-health', el => el.textContent || '')).includes('R2 object storage'),
    )
    check(
      'the static claim names AES-GCM',
      (await page.$eval('.legal-body', el => el.textContent || '')).includes('AES-GCM'),
    )
    check(
      'the audit battery names sync smoke',
      (await page.$eval('.legal-body', el => el.textContent || '')).includes('npm run sync:smoke'),
    )
    check(
      'the storage table discloses passkey metadata and token lifetimes',
      (await page.$eval('.legal-body', el => el.textContent || '')).includes('WebAuthn public key') &&
        (await page.$eval('.legal-body', el => el.textContent || '')).includes('one-use challenge value') &&
        (await page.$eval('.legal-body', el => el.textContent || '')).includes('five-minute link codes') &&
        (await page.$eval('.legal-body', el => el.textContent || '')).includes('30-day entitlement tokens'),
    )
    check(
      'the page links to the privacy page with a trailing slash',
      (await page.$('a[href="/privacy/"]')) !== null,
    )
    check(
      'the page links to the source repository',
      (await page.$('a[href="https://github.com/dhaupin/gistory"]')) !== null,
    )
    check(
      'the page links the security policy and private report path',
      (await page.$('a[href="https://github.com/dhaupin/gistory/blob/main/SECURITY.md"]')) !== null &&
        (await page.$('a[href="https://github.com/dhaupin/gistory/security/advisories/new"]')) !== null,
    )
    check(
      'the page links the machine-readable security contact',
      (await page.$('a[href="/.well-known/security.txt"]')) !== null,
    )
    check(
      'the page discloses the lander CDN and the no-third-party-audit limit',
      (await page.$eval('.legal-body', el => el.textContent || '')).includes('jsDelivr') &&
        (await page.$eval('.legal-body', el => el.textContent || '')).includes('not a third-party security audit'),
    )
    const overflow = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
    }))
    check('desktop has no horizontal overflow', overflow.scrollW <= overflow.clientW + 1, JSON.stringify(overflow))

    const callsBefore = healthCalls()
    await page.click('.security-recheck')
    const deadline = Date.now() + 10000
    while (healthCalls() <= callsBefore && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    check('the re-check button runs another probe', healthCalls() > callsBefore, `${healthCalls()} calls`)

    await page.close()
    await context.close()
  }

  {
    const { context, page } = await openSecurity(browser, baseUrl, {
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'not found' }),
    })
    await page.waitForSelector('.security-state.unreachable', { timeout: 10000 })
    check(
      'a missing relay endpoint is named honestly',
      (await page.$eval('.security-health', el => el.textContent || '')).includes('No relay health endpoint'),
    )
    check(
      'the static audit commands still render without a relay',
      (await page.$eval('.legal-body', el => el.textContent || '')).includes('npm run crashtest:run'),
    )
    await page.close()
    await context.close()
  }

  {
    const { context, page } = await openSecurity(browser, baseUrl, {
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        ...HEALTH,
        ok: false,
        checks: [
          { id: 'relay', label: 'Relay route', ok: true, detail: 'Answered this request' },
          { id: 'd1', label: 'D1 database', ok: false, detail: 'Query failed' },
        ],
      }),
    })
    await page.waitForSelector('.security-state.degraded', { timeout: 10000 })
    check(
      'a degraded relay reports the failing check',
      (await page.$eval('.security-health', el => el.textContent || '')).includes('Query failed'),
    )
    await page.close()
    await context.close()
  }
}
