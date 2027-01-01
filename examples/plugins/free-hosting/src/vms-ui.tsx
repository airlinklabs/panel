import {
  Badge,
  Button,
  Checkbox,
  confirm,
  EmptyState,
  Field,
  Form,
  formatBytes,
  formatDate,
  formatNumber,
  Input,
  LinkButton,
  Note,
  Panel,
  Select,
  Skeleton,
  Toggle,
  toast,
  usePluginApi,
} from '@airlink/plugin-sdk/ui'
import { useState } from 'react'
import { dim, fill, grid, ID, Line, row, stack, useData, useLeft, useRun, useText } from './parts.tsx'
import { type AdminVms, type MyVm, type VmConfig, type VmInfo, type VmNode, vmRanges } from './shared.ts'
import { Keep, numbers, Share, Values } from './sites-ui.tsx'

export function VmFacts({ i }: { i: VmInfo }) {
  const t = useText()
  return (
    <div style={stack(12)}>
      <p style={dim}>{fill(t.vmsText, { systems: i.images.map((x) => x.name).join(', ') })}</p>
      <Values
        list={[
          [t.vcpus, formatNumber(i.vcpus)],
          [t.memory, formatBytes(i.memory)],
          [t.disk, formatBytes(i.disk)],
          i.forwards > 0 && [t.forwards, String(i.forwards)],
          i.backups > 0 && [t.backups, String(i.backups)],
          i.maxHours > 0 && [t.atOnce, fill(t.hours, { n: i.maxHours })],
        ]}
      />
    </div>
  )
}
function State({ m }: { m: MyVm }) {
  const t = useText()
  if (m.blocked) return <Badge tone="bad">{t.blocked}</Badge>
  if (m.place === 'waiting') return <Badge tone="info">{fill(t.number, { n: m.position })}</Badge>
  const list: Record<string, ['ok' | 'warn' | 'bad' | 'info', string]> = {
    running: ['ok', t.running],
    starting: ['info', t.starting],
    stopping: ['warn', t.stopping],
    creating: ['info', t.installing],
    busy: ['info', t.vmBusy],
    deleting: ['warn', t.vmDeleting],
    failed: ['bad', t.vmFailed],
    unknown: ['warn', t.vmUnknown],
  }
  const [tone, text] = list[m.status] ?? ['off' as const, t.off]
  return <Badge tone={tone}>{text}</Badge>
}
function Ends({ at }: { at: string }) {
  const t = useText()
  const { s, time } = useLeft(at)
  return <>{s ? fill(t.vmTimeIn, { time }) : t.vmStopsNow}</>
}
function Explain({ m }: { m: MyVm }) {
  const t = useText()
  if (m.blocked) return <>{t.vmBlocked}</>
  if (m.place === 'waiting')
    return (
      <>{fill(m.status === 'creating' ? t.vmWaitCreating : t.vmWait, { n: m.position, all: m.waiting })}</>
    )
  if (m.stopsAt) return <Ends at={m.stopsAt} />
  if (m.status === 'creating') return <>{t.vmCreating}</>
  if (m.status === 'running') return <>{t.vmRunning}</>
  if (m.status === 'failed') return <>{t.vmFailedText}</>
  if (m.status !== 'offline') return null
  if (m.stopped === 'time') return <>{t.vmWasTime}</>
  if (m.stopped === 'start') return <>{t.vmWasStart}</>
  return <>{t.vmOff}</>
}
function Act({ m, done }: { m: MyVm; done: () => Promise<unknown> }) {
  const t = useText()
  const api = usePluginApi(ID)
  const { busy, run } = useRun()
  if (m.blocked || m.expired) return null
  const go = (what: string) => run(what, async () => (await api('POST', `/vms/${m.id}/${what}`), done()))
  if (m.place === 'waiting')
    return (
      <Button busy={busy === 'leave'} onClick={() => go('leave')}>
        {t.leave}
      </Button>
    )
  if (m.status !== 'offline') return null
  return (
    <Button variant="primary" busy={busy === 'start'} onClick={() => go('start')}>
      {t.start}
    </Button>
  )
}
/** The place in the queue. */
export function WaitingVm({ m, named, done }: { m: MyVm; named?: boolean; done: () => Promise<unknown> }) {
  const t = useText()
  const n = fill(t.number, { n: m.position })
  return (
    <Note title={named ? `${m.name}: ${n}` : n} actions={<Act m={m} done={done} />}>
      <Explain m={m} />
    </Note>
  )
}
/** Above every page of a machine. */
export function VmTop({ vm }: { vm: { id: string; state?: string } }) {
  const { data, load } = useData<{ vm: MyVm | null }>(`/vms/${vm.id}`, 10)
  const m = data?.vm
  if (!m || m.blocked) return null
  if (m.expired || (m.until && new Date(m.until).getTime() - Date.now() < 7 * 86_400_000))
    return <Keep x={m} path={`/vms/${m.id}/renew`} done={load} />
  if (m.place === 'waiting') return <WaitingVm m={m} done={load} />
  if (!m.stopsAt) return null
  return (
    <Note kind="warn">
      <Ends at={m.stopsAt} />
    </Note>
  )
}
export function OwnVm({ m, done }: { m: MyVm; done: () => Promise<unknown> }) {
  const t = useText()
  const api = usePluginApi(ID)
  const { busy, run } = useRun()
  return (
    <Panel>
      <div style={stack(14)}>
        <div style={row}>
          <strong style={{ fontSize: 18 }}>{m.name}</strong>
          <State m={m} />
          <span style={dim}>{m.image}</span>
        </div>
        <p style={dim}>
          <Explain m={m} />
        </p>
        {!m.blocked && <Keep x={m} path={`/vms/${m.id}/renew`} done={done} />}
        <div style={row}>
          <Act m={m} done={done} />
          <LinkButton to={`/vms/${m.id}`}>{t.open}</LinkButton>
          {!m.blocked && ['offline', 'running', 'failed'].includes(m.status) && (
            <Button
              variant="ghost"
              busy={busy === 'delete'}
              onClick={async () => {
                const sure = await confirm({
                  title: t.vmDelete,
                  body: t.vmDeleteText,
                  action: t.remove,
                  danger: true,
                  typed: m.name,
                })
                if (sure) await run('delete', async () => (await api('DELETE', `/vms/${m.id}`), done()))
              }}
            >
              {t.remove}
            </Button>
          )}
        </div>
      </div>
    </Panel>
  )
}
export function CreateVm({ info, done }: { info: VmInfo; done: () => Promise<unknown> }) {
  const t = useText()
  const api = usePluginApi(ID)
  const [name, setName] = useState('')
  const [id, setId] = useState('')
  const image = info.images.find((i) => i.id === id) ?? info.images[0]!
  if (!info.open)
    return (
      <Panel>
        <EmptyState title={t.vmClosed} hint={t.closedHint} />
      </Panel>
    )
  return (
    <Panel title={t.vmCreate} description={fill(t.vmCreateHint, { n: info.perUser })}>
      <Form
        submit={t.vmCreateButton}
        onSubmit={async () => {
          await api('POST', '/vms', { name, image: image.id })
          toast(t.vmCreated)
          await done()
        }}
      >
        <div style={grid(260, 14)}>
          <Field label={t.name}>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
          </Field>
          <Field label={t.system}>
            <Select
              value={image.id}
              onChange={(e) => setId(e.target.value)}
              options={info.images.map((i) => ({ value: i.id, label: i.name }))}
            />
          </Field>
        </div>
        {image.kind === 'cloud' ? (
          <p style={dim}>{fill(t.vmPasswordHint, { name: image.username || 'admin' })}</p>
        ) : (
          <p style={dim}>{t.isoHint}</p>
        )}
      </Form>
    </Panel>
  )
}

