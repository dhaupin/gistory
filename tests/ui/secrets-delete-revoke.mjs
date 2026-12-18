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

async function interceptRevokes(page) {
  const revoked = []
  await page.setRequestInterception(true)
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/secrets/') && url.pathname.endsWith('/revoke')) {
      revoked.push(decodeURIComponent(url.pathname.split('/').at(-2)))
      void request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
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

async function confirmDelete(page) {
  const clicked = await page.evaluate(() => {
    const button = document.querySelector('.modal-actions .btn-danger')
    if (!button) return false
    button.click()
    return true
  })
  if (!clicked) throw new Error('no delete button in the confirm dialog')
  // The home board may also show the first-run tour, so wait for this dialog's
  // own checkbox rather than for every modal to be gone.
  await page.waitForFunction(() => !document.querySelector('.modal-option'), { timeout: 10000 })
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
}
