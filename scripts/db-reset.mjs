#!/usr/bin/env node
/**
 * db-reset.mjs — Nuclear database + Redis reset.
 *
 * Drops the database and role, recreates both, flushes Redis, then
 * runs prisma generate + migrate dev.
 *
 * Flags:
 *   --yes / -y       Skip confirmation prompt.
 *   --no-migrate     Skip prisma generate + migrate after reset.
 *   --help / -h      Show help.
 *
 * Usage:
 *   node scripts/db-reset.mjs
 *   node scripts/db-reset.mjs --yes
 */

import { execSync }                from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve, dirname }        from "node:path";
import { fileURLToPath }           from "node:url";

import { Logger, box, confirm, spinner }                 from "./ui.mjs";
import { runAsSuper, dropRoleCleanly, detectMethod }     from "./pg-super.mjs";

const __dirname  = dirname(fileURLToPath(import.meta.url));
const projectDir = resolve(__dirname, "..");

// ── Arg parsing ───────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);

const opts = {
  yes       : argv.includes("--yes")        || argv.includes("-y"),
  noMigrate : argv.includes("--no-migrate"),
  help      : argv.includes("--help")       || argv.includes("-h"),
};

// ── Help ──────────────────────────────────────────────────────────────────────

function showHelp() {
  Logger.banner([
    "db-reset.mjs  —  Nuclear database + Redis reset",
    "",
    "  node scripts/db-reset.mjs [flags]",
    "",
    "  --yes, -y       Skip confirmation prompt",
    "  --no-migrate    Skip prisma generate + migrate after reset",
    "  --help, -h      Show this message",
    "",
    "  What it does:",
    "    1. Drops all owned objects and revokes privileges",
    "    2. Drops the PostgreSQL role",
    "    3. Drops the database",
    "    4. Recreates the role with login + createdb",
    "    5. Recreates the database with the role as owner",
    "    6. Grants full database privileges",
    "    7. Flushes all Redis data",
    "    8. Runs prisma generate + migrate dev",
  ]);
  process.exit(0);
}

// ── .env helpers ──────────────────────────────────────────────────────────────

function readEnv() {
  const envPath = resolve(projectDir, ".env");
  if (!existsSync(envPath)) return {};
  const env = {};
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    env[t.slice(0, eq).trim()] = t.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
  }
  return env;
}

function parseDatabaseUrl(url) {
  const m = url.match(/^postgresql:\/\/([^:]+):([^@]+)@([^:]+):(\d+)\/(.+)$/);
  if (!m) return null;
  return { user: m[1], pass: m[2], host: m[3], port: m[4], db: m[5] };
}

function run(cmd) {
  try { return execSync(cmd, { encoding: "utf-8", stdio: "pipe", cwd: projectDir }); }
  catch { return null; }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  if (opts.help) showHelp();

  // Warning banner
  const width = 56;
  const warning = box(width, "!! DESTRUCTIVE OPERATION !!", [
    "",
    "  This will PERMANENTLY DELETE:",
    "",
    "    * The entire airlink PostgreSQL database",
    "    * The PostgreSQL role and all owned objects",
    "    * All Redis session and cache data",
    "",
    "  There is NO undo for this action.",
    "",
  ]);
  console.log();
  warning.forEach((l) => console.log(`  ${l}`));
  Logger.gap();

  // Load .env
  const env = readEnv();
  if (!env.DATABASE_URL) {
    Logger.fail("DATABASE_URL not found in .env");
    process.exit(1);
  }

  const db = parseDatabaseUrl(env.DATABASE_URL);
  if (!db) {
    Logger.fail("Could not parse DATABASE_URL");
    process.exit(1);
  }

  const redisUrl   = env.REDIS_URL || "redis://127.0.0.1:6379";
  const redisMatch = redisUrl.match(/^redis:\/\/([^:]+):(\d+)$/);
  const redisHost  = redisMatch?.[1] ?? "127.0.0.1";
  const redisPort  = redisMatch?.[2] ?? "6379";

  Logger.info(`Database  ${db.host}:${db.port}/${db.db}  (role: ${db.user})`);
  Logger.info(`Redis     ${redisHost}:${redisPort}`);
  Logger.gap();

  // Confirm
  if (!opts.yes) {
    const go = await confirm(
      "PERMANENTLY destroy all data and rebuild from scratch?",
      false,
    );
    if (!go) { Logger.warn("Aborted"); process.exit(0); }
  }

  Logger.gap();

  // Detect sudo
  Logger.section("Superuser access");
  try {
    const m = await detectMethod();
    Logger.ok(m === "nopasswd" ? "NOPASSWD sudo configured" : "Sudo with password");
  } catch (e) {
    Logger.fail(e.message);
    process.exit(1);
  }

  // Step 1: drop database
  Logger.section("Drop");
  await spinner("Dropping database", async () => {
    const r = await runAsSuper(`DROP DATABASE IF EXISTS ${db.db}`);
    if (!r.ok) Logger.warn("Database drop reported an error — continuing");
  });

  await spinner(`Dropping role '${db.user}'`, async () => {
    const r = await dropRoleCleanly(db.user);
    if (!r.ok) Logger.warn("Role drop reported an error — continuing");
  });

  // Step 2: recreate
  Logger.section("Recreate");
  await spinner("Creating role", async () => {
    const r = await runAsSuper(
      `CREATE ROLE ${db.user} WITH LOGIN PASSWORD '${db.pass}' CREATEDB`,
    );
    if (!r.ok) throw new Error(`Failed to create role: ${r.output}`);
  });

  await spinner("Creating database", async () => {
    const r = await runAsSuper(`CREATE DATABASE ${db.db} OWNER ${db.user}`);
    if (!r.ok) throw new Error(`Failed to create database: ${r.output}`);
  });

  await spinner("Granting privileges", async () => {
    await runAsSuper(`GRANT ALL PRIVILEGES ON DATABASE ${db.db} TO ${db.user}`);
    await runAsSuper(`GRANT ALL ON SCHEMA public TO ${db.user}`);
  });

  // Step 3: flush Redis
  Logger.section("Redis");
  await spinner("Flushing Redis", async () => {
    const result = run(`redis-cli -h ${redisHost} -p ${redisPort} FLUSHALL`);
    if (result?.trim() !== "OK") Logger.warn("Redis may not be running — continuing");
  });

  // Step 4: Prisma
  if (!opts.noMigrate) {
    Logger.section("Prisma");
    await spinner("prisma generate", async () => {
      const r = run("npx prisma generate");
      if (r === null) throw new Error("prisma generate failed");
    });

    await spinner("prisma migrate dev", async () => {
      const r = run("npx prisma migrate dev");
      if (r === null) throw new Error("prisma migrate dev failed");
    });
  }

  // Done
  Logger.gap();
  Logger.ok("Reset complete. Database, role, and Redis are clean.");
  if (!opts.noMigrate) Logger.ok("Schema migrations applied.");
}

main().catch((err) => {
  Logger.fail(err.message || String(err));
  process.exit(1);
});
