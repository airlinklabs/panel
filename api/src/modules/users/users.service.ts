import { Prisma } from '@prisma/client';
import prisma from '../../db';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { emailPattern, passwordPattern, usernamePattern } from '../../lib/validation';

/** Fields safe to show in the admin user list. Never include password. */
export const publicUserSelect = {
  id: true,
  username: true,
  email: true,
  isAdmin: true,
  description: true,
  avatar: true,
  serverLimit: true,
  maxMemory: true,
  maxCpu: true,
  maxStorage: true,
  _count: { select: { servers: true } },
} as const;

export type CreateUserInput = {
  email?: unknown;
  username?: unknown;
  password?: unknown;
  description?: unknown;
  isAdmin?: unknown;
};

export type UpdateUserInput = {
  email?: unknown;
  username?: unknown;
  password?: unknown;
  description?: unknown;
  isAdmin?: unknown;
  serverLimit?: unknown;
  maxMemory?: unknown;
  maxCpu?: unknown;
  maxStorage?: unknown;
};

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw badRequest('MISSING_FIELD', { field });
  }
  return value.trim();
}

function optionalLimit(value: unknown, field: string, min: number, max: number): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw badRequest('INVALID_LIMIT', { field, min, max });
  }
  return parsed;
}

function toBoolean(value: unknown, fallback = false): boolean {
  if (value === undefined) return fallback;
  return value === true || value === 'true' || value === 'on' || value === '1';
}

async function countAdmins(): Promise<number> {
  return prisma.users.count({ where: { isAdmin: true } });
}

export function listUsers() {
  return prisma.users.findMany({ select: publicUserSelect, orderBy: { id: 'asc' } });
}

export function findUser(id: number) {
  return prisma.users.findUnique({ where: { id }, select: publicUserSelect });
}

export async function createUser(input: CreateUserInput) {
  const email = requiredText(input.email, 'email');
  const username = requiredText(input.username, 'username');
  const password = typeof input.password === 'string' ? input.password : '';

  if (!emailPattern.test(email)) throw badRequest('INVALID_EMAIL');
  if (!usernamePattern.test(username)) throw badRequest('INVALID_USERNAME');
  if (!passwordPattern.test(password)) throw badRequest('WEAK_PASSWORD');

  const existing = await prisma.users.findFirst({
    where: { OR: [{ email }, { username }] },
    select: { id: true },
  });
  if (existing) throw conflict('USER_EXISTS');

  const description = typeof input.description === 'string' && input.description.trim()
    ? input.description.trim()
    : 'No About Me';

  const created = await prisma.users.create({
    data: {
      email,
      username,
      description,
      isAdmin: toBoolean(input.isAdmin),
      password: await Bun.password.hash(password, { algorithm: 'bcrypt', cost: 12 }),
    },
    select: { id: true },
  });
  return findUser(created.id);
}

export async function updateUser(id: number, input: UpdateUserInput, actorId: number) {
  const target = await prisma.users.findUnique({
    where: { id },
    select: { id: true, isAdmin: true },
  });
  if (!target) throw notFound('USER_NOT_FOUND');

  const data: Prisma.UsersUpdateInput = {};

  if (input.email !== undefined) {
    const email = requiredText(input.email, 'email');
    if (!emailPattern.test(email)) throw badRequest('INVALID_EMAIL');
    const taken = await prisma.users.findFirst({ where: { email, NOT: { id } }, select: { id: true } });
    if (taken) throw conflict('EMAIL_IN_USE');
    data.email = email;
  }

  if (input.username !== undefined) {
    const username = requiredText(input.username, 'username');
    if (!usernamePattern.test(username)) throw badRequest('INVALID_USERNAME');
    const taken = await prisma.users.findFirst({ where: { username, NOT: { id } }, select: { id: true } });
    if (taken) throw conflict('USERNAME_IN_USE');
    data.username = username;
  }

  if (input.description !== undefined) {
    data.description = typeof input.description === 'string' ? input.description : '';
  }

  if (input.isAdmin !== undefined) {
    const isAdmin = toBoolean(input.isAdmin);
    if (target.isAdmin && !isAdmin) {
      if (id === actorId) throw conflict('CANNOT_REMOVE_OWN_ADMIN');
      if ((await countAdmins()) <= 1) throw conflict('LAST_ADMIN');
    }
    data.isAdmin = isAdmin;
  }

  if (input.password !== undefined && input.password !== '') {
    const password = typeof input.password === 'string' ? input.password : '';
    if (!passwordPattern.test(password)) throw badRequest('WEAK_PASSWORD');
    data.password = await Bun.password.hash(password, { algorithm: 'bcrypt', cost: 12 });
  }

  const serverLimit = optionalLimit(input.serverLimit, 'serverLimit', 0, 100);
  const maxMemory = optionalLimit(input.maxMemory, 'maxMemory', 128, 65_536);
  const maxCpu = optionalLimit(input.maxCpu, 'maxCpu', 10, 10_000);
  const maxStorage = optionalLimit(input.maxStorage, 'maxStorage', 1, 10_000);
  if (serverLimit !== undefined) data.serverLimit = serverLimit;
  if (maxMemory !== undefined) data.maxMemory = maxMemory;
  if (maxCpu !== undefined) data.maxCpu = maxCpu;
  if (maxStorage !== undefined) data.maxStorage = maxStorage;

  await prisma.users.update({ where: { id }, data });
  return findUser(id);
}

export async function deleteUser(id: number, actorId: number) {
  const target = await prisma.users.findUnique({
    where: { id },
    select: { id: true, isAdmin: true, _count: { select: { servers: true } } },
  });
  if (!target) throw notFound('USER_NOT_FOUND');
  if (id === actorId) throw conflict('CANNOT_DELETE_SELF');
  if (target.isAdmin && (await countAdmins()) <= 1) throw conflict('LAST_ADMIN');
  if (target._count.servers > 0) throw conflict('USER_HAS_SERVERS');

  await prisma.users.delete({ where: { id } });
}
