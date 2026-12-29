import { unzipSync } from 'fflate'
import { z } from 'zod'
import { sha256 } from '../core/crypto.ts'
import { log } from '../core/log.ts'
import { getSecret } from '../core/settings.ts'
import { db } from '../db/index.ts'
import { ranks, rules as text, virustotalReport } from './scanner.ts'

interface Rule {
  id: string
  severity: string
  any?: string[]
  all?: string[]
  name?: string[]
  sha256?: string[]
  ext?: string[]
}
const low = (l?: string[]) => l?.map((x) => Buffer.from(x.toLowerCase()).toString('latin1'))
const rules = (JSON.parse(text) as Rule[]).map((r) => ({
  ...r,
  any: low(r.any),
  all: low(r.all),
  name: r.name?.map((n) => new RegExp(n.replace(/^\(\?i\)/, ''), 'i')),
}))
/** Unpacked data that is read at most, so that a small archive cannot stop the panel. */
const total = 32 << 20
const single = 8 << 20
const program = /\.(exe|scr|com|bat|cmd|ps1|vbs|vbe|js|jse|wsf|hta|msi|lnk|pif|reg)$/i
const media = /\.(png|ogg|json|txt|md|jpe?g|gif|webp)$/i

export const attachmentScan = z.object({
  at: z.string(),
  sha256: z.string(),
  /** Some content was too large, damaged or locked with a password. */
  partial: z.boolean(),
  findings: z.array(
    z.object({ rule: z.string(), severity: z.string(), match: z.string(), inner: z.string() }),
  ),
  /** Null when VirusTotal is not set up or did not answer. */
  virustotal: z
    .object({
      known: z.boolean(),
      malicious: z.number().optional(),
      suspicious: z.number().optional(),
      link: z.string().optional(),
    })
    .nullable(),
})
type Scan = z.infer<typeof attachmentScan>

export function check(file: string, data: Uint8Array) {
  const findings: Scan['findings'] = []
  let left = total
  let partial = false
  const add = (r: { id: string; severity: string }, match: string, inner: string) => {
    if (findings.length < 50 && !findings.some((f) => f.rule === r.id && f.inner === inner))
      findings.push({ rule: r.id, severity: r.severity, match: match.slice(0, 120), inner })
  }
  const look = (name: string, b: Uint8Array, inner: string, depth: number) => {
    const s = Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('latin1').toLowerCase()
    const ext = name.split('.').at(-1)!.toLowerCase()
    for (const r of rules) {
      const named = r.name?.find((n) => n.test(name))
      if (named) add(r, name.split('/').at(-1)!, inner)
      if ((!r.any && !r.all) || (r.ext && !r.ext.includes(ext))) continue
      const hit = r.any?.find((x) => s.includes(x))
      if ((!r.any || hit) && (r.all ?? []).every((x) => s.includes(x))) add(r, hit ?? r.all![0]!, inner)
    }
    if (program.test(name) || s.startsWith('mz') || s.startsWith('\x7felf'))
      add({ id: 'program', severity: 'medium' }, name.split('/').at(-1)!, inner)
    if (!s.startsWith('pk\x03\x04')) return
    if (depth >= 3) {
      partial = true
      return
    }
    try {
      const files = unzipSync(b, {
        filter: (f) => {
          if (f.name.endsWith('/') || media.test(f.name)) return false
          if (f.originalSize > single || f.originalSize > left) {
            partial = true
            return false
          }
          left -= f.originalSize
          return true
        },
      })
      for (const [n, d] of Object.entries(files)) look(n, d, inner ? `${inner}!${n}` : n, depth + 1)
    } catch {
      partial = true
    }
  }
  look(file, data, '', 0)
  // Archives that cannot be opened here are not called clean.
  if (/\.(rar|7z|gz|tgz|xz|zst|bz2|tar)$/i.test(file)) partial = true
  findings.sort((a, b) => ranks.indexOf(b.severity) - ranks.indexOf(a.severity))
  return { findings, partial }
}

export async function scanAttachment(id: string): Promise<Scan> {
  const f = await db
    .selectFrom('ticket_attachments')
    .select(['name', 'data'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow()
  const hash = sha256(f.data).toString('hex')
  const r = check(f.name, f.data)
  for (const x of rules)
    if (x.sha256?.includes(hash))
      r.findings.unshift({ rule: x.id, severity: x.severity, match: hash, inner: '' })
  const key = await getSecret('scanner.virustotalKey')
  // Only the checksum leaves the panel, never a file that somebody sent to support.
  const vt = !key
    ? null
    : await virustotalReport(key, hash).catch((err) => {
        log.warn({ err: (err as Error).message }, 'VirusTotal lookup failed')
        return null
      })
  const scan: Scan = {
    at: new Date().toISOString(),
    sha256: hash,
    ...r,
    virustotal: vt as Scan['virustotal'],
  }
  await db
    .updateTable('ticket_attachments')
    .set({ scan: JSON.stringify(scan) })
    .where('id', '=', id)
    .execute()
  return scan
}
