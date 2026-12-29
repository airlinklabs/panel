import { mkdirSync } from 'node:fs'
import { config, version } from './core/config.ts'
import { log } from './core/log.ts'
import { migrate } from './db/migrate.ts'

mkdirSync(config.dataDir, { recursive: true })
const applied = await migrate()
if (applied.length) log.info({ applied }, 'database migrated')
// Modules read settings while loading, so the schema has to exist first.
const { buildApp } = await import('./app.ts')
const { panelStops, resetNodeStatus } = await import('./core/gateway.ts')
const { startWorker, stopWorker } = await import('./core/jobs.ts')
const { pool } = await import('./db/index.ts')
const { setupRequired } = await import('./modules/auth.ts')

const app = await buildApp()
await resetNodeStatus()
await startWorker()
await app.listen({ host: config.host, port: config.port })
log.info({ version, url: config.url.origin, safeMode: config.safeMode }, 'Airlink is ready')
if (process.env.NODE_ENV !== 'production' && (await setupRequired())) {
  const { issueToken } = await import('./core/auth.ts')
  console.log(
    `\n  Create the first administrator: ${new URL(`/setup?token=${await issueToken('setup', null, 1440)}`, config.url)}\n`,
  )
}
let closing = false
for (const s of ['SIGTERM', 'SIGINT'] as const)
  process.on(s, async () => {
    if (closing) return
    closing = true
    panelStops()
    setTimeout(() => process.exit(1), 10_000).unref()
    await stopWorker()
    await app.close()
    await pool.end()
    process.exit(0)
  })
process.on('unhandledRejection', (err) => log.error({ err }, 'unhandled rejection'))
