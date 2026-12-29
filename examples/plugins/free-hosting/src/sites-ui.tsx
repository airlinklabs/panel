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
import { type ReactNode, useState } from 'react'
import { card, dim, fill, grid, ID, Line, row, stack, useData, useRun, useText } from './parts.tsx'
import {
  type AdminSites,
  type MySite,
  type SiteConfig,
  type SiteInfo,
  type SiteType,
  siteFeatures,
  siteRanges,
  siteTypes,
} from './shared.ts'

/** Big values with a word below. */
export const Values = ({ list }: { list: ([string, string] | false)[] }) => (
  <dl style={grid(130)}>
    {list
      .filter((x) => x !== false)
      .map(([k, v]) => (
        <div key={k} style={card}>
          <dd style={{ fontSize: 20, fontWeight: 600 }}>{v}</dd>
          <dt style={{ ...dim, fontSize: 13 }}>{k}</dt>
        </div>
      ))}
  </dl>
)
const useTypes = () => {
  const t = useText()
  return (k: string) => t[`site_${k}` as keyof typeof t]
}
export function SiteFacts({ i }: { i: SiteInfo }) {
  const t = useText()
  const name = useTypes()
  return (
    <div style={stack(12)}>
      <p style={dim}>{fill(t.sitesText, { kinds: i.types.map(name).join(', ') })}</p>
      <Values
        list={[
          [t.memory, formatBytes(i.memory)],
          [t.cpu, `${formatNumber(i.cpu)} %`],
          [t.disk, formatBytes(i.disk)],
          i.domains > 0 && [t.domains, String(i.domains)],
          i.databases > 0 && [t.databases, String(i.databases)],
        ]}
      />
    </div>
  )
}
/** Says until when something has to be renewed, and offers to do it. */
export function Keep({
  x,
  path,
  done,
}: {
  x: { expired: boolean; until: string | null }
  path: string
  done: () => Promise<unknown>
}) {
  const t = useText()
  const api = usePluginApi(ID)
  const { busy, run } = useRun()
  if (!x.expired && !x.until) return null
  // Weeks before, there is no reason to click.
  const soon = x.expired || new Date(x.until!).getTime() - Date.now() < 7 * 86_400_000
  if (!soon) return <p style={dim}>{fill(t.keepUntil, { time: formatDate(x.until!) })}</p>
  return (
    <Note
      kind="warn"
      title={x.expired ? t.keepOver : fill(t.keepSoon, { time: formatDate(x.until!) })}
      actions={
        <Button
          size="sm"
          variant="primary"
          busy={!!busy}
          onClick={() => run('renew', async () => (await api('POST', path), done()))}
        >
          {t.keep}
        </Button>
      }
    >
      {t.keepText}
    </Note>
  )
}
export const SiteTop = ({ s, done }: { s: MySite; done: () => Promise<unknown> }) =>
  s.blocked ||
  !(s.expired || (s.until && new Date(s.until).getTime() - Date.now() < 7 * 86_400_000)) ? null : (
    <Keep x={s} path={`/sites/${s.id}/renew`} done={done} />
  )
