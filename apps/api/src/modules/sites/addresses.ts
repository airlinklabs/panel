import { Resolver } from 'node:dns/promises'
import ipaddr from 'ipaddr.js'
import { config } from '../../core/config.ts'
import { randomToken, uuidv7 } from '../../core/crypto.ts'
import { conflict, invalid, isUnique, notFound } from '../../core/errors.ts'
import { log } from '../../core/log.ts'
import { type Db, db } from '../../db/index.ts'
import { type DnsRecord, forgetWeb, providers, recordType, reservedName, secretOf } from '../domains.ts'

const dns = new Resolver({ timeout: 1500, tries: 2 })
if (process.env.AIRLINK_DNS) dns.setServers(process.env.AIRLINK_DNS.split(','))
const ips = async (host: string) => {
  const h = host.replace(/^\[|\]$/g, '')
  if (ipaddr.isValid(h)) return [h]
  return (await Promise.all([dns.resolve4(h).catch(() => []), dns.resolve6(h).catch(() => [])])).flat()
}
/** Whether a name leads to this panel. A service in between, such as the proxy of Cloudflare, hides it. */
export async function pointsHere(host: string) {
  const [a, b] = await Promise.all([ips(host), panelIps()])
  return a.length > 0 && a.some((x) => b.includes(x))
}
let own: { at: number; ips: Promise<string[]> } | undefined
export const panelIps = () => {
  if (!own || own.at < Date.now() - 60_000) own = { at: Date.now(), ips: ips(config.url.hostname) }
  return own.ips
}
export const proofName = (host: string) => `_airlink.${host}`
const proven = async (host: string, token: string) =>
  (await dns.resolveTxt(proofName(host)).catch(() => [])).some((r) => r.join('') === token)

export const urlOf = (host: string) => `${config.secure ? 'https' : 'http'}://${host}/`

async function setMain(serverId: string, trx: Db = db) {
  const l = await trx
    .selectFrom('site_domains')
    .select(['id', 'main'])
    .where('server_id', '=', serverId)
    .where('verified_at', 'is not', null)
    .orderBy('created_at')
    .execute()
  if (l.length && !l.some((x) => x.main))
    await trx.updateTable('site_domains').set({ main: true }).where('id', '=', l[0]!.id).execute()
}
async function assertFree(host: string) {
  if (host === config.url.hostname) throw conflict('name_taken')
  const i = host.indexOf('.')
  const used = await db
    .selectFrom('subdomains as s')
    .innerJoin('dns_domains as d', 'd.id', 's.domain_id')
    .select('s.id')
    .where('s.name', '=', host.slice(0, i))
    .where('d.name', '=', host.slice(i + 1))
    .executeTakeFirst()
  const site = await db
    .selectFrom('site_domains')
    .select('id')
    .where('host', '=', host)
    .where('verified_at', 'is not', null)
    .executeTakeFirst()
  if (used || site) throw conflict('name_taken')
}
export const hostName = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/
export type NewAddress = { host: string } | { name: string; domainId: string }

/** Gives a website a name: below a connected domain, or one of its own. */
export async function addAddress(serverId: string, a: NewAddress, admin: boolean) {
  const id = uuidv7()
  const token = `airlink-${randomToken(18)}`
  const row = { id, server_id: serverId, token }
  const taken = (e: unknown): never => {
    throw isUnique(e) ? conflict('name_taken') : e
  }
  if ('host' in a) {
    await assertFree(a.host)
    const connected = await db.selectFrom('dns_domains').select('name').execute()
    // Names below a connected domain are handed out by the panel, so nobody can prove or take them this way.
    if (!admin && connected.some((d) => a.host === d.name || a.host.endsWith(`.${d.name}`)))
      throw conflict('name_reserved')
    await db
      .insertInto('site_domains')
      // Administrators decide themselves which names belong here.
      .values({ ...row, host: a.host, verified_at: admin ? new Date() : null })
      .execute()
      .catch(taken)
  } else {
    const d = await db
      .selectFrom('dns_domains')
      .selectAll()
      .where('id', '=', a.domainId)
      .where('enabled', '=', true)
      .executeTakeFirst()
    if (!d) throw notFound('domain')
    if (!a.name && !admin) throw invalid('name_required')
    if (!admin && reservedName(d.reserved, a.name)) throw conflict('name_reserved')
    const host = a.name ? `${a.name}.${d.name}` : d.name
    await assertFree(host)
    await db
      .insertInto('site_domains')
      .values({ ...row, host, domain_id: d.id, verified_at: new Date() })
      .execute()
      .catch(taken)
    try {
      const target = config.url.hostname
      if (d.provider !== 'manual' && target === 'localhost') throw conflict('no_public_address')
      const r: DnsRecord = { type: recordType(target), name: host, value: target }
      const made = await providers[d.provider]!.create(secretOf(d), d.zone_id, r)
      await db
        .updateTable('site_domains')
        .set({ records: JSON.stringify(made ? [made] : []) })
        .where('id', '=', id)
        .execute()
    } catch (e) {
      await db.deleteFrom('site_domains').where('id', '=', id).execute()
      throw e
    }
  }
  await setMain(serverId)
  forgetWeb()
  return id
}
export async function verifyAddress(d: { id: string; host: string; token: string; server_id: string }) {
  if (!(await proven(d.host, d.token))) throw conflict('domain_not_proven', { name: proofName(d.host) })
  await assertFree(d.host)
  await db
    .updateTable('site_domains')
    .set({ verified_at: new Date() })
    .where('id', '=', d.id)
    .execute()
    .catch((e) => {
      throw isUnique(e) ? conflict('name_taken') : e
    })
  await setMain(d.server_id)
  forgetWeb()
}
export async function dropAddress(a: {
  id: string
  server_id: string
  domain_id: string | null
  records: unknown
}) {
  const d =
    a.domain_id &&
    (await db.selectFrom('dns_domains').selectAll().where('id', '=', a.domain_id).executeTakeFirst())
  if (d)
    for (const r of a.records as string[])
      await providers[d.provider]!.remove(secretOf(d), d.zone_id, r).catch((err) => {
        log.error({ err, record: r }, 'DNS record left behind')
        throw err
      })
  await db.deleteFrom('site_domains').where('id', '=', a.id).execute()
  await setMain(a.server_id)
  forgetWeb()
}
