import crypto from 'crypto';
import prisma from '../db';
import { settingsLoader } from './settingsLoader';

// The factory reset code lives only in the memory of this process.
// It is written to the CLI (terminal) and is never stored in the database
// and never sent to a browser.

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
  return crypto.createHash('sha256').update(normalizeCode(code)).digest('hex');
}

function generateCode(): string {
  const bytes = crypto.randomBytes(8);
  let raw = '';
  for (const b of bytes) raw += CODE_ALPHABET[b % CODE_ALPHABET.length];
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
  console.log('  Use it in Admin -> Settings -> Security -> Factory reset.');
  console.log('  It is shown here only. It changes on restart and after each reset.');
  console.log(line);
  console.log('');
}

/**
 * Check a code typed in the panel.
 * Wrong codes are limited to MAX_ATTEMPTS per minute.
 * The code stays valid until the reset succeeds (then a new one is printed).
 */
export function verifyFactoryResetCode(
  input: string,
): { ok: boolean; status?: number; error?: string } {
  const now = Date.now();

  if (now < lockedUntil) {
    const secs = Math.ceil((lockedUntil - now) / 1000);
    return { ok: false, status: 429, error: `Too many wrong codes. Try again in ${secs}s.` };
  }

  if (!currentCodeHash) issueFactoryResetCode();

  const expected = Buffer.from(currentCodeHash as string, 'hex');
  const given = Buffer.from(hashCode(input), 'hex');
  const match = given.length === expected.length && crypto.timingSafeEqual(given, expected);

  if (!match) {
    failedAttempts++;
    if (failedAttempts >= MAX_ATTEMPTS) {
      failedAttempts = 0;
      lockedUntil = now + LOCK_MS;
      return { ok: false, status: 429, error: 'Too many wrong codes. Try again in 60s.' };
    }
    return { ok: false, status: 403, error: 'Invalid reset code. Check the panel terminal.' };
  }

  failedAttempts = 0;
  return { ok: true };
}

/** Delete all panel data and start again with default settings. */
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (prisma as any)[model].deleteMany({});
  }

  // SQLite: reset auto-increment counters so new rows start at id 1.
  try {
    await prisma.$executeRawUnsafe('DELETE FROM sqlite_sequence');
  } catch {
    // Not SQLite, or no auto-increment table. Nothing to reset.
  }

  await settingsLoader();

  // Old code is no longer valid. Print the new one to the CLI.
  issueFactoryResetCode();
}