export function OwnSite({ s, done }: { s: MySite; done: () => Promise<unknown> }) {
  const t = useText()
  const api = usePluginApi(ID)
  const { busy, run } = useRun()
  return (
    <Panel>
      <div style={stack(14)}>
        <div style={row}>
          <strong style={{ fontSize: 18 }}>{s.name}</strong>
          {s.blocked ? (
            <Badge tone="bad">{t.blocked}</Badge>
          ) : s.status === 'running' ? (
            <Badge tone="ok">{t.running}</Badge>
          ) : (
            <Badge tone="off">{t.off}</Badge>
          )}
          {s.url && (
            <a href={s.url} target="_blank" rel="noreferrer" style={{ textDecoration: 'underline' }}>
              {s.host}
            </a>
          )}
        </div>
        <p style={dim}>{s.blocked ? t.siteBlocked : s.url ? t.siteReady : t.siteNoAddress}</p>
        {!s.blocked && <Keep x={s} path={`/sites/${s.id}/renew`} done={done} />}
        <div style={row}>
          <LinkButton variant="primary" to={`/servers/${s.id}`}>
            {t.open}
          </LinkButton>
          {!s.blocked && (
            <Button
              variant="ghost"
              busy={busy === 'delete'}
              onClick={async () => {
                const sure = await confirm({
                  title: t.siteDelete,
                  body: t.deleteText,
                  action: t.remove,
                  danger: true,
                  typed: s.name,
                })
                if (sure) await run('delete', async () => (await api('DELETE', `/sites/${s.id}`), done()))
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
export function CreateSite({ info, done }: { info: SiteInfo; done: () => Promise<unknown> }) {
  const t = useText()
  const kind = useTypes()
  const api = usePluginApi(ID)
  // With several kinds, the files decide, except for WordPress, which needs a login.
  const types: (SiteType | 'auto')[] = info.types.length > 1 ? ['auto', ...info.types] : info.types
  const [f, setF] = useState({
    name: '',
    address: '',
    git: '',
    branch: '',
    username: '',
    email: '',
    password: '',
  })
  const [type, setType] = useState(types[0]!)
  const text = (k: keyof typeof f, more: object = {}) => (
    <Input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...more} />
  )
  if (!info.open)
    return (
      <Panel>
        <EmptyState title={t.siteClosed} hint={t.closedHint} />
      </Panel>
    )
  return (
    <Panel title={t.siteCreate} description={fill(t.siteCreateHint, { n: info.perUser })}>
      <Form
        submit={t.siteCreateButton}
        onSubmit={async () => {
          await api('POST', '/sites', {
            name: f.name,
            type,
            address: f.address,
            ...(f.git && type !== 'wordpress' ? { git: { url: f.git, branch: f.branch } } : {}),
            ...(type === 'wordpress'
              ? { wordpress: { username: f.username, email: f.email, password: f.password } }
              : {}),
          })
          toast(t.siteCreated)
          await done()
        }}
      >
        <div style={grid(260, 14)}>
          <Field label={t.name}>{text('name', { maxLength: 100, required: true })}</Field>
          <Field label={t.siteKind}>
            <Select
              value={type}
              onChange={(e) => setType(e.target.value as SiteType)}
              options={types.map((k) => ({ value: k, label: kind(k) }))}
            />
          </Field>
          {info.domain && (
            <Field
              label={t.siteAddress}
              hint={fill(t.siteAddressHint, { name: `${f.address || 'name'}.${info.domain}` })}
            >
              {text('address', {
                maxLength: 63,
                required: true,
                pattern: '[A-Za-z0-9]([A-Za-z0-9\\-]*[A-Za-z0-9])?',
                autoCapitalize: 'none',
              })}
            </Field>
          )}
        </div>
        {type === 'wordpress' ? (
          <div style={grid(260, 14)}>
            <Field label={t.wpUser}>
              {text('username', { required: true, pattern: '[A-Za-z0-9_.@\\-]{3,60}', autoComplete: 'off' })}
            </Field>
            <Field label={t.wpMail}>{text('email', { required: true, type: 'email' })}</Field>
            <Field label={t.password} hint={t.passwordHint}>
              {text('password', {
                required: true,
                type: 'password',
                minLength: 10,
                maxLength: 100,
                autoComplete: 'new-password',
              })}
            </Field>
          </div>
        ) : (
          info.git && (
            <div style={grid(260, 14)}>
              <Field label={t.gitUrl} hint={t.gitHint} optional>
                {text('git', { maxLength: 500, placeholder: 'https://github.com/name/website' })}
              </Field>
              {f.git && (
                <Field label={t.gitBranch} optional>
                  {text('branch', { maxLength: 200, placeholder: 'main' })}
                </Field>
              )}
            </div>
          )
        )}
      </Form>
    </Panel>
  )
}

// ── Administration ──────────────────────────────────────────────────────────
/** One node with its percentage and what fits. */
export function Share({
  name,
  memory,
  size,
  value,
  usual,
  onChange,
  children,
}: {
  name: string
  memory: number
  /** Bytes for each. */
  size: number
  value: number | undefined
  usual: number
  onChange: (v: number | undefined) => void
  children?: ReactNode
}) {
  const t = useText()
  const part = (memory * (value || 0)) / 100
  return (
    <div style={{ ...card, ...stack(12), padding: '10px 14px' }}>
      <div style={row}>
        <div style={{ flex: '1 1 180px', minWidth: 0, overflowWrap: 'anywhere' }}>
          <Checkbox
            label={name}
            checked={value !== undefined}
            onChange={(e) => onChange(e.target.checked ? usual : undefined)}
          />
        </div>
        {value !== undefined && (
          <>
            <span style={{ ...dim, fontSize: 13 }}>
              {memory
                ? fill(t.nodeRoom, {
                    part: formatBytes(part),
                    all: formatBytes(memory),
                    n: Math.floor(part / size) || 0,
                  })
                : t.nodeUnknown}
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, width: 110 }}>
              <Input
                type="number"
                aria-label={fill(t.nodeShare, { name })}
                min={1}
                max={1000}
                value={Number.isNaN(value) ? '' : value}
                onChange={(e) => onChange(e.target.valueAsNumber)}
                required
              />
              %
            </span>
          </>
        )}
      </div>
      {value !== undefined && children}
    </div>
  )
}
/** A number of the settings with its limits. */
export function numbers<T extends object>(
  c: T,
  ranges: Record<string, readonly [number, number]>,
  set: (p: Partial<T>) => void,
) {
  return (k: keyof T & string, label: string, hint?: string) => {
    const v = c[k] as number
    return (
      <Field label={label} hint={hint}>
        <Input
          type="number"
          min={ranges[k]![0]}
          max={ranges[k]![1]}
          value={Number.isNaN(v) ? '' : v}
          onChange={(e) => set({ [k]: e.target.valueAsNumber } as Partial<T>)}
          required
        />
      </Field>
    )
  }
}
export function AdminSitesPage() {
  const { data, load } = useData<AdminSites>('/admin/sites', 15)
  return data ? <SitesForm d={data} load={load} /> : <Skeleton rows={6} />
}
function SitesForm({ d, load }: { d: AdminSites; load: () => Promise<unknown> }) {
  const t = useText()
  const kind = useTypes()
  const api = usePluginApi(ID)
  const { busy, run } = useRun()
  const [c, setC] = useState(d.config)
  const set = (p: Partial<SiteConfig>) => setC((o) => ({ ...o, ...p }))
  const num = numbers(c, siteRanges, set)
  const save = async () => {
    setC(await api<SiteConfig>('PUT', '/admin/sites/config', c))
    await load()
  }
  const toggle = <T extends string>(l: T[], x: T, on: boolean) => (on ? [...l, x] : l.filter((y) => y !== x))
  return (
    <div style={stack(16)}>
      <Panel title={t.siteList} description={fill(t.moreFit, { n: d.free })} flush>
        {d.list.length === 0 && <EmptyState title={t.siteNone} hint={t.siteNoneHint} />}
        <ul style={{ overflow: 'hidden' }}>
          {d.list.map((s) => (
            <Line
              key={s.id}
              actions={
                <>
                  {s.blocked && <Badge tone="bad">{t.blocked}</Badge>}
                  {s.expired && <Badge tone="warn">{t.expired}</Badge>}
                  <LinkButton size="sm" variant="ghost" to={`/servers/${s.id}`}>
                    {t.open}
                  </LinkButton>
                </>
              }
            >
              <strong>{s.name}</strong>
              <div style={{ ...dim, fontSize: 13 }}>
                {s.username} · {fill(t.since, { time: formatDate(s.created_at) })}
              </div>
            </Line>
          ))}
        </ul>
      </Panel>
      <Form
        submit={t.save}
        onSubmit={async () => {
          await save()
          toast(t.saved)
        }}
      >
        <Panel title={t.siteOffer} description={t.siteOfferHint}>
          <div style={stack(14)}>
            <Toggle
              checked={c.open}
              onChange={(open) => set({ open })}
              label={t.siteOpen}
              hint={t.openHint}
            />
            <div style={grid(190)}>
              {num('perUser', t.sitePerUser)}
              {num('perDay', t.sitePerDay, t.perDayHint)}
              {num('max', t.siteMax, t.zero)}
              {num('days', t.days, t.daysHint)}
            </div>
          </div>
        </Panel>
        <Panel title={t.siteTypes} description={t.siteTypesHint}>
          <div style={grid(240)}>
            {siteTypes.map((k) => (
              <Checkbox
                key={k}
                label={kind(k)}
                checked={c.types.includes(k)}
                onChange={(e) => set({ types: toggle(c.types, k, e.target.checked) })}
              />
            ))}
          </div>
        </Panel>
        <Panel title={t.sizeTitle} description={t.siteSizeHint}>
          <div style={grid(190)}>
            {num('memory', t.memoryMb)}
            {num('disk', t.diskMb)}
            {num('cpu', t.cpuPercent, t.cpuHint)}
            {num('backups', t.backups)}
            {num('databases', t.databases, d.database ? undefined : t.noMysql)}
          </div>
          <div style={{ ...row, marginTop: 14 }}>
            <Button
              type="button"
              busy={busy === 'apply'}
              disabled={!d.list.length}
              onClick={() =>
                run('apply', async () => {
                  await save()
                  toast(fill(t.appliedAll, await api('POST', '/admin/sites/apply')))
                })
              }
            >
              {t.siteApply}
            </Button>
          </div>
        </Panel>
        <Panel title={t.siteDomains} description={t.siteDomainsHint}>
          <div style={grid(260)}>
            <Field label={t.siteDomain} hint={d.domains.length ? t.siteDomainHint : t.siteNoDomains}>
              <Select
                value={d.domains.some((x) => x.id === c.domainId) ? c.domainId : ''}
                onChange={(e) => set({ domainId: e.target.value })}
                options={[
                  { value: '', label: t.siteDomainNone },
                  ...d.domains.map((x) => ({ value: x.id, label: x.name })),
                ]}
              />
            </Field>
            {num('domains', t.siteDomainCount, t.siteDomainCountHint)}
          </div>
        </Panel>
        <Panel title={t.siteNodes} description={t.siteNodesHint}>
          {d.nodes.length === 0 && <p style={dim}>{t.noNodes}</p>}
          <div style={stack(10)}>
            {d.nodes.map((n) => (
              <Share
                key={n.id}
                name={n.name}
                memory={n.memory}
                size={c.memory * 1024 ** 2}
                value={c.nodes ? c.nodes[n.id] : c.share}
                usual={c.share}
                onChange={(v) => {
                  const all = c.nodes ?? Object.fromEntries(d.nodes.map((x) => [x.id, c.share]))
                  const { [n.id]: _, ...rest } = all
                  set({ nodes: v === undefined ? rest : { ...rest, [n.id]: v } })
                }}
              />
            ))}
          </div>
        </Panel>
        <Panel title={t.featuresTitle} description={t.siteFeaturesHint}>
          <div style={grid(190)}>
            {Object.keys(siteFeatures).map((k) => (
              <Checkbox
                key={k}
                label={
                  k === 'command'
                    ? t.siteShell
                    : k === 'network'
                      ? t.siteManageDomains
                      : t[`f_${k}` as 'f_git']
                }
                checked={!c.off.includes(k)}
                onChange={(e) => set({ off: toggle(c.off, k, !e.target.checked) })}
              />
            ))}
          </div>
        </Panel>
      </Form>
    </div>
  )
}
