import semver from 'semver'
import { z } from 'zod'
import { commit, config, version } from './config.ts'
import { verifyEd25519 } from './crypto.ts'
import { safeFetch } from './net.ts'

/** Published as `channels/<name>.json` with a signature next to it. */
export const channelFile = z.object({
  version: z.string().refine((v) => !!semver.valid(v)),
  publishedAt: z.iso.datetime(),
  notes: z.string().max(20_000).default(''),
  notesUrl: z.url().optional(),
  minimumFrom: z.string().optional(),
  protocol: z.object({ major: z.number() }).optional(),
})
export type Channel = z.output<typeof channelFile>
export async function latestRelease(channel: 'stable' | 'beta'): Promise<Channel | null> {
  if (!config.releaseKey) return null
  const url = `${config.releases}/channels/${channel}.json`
  const o = { maxBytes: 2_000_000, allowPrivate: !config.releases.startsWith('https://github.com/') }
  const [body, sig] = await Promise.all([safeFetch(url, o), safeFetch(`${url}.sig`, o)])
  // Nothing was released in this channel yet.
  if (body.status === 404) return null
  if (body.status !== 200 || sig.status !== 200)
    throw new Error(`HTTP ${body.status === 200 ? sig.status : body.status}`)
  if (!verifyEd25519(config.releaseKey, body.body, Buffer.from(sig.text().trim(), 'base64')))
    throw new Error('The signature of the release information is wrong.')
  return channelFile.parse(body.json())
}
/** The newest code, for a panel that was built from source. The updater decides itself what it builds. */
export async function latestCode(): Promise<(Channel & { commit: string }) | null> {
  const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases/.exec(config.releases)?.[1]
  if (!commit || !repo) return null
  const r = await safeFetch(`https://api.github.com/repos/${repo}/commits/main`, {
    maxBytes: 5_000_000,
    headers: { accept: 'application/vnd.github+json' },
  })
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`)
  const c = z
    .object({
      sha: z.string().regex(/^[0-9a-f]{40}$/),
      commit: z.object({ message: z.string(), committer: z.object({ date: z.iso.datetime() }) }),
    })
    .parse(r.json())
  return {
    commit: c.sha,
    version: c.sha.slice(0, 9),
    publishedAt: c.commit.committer.date,
    notes: c.commit.message.slice(0, 20_000),
    notesUrl: `https://github.com/${repo}/compare/${commit}...${c.sha.slice(0, 9)}`,
  }
}
export const isNewer = (v: string, than = version) => semver.gt(v, than)
