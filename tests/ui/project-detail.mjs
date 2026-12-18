// Project detail is a working surface, not a dead end: an empty project must
// offer a way to create its first thread, and the projects grid must leave
// enough width for a name beside the drag handle and action menu.

import { SEED, clickButtonByText, openPage, settle } from '../../scripts/lib/browser.mjs'

export const name = 'project-detail'

export default async function run({ check, eq, baseUrl, browser }) {
  const page = await openPage(browser, { url: baseUrl + '#/project/p3' })
  await settle(page, 400)

  eq('the empty project starts with no thread rows', (await page.$$('.thread-item')).length, 0)
  check(
    'the empty project offers a create action',
    await page.$$eval('button', buttons => buttons.some(b => b.textContent.trim() === 'Create the first thread')),
  )

  await clickButtonByText(page, 'Create the first thread')
  await page.waitForSelector('input[aria-label="New thread name"]', { timeout: 5000 })
  await page.type('input[aria-label="New thread name"]', 'First prompt for empty project')
  await page.keyboard.press('Enter')
  await settle(page, 600)

  const hash = await page.evaluate(() => window.location.hash)
  check('creating a thread opens it', hash.startsWith('#/t'), hash)
  const stored = await page.evaluate(() => ({
    threads: JSON.parse(localStorage.getItem('gistory_threads') || '[]'),
    messages: JSON.parse(localStorage.getItem('gistory_messages') || '{}'),
  }))
  const created = stored.threads.find(t => t.name === 'First prompt for empty project')
  eq('the new thread belongs to the project', created?.projectIds, ['p3'])
  eq('the new thread starts with no messages', stored.messages[created?.id], [])

  await page.evaluate(() => { window.location.hash = '#/project/p1' })
  await settle(page, 400)
  await clickButtonByText(page, 'Thread')
  await page.waitForSelector('input[aria-label="New thread name"]', { timeout: 5000 })
  await page.type('input[aria-label="New thread name"]', 'Second project thread')
  await clickButtonByText(page, 'Create')
  await settle(page, 600)
  const second = (await page.evaluate(() => JSON.parse(localStorage.getItem('gistory_threads') || '[]')))
    .find(t => t.name === 'Second project thread')
  eq('the header action adds to the open project', second?.projectIds, ['p1'])

  await page.evaluate(() => { window.location.hash = '#/projects' })
  await settle(page, 400)
  const layout = await page.evaluate(() => ({
    widths: [...document.querySelectorAll('.project-card')].map(card => card.getBoundingClientRect().width),
    lines: [...document.querySelectorAll('.project-name')].map(name => {
      const range = document.createRange()
      range.selectNodeContents(name)
      return range.getClientRects().length
    }),
  }))
  check('project cards are wide enough for a name', layout.widths.every(width => width >= 250), JSON.stringify(layout))
  check('fixture project names stay on one line', layout.lines.every(lines => lines === 1), JSON.stringify(layout))

  const archivedSeed = structuredClone(SEED)
  archivedSeed.gistory_threads = archivedSeed.gistory_threads.map(thread =>
    thread.id === 't1' ? { ...thread, metadata: { ...thread.metadata, status: 'archived' } } : thread,
  )
  const archived = await openPage(browser, { url: baseUrl + '#/t1', seed: archivedSeed })
  await settle(archived, 400)
  eq(
    'an archived thread shows its status in the thread view',
    await archived.$eval('.meta-status.archived', el => el.textContent.trim()),
    'archived',
  )

  const deleting = await openPage(browser, { url: baseUrl + '#/project/p1' })
  await settle(deleting, 400)
  await deleting.click('.page-title-actions .action-menu-trigger')
  await settle(deleting, 250)
  await clickButtonByText(deleting, 'Delete')
  await settle(deleting, 250)
  eq(
    'project delete asks for confirmation',
    await deleting.$eval('#confirm-dialog-title', el => el.textContent.trim()),
    'Delete project?',
  )
  const projectHistory = await deleting.evaluate(() => history.length)
  await clickButtonByText(deleting, 'Delete')
  await settle(deleting, 600)
  const afterProjectDelete = await deleting.evaluate(() => ({
    hash: window.location.hash,
    projects: JSON.parse(localStorage.getItem('gistory_projects') || '[]'),
    threads: JSON.parse(localStorage.getItem('gistory_threads') || '[]'),
  }))
  eq('deleting the open project lands on the projects grid', afterProjectDelete.hash, '#/projects')
  check(
    'the deleted project is gone',
    !afterProjectDelete.projects.some(project => project.id === 'p1'),
    JSON.stringify(afterProjectDelete.projects),
  )
  check(
    'threads survive project deletion without the dead link',
    afterProjectDelete.threads.length > 0
      && afterProjectDelete.threads.every(thread => !thread.projectIds.includes('p1')),
    JSON.stringify(afterProjectDelete.threads),
  )
  check(
    'the deleted project route is replaced in history',
    (await deleting.evaluate(() => history.length)) === projectHistory,
    `${projectHistory} -> ${await deleting.evaluate(() => history.length)}`,
  )
  await deleting.close()
}
