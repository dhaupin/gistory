// The desk must follow a record that expires or is claimed underneath an open
// modal or a created-link panel. Both are snapshots in component state, so a
// status refresh has to reconcile them.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
const OLD_ID = 'secretexpiry00001'
const NEW_ID = 'secretexpiry00002'

function record(id, label) {
  const now = Date.now()
  return {
    id,
    urlKey: 'a'.repeat(43),
    fileKey: 'b'.repeat(43),
    label,
    createdAt: now,
    expiresAt: null,
    passwordRequired: false,
    version: 1,
    size: 0,
    status: 'active',
    updatedAt: now,
  }
}

async function openDesk(browser, baseUrl, { records = [], token = 'test-token', subject = 'device:expiry-test', statusMode: initialStatus = 'active' } = {}) {
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  let statusMode = initialStatus
  let statusCalls = 0

  await page.evaluateOnNewDocument(({ records, token }) => {
    localStorage.setItem('gistory_secrets_token', token)
    localStorage.setItem('gistory_secrets_registry', JSON.stringify(records))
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
  }, { records, token })

  await page.setRequestInterception(true)
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/secrets/status') {
      statusCalls++
      let ids = []
      try {
        const body = JSON.parse(request.postData() || '{}')
        ids = Array.isArray(body.ids) ? body.ids : []
      } catch {
        /* invalid body is not this test's concern */
      }
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          secrets: ids.map(id => ({
            id,
            status: statusMode,
            version: statusMode === 'active' ? 1 : 2,
            size: 0,
            expiresAt: statusMode === 'expired' ? Date.now() - 60_000 : null,
            passwordRequired: false,
            claimedAt: statusMode === 'claimed' ? Date.now() : null,
            claimIp: '',
            claimUa: '',
            claimCountry: '',
            views: statusMode === 'claimed' ? 1 : 0,
          })),
        }),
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
          subject,
          expiresAt: Date.now() + 60_000,
        }),
      })
      return
    }
    if (url.pathname === '/api/passkey/link/code') {
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'expiry-link-code', expiresAt: Date.now() + 300_000 }),
      })
      return
    }
    if (url.pathname === '/api/secrets' && request.method() === 'POST') {
      void request.respond({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          id: NEW_ID,
          size: 128,
          expiresAt: Date.now() + 86_400_000,
          version: 1,
          tier: 'free',
          limits: LIMITS,
        }),
      })
      return
    }
    void request.continue()
  })

  await page.goto(`${baseUrl}/secrets`, { waitUntil: 'networkidle2', timeout: 60000 })
  await page.waitForFunction(
    () => document.body.textContent.includes('Your secrets') && window.__gistoryIntervals.length > 0,
    { timeout: 15000 },
  )
  return {
    context,
    page,
    get statusCalls() {
      return statusCalls
    },
    setStatusMode(mode) {
      statusMode = mode
    },
  }
}

async function tick(page) {
  await page.evaluate(() => {
    for (const entry of window.__gistoryIntervals) entry.fn()
  })
}

export const name = 'secrets-expiry'

