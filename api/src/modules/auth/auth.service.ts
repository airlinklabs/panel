import prisma from '../../db';
import { AppError } from '../../lib/errors';
import type { SessionUser } from '../../types/app';

/**
 * A real bcrypt hash used when the submitted identifier matches nobody, so
 * login timing does not reveal whether an account exists (same trick as v1).
 */
const DUMMY_HASH = '$2b$12$Y.V2Nf0bAof1Vv0cVuXiBOlxo7rJRA/Nu0hYFCXNmW31C9F5Cq6Qm';

async function getSecuritySettings() {
  try {
    const settings = await prisma.settings.findUnique({ where: { id: 1 } });
    return {
      maxAttempts: settings?.loginMaxAttempts ?? 5,
      lockoutMinutes: settings?.loginLockoutMinutes ?? 15,
    };
  } catch {
    return { maxAttempts: 5, lockoutMinutes: 15 };
  }
}

export async function getRegistrationStatus() {
  const [userCount, settings] = await Promise.all([
    prisma.users.count(),
    prisma.settings.findUnique({ where: { id: 1 } }),
  ]);
  const isFirstUser = userCount === 0;
  return {
    isFirstUser,
    setupRequired: isFirstUser,
    // First-run admins come from /setup now, not the public register route.
    allowRegistration: !isFirstUser && settings?.allowRegistration === true,
  };
}

export function toSessionUser(user: {
  id: number;
  email: string;
  username: string | null;
  isAdmin: boolean;
  description: string | null;
}): SessionUser {
  return {
    id: user.id,
    email: user.email,
    username: user.username ?? '',
    isAdmin: user.isAdmin,
    description: user.description ?? '',
  };
}

export async function login(
  identifier: string,
  password: string,
  ipAddress: string | null,
  userAgent: string | null,
): Promise<SessionUser> {
  const { maxAttempts, lockoutMinutes } = await getSecuritySettings();
  const user = await prisma.users.findFirst({
    where: { OR: [{ email: identifier }, { username: identifier }] },
  });

  const validPassword = await Bun.password.verify(password, user?.password ?? DUMMY_HASH);

  if (user?.lockedUntil && user.lockedUntil > new Date()) {
    const waitMinutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000);
    throw new AppError(423, 'ACCOUNT_LOCKED', 'Account temporarily locked', { waitMinutes });
  }

  if (!user || !validPassword) {
    if (user) {
      const attempts = (user.loginAttempts ?? 0) + 1;
      await prisma.users.update({
        where: { id: user.id },
        data: {
          loginAttempts: attempts,
          lockedUntil:
            attempts >= maxAttempts
              ? new Date(Date.now() + lockoutMinutes * 60_000)
              : null,
        },
      });
    }
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid credentials');
  }

  await prisma.users.update({
    where: { id: user.id },
    data: { loginAttempts: 0, lockedUntil: null },
  });
  await prisma.loginHistory.create({
    data: { userId: user.id, ipAddress, userAgent },
  });

  return toSessionUser(user);
}

export async function register(input: {
  email: string;
  username: string;
  password: string;
}): Promise<void> {
  const { isFirstUser, allowRegistration } = await getRegistrationStatus();
  if (isFirstUser) {
    throw new AppError(409, 'SETUP_REQUIRED', 'Complete the first-run setup instead');
  }
  if (!allowRegistration) {
    throw new AppError(403, 'REGISTRATION_DISABLED', 'Registration is disabled');
  }

  const existing = await prisma.users.findFirst({
    where: { OR: [{ email: input.email }, { username: input.username }] },
  });
  if (existing) {
    throw new AppError(409, 'USER_EXISTS', 'Email or username is already in use');
  }

  await prisma.users.create({
    data: {
      email: input.email,
      username: input.username,
      password: await Bun.password.hash(input.password, {
        algorithm: 'bcrypt',
        cost: 12,
      }),
      description: 'No About Me',
      isAdmin: isFirstUser,
    },
  });
}
