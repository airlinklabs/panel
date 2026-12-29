import { ImagePlus, Link2, Pencil, Trash2, Upload } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { api } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { clsx, Dialog, Field, Form, Input, Menu, toast, useAction } from '../ui/core.tsx'

const choose = () =>
  new Promise<File | undefined>((ok) => {
    const i = document.createElement('input')
    i.type = 'file'
    i.accept = 'image/*'
    i.onchange = () => ok(i.files?.[0])
    i.oncancel = () => ok(undefined)
    i.click()
  })
/** Scales in the browser, so any image works and only a small one is sent. */
async function shrink(f: File, [w, h]: [number, number], fit: 'cover' | 'contain', type: string) {
  const url = URL.createObjectURL(f)
  try {
    const i = new Image()
    i.src = url
    await i.decode()
    const [iw, ih] = [i.naturalWidth || w, i.naturalHeight || h]
    const c = document.createElement('canvas')
    const k = fit === 'cover' ? Math.max(w / iw, h / ih) : Math.min(w / iw, h / ih)
    c.width = fit === 'cover' ? w : Math.max(1, Math.round(iw * k))
    c.height = fit === 'cover' ? h : Math.max(1, Math.round(ih * k))
    const g = c.getContext('2d')!
    g.imageSmoothingQuality = 'high'
    g.drawImage(i, (c.width - iw * k) / 2, (c.height - ih * k) / 2, iw * k, ih * k)
    return c.toDataURL(type, 0.85)
  } finally {
    URL.revokeObjectURL(url)
  }
}
/**
 * The one way to choose a picture: click on it. The first click opens the file dialog, or a small menu
 * when there is more to choose. Images can also be dropped on it.
 */
export function ImagePick({
  label,
  value,
  onChange,
  size,
  fit = 'cover',
  type = 'image/webp',
  store = 'panel',
  link,
  canRemove = !!value,
  className,
  imageClass = 'object-cover',
  children,
  disabled,
}: {
  label: string
  value: string | null
  /** Gets an address, or the image itself with `store="none"`. An empty text removes it. */
  onChange: (v: string) => unknown
  size: [number, number]
  fit?: 'cover' | 'contain'
  type?: 'image/webp' | 'image/png'
  store?: 'panel' | 'none'
  /** Also allows the address of an image elsewhere. */
  link?: boolean
  canRemove?: boolean
  className?: string
  imageClass?: string
  /** Shown instead of the empty box, for example the default picture. */
  children?: ReactNode
  disabled?: boolean
}) {
  const [ask, setAsk] = useState(false)
  const [url, setUrl] = useState('')
  const take = useAction(async (f: File | undefined) => {
    if (!f) return
    const data = await shrink(f, size, fit, type).catch(() => null)
    if (!data) return void toast(t('This is not an image.'), { bad: true })
    await onChange(
      store === 'none' ? data : (await api.post('/account/pictures', { body: { image: data } })).url,
    )
  })
  const pick = async () => void take.run(await choose())
  const more = link || canRemove
  const box = (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled || take.busy}
      {...(more ? {} : { onClick: pick })}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void take.run(e.dataTransfer.files[0])
      }}
      className={clsx(
        'group relative block flex-none overflow-hidden rounded-lg border bg-raise',
        !value && !children && 'border-dashed border-ctl',
        take.busy && 'animate-pulse',
        className,
      )}
    >
      {value ? (
        <img src={value} alt="" className={clsx('size-full', imageClass)} />
      ) : (
        (children ?? <ImagePlus aria-hidden className="mx-auto size-5 text-dim" />)
      )}
      {!disabled && (value || children) && (
        <span className="absolute inset-0 grid place-items-center bg-black/55 text-white opacity-0 transition-opacity duration-100 group-hover:opacity-100 group-focus-visible:opacity-100 pointer-coarse:inset-auto pointer-coarse:end-1 pointer-coarse:bottom-1 pointer-coarse:rounded-md pointer-coarse:p-1 pointer-coarse:opacity-100">
          <Pencil className="size-4" />
        </span>
      )}
    </button>
  )
  return (
    <>
      {more && !disabled ? (
        <Menu
          label={label}
          trigger={box}
          items={[
            { label: t('Choose an image'), icon: <Upload />, onClick: () => void pick() },
            link && { label: t('Use a link'), icon: <Link2 />, onClick: () => setAsk(true) },
            canRemove && {
              label: t('Remove'),
              icon: <Trash2 />,
              danger: true,
              onClick: () => void onChange(''),
            },
          ]}
        />
      ) : (
        box
      )}
      {ask && (
        <Dialog open onClose={() => setAsk(false)} title={label}>
          {/* Its own form: this may be open inside another one. */}
          <div
            onSubmit={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            role="presentation"
          >
            <Form
              submit={t('Use it')}
              cancel={() => setAsk(false)}
              onSubmit={async () => {
                await onChange(url)
                setAsk(false)
              }}
            >
              <Field label={t('Address of the image')}>
                <Input
                  autoFocus
                  required
                  type="url"
                  maxLength={200}
                  placeholder="https://"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </Field>
            </Form>
          </div>
        </Dialog>
      )}
    </>
  )
}
