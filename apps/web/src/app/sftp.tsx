import { useState } from 'react'
import { api } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { useServer } from '../pages/server/context.tsx'
import {
  Button,
  Code,
  CopyButton,
  confirm,
  Definition,
  LinkButton,
  Sensitive,
  useAction,
} from '../ui/core.tsx'

/** SFTP never takes the password of the account. Each person gets their own password per server, or uses an SSH key. */
export function SftpInfo({ open }: { open?: boolean }) {
  const s = useServer()
  const [password, setPassword] = useState('')
  const make = useAction(async () => {
    if (
      await confirm({
        title: t('Create an SFTP password?'),
        body: t('An older one for this server stops working.'),
        action: t('Create'),
      })
    )
      setPassword(
        (await api.post('/servers/{serverId}/sftp/password', { path: { serverId: s.id } })).password,
      )
  })
  const f = s.sftp
  if (!f) return null
  return (
    <div className="grid gap-4">
      <Definition
        items={[
          [
            t('Host'),
            <Sensitive key="h" copyable>
              {f.host}
            </Sensitive>,
          ],
          [t('Port'), String(f.port)],
          [
            t('Username'),
            <span key="u" className="flex items-center gap-1">
              {f.username}
              <CopyButton text={f.username} />
            </span>,
          ],
        ]}
      />
      {password && (
        <div>
          <p className="mb-2">{t('Your SFTP password. It is shown only once.')}</p>
          <Code>{password}</Code>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button busy={make.busy} onClick={() => make.run()}>
          {t('New password')}
        </Button>
        <LinkButton to="/account/ssh">{t('SSH keys')}</LinkButton>
        {open && (
          <LinkButton href={`sftp://${encodeURIComponent(f.username)}@${f.host}:${f.port}/`}>
            {t('Open in my SFTP program')}
          </LinkButton>
        )}
      </div>
    </div>
  )
}
