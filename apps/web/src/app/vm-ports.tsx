import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import {
  Button,
  Dialog,
  EmptyState,
  Field,
  Form,
  IconButton,
  Panel,
  Select,
  toast,
  useAction,
} from '../ui/core.tsx'
import { NumberInput } from './inputs.tsx'
import { isPrivate, type VmDetail } from './vm.tsx'

/** Ports of the shared IPv4 that lead to this machine. Administrators can also choose the number. */
export function OpenPorts({ v, admin }: { v: VmDetail; admin?: boolean }) {
  const path = { vmId: v.id }
  const [port, setPort] = useState<{ protocol: 'tcp' | 'udp'; target: number; port: number } | null>(null)
  const close = useAction((forwardId: string) =>
    api.delete('/vms/{vmId}/forwards/{forwardId}', { path: { ...path, forwardId } }),
  )
  if (!v.networks.some((n) => n.nat)) return null
  const at = v.sharedIpv4 ?? v.nodeAddress ?? ''
  const host = admin || !isPrivate(at) ? at : ''
  return (
    <>
      <Panel
        title={t('Open ports')}
        description={t('A port on the shared IPv4 that leads to this machine.')}
        actions={
          <Button size="sm" onClick={() => setPort({ protocol: 'tcp', target: 80, port: 0 })}>
            {t('Open port')}
          </Button>
        }
        flush
      >
        {v.forwards.length ? (
          <ul className="rows">
            {v.forwards.map((f) => (
              <li key={f.id} className="flex items-center gap-3 px-5 py-2.5">
                <span className="min-w-0 flex-1 font-mono text-sm">
                  {`${host}:${f.port} → ${f.target} (${f.protocol.toUpperCase()})`}
                </span>
                <IconButton
                  label={t('Close port {port}', { port: String(f.port) })}
                  icon={<Trash2 className="size-4" />}
                  disabled={close.busy}
                  onClick={() => void close.run(f.id)}
                />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title={t('No open ports')} />
        )}
      </Panel>
      <Dialog open={!!port} onClose={() => setPort(null)} title={t('Open port')}>
        {port && (
          <Form
            submit={t('Open port')}
            cancel={() => setPort(null)}
            onSubmit={async () => {
              const r = await api.post('/vms/{vmId}/forwards', {
                path,
                body: {
                  protocol: port.protocol,
                  target: port.target,
                  ...(port.port ? { port: port.port } : {}),
                },
              })
              setPort(null)
              toast(t('Port {port} is open.', { port: String(r.port) }))
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('Port of the machine')} name="target">
                <NumberInput
                  required
                  min={1}
                  max={65535}
                  value={port.target || null}
                  onChange={(target) => setPort({ ...port, target })}
                />
              </Field>
              <Field label={t('Protocol')}>
                <Select
                  value={port.protocol}
                  onChange={(e) => setPort({ ...port, protocol: e.target.value as 'tcp' })}
                  options={[
                    { value: 'tcp', label: 'TCP' },
                    { value: 'udp', label: 'UDP' },
                  ]}
                />
              </Field>
              {admin && (
                <Field
                  label={t('Port of the node')}
                  name="port"
                  optional
                  hint={t('Empty: a free one is chosen.')}
                >
                  <NumberInput
                    min={1}
                    max={65535}
                    value={port.port || null}
                    onChange={(p) => setPort({ ...port, port: p })}
                  />
                </Field>
              )}
            </div>
          </Form>
        )}
      </Dialog>
    </>
  )
}
