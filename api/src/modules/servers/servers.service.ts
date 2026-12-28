import prisma from '../../db';
import type { SessionUser } from '../../types/app';

/** Shared read shape for the UI and the key-based v1 API. */
export const serverSelect = {
  id: true,
  UUID: true,
  name: true,
  description: true,
  Ports: true,
  Memory: true,
  Cpu: true,
  Storage: true,
  Installing: true,
  Suspended: true,
  ownerId: true,
  nodeId: true,
  imageId: true,
  StartCommand: true,
  allowStartupEdit: true,
  createdAt: true,
  owner: { select: { id: true, username: true, email: true } },
  node: { select: { id: true, name: true, address: true, port: true } },
} as const;

/** Admins see every server; users see only what they own (subusers come in phase 5). */
export function listServersFor(user: SessionUser) {
  return prisma.server.findMany({
    where: user.isAdmin ? {} : { ownerId: user.id },
    select: serverSelect,
    orderBy: { id: 'desc' },
  });
}

/** Extra fields for the authenticated server workspace; still excludes node.key. */
export const serverWorkspaceSelect = {
  ...serverSelect,
  Variables: true,
  StartCommand: true,
  dockerImage: true,
  allowStartupEdit: true,
  image: { select: { id: true, name: true, dockerImages: true, variables: true, info: true } },
} as const;

export async function findServerFor(user: SessionUser, uuid: string) {
  const server = await prisma.server.findUnique({
    where: { UUID: uuid },
    select: serverSelect,
  });
  if (!server) return null;
  if (!user.isAdmin && server.ownerId !== user.id) return undefined; // 403
  return server;
}

export async function findWorkspaceServerFor(user: SessionUser, uuid: string) {
  const server = await prisma.server.findUnique({
    where: { UUID: uuid },
    select: serverWorkspaceSelect,
  });
  if (!server) return null;
  if (!user.isAdmin && server.ownerId !== user.id) return undefined; // 403
  return server;
}
