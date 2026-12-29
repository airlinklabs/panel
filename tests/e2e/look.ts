import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'

export const pages = [
  '/',
  '/servers/new',
  '/account',
  '/account/security',
  '/account/keys',
  '/account/notifications',
  '/account/activity',
  '/account/tasks',
  '/account/approvals',
  '/account/ssh',
  '/tickets',
  '/admin',
  '/admin/analytics',
  '/admin/alerts',
  '/admin/security',
  '/admin/radar',
  '/admin/jobs',
  '/admin/audit',
  '/admin/webhooks',
  '/admin/announcements',
  '/admin/servers',
  '/admin/servers/new',
  '/admin/websites',
  '/admin/vms',
  '/admin/virtualization',
  '/admin/virtualization/networks',
  '/admin/virtualization/images',
  '/admin/virtualization/storage',
  '/admin/nodes',
  '/admin/images',
  '/admin/templates',
  '/admin/backup-targets',
  '/admin/database-hosts',
  '/admin/domains',
  '/admin/mounts',
  '/admin/users',
  '/admin/roles',
  '/admin/tickets',
  '/admin/extensions',
  '/admin/settings',
  '/admin/settings/look',
  '/admin/settings/servers',
  '/admin/settings/mail',
  '/status',
  '/admin/system',
  '/admin/migrations',
]
export const server = [
  '',
  '/files',
  '/backups',
  '/databases',
  '/automations',
  '/automations/new',
  '/startup',
  '/network',
  '/git',
  '/users',
  '/activity',
  '/settings',
]

/** Opens a page and reports what is too wide or fails the automated accessibility rules. */
export async function look(p: Page, path: string) {
  await p.goto(path)
  await expect(p.locator('main').first()).toBeVisible()
  await p.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {})
  await expect(
    p.getByText(/Page not found|Server not found|This does not exist or you have no access/),
  ).toHaveCount(0)
  return problems(p, path)
}
/** The same for what is open right now. */
export async function problems(p: Page, path: string) {
  const wide = await p.evaluate(() => {
    const w = document.documentElement.clientWidth
    return document.documentElement.scrollWidth > w
      ? [...document.querySelectorAll('body *')]
          .filter((e) => e.getBoundingClientRect().right > w + 1)
          .slice(0, 3)
          .map((e) => e.outerHTML.slice(0, 120))
      : []
  })
  const r = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  return [
    ...wide.map((x) => `${path} too wide: ${x}`),
    ...r.violations.flatMap((v) =>
      v.nodes
        .slice(0, 3)
        .map((n) => `${path} ${v.id}: ${n.target} ${n.failureSummary?.split('\n')[1]?.trim().slice(0, 160)}`),
    ),
  ]
}
