import { z } from 'zod'
import { db } from '../db/index.ts'
import { config } from './config.ts'
import { decrypt, encrypt } from './crypto.ts'

/** Every panel setting with its default. `secret` groups are encrypted and never returned. */
export const settingGroups = {
  general: z.object({
    name: z.string().min(1).max(60).default('Airlink'),
    locale: z.string().default('en'),
    timezone: z.string().default('UTC'),
    legal: z
      .object({
        terms: z.string().default(''),
        privacy: z.string().default(''),
        imprint: z.string().default(''),
      })
      .prefault({}),
  }),
  branding: z.object({
    logoUrl: z.string().default(''),
    faviconUrl: z.string().default(''),
    brandColor: z
      .string()
      .regex(/^(#[0-9a-f]{6})?$/i)
      .default(''),
    loginBackground: z.string().default(''),
    footer: z.boolean().default(true),
  }),
  registration: z.object({
    enabled: z.boolean().default(false),
    verifyEmail: z.boolean().default(true),
    defaultQuota: z.record(z.string(), z.number()).default({}),
  }),
  security: z.object({
    require2fa: z.enum(['none', 'admins', 'everyone']).default('none'),
    sessionDays: z.number().int().min(1).max(365).default(30),
    maxLoginFailures: z.number().int().min(3).max(100).default(8),
    captcha: z.enum(['none', 'turnstile', 'hcaptcha']).default('none'),
    captchaSiteKey: z.string().default(''),
  }),
  /** Requests per minute. Routes with a limit of their own, such as the login, keep it. */
  limits: z.object({
    signedIn: z.number().int().min(60).max(1_000_000).default(config.rateLimit),
    guests: z
      .number()
      .int()
      .min(20)
      .max(1_000_000)
      .default(Math.round(config.rateLimit / 5)),
    mcp: z.number().int().min(10).max(1_000_000).default(120),
    plugins: z.number().int().min(10).max(1_000_000).default(300),
  }),
  servers: z.object({
    selfService: z.boolean().default(false),
    deleteGraceHours: z.number().int().min(0).max(720).default(24),
    trashHours: z.number().int().min(0).max(8760).default(168),
    fileVersions: z.number().int().min(0).max(100).default(20),
    logSharing: z.boolean().default(false),
  }),
  mail: z.object({
    enabled: z.boolean().default(false),
    host: z.string().default(''),
    port: z.number().int().default(587),
    secure: z.boolean().default(false),
    username: z.string().default(''),
    from: z.string().default(''),
  }),
  features: z.record(z.string(), z.boolean()).default({}),
  updates: z.object({
    auto: z.boolean().default(false),
    channel: z.enum(['stable', 'beta']).default('stable'),
    windowStart: z.number().int().min(0).max(23).default(3),
    windowHours: z.number().int().min(1).max(24).default(3),
  }),
  panelBackups: z.object({
    auto: z.boolean().default(true),
    hour: z.number().int().min(0).max(23).default(4),
    keep: z.number().int().min(1).max(365).default(7),
    targetId: z.uuid().nullable().default(null),
  }),
  retention: z.object({
    auditDays: z.number().int().min(7).default(365),
    jobDays: z.number().int().min(1).default(30),
  }),
  minecraft: z.object({
    tools: z.record(z.string(), z.boolean()).default({}),
    images: z.record(z.string(), z.record(z.string(), z.boolean())).default({}),
  }),
  scanner: z.object({
    enabled: z.boolean().default(false),
    virustotalUpload: z.boolean().default(false),
    abuseCpuMinutes: z.number().int().min(5).default(180),
  }),
  statuspage: z.object({ enabled: z.boolean().default(false), showNodes: z.boolean().default(true) }),
  appearance: z.object({ theme: z.string().default('') }),
  assistant: z.object({
    enabled: z.boolean().default(false),
    audience: z.enum(['everyone', 'admins']).default('everyone'),
    /** Ids of `ai_models`. Null uses the general one, and without that the first. */
    model: z.uuid().nullable().default(null),
    adminModel: z.uuid().nullable().default(null),
    repairModel: z.uuid().nullable().default(null),
    checkModel: z.uuid().nullable().default(null),
    /** The first one that fits decides. `model: null` switches the assistant off there. */
    rules: z
      .array(
        z.object({
          type: z.enum(['server', 'node', 'image', 'role']),
          id: z.uuid(),
          model: z.uuid().nullable(),
        }),
      )
      .max(200)
      .default([]),
    /** Does what somebody asked for without a second question. Off: every change waits for a click. */
    auto: z.boolean().default(true),
    /** After a crash, for servers without an own choice. */
    repair: z.enum(['off', 'suggest', 'fix']).default('off'),
    /** How many states of each server are kept from before its changes. 0: none, so nothing can be undone. */
    versions: z.number().int().min(0).max(100).default(10),
    repairsPerDay: z.number().int().min(1).max(50).default(3),
    /** For each person and day, administrators excluded. 0: no limit. */
    dailyMessages: z.number().int().min(0).max(100_000).default(100),
    dailyTokens: z.number().int().min(0).max(10_000_000_000).default(0),
    instructions: z.string().max(10_000).default(''),
    keepDays: z.number().int().min(1).max(3650).default(90),
  }),
} as const
export const secretKeys = [
  'mail.password',
  'security.captchaSecret',
  'minecraft.curseforgeKey',
  'scanner.virustotalKey',
  'webpush.privateKey',
  'panel.signingKey',
] as const
export type SettingGroup = keyof typeof settingGroups
export type SettingValue<G extends SettingGroup> = z.infer<(typeof settingGroups)[G]>
type SecretKey = (typeof secretKeys)[number]

const cache = new Map<string, unknown>()
export async function getSetting<G extends SettingGroup>(g: G): Promise<SettingValue<G>> {
  if (!cache.has(g)) {
    const row = await db.selectFrom('settings').select('value').where('key', '=', g).executeTakeFirst()
    cache.set(g, settingGroups[g].parse(row?.value ?? {}))
  }
  return cache.get(g) as SettingValue<G>
}
export async function setSetting<G extends SettingGroup>(g: G, value: unknown): Promise<SettingValue<G>> {
  const v = settingGroups[g].parse(value)
  const json = JSON.stringify(v)
  await db
    .insertInto('settings')
    .values({ key: g, value: json })
    .onConflict((c) => c.column('key').doUpdateSet({ value: json }))
    .execute()
  cache.set(g, v)
  return v as SettingValue<G>
}
export async function getSecret(key: SecretKey): Promise<string | null> {
  const row = await db.selectFrom('settings').select('secret_enc').where('key', '=', key).executeTakeFirst()
  return row?.secret_enc ? decrypt(row.secret_enc, `settings:secret:${key}`) : null
}
export async function setSecret(key: SecretKey, value: string | null) {
  if (value === null) return void (await db.deleteFrom('settings').where('key', '=', key).execute())
  const secret_enc = encrypt(value, `settings:secret:${key}`)
  await db
    .insertInto('settings')
    .values({ key, secret_enc })
    .onConflict((c) => c.column('key').doUpdateSet({ secret_enc }))
    .execute()
}
export const clearSettingsCache = () => cache.clear()
