import { useSyncExternalStore } from 'react'
import { image } from '../lib/image.ts'
import { clsx } from '../ui/core.tsx'

let stamp = 0
const seen = new Set<() => void>()
/** Shows a new picture at once, everywhere. */
export function newPicture() {
  stamp = Date.now()
  for (const f of seen) f()
}
/** The picture of an account. Without one, the panel draws the first letters. */
export function Avatar({ id, className = 'size-8' }: { id: string; className?: string }) {
  const v = useSyncExternalStore(
    (f) => {
      seen.add(f)
      return () => seen.delete(f)
    },
    () => stamp,
  )
  return (
    <img
      src={image.url(`/avatars/${id}${v ? `?v=${v}` : ''}`)}
      alt=""
      loading="lazy"
      className={clsx('flex-none rounded-lg bg-raise object-cover', className)}
    />
  )
}
