import { useEffect, useState } from 'react'
import { api, type Result, refresh, useApi } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { Field, Form, Input, Select, Toggle, toast } from '../ui/core.tsx'
import { ImagePick } from './image-pick.tsx'
import {
  FeatureFields,
  type Features,
  LimitFields,
  type Limits,
  UserPicker,
  type UserRow,
  type Variable,
  VariableField,
} from './inputs.tsx'
import { isOn } from './servers.tsx'

/** The picture behind a card. Without an own one, the one of the egg shows. */
export function CardBackground({
  value,
  egg,
  onChange,
}: {
  value: string
  egg: string | undefined
  onChange: (v: string) => void
}) {
  return (
    <Field
      label={t('Background of the card')}
      hint={value ? t('Only for this server.') : t('Without an own picture, the one of the egg shows.')}
    >
      <ImagePick
        label={t('Change background')}
        value={value || null}
        link
        size={[960, 360]}
        onChange={onChange}
        className="h-28 w-full max-w-xs"
      >
        {egg ? <img src={egg} alt="" className="size-full object-cover opacity-60" /> : undefined}
      </ImagePick>
    </Field>
  )
}
/** Everything that was chosen when the server was created. For administrators. */
export function EditServer({ s, onSaved }: { s: Result<'/servers/{serverId}'>; onSaved: () => void }) {
  const [name, setName] = useState(s.name)
  const [description, setDescription] = useState(s.description)
  const [background, setBackground] = useState(s.ownBackground)
  const [limits, setLimits] = useState<Limits>(s.limits)
  const [features, setFeatures] = useState<Features>(s.featureLimits as Features)
  const [owner, setOwner] = useState<Pick<UserRow, 'id' | 'username' | 'email'> | null>({
    ...s.owner,
    email: '',
  })
  const [image, setImage] = useState(s.image.id)
  const images = useApi('/admin/images').data ?? []
  const tools = useApi('/admin/minecraft/tools').data
  const egg = useApi('/admin/images/{imageId}', { path: { imageId: image } }).data
  const path = { serverId: s.id }
  const start = useApi(
    '/servers/{serverId}/startup',
    s.permissions.includes('server.startup.read') ? { path } : null,
  ).data
  const [docker, setDocker] = useState(s.dockerImage)
  const [command, setCommand] = useState<string | null>(null)
  const [free, setFree] = useState<boolean | null>(null)
  const [vars, setVars] = useState<Record<string, string>>({})
  const [off, setOff] = useState<Record<string, boolean>>(
    ((s.features as any)?.tools ?? {}) as Record<string, boolean>,
  )
  // Another egg has other settings. They can be changed after saving.
  const same = image === s.image.id
  useEffect(() => {
    if (!same) {
      setDocker(s.dockerImage)
      setCommand(null)
      setFree(null)
      setVars({})
    }
  }, [same])
  return (
    <Form
      submit={t('Save')}
      onSubmit={async () => {
        await api.patch('/admin/servers/{serverId}/build', {
          path,
          body: {
            name,
            description,
            background,
            limits,
            featureLimits: features,
            ...(owner && owner.id !== s.owner.id ? { ownerId: owner.id } : {}),
            ...(same ? {} : { imageId: image }),
            ...(docker !== s.dockerImage ? { dockerImage: docker } : {}),
            ...(command !== null && start && command !== start.command
              ? { startup: command || start.defaultCommand }
              : {}),
            ...(free === null ? {} : { startupEditable: free }),
          },
        })
        if (Object.keys(vars).length)
          await api.patch('/servers/{serverId}/startup', { path, body: { variables: vars } })
        if (JSON.stringify(off) !== JSON.stringify((s.features as any)?.tools ?? {}))
          await api.put('/admin/minecraft/servers/{serverId}/tools', { path, body: { tools: off } })
        await refresh('/servers')
        toast(
          isOn(s.status) ? t('Saved. Memory and CPU change at once, the rest after a restart.') : t('Saved.'),
        )
        onSaved()
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('Name')}>
          <Input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('Description')} optional>
          <Input maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label={t('Owner')}>
          <UserPicker value={owner} onChange={setOwner} />
        </Field>
        {!s.site && (
          <Field
            label={t('Egg')}
            hint={same ? undefined : t('Files stay. Reinstall the server if the new egg needs other files.')}
          >
            <Select
              value={image}
              onChange={(e) => setImage(e.target.value)}
              options={images.map((i) => ({ value: i.id, label: i.name }))}
            />
          </Field>
        )}
      </div>
      <CardBackground value={background} egg={egg?.background} onChange={setBackground} />
      <LimitFields advanced value={limits} onChange={setLimits} />
      <FeatureFields site={!!s.site} value={features} onChange={setFeatures} />
      {!s.site && same && start && (
        <details>
          <summary className="text-dim">{t('Startup')}</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field label={t('Runtime')}>
              <Select
                value={docker}
                onChange={(e) => setDocker(e.target.value)}
                options={[
                  ...start.images.map((x) => ({ value: x.ref, label: x.name })),
                  ...(start.images.some((x) => x.ref === s.dockerImage)
                    ? []
                    : [{ value: s.dockerImage, label: s.dockerImage }]),
                ]}
              />
            </Field>
            <Field label={t('Start command')} hint={t('Empty uses the command of the egg.')}>
              <Input
                className="font-mono text-sm"
                value={command ?? start.command}
                placeholder={start.defaultCommand}
                onChange={(e) => setCommand(e.target.value)}
              />
            </Field>
            <div className="sm:col-span-2">
              <Toggle
                checked={free ?? start.commandEditable}
                onChange={setFree}
                label={t('Users can change the start command')}
                hint={t(
                  'Everyone with the right to change startup settings. Otherwise only administrators can, here.',
                )}
              />
            </div>
            {s.permissions.includes('server.startup.update') &&
              start.variables.map((v) => (
                <VariableField
                  key={v.key}
                  v={v as Variable}
                  value={vars[v.key] ?? v.value}
                  onChange={(x) => setVars({ ...vars, [v.key]: x })}
                />
              ))}
          </div>
        </details>
      )}
      {!s.site && tools && (
        <details>
          <summary className="text-dim">{t('Minecraft tools')}</summary>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {tools.tools.map((x) => (
              <Field key={x} label={toolName(x)}>
                <Select
                  value={x in off ? String(off[x]) : ''}
                  onChange={(e) => {
                    const n = { ...off }
                    if (e.target.value) n[x] = e.target.value === 'true'
                    else delete n[x]
                    setOff(n)
                  }}
                  options={[
                    { value: '', label: t('Like the panel') },
                    { value: 'true', label: t('On') },
                    { value: 'false', label: t('Off') },
                  ]}
                />
              </Field>
            ))}
          </div>
        </details>
      )}
    </Form>
  )
}
export const toolName = (x: string) =>
  ({
    eula: 'EULA',
    software: t('Software'),
    content: t('Plugins and mods'),
    players: t('Players'),
    configs: t('Game settings'),
    worlds: t('Worlds'),
    motd: t('Server list'),
    datapacks: t('Datapacks'),
    resourcepacks: t('Resource packs'),
    performance: t('Performance'),
    setups: t('Guided setups'),
  })[x] ?? x
