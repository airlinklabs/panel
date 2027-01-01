import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Navigate,
  Outlet,
} from '@tanstack/react-router'
import { t } from '../lib/i18n.ts'
import { history, place, query } from '../lib/place.ts'
import { reserve } from '../lib/plugin-path.ts'
import { Button, EmptyState } from '../ui/core.tsx'
import { AdminFrame } from './admin-nav.tsx'
import { Elevate } from './elevate.tsx'
import { useStartPage } from './public.tsx'
import { SignedIn, useMaybeMe } from './session.tsx'
import { Shell } from './shell.tsx'

const root = createRootRoute({
  component: Outlet,
  notFoundComponent: () => (
    <main>
      <EmptyState
        title={t('Page not found')}
        hint={t('Check the address, or go back to your servers.')}
        action={
          <a className="link" href="/">
            {t('Servers')}
          </a>
        }
      />
    </main>
  ),
  errorComponent: ({ error }) => (
    <main className="grid min-h-dvh place-items-center">
      <EmptyState
        title={t('This page has a problem')}
        hint={String((error as Error)?.message ?? error)}
        action={<Button onClick={() => location.reload()}>{t('Reload')}</Button>}
      />
    </main>
  ),
})
/** Everything below needs a login. The address is kept, so people land where they wanted to go. */
function Private({ bare }: { bare?: boolean }) {
  const me = useMaybeMe()
  const start = useStartPage()
  if (me.isLoading) return null
  if (!me.data)
    return me.error && me.error.status !== 401 ? (
      <EmptyState
        title={t('The panel cannot be reached')}
        action={<Button onClick={() => me.refetch()}>{t('Try again')}</Button>}
      />
    ) : start && place.pathname === '/' ? (
      <Navigate to={start} replace />
    ) : (
      <Navigate
        to="/login"
        search={place.pathname === '/' ? {} : ({ next: place.pathname + place.search } as any)}
        replace
      />
    )
  if (me.data.passwordChangeRequired) return <Navigate to="/welcome" replace />
  if (me.data.twoFactorRequired && place.pathname !== '/account/security')
    return <Navigate to="/account/security" replace />
  return (
    <SignedIn me={me.data}>
      {bare ? (
        <>
          <Outlet />
          <Elevate />
        </>
      ) : (
        <Shell />
      )}
    </SignedIn>
  )
}
const priv = createRoute({ getParentRoute: () => root, id: 'private', component: () => <Private /> })
/** Windows of their own, without the frame of the panel. */
const bare = createRoute({ getParentRoute: () => root, id: 'window', component: () => <Private bare /> })
type Mod = () => Promise<Record<string, any>>
const page = (parent: any, path: string, mod: Mod, name = 'default') =>
  createRoute({ getParentRoute: () => parent, path, component: lazyRouteComponent(mod as any, name) as any })
const auth: Mod = () => import('../pages/auth.tsx')
const acc: Mod = () => import('../pages/account/index.tsx')
const accMore: Mod = () => import('../pages/account/more.tsx')
const support: Mod = () => import('../pages/tickets.tsx')
const mc: Mod = () => import('../pages/server/minecraft.tsx')
const mcMore: Mod = () => import('../pages/server/minecraft-more.tsx')
const manage: Mod = () => import('../pages/server/manage.tsx')
const infra: Mod = () => import('../pages/admin/infra.tsx')
const people: Mod = () => import('../pages/admin/people.tsx')
const ops: Mod = () => import('../pages/admin/operations.tsx')
const sys: Mod = () => import('../pages/admin/system.tsx')
const hosting: Mod = () => import('../pages/admin/hosting.tsx')
const vm: Mod = () => import('../pages/vm.tsx')
const virt: Mod = () => import('../pages/admin/virtualization.tsx')
const ext: Mod = () => import('../pages/admin/extensions.tsx')

