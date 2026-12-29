import { z } from 'zod'

const op = z.enum(['>', '>=', '<', '<=', '=', '!=', 'contains', 'matches'])
export const trigger = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('cron'),
    expression: z.string().max(120),
    onlyWhenOnline: z.boolean().default(false),
  }),
  z.object({
    type: z.literal('state'),
    states: z.array(z.enum(['running', 'offline', 'starting', 'stopping'])).min(1),
  }),
  z.object({ type: z.literal('crash') }),
  z.object({
    type: z.literal('resource'),
    metric: z.enum(['cpu', 'memory', 'disk']),
    op: z.enum(['>', '<']),
    value: z.number(),
    forMinutes: z.number().int().min(0).max(1440),
  }),
  z.object({ type: z.literal('player_join') }),
  z.object({ type: z.literal('player_leave') }),
  z.object({ type: z.literal('player_count'), op: z.enum(['>', '<', '=']), value: z.number().int().min(0) }),
  z.object({
    type: z.literal('console'),
    pattern: z.string().min(1).max(500),
    regex: z.boolean().default(false),
  }),
  z.object({ type: z.literal('backup'), result: z.enum(['succeeded', 'failed', 'any']) }),
  z.object({ type: z.literal('webhook') }),
  z.object({ type: z.literal('node'), event: z.enum(['online', 'offline']) }),
])
export const condition = z.object({
  field: z.enum([
    'server.state',
    'players',
    'cpu',
    'memory',
    'disk',
    'time.hour',
    'time.weekday',
    'trigger.line',
    'trigger.player',
    'trigger.body',
  ]),
  op,
  value: z.string().max(500),
})
export const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('power'), action: z.enum(['start', 'stop', 'restart', 'kill']) }),
  z.object({ type: z.literal('command'), command: z.string().min(1).max(2000) }),
  z.object({
    type: z.literal('backup'),
    name: z.string().max(120).default(''),
    ignore: z.array(z.string()).default([]),
  }),
  z.object({ type: z.literal('delay'), seconds: z.number().int().min(1).max(86_400) }),
  z.object({
    type: z.literal('file'),
    op: z.enum(['delete', 'copy', 'move', 'write']),
    path: z.string(),
    target: z.string().default(''),
    content: z.string().max(100_000).default(''),
  }),
  z.object({ type: z.literal('notify'), message: z.string().min(1).max(1000) }),
  z.object({ type: z.literal('webhook'), url: z.url(), body: z.string().max(10_000).default('') }),
  z.object({ type: z.literal('automation'), automationId: z.uuid() }),
  z.object({
    type: z.literal('plugin'),
    name: z.string().max(120),
    input: z.record(z.string(), z.any()).default({}),
  }),
])
export const automationGraph = z.object({
  triggers: z.array(trigger).max(10),
  match: z.enum(['all', 'any']).default('all'),
  conditions: z.array(condition).max(20).default([]),
  actions: z
    .array(
      z.object({
        action,
        continueOnError: z.boolean().default(false),
        retries: z.number().int().min(0).max(5).default(0),
      }),
    )
    .min(1)
    .max(30),
})
export type AutomationGraph = z.infer<typeof automationGraph>
export type AutomationTrigger = z.infer<typeof trigger>
export type AutomationAction = z.infer<typeof action>
