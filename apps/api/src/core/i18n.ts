import { readdirSync, readFileSync } from 'node:fs'

/** Text the server renders itself: mail and notifications. Everything else is translated in the browser. */
const dir = new URL(process.env.AIRLINK_BUNDLED ? './api-locales/' : '../../locales/', import.meta.url)
const catalogues: Record<string, Record<string, string>> = Object.fromEntries(
  readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => [f.slice(0, -5), JSON.parse(readFileSync(new URL(f, dir), 'utf8'))]),
)
export const locales = Object.keys(catalogues)
export function t(locale: string, key: string, params: Record<string, unknown> = {}): string {
  const text = catalogues[locale]?.[key] ?? catalogues.en![key] ?? key
  return text.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? ''))
}
