/**
 * Small wrapper so every Prisma command uses the schema that matches
 * DATABASE_DRIVER. Keeps contributors from regenerating a SQLite client and
 * then trying to run it against Postgres/MariaDB.
 *
 *   bun run db:generate
 *   DATABASE_DRIVER=postgres bun run db:migrate:dev
 *   bun run db:studio
 */
import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { env } from '../src/config/env';

/**
 * Older SQLite databases created WebsiteDomain with an inline UNIQUE column.
 * Prisma 6 cannot drop that autoindex during `db push`, so it fails with
 * "index associated with UNIQUE or PRIMARY KEY constraint cannot be dropped".
 * Rebuild the table once with a named unique index that matches the schema.
 * Website rows are not touched.
 */
function normalizeWebsiteDomain(): void {
  if (env.database.driver !== 'sqlite') return;
  const raw = env.database.url.replace(/^file:/, '').split('?')[0];
  if (!raw) return;
  const dbPath = isAbsolute(raw) ? raw : resolve(import.meta.dir, '..', 'prisma', raw);
  if (!existsSync(dbPath)) return;
  const db = new Database(dbPath);
  try {
    const table = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'WebsiteDomain'").get();
    if (!table) return;
    const named = db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'WebsiteDomain_domain_key'").get();
    if (named) return;
    db.exec('BEGIN');
    db.exec(`CREATE TABLE "WebsiteDomain_new" (
      "id" INTEGER PRIMARY KEY AUTOINCREMENT,
      "websiteId" INTEGER NOT NULL,
      "domain" TEXT NOT NULL,
      "ssl" TEXT NOT NULL DEFAULT 'letsencrypt',
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    db.exec('INSERT INTO "WebsiteDomain_new" ("id","websiteId","domain","ssl","createdAt") SELECT "id","websiteId","domain","ssl","createdAt" FROM "WebsiteDomain"');
    db.exec('DROP TABLE "WebsiteDomain"');
    db.exec('ALTER TABLE "WebsiteDomain_new" RENAME TO "WebsiteDomain"');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS "WebsiteDomain_domain_key" ON "WebsiteDomain"("domain")');
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    console.warn(`[prisma] Could not normalize WebsiteDomain: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    db.close();
  }
}

const command = process.argv[2] ?? 'generate';
const extraArgs = process.argv.slice(3).filter((arg) => arg !== '--');
// Prisma expects global options like --schema AFTER the (sub)command, e.g.
// `prisma migrate deploy --schema ...` or `prisma db push --schema ...`.
const args = ['x', 'prisma', command, ...extraArgs, '--schema', env.database.schemaFile];

console.log(`[prisma] ${command} · ${env.database.schemaFile} · ${env.database.driver}`);
if (command === 'push' || (command === 'db' && extraArgs[0] === 'push')) normalizeWebsiteDomain();

const processHandle = Bun.spawn(['bun', ...args], {
  stdin: 'inherit',
  stdout: 'inherit',
  stderr: 'inherit',
});

process.exit(await processHandle.exited);
