import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { config } from '../core/config.ts'

execFileSync(
  'node_modules/.bin/kysely-codegen',
  [
    '--dialect',
    'postgres',
    '--url',
    config.databaseUrl,
    '--out-file',
    'src/gen/db.ts',
    // Not the tables of plugins that happen to be installed here
    '--include-pattern',
    'public.*',
    '--exclude-pattern',
    '{graphile_worker.*,_migrations,audit_log_default}',
    '--type-only-imports',
  ],
  { stdio: 'inherit' },
)

const file = 'src/gen/db.ts'
writeFileSync(
  file,
  readFileSync(file, 'utf8').replace(
    /export type Int8 = .*/,
    'export type Int8 = ColumnType<number, bigint | number | string, bigint | number | string>;',
  ),
)
