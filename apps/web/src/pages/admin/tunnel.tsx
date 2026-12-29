import { useState } from 'react'
import { api, type Result, refresh, useApi } from '../../lib/api.ts'
import { codeText } from '../../lib/errors.ts'
import { bytes, duration } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { parseWg } from '../../lib/wg.ts'
import {
  Badge,
  Button,
  confirm,
  Definition,
  Dialog,
  Field,
  Form,
  Input,
  LinkButton,
  Note,
  Panel,
  Segmented,
  Select,
  Sensitive,
  Textarea,
  toast,
  useAction,
} from '../../ui/core.tsx'

type Data = Result<'/admin/nodes/{nodeId}/tunnel'>
type Peer = Data['clients'][number]['peer']
type Node = Pick<Result<'/admin/nodes/{nodeId}'>, 'id' | 'name' | 'status'>
/** WireGuard greets again every two minutes. After three it is gone. */
const alive = (p: Peer | undefined) => !!p && p.seconds !== null && p.seconds < 190

/** One line about the connection of a node, with the way to its settings. */
export function NodeConnection({ n }: { n: Node & { address: string | null } }) {
  const d = useApi(
    '/admin/nodes/{nodeId}/tunnel',
    { path: { nodeId: n.id } },
    { refetchInterval: 30_000 },
  ).data
  const x = d?.tunnel
  const on = alive(d?.state?.peer)
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
      <div className="min-w-0 flex-1 basis-56">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          {n.name}
          {x && <Badge tone={on ? 'ok' : 'bad'}>{on ? t('Connected') : t('Not connected')}</Badge>}
        </p>
        <p className="text-sm text-dim">
          {!d
            ? ''
            : !x
              ? [t('Own connection'), n.address].filter(Boolean).join(' · ')
              : x.kind === 'panel'
                ? t('Tunnel through the server of the panel')
                : x.gateway
                  ? t('Tunnel through the node {name}', { name: x.gateway.name })
                  : t('Tunnel through another server')}
        </p>
      </div>
      <LinkButton size="sm" to={`/admin/nodes/${n.id}/network`}>
        {x ? t('Change') : t('Use a tunnel')}
      </LinkButton>
    </li>
  )
}
/** How the servers and private machines of a node reach the internet. */
export function NodeTunnel({ n, manage }: { n: Node; manage: boolean }) {
  const p = { path: { nodeId: n.id } }
  const q = useApi('/admin/nodes/{nodeId}/tunnel', p, { refetchInterval: 10_000 })
  const [edit, setEdit] = useState(false)
  const act = useAction(async () => {
    await api.delete('/admin/nodes/{nodeId}/tunnel', p)
    await refresh('/admin')
  })
  const d = q.data
  if (!d) return null
  const x = d.tunnel
  const seen = (s: Peer) =>
    s?.seconds == null ? t('no contact yet') : t('last contact {time} ago', { time: duration(s.seconds) })
  return (
    <Panel
      title={t('Internet connection')}
      description={
        x
          ? t(
              'Servers and private machines of this node use another address. If the tunnel is down, they have no internet instead of using the connection of the node.',
            )
          : t('Servers and private machines use the connection of this node.')
      }
      actions={
        manage && (
          <>
            {x && (
              <Button
                variant="ghost"
                busy={act.busy}
                onClick={async () => {
                  if (
                    await confirm({
                      title: t('Use the connection of the node again?'),
                      body: t(
                        'Servers are then only reachable at the address of the node itself, and the internet sees that address.',
                      ),
                      action: t('Remove tunnel'),
                      danger: true,
                    })
                  )
                    void act.run()
                }}
              >
                {t('Remove tunnel')}
              </Button>
            )}
            <Button disabled={!d.supported || n.status !== 'online'} onClick={() => setEdit(true)}>
              {x ? t('Change') : t('Use a tunnel')}
            </Button>
          </>
        )
      }
    >
      <div className="grid gap-4">
        {!d.supported && <p className="text-sm text-dim">{t('Update the daemon of this node first.')}</p>}
        {d.state?.problem && (
          <Note kind="bad" title={t('The tunnel does not work')}>
            <span className="font-mono text-sm wrap-anywhere">{d.state.problem}</span>
          </Note>
        )}
        {x && (
          <Definition
            items={[
              [
                t('Goes through'),
                x.kind === 'panel' ? (
                  t('Server of the panel')
                ) : x.gateway ? (
                  t('Node {name}', { name: x.gateway.name })
                ) : (
                  <Sensitive key="e">{x.endpoint}</Sensitive>
                ),
              ],
              [
                t('Status'),
                d.state ? (
                  <span key="s" className="flex flex-wrap items-center gap-2">
                    <Badge tone={alive(d.state.peer) ? 'ok' : 'bad'}>
                      {alive(d.state.peer) ? t('Connected') : t('Not connected')}
                    </Badge>
                    <span className="text-dim">{seen(d.state.peer)}</span>
                  </span>
                ) : (
                  t('Unknown, the node does not answer.')
                ),
              ],
              !!d.state?.peer && [
                t('Traffic'),
                t('{rx} received, {tx} sent', { rx: bytes(d.state.peer.rx), tx: bytes(d.state.peer.tx) }),
              ],
              x.sftpPort !== null && [t('SFTP port there'), String(x.sftpPort)],
            ]}
          />
        )}
        {d.clients.length > 0 && (
          <div>
            <p className="mb-2 font-medium">{t('Nodes that use this connection')}</p>
            <ul className="grid gap-1.5">
              {d.clients.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2">
                  <Badge tone={alive(c.peer) ? 'ok' : 'bad'}>{c.name}</Badge>
                  <span className="text-sm text-dim">{seen(c.peer)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {d.refused.length > 0 && (
          <Note kind="warn">
            {t('Programs of this machine use these ports, so they are not passed on: {ports}', {
              ports: d.refused.join(', '),
            })}
          </Note>
        )}
      </div>
      {edit && <TunnelDialog n={n} d={d} onClose={() => setEdit(false)} />}
    </Panel>
  )
}

function TunnelDialog({ n, d, onClose }: { n: Node; d: Data; onClose: () => void }) {
  const usable = d.gateways.filter((g) => !g.reason)
  const [way, setWay] = useState<'panel' | 'gateway' | 'wireguard'>(
    d.tunnel?.kind ?? (!d.panel.reason ? 'panel' : d.gateways.length ? 'gateway' : 'wireguard'),
  )
  const [address, setAddress] = useState(d.panel.address)
  const [gate, setGate] = useState(
    d.tunnel?.gateway?.id ?? (usable.find((g) => g.panel) ?? usable[0])?.id ?? '',
  )
  const [text, setText] = useState('')
  const picked = d.gateways.find((g) => g.id === gate)
  return (
    <Dialog open onClose={onClose} title={t('Internet connection of {name}', { name: n.name })} wide>
      <Form
        submit={t('Save')}
        cancel={onClose}
        disabled={way === 'panel' ? !!d.panel.reason : way === 'gateway' && (!picked || !!picked.reason)}
        onSubmit={async () => {
          const w = parseWg(text)
          await api.put('/admin/nodes/{nodeId}/tunnel', {
            path: { nodeId: n.id },
            body:
              way === 'panel'
                ? { kind: 'panel', address }
                : way === 'gateway'
                  ? { kind: 'gateway', gatewayNodeId: gate }
                  : {
                      kind: 'wireguard',
                      privateKey: w.privateKey || undefined,
                      presharedKey: w.presharedKey,
                      addresses: w.addresses,
                      mtu: w.mtu,
                      peerPublicKey: w.peerPublicKey,
                      endpoint: w.endpoint,
                      keepalive: w.keepalive,
                    },
          })
          await refresh('/admin')
          toast(
            t('Saved. Servers that already run ask for names through the tunnel after their next restart.'),
          )
          onClose()
        }}
      >
        <Segmented
          label={t('Goes through')}
          value={way}
          onChange={setWay}
          options={[
            { value: 'panel', label: t('Server of the panel') },
            { value: 'gateway', label: t('Another node') },
            { value: 'wireguard', label: t('A WireGuard server') },
          ]}
        />
        {way === 'panel' ? (
          <>
            <Field
              label={t('Public address of the server of the panel')}
              name="address"
              hint={t(
                'Has to lead straight to that server, not to a service such as Cloudflare. Its UDP port {port} has to be reachable.',
                { port: d.panel.port },
              )}
            >
              <Input
                required
                className="font-mono text-sm"
                value={address}
                onChange={(e) => setAddress(e.target.value.trim())}
              />
            </Field>
            {d.panel.reason ? (
              <Note kind="warn">{codeText(d.panel.reason)}</Note>
            ) : (
              <p className="text-sm text-dim">
                {t(
                  'No daemon is needed there, everything is set up for you. Servers, machines, SFTP, websites and browsers then use only this address, never the one of the node.',
                )}
              </p>
            )}
          </>
        ) : way === 'gateway' ? (
          d.gateways.length ? (
            <>
              <Field
                label={t('Node with a public address')}
                hint={t(
                  'Both ends are set up for you. Ports of servers, machines and SFTP open at the address of that node. Its UDP port 51819 has to be reachable.',
                )}
              >
                <Select value={gate} onChange={(e) => setGate(e.target.value)}>
                  {d.gateways.map((g) => (
                    <option key={g.id} value={g.id} disabled={!!g.reason}>
                      {g.panel ? t('{name} (server of the panel)', { name: g.name }) : g.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {picked?.reason && <Note kind="warn">{codeText(picked.reason)}</Note>}
            </>
          ) : (
            <Note>{t('There is no other node.')}</Note>
          )
        ) : (
          <>
            <Field
              label={t('Settings')}
              hint={t('The content of the .conf file that you got for this end.')}
              name="text"
            >
              <Textarea
                required
                rows={10}
                spellCheck={false}
                className="font-mono text-sm"
                placeholder={
                  '[Interface]\nPrivateKey = …\nAddress = 10.0.0.2/32\n\n[Peer]\nPublicKey = …\nEndpoint = 203.0.113.5:51820\nAllowedIPs = 0.0.0.0/0'
                }
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </Field>
            <p className="text-sm text-dim">
              {t(
                'Servers go out with the address of that server. If they should be reachable there, it has to pass the ports on to this node.',
              )}
            </p>
          </>
        )}
      </Form>
    </Dialog>
  )
}
