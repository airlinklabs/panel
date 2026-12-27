import prisma from '../../db';
import { AppError, badRequest, conflict } from '../../lib/errors';
import {
  emailPattern,
  passwordPattern,
  usernamePattern,
} from '../../lib/validation';
import { toSessionUser } from '../auth/auth.service';
import type { SessionUser } from '../../types/app';

/** The UI polls this to decide whether to show the setup wizard. */
export async function getSetupStatus() {
  const userCount = await prisma.users.count();
  return {
    required: userCount === 0,
    step: userCount === 0 ? 'admin' : 'complete',
  } as const;
}

export type SetupInput = {
  email: string;
  username: string;
  password: string;
  panelName?: string;
  language?: string;
};

/**
 * Creates the only admin on a fresh install and the initial settings row in
 * one transaction. Rejects every call after the first user exists.
 */
export async function completeSetup(input: SetupInput): Promise<SessionUser> {
  const { required } = await getSetupStatus();
  if (!required) {
    throw new AppError(409, 'SETUP_ALREADY_COMPLETE', 'Setup has already been completed');
  }

  if (!emailPattern.test(input.email) || !passwordPattern.test(input.password)) {
    throw badRequest('INVALID_INPUT', 'Enter a valid email and a password with 8+ characters and a number');
  }
  if (!usernamePattern.test(input.username)) {
    throw badRequest('INVALID_USERNAME', 'Username must be 3-20 letters or numbers');
  }

  const existing = await prisma.users.findFirst({
    where: { OR: [{ email: input.email }, { username: input.username }] },
  });
  if (existing) throw conflict('USER_EXISTS');

  const passwordHash = await Bun.password.hash(input.password, {
    algorithm: 'bcrypt',
    cost: 12,
  });
  const title = input.panelName?.trim() || 'NEOCHRON';
  const language = input.language?.trim() || 'en';

  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.users.create({
      data: {
        email: input.email,
        username: input.username,
        password: passwordHash,
        description: 'No About Me',
        isAdmin: true,
      },
    });

    await tx.settings.upsert({
      where: { id: 1 },
      create: { id: 1, title, language, allowRegistration: false },
      update: { title, language, allowRegistration: false },
    });

    return created;
  });

  return toSessionUser(user);
}
