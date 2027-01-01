import { z } from 'zod'

const gib = 1024 ** 3
const port = z.number().int().min(1).max(65535)
export const vmProtocol = z.enum(['tcp', 'udp'])
export const vmUse = z.object({ protocol: vmProtocol, port })
export const vmRule = z
  .object({
    direction: z.enum(['in', 'out']).default('in'),
    action: z.enum(['allow', 'deny']),
    protocol: z.enum(['any', 'tcp', 'udp', 'icmp']).default('any'),
    /** Empty: everybody. */
    cidr: z.union([z.literal(''), z.cidrv4(), z.cidrv6(), z.ipv4(), z.ipv6()]).default(''),
    /** 0: all ports. */
    from: z.number().int().min(0).max(65535).default(0),
    to: z.number().int().min(0).max(65535).default(0),
    note: z.string().max(100).default(''),
  })
  .refine((r) => !r.to || (r.from > 0 && r.to >= r.from), { path: ['to'], error: 'invalid_range' })
export const vmFirewall = z.object({
  denyIn: z.boolean().default(false),
  denyOut: z.boolean().default(false),
  /** New connections to port 25, which is how hacked machines send spam. */
  blockMail: z.boolean().default(true),
  rules: z.array(vmRule).max(100).default([]),
})
const vmUser = z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/)
/** What the owner signs in with. A field that is missing stays as it is. */
export const vmLogin = z.object({
  username: vmUser.optional(),
  // Everybody on the internet can try to sign in.
  password: z
    .string()
    .min(10)
    .max(200)
    .regex(/^\P{Cc}+$/u)
    .optional(),
})
/** Settings that cloud-init applies at the first start. The password is stored encrypted, the node gets a hash. */
export const vmCloud = z.object({
  username: vmUser.default('admin'),
  password: z.string().max(200).optional(),
  sshKeys: z.array(z.string().trim().min(20).max(4000)).max(50).default([]),
  packages: z
    .array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.+:_-]{0,100}$/))
    .max(100)
    .default([]),
  upgrade: z.boolean().default(false),
  commands: z.array(z.string().min(1).max(4000)).max(100).default([]),
  /** Another cloud-config or a script, in addition to everything above. */
  custom: z.string().max(60_000).default(''),
})
export const vmLimits = z.object({
  backups: z.number().int().min(0).max(1000).default(3),
  /** Ports at the shared IPv4 address. A new machine gets all of them at once, one of them for SSH. */
  forwards: z.number().int().min(0).max(1000).default(4),
  /** Systems and ISOs that the owner may install. Null: all of them. */
  images: z.array(z.uuid()).max(500).nullable().default(null),
  /** Whether the owner may allow outgoing mail, see `blockMail`. */
  mail: z.boolean().default(true),
  /** Whether the assistant may work on this machine for its owner. */
  assistant: z.boolean().default(true),
})
export const vmBackupPlan = z.object({
  every: z.enum(['never', 'day', 'week']).default('never'),
  keep: z.number().int().min(1).max(100).default(3),
  poolId: z.uuid().nullable().default(null),
})
/** Percent that may be given out on top of what the node has. Null: no limit. */
const over = z.number().int().min(0).max(100_000).nullable()
export const vmOver = z.object({
  cpu: over.default(300),
  memory: over.default(0),
  disk: over.default(100),
})
export const vmNaming = z.object({
  domainId: z.uuid(),
  /** {n}: running number, {name}: name of the machine, {node}: name of the node */
  pattern: z
    .string()
    .toLowerCase()
    .max(200)
    .regex(/^([a-z0-9-]|\{(n|name|node)\})+(\.([a-z0-9-]|\{(n|name|node)\})+)*$/),
  /** What the name is for. Empty: everything. */
  uses: z.array(vmUse).max(20).default([]),
  /** Nothing but `uses` can be reached, and the owner cannot change that. */
  locked: z.boolean().default(false),
})
export const vmResources = z.object({
  vcpus: z.number().int().min(1).max(256),
  memory: z
    .number()
    .int()
    .min(128 * 1024 ** 2),
  /** 100 is one core. 0: all of its cores. */
  cpuPercent: z.number().int().min(0).max(25_600).default(0),
  /** Bits per second. 0: unlimited. */
  network: z
    .number()
    .int()
    .min(0)
    .max(10 ** 12)
    .default(0),
})
export const vmDiskSize = z
  .number()
  .int()
  .min(1024 ** 2 * 100)
  .max(64 * 1024 * gib)
export const vmRole = z.enum(['compute', 'images', 'backups'])
export const vmPoolKind = z.enum(['disks', 'images', 'backups'])
/** What a storage of a node keeps: files of servers, their local backups, and the three kinds of virtual machines. */
export const storageKind = z.enum(['servers', 'server_backups', ...vmPoolKind.options])
export type StorageKind = z.infer<typeof storageKind>
export type VmFirewall = z.infer<typeof vmFirewall>
export type VmNaming = z.infer<typeof vmNaming>
export type VmCloud = z.infer<typeof vmCloud>
