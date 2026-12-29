import type { StorageKind } from '@airlink/schemas'
import { Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { showJob } from '../../app/jobs.tsx'
import { bytes } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import {
  Button,
  Checkbox,
  confirm,
  Dialog,
  errorText,
  Field,
  Form,
  Input,
  Menu,
  Meter,
  Note,
  Select,
  Tag,
  useAction,
} from '../../ui/core.tsx'

/** What a node says about its disks. */
export interface Disks {
  mounts?: { path: string; filesystem: string; device: string; total: number; free: number }[]
  disks?: { path: string; size: number; model: string }[]
  /** Free space in LVM: `lvm:<group>` or `lvm:<group>/<thin pool>` */
  spaces?: { path: string; size: number; free: number; thin: boolean }[]
  /** Every disk, also those that cannot be chosen. */
  drives?: {
    path: string
    size: number
    model: string | null
    use: 'system' | 'lvm' | 'mounted' | 'data' | 'empty'
    groups: string[]
  }[]
  /** Where the data folder of the daemon is. */
  data?: { mount: string }
}
export interface Place {
  id: string
  name: string
  mount: string
  kinds: StorageKind[]
  total: number
  used: number
  /** Given out as limits of servers and disks of machines. */
  booked: number
  error: string | null
}
export const storageKinds = (): [StorageKind, string][] => [
  ['servers', t('Servers')],
  ['server_backups', t('Backups of servers')],
  ['disks', t('Disks of machines')],
  ['images', t('Images and ISOs')],
  ['backups', t('Backups of machines')],
]
/** For lists to choose from: name and how much is free. */
export const placeLabel = (p: Pick<Place, 'name' | 'mount' | 'total' | 'used'>) =>
  p.total ? t('{name} ({size} free)', { name: p.name, size: bytes(Math.max(0, p.total - p.used)) }) : p.name
export const lvmName = (path: string) => path.replace(/^lvm:/, '')

/** Asks the node for its disks once, because disks may have been added since the last time. */
export function useDisks(ask: () => Promise<unknown>, allowed: boolean, saved: Disks = {}) {
  const check = useAction(ask, { quiet: true })
  const [seen, setSeen] = useState<Disks | null>(null)
  const look = async () => {
    const x = await check.run()
    if (x) setSeen(x as Disks)
  }
  const asked = useRef(false)
  useEffect(() => {
    if (asked.current || !allowed) return
    asked.current = true
    void look()
  })
  return { disks: seen ?? saved, seen: !!seen, look, busy: check.busy, error: check.error, allowed }
}
type Found = ReturnType<typeof useDisks>

export function Places({
  list,
  onEdit,
  onRemove,
  removable = () => true,
}: {
  list: Place[]
  onEdit?: (p: Place) => void
  onRemove?: (p: Place) => Promise<unknown>
  removable?: (p: Place) => boolean
}) {
  const act = useAction((fn: () => Promise<unknown>) => fn())
  return (
    <ul className="rows">
      {list.map((p) => (
        <li
          key={p.id}
          className="grid items-center gap-x-6 gap-y-2 px-5 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
        >
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 font-medium">
              {p.name}
              {storageKinds()
                .filter(([k]) => p.kinds.includes(k))
                .map(([k, label]) => (
                  <Tag key={k}>{label}</Tag>
                ))}
            </p>
            <p className="truncate font-mono text-sm text-dim">{p.mount || t('data folder of the daemon')}</p>
            {p.error && (
              <p className="text-sm text-bad">
                {p.error.startsWith('pool_unavailable')
                  ? t('This disk is not mounted. What is on it waits until it is back.')
                  : p.error}
              </p>
            )}
          </div>
          <div className="grid gap-1 text-sm">
            <span>
              {t('{used} of {total} used', { used: bytes(p.used), total: bytes(p.total) })}
              {p.booked > 0 && (
                <span className="text-dim"> · {t('{size} promised', { size: bytes(p.booked) })}</span>
              )}
            </span>
            <Meter label={p.name} value={p.used} max={p.total || 1} />
          </div>
          {onEdit && (
            <Menu
              label={t('Actions for {name}', { name: p.name })}
              items={[
                { icon: <Pencil />, label: t('Change'), onClick: () => onEdit(p) },
                !!onRemove &&
                  removable(p) && {
                    icon: <Trash2 />,
                    label: t('Remove'),
                    danger: true,
                    onClick: async () => {
                      if (
                        await confirm({
                          title: p.name,
                          body: t('Its files stay on the node.'),
                          action: t('Remove'),
                          danger: true,
                        })
                      )
                        void act.run(() => onRemove(p))
                    },
                  },
              ]}
            />
          )}
        </li>
      ))}
    </ul>
  )
}
/** What the node found, so a disk that is not used yet is not simply missing. */
export function Drives({ found, onUse }: { found: Found; onUse: (place: string) => void }) {
  const { disks: r, look } = found
  const use = (place: string, name: string) =>
    found.allowed && (
      <Button aria-label={t('Use {name} as storage', { name })} onClick={() => onUse(place)}>
        {t('Use as storage')}
      </Button>
    )
  const row = 'flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-3'
  return (
    <div className="border-t border-line">
      <div className="flex items-center justify-between gap-2 px-5 pt-3">
        <h3 className="text-sm font-medium text-dim">{t('Disks of this node')}</h3>
        {found.allowed && (
          <Button aria-label={t('Search again')} busy={found.busy} onClick={() => void look()}>
            <RefreshCw aria-hidden className="size-4" />
          </Button>
        )}
      </div>
      {found.error ? <p className="px-5 pt-2 text-sm text-bad">{errorText(found.error)}</p> : null}
      {found.seen && !r.drives && (
        <p className="px-5 py-3 text-sm text-dim">
          {t('Update the daemon of this node to see all of its disks.')}
        </p>
      )}
      <ul className="rows">
        {r.drives?.map((x) => (
          <li key={x.path} className={row}>
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm">{x.path}</span>
                <Tag>
                  {
                    {
                      system: t('System disk'),
                      lvm: x.groups.length ? t('LVM: {names}', { names: x.groups.join(', ') }) : t('LVM'),
                      mounted: t('Mounted'),
                      data: t('Has data on it'),
                      empty: t('Empty'),
                    }[x.use]
                  }
                </Tag>
              </p>
              <p className="text-sm text-dim">{[bytes(x.size), x.model].filter(Boolean).join(' · ')}</p>
              {x.use === 'lvm' && x.groups.length > 0 && (
                <p className="text-sm text-dim">
                  {r.spaces?.some((y) => x.groups.includes(lvmName(y.path).split('/')[0]!))
                    ? t('Already divided by LVM. Its free space is listed below.')
                    : t('Already divided by LVM, without free space.')}
                </p>
              )}
              {x.use === 'data' && (
                <p className="text-sm text-dim">
                  {t(
                    'Airlink never formats a disk with data on it. Empty it first if you no longer need the data.',
                  )}
                </p>
              )}
            </div>
            {x.use === 'empty' && use(`disk:${x.path}`, x.path)}
          </li>
        ))}
        {r.spaces?.map((x) => (
          <li key={x.path} className={row}>
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm">{lvmName(x.path)}</span>
                <Tag>{x.thin ? t('LVM thin pool') : t('LVM volume group')}</Tag>
              </p>
              <p className="text-sm text-dim">
                {t('{free} of {total} can be used', { free: bytes(x.free), total: bytes(x.size) })}
              </p>
            </div>
            {use(`disk:${x.path}`, lvmName(x.path))}
          </li>
        ))}
      </ul>
    </div>
  )
}
export function PlaceForm({
  place: p,
  start,
  list,
  found,
  kinds,
  first,
  onSave,
  onClose,
}: {
  place: Place | null
  start?: string
  /** What the node uses already. */
  list: Place[]
  found: Found
  /** What can be chosen here. */
  kinds: StorageKind[]
  /** For example the choice of the node. */
  first?: ReactNode
  onSave: (b: {
    name: string
    kinds: StorageKind[]
    mount?: string
    device?: string
  }) => Promise<{ jobId: string | null } | unknown>
  onClose: () => void
}) {
  const r = found.disks
  const used = [...list.map((x) => x.mount), r.data?.mount]
  const [name, setName] = useState(p?.name ?? '')
  const [sel, setSel] = useState<StorageKind[]>(p ? p.kinds.filter((k) => kinds.includes(k)) : kinds)
  const [place, setPlace] = useState(start ?? '')
  const free = r.mounts?.filter((m) => !used.includes(m.path)) ?? []
  const device = place.startsWith('disk:') ? place.slice(5) : null
  const lvm = !!device?.startsWith('lvm:')
  return (
    <Dialog open onClose={onClose} title={p ? p.name : t('Add storage')}>
      <Form
        submit={lvm ? t('Create and add') : device ? t('Format and add') : t('Save')}
        danger={!!device && !lvm}
        cancel={onClose}
        disabled={!p && (!sel.length || !place)}
        onSubmit={async () => {
          const x = await onSave({
            name,
            kinds: sel,
            ...(p ? {} : device ? { device } : { mount: place.slice(6) }),
          })
          if (x && typeof x === 'object' && 'jobId' in x && x.jobId) showJob(x.jobId as string)
          onClose()
        }}
      >
        {!p && first}
        <Field label={t('Name')} name="name">
          <Input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {!p && (
          <Field
            label={t('Disk')}
            hint={t('Mounted disks of the node, free space in LVM, and new disks without anything on them.')}
          >
            <div className="flex gap-2">
              <Select value={place} onChange={(e) => setPlace(e.target.value)}>
                <option value="">
                  {free.length || r.disks?.length || r.spaces?.length
                    ? t('Choose a disk')
                    : t('Nothing found')}
                </option>
                {free.map((m) => (
                  <option key={m.path} value={`mount:${m.path}`}>
                    {t('{name} ({size} free)', { name: m.path, size: bytes(m.free) })}
                  </option>
                ))}
                {r.disks?.map((x) => (
                  <option key={x.path} value={`disk:${x.path}`}>
                    {t('{path}, empty, {size} {model}', {
                      path: x.path,
                      size: bytes(x.size),
                      model: x.model,
                    })}
                  </option>
                ))}
                {r.spaces?.map((x) => (
                  <option key={x.path} value={`disk:${x.path}`}>
                    {t('{name}, LVM, {size} free', { name: lvmName(x.path), size: bytes(x.free) })}
                  </option>
                ))}
              </Select>
              <Button aria-label={t('Search again')} busy={found.busy} onClick={() => void found.look()}>
                <RefreshCw aria-hidden className="size-4" />
              </Button>
            </div>
          </Field>
        )}
        {lvm && (
          <Note>
            {t(
              'A new volume takes the free space of {name}, except for a small reserve. Existing volumes stay untouched.',
              { name: lvmName(device!) },
            )}
          </Note>
        )}
        {device && !lvm && (
          <Note kind="warn">
            {t('{device} gets an ext4 file system and is mounted at every start of the node.', { device })}
          </Note>
        )}
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t('Used for')}</legend>
          {storageKinds()
            .filter(([k]) => kinds.includes(k))
            .map(([k, label]) => (
              <Checkbox
                key={k}
                label={label}
                checked={sel.includes(k)}
                onChange={(e) => setSel(e.target.checked ? [...sel, k] : sel.filter((x) => x !== k))}
              />
            ))}
          {sel.includes('server_backups') && !p?.kinds.includes('server_backups') && (
            <p className="text-sm text-dim">
              {t('Backups of servers are kept on one storage per node, so new ones go here from now on.')}
            </p>
          )}
        </fieldset>
      </Form>
    </Dialog>
  )
}
