// The creator desk is an app surface, not a public page: /secrets must mount
// the real shell (burger, header, footer) while the recipient link /s/<id>
// stays standalone so its fragment key never enters the app router.

import { clickSelector, openPage } from '../../scripts/lib/browser.mjs'

export const name = 'secrets-shell'

export default async function run({ check, eq, baseUrl, browser }) {
  const page = await openPage(browser, { url: baseUrl + '/secrets', seed: {} })

  eq('the desk renders inside the app shell', (await page.$$('.app')).length, 1)
  eq('the desk exposes the app burger', (await page.$$('.btn-burger')).length, 1)
  eq('the desk drops its standalone header', (await page.$$('.secrets-header')).length, 0)
  eq('the first-run tour does not cover the desk', (await page.$$('.onboarding')).length, 0)

  await clickSelector(page, '.btn-burger')
  eq('the burger opens the app sidebar', (await page.$$('.sidebar')).length, 1)
  check(
    'the sidebar still exposes Secrets',
    await page.$$eval('.sidebar button', buttons => buttons.some(b => b.textContent.trim() === 'Secrets')),
  )

  // Leaving the path alias must land on a clean hash route, not /secrets#/.
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'networkidle2' }),
    page.evaluate(() => {
      const dashboard = [...document.querySelectorAll('.sidebar button')].find(b => b.textContent.trim() === 'Dashboard')
      dashboard?.click()
    }),
  ])
  eq('leaving the desk uses the clean app path', new URL(page.url()).pathname, '/')
  eq('leaving the desk lands on the home route', new URL(page.url()).hash, '#/')

  const inApp = await openPage(browser, { url: baseUrl + '/#/secrets' })
  eq('the hash route renders the desk in the app shell', (await inApp.$$('.app')).length, 1)
  eq('the hash route has no standalone header', (await inApp.$$('.secrets-header')).length, 0)

  const share = await openPage(browser, { url: baseUrl + '/s/abcdefghijklmnop' })
  eq('the recipient page keeps its standalone header', (await share.$$('.share-header')).length, 1)
  eq('the recipient page has no app shell', (await share.$$('.app')).length, 0)
}
