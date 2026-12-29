import { useEffect, useMemo, useRef, useState } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { dateTime } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import { useMode } from '../lib/prefs.ts'
import { Button } from './core.tsx'

export interface Series {
  label: string
  data: (number | null)[]
}
const css = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim()
/**
 * One measure over time on one axis. Shows the exact values under the pointer and as a table.
 * `at` are Unix seconds.
 */
export function Chart({
  at,
  series,
  format,
  height = 160,
  max,
  label,
  steps,
  span,
}: {
  /** Seconds the time axis covers, up to now. Without it the axis ends where the data ends. */
  span?: number
  steps?: 'bytes' | 'whole'
  at: number[]
  series: Series[]
  format: (n: number) => string
  height?: number
  max?: number
  label: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const plot = useRef<uPlot | null>(null)
  const mode = useMode()
  const [tip, setTip] = useState<{ x: number; i: number } | null>(null)
  const [table, setTable] = useState(false)
  const names = series.map((s) => s.label).join()
  const data = useMemo(() => [at, ...series.map((s) => s.data)] as uPlot.AlignedData, [at, series])
  useEffect(() => {
    const el = box.current
    if (!el || table) return
    const [line, dim] = [css('--line'), css('--dim')]
    const font = '12px Geist Variable, system-ui, sans-serif'
    const p = new uPlot(
      {
        width: Math.max(80, el.clientWidth),
        height,
        padding: [8, 26, 0, 0],
        legend: { show: false },
        cursor: { y: false, points: { size: 8 }, drag: { x: false, y: false } },
        scales: {
          ...(span
            ? { x: { range: () => [Date.now() / 1000 - span, Date.now() / 1000] as [number, number] } }
            : {}),
          y: { range: (_u, _lo, hi) => [0, max && max > hi ? max : Math.max(hi * 1.1, 1)] },
        },
        axes: [
          {
            stroke: dim,
            font,
            grid: { show: false },
            ticks: { show: false },
            size: 26,
            space: 90,
            incrs: [1, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 7200, 10_080, 43_200].map(
              (m) => m * 60,
            ),
            values: (_u, v) =>
              v.map((x) =>
                dateTime(
                  x * 1000,
                  v.at(-1)! - v[0]! > 90_000
                    ? { month: 'short', day: 'numeric' }
                    : { hour: '2-digit', minute: '2-digit' },
                ),
              ),
          },
          {
            stroke: dim,
            font,
            grid: { stroke: line, width: 1 },
            ticks: { show: false },
            size: 62,
            ...(steps
              ? {
                  incrs:
                    steps === 'bytes'
                      ? Array.from({ length: 44 }, (_, i) => 2 ** i)
                      : [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000],
                }
              : {}),
            space: 36,
            values: (_u, v) => v.map((x) => (x === null ? '' : format(x))),
          },
        ],
        series: [
          {},
          ...series.map((s, i) => ({
            label: s.label,
            stroke: css(`--series-${i + 1}`),
            width: 1.5,
            ...(series.length === 1 ? { fill: `${css(`--series-${i + 1}`)}1f` } : {}),
            points: { show: s.data.filter((x) => x !== null).length < 4, size: 5 },
            spanGaps: false,
          })),
        ],
        hooks: {
          setCursor: [
            (u) =>
              setTip(
                u.cursor.idx === null || u.cursor.idx === undefined || (u.cursor.left ?? -1) < 0
                  ? null
                  : { x: u.cursor.left! + u.bbox.left / devicePixelRatio, i: u.cursor.idx },
              ),
          ],
        },
      },
      data,
      el,
    )
    plot.current = p
    const ro = new ResizeObserver(() => p.setSize({ width: Math.max(80, el.clientWidth), height }))
    ro.observe(el)
    return () => {
      ro.disconnect()
      p.destroy()
      plot.current = null
      setTip(null)
    }
  }, [names, height, max, mode, table, span])
  useEffect(() => {
    plot.current?.setData(data)
  }, [data])
  const last = series.map((s) => s.data.findLast((x) => x !== null) ?? null)
  return (
    <figure className="group relative min-w-0">
      <figcaption className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="font-medium">{label}</span>
        {series.length === 1 && last[0] !== null && (
          <span className="text-sm text-dim">{format(last[0]!)}</span>
        )}
        {series.length > 1 &&
          series.map((s, i) => (
            <span key={s.label} className="flex items-center gap-1.5 text-sm text-dim">
              <i aria-hidden className="h-0.5 w-3 rounded" style={{ background: `var(--series-${i + 1})` }} />
              {s.label}
            </span>
          ))}
        <Button
          variant="ghost"
          size="sm"
          className="ms-auto text-dim opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
          onClick={() => setTable(!table)}
        >
          {table ? t('Chart') : t('Table')}
        </Button>
      </figcaption>
      {table ? (
        <div className="overflow-auto" style={{ height }}>
          <table className="table-list">
            <thead>
              <tr>
                <th>{t('Time')}</th>
                {series.map((s) => (
                  <th key={s.label}>{s.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {at
                .map((_x, i) => i)
                .reverse()
                .slice(0, 300)
                .map((i) => (
                  <tr key={i}>
                    <td>{dateTime(at[i]! * 1000)}</td>
                    {series.map((s) => (
                      <td key={s.label} data-label={s.label}>
                        {s.data[i] === null || s.data[i] === undefined ? '–' : format(s.data[i]!)}
                      </td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          ref={box}
          role="img"
          aria-label={`${label}: ${series.map((s, i) => `${s.label} ${last[i] === null ? '–' : format(last[i]!)}`).join(', ')}`}
          className="relative w-full"
          style={{ height }}
        >
          {tip && at[tip.i] !== undefined && (
            <div
              className="pointer-events-none absolute top-0 z-10 rounded-md border bg-raise px-2.5 py-1.5 text-sm whitespace-nowrap shadow-float"
              style={
                tip.x > (box.current?.clientWidth ?? 0) / 2
                  ? { right: (box.current?.clientWidth ?? 0) - tip.x + 10 }
                  : { left: tip.x + 10 }
              }
            >
              <p className="text-dim">{dateTime(at[tip.i]! * 1000)}</p>
              {series.map((s, i) => (
                <p key={s.label} className="flex items-center gap-1.5">
                  {series.length > 1 && (
                    <i
                      aria-hidden
                      className="h-0.5 w-3 rounded"
                      style={{ background: `var(--series-${i + 1})` }}
                    />
                  )}
                  {series.length > 1 && <span className="text-dim">{s.label}</span>}
                  <span className="font-medium">
                    {s.data[tip.i] === null || s.data[tip.i] === undefined ? '–' : format(s.data[tip.i]!)}
                  </span>
                </p>
              ))}
            </div>
          )}
        </div>
      )}
    </figure>
  )
}
/** A tiny line without axes for tiles. The number beside it carries the value. */
export function Spark({ data, max }: { data: number[]; max?: number }) {
  if (data.length < 2) return <div className="h-9" />
  const top = Math.max(max ?? 0, ...data, 1e-9)
  const d = data
    .map(
      (v, i) =>
        `${i ? 'L' : 'M'}${((i / (data.length - 1)) * 100).toFixed(2)} ${(34 - (v / top) * 32).toFixed(2)}`,
    )
    .join('')
  return (
    <svg aria-hidden viewBox="0 0 100 36" preserveAspectRatio="none" className="h-9 w-full overflow-visible">
      <path
        d={d}
        fill="none"
        stroke="var(--series-1)"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
    </svg>
  )
}
