import { z } from 'zod'

export const ruleSchema = z.object({ name: z.string(), args: z.array(z.string()) })
export const imageVariable = z.object({
  key: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
    .max(191),
  name: z.string().max(191),
  description: z.string().default(''),
  default: z.string().default(''),
  viewable: z.boolean().default(true),
  editable: z.boolean().default(true),
  rules: z.array(ruleSchema).default([]),
})
export const configParsers = ['file', 'properties', 'json', 'ini', 'yaml', 'xml', 'toml'] as const
/** Airlink's normalized egg. Every imported format is converted to this. */
export const imageSpec = z.object({
  name: z.string().min(1).max(191),
  author: z.string().default(''),
  description: z.string().default(''),
  startup: z.string().min(1),
  images: z.array(z.object({ name: z.string(), ref: z.string().min(1) })).min(1),
  stop: z.object({ type: z.enum(['command', 'signal']), value: z.string() }),
  done: z.array(z.string()).default([]),
  stripAnsi: z.boolean().default(false),
  configs: z
    .array(
      z.object({
        file: z.string().min(1),
        parser: z.enum(configParsers),
        edits: z.array(z.object({ match: z.string(), value: z.any(), onlyIf: z.string().optional() })),
      }),
    )
    .default([]),
  variables: z.array(imageVariable).default([]),
  install: z
    .object({ image: z.string(), entrypoint: z.string(), script: z.string() })
    .nullable()
    .default(null),
  fileDenylist: z.array(z.string()).default([]),
  features: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  /** Extra ports to allocate with the server. The port is written to the variable, if one is named. */
  ports: z.array(z.object({ name: z.string(), variable: z.string().optional() })).default([]),
  backupHooks: z
    .object({ before: z.array(z.string()), waitFor: z.string(), after: z.array(z.string()) })
    .optional(),
  query: z.enum(['minecraft', 'source', 'none']).default('none'),
})
export type ImageSpec = z.infer<typeof imageSpec>
