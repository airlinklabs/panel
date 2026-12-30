import { expect, test } from '@playwright/test'

test('the start command is only editable on the page of a server when an administrator allows it', async ({
  page: p,
}) => {
  await p.goto('/?as=admin')
  const link = p.getByRole('main').locator('a[href^="/servers/"]:not([href="/servers/new"])').first()
  const at = (await link.getAttribute('href'))!
  await p.goto(`${at}/startup`)
  await expect(p.getByText('This is what runs')).toBeVisible()
  await expect(p.getByRole('textbox', { name: 'Command' })).toHaveCount(0)

  // Without loading the page again, because the demo forgets everything then.
  await p.getByRole('link', { name: 'Admin', exact: true }).click()
  await p.locator('summary', { hasText: 'Startup' }).click()
  const allow = p.getByRole('switch', { name: 'Users can change the start command' })
  await expect(allow).not.toBeChecked()
  await allow.click()
  await p.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(p.getByText(/^Saved\./)).toBeVisible()

  await p.goBack()
  await p.getByRole('textbox', { name: 'Command' }).fill('java -jar own.jar')
  await p.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(p.getByText('Saved. It applies after a restart.')).toBeVisible()
})
