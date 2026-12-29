import { useEffect, useRef, useState } from 'react'
import { clsx, Skeleton } from '../ui/core.tsx'

/** Text from others. Scripts, forms and styles are removed. The parser is only loaded where it is used. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let on = true
    void Promise.all([import('marked'), import('dompurify')]).then(
      async ([{ marked }, { default: pure }]) => {
        const x = pure.sanitize(await marked.parse(text), {
          FORBID_TAGS: ['style', 'form', 'input', 'iframe'],
          FORBID_ATTR: ['style', 'class', 'id'],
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
  }, [text])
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
          }
        }}
      />
    </>
  )
}
