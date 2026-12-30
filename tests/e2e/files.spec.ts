import { expect, type Page, test } from '@playwright/test'
import { api, dialog, echoServer, origin, unique, watch } from './lib.ts'

test.describe('files', () => {
  let s: { id: string; shortId: string }
  let base = ''
  const put = async (p: Page, path: string, data: string | Buffer) => {
    const r = await p.request.put(`/api/v1/servers/${s.id}/files/content?${new URLSearchParams({ path })}`, {
      data,
      headers: { origin, 'content-type': 'text/plain' },
    })
    expect(r.ok()).toBe(true)
  }
  const log = (n: number) =>
    Array.from({ length: n }, (_, i) => `line ${i}${i % 500 === 0 ? ' NEEDLE' : ''}`).join('\n')
  const grid = (p: Page) => p.getByRole('grid', { name: 'Files' })
  const file = (p: Page, name: string) => grid(p).getByRole('button', { name, exact: true })
  const picture = async (p: Page, w: number, h: number) =>
    Buffer.from(
      await p.evaluate(
        ([w, h]) => {
          const c = document.createElement('canvas')
          c.width = w!
          c.height = h!
          const g = c.getContext('2d')!
          for (let i = 0; i < 40; i++) {
            g.fillStyle = `hsl(${i * 9} 60% 55%)`
            g.fillRect((i * w!) / 40, 0, w! / 40, h!)
          }
          return c.toDataURL('image/png').split(',')[1]!
        },
        [w, h],
      ),
      'base64',
    )

  test.beforeAll(async ({ browser }) => {
    const p = await browser.newPage()
    await p.goto('/')
    s = await echoServer(api(p), unique('files'), false)
    base = `/servers/${s.shortId}/files`
    for (const path of ['sub', 'sub/deep', 'many'])
      await api(p)('POST', `/servers/${s.id}/files/mkdir`, { path })
    await put(p, 'one.png', await picture(p, 2600, 1800))
    await put(p, 'three.png', await picture(p, 16, 16))
    await put(p, 'two.png', await picture(p, 800, 300))
    await put(p, 'broken.png', 'this is no image')
    await put(p, 'long.log', log(3000))
    await put(p, 'sub/deep/needle.txt', `${'\n'.repeat(400)}find me here\n${'\n'.repeat(400)}`)
    for (let i = 0; i < 120; i += 20)
      await Promise.all(Array.from({ length: 20 }, (_, k) => put(p, `many/file-${i + k}.yml`, 'a: 1\n')))
    await p.close()
  })
  test.afterAll(async ({ browser }) => {
    if (!s) return
    const p = await browser.newPage()
    await api(p)('DELETE', `/servers/${s.id}`)
    await p.close()
  })

  test('images open, lead to each other and load once', async ({ page: p }) => {
    const w = watch(p)
    const loads: string[] = []
    p.on('request', (r) => {
      if (r.url().includes('inline=')) loads.push(new URL(r.url()).searchParams.get('path')!)
    })
    await p.goto(base)
    await file(p, 'one.png').click()
    const d = p.getByRole('dialog')
    await expect(d.getByRole('img', { name: 'one.png' })).toBeVisible()
    await expect(d).toContainText('2600 × 1800')
    await expect(d).toContainText('2 of 4')
    if (process.env.E2E_SHOTS) await p.waitForTimeout(400)
    if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/image.png` })
    await p.keyboard.press('ArrowRight')
    await expect(d.getByRole('img', { name: 'three.png' })).toBeVisible()
    if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/texture.png` })
    await d.getByRole('button', { name: 'Next image' }).click()
    await expect(d).toContainText('800 × 300')
    await expect(d.getByRole('button', { name: 'Next image' })).toBeDisabled()
    await p.keyboard.press('Escape')
    await expect(d).toBeHidden()
    await expect(p).toHaveURL(base)
    await file(p, 'broken.png').click()
    await expect(d.getByText('This image cannot be shown')).toBeVisible()
    await d.getByRole('button', { name: 'Close' }).click()
    await expect(d).toBeHidden()
    expect(loads.filter((x) => x === 'one.png')).toHaveLength(1)
    w.check()
  })
  test('the search finds folders, files and lines', async ({ page: p }) => {
    const w = watch(p)
    await p.goto(base)
    const box = p.getByRole('region', { name: 'Files' }).getByRole('searchbox')
    await box.fill('deep')
    await p.getByRole('button', { name: 'Search all folders' }).click()
    await p.getByRole('button', { name: 'deep /sub', exact: true }).click()
    await expect(file(p, 'needle.txt')).toBeVisible()
    await expect(box).toHaveValue('')
    await p.goto(base)
    await box.fill('find me')
    await p.getByLabel('Where to search').click()
    await p.getByRole('option', { name: 'File contents' }).click()
    const hit = p.getByRole('button', { name: /needle\.txt/ })
    await expect(hit).toContainText('find me here')
    if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/search.png` })
    const opened = p.waitForEvent('popup')
    await hit.click()
    const win = await opened
    await expect(win.locator('.cm-line', { hasText: 'find me here' })).toBeInViewport()
    await win.close()
    // The results are still there for the next one.
    await expect(hit).toBeVisible()
    w.check()
  })
  test('only the page scrolls, and it keeps the place', async ({ page: p }) => {
    const w = watch(p)
    await p.goto(`${base}?path=many`)
    await expect(file(p, 'file-0.yml')).toBeVisible()
    await grid(p).hover()
    await p.mouse.wheel(0, 20_000)
    await expect(file(p, 'file-119.yml')).toBeInViewport()
    expect(await grid(p).evaluate((e) => e.scrollHeight - e.clientHeight)).toBe(0)
    await expect(p.getByRole('navigation', { name: 'Folder' })).toBeInViewport()
    if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/scroll.png` })
    await grid(p).focus()
    await p.keyboard.press('Home')
    await expect(file(p, 'file-0.yml')).toBeInViewport()
    await p.keyboard.press('End')
    await expect(file(p, 'file-119.yml')).toBeInViewport()
    w.check()
  })
  test('a file that changes on the server keeps the search and the place', async ({ page: p }) => {
    const w = watch(p)
    await p.goto(`${base}?file=long.log`)
    const text = p.locator('.cm-scroller')
    const at = () => text.evaluate((e) => Math.round(e.scrollTop))
    await p.locator('.cm-content').click()
    await p.keyboard.press('Control+f')
    await p.keyboard.type('NEEDLE')
    for (let i = 0; i < 4; i++) await p.keyboard.press('Enter')
    await expect.poll(at).toBeGreaterThan(5000)
    await p.waitForTimeout(300)
    const before = await at()
    if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/editor.png` })
    const height = await text.evaluate((e) => e.scrollHeight)
    await put(p, 'long.log', log(3200))
    await expect
      .poll(() => text.evaluate((e) => e.scrollHeight), { timeout: 25_000 })
      .toBeGreaterThan(height + 1000)
    expect(Math.abs((await at()) - before)).toBeLessThan(3)
    await expect(p.locator('.cm-search')).toBeVisible()
    await expect(p.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
    w.check()
  })
  test('a file opens on the PC, and without the app there is a download', async ({ page: p }) => {
    const w = watch(p)
    await p.goto(base)
    // The browser of the tests waits forever for an answer to its own question about the app. So the page gets another
    // address, after the real one was checked.
    let url = ''
    await p.route('**/desktop/edit', async (r) => {
      url = (await (await r.fetch()).json()).url
      await r.fulfill({ json: { url: `${p.url()}#app` } })
    })
    await file(p, 'long.log').click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Open on this PC' }).click()
    await expect(dialog(p).getByRole('link', { name: 'Download' })).toHaveAttribute('href', /desktop-app/)
    expect(url).toMatch(/^airlink:\/\//)
    if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/app.png` })
    await dialog(p).getByRole('button', { name: 'Close' }).click()
    await expect(p.getByRole('dialog')).toHaveCount(0)
    await grid(p).getByRole('row').filter({ hasText: 'many' }).click({ button: 'right' })
    await expect(p.getByRole('menuitem', { name: 'Open', exact: true })).toBeVisible()
    await expect(p.getByRole('menuitem', { name: 'Open on this PC' })).toHaveCount(0)
    w.check()
  })
})
