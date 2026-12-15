// The recipient page must not show a password box for a secret the relay
// already considers gone. A stale `p=1` URL hint used to win over the server's
// 410, so a claimed secret still looked open until the recipient clicked.
//
// The key probe is stubbed here because the UI harness has no /api backend;
// each scenario is one response shape from the real key route.

const ID = 'abcdefghijklmnop'
const KEY = 'a'.repeat(43)
// Generated once with deriveWrapKey/wrapFileKey/sealSecret for ID and KEY.
const WRAPPED_KEY =
  'AEC1AW+lkNbXb3Iy.QfdyVW4JdhkRD1d1JK4RyLOr9gghhT3XUPEAYapUm5GwQZDKYi8jtQyBuM61y9f1'
const CIPHERTEXT = Buffer.from(
  'RyS4tYItzvkOqRXLZ6ZFBHflwikgwwnYO3RtdgUPyJeiuFCPd2vc9ygYspQNu6e0qPVPrBFtiuB7',
  'base64',
)

async function openWithKeyResponse(browser, baseUrl, respond) {
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  await page.setRequestInterception(true)
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === `/api/secrets/${ID}/key`) {
      void request.respond(respond)
      return
    }
    void request.continue()
  })
  await page.goto(`${baseUrl}/s/${ID}#k=${KEY}&p=1`, { waitUntil: 'networkidle2', timeout: 60000 })
  return { context, page }
}

export const name = 'share-status'

