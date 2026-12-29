import { expect, test } from '@playwright/test'
import { api, echoServer, unique, watch } from './lib.ts'
import { look, pages, server } from './look.ts'

// Every page must open without errors, fit a phone and pass the automated part of WCAG 2.2 AA in both color modes.
test.describe.configure({ mode: 'parallel' })
const modes = [
  { name: 'desktop dark', colorScheme: 'dark', width: 1280, height: 800 },
  { name: 'phone light', colorScheme: 'light', width: 375, height: 750 },
  // Long words, and the mirrored layout of languages like Arabic.
  { name: 'phone German mirrored', colorScheme: 'light', width: 375, height: 750, locale: 'de' },
] as const

for (const m of modes)
  test.describe(m.name, () => {
    test.use({ colorScheme: m.colorScheme, viewport: { width: m.width, height: m.height } })
    test.beforeEach(async ({ page: p }) => {
      if (!('locale' in m)) return
      await p.route('**/api/v1/account', async (r) => {
        if (r.request().method() !== 'GET') return r.continue()
        const a = await r.fetch()
        await r.fulfill({ response: a, json: { ...(await a.json()), locale: m.locale } })
      })
      await p.addInitScript(() => {
        const mirror = () => document.documentElement.dir !== 'rtl' && (document.documentElement.dir = 'rtl')
        new MutationObserver(mirror).observe(document, { childList: true, subtree: true, attributes: true })
      })
    })
    for (const part of [0, 1])
      test(`pages ${part + 1}`, async ({ page: p }) => {
        test.setTimeout(180_000)
        const w = watch(p, /admin\/system|registry|store/)
        const bad: string[] = []
        for (const [i, path] of pages.entries()) if (i % 2 === part) bad.push(...(await look(p, path)))
        if ('locale' in m)
          expect(
            await p.evaluate(() => [document.documentElement.lang, document.documentElement.dir]),
          ).toEqual(['de', 'rtl'])
        expect(bad).toEqual([])
        w.check()
      })
    test('server', async ({ page: p }) => {
      test.setTimeout(180_000)
      const s = await echoServer(api(p), unique('pages'))
      const w = watch(p)
      const bad: string[] = []
      for (const path of server) bad.push(...(await look(p, `/servers/${s.shortId}${path}`)))
      if ('locale' in m) await p.screenshot({ path: '../.dev/mirrored.png' })
      await p.goto('/account')
      await api(p)('DELETE', `/servers/${s.id}`)
      expect(bad).toEqual([])
      w.check()
    })
  })
