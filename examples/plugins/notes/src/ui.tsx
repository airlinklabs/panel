import {
  Button,
  EmptyState,
  formatBytes,
  formatDate,
  Panel,
  Textarea,
  useMessages,
  usePluginApi,
} from '@airlink/plugin-sdk/ui'
import { useEffect, useState } from 'react'

const messages = {
  en: {
    tab: 'Notes',
    add: 'Add note',
    empty: 'No notes yet',
    placeholder: 'Write something your team should know',
    remove: 'Delete note',
    largest: 'Largest folder',
  },
  de: {
    tab: 'Notizen',
    add: 'Notiz hinzufügen',
    empty: 'Noch keine Notizen',
    placeholder: 'Schreibe etwas, das dein Team wissen soll',
    remove: 'Notiz löschen',
    largest: 'Größter Ordner',
  },
}
interface Note {
  id: string
  author: string
  text: string
  created_at: string
}

function Notes({ server }: { server: { id: string } }) {
  const t = useMessages(messages)
  const api = usePluginApi('dev.airlink.notes')
  const [notes, setNotes] = useState<Note[] | null>(null)
  const [text, setText] = useState('')
  const load = () => api<Note[]>('GET', `/servers/${server.id}/notes`).then(setNotes)
  useEffect(() => {
    void load()
  }, [server.id])
  return (
    <Panel>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          await api('POST', `/servers/${server.id}/notes`, { text })
          setText('')
          await load()
        }}
        style={{ display: 'grid', gap: 8, marginBottom: 16 }}
      >
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t.placeholder}
          aria-label={t.placeholder}
          maxLength={5000}
          required
        />
        <div>
          <Button type="submit" variant="primary">
            {t.add}
          </Button>
        </div>
      </form>
      {notes?.length === 0 && <EmptyState title={t.empty} />}
      <ul style={{ display: 'grid', gap: 12 }}>
        {notes?.map((n) => (
          <li key={n.id} style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
            <p style={{ whiteSpace: 'pre-wrap' }}>{n.text}</p>
            <small style={{ color: 'var(--dim)' }}>
              {n.author}, {formatDate(n.created_at)}{' '}
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  await api('DELETE', `/servers/${server.id}/notes/${n.id}`)
                  await load()
                }}
              >
                {t.remove}
              </Button>
            </small>
          </li>
        ))}
      </ul>
    </Panel>
  )
}
function Largest({ server }: { server: { id: string } }) {
  const t = useMessages(messages)
  const api = usePluginApi('dev.airlink.notes')
  const [top, setTop] = useState<{ name: string; bytes: number } | null>(null)
  useEffect(() => {
    api<{ largest: { name: string; bytes: number } | null }>('GET', `/servers/${server.id}/usage`)
      .then((r) => setTop(r.largest))
      .catch(() => {})
  }, [server.id])
  return (
    top && (
      <p style={{ color: 'var(--dim)' }}>
        {t.largest}: <strong style={{ color: 'var(--ink)' }}>{top.name}</strong> {formatBytes(top.bytes)}
      </p>
    )
  )
}
export default {
  slots: {
    'server.tab': { label: { en: messages.en.tab, de: messages.de.tab }, component: Notes },
    'server.overview': { component: Largest },
  },
}
