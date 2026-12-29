import semver from 'semver'
import { z } from 'zod'
import { commit, config, daemonVersion, version } from './config.ts'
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
/** Repository of the panel on GitHub, or null when releases come from somewhere else. */
const repository = () => /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases/.exec(config.releases)?.[1]
async function github(path: string, accept = 'application/vnd.github+json') {
  const r = await safeFetch(`https://api.github.com/repos/${path}`, {
    maxBytes: 5_000_000,
    headers: { accept },
  })
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`)
  return r
}
const head = z.object({
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  commit: z.object({ message: z.string(), committer: z.object({ date: z.iso.datetime() }) }),
})
/** The newest code, for a panel that was built from source. The updater decides itself what it builds. */
export async function latestCode(): Promise<(Channel & { commit: string }) | null> {
  const repo = repository()
  if (!commit || !repo) return null
  const c = head.parse((await github(`${repo}/commits/main`)).json())
  return {
    commit: c.sha,
    version: c.sha.slice(0, 9),
    publishedAt: c.commit.committer.date,
    notes: c.commit.message.slice(0, 20_000),
    notesUrl: `https://github.com/${repo}/compare/${commit}...${c.sha.slice(0, 9)}`,
  }
}
/** Names a version of the code like `source_version` in deploy/install.sh. The updater refuses any other name. */
export function codeVersion(changelog: string, count: number, sha: string) {
  let base = /^## \[(\d[^\]]*)\]/m.exec(changelog)?.[1]
  if (!base || !semver.valid(base)) throw new Error('The code does not say which version it is.')
  // After a finished release the count goes on towards the next one.
  if (!base.includes('-')) base = `${semver.inc(base, 'patch')}-dev`
  return `${base}.${count}.g${sha.slice(0, 9)}`
}
/**
 * The newest version of the daemon, for a panel that was built from source. The daemon has a repository of its own,
 * so it can change while the panel stays the same.
 */
export async function latestDaemonCode(): Promise<string | null> {
  const repo = repository()?.replace(/\/[^/]+$/, '/daemon')
  const own = /\.(\d+)\.g([0-9a-f]{9})$/.exec(daemonVersion)
  if (!commit || !repo || !own) return null
  const { sha } = head.parse((await github(`${repo}/commits/main`)).json())
  if (sha.startsWith(own[2]!)) return daemonVersion
  // The second page leaves out the changed files, which can be large.
  const c = z
    .object({ status: z.string(), ahead_by: z.number().int() })
    .parse((await github(`${repo}/compare/${own[2]}...${sha}?per_page=1&page=2`)).json())
  if (c.status !== 'ahead') return null
  const log = await github(`${repo}/contents/CHANGELOG.md?ref=${sha}`, 'application/vnd.github.raw+json')
  return codeVersion(log.text(), Number(own[1]) + c.ahead_by, sha)
}
export const isNewer = (v: string, than = version) => semver.gt(v, than)
