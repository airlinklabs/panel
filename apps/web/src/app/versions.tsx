import { Undo2 } from 'lucide-react'
import { useState } from 'react'
import { api, freshen, type Item, type Result, refresh } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { Button, codeText, confirm, toast, useAction } from '../ui/core.tsx'
import { useLabel } from './assistant-words.ts'
import { useJob } from './jobs.tsx'

export type Version = Item<Result<'/servers/{serverId}/versions'>>
/** Puts a server back to how it was before something, after a question. */
export function UndoButton({
  server,
  version,
  children,
}: {
  server: string
  version: string
  children: string
}) {
  const [job, setJob] = useState<string | null>(null)
  useJob(job, (j) => {
    setJob(null)
    if (j.status === 'succeeded') toast(t('The server is back to how it was.'))
    else if (j.errorCode) toast(codeText(j.errorCode, {}), { bad: true })
    void refresh('/assistant/chats/{chatId}', '/servers/{serverId}/versions')
    freshen()
  })
  const undo = useAction(async () => {
    if (
      !(await confirm({
        title: t('Go back to how it was before?'),
        body: t(
          'Files and startup settings go back. That also takes away what came after it, including your own changes. Worlds, player data, databases, uploads and logs stay. A running server restarts. You can undo this too.',
        ),
        action: children,
      }))
    )
      return
    const r = await api.post('/servers/{serverId}/versions/{versionId}/restore', {
      path: { serverId: server, versionId: version },
    })
    setJob(r.jobId)
  })
  return (
    <Button
      size="sm"
      busy={undo.busy || !!job}
      icon={<Undo2 className="size-4" />}
      onClick={() => void undo.run()}
    >
      {children}
    </Button>
  )
}
/** The name of a version: what was done first after it was kept. */
export function useVersionName(v: Version) {
  const first = v.steps.find((x) => !x.failed) ?? v.steps[0]
  const what = useLabel(first ?? { tool: 'change' })
  const name = first ? what : t('Changes of the assistant')
  return v.kind === 'undo'
    ? t('Undone: {what}', { what: name })
    : v.kind === 'redo'
      ? t('Brought back: {what}', { what: name })
      : name
}