export default async function run({ check, baseUrl, browser }) {
  // An open password modal must close when the record is claimed.
  {
    const desk = await openDesk(browser, baseUrl, {
      records: [record(OLD_ID, 'Expiring modal')],
    })
    const { page } = desk
    await page.waitForFunction(() => document.body.textContent.includes('Expiring modal'), {
      timeout: 15000,
    })
    await page.waitForFunction(() => document.body.textContent.includes('Active'), { timeout: 15000 })
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 500)))
    const rowBox = await page.evaluate(() => {
      const row = document.querySelector('.secret-row')
      const card = row?.closest('.secrets-card')
      if (!row || !card) return null
      const r = row.getBoundingClientRect()
      const c = card.getBoundingClientRect()
      return { rowRight: r.right, rowWidth: r.width, cardRight: c.right, cardWidth: c.width }
    })
    check(
      'a secret row with four actions stays inside its card',
      !!rowBox && rowBox.rowRight <= rowBox.cardRight + 1 && rowBox.rowWidth <= rowBox.cardWidth,
      JSON.stringify(rowBox),
    )
    await page.setViewport({ width: 390, height: 900 })
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)))
    const mobileBox = await page.evaluate(() => {
      const row = document.querySelector('.secret-row')
      const card = row?.closest('.secrets-card')
      if (!row || !card) return null
      const r = row.getBoundingClientRect()
      const c = card.getBoundingClientRect()
      return {
        rowRight: r.right,
        cardRight: c.right,
        viewport: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
      }
    })
    check(
      'the same row fits a phone viewport without horizontal overflow',
      !!mobileBox &&
        mobileBox.rowRight <= mobileBox.cardRight + 1 &&
        mobileBox.scrollWidth <= mobileBox.viewport,
      JSON.stringify(mobileBox),
    )
    await page.setViewport({ width: 800, height: 600 })
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('.secret-row-actions button')].find(
        item => item.textContent.trim() === 'Password',
      )
      button?.click()
    })
    await page.waitForSelector('.secrets-modal', { timeout: 5000 })
    check('the password modal opens for an active secret', true)
    check(
      'the password modal focuses the password field',
      (await page.evaluate(() => document.activeElement?.getAttribute('placeholder'))) === 'Blank removes the password',
    )

    desk.setStatusMode('claimed')
    await tick(page)
    await page.waitForFunction(() => !document.querySelector('.secrets-modal'), { timeout: 5000 })
    check('a claimed record closes the open password modal', true)
    check(
      'the desk explains why the modal closed',
      await page.evaluate(() => document.body.textContent.includes('no longer active')),
    )

    await page.close()
    await desk.context.close()
  }

  // An expired record must not render the double word "expires expired";
  // the expiry line is the only place the status and the timestamp meet.
  {
    const desk = await openDesk(browser, baseUrl, {
      records: [record(OLD_ID, 'Expired copy')],
      statusMode: 'expired',
    })
    const { page } = desk
    await page.waitForFunction(() => document.body.textContent.includes('Expired copy'), { timeout: 15000 })
    await page.waitForFunction(
      () => document.querySelector('.secret-row')?.textContent.includes('expired'),
      { timeout: 15000 },
    )
    const rowText = await page.$eval('.secret-row', row => row.textContent)
    check(
      'an expired record reads as expired, not "expires expired"',
      rowText.includes('expired') && !rowText.includes('expires expired'),
      rowText,
    )
    await page.close()
    await desk.context.close()
  }

  // Camera-roll filenames have no break opportunities. The picker's filename
  // line used to widen the whole desk past a phone viewport; opening and
  // closing the fixed sidebar then left that extra width looking like a gap.
  {
    const desk = await openDesk(browser, baseUrl, { records: [record(OLD_ID, 'Long filenames')] })
    const { page } = desk
    await page.setViewport({ width: 390, height: 844 })
    await page.waitForSelector('input[type=file]', { timeout: 15000 })
    const dir = await mkdtemp(join(tmpdir(), 'gistory-secret-names-'))
    const files = []
    for (let i = 0; i < 6; i++) {
      const file = join(dir, `IMG20261214040000verylongcamerarollfilenamewithoutbreaks${i}.png`)
      await writeFile(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64'))
      files.push(file)
    }
    const picker = await page.$('input[type=file]')
    await picker.uploadFile(...files)
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)))
    const before = await page.evaluate(() => ({
      viewport: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      scrollX,
    }))
    check(
      'unbroken image filenames wrap instead of widening the desk',
      before.scrollWidth <= before.viewport,
      JSON.stringify(before),
    )

    await page.click('.btn-burger')
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)))
    await page.click('.sidebar [aria-label="Close menu"]')
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 400)))
    const after = await page.evaluate(() => ({
      viewport: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      scrollX,
    }))
    check(
      'closing the sidebar leaves no horizontal gap',
      after.scrollWidth <= after.viewport && after.scrollX === 0,
      JSON.stringify(after),
    )

    await rm(dir, { recursive: true, force: true })
    await page.close()
    await desk.context.close()
  }

  // A created-link panel must disappear when a sync tombstone removes its
  // record, not only when the status response flips it to expired.
  {
    const desk = await openDesk(browser, baseUrl)
    const { page } = desk
    await page.waitForSelector('textarea', { timeout: 15000 })
    await page.type('textarea', 'tombstoned panel')
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('button')].find(item =>
        item.textContent.includes('Create one-time link'),
      )
      button?.click()
    })
    await page.waitForSelector('.secrets-created', { timeout: 15000 })
    await page.evaluate(async id => {
      const mod = await import('/src/lib/secrets-registry.ts')
      mod.replaceSecretRegistry({ records: [], deleted: { [id]: Date.now() + 1000 } })
    }, NEW_ID)
    await page.waitForFunction(() => !document.querySelector('.secrets-created'), { timeout: 5000 })
    check('a registry tombstone clears the created-link panel', true)

    await page.close()
    await desk.context.close()
  }

  // A created-link panel must disappear when its record expires.
  {
    const desk = await openDesk(browser, baseUrl)
    const { page } = desk
    await page.waitForSelector('textarea', { timeout: 15000 })
    await page.type('textarea', 'expiring panel')
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('button')].find(item =>
        item.textContent.includes('Create one-time link'),
      )
      button?.click()
    })
    await page.waitForSelector('.secrets-created', { timeout: 15000 })
    check('the created-link panel appears after create', true)
    // The create-triggered status pass may still hold the in-flight gate.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 800)))

    desk.setStatusMode('expired')
    await tick(page)
    await page.waitForFunction(() => !document.querySelector('.secrets-created'), { timeout: 5000 })
    check('an expired record clears the created-link panel', true)
    check(
      'the desk explains why the link panel cleared',
      await page.evaluate(() => document.body.textContent.includes('copy and QR panel was cleared')),
    )

    await page.close()
    await desk.context.close()
  }
  // Success notices use the info/ok style, not the red error treatment.
  {
    const desk = await openDesk(browser, baseUrl, {
      token: 'passkey:expiryaccount0000000001',
      subject: 'passkey:expiryaccount0000000001',
    })
    const { page } = desk
    await page.waitForFunction(() => document.body.textContent.includes('Passkeys'), { timeout: 15000 })
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === 'Create link code')
      button?.click()
    })
    await page.waitForFunction(
      () => document.body.textContent.includes('Link code ready'),
      { timeout: 15000 },
    )
    const notice = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.secrets-inline')].find(item => item.textContent.includes('Link code ready'))
      return el ? { className: el.className, role: el.getAttribute('role') } : null
    })
    check(
      'a success notice uses the ok style and status role',
      !!notice && notice.className.includes('ok') && !notice.className.includes('bad') && notice.role === 'status',
      JSON.stringify(notice),
    )
    await page.close()
    await desk.context.close()
  }

}
