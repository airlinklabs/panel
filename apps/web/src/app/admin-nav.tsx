import { Link, Outlet, useRouterState } from '@tanstack/react-router'
import {
  ChevronLeft,
  Cpu,
  Globe,
  History,
  House,
  type LucideIcon,
  Monitor,
  Puzzle,
  Server,
  Settings,
  ShieldCheck,
  Ticket,
  Users,
} from 'lucide-react'
import { t } from '../lib/i18n.ts'
import { Tabs } from '../ui/core.tsx'
import { useCan } from './session.tsx'

interface Page {
  to: string
  label: string
  /** The right it needs. `*` is for people who may do everything. */
  need: string
  /** Pages below it belong to somebody else. */
  exact?: boolean
}
export interface AdminArea {
  label: string
  icon: LucideIcon
  pages: Page[]
}
/** The whole administration. Each area is one entry in the sidebar, and its pages are tabs. What is needed most is on top. */
const areas = (): AdminArea[] => [
  {
    label: t('Overview'),
    icon: House,
    pages: [
      { to: '/admin', label: t('Overview'), need: 'admin.overview.read', exact: true },
      { to: '/admin/alerts', label: t('Alerts'), need: 'admin.overview.read' },
      { to: '/admin/analytics', label: t('Analytics'), need: 'admin.overview.read' },
    ],
  },
  {
    label: t('Settings'),
    icon: Settings,
    pages: [
      { to: '/admin/settings', label: t('General'), need: 'admin.settings.read', exact: true },
      { to: '/admin/settings/look', label: t('Appearance'), need: 'admin.settings.read' },
      { to: '/admin/settings/servers', label: t('Servers'), need: 'admin.settings.read' },
      { to: '/admin/settings/assistant', label: t('Assistant'), need: 'admin.settings.read' },
      { to: '/admin/settings/mail', label: t('Email and notifications'), need: 'admin.settings.read' },
      { to: '/admin/webhooks', label: t('Webhooks'), need: 'admin.settings.manage' },
      { to: '/admin/system', label: t('Updates and backups'), need: 'admin.settings.read' },
      { to: '/admin/migrations', label: t('Migration'), need: '*' },
    ],
  },
  {
    label: t('Servers'),
    icon: Server,
    pages: [
      { to: '/admin/servers', label: t('Servers'), need: 'admin.servers.read' },
      { to: '/admin/images', label: t('Eggs'), need: 'admin.images.read' },
      { to: '/admin/templates', label: t('Templates'), need: 'admin.servers.manage' },
    ],
  },
  {
    label: t('Virtual machines'),
    icon: Monitor,
    pages: [
      { to: '/admin/vms', label: t('Machines'), need: 'admin.vms.read' },
      { to: '/admin/virtualization/images', label: t('System images'), need: 'admin.vms.read' },
      { to: '/admin/virtualization', label: t('Nodes and clusters'), need: 'admin.vms.read', exact: true },
      { to: '/admin/virtualization/storage', label: t('Storage'), need: 'admin.vms.read' },
    ],
  },
  {
    label: t('Websites'),
    icon: Globe,
    pages: [{ to: '/admin/websites', label: t('Websites'), need: 'admin.servers.read' }],
  },
  {
    label: t('Nodes'),
    icon: Cpu,
    pages: [
      { to: '/admin/nodes', label: t('Nodes'), need: 'admin.nodes.read' },
      { to: '/admin/virtualization/networks', label: t('IP addresses and tunnels'), need: 'admin.vms.read' },
      { to: '/admin/domains', label: t('Domains'), need: 'admin.domains.manage' },
      { to: '/admin/backup-targets', label: t('Backup targets'), need: 'admin.backups.manage' },
      { to: '/admin/database-hosts', label: t('Database hosts'), need: 'admin.databases.manage' },
      { to: '/admin/mounts', label: t('Mounts'), need: 'admin.mounts.manage' },
    ],
  },
  {
    label: t('Users'),
    icon: Users,
    pages: [
      { to: '/admin/users', label: t('Users'), need: 'admin.users.read' },
      { to: '/admin/roles', label: t('Roles'), need: 'admin.roles.read' },
    ],
  },
  {
    label: t('Tickets and news'),
    icon: Ticket,
    pages: [
      { to: '/admin/tickets', label: t('Tickets'), need: 'admin.tickets.read' },
      { to: '/admin/announcements', label: t('Announcements'), need: 'admin.announcements.manage' },
    ],
  },
  {
    label: t('Security'),
    icon: ShieldCheck,
    pages: [
      { to: '/admin/security', label: t('Accounts and login'), need: 'admin.settings.read' },
      { to: '/admin/radar', label: t('Radar'), need: 'admin.scanner.read' },
    ],
  },
  {
    label: t('Activity'),
    icon: History,
    pages: [
      { to: '/admin/audit', label: t('Activity log'), need: 'admin.audit.read' },
      { to: '/admin/jobs', label: t('Tasks'), need: 'admin.overview.read' },
    ],
  },
  {
    label: t('Extensions'),
    icon: Puzzle,
    pages: [{ to: '/admin/extensions', label: t('Extensions'), need: 'admin.extensions.manage' }],
  },
]
/** Only what this person may open. */
export function useAdminAreas(): AdminArea[] {
  const can = useCan()
  const all = can('admin.settings.manage') && can('admin.users.manage') && can('admin.nodes.manage')
  return areas()
    .map((a) => ({ ...a, pages: a.pages.filter((p) => (p.need === '*' ? all : can(p.need))) }))
    .filter((a) => a.pages.length)
}
/** Around every page of the administration: the tabs of its area, or the way back from a single thing to its list. */
export function AdminFrame() {
  const path = useRouterState({ select: (s) => s.location.pathname })
  const mine = useAdminAreas()
  const area = mine.find((a) => a.pages.some((p) => p.to === path))
  const up = area
    ? undefined
    : mine.flatMap((a) => a.pages).find((p) => !p.exact && path.startsWith(`${p.to}/`))
  return (
    <>
      {area && area.pages.length > 1 && (
        <Tabs items={area.pages.map((p) => ({ to: p.to, label: p.label, exact: true }))} />
      )}
      {up && (
        <Link to={up.to} className="mb-3 inline-flex items-center gap-1 text-dim hover:text-ink">
          <ChevronLeft aria-hidden className="size-4 rtl:rotate-180" />
          {up.label}
        </Link>
      )}
      <Outlet />
    </>
  )
}
