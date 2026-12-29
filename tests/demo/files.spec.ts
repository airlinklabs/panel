import { expect, test } from '@playwright/test'

test('folders open from their name and from the space around it, and the path leads back', async ({
  page: p,
}) => {
  await p.goto('/')
  const link = p.getByRole('main').locator('a[href^="/servers/"]:not([href="/servers/new"])').first()
  const at = (await link.getAttribute('href'))!
  await p.goto(`${at}/files`)
  const grid = p.getByRole('grid', { name: 'Files' })
  const path = p.getByRole('navigation', { name: 'Folder' })
  const here = path.locator('[aria-current=page]')
  await expect(grid.getByRole('row').first()).toBeVisible()
  const folder = grid.getByRole('row').first()
  const name = (await folder.getByRole('button').first().textContent())!
  const row = grid.getByRole('row').filter({ has: p.getByRole('button', { name, exact: true }) })
  await row.getByRole('button', { name, exact: true }).click()
  await expect(here).toHaveText(name)
  await path.getByRole('button', { name: 'Up' }).click()
  await expect(here).toHaveCount(0)
  await row.dblclick({ position: { x: 400, y: 10 } })
  await expect(here).toHaveText(name)
  await path.getByRole('button', { name: 'Files' }).click()
  await expect(here).toHaveCount(0)
  await p.goBack()
  await expect(here).toHaveText(name)
  await p.goForward()
  await expect(here).toHaveCount(0)
})
test('a folder with a number as name opens', async ({ page: p }) => {
  await p.goto('/')
  const link = p.getByRole('main').locator('a[href^="/servers/"]:not([href="/servers/new"])').first()
  await p.goto(`${await link.getAttribute('href')}/files`)
  const button = (name: string) => p.getByRole('button', { name, exact: true })
  await button('New').click()
  await p.getByRole('menuitem', { name: 'Folder' }).click()
  await p.getByRole('dialog').getByRole('textbox').fill('2024')
  await p.keyboard.press('Enter')
  await p.getByRole('grid', { name: 'Files' }).getByRole('button', { name: '2024', exact: true }).click()
  await expect(p).toHaveURL(/\?path=2024$/)
  await expect(p.getByRole('navigation', { name: 'Folder' }).locator('[aria-current=page]')).toHaveText(
    '2024',
  )
  await expect(p.getByText('This folder is empty')).toBeVisible()
})

test('a double click opens a folder where the bar for chosen files appears', async ({ page: p }) => {
  await p.goto('/')
  const link = p.getByRole('main').locator('a[href^="/servers/"]:not([href="/servers/new"])').first()
  await p.goto(`${await link.getAttribute('href')}/files`)
  const row = p.getByRole('grid', { name: 'Files' }).getByRole('row').nth(1)
  const at = (await row.boundingBox())!
  // The row is now where the bar is, at the lower edge of the window.
  await p.setViewportSize({ width: 1280, height: Math.round(at.y + at.height + 20) })
  const now = (await row.boundingBox())!
  await p.mouse.dblclick(now.x + now.width - 130, now.y + now.height / 2)
  await expect(p.getByRole('navigation', { name: 'Folder' }).locator('[aria-current=page]')).toBeVisible()
  await expect(p.getByText('recycle bin')).toHaveCount(0)
})
