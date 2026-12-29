import type { FastifyInstance } from 'fastify'
import ipaddr from 'ipaddr.js'
import { sql } from 'kysely'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { conflict, forbidden, invalid, isUnique, notFound } from '../core/errors.ts'
import { router } from '../core/http.ts'
import { log } from '../core/log.ts'
import { type Actor, canAdmin } from '../core/policy.ts'
import { lockPorts } from '../core/tunnel.ts'
import { type Db, db } from '../db/index.ts'
import { moveNames } from './domains.ts'
import { requireNode } from './nodes.ts'
import { assertIdle, touchServer } from './servers.ts'
import { push } from './vm/core.ts'

type Node = Awaited<ReturnType<typeof requireNode>>
/** A port together with the server or the machine that has it. Ports in use need the right to manage those too. */
async function load(trx: Db, actor: Actor, n: Node, id: string) {
  await lockPorts(trx)
  const a = await trx
    .selectFrom('allocations as a')
    .leftJoin('servers as s', 's.id', 'a.server_id')
    .select(['a.id', 'a.ip', 'a.port', 'a.alias', 'a.is_primary', 's.id as server', 's.name as server_name'])
    .where('a.id', '=', id)
    .where('a.node_id', '=', n.id)
    .executeTakeFirst()
  if (!a) throw notFound('allocation')
  // Machines use a port at every address, so with a second entry of the same port this one is not needed.
  const more = await trx
    .selectFrom('allocations')
    .select('id')
    .where('node_id', '=', n.id)
    .where('port', '=', a.port)
    .where('id', '!=', id)
    .executeTakeFirst()
  const vm = more
    ? undefined
    : await trx
        .selectFrom('vm_forwards')
        .select('vm_id')
        .where('node_id', '=', n.id)
        .where('port', '=', a.port)
        .executeTakeFirst()
  const at = { nodeId: n.id, locationId: n.location_id }
  if (a.server) {
    if (!canAdmin(actor, 'admin.servers.manage', { ...at, serverId: a.server }))
      throw forbidden('admin.servers.manage')
    await assertIdle(a.server)
  }
  if (vm && !canAdmin(actor, 'admin.vms.manage', at)) throw forbidden('admin.vms.manage')
  return { ...a, ip: a.ip.split('/')[0]!, machine: vm?.vm_id ?? null }
}
/** Tells the node about it. Servers use a new port after a restart, machines at once. */
async function send(nodeId: string, a: { server: string | null; machine: string | null }) {
  if (a.server) await touchServer(a.server)
  if (a.machine)
    await push(nodeId).catch((err) =>
      log.warn({ err: (err as Error).message, node: nodeId }, 'could not send the ports of machines'),
    )
}

export default function nodePorts(app: FastifyInstance) {
  const route = router(app, '/admin/nodes', 'Nodes')
  route('PATCH /:nodeId/allocations/:allocationId', {
    summary: 'Change a port. Whoever uses it keeps it under the new number.',
    policy: { admin: 'admin.nodes.manage' },
    body: z.object({
      ip: z.string().optional(),
      port: z.number().int().min(1).max(65535).optional(),
      alias: z.string().trim().max(253).nullable().optional(),
    }),
    handler: async ({ actor, params, body: b }) => {
      const n = await requireNode(actor, (params as any).nodeId, 'admin.nodes.manage')
      if (b.ip !== undefined && !ipaddr.isValid(b.ip)) throw invalid('invalid_ip')
      const { old, now } = await db.transaction().execute(async (trx) => {
        const old = await load(trx, actor, n, (params as any).allocationId)
        const now = {
          ip: b.ip === undefined ? old.ip : ipaddr.parse(b.ip).toString(),
          port: b.port ?? old.port,
          alias: b.alias === undefined ? old.alias : b.alias || null,
        }
        if (now.port !== old.port) {
          const { rows } = await sql<{ used: boolean; shared: boolean }>`select
            exists (select 1 from vm_forwards where node_id = ${n.id}::uuid and port = ${now.port})
              or exists (select 1 from allocations where node_id = ${n.id}::uuid and port = ${now.port}) as used,
            shared_port_taken(${n.id}::uuid, ${now.port}) or shared_port_listed(${n.id}::uuid, ${now.port}) as shared`.execute(
            trx,
          )
          if (rows[0]!.used) throw conflict('port_listed', { port: String(now.port) })
          if (rows[0]!.shared) throw conflict('port_shared', { ports: String(now.port) })
        }
        await trx
          .updateTable('allocations')
          .set(now)
          .where('id', '=', old.id)
          .execute()
          .catch((e) => {
            throw isUnique(e) ? conflict('port_listed', { port: String(now.port) }) : e
          })
        if (old.machine && now.port !== old.port)
          await trx
            .updateTable('vm_forwards')
            .set({ port: now.port })
            .where('node_id', '=', n.id)
            .where('port', '=', old.port)
            .execute()
        // Rules for this port must keep protecting it.
        if (old.server && now.port !== old.port)
          await trx
            .updateTable('firewall_rules')
            .set({ port: now.port })
            .where('server_id', '=', old.server)
            .where('port', '=', old.port)
            .execute()
        return { old, now }
      })
      await audit(actor, {
        action: 'node.allocations.update',
        targetType: 'node',
        targetId: n.id,
        ...(old.server ? { serverId: old.server } : {}),
        changes: { from: `${old.ip}:${old.port}`, to: `${now.ip}:${now.port}`, alias: now.alias },
      })
      if (now.port !== old.port) await moveNames(old.id, now.port)
      if (now.port !== old.port || now.ip !== old.ip) await send(n.id, old)
      else if (old.server) await touchServer(old.server)
    },
  })
  route('DELETE /:nodeId/allocations/:allocationId', {
    summary: 'Delete a port, also when it is in use',
    policy: { admin: 'admin.nodes.manage' },
    handler: async ({ actor, params }) => {
      const n = await requireNode(actor, (params as any).nodeId, 'admin.nodes.manage')
      const old = await db.transaction().execute(async (trx) => {
        const old = await load(trx, actor, n, (params as any).allocationId)
        // Without its main port a server cannot be reached or started.
        if (old.server && old.is_primary) throw conflict('port_is_main', { name: old.server_name })
        const name = await trx
          .selectFrom('subdomains as s')
          .innerJoin('dns_domains as d', 'd.id', 's.domain_id')
          .select(sql<string>`s.name || '.' || d.name`.as('host'))
          .where('s.allocation_id', '=', old.id)
          .executeTakeFirst()
        if (name) throw conflict('port_has_name', { name: name.host })
        if (old.machine)
          await trx
            .deleteFrom('vm_forwards')
            .where('node_id', '=', n.id)
            .where('port', '=', old.port)
            .execute()
        await trx.deleteFrom('allocations').where('id', '=', old.id).execute()
        return old
      })
      await audit(actor, {
        action: 'node.allocations.remove',
        targetType: 'node',
        targetId: n.id,
        ...(old.server ? { serverId: old.server } : {}),
        changes: { ip: old.ip, port: old.port },
      })
      await send(n.id, old)
    },
  })
}
