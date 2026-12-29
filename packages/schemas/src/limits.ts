import { z } from 'zod'
import { allServerPermissions } from './permissions.ts'

/** Kinds of websites. */
export const siteTypes = ['static', 'build', 'php', 'wordpress', 'node', 'python'] as const
/** Sizes are bytes. CPU is percent of one core. 0 means unlimited unless noted. */
export const serverLimits = z.object({
  // Docker needs a few megabytes, and a tiny number is nearly always a mistake in the unit.
  memory: z
    .number()
    .int()
    .min(0)
    .refine((v) => v === 0 || v >= 16 * 1024 ** 2, 'at least 16 MiB, in bytes'),
  swap: z.number().int().min(-1).default(0),
  disk: z.number().int().min(0),
  cpu: z.number().int().min(0).max(100_000).default(0),
  io: z.number().int().min(0).max(1000).default(500),
  pids: z.number().int().min(16).max(65_536).default(512),
  network: z.number().int().min(0).default(0),
  cpuset: z
    .string()
    .regex(/^[0-9,-]*$/)
    .default(''),
  oomKill: z.boolean().default(true),
})
export const featureLimits = z.object({
  databases: z.number().int().min(0).default(0),
  backups: z.number().int().min(0).default(0),
  allocations: z.number().int().min(0).default(1),
  subdomains: z.number().int().min(0).default(0),
  /** Rights that nobody but administrators has on this server, not even its owner. */
  locked: z.array(z.enum(allServerPermissions)).max(100).default([]),
  /** The only kinds a website may be. Null: all of them. */
  siteTypes: z.array(z.enum(siteTypes)).nullable().default(null),
})
export const crashPolicy = z.object({
  restart: z.boolean().default(true),
  maxRestarts: z.number().int().min(0).max(20).default(3),
  windowSeconds: z.number().int().min(10).max(86_400).default(600),
  cleanExitIsCrash: z.boolean().default(false),
})
export const userQuota = z.object({
  servers: z.number().int().min(0).default(0),
  memory: z.number().int().min(0).default(0),
  disk: z.number().int().min(0).default(0),
  cpu: z.number().int().min(0).default(0),
  backups: z.number().int().min(0).default(0),
  databases: z.number().int().min(0).default(0),
  allocations: z.number().int().min(0).default(1),
})
export type ServerLimits = z.infer<typeof serverLimits>
export type FeatureLimits = z.infer<typeof featureLimits>
export type CrashPolicy = z.infer<typeof crashPolicy>
