import { z } from 'zod'

const file = z
  .string()
  .max(200)
  .regex(/^(?!\/)(?!.*(^|\/)\.\.(\/|$))[\w@./-]+$/)
export const extensionId = z
  .string()
  .regex(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/)
  .max(100)
const text = z.union([z.string().max(300), z.record(z.string(), z.string().max(300))])
export const settingField = z.object({
  key: z.string().regex(/^\w{1,50}$/),
  label: text,
  help: text.optional(),
  type: z.enum(['text', 'textarea', 'number', 'boolean', 'select', 'secret']),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  options: z.array(z.object({ value: z.string(), label: text })).optional(),
  required: z.boolean().default(false),
})
/** Operations a plugin may hold back with `ctx.guard`. Each needs the permission `guard:<name>`. */
export const guardNames = [
  'server.start',
  'server.create',
  'server.delete',
  'vm.start',
  'user.register',
] as const
export type GuardName = (typeof guardNames)[number]
/** Places in the interface where plugins may add something. Props of each slot are part of the versioned SDK. */
export const uiSlots = [
  'server.tab',
  'server.top',
  'server.overview',
  'server.console.toolbar',
  'server.settings',
  'server.files.toolbar',
  'vm.top',
  'dashboard.top',
  'dashboard.card',
  'admin.overview',
  'account.section',
] as const
/** Components a theme may replace. */
export const themeComponents = [
  'Shell',
  'Sidebar',
  'Topbar',
  'ServerCard',
  'StatusBadge',
  'EmptyState',
  'PageHeader',
  'Button',
  'DashboardPage',
  'ServerOverviewPage',
] as const
export const themeTokens = [
  'bg',
  'side',
  'panel',
  'raise',
  'line',
  'ctl',
  'ink',
  'dim',
  'ok',
  'warn',
  'bad',
  'info',
  'term',
  'brand',
  'brand-ink',
] as const
const color = z.string().regex(/^(#[0-9a-f]{3,8}|(rgb|hsl|oklch|oklab|lab|lch|color)a?\([\d\s.,%/a-z-]+\))$/i)
const colors = z.partialRecord(z.enum(themeTokens), color)
export const themeLayout = z.object({
  nav: z.enum(['side', 'top']).default('side'),
  width: z.enum(['full', 'centered']).default('full'),
  density: z.enum(['comfortable', 'compact']).default('comfortable'),
  sidebar: z.number().int().min(180).max(340).default(224),
  dashboard: z.enum(['list', 'grid']).default('list'),
})
export const extensionManifest = z.object({
  schema: z.literal(1),
  kind: z.enum(['plugin', 'theme']),
  id: extensionId,
  name: z.string().min(1).max(60),
  version: z.string().regex(/^\d+\.\d+\.\d+(-[\w.]+)?$/),
  airlink: z.string().max(60),
  description: z.string().max(500).default(''),
  author: z.string().max(100).default(''),
  homepage: z.url().optional(),
  license: z.string().max(60).optional(),
  dependencies: z.record(extensionId, z.string().max(60)).default({}),
  /** What the server part may do: permission keys for API calls, `http:<host>`, `database`, `guard:<operation>`, and `daemon:<capability>`. */
  permissions: z.array(z.string().max(200)).max(100).default([]),
  server: file.optional(),
  ui: file.optional(),
  daemon: file.optional(),
  migrations: file.optional(),
  slots: z.array(z.enum(uiSlots)).default([]),
  pages: z
    .array(
      z.object({
        path: z.string().regex(/^[a-z0-9-]{1,40}$/),
        label: text,
        /** `public` pages open without a login, under `/p/<id>/<path>`. */
        scope: z.enum(['server', 'admin', 'user', 'public']),
        /** Visitors who are not signed in land on this public page first. */
        start: z.boolean().optional(),
        permission: z.string().optional(),
      }),
    )
    .max(20)
    .default([]),
  settings: z.array(settingField).max(50).default([]),
  actions: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z][\w-]{0,40}$/),
        label: text,
        fields: z.array(settingField).max(20).default([]),
      }),
    )
    .max(20)
    .default([]),
  theme: z
    .object({
      dark: colors.default({}),
      light: colors.default({}),
      radius: z.number().min(0).max(24).optional(),
      font: z
        .string()
        .max(100)
        .regex(/^[\w ,'"-]*$/)
        .optional(),
      layout: themeLayout.partial().default({}),
      components: file.optional(),
      replaces: z.array(z.enum(themeComponents)).default([]),
    })
    .optional(),
})
export type ExtensionManifest = z.output<typeof extensionManifest>
export const registryIndex = z.object({
  schema: z.literal(1),
  name: z.string().max(100),
  reportUrl: z.url().optional(),
  packages: z
    .array(
      z.object({
        kind: z.enum(['plugin', 'theme', 'image']),
        id: z.string().max(100),
        name: z.string().max(60),
        description: z.string().max(500).default(''),
        author: z.string().max(100).default(''),
        homepage: z.url().optional(),
        tags: z.array(z.string().max(30)).max(20).default([]),
        screenshots: z.array(z.string().max(500)).max(10).default([]),
        versions: z
          .array(
            z.object({
              version: z.string().max(60),
              airlink: z.string().max(60).default('*'),
              url: z.string().max(1000),
              sha256: z.string().regex(/^[0-9a-f]{64}$/),
              size: z.number().int(),
              publishedAt: z.string().optional(),
              changelog: z.string().max(5000).default(''),
              permissions: z.array(z.string()).default([]),
            }),
          )
          .min(1)
          .max(200),
      }),
    )
    .max(5000),
})
export type RegistryIndex = z.output<typeof registryIndex>
