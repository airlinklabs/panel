import { LocateFixed, Minus, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useApi } from '../../lib/api.ts'
import { t } from '../../lib/i18n.ts'
import { image } from '../../lib/image.ts'
import { EmptyState, IconButton, Load, Segmented, Select } from '../../ui/core.tsx'
import { at, useServer } from './context.tsx'

const names = () => ({ overworld: t('Overworld'), the_nether: t('Nether'), the_end: t('End') })
/** The generated land from above. One tile is a region file of 512×512 blocks and loads when it comes into view. */
export function WorldMap({ world: first }: { world?: string }) {
  const s = useServer()
  const [world, setWorld] = useState(first ?? '')
  const [dim, setDim] = useState('')
  const [spot, setSpot] = useState<{ x: number; z: number } | null>(null)
  const worlds = useApi('/servers/{serverId}/minecraft/worlds', at(s), { staleTime: 60_000 })
  const q = useApi(
    '/servers/{serverId}/minecraft/map',
    { ...at(s), query: world ? { world } : {} },
    { refetchInterval: 60_000 },
  )
  const people = useApi(
    '/servers/{serverId}/minecraft/map/players',
    s.status === 'running' && s.can('server.players.read') ? at(s) : null,
    { refetchInterval: 5000 },
  )
  const d = q.data
  const dims = d?.dimensions.filter((x) => x.regions.length) ?? []
  const now = dims.find((x) => x.id === dim) ?? dims[0]
  const canvas = useRef<HTMLCanvasElement>(null)
  const view = useRef({ x: 0, z: 0, k: 1 })
  const tiles = useRef(new Map<string, HTMLImageElement>())
  const last = useRef(new Map<string, HTMLImageElement>())
  const drawRef = useRef(() => {})
  const others = (people.data ?? []).filter((p) => p.dimension === now?.id)

  const centre = () => {
    if (!d || !now) return
    const nether = now.id === 'the_nether' ? 8 : 1
    view.current = { x: d.spawn.x / nether, z: d.spawn.z / nether, k: 1 }
    drawRef.current()
  }
  useEffect(centre, [d?.world, now?.id])
  drawRef.current = () => {
    const c = canvas.current
    const g = c?.getContext('2d')
    if (!c || !g || !d || !now) return
    const ratio = devicePixelRatio
    const [w, h] = [c.clientWidth, c.clientHeight]
    if (c.width !== Math.round(w * ratio) || c.height !== Math.round(h * ratio)) {
      c.width = Math.round(w * ratio)
      c.height = Math.round(h * ratio)
    }
    const { x, z, k } = view.current
    g.setTransform(ratio, 0, 0, ratio, 0, 0)
    g.clearRect(0, 0, w, h)
    g.imageSmoothingEnabled = k < 1
    const sx = (bx: number) => (bx - x) * k + w / 2
    const sz = (bz: number) => (bz - z) * k + h / 2
    for (const r of now.regions) {
      const [a, b, n] = [sx(r.x * 512), sz(r.z * 512), 512 * k]
      if (a > w || b > h || a + n < 0 || b + n < 0) continue
      const src = image.url(
        `/servers/${s.id}/minecraft/map/tile?${new URLSearchParams({ world: d.world, dimension: now.id, x: String(r.x), z: String(r.z), v: String(r.v) })}`,
      )
      let i = tiles.current.get(src)
      if (!i) {
        i = new Image()
        i.onload = () => drawRef.current()
        i.src = src
        tiles.current.set(src, i)
      }
      const spotKey = `${d.world} ${now.id} ${r.x} ${r.z}`
      if (i.complete && i.naturalWidth) last.current.set(spotKey, i)
      // While a newer picture loads, the old one stays.
      const show = last.current.get(spotKey)
      if (show) g.drawImage(show, a, b, n + 0.5, n + 0.5)
      else {
        g.fillStyle = '#8882'
        g.fillRect(a, b, n, n)
      }
    }
    if (now.id !== 'the_nether') {
      g.strokeStyle = '#fff'
      g.lineWidth = 2
      g.beginPath()
      g.arc(sx(d.spawn.x), sz(d.spawn.z), 6, 0, 7)
      g.stroke()
    }
    g.font = '600 13px system-ui'
    g.textAlign = 'center'
    for (const p of others) {
      const src = image.url(`/minecraft/heads/${p.uuid}?${new URLSearchParams({ name: p.name })}`)
      let i = tiles.current.get(src)
      if (!i) {
        i = new Image()
        i.onload = () => drawRef.current()
        i.src = src
        tiles.current.set(src, i)
      }
      const [a, b] = [sx(p.x), sz(p.z)]
      g.imageSmoothingEnabled = false
      g.fillStyle = '#fff'
      g.fillRect(a - 13, b - 13, 26, 26)
      if (i.complete && i.naturalWidth) g.drawImage(i, a - 11, b - 11, 22, 22)
      g.lineWidth = 3
      g.strokeStyle = '#000'
      g.strokeText(p.name, a, b + 29)
      g.fillText(p.name, a, b + 29)
    }
  }
  useEffect(() => drawRef.current())
  const zoom = (f: number, px?: number, py?: number) => {
    const c = canvas.current!
    const v = view.current
    const k = Math.min(16, Math.max(0.06, v.k * f))
    const dx = (px ?? c.clientWidth / 2) - c.clientWidth / 2
    const dz = (py ?? c.clientHeight / 2) - c.clientHeight / 2
    // The place under the pointer stays where it is.
    view.current = { x: v.x + dx / v.k - dx / k, z: v.z + dz / v.k - dz / k, k }
    drawRef.current()
  }
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const down = new Map<number, { x: number; y: number }>()
    const place = (e: PointerEvent | WheelEvent) => {
      const r = c.getBoundingClientRect()
      return { x: e.clientX - r.left, y: e.clientY - r.top }
    }
    const start = (e: PointerEvent) => {
      c.setPointerCapture(e.pointerId)
      down.set(e.pointerId, place(e))
    }
    const move = (e: PointerEvent) => {
      const p = place(e)
      const v = view.current
      const old = down.get(e.pointerId)
      if (old && down.size === 1) {
        view.current = { ...v, x: v.x - (p.x - old.x) / v.k, z: v.z - (p.y - old.y) / v.k }
        drawRef.current()
      } else if (old && down.size === 2) {
        const o = [...down].find(([id]) => id !== e.pointerId)![1]
        zoom(
          Math.hypot(p.x - o.x, p.y - o.y) / Math.max(1, Math.hypot(old.x - o.x, old.y - o.y)),
          (p.x + o.x) / 2,
          (p.y + o.y) / 2,
        )
      }
      if (old) down.set(e.pointerId, p)
      setSpot({
        x: Math.floor(view.current.x + (p.x - c.clientWidth / 2) / view.current.k),
        z: Math.floor(view.current.z + (p.y - c.clientHeight / 2) / view.current.k),
      })
    }
    const end = (e: PointerEvent) => void down.delete(e.pointerId)
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const p = place(e)
      zoom(2 ** (-e.deltaY / 300), p.x, p.y)
    }
    const o = new ResizeObserver(() => drawRef.current())
    o.observe(c)
    c.addEventListener('pointerdown', start)
    c.addEventListener('pointermove', move)
    c.addEventListener('pointerup', end)
    c.addEventListener('pointercancel', end)
    c.addEventListener('wheel', wheel, { passive: false })
    return () => {
      o.disconnect()
      c.removeEventListener('pointerdown', start)
      c.removeEventListener('pointermove', move)
      c.removeEventListener('pointerup', end)
      c.removeEventListener('pointercancel', end)
      c.removeEventListener('wheel', wheel)
    }
  }, [!!now])
  const list = ((worlds.data ?? []) as any[]).filter((w) => !w.partOf && !w.damaged)
  return (
    <Load
      q={q}
      empty={
        d &&
        !dims.length && (
          <div className="panel">
            <EmptyState
              title={t('Nothing to show yet')}
              hint={t('The map fills while players discover the world.')}
            />
          </div>
        )
      }
    >
      {now && (
        <div className="relative h-[calc(100dvh-230px)] min-h-96 overflow-hidden rounded-lg border bg-term">
          <canvas
            ref={canvas}
            aria-label={t('Map')}
            className="size-full cursor-grab touch-none active:cursor-grabbing"
          />
          <div className="absolute start-3 top-3 flex flex-wrap gap-2">
            {list.length > 1 && (
              <Select
                aria-label={t('World')}
                className="w-44"
                value={d?.world ?? ''}
                onChange={(e) => {
                  setWorld(e.target.value)
                  setDim('')
                }}
                options={list.map((w) => ({ value: w.name, label: w.name }))}
              />
            )}
            {dims.length > 1 && (
              <Segmented
                label={t('Dimension')}
                value={now.id}
                onChange={setDim}
                options={dims.map((x) => ({ value: x.id, label: names()[x.id as 'overworld'] }))}
              />
            )}
          </div>
          <div className="absolute end-3 bottom-3 grid rounded-lg border bg-panel p-1 shadow-float">
            <IconButton label={t('Closer')} icon={<Plus className="size-4" />} onClick={() => zoom(1.6)} />
            <IconButton
              label={t('Further')}
              icon={<Minus className="size-4" />}
              onClick={() => zoom(1 / 1.6)}
            />
            <IconButton
              label={t('Back to the spawn')}
              icon={<LocateFixed className="size-4" />}
              onClick={centre}
            />
          </div>
          {spot && (
            <p className="absolute start-3 bottom-3 rounded-md bg-panel px-2.5 py-1 font-mono text-sm shadow-float">
              X {spot.x} · Z {spot.z}
            </p>
          )}
        </div>
      )}
    </Load>
  )
}
