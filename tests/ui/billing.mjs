// Billing desk + public pricing page.
//
// The preview has no Pages Functions, so the billing routes are stubbed with
// the same JSON shapes the real routes return. The test checks the surface a
// user acts on: current plan, provider capability gates, chain binding, manual
// codes, and the static pricing page.

import { SEED, clickButtonByText, settle } from '../../scripts/lib/browser.mjs'

export const name = 'billing'

const FREE = {
  id: 'free',
  plan: 'free',
  label: 'Free',
  interval: 'lifetime',
  amount: 0,
  currency: null,
  priceId: null,
}

const PRO_MONTHLY = {
  id: 'pro-monthly',
  plan: 'pro',
  label: 'Pro monthly',
  interval: 'month',
  amount: 600,
  currency: 'USD',
  priceId: 'price_monthly',
}

const PRO_FOUNDER = {
  id: 'pro-founder',
  plan: 'pro',
  label: 'Pro founder lifetime',
  interval: 'lifetime',
  amount: 14900,
  currency: 'USD',
  priceId: 'price_founder',
  founder: true,
}

const STATUS_FREE = {
  subject: 'passkey:test-account',
  tier: 'free',
  plan: 'free',
  grantedPlan: null,
  source: 'default',
  status: 'active',
  currentPeriodEnd: null,
  limits: {},
  billing: {
    mode: 'manual',
    adapter: 'manual',
    capabilities: ['manual'],
    events: [],
    linked: false,
  },
}

const STATUS_PRO = {
  ...STATUS_FREE,
  tier: 'pro',
  plan: 'pro',
  grantedPlan: 'pro',
  source: 'manual',
  billing: { ...STATUS_FREE.billing, linked: true },
}

async function openBilling(browser, baseUrl, options) {
  const {
    seed = { ...SEED, gistory_onboarded: '1', gistory_secrets_token: 'audit-token' },
    plans,
    status,
    upgrade,
    checkout,
  } = options
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  await page.setViewport({ width: 1280, height: 900 })
  await page.setRequestInterception(true)
  let statusCalls = 0
  const seen = { upgrade: null, checkout: null }
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/billing/plans') {
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(plans),
      })
      return
    }
    if (url.pathname === '/api/billing/status') {
      statusCalls += 1
      const body = typeof status === 'function' ? status(statusCalls) : status
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })
      return
    }
    if (url.pathname === '/api/secrets/upgrade') {
      seen.upgrade = request.postData() || ''
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(upgrade || { tier: 'pro', limits: {}, subject: 'passkey:test-account', expiresAt: Date.now() + 60_000 }),
      })
      return
    }
    if (url.pathname === '/api/billing/checkout') {
      seen.checkout = request.postData() || ''
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(checkout || { url: 'https://checkout.example.test/session' }),
      })
      return
    }
    if (url.hostname === 'checkout.example.test') {
      void request.respond({ status: 200, contentType: 'text/html', body: '<title>Checkout</title>' })
      return
    }
    void request.continue()
  })
  await page.evaluateOnNewDocument(data => {
    for (const [key, value] of Object.entries(data)) {
      localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value))
    }
  }, seed)
  await page.goto(`${baseUrl}/#/billing`, { waitUntil: 'networkidle2', timeout: 60000 })
  return { context, page, seen, statusCalls: () => statusCalls }
}

