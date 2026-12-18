// Deleting a message or thread must offer to revoke the one-time secrets
// attached to it. The default stays non-destructive: an unchecked box leaves
// the secret active, which is the pre-feature behaviour and the safe choice.

import { clickButtonByText, openPage, settle } from '../../scripts/lib/browser.mjs'

const MESSAGE_SECRET = 'secretdeletemsg001'
const THREAD_SECRET = 'secretdeletethr001'

function record(id, { threadId = 't1', messageId } = {}) {
  const now = Date.now()
  return {
    id,
    urlKey: 'a'.repeat(43),
    fileKey: 'b'.repeat(43),
    label: id,
    createdAt: now,
    expiresAt: null,
    passwordRequired: false,
    version: 1,
    size: 0,
    status: 'active',
    updatedAt: now,
    threadId,
    ...(messageId ? { messageId } : {}),
  }
}

function seedWith(records, { messages = true, messageList } = {}) {
  return {
    gistory_sort: 'createdAt_asc',
    gistory_projects: [],
    gistory_threads: [{
      id: 't1',
      name: 'Refactor the sync layer',
      projectIds: [],
      createdAt: 1700000000000,
      updatedAt: 1700000500000,
    }],
    gistory_messages: {
      t1: messageList ?? (messages
        ? [{ id: 'm1', threadId: 't1', content: 'A prompt with a secret attached.', createdAt: 1700000010000 }]
        : []),
    },
    gistory_deleted: { threads: {}, messages: {}, projects: {} },
    gistory_secrets_token: 'test-token',
    gistory_secrets_registry: records,
  }
}

async function interceptRevokes(page, { status = 200, body = { ok: true }, gate, onRequest } = {}) {
  const revoked = []
  await page.setRequestInterception(true)
  page.on('request', async request => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/secrets/') && url.pathname.endsWith('/revoke')) {
      revoked.push(decodeURIComponent(url.pathname.split('/').at(-2)))
      if (onRequest) onRequest()
      if (gate) await gate
      await request.respond({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })
      return
    }
    void request.continue()
  })
  return revoked
}

async function registryStatus(page, id) {
  return page.evaluate(secretId => {
    const registry = JSON.parse(localStorage.getItem('gistory_secrets_registry') || '[]')
    return registry.find(record => record.id === secretId)?.status
  }, id)
}

async function deleteMessage(page) {
  const clicked = await page.evaluate(() => {
    const button = document.querySelector('[aria-label="Delete message"]')
    if (!button) return false
    button.click()
    return true
  })
  if (!clicked) throw new Error('no message delete button')
  await settle(page)
}

async function clickConfirm(page) {
  const clicked = await page.evaluate(() => {
    const button = document.querySelector('.modal-actions .btn-danger')
    if (!button) return false
    button.click()
    return true
  })
  if (!clicked) throw new Error('no delete button in the confirm dialog')
}

async function waitForDialogClosed(page) {
  // The home board may also show the first-run tour, so wait for this dialog's
  // own checkbox rather than for every modal to be gone.
  await page.waitForFunction(() => !document.querySelector('.modal-option'), { timeout: 10000 })
}

async function confirmDelete(page) {
  await clickConfirm(page)
  await waitForDialogClosed(page)
}

export const name = 'secrets-delete-revoke'