export default async function run({ check, eq, baseUrl, browser }) {
  {
    const { context, page } = await openWithKeyResponse(browser, baseUrl, {
      status: 410,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'This secret is no longer available' }),
    })
    await page.waitForSelector('.share-error-block', { timeout: 10000 })
    eq('a claimed secret never shows the password field', (await page.$$('.share-password')).length, 0)
    check(
      'a claimed secret says it is gone',
      (await page.$eval('.share-error-block', el => el.textContent || '')).includes('no longer available'),
    )
    check(
      'a gone secret has no Try again button',
      (await page.$$('.share-error-actions .btn-primary')).length === 0,
    )
    await page.close()
    await context.close()
  }

  {
    const { context, page } = await openWithKeyResponse(browser, baseUrl, {
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        wrappedKey: 'a.b',
        passwordRequired: false,
        version: 1,
        size: 0,
        expiresAt: null,
        status: 'active',
      }),
    })
    await page.waitForSelector('.share-reveal', { timeout: 10000 })
    eq('server metadata can clear a stale p=1 hint', (await page.$$('.share-password')).length, 0)
    check('the live secret still offers Reveal once', (await page.$$('.share-reveal')).length === 1)
    await page.close()
    await context.close()
  }

  {
    // A slow key probe may answer after the recipient has already revealed.
    // That stale 410 must not replace the revealed payload with a gone screen.
    const context = await browser.createBrowserContext()
    const page = await context.newPage()
    await page.setRequestInterception(true)
    let keyCalls = 0
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname === `/api/secrets/${ID}/key`) {
        keyCalls += 1
        const metadata = {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            wrappedKey: WRAPPED_KEY,
            passwordRequired: false,
            version: 1,
            size: CIPHERTEXT.length,
            expiresAt: null,
            status: 'active',
          }),
        }
        if (keyCalls === 1) {
          setTimeout(() => {
            void request.respond({
              status: 410,
              contentType: 'application/json',
              body: JSON.stringify({ error: 'This secret is no longer available' }),
            })
          }, 6000)
        } else {
          void request.respond(metadata)
        }
        return
      }
      if (url.pathname === `/api/secrets/${ID}/claim`) {
        void request.respond({ status: 200, contentType: 'application/octet-stream', body: CIPHERTEXT })
        return
      }
      void request.continue()
    })
    await page.goto(`${baseUrl}/s/${ID}#k=${KEY}&p=1`, { waitUntil: 'networkidle2', timeout: 60000 })
    await page.waitForSelector('.share-reveal', { timeout: 10000 })
    await page.click('.share-reveal')
    await page.waitForSelector('.share-content', { timeout: 10000 })
    await new Promise(resolve => setTimeout(resolve, 2000))
    check(
      'a stale probe does not overwrite revealed content',
      (await page.$$('.share-content')).length === 1 && (await page.$$('.share-error-block')).length === 0,
    )
    await page.close()
    await context.close()
  }

  {
    const { context, page } = await openWithKeyResponse(browser, baseUrl, {
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        wrappedKey: 'a.b',
        passwordRequired: false,
        version: 1,
        size: 0,
        expiresAt: Date.now() + 365 * 24 * 60 * 60_000,
        status: 'active',
      }),
    })
    await page.waitForSelector('.share-reveal', { timeout: 10000 })
    await new Promise(resolve => setTimeout(resolve, 150))
    check(
      'a long TTL does not make the share page expire immediately',
      (await page.$$('.share-reveal')).length === 1,
    )
    await page.close()
    await context.close()
  }

  {
    const { context, page } = await openWithKeyResponse(browser, baseUrl, {
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        wrappedKey: 'a.b',
        passwordRequired: true,
        version: 1,
        size: 0,
        expiresAt: null,
        status: 'active',
      }),
    })
    await page.waitForSelector('.share-password', { timeout: 10000 })
    eq('server metadata can add the password field', (await page.$$('.share-password')).length, 1)
    eq(
      'the password field is labeled',
      await page.$eval('input[aria-label="Secret password"]', el => el.getAttribute('aria-label')),
      'Secret password',
    )
    await page.close()
    await context.close()
  }

  {
    const { context, page } = await openWithKeyResponse(browser, baseUrl, {
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        wrappedKey: 'a.b',
        passwordRequired: false,
        version: 1,
        size: 0,
        expiresAt: Date.now() + 2500,
        status: 'active',
      }),
    })
    await page.waitForSelector('.share-expiry', { timeout: 10000 })
    check(
      'a live secret shows its expiry',
      (await page.$eval('.share-expiry', el => el.textContent || '')).includes('expires'),
    )
    await page.waitForSelector('.share-error-block', { timeout: 5000 })
    check(
      'a secret expires while the page is open',
      (await page.$eval('.share-error-block', el => el.textContent || '')).includes(
        'expired before it was opened',
      ),
    )
    eq('the reveal button is gone after expiry', (await page.$$('.share-reveal')).length, 0)
    await page.close()
    await context.close()
  }

  {
    const context = await browser.createBrowserContext()
    const page = await context.newPage()
    await page.setRequestInterception(true)
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname === `/api/secrets/${ID}/key`) {
        setTimeout(() => {
          void request.respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              wrappedKey: 'a.b',
              passwordRequired: false,
              version: 1,
              size: 0,
              expiresAt: null,
              status: 'active',
            }),
          })
        }, 6000)
        return
      }
      void request.continue()
    })
    await page.goto(`${baseUrl}/s/${ID}#k=${KEY}`, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('.share-reveal', { timeout: 7000 })
    check('a slow key probe does not hold the form hostage', true)
    await page.close()
    await context.close()
  }

  {
    const context = await browser.createBrowserContext()
    const page = await context.newPage()
    await page.evaluateOnNewDocument(() => {
      const original = window.setTimeout.bind(window)
      window.setTimeout = (fn, ms, ...args) => original(fn, ms === 60000 ? 50 : ms, ...args)
    })
    await page.setRequestInterception(true)
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname === `/api/secrets/${ID}/key`) {
        void request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            wrappedKey: WRAPPED_KEY,
            passwordRequired: false,
            version: 1,
            size: CIPHERTEXT.length,
            expiresAt: null,
            status: 'active',
          }),
        })
        return
      }
      if (url.pathname === `/api/secrets/${ID}/claim`) {
        void request.respond({
          status: 200,
          contentType: 'application/octet-stream',
          body: CIPHERTEXT,
        })
        return
      }
      void request.continue()
    })
    await page.goto(`${baseUrl}/s/${ID}#k=${KEY}`, { waitUntil: 'networkidle2', timeout: 60000 })
    await page.waitForSelector('.share-reveal', { timeout: 10000 })
    await page.click('.share-reveal')
    await page.waitForSelector('.share-content', { timeout: 10000 })
    await page.waitForSelector('.share-curtain', { timeout: 5000 })
    check(
      'revealed content locks after idle time',
      (await page.$eval('.share-curtain', el => el.textContent || '')).includes('Content hidden'),
    )
    check('the idle lock offers Show again', (await page.$$('.share-curtain button')).length === 1)
    await page.click('.share-curtain button')
    await page.waitForFunction(() => !document.querySelector('.share-curtain'), { timeout: 5000 })
    await page.waitForSelector('.share-curtain', { timeout: 5000 })
    check('Show again re-arms the idle lock', true)
    await page.close()
    await context.close()
  }

  {
    const { context, page } = await openWithKeyResponse(browser, baseUrl, {
      status: 404,
      contentType: 'text/html',
      body: '<!doctype html><title>dev server fallback</title>',
    })
    await page.waitForSelector('.share-password', { timeout: 10000 })
    eq('an HTML 404 from a backendless dev server still shows the form', (await page.$$('.share-password')).length, 1)
    await page.close()
    await context.close()
  }
}
