import { writeFileSync } from 'node:fs'
import { buildApp } from './app.ts'
import { pool } from './db/index.ts'

const app = await buildApp()
writeFileSync(
  new URL('../../../packages/client/openapi.json', import.meta.url),
  `${JSON.stringify(app.swagger(), null, 1)}\n`,
)
await app.close()
await pool.end()
process.exit(0)