export default async function run({ check, browser, baseUrl }) {
  {
    const page = await openPage(browser, {
      url: baseUrl + '#/t1',
      seed: seedWith([record(MESSAGE_SECRET, { messageId: 'm1' })]),
    })
    const revoked = await interceptRevokes(page)
    await deleteMessage(page)

    const copy = await page.$eval('.modal-message', el => el.textContent || '')
    check('message delete names the active attached secret', copy.includes('1 active one-time secret'), copy)
    check('message delete offers a revoke checkbox',
      await page.$eval('.modal-option input[type="checkbox"]', el => !!el).catch(() => false))

    await page.$eval('.modal-option input[type="checkbox"]', el => el.click())
    await confirmDelete(page)
    await page.waitForFunction(secretId => {
      const registry = JSON.parse(localStorage.getItem('gistory_secrets_registry') || '[]')
      return registry.find(record => record.id === secretId)?.status === 'revoked'
    }, { timeout: 10000 }, MESSAGE_SECRET)

    check('checked revoke calls the relay before deleting', revoked.includes(MESSAGE_SECRET), revoked.join(','))
    check('the local registry marks the secret revoked',
      await registryStatus(page, MESSAGE_SECRET) === 'revoked')
    check('the message is still deleted after the revoke',
      await page.evaluate(() => (JSON.parse(localStorage.getItem('gistory_messages') || '{}').t1 || []).length === 0))
    await page.close()
  }

  {
    const page = await openPage(browser, {
      url: baseUrl + '#/t1',
      seed: seedWith([record(MESSAGE_SECRET, { messageId: 'm1' })]),
    })
    const revoked = await interceptRevokes(page)
    await deleteMessage(page)
    check('unchecked is the default revoke choice',
      await page.$eval('.modal-option input[type="checkbox"]', el => el.checked) === false)
    await confirmDelete(page)

    check('unchecked delete does not call the revoke route', revoked.length === 0, revoked.join(','))
    check('unchecked delete leaves the secret active',
      await registryStatus(page, MESSAGE_SECRET) === 'active')
    check('unchecked delete still removes the message',
      await page.evaluate(() => (JSON.parse(localStorage.getItem('gistory_messages') || '{}').t1 || []).length === 0))
    await page.close()
  }

  {
    const page = await openPage(browser, {
      url: baseUrl + '#/t1',
      seed: seedWith([record(MESSAGE_SECRET, { messageId: 'm1' })], {
        messageList: [
          { id: 'm1', threadId: 't1', content: 'The message with a secret.', createdAt: 1700000010000 },
          { id: 'm2', threadId: 't1', content: 'A plain message.', createdAt: 1700000020000 },
        ],
      }),
    })
    const revoked = await interceptRevokes(page)
    await page.click('button[aria-label="Select messages"]')
    await settle(page)
    await page.evaluate(() => {
      const selectAll = Array.from(document.querySelectorAll('.bulk-bar button'))
        .find(button => button.textContent?.trim() === 'Select all')
      if (selectAll) selectAll.click()
    })
    await settle(page)
    await page.evaluate(() => {
      const remove = Array.from(document.querySelectorAll('.bulk-bar button'))
        .find(button => button.textContent?.trim() === 'Delete')
      if (remove) remove.click()
    })
    await settle(page)

    const copy = await page.$eval('.modal-message', el => el.textContent || '')
    check('bulk delete names only the selected message secret', copy.includes('1 active one-time secret'), copy)
    check('bulk delete offers a revoke checkbox',
      await page.$eval('.modal-option input[type="checkbox"]', el => !!el).catch(() => false))

    await page.$eval('.modal-option input[type="checkbox"]', el => el.click())
    await confirmDelete(page)
    await page.waitForFunction(secretId => {
      const registry = JSON.parse(localStorage.getItem('gistory_secrets_registry') || '[]')
      return registry.find(record => record.id === secretId)?.status === 'revoked'
    }, { timeout: 10000 }, MESSAGE_SECRET)

    check('bulk revoke calls the relay once for the selected secret',
      revoked.filter(id => id === MESSAGE_SECRET).length === 1, revoked.join(','))
    check('bulk delete removes every selected message',
      await page.evaluate(() => (JSON.parse(localStorage.getItem('gistory_messages') || '{}').t1 || []).length === 0))
    await page.close()
  }

  {
    const page = await openPage(browser, {
      url: baseUrl + '#/t1',
      seed: seedWith([record(MESSAGE_SECRET, { messageId: 'm1' })]),
    })
    let releaseGate
    const gate = new Promise(resolve => { releaseGate = resolve })
    let markRequest
    const requestSeen = new Promise(resolve => { markRequest = resolve })
    const revoked = await interceptRevokes(page, { gate, onRequest: markRequest })
    await deleteMessage(page)
    await page.$eval('.modal-option input[type="checkbox"]', el => el.click())
    await page.evaluate(() => {
      const button = document.querySelector('.modal-actions .btn-danger')
      button?.click()
      button?.click()
    })
    await requestSeen
    await page.waitForFunction(
      () => document.querySelector('.modal')?.getAttribute('aria-busy') === 'true',
      { timeout: 10000 },
    )
    check('a double click sends one revoke request', revoked.length === 1, revoked.join(','))
    await page.keyboard.press('Escape')
    await settle(page)
    check('Escape cannot dismiss the confirm while a revoke is in flight',
      await page.$('.modal-option') !== null)
    await page.evaluate(() => document.querySelector('.modal-overlay')?.click())
    await settle(page)
    check('an overlay click cannot dismiss the confirm while a revoke is in flight',
      await page.$('.modal-option') !== null)

    releaseGate()
    await waitForDialogClosed(page)
    await page.waitForFunction(secretId => {
      const registry = JSON.parse(localStorage.getItem('gistory_secrets_registry') || '[]')
      return registry.find(record => record.id === secretId)?.status === 'revoked'
    }, { timeout: 10000 }, MESSAGE_SECRET)

    check('the blocked revoke still completes', revoked.includes(MESSAGE_SECRET), revoked.join(','))
    check('the message is deleted after the delayed revoke',
      await page.evaluate(() => (JSON.parse(localStorage.getItem('gistory_messages') || '{}').t1 || []).length === 0))
    await page.close()
  }

  {
    const page = await openPage(browser, {
      url: baseUrl + '#/t1',
      seed: seedWith([record(MESSAGE_SECRET, { messageId: 'm1' })]),
    })
    const revoked = await interceptRevokes(page, {
      status: 500,
      body: { error: 'relay unavailable', code: 'test' },
    })
    await deleteMessage(page)
    await page.$eval('.modal-option input[type="checkbox"]', el => el.click())
    await clickConfirm(page)
    await page.waitForFunction(
      () => document.querySelector('.notice-host')?.textContent?.includes('could not be revoked'),
      { timeout: 10000 },
    )
    const warning = await page.$eval('.notice-host', el => el.textContent || '')

    check('a failed revoke reports the surviving secret', warning.includes('could not be revoked'), warning)
    check('a failed revoke uses an alert role',
      await page.$eval('.notice-host', el => el.getAttribute('role')) === 'alert')
    await waitForDialogClosed(page)
    check('a failed revoke still deletes the source',
      await page.evaluate(() => (JSON.parse(localStorage.getItem('gistory_messages') || '{}').t1 || []).length === 0))
    check('a failed revoke leaves the secret active',
      await registryStatus(page, MESSAGE_SECRET) === 'active')
    check('a failed revoke attempted the relay call', revoked.includes(MESSAGE_SECRET), revoked.join(','))
    await page.click('.notice-dismiss')
    await page.waitForFunction(() => !document.querySelector('.notice-host'), { timeout: 5000 })
    check('the surviving-secret notice can be dismissed', await page.$('.notice-host') === null)
    await page.close()
  }

  {
    const page = await openPage(browser, {
      url: baseUrl + '#/t1',
      seed: seedWith([record(MESSAGE_SECRET, { messageId: 'm1' })]),
    })
    const revoked = await interceptRevokes(page, {
      status: 401,
      body: { error: 'session expired', code: 'unauthorized' },
    })
    await deleteMessage(page)
    await page.$eval('.modal-option input[type="checkbox"]', el => el.click())
    await clickConfirm(page)
    await page.waitForFunction(
      () => document.querySelector('.modal .sync-error')?.textContent?.includes('session expired'),
      { timeout: 10000 },
    )
    const warning = await page.$eval('.modal .sync-error', el => el.textContent || '')
    await settle(page)

    check('an expired desk session is named', warning.includes('session expired'), warning)
    check('an expired session reports inline with an alert role',
      await page.$eval('.modal .sync-error', el => el.getAttribute('role')) === 'alert')
    check('an expired session keeps the source',
      await page.evaluate(() => (JSON.parse(localStorage.getItem('gistory_messages') || '{}').t1 || []).length === 1))
    check('an expired session keeps the secret active',
      await registryStatus(page, MESSAGE_SECRET) === 'active')
    check('an expired session clears the stored desk token',
      await page.evaluate(() => localStorage.getItem('gistory_secrets_token') === null))
    check('an expired session leaves the confirm open for a retry',
      await page.$('.modal-option') !== null)
    check('an expired session attempted the relay call', revoked.includes(MESSAGE_SECRET), revoked.join(','))
    await page.close()
  }

  {
    // The standalone desk is often open in another tab. Its registry write
    // must reach this tab's delete dialog without a reload; browser mode reads
    // the hydrated mem map, so the storage event has to adopt the new value.
    const page = await openPage(browser, {
      url: baseUrl + '#/',
      seed: seedWith([]),
    })
    const sibling = await page.browserContext().newPage()
    await sibling.goto(baseUrl + '/robots.txt')
    await sibling.evaluate(secret => {
      localStorage.setItem('gistory_secrets_registry', JSON.stringify([secret]))
    }, record(THREAD_SECRET))
    await settle(page, 600)
    await page.evaluate(() => {
      document.querySelector('button[aria-label="Actions for Refactor the sync layer"]')?.click()
    })
    await settle(page)
    await clickButtonByText(page, 'Delete')

    const copy = await page.$eval('.modal-message', el => el.textContent || '')
    check('a secret written by another tab reaches the delete dialog',
      copy.includes('1 active one-time secret'), copy)
    check('another tab\'s secret offers the revoke checkbox',
      await page.$eval('.modal-option input[type="checkbox"]', el => !!el).catch(() => false))
    await page.close()
  }

  {
    const page = await openPage(browser, {
      url: baseUrl + '#/',
      seed: seedWith([record(THREAD_SECRET)], { messages: false }),
    })
    const revoked = await interceptRevokes(page)
    await page.click('button[aria-label="Actions for Refactor the sync layer"]')
    await settle(page)
    await clickButtonByText(page, 'Delete')

    const copy = await page.$eval('.modal-message', el => el.textContent || '')
    check('thread delete names the active attached secret', copy.includes('1 active one-time secret'), copy)
    check('thread delete offers a revoke checkbox',
      await page.$eval('.modal-option input[type="checkbox"]', el => !!el).catch(() => false))

    await page.$eval('.modal-option input[type="checkbox"]', el => el.click())
    await confirmDelete(page)
    await page.waitForFunction(secretId => {
      const registry = JSON.parse(localStorage.getItem('gistory_secrets_registry') || '[]')
      return registry.find(record => record.id === secretId)?.status === 'revoked'
    }, { timeout: 10000 }, THREAD_SECRET)

    check('thread revoke calls the relay for the thread secret',
      revoked.includes(THREAD_SECRET), revoked.join(','))
    check('thread revoke updates the local registry',
      await registryStatus(page, THREAD_SECRET) === 'revoked')
    check('the thread is deleted after the revoke',
      await page.evaluate(() => !(JSON.parse(localStorage.getItem('gistory_threads') || '[]').some(thread => thread.id === 't1'))))
    await page.close()
  }

  {
    // The board's own delete flow is separate from ThreadView's. A partial
    // revoke must leave the surviving secret visible after the thread goes.
    const page = await openPage(browser, {
      url: baseUrl + '#/',
      seed: seedWith([record(THREAD_SECRET)], { messages: false }),
    })
    const revoked = await interceptRevokes(page, {
      status: 500,
      body: { error: 'relay unavailable', code: 'test' },
    })
    await page.click('button[aria-label="Actions for Refactor the sync layer"]')
    await settle(page)
    await clickButtonByText(page, 'Delete')
    await page.$eval('.modal-option input[type="checkbox"]', el => el.click())
    await clickConfirm(page)
    await page.waitForFunction(
      () => document.querySelector('.notice-host')?.textContent?.includes('could not be revoked'),
      { timeout: 10000 },
    )

    check('the board reports a surviving secret above the page',
      (await page.$eval('.notice-host', el => el.textContent || '')).includes('could not be revoked'))
    check('the board failure has an alert role',
      await page.$eval('.notice-host', el => el.getAttribute('role')) === 'alert')
    check('the board still deletes the thread after a failed revoke',
      await page.evaluate(() => !(JSON.parse(localStorage.getItem('gistory_threads') || '[]').some(thread => thread.id === 't1'))))
    check('the board failure leaves the secret active',
      await registryStatus(page, THREAD_SECRET) === 'active')
    check('the board attempted the relay call', revoked.includes(THREAD_SECRET), revoked.join(','))
    await page.close()
  }

  {
    // The sidebar carries a third copy of the same delete flow.
    const page = await openPage(browser, {
      url: baseUrl + '#/',
      seed: seedWith([record(THREAD_SECRET)], { messages: false }),
    })
    const revoked = await interceptRevokes(page, {
      status: 500,
      body: { error: 'relay unavailable', code: 'test' },
    })
    await page.click('.btn-burger')
    await page.waitForSelector('.sidebar')
    await settle(page)
    await page.click('.sidebar button[aria-label="Actions for Refactor the sync layer"]')
    await settle(page)
    await clickButtonByText(page, 'Delete')
    await settle(page)
    await page.$eval('.modal-option input[type="checkbox"]', el => el.click())
    await clickConfirm(page)
    await page.waitForFunction(
      () => document.querySelector('.notice-host')?.textContent?.includes('could not be revoked'),
      { timeout: 10000 },
    )

    check('the sidebar reports a surviving secret above the page',
      (await page.$eval('.notice-host', el => el.textContent || '')).includes('could not be revoked'))
    check('the sidebar still deletes the thread after a failed revoke',
      await page.evaluate(() => !(JSON.parse(localStorage.getItem('gistory_threads') || '[]').some(thread => thread.id === 't1'))))
    check('the sidebar attempted the relay call', revoked.includes(THREAD_SECRET), revoked.join(','))
    await page.close()
  }

  {
    // Deleting the open thread unmounts ThreadView. The warning has to live
    // above the page, or the user never sees that a secret survived.
    const page = await openPage(browser, {
      url: baseUrl + '#/t1',
      seed: seedWith([record(THREAD_SECRET)], { messages: false }),
    })
    await interceptRevokes(page, {
      status: 500,
      body: { error: 'relay unavailable', code: 'test' },
    })
    await page.click('button[aria-label="Thread actions"]')
    await settle(page)
    await clickButtonByText(page, 'Delete')
    await settle(page)
    await page.$eval('.modal-option input[type="checkbox"]', el => el.click())
    await clickConfirm(page)
    await page.waitForFunction(
      () => document.querySelector('.notice-host')?.textContent?.includes('could not be revoked'),
      { timeout: 10000 },
    )

    check('a thread-delete warning survives leaving the thread view',
      (await page.$eval('.notice-host', el => el.textContent || '')).includes('could not be revoked'))
    check('the thread-delete warning has an alert role',
      await page.$eval('.notice-host', el => el.getAttribute('role')) === 'alert')
    check('the thread is gone after the warned delete',
      await page.evaluate(() => !(JSON.parse(localStorage.getItem('gistory_threads') || '[]').some(thread => thread.id === 't1'))))
    await page.close()
  }
}
