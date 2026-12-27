import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import prisma from '../../db';

/**
 * Admin-only factory reset for the API.
 *
 * The reset code lives in this process memory only. It is written to the CLI
 * where the API runs and is never stored in the database or sent to a browser.
 * It changes on every restart and after each successful reset.
 */

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ATTEMPTS = 5;
const LOCK_MS = 60 * 1000;

let currentCodeHash: string | null = null;
let failedAttempts = 0;
let lockedUntil = 0;

function normalizeCode(input: string): string {
  return String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function hashCode(code: string): string {
  return createHash('sha256').update(normalizeCode(code)).digest('hex');
}

function generateCode(): string {
  const bytes = randomBytes(8);
  let raw = '';
  for (const byte of bytes) raw += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** Create a new code and write it to the CLI only. */
export function issueFactoryResetCode(): void {
  const code = generateCode();
  currentCodeHash = hashCode(code);
  failedAttempts = 0;
  lockedUntil = 0;

  const line = '='.repeat(62);
  console.log('');
  console.log(line);
  console.log(`  FACTORY RESET CODE: ${code}`);
  console.log('  Use it in Admin -> Overview -> Factory reset.');
  console.log('  It is shown here only. It changes on restart and after each reset.');
  console.log(line);
  console.log('');
}

export type ResetCodeCheck =
  | { ok: true }
  | { ok: false; status: number; code: string; error: string };

/**
 * Check a code typed in the panel. Wrong codes are limited to 5 per minute.
 * The code stays valid until the reset succeeds (then a new one is printed).
 */
export function verifyFactoryResetCode(input: string): ResetCodeCheck {
  const now = Date.now();

  if (now < lockedUntil) {
    const seconds = Math.ceil((lockedUntil - now) / 1000);
    return {
      ok: false,
      status: 429,
      code: 'TOO_MANY_ATTEMPTS',
      error: `Too many wrong codes. Try again in ${seconds}s.`,
    };
  }

  if (!currentCodeHash) issueFactoryResetCode();

  const expected = Buffer.from(currentCodeHash as string, 'hex');
  const given = Buffer.from(hashCode(input), 'hex');
  const match = given.length === expected.length && timingSafeEqual(given, expected);

  if (!match) {
    failedAttempts++;
    if (failedAttempts >= MAX_ATTEMPTS) {
      failedAttempts = 0;
      lockedUntil = now + LOCK_MS;
      return {
        ok: false,
        status: 429,
        code: 'TOO_MANY_ATTEMPTS',
        error: 'Too many wrong codes. Try again in 60s.',
      };
    }
    return {
      ok: false,
      status: 403,
      code: 'INVALID_RESET_CODE',
      error: 'Invalid reset code. Check the panel terminal.',
    };
  }

  failedAttempts = 0;
  return { ok: true };
}

/** Delete all panel data. The next visit goes to the first-run setup. */
export async function performFactoryReset(): Promise<void> {
  // Delete child rows before parent rows so foreign keys stay valid.
  const order = [
    'backup',
    'sftpCredential',
    'serverFolderMember',
    'serverFolder',
    'apiKey',
    'loginHistory',
    'playerStats',
    'addon',
    'server',
    'images',
    'node',
    'users',
    'session',
    'settings',
  ] as const;

  for (const model of order) {
    // Every table exposes the same deleteMany(); TypeScript cannot narrow the union.
    const delegate = prisma[model] as unknown as { deleteMany(args: Record<string, never>): Promise<unknown> };
    await delegate.deleteMany({});
  }

  // SQLite: reset auto-increment counters so new rows start at id 1.
  try {
    await prisma.$executeRawUnsafe('DELETE FROM sqlite_sequence');
  } catch {
    // Not SQLite, or no auto-increment table. Nothing to reset.
  }

  // Old code is no longer valid. Print the new one to the CLI.
  issueFactoryResetCode();
}
