/**
 * Small wrapper so every Prisma command uses the schema that matches
 * DATABASE_DRIVER. Keeps contributors from regenerating a SQLite client and
 * then trying to run it against Postgres/MariaDB.
 *
 *   bun run db:generate
 *   DATABASE_DRIVER=postgres bun run db:migrate:dev
 *   bun run db:studio
 */
import { env } from '../src/config/env';

const command = process.argv[2] ?? 'generate';
const extraArgs = process.argv.slice(3).filter((arg) => arg !== '--');
// Prisma expects global options like --schema AFTER the (sub)command, e.g.
// `prisma migrate deploy --schema ...` or `prisma db push --schema ...`.
const args = ['x', 'prisma', command, ...extraArgs, '--schema', env.database.schemaFile];

console.log(`[prisma] ${command} · ${env.database.schemaFile} · ${env.database.driver}`);

const processHandle = Bun.spawn(['bun', ...args], {
  stdin: 'inherit',
  stdout: 'inherit',
  stderr: 'inherit',
});

process.exit(await processHandle.exited);
