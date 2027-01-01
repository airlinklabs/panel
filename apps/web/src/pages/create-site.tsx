import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { CreatePrompt } from '../app/ask.tsx'
import {
  FeatureFields,
  type Features,
  GiB,
  LimitFields,
  type Limits,
  UserPicker,
  type UserRow,
} from '../app/inputs.tsx'
import { showJob } from '../app/jobs.tsx'
import { useMe } from '../app/session.tsx'
import { AddressFields, addressBody, emptyAddress, KindPicker, type SiteType } from '../app/site.tsx'
import { api, type Result, refresh, useApi } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import {
  Checkbox,
  Field,
  Form,
  Input,
  Load,
  PageHeader,
  Panel,
  PasswordInput,
  Segmented,
  Select,
} from '../ui/core.tsx'

export function NewSite() {
  const q = useApi('/admin/sites/options')
  return (
    <>
      <PageHeader
        title={t('New website')}
        description={t('Runs on a node and is opened under its domain, with HTTPS.')}
      />
      <CreatePrompt kind="website" />
      <Load q={q}>{q.data && <Create o={q.data} />}</Load>
    </>
  )
}
const slug = (x: string) =>
  x
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
function Create({ o }: { o: Result<'/admin/sites/options'> }) {
  const me = useMe()
  const go = useNavigate()
  const [type, setType] = useState<SiteType>('auto')
  const [name, setName] = useState('')
  const [address, setAddress] = useState(() => emptyAddress(o.domains))
  const [touched, setTouched] = useState(false)
  const [source, setSource] = useState<'files' | 'git'>('files')
  const [git, setGit] = useState({ url: '', branch: '', secret: '' })
  const [wp, setWp] = useState({ username: 'admin', password: '', email: me.email, database: o.database })
  const [owner, setOwner] = useState<Pick<UserRow, 'id' | 'username' | 'email'> | null>({
    id: me.id,
    username: me.username,
    email: me.email,
  })
  const [nodeId, setNodeId] = useState('')
  const [limits, setLimits] = useState<Limits>({ memory: GiB, disk: 5 * GiB, cpu: 0 })
  const [features, setFeatures] = useState<Features>({
    databases: 1,
    backups: 5,
    allocations: 0,
    subdomains: 5,
  })
  const wordpress = type === 'wordpress'
  return (
    <Form
      className=""
      submit={t('Create website')}
      onSubmit={async () => {
        const r = await api.post('/admin/sites', {
          body: {
            name,
            type,
            limits: limits as any,
            featureLimits: features as any,
            ...(address.own && !address.host ? {} : { address: addressBody(address) }),
            ...(owner ? { ownerId: owner.id } : {}),
            ...(nodeId ? { nodeId } : {}),
            ...(source === 'git' && !wordpress ? { git } : {}),
            ...(wordpress ? { wordpress: { ...wp, title: name } } : {}),
          },
        })
        await refresh('/servers')
        if (r.jobId) showJob(r.jobId)
        void go({ to: `/servers/${r.id}` })
      }}
    >
      <Panel title={t('What kind of website is it?')}>
        <KindPicker value={type} onChange={setType} />
      </Panel>
      <Panel title={t('Name and address')}>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Field label={t('Name of the website')} name="name" hint={t('Only shown in the panel.')}>
            <Input
              required
              maxLength={100}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                if (!touched) setAddress({ ...address, name: slug(e.target.value) })
              }}
            />
          </Field>
          <AddressFields
            value={address}
            onChange={(a) => {
              if (a.name !== address.name) setTouched(true)
              setAddress(a)
            }}
            domains={o.domains}
            required={!address.own}
            hint={
              o.target.ips.length
                ? t('Its DNS record has to point to {ip}. You can also add it later.', {
                    ip: o.target.ips.join(', '),
                  })
                : t('Its DNS record has to point to this panel. You can also add it later.')
            }
          />
        </div>
      </Panel>
      {wordpress ? (
        <Panel
          title="WordPress"
          description={t('With this login you open the administration under /wp-admin.')}
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={t('Username')} name="wordpress.username">
              <Input
                required
                autoComplete="off"
                value={wp.username}
                onChange={(e) => setWp({ ...wp, username: e.target.value })}
              />
            </Field>
            <Field label={t('Password')} name="wordpress.password" hint={t('At least 10 characters.')}>
              <PasswordInput
                required
                minLength={10}
                autoComplete="new-password"
                value={wp.password}
                onChange={(e) => setWp({ ...wp, password: e.target.value })}
              />
            </Field>
            <Field label={t('Email')} name="wordpress.email">
              <Input
                required
                type="email"
                value={wp.email}
                onChange={(e) => setWp({ ...wp, email: e.target.value })}
              />
            </Field>
          </div>
          <div className="mt-4">
            <Checkbox
              label={t('Use a MySQL database')}
              hint={
                o.database
                  ? t('Better for many visitors. Without it, WordPress keeps its data in a file.')
                  : t(
                      'No MySQL host is connected, so WordPress keeps its data in a file. That is enough for most sites.',
                    )
              }
              disabled={!o.database}
              checked={wp.database}
              onChange={(e) => setWp({ ...wp, database: e.target.checked })}
            />
          </div>
        </Panel>
      ) : (
        <Panel title={t('Where are the files?')}>
          <div className="grid gap-4">
            <Segmented
              label={t('Where are the files?')}
              value={source}
              onChange={setSource}
              options={[
                { value: 'files', label: t('I upload them') },
                { value: 'git', label: t('Git repository') },
              ]}
            />
            {source === 'files' ? (
              <p className="text-dim">
                {t('The website starts with a sample page. Then open its files and upload yours.')}
              </p>
            ) : (
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label={t('Address')} name="git.url">
                  <Input
                    required
                    placeholder="https://github.com/name/website"
                    value={git.url}
                    onChange={(e) => setGit({ ...git, url: e.target.value.trim() })}
                  />
                </Field>
                <Field label={t('Branch')} name="git.branch" optional>
                  <Input value={git.branch} onChange={(e) => setGit({ ...git, branch: e.target.value })} />
                </Field>
                <Field
                  label={t('Access token')}
                  name="git.secret"
                  optional
                  hint={t('Only for private repositories.')}
                >
                  <PasswordInput
                    autoComplete="off"
                    value={git.secret}
                    onChange={(e) => setGit({ ...git, secret: e.target.value })}
                  />
                </Field>
              </div>
            )}
          </div>
        </Panel>
      )}
      <Panel title={t('Owner and resources')}>
        <div className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Owner')}>
              <UserPicker value={owner} onChange={setOwner} />
            </Field>
            <Field
              label={t('Node')}
              hint={!nodeId ? t('Airlink picks the online node with the most free memory.') : undefined}
            >
              <Select
                value={nodeId}
                onChange={(e) => setNodeId(e.target.value)}
                options={[
                  { value: '', label: t('Automatic') },
                  ...o.nodes.map((n) => ({
                    value: n.id,
                    label: `${n.name}${n.online ? '' : ` (${t('offline')})`}`,
                  })),
                ]}
              />
            </Field>
          </div>
          <LimitFields value={limits} onChange={setLimits} advanced />
          <FeatureFields site value={features} onChange={setFeatures} />
        </div>
      </Panel>
    </Form>
  )
}