export default async function run({ check, eq, baseUrl, browser }) {
  {
    const { context, page, seen } = await openBilling(browser, baseUrl, {
      plans: {
        mode: 'manual',
        adapter: 'manual',
        capabilities: ['manual'],
        events: [],
        plans: [FREE, PRO_MONTHLY],
      },
      status: call => (call < 3 ? STATUS_FREE : STATUS_PRO),
    })
    await page.waitForSelector('.billing-status-card', { timeout: 10000 })
    eq('billing page keeps the app shell h1', (await page.$$('h1')).length, 1)
    check(
      'the page title names billing',
      (await page.$eval('.billing-title', el => el.textContent || '')).includes('Billing'),
    )
    check(
      'the connected desk names the current Free plan',
      (await page.$eval('.billing-status-card', el => el.textContent || '')).includes('Free'),
    )
    eq('the catalog renders Free and Pro cards', (await page.$$('.billing-plan')).length, 2)
    check(
      'manual mode shows the code fallback and no hosted checkout',
      (await page.$('.billing-code')) !== null &&
        (await page.$$eval('.billing-plan .btn', buttons => buttons.some(b => (b.textContent || '').includes('Checkout not enabled')))),
    )
    await page.type('.billing-code-row input', 'PRO-CODE')
    await clickButtonByText(page, 'Apply')
    await page.waitForFunction(
      () => (document.querySelector('.billing-notice')?.textContent || '').includes('Plan updated'),
      { timeout: 10000 },
    )
    check('a manual code posts the code', seen.upgrade?.includes('PRO-CODE'), seen.upgrade || 'no request')
    check(
      'the plan badge updates after the code',
      (await page.$eval('.billing-status-card', el => el.textContent || '')).includes('Pro'),
    )
    await page.close()
    await context.close()
  }

  {
    const { context, page, seen } = await openBilling(browser, baseUrl, {
      seed: {
        ...SEED,
        gistory_onboarded: '1',
        gistory_secrets_token: 'audit-token',
        gistory_chain_id: 'chain-billing-test',
        gistory_write_secret: 'write-secret-test',
      },
      plans: {
        mode: 'stripe',
        adapter: 'stripe',
        capabilities: ['checkout', 'portal', 'webhook'],
        events: ['subscription.active', 'subscription.updated', 'subscription.canceled', 'payment.failed', 'license.granted'],
        plans: [FREE, PRO_MONTHLY, PRO_FOUNDER],
      },
      status: {
        ...STATUS_FREE,
        billing: { ...STATUS_FREE.billing, mode: 'stripe', adapter: 'stripe', capabilities: ['checkout', 'portal', 'webhook'], linked: true },
      },
    })
    await page.waitForSelector('.billing-status-card', { timeout: 10000 })
    check('Stripe mode offers hosted checkout', (await page.$$eval('.billing-plan .btn', buttons => buttons.some(b => (b.textContent || '').includes('Choose plan')))))
    check(
      'the founder card carries its launch price and badge',
      (await page.$eval('.billing-plan.founder', el => el.textContent || '')).includes('Founder') &&
        (await page.$eval('.billing-plan.founder', el => el.textContent || '')).includes('$149'),
    )
    check('a linked customer gets the portal action', (await page.$('.billing-actions .btn-secondary')) !== null)
    check('the chain binding is offered by default', await page.$eval('.billing-check input', el => el.checked))
    check(
      'the chain binding shows the chain tail',
      (await page.$eval('.billing-check', el => el.textContent || '')).includes('chain-bi') &&
        (await page.$eval('.billing-check', el => el.textContent || '')).includes('test'),
    )
    check('Stripe mode does not claim a manual code path', (await page.$('.billing-code')) === null)
    await page.click('.billing-plan .btn-primary')
    await settle(page)
    check('checkout posts the selected plan and chain', seen.checkout?.includes('pro-monthly') && seen.checkout.includes('chain-billing-test'), seen.checkout || 'no request')
    await page.close()
    await context.close()
  }

  {
    const { context, page } = await openBilling(browser, baseUrl, {
      seed: { ...SEED, gistory_onboarded: '1' },
      plans: {
        mode: 'manual',
        adapter: 'manual',
        capabilities: ['manual'],
        events: [],
        plans: [FREE, PRO_MONTHLY],
      },
      status: STATUS_FREE,
    })
    await page.waitForSelector('.billing-card', { timeout: 10000 })
    check(
      'a disconnected device is told how to connect',
      (await page.$eval('.billing-card', el => el.textContent || '')).includes('Connect to manage billing'),
    )
    check(
      'the disconnected desk links both connection paths',
      (await page.$$eval('.billing-card .btn', buttons => buttons.some(b => (b.textContent || '').includes('Open the secrets desk')))) &&
        (await page.$$eval('.billing-card .btn', buttons => buttons.some(b => (b.textContent || '').includes('Set up sync')))),
    )
    await page.close()
    await context.close()
  }

  {
    const context = await browser.createBrowserContext()
    const page = await context.newPage()
    await page.setViewport({ width: 390, height: 844 })
    await page.goto(`${baseUrl}/pricing/`, { waitUntil: 'networkidle2', timeout: 60000 })
    eq('pricing page renders one h1', (await page.$$('h1')).length, 1)
    eq('pricing page renders two plan cards', (await page.$$('.pricing-card')).length, 2)
    check('pricing names Pro', (await page.$eval('.pricing-grid', el => el.textContent || '')).includes('Pro'))
    check('pricing links the billing desk', (await page.$('a[href="/#/billing"]')) !== null)
    const overflow = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
    }))
    check('pricing has no mobile horizontal overflow', overflow.scrollW <= overflow.clientW + 1, JSON.stringify(overflow))
    await page.close()
    await context.close()
  }
}
