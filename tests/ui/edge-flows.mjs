// Edge flows the other suites do not reach: archive-while-viewing, palette
// create-from-query, overlay stacking between the first-run tour and the
// palette, trash Back navigation, and the bulk unpin + pinned badges.
//
// This suite started life as a throwaway QC probe (`_qc-probe.mjs`) that found
// a real bug — Ctrl+K during the onboarding tour opened the palette OVER it
// and let the user strand the tour underneath — and was promoted to keep
// guarding those seams.

import { SEED, clickSelector, openPage, settle } from '../../scripts/lib/browser.mjs'

export const name = 'edge-flows'

const threads = (page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('gistory_threads') || '[]'))

const projects = (page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('gistory_projects') || '[]'))

/** Click the first element matching `selector` whose trimmed text equals `text`. */
async function clickByText(page, selector, text) {
  const handles = await page.$$(selector)
  for (const handle of handles) {
    if ((await handle.evaluate(el => (el.textContent || '').trim())) === text) {
      await handle.click()
      await settle(page, 300)
      return
    }
  }
  throw new Error(`no element matching "${selector}" with text "${text}"`)
}

const hash = (page) => page.evaluate(() => window.location.hash)
const count = (page, sel) => page.$$(sel).then(a => a.length)

export default async function run({ check, eq, baseUrl, browser }) {
  // --- A. Archive the thread you are currently viewing -----------------------
  {
    const page = await openPage(browser, { url: baseUrl + '#/t1', seed: SEED })
    await settle(page, 400)
    // ThreadView's own menu trigger (not the sidebar's).
    const triggers = await page.$$('.action-menu-trigger')
    let opened = false
    for (const t of triggers) {
      const inSidebar = await t.evaluate(el => !!el.closest('.sidebar'))
      if (!inSidebar) { await t.click(); await settle(page, 300); opened = true; break }
    }
    check('A: thread menu opens', opened)
    await clickByText(page, '.action-menu-item', 'Archive')
    check('A: route stays on the open thread', (await hash(page)).startsWith('#/t1'), await hash(page))
    check('A: thread view still renders (no crash)', (await count(page, '.app')) === 1 && (await page.$eval('body', b => b.innerText.length)) > 20)

    await page.evaluate(() => { window.location.hash = '#/' })
    await settle(page, 400)
    eq('A: archived row left the main board', (await count(page, '.thread-item:not(.archived)')), SEED.gistory_threads.length - 1)
    eq('A: archived section renders the row', (await count(page, '.thread-item.archived')), 1)

    // Restore from the archived row's own menu.
    await clickSelector(page, '.thread-item.archived .action-menu-trigger')
    await clickByText(page, '.thread-item.archived .action-menu-item', 'Restore')
    await page.evaluate(() => { window.location.hash = '#/' })
    await settle(page, 400)
    eq('A: restore puts the thread back on the board', (await count(page, '.thread-item:not(.archived)')), SEED.gistory_threads.length)
    eq('A: archived section empty after restore', (await count(page, '.thread-item.archived')), 0)
    await page.close()
  }

  // --- B. Palette create-from-query ------------------------------------------
  {
    const page = await openPage(browser, { url: baseUrl + '#/', seed: SEED })
    await settle(page, 300)
    await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control')
    await settle(page, 300)
    eq('B: palette opens', (await count(page, '.palette')), 1)
    await page.type('.palette-input', 'edge flows thread')
    await page.keyboard.press('Enter')
    await settle(page, 500)
    eq('B: Enter on create row closes the palette', (await count(page, '.palette')), 0)
    check('B: create row navigates to the new thread', /^#\/t/.test(await hash(page)), await hash(page))
    const names = (await threads(page)).map(t => t.name)
    eq('B: exactly one thread created', names.filter(n => n === 'edge flows thread').length, 1)
    await page.close()
  }

  // --- C. Ctrl+K while the first-run tour is open (overlay stacking) ---------
  // Regression: the palette used to paint OVER the tour (shared z-index, later
  // in the DOM) and could navigate away while the tour stayed stranded.
  {
    const page = await openPage(browser, { url: baseUrl + '#/', seed: {} })
    await settle(page, 400)
    eq('C: tour is open on first run', (await count(page, '.onboarding')), 1)
    await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control')
    await settle(page, 300)
    eq('C: palette stays closed under the tour', (await count(page, '.palette')), 0)

    // Ctrl+K works again once the tour is dismissed.
    await clickByText(page, '.onboarding-actions button', 'Skip tour')
    await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control')
    await settle(page, 300)
    eq('C: palette opens after the tour is dismissed', (await count(page, '.palette')), 1)
    await page.keyboard.press('Escape')
    eq('C: Escape closes the palette', (await count(page, '.palette')), 0)
    await page.close()
  }

  // --- D. Trash Back ----------------------------------------------------------
  {
    const page = await openPage(browser, {
      url: baseUrl + '#/trash',
      seed: { ...SEED, gistory_deleted: { threads: { tGONE: Date.now() }, messages: {}, projects: {} } },
    })
    await settle(page, 400)
    eq('D: trash page renders', (await count(page, '.trash-page')), 1)
    await clickByText(page, 'button', 'Back')
    eq('D: Back returns to the board', await hash(page), '#/')
    await page.close()
  }

  // --- E. Bulk unpin + pinned badges ------------------------------------------
  {
    // Two pinned threads (t1, t3) and one pinned project (p2), mirroring the
    // audit's ARRANGED_SEED arrangement.
    const seed = structuredClone(SEED)
    seed.gistory_threads = seed.gistory_threads.map(t =>
      t.id === 't1' || t.id === 't3' ? { ...t, pinned: true, pinnedAt: t.updatedAt ?? t.createdAt } : t)
    seed.gistory_projects = seed.gistory_projects.map(p =>
      p.id === 'p2' ? { ...p, pinned: true, pinnedAt: p.createdAt } : p)

    const page = await openPage(browser, { url: baseUrl + '#/', seed })
    await settle(page, 400)
    eq('E: the unpin-all control appears with 3 pins', (await count(page, '.unpin-all')), 1)
    check('E: the control names the pin count', (await page.$eval('.unpin-all', el => el.textContent)).includes('3'), '')

    // Badges: sidebar project groups show pinned threads inside them
    // (t1 and t3 both live in project p1).
    await clickSelector(page, '.btn-burger')
    await settle(page, 300)
    const labels = await page.$$eval('.project-label', els => els.map(el => ({
      text: el.textContent,
      badge: el.querySelector('.pin-badge')?.textContent?.trim() || '',
      icon: !!el.querySelector('.pin-badge svg'),
    })))
    const gistoryLabel = labels.find(label => label.text.startsWith('Gistory'))
    check(
      'E: sidebar group badge counts pinned threads with an icon',
      !!gistoryLabel && gistoryLabel.badge === '2' && gistoryLabel.icon,
      JSON.stringify(labels),
    )
    const emptyProjectDisabled = await page.$$eval('.project-label', els => {
      const el = els.find(e => e.textContent.startsWith('Empty project'))
      return el ? el.disabled === true : null
    })
    check('E: an empty project label is disabled, not a dead click', emptyProjectDisabled === true, String(emptyProjectDisabled))
    await page.evaluate(() => {
      const el = [...document.querySelectorAll('.project-label')].find(e => e.textContent.startsWith('Gistory'))
      el?.focus()
    })
    await page.keyboard.press('Enter')
    await settle(page, 350)
    const keyboardHash = await page.evaluate(() => window.location.hash)
    check('E: a sidebar project label opens its first thread from the keyboard', keyboardHash === '#/t1' || keyboardHash === '#/t3', keyboardHash)
    await page.evaluate(() => {
      document.querySelector('.sidebar .btn-icon[aria-label="Close menu"]')?.click()
      window.location.hash = '#/'
    })
    await settle(page, 300)

    // Unpinning is bulk: every pin of the kind clears in one click.
    await page.click('.unpin-all')
    await settle(page, 300)
    const stored = { threads: await threads(page), projects: await projects(page) }
    check('E: no thread stays pinned', stored.threads.every(t => !t.pinned), JSON.stringify(stored.threads.filter(t => t.pinned)))
    check('E: the pinned project is unpinned', stored.projects.every(p => !p.pinned), '')
    eq('E: the control disappears at zero pins', (await count(page, '.unpin-all')), 0)
    eq('E: no badge remains', (await count(page, '.pin-badge')), 0)
    await page.close()
  }

  // --- F. Absolute timestamps in a fixed zone ----------------------------------
  // The UTC seed pins every stamp: t1 was edited 40s after creation, t2 was
  // never edited, and 1700000600000 is 2023-11-14 22:23 UTC.
  {
    const utcSeed = { ...SEED, gistory_settings: { timeZone: 'UTC' } }
    const page = await openPage(browser, { url: baseUrl + '#/', seed: utcSeed })
    await settle(page, 400)
    const rowStamp = (id) => page.$eval(`[data-sortable-id="${id}"] .stamp`, el => el.textContent)
    eq('F: an edited thread shows an edited stamp', await rowStamp('t1'), 'edited 2023-11-14 22:21')
    eq('F: an unedited thread shows a created stamp', await rowStamp('t2'), 'created 2023-11-14 22:23')
    eq(
      'F: the stamp title carries seconds and the zone',
      await page.$eval('[data-sortable-id="t2"] .stamp', el => el.getAttribute('title')),
      '2023-11-14 22:23:20 (UTC)',
    )

    // Editing flips created -> edited with today's date (rename via the row menu).
    await clickSelector(page, '[data-sortable-id="t2"] .action-menu-trigger')
    await clickByText(page, '.action-menu-item', 'Rename')
    await page.type('[data-sortable-id="t2"] .input-name', ' (renamed)')
    await page.keyboard.press('Enter')
    await settle(page, 400)
    const after = await rowStamp('t2')
    check('F: renaming flips the stamp to an edited date', /^edited \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(after), after)
    await page.close()

    // Message heads carry their own stamps; the thread header distinguishes
    // created and edited in its title.
    const page2 = await openPage(browser, { url: baseUrl + '#/t1', seed: utcSeed })
    await settle(page2, 400)
    eq('F: every message head shows a stamp', (await count(page2, '.message-head .stamp')), 3)
    const msgStamp = await page2.$eval('.message-head .stamp', el => el.textContent)
    check('F: message stamps default to created', /^created 2023-11-14 \d{2}:\d{2}$/.test(msgStamp), msgStamp)
    eq(
      'F: the thread header title carries both times',
      await page2.$eval('.thread-title-row .stamp', el => el.getAttribute('title')),
      'Created 2023-11-14 22:13:20 (UTC) · Edited 2023-11-14 22:21:40 (UTC)',
    )
    await page2.close()
  }

  // --- G. The time zone setting -------------------------------------------------
  {
    const page = await openPage(browser, { url: baseUrl + '#/settings', seed: SEED })
    await clickByText(page, '.tab', 'General')
    eq('G: the time zone select exists', (await count(page, '.settings-section select')), 1)
    eq('G: it defaults to the device zone', await page.$eval('.settings-section select', el => el.value), '')

    // Europe/Berlin is UTC+1 in November: the same timestamp reads an hour later.
    await page.select('.settings-section select', 'Europe/Berlin')
    await settle(page, 300)
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('gistory_settings') || '{}'))
    eq('G: the choice is stored (synced shape)', { timeZone: stored.timeZone, bumped: (stored.updatedAt ?? 0) > 0 }, { timeZone: 'Europe/Berlin', bumped: true })

    await page.evaluate(() => { window.location.hash = '#/' })
    await settle(page, 400)
    eq(
      'G: board stamps render in the chosen zone',
      await page.$eval('[data-sortable-id="t2"] .stamp', el => el.textContent),
      'created 2023-11-14 23:23',
    )
    await page.close()
  }

  // --- I. Phone layout: thread rows and message actions -----------------------
  {
    const page = await openPage(browser, { url: baseUrl + '#/', seed: SEED, width: 390, height: 844 })
    await settle(page, 300)
    const row = await page.evaluate(() => {
      const item = [...document.querySelectorAll('.home-board .thread-item')].find(el =>
        el.textContent.includes('A deliberately very long thread name'),
      )
      const name = item?.querySelector('.thread-name')
      const meta = item?.querySelector('.thread-meta')
      const nr = name?.getBoundingClientRect()
      const mr = meta?.getBoundingClientRect()
      return nr && mr
        ? { nameWidth: nr.width, nameHeight: nr.height, nameBottom: nr.bottom, metaTop: mr.top }
        : null
    })
    check(
      'I: a long thread name gets the full row on a phone',
      !!row && row.nameWidth > 150,
      JSON.stringify(row),
    )
    check(
      'I: the thread stamp moves below the name instead of squeezing it',
      !!row && row.metaTop >= row.nameBottom - 1,
      JSON.stringify(row),
    )
    await page.close()

    const threadPage = await openPage(browser, { url: baseUrl + '#/t1', seed: SEED, width: 390, height: 844 })
    await settle(threadPage, 300)
    const actions = await threadPage.evaluate(() => {
      const group = document.querySelector('.message-head .message-actions')
      if (!group) return null
      const buttons = [...group.querySelectorAll('button')]
      const tops = buttons.map(button => Math.round(button.getBoundingClientRect().top))
      return {
        width: group.getBoundingClientRect().width,
        height: group.getBoundingClientRect().height,
        buttons: buttons.length,
        rows: new Set(tops).size,
      }
    })
    check(
      'I: message actions stay on one row on a phone',
      !!actions && actions.buttons >= 4 && actions.rows === 1 && actions.width > 150,
      JSON.stringify(actions),
    )
    await threadPage.close()
  }

  // --- J. Long unbroken names must not widen the page or push the sidebar ---
  {
    // A single long token (a URL, a code identifier) is the case that used to
    // widen the document; on a phone the fixed sidebar then sat at the layout
    // viewport's right edge, off the visual viewport.
    const longName = 'Supercalifragilisticexpialidocious'.repeat(3)
    const seed = {
      gistory_sort: 'createdAt_desc',
      gistory_projects: [{ id: 'p-long', name: longName, createdAt: 1700000000000 }],
      gistory_threads: [{ id: 't-long', name: longName, projectIds: ['p-long'], createdAt: 1700000000000 }],
      gistory_messages: { 't-long': [] },
      gistory_deleted: { threads: {}, messages: {}, projects: {} },
    }
    for (const [width, height, label] of [[390, 844, 'phone'], [320, 568, 'narrow phone'], [1280, 900, 'desktop']]) {
      const page = await openPage(browser, { url: baseUrl + '#/', seed, width, height })
      await settle(page, 300)
      const board = await page.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
      }))
      check(`J: ${label} long project name stays inside the viewport`, board.scrollW <= board.clientW + 1, JSON.stringify(board))

      for (const [hash, surface] of [['#/projects', 'projects board'], ['#/project/p-long', 'project detail'], ['#/t-long', 'thread view']]) {
        await page.evaluate((h) => { window.location.hash = h }, hash)
        await settle(page, 300)
        const view = await page.evaluate(() => ({
          scrollW: document.documentElement.scrollWidth,
          clientW: document.documentElement.clientWidth,
        }))
        check(`J: ${label} long project name stays inside the ${surface}`, view.scrollW <= view.clientW + 1, JSON.stringify(view))
      }

      await page.click('.btn-burger')
      await settle(page, 300)
      const drawer = await page.evaluate(() => {
        const side = document.querySelector('.sidebar')
        const label = side?.querySelector('.project-label')
        const sr = side?.getBoundingClientRect()
        const lr = label?.getBoundingClientRect()
        return side && sr
          ? {
              vw: window.innerWidth,
              right: sr.right,
              width: sr.width,
              scrollW: side.scrollWidth,
              clientW: side.clientWidth,
              labelRight: lr ? lr.right : null,
              docW: document.documentElement.scrollWidth,
            }
          : null
      })
      check(`J: ${label} sidebar stays inside the viewport`, !!drawer && drawer.right <= drawer.vw + 1 && drawer.width <= drawer.vw + 1, JSON.stringify(drawer))
      check(
        `J: ${label} long labels wrap inside the sidebar`,
        !!drawer && drawer.scrollW <= drawer.clientW + 1 && (drawer.labelRight === null || drawer.labelRight <= drawer.right + 1),
        JSON.stringify(drawer),
      )
      check(`J: ${label} open sidebar does not widen the document`, !!drawer && drawer.docW <= drawer.vw + 1, JSON.stringify(drawer))
      await page.close()
    }
  }

  // --- K. A long tag must not widen the page (the sidebar-gap class) --------
  {
    // A tag is user text too. Before this was pinned, one unbroken tag made the
    // phone document ~950px wide; the fixed drawer then sat at that wider
    // viewport's edge, so closing it left a blank strip on the right.
    const longTag = 'Supercalifragilisticexpialidocious'.repeat(4)
    const seed = {
      gistory_sort: 'createdAt_desc',
      gistory_projects: [],
      gistory_threads: [
        {
          id: 't-tag',
          name: 'A thread with a long tag',
          projectIds: [],
          createdAt: 1700000000000,
          metadata: { tags: [longTag] },
        },
      ],
      gistory_messages: { 't-tag': [] },
      gistory_deleted: { threads: {}, messages: {}, projects: {} },
    }
    const page = await openPage(browser, { url: baseUrl + '#/', seed, width: 390, height: 844 })
    await settle(page, 300)
    const before = await page.evaluate(() => {
      const name = document.querySelector('.thread-main .thread-name')
      return {
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        nameWidth: name ? name.getBoundingClientRect().width : 0,
      }
    })
    check('K: a long tag stays inside the phone viewport', before.scrollW <= before.clientW + 1, JSON.stringify(before))
    check('K: a long tag does not squeeze the thread name to a sliver', before.nameWidth > 100, JSON.stringify(before))

    await page.click('.btn-burger')
    await settle(page, 300)
    await page.click('[aria-label="Close menu"]')
    await settle(page, 400)
    const after = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      scrollX: window.scrollX,
    }))
    check('K: closing the menu leaves no blank strip on the right', after.scrollW <= after.clientW + 1 && after.scrollX === 0, JSON.stringify(after))

    await page.evaluate(() => { window.location.hash = '#/t-tag' })
    await settle(page, 400)
    const thread = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
    }))
    check('K: a long tag stays inside the thread view', thread.scrollW <= thread.clientW + 1, JSON.stringify(thread))
    await page.close()
  }

  // --- H. Header: icon-only Projects button + clickable logo -------------------
  {
    const page = await openPage(browser, { url: baseUrl + '#/t1', seed: SEED })
    await settle(page, 400)
    const btn = await page.$eval('.header .btn-project', el => ({ text: el.textContent.trim(), label: el.getAttribute('aria-label') }))
    eq('H: the Projects button keeps its name but drops its text', { text: btn.text, label: btn.label }, { text: '', label: 'Projects' })

    await page.click('.logo-home')
    await settle(page, 800)
    // The logo now LEAVES the app for the prerendered lander home: a real path
    // navigation to "/", no hash, lander markup. (Getting back to the board is
    // the burger menu's Dashboard link.)
    eq(
      'H: the logo drops to the lander home',
      await page.evaluate(() => ({
        path: window.location.pathname,
        hash: window.location.hash,
        lander: !!document.querySelector('.lander'),
      })),
      { path: '/', hash: '', lander: true },
    )
    await page.close()
  }
}
