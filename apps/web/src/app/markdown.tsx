import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { clsx, Skeleton } from '../ui/core.tsx'
import { assistant } from './ask.tsx'

/** What a model may write. Without images and media: loading one would tell a stranger what is in the address. */
const chatTags =
  'a b blockquote br code del em h1 h2 h3 h4 h5 h6 hr i li ol p pre s strong table tbody td th thead tr ul'.split(
    ' ',
  )
/** Text from others. Scripts, forms and styles are removed. The parser is only loaded where it is used. */
export function Markdown({ text, className, chat }: { text: string; className?: string; chat?: boolean }) {
  const go = useNavigate()
  const box = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let on = true
    void Promise.all([import('marked'), import('dompurify')]).then(
      async ([{ marked }, { default: pure }]) => {
        const x = pure.sanitize(await marked.parse(text), {
          FORBID_TAGS: ['style', 'form', 'input', 'iframe'],
          FORBID_ATTR: ['style', 'class', 'id'],
          ...(chat ? { ALLOWED_TAGS: chatTags, ALLOWED_ATTR: ['href', 'start'] } : {}),
          RETURN_TRUSTED_TYPE: true,
        })
        if (on && box.current) {
          box.current.innerHTML = x as unknown as string
          setReady(true)
        }
      },
    )
    return () => {
      on = false
    }
  }, [text, chat])
  return (
    <>
      {!ready && <Skeleton />}
      <div
        ref={box}
        className={clsx('prose', className)}
        onClick={(e) => {
          const a = (e.target as HTMLElement).closest('a')
          if (a?.href && a.origin !== location.origin) {
            e.preventDefault()
            window.open(a.href, '_blank', 'noopener,noreferrer')
          } else if (chat && a?.href && !a.pathname.startsWith('/api/') && !e.ctrlKey && !e.metaKey) {
            e.preventDefault()
            void go({ to: `${a.pathname}${a.search}${a.hash}` })
            // On a phone the chat covers the page.
            if (!matchMedia('(min-width: 48rem)').matches) assistant.set({ open: false })
          }
        }}
      />
    </>
  )
}