// ── Administration ──────────────────────────────────────────────────────────
export function AdminVmsPage() {
  const { data, load } = useData<AdminVms>('/admin/vms', 10)
  return data ? <VmsForm d={data} load={load} /> : <Skeleton rows={6} />
}
function VmsForm({ d, load }: { d: AdminVms; load: () => Promise<unknown> }) {
  const t = useText()
  const api = usePluginApi(ID)
  const { busy, run } = useRun()
  const [c, setC] = useState(d.config)
  const set = (p: Partial<VmConfig>) => setC((o) => ({ ...o, ...p }))
  const num = numbers(c, vmRanges, set)
  const save = async () => {
    setC(await api<VmConfig>('PUT', '/admin/vms/config', c))
    await load()
  }
  const node = (id: string, p: Partial<VmNode>) =>
    set({ nodes: { ...c.nodes, [id]: { ...(c.nodes[id] ?? { share: 30, pool: '', networks: [] }), ...p } } })
  return (
    <div style={stack(16)}>
      <Panel title={t.vmList} description={fill(t.placesNow, { n: d.free })} flush>
        {d.list.length === 0 && <EmptyState title={t.vmNone} hint={t.vmNoneHint} />}
        <ul style={{ overflow: 'hidden' }}>
          {d.list.map((m) => (
            <Line
              key={m.id}
              actions={
                <>
                  {m.expired && <Badge tone="warn">{t.expired}</Badge>}
                  {m.place === 'on' ? (
                    <Badge tone="ok">{t.inUse}</Badge>
                  ) : m.place === 'waiting' ? (
                    <Badge tone="info">{t.waits}</Badge>
                  ) : (
                    <Badge tone="off">{t.off}</Badge>
                  )}
                  {m.place !== 'off' && (
                    <Button
                      size="sm"
                      busy={busy === m.id}
                      onClick={() =>
                        run(m.id, async () => (await api('POST', `/admin/vms/${m.id}/stop`), load()))
                      }
                    >
                      {m.place === 'on' ? t.stop : t.takeOut}
                    </Button>
                  )}
                  <LinkButton size="sm" variant="ghost" to={`/vms/${m.id}`}>
                    {t.open}
                  </LinkButton>
                </>
              }
            >
              <strong>{m.name}</strong>
              <div style={{ ...dim, fontSize: 13 }}>
                {m.username} · {fill(t.since, { time: formatDate(m.created_at) })}
              </div>
            </Line>
          ))}
        </ul>
      </Panel>
      {!d.hosts.length && (
        <Note kind="warn" title={t.vmNoHosts}>
          {t.vmNoHostsText}
        </Note>
      )}
      <Form
        submit={t.save}
        onSubmit={async () => {
          await save()
          toast(t.saved)
        }}
      >
        <Panel title={t.vmOffer} description={t.vmOfferHint}>
          <div style={stack(14)}>
            <Toggle checked={c.open} onChange={(open) => set({ open })} label={t.vmOpen} hint={t.openHint} />
            <div style={grid(190)}>
              {num('perUser', t.vmPerUser)}
              {num('perDay', t.vmPerDay, t.perDayHint)}
              {num('max', t.vmMax, t.zero)}
              {num('slots', t.vmSlots, t.zero)}
              {num('maxHours', t.vmMaxHours, t.vmMaxHoursHint)}
              {num('days', t.days, t.daysHint)}
            </div>
          </div>
        </Panel>
        <Panel title={t.vmImages} description={t.vmImagesHint}>
          {!d.images.length && <EmptyState title={t.vmNoImages} hint={t.vmNoImagesHint} />}
          <div style={grid(240)}>
            {d.images.map((i) => (
              <Checkbox
                key={i.id}
                label={i.name}
                hint={
                  i.kind === 'iso'
                    ? t.vmIso
                    : i.minDisk > c.disk * 1024 ** 2
                      ? fill(t.vmTooSmall, { size: formatBytes(i.minDisk) })
                      : undefined
                }
                checked={c.images.includes(i.id)}
                onChange={(e) =>
                  set({ images: e.target.checked ? [...c.images, i.id] : c.images.filter((x) => x !== i.id) })
                }
              />
            ))}
          </div>
        </Panel>
        <Panel title={t.sizeTitle} description={t.vmSizeHint}>
          <div style={grid(190)}>
            {num('vcpus', t.vcpus)}
            {num('cpu', t.cpuPercent, t.vmCpuHint)}
            {num('memory', t.memoryMb)}
            {num('disk', t.diskMb, t.vmDiskHint)}
            {num('network', t.vmNetwork, t.zero)}
            {num('backups', t.backups)}
            {num('forwards', t.forwards, t.forwardsHint)}
          </div>
          <div style={{ ...row, marginTop: 14 }}>
            <Button
              type="button"
              busy={busy === 'apply'}
              disabled={!d.list.length}
              onClick={() =>
                run('apply', async () => {
                  await save()
                  toast(fill(t.appliedAll, await api('POST', '/admin/vms/apply')))
                })
              }
            >
              {t.vmApply}
            </Button>
          </div>
        </Panel>
        <Panel title={t.vmNodes} description={t.vmNodesHint}>
          <div style={stack(10)}>
            {d.hosts.map((n) => {
              const now = c.nodes[n.id]
              return (
                <Share
                  key={n.id}
                  name={n.name}
                  memory={n.memory}
                  size={c.memory * 1024 ** 2}
                  value={now?.share}
                  usual={30}
                  onChange={(share) => {
                    const { [n.id]: _, ...rest } = c.nodes
                    if (share === undefined) set({ nodes: rest })
                    else node(n.id, { share })
                  }}
                >
                  <div style={grid(220)}>
                    <Field label={t.vmPool}>
                      <Select
                        value={n.pools.some((p) => p.id === now?.pool) ? now!.pool : ''}
                        onChange={(e) => node(n.id, { pool: e.target.value })}
                        options={[
                          { value: '', label: t.vmFirst },
                          ...n.pools.map((p) => ({ value: p.id, label: p.name })),
                        ]}
                      />
                    </Field>
                    <div style={stack(6)}>
                      <span style={{ fontWeight: 500 }}>{t.vmNetworks}</span>
                      {n.networks.map((x) => (
                        <Checkbox
                          key={x.id}
                          label={x.name}
                          hint={`${x.cidr}${x.nat ? ` · ${t.vmNat}` : ''}`}
                          checked={!!now?.networks.includes(x.id)}
                          onChange={(e) =>
                            node(n.id, {
                              networks: e.target.checked
                                ? [...(now?.networks ?? []), x.id]
                                : (now?.networks ?? []).filter((y) => y !== x.id),
                            })
                          }
                        />
                      ))}
                      <span style={{ ...dim, fontSize: 13 }}>{t.vmNetworksHint}</span>
                    </div>
                  </div>
                </Share>
              )
            })}
          </div>
        </Panel>
        <Panel title={t.vmSafety} description={t.vmSafetyHint}>
          <div style={stack(14)}>
            <Toggle
              checked={c.denyIn}
              onChange={(denyIn) => set({ denyIn })}
              label={t.vmDenyIn}
              hint={t.vmDenyInHint}
            />
            <Toggle
              checked={c.mail}
              onChange={(mail) => set({ mail })}
              label={t.vmMail}
              hint={t.vmMailHint}
            />
            <Toggle
              checked={c.assistant}
              onChange={(assistant) => set({ assistant })}
              label={t.vmAssistant}
              hint={t.vmAssistantHint}
            />
            <Toggle
              checked={c.autoName}
              onChange={(autoName) => set({ autoName })}
              label={t.vmAutoName}
              hint={t.vmAutoNameHint}
            />
            {c.autoName && (
              <div style={grid(260)}>
                <Field label={t.vmDomain}>
                  <Select
                    value={c.domainId}
                    onChange={(e) => set({ domainId: e.target.value })}
                    options={[
                      { value: '', label: t.vmDomainNone },
                      ...(d.domains ?? []).map((x) => ({ value: x.id, label: x.name })),
                    ]}
                  />
                </Field>
                {!!c.domainId && (
                  <Field label={t.vmNamePattern} hint={t.vmNamePatternHint}>
                    <Input
                      value={c.namePattern}
                      maxLength={120}
                      onChange={(e) => set({ namePattern: e.target.value })}
                    />
                  </Field>
                )}
              </div>
            )}
            <div style={grid(260)}>{num('busyMinutes', t.vmBusyMinutes, t.vmBusyHint)}</div>
          </div>
        </Panel>
      </Form>
    </div>
  )
}
