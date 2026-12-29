import { Outlet, useParams } from '@tanstack/react-router'
import { Pencil } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { EditServer } from '../../app/edit-server.tsx'
import { active, showJob } from '../../app/jobs.tsx'
import { Slot } from '../../app/plugins.tsx'
import {
  addressOf,
  isOn,
  PowerButtons,
  power,
  ServerIcon,
  StatusBadge,
  useServersLive,
} from '../../app/servers.tsx'
import { useCan } from '../../app/session.tsx'
import { rememberServer, useServerNav } from '../../app/shell.tsx'
import { ApiError, api, freshen, refresh, useApi } from '../../lib/api.ts'
import { dateTime } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { useLive } from '../../lib/live.ts'
import {
  Button,
  Checkbox,
  Dialog,
  Form,
  IconButton,
  Load,
  Note,
  Sensitive,
  Tabs,
  useAction,
} from '../../ui/core.tsx'
import { type Ctx, ServerContext } from './context.tsx'

export function ServerLayout() {
  const { server: param } = useParams({ strict: false }) as { server: string }
  const q = useApi('/servers/{serverId}', { path: { serverId: param } })
  const s = q.data
  const nav = useServerNav()
  const admin = useCan()
  const [edit, setEdit] = useState(false)
  useServersLive(s ? [s.id] : [])
  const can = useMemo(() => {
    const set = new Set(s?.permissions ?? [])
    return (p: string) => set.has(p)
  }, [s?.permissions])
  useLive(s && `server:${s.id}`, (e) => {
    // Whoever finished it: what is on the screen may be old now.
    if (e.type === 'job' && e.data && !active(e.data)) freshen()
  })
  const mc = useApi(
    '/servers/{serverId}/minecraft',
    s?.kind === 'server' && can('server.files.read') && s.node.online ? { path: { serverId: s.id } } : null,
    { staleTime: 60_000 },
  ).data
  useEffect(() => {
    if (s)
      rememberServer({
        id: param,
        name: s.name,
        permissions: s.permissions,
        relation: s.relation,
        site: s.kind === 'site',
        minecraft: !!mc?.supported,
        proxy: mc?.info?.kind === 'proxy',
        mods: mc?.info?.kind === 'mods',
        tools: mc?.tools ?? {},
      })
    return undefined
  }, [s?.id, s?.name, can, mc, param])
  // Deleted, or no longer shared with this person.
  const gone = q.error instanceof ApiError && [403, 404].includes(q.error.status)
  useEffect(() => {
    if (gone) rememberServer(null)
  }, [gone])
  useEffect(() => {
    if (s?.id)
      void api
        .post('/servers/{serverId}/viewed', { path: { serverId: s.id } })
        .then(() => refresh('/servers'))
        .catch(() => {})
  }, [s?.id])
  if (!s) return <Load q={q}>{null}</Load>
  const ctx: Ctx = { ...s, can }
  return (
    <ServerContext value={ctx}>
      <header className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1">
        <ServerIcon s={s} className="size-12" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate">{s.name}</h1>
          <p className="flex flex-wrap items-center gap-x-3 text-dim">
            <StatusBadge status={s.status} />
            {s.address && (
              <span className="font-mono text-sm">
                <Sensitive copyable>{addressOf(s.address)}</Sensitive>
              </span>
            )}
            {s.site?.url && (
              <a className="link text-sm" href={s.site.url} target="_blank" rel="noreferrer">
                {s.site.host}
              </a>
            )}
            {typeof s.usage?.players === 'number' && isOn(s.status) && (
              <span className="text-sm">
                {t('{n, plural, one {# player} other {# players}}', { n: s.usage.players })}
              </span>
            )}
          </p>
        </div>
        {admin('admin.servers.manage') && (
          <IconButton
            label={s.site ? t('Edit website') : t('Edit server')}
            icon={<Pencil className="size-4" />}
            onClick={() => setEdit(true)}
          />
        )}
        <PowerButtons id={s.id} status={s.status} can={can} />
      </header>
      {edit && <EditServer id={s.id} onClose={() => setEdit(false)} />}
      {nav[0]?.items[0]?.to.startsWith(`/servers/${param}`) && (
        <Tabs
          items={nav.flatMap((g) =>
            g.items.map((e) => ({
              to: e.to,
              label: e.label,
              exact: !!e.exact,
              icon: <e.icon aria-hidden className="size-4 flex-none" strokeWidth={1.75} />,
            })),
          )}
        />
      )}
      <div className="mb-4 grid gap-2 empty:hidden">
        {!s.node.online && (
          <Note kind="warn">
            {t(
              'The node “{name}” is not connected. The server may still be running, but it cannot be controlled right now.',
              { name: s.node.name },
            )}
          </Note>
        )}
        {s.suspended && (
          <Note kind="bad" title={t('This server is suspended')}>
            {s.suspended.reason}
            {s.suspended.until && ` ${t('Until {date}.', { date: dateTime(s.suspended.until) })}`}
          </Note>
        )}
        {s.status === 'install_failed' && (
          <Note kind="bad" actions={can('server.settings.reinstall') && <Reinstall id={s.id} />}>
            {t('The installation failed. Open the task for its log, then try again.')}
          </Note>
        )}
        {mc?.supported && mc.tools.eula && mc.eula === false && s.status !== 'installing' && (
          <Eula id={s.id} canAccept={can('server.files.write')} canStart={can('server.power.start')} />
        )}
        <Slot name="server.top" server={s} />
      </div>
      <Outlet />
    </ServerContext>
  )
}
function Reinstall({ id }: { id: string }) {
  const a = useAction(async () => {
    const r = await api.post('/servers/{serverId}/reinstall', {
      path: { serverId: id },
      body: { wipe: false },
    })
    await refresh('/servers/{serverId}')
    if (r?.jobId) showJob(r.jobId)
  })
  return (
    <Button busy={a.busy} onClick={() => a.run()}>
      {t('Install again')}
    </Button>
  )
}
/** Asks once per visit. Never accepted without the person. */
function Eula({ id, canAccept, canStart }: { id: string; canAccept: boolean; canStart: boolean }) {
  const k = `airlink.eula.${id}`
  const [open, setOpen] = useState(() => !sessionStorage.getItem(k))
  const later = () => {
    sessionStorage.setItem(k, '1')
    setOpen(false)
  }
  if (!canAccept) return <Note kind="warn">{t('The owner still has to accept the Minecraft EULA.')}</Note>
  return (
    <>
      {!open && (
        <Note
          kind="warn"
          actions={
            <Button size="sm" onClick={() => setOpen(true)}>
              {t('Read and accept')}
            </Button>
          }
        >
          {t('The server cannot start before you accept the Minecraft EULA.')}
        </Note>
      )}
      <Dialog
        open={open}
        onClose={later}
        title={t('Minecraft needs your agreement')}
        description={t('Mojang only allows servers whose owner accepts its license agreement.')}
      >
        <Form
          submit={canStart ? t('Accept and start') : t('Accept')}
          footer={<Button onClick={later}>{t('Not now')}</Button>}
          onSubmit={async () => {
            await api.post('/servers/{serverId}/minecraft/eula', {
              path: { serverId: id },
              body: { accept: true },
            })
            if (canStart) await power(id, 'start').catch(() => {})
            await refresh('/servers/{serverId}')
          }}
        >
          <Checkbox
            required
            label={
              <>
                {t('I have read and accept the')}{' '}
                <a className="link" href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer">
                  Minecraft EULA
                </a>
              </>
            }
          />
        </Form>
      </Dialog>
    </>
  )
}
