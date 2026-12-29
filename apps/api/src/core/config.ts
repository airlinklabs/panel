import { existsSync, readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { z } from 'zod'

const bool = z.stringbool()
const schema = z.object({
  DATABASE_URL: z.string().default('postgres://airlink:airlink@127.0.0.1:5432/airlink'),
  AIRLINK_HOST: z.string().default('127.0.0.1'),
  AIRLINK_PORT: z.coerce.number().default(8080),
  AIRLINK_URL: z.url().default('http://localhost:5173'),
  AIRLINK_MASTER_KEY_FILE: z.string().default('.dev/master.key'),
  AIRLINK_DATA: z.string().default('.dev/data'),
  AIRLINK_WEB: z.string().default('../web/dist'),
  AIRLINK_TRUST_PROXY: z.string().default('127.0.0.1'),
  AIRLINK_LOG: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'silent']).default('info'),
  AIRLINK_SAFE_MODE: bool.default(false),
  /** Certificate that nodes have to trust, for panels without a public one. */
  AIRLINK_CA_FILE: z.string().optional(),
  AIRLINK_METRICS_TOKEN: z.string().optional(),
  /** Where releases and their signed channel files are published. */
  AIRLINK_RELEASES: z.url().default('https://github.com/airlinklabs/panel/releases/download'),
  /** Requests per minute for one person or API key. People who are not signed in get a fifth. */
  AIRLINK_RATE_LIMIT: z.coerce.number().int().min(60).default(600),
  /** Ed25519 public key of the releases (base64). Without it the panel does not look for updates. */
  AIRLINK_RELEASE_KEY: z.string().default(''),
  /** Folder shared with the updater service. Set by the installer. */
  AIRLINK_UPDATE_DIR: z.string().default(''),
})
const env = schema.parse(process.env)

export const config = {
  databaseUrl: env.DATABASE_URL,
  host: env.AIRLINK_HOST,
  port: env.AIRLINK_PORT,
  url: new URL(env.AIRLINK_URL),
  dataDir: env.AIRLINK_DATA,
  webDir: env.AIRLINK_WEB,
  trustProxy: env.AIRLINK_TRUST_PROXY.split(','),
  log: env.AIRLINK_LOG,
  safeMode: env.AIRLINK_SAFE_MODE || existsSync(`${env.AIRLINK_DATA}/safe-mode`),
  caFile: env.AIRLINK_CA_FILE,
  metricsToken: env.AIRLINK_METRICS_TOKEN,
  rateLimit: env.AIRLINK_RATE_LIMIT,
  releases: env.AIRLINK_RELEASES.replace(/\/$/, ''),
  releaseKey: env.AIRLINK_RELEASE_KEY,
  updateDir: env.AIRLINK_UPDATE_DIR,
  instanceId: `${hostname()}-${process.pid}`,
  secure: env.AIRLINK_URL.startsWith('https:'),
  masterKeyFile: env.AIRLINK_MASTER_KEY_FILE,
}
const own: { version: string; daemonVersion?: string } = JSON.parse(
  readFileSync(
    new URL(process.env.AIRLINK_BUNDLED ? './package.json' : '../../package.json', import.meta.url),
    'utf8',
  ),
)
export const version = own.version
/** The daemon that belongs to this panel. Built from source, it only counts up when the daemon itself changed. */
export const daemonVersion = own.daemonVersion ?? own.version
/** The commit of a panel that was built from source. */
export const commit = /\.g([0-9a-f]{9})$/.exec(own.version)?.[1] ?? null
