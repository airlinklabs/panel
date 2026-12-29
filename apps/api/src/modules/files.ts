import type { ServerPermission } from '@airlink/schemas'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { audit } from '../core/audit.ts'
import { invalid } from '../core/errors.ts'
import { router } from '../core/http.ts'
import { defineJob, enqueue } from '../core/jobs.ts'
import { assertIdle } from './servers.ts'

const path = z.string().max(4096)
const paths = z.array(path.min(1)).min(1).max(10_000)
const kinds = {
  archive: {
    perm: 'server.files.write',
    summary: 'Create an archive',
    body: z.object({
      root: path.default(''),
      paths,
      target: path.min(1),
      format: z.enum(['tar.gz', 'tar.zst', 'zip', 'tar']).default('tar.gz'),
    }),
  },
  extract: {
    perm: 'server.files.write',
    summary: 'Extract an archive',
    body: z.object({ path: path.min(1), target: path.default('') }),
  },
  copy: {
    perm: 'server.files.write',
    summary: 'Copy files or folders',
    body: z.object({ root: path.default(''), paths, target: path.default('') }),
  },
  fetch: {
    perm: 'server.files.write',
    summary: 'Download a file from the internet to the server',
    body: z.object({
      url: z.url({ protocol: /^https?$/ }).max(4096),
      target: path.default(''),
      checksum: z.string().max(140).default(''),
      extract: z.boolean().default(false),
    }),
  },
  deleteFiles: {
    perm: 'server.files.delete',
    summary: 'Delete files or folders in the background',
    body: z.object({ root: path.default(''), paths, permanent: z.boolean().default(false) }),
  },
} as const satisfies Record<string, { perm: ServerPermission; summary: string; body: z.ZodType }>

export default function files(app: FastifyInstance) {
  const route = router(app, '/servers/:serverId/files', 'Files')
  for (const [kind, k] of Object.entries(kinds)) {
    const name = kind === 'deleteFiles' ? 'delete' : kind
    defineJob(`files.${name}`, {
      where: 'node',
      build: async (job) => ({ case: kind, value: job.input }) as any,
    })
    route(`POST /jobs/${name}`, {
      summary: k.summary,
      policy: { server: k.perm },
      status: 202,
      body: k.body as z.ZodType,
      response: z.object({ jobId: z.string() }),
      handler: async ({ actor, access, body }) => {
        const b = body as any
        const s = access.server
        await assertIdle(s.id)
        if (kind === 'fetch' && b.checksum && !/^(sha1|sha256|sha512|md5):[0-9a-f]+$/i.test(b.checksum))
          throw invalid('invalid_checksum')
        const label = b.url ?? b.path ?? (b.paths.length === 1 ? b.paths[0] : `${b.paths.length}`)
        const jobId = await enqueue({
          type: `files.${name}`,
          actorId: actor.userId,
          serverId: s.id,
          nodeId: s.node_id,
          input: { ...b, label },
        })
        await audit(actor, {
          action: `server.files.${name}`,
          targetType: 'server',
          targetId: s.id,
          serverId: s.id,
          changes: { ...b, paths: b.paths?.slice(0, 50) },
        })
        return { jobId }
      },
    })
  }
}
