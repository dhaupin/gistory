// The creator desk's Revoke and Delete actions use the same confirm dialog as
// the app: Escape/overlay cancel before a request, a double click sends one,
// and a busy dialog cannot be dismissed while the relay call is in flight.

import { settle } from '../../scripts/lib/browser.mjs'

const ID = 'secretdeskact0001'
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

export const name = 'secrets-desk-actions'

async function clickAction(page, label) {
  const clicked = await page.evaluate(label => {
    const button = [...document.querySelectorAll('.secret-row-actions button')]
      .find(candidate => candidate.textContent?.includes(label))
    if (!button) return false
    button.click()
    return true
  }, label)
  if (!clicked) throw new Error(`no desk action "${label}"`)
  await settle(page)
}

async function clickConfirm(page) {
  const clicked = await page.evaluate(() => {
    const button = document.querySelector('.modal-actions .btn-danger')
    if (!button) return false
    button.click()
    return true
  })
  if (!clicked) throw new Error('no confirm button')
}

async function waitForTitle(page, title) {
  await page.waitForFunction(expected => {
    return document.querySelector('.modal-title')?.textContent === expected
  }, { timeout: 10000 }, title)
}

async function waitForDialogClosed(page) {
  await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 10000 })
}

async function registryStatus(page, id) {
  return page.evaluate(secretId => {
    const registry = JSON.parse(localStorage.getItem('gistory_secrets_registry') || '[]')
    return registry.find(record => record.id === secretId)?.status ?? null
  }, id)
}

export default async function run({ check, baseUrl, browser }) {
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  const now = Date.now()
  await page.evaluateOnNewDocument(({ id, createdAt }) => {
    localStorage.setItem('gistory_secrets_token', 'test-token')
    localStorage.setItem('gistory_secrets_registry', JSON.stringify([{
      id,
      urlKey: 'a'.repeat(43),
      fileKey: 'b'.repeat(43),
      label: 'Desk action',
      createdAt,
      expiresAt: null,
      passwordRequired: false,
      version: 1,
      size: 0,
      status: 'active',
      updatedAt: createdAt,
    }]))
  }, { id: ID, createdAt: now })

  let revokeCalls = 0
  let deleteCalls = 0
  let releaseRevoke
  const revokeGate = new Promise(resolve => { releaseRevoke = resolve })
  let markRevoke
  const revokeSeen = new Promise(resolve => { markRevoke = resolve })
  let markDelete
  const deleteSeen = new Promise(resolve => { markDelete = resolve })

  await page.setRequestInterception(true)
  page.on('request', request => {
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
          subject: 'device:desk-actions',
          expiresAt: Date.now() + 60_000,
        }),
      })
      return
    }
    if (url.pathname.endsWith(`/${ID}/revoke`)) {
      revokeCalls++
      markRevoke()
      void revokeGate.then(() => request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      }))
      return
    }
    if (url.pathname === `/api/secrets/${ID}` && request.method() === 'DELETE') {
      deleteCalls++
      markDelete()
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      })
      return
    }
    void request.continue()
  })

  await page.goto(`${baseUrl}/secrets`, { waitUntil: 'networkidle2', timeout: 60000 })
  await page.waitForSelector('.secret-row', { timeout: 15000 })

  await clickAction(page, 'Revoke')
  await waitForTitle(page, 'Revoke secret?')
  check('Revoke opens the shared confirm dialog', true)
  check('Revoke does not call the relay before confirm', revokeCalls === 0, String(revokeCalls))
  await page.keyboard.press('Escape')
  await waitForDialogClosed(page)
  check('Escape cancels a desk revoke', revokeCalls === 0, String(revokeCalls))

  await clickAction(page, 'Revoke')
  await waitForTitle(page, 'Revoke secret?')
  await page.evaluate(() => {
    const button = document.querySelector('.modal-actions .btn-danger')
    button?.click()
    button?.click()
  })
  await revokeSeen
  await page.waitForFunction(() => document.querySelector('.modal')?.getAttribute('aria-busy') === 'true')
  check('a double click sends one desk revoke', revokeCalls === 1, String(revokeCalls))
  await page.keyboard.press('Escape')
  await settle(page)
  check('Escape cannot dismiss a busy desk revoke',
    await page.$('.modal') !== null)
  await page.evaluate(() => document.querySelector('.modal-overlay')?.click())
  await settle(page)
  check('an overlay click cannot dismiss a busy desk revoke',
    await page.$('.modal') !== null)

  releaseRevoke()
  await waitForDialogClosed(page)
  await page.waitForFunction(secretId => {
    const registry = JSON.parse(localStorage.getItem('gistory_secrets_registry') || '[]')
    return registry.find(record => record.id === secretId)?.status === 'revoked'
  }, { timeout: 10000 }, ID)
  check('the desk revoke updates the local registry', await registryStatus(page, ID) === 'revoked')

  await clickAction(page, 'Delete')
  await waitForTitle(page, 'Delete secret?')
  check('Delete opens the shared confirm dialog', true)
  check('Delete does not call the relay before confirm', deleteCalls === 0, String(deleteCalls))
  await page.keyboard.press('Escape')
  await waitForDialogClosed(page)
  check('Escape cancels a desk delete', deleteCalls === 0, String(deleteCalls))

  await clickAction(page, 'Delete')
  await waitForTitle(page, 'Delete secret?')
  await clickConfirm(page)
  await deleteSeen
  await waitForDialogClosed(page)
  await page.waitForFunction(secretId => {
    const registry = JSON.parse(localStorage.getItem('gistory_secrets_registry') || '[]')
    return !registry.some(record => record.id === secretId)
  }, { timeout: 10000 }, ID)
  check('the desk delete removes the local record', await registryStatus(page, ID) === null)
  check('the desk delete calls the relay once', deleteCalls === 1, String(deleteCalls))

  await page.close()
  await context.close()
}
