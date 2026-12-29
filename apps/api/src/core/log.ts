import pino from 'pino'
import { config } from './config.ts'

const secret = [
  'password',
  'token',
  'secret',
  'authorization',
  'cookie',
  'key',
  'currentPassword',
  'newPassword',
  'code',
]
export const log = pino({
  level: config.log,
  redact: { paths: secret.flatMap((s) => [s, `*.${s}`, `*.*.${s}`]), censor: '[redacted]' },
})