const server = page(priv, '/servers/$server', () => import('../pages/server/layout.tsx'), 'ServerLayout')
const admin = createRoute({ getParentRoute: () => priv, path: '/admin', component: AdminFrame })
const tree = root.addChildren([
  page(root, '/login', auth, 'Login'),
  page(root, '/setup', auth, 'Setup'),
  page(root, '/welcome', auth, 'Welcome'),
  page(root, '/sso', auth, 'SignInLink'),
  page(root, '/register', auth, 'Register'),
  page(root, '/forgot', auth, 'Forgot'),
  page(root, '/reset', auth, 'Reset'),
  page(root, '/verify', auth, 'Verify'),
  page(root, '/confirmed', auth, 'Confirmed'),
  page(root, '/invite', auth, 'Invite'),
  page(root, '/status', () => import('../pages/status.tsx'), 'Status'),
  page(root, '/p/$plugin', () => import('./public.tsx'), 'PublicPage'),
  page(root, '/p/$plugin/$page', () => import('./public.tsx'), 'PublicPage'),
  page(root, '/shared/$token', () => import('../pages/status.tsx'), 'SharedLog'),
  bare.addChildren([
    page(bare, '/window/$server/$view', () => import('./windows.tsx'), 'ServerWindow'),
    page(bare, '/connect-app', auth, 'ConnectApp'),
  ]),
  priv.addChildren([
    page(priv, '/', () => import('../pages/dashboard.tsx')),
    page(priv, '/servers/new', () => import('../pages/create-server.tsx'), 'NewServer'),
    server.addChildren([
      page(server, '/', () => import('../pages/server/site.tsx')),
      page(server, '/log', () => import('../pages/server/console.tsx')),
      page(server, '/domains', () => import('../pages/server/site.tsx'), 'Domains'),
      page(server, '/files', () => import('../pages/server/files.tsx')),
      page(server, '/backups', () => import('../pages/server/backups.tsx')),
      page(server, '/versions', () => import('../pages/server/versions.tsx')),
      page(server, '/databases', () => import('../pages/server/databases.tsx')),
      page(server, '/databases/$database', () => import('../pages/server/databases.tsx'), 'Browser'),
      page(server, '/automations', () => import('../pages/server/automations.tsx')),
      page(server, '/automations/$automation', () => import('../pages/server/automations.tsx'), 'Editor'),
      page(server, '/startup', manage, 'Startup'),
      page(server, '/network', manage, 'NetworkPage'),
      page(server, '/users', manage, 'People'),
      page(server, '/activity', manage, 'ActivityPage'),
      page(server, '/git', manage, 'SettingsPage'),
      page(server, '/settings', manage, 'SettingsPage'),
      page(server, '/players', () => import('../pages/server/players.tsx'), 'Players'),
      page(server, '/content', mc, 'Content'),
      page(server, '/software', mc, 'Software'),
      page(server, '/worlds', () => import('../pages/server/worlds.tsx'), 'Worlds'),
      page(server, '/config', mcMore, 'GameSettings'),
      page(server, '/performance', mcMore, 'Performance'),
      page(server, '/$plugin', manage, 'PluginView'),
      page(server, '/$plugin/$page', manage, 'PluginView'),
      // Addresses of plugins up to 3.0.0-beta.1. They lead to the short ones.
      page(server, '/plugin/$plugin', manage, 'PluginView'),
      page(server, '/plugin/$plugin/$page', manage, 'PluginView'),
    ]),
    page(priv, '/account', acc, 'Profile'),
    page(priv, '/account/security', acc, 'Security'),
    page(priv, '/account/keys', accMore, 'ApiKeys'),
    page(priv, '/account/ssh', accMore, 'SshKeys'),
    page(priv, '/account/notifications', accMore, 'NotificationSettings'),
    page(priv, '/account/tasks', accMore, 'MyTasks'),
    page(priv, '/account/activity', accMore, 'MyActivity'),
    page(priv, '/account/approvals', accMore, 'Approvals'),
    page(priv, '/account/approvals/$approval', accMore, 'Approvals'),
    page(priv, '/tickets', support, 'Tickets'),
    page(priv, '/tickets/$ticket', support, 'TicketPage'),
    page(priv, '/$plugin', manage, 'PluginView'),
    page(priv, '/$plugin/$page', manage, 'PluginView'),
    page(priv, '/x/$plugin/$page', manage, 'PluginView'),
    page(priv, '/vms/$vm', vm, 'Overview'),
    page(priv, '/vms/$vm/network', vm, 'NetworkPage'),
    page(priv, '/vms/$vm/system', vm, 'SystemPage'),
    page(priv, '/vms/$vm/backups', vm, 'BackupsPage'),
    page(priv, '/vms/$vm/settings', vm, 'SettingsPage'),
    admin.addChildren([
      page(admin, '/', () => import('../pages/admin/overview.tsx')),
      page(admin, '/analytics', () => import('../pages/admin/overview.tsx'), 'Analytics'),
      page(admin, '/alerts', ops, 'Alerts'),
      page(admin, '/radar', ops, 'RadarPage'),
      page(admin, '/jobs', ops, 'Jobs'),
      page(admin, '/audit', ops, 'Audit'),
      page(admin, '/webhooks', () => import('./webhooks.tsx'), 'Webhooks'),
      page(admin, '/announcements', ops, 'Announcements'),
      page(admin, '/vms', () => import('../pages/vms.tsx'), 'Vms'),
      page(admin, '/vms/new', () => import('../pages/vms.tsx'), 'NewVm'),
      page(admin, '/vms/$vm', () => import('../pages/admin/vm.tsx'), 'VmPage'),
      page(admin, '/servers', hosting, 'Servers'),
      page(admin, '/websites', hosting, 'Websites'),
      page(admin, '/websites/new', () => import('../pages/create-site.tsx'), 'NewSite'),
      page(admin, '/servers/new', () => import('../pages/create-server.tsx'), 'AdminNewServer'),
      page(admin, '/servers/$server', hosting, 'ServerPage'),
      page(admin, '/websites/$server', hosting, 'ServerPage'),
      page(admin, '/nodes', () => import('../pages/admin/nodes.tsx'), 'Nodes'),
      page(admin, '/nodes/$node', () => import('../pages/admin/nodes.tsx'), 'NodePage'),
      page(admin, '/nodes/$node/$section', () => import('../pages/admin/nodes.tsx'), 'NodePage'),
      page(admin, '/images', hosting, 'Images'),
      page(admin, '/images/$image', () => import('../pages/admin/egg-editor.tsx')),
      page(admin, '/templates', hosting, 'Templates'),
      page(admin, '/backup-targets', infra, 'BackupTargets'),
      page(admin, '/database-hosts', infra, 'DatabaseHosts'),
      page(admin, '/domains', infra, 'Domains'),
      page(admin, '/mounts', infra, 'Mounts'),
      page(admin, '/virtualization', virt, 'VirtualNodes'),
      page(admin, '/virtualization/storage', virt, 'Storage'),
      page(admin, '/virtualization/networks', virt, 'Networks'),
      page(admin, '/virtualization/images', virt, 'VmImages'),
      page(admin, '/virtualization/clusters', virt, 'Clusters'),
      page(admin, '/users', people, 'Users'),
      page(admin, '/users/$user', people, 'UserPage'),
      page(admin, '/roles', people, 'Roles'),
      page(admin, '/tickets', support, 'AdminTickets'),
      page(admin, '/extensions', ext, 'Extensions'),
      page(admin, '/security', sys, 'SecurityPage'),
      page(admin, '/settings', sys, 'SettingsPage'),
      page(admin, '/settings/$section', sys, 'SettingsPage'),
      page(admin, '/system', sys, 'SystemPage'),
      page(admin, '/migrations', () => import('../pages/admin/migrations.tsx')),
      page(admin, '/migrations/$migration', () => import('../pages/admin/migrations.tsx'), 'MigrationPage'),
      page(admin, '/$plugin', manage, 'PluginView'),
      page(admin, '/$plugin/$page', manage, 'PluginView'),
      page(admin, '/x/$plugin/$page', manage, 'PluginView'),
    ]),
  ]),
])
export const router = createRouter({
  history,
  ...query,
  routeTree: tree as any,
  defaultPreload: 'intent',
  scrollRestoration: true,
})
reserve(Object.keys(router.routesByPath))
