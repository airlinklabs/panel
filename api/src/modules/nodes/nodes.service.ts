import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import prisma from '../../db';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { requireString } from '../../lib/validation';

/** Node.key and SFTP details stay out of every v2 response. */
export const nodeSelect = {
  id: true,
  name: true,
  address: true,
  port: true,
  ram: true,
  cpu: true,
  disk: true,
  createdAt: true,
  allocatedPorts: true,
  sftpPort: true,
  _count: { select: { servers: true } },
} as const;

export type CreateNodeInput = {
  name?: unknown;
  ram?: unknown;
  cpu?: unknown;
  disk?: unknown;
  address?: unknown;
  port?: unknown;
};

export type UpdateNodeInput = CreateNodeInput & {
  allocatedPorts?: unknown;
};

const addressPattern = /^(localhost|(?:\d{1,3}\.){3}\d{1,3}|(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,})$/;

type NodeFields = {
  name: string;
  ram: number;
  cpu: number;
  disk: number;
  address: string;
  port: number;
};

function positiveNumber(value: unknown, field: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw badRequest('INVALID_NODE_RESOURCE', { field });
  }
  return parsed;
}

function validateFields(input: CreateNodeInput): NodeFields {
  const name = requireString(input.name, 'name');
  if (name.length < 3 || name.length > 50) throw badRequest('INVALID_NODE_NAME');

  const ram = positiveNumber(input.ram, 'ram');
  const cpu = positiveNumber(input.cpu, 'cpu');
  const disk = positiveNumber(input.disk, 'disk');

  const address = requireString(input.address, 'address');
  if (!addressPattern.test(address)) throw badRequest('INVALID_NODE_ADDRESS');

  const port = Number(input.port);
  if (!Number.isInteger(port) || port < 1025 || port > 65535) {
    throw badRequest('INVALID_NODE_PORT');
  }

  return { name, ram, cpu, disk, address, port };
}

export function parseAllocatedPorts(value: unknown): number[] {
  if (value === undefined) return [];
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!Array.isArray(parsed)) throw badRequest('INVALID_ALLOCATED_PORTS');
  const ports = parsed.map((entry) => Number(entry));
  if (ports.some((port) => !Number.isInteger(port) || port < 1024 || port > 65535)) {
    throw badRequest('INVALID_ALLOCATED_PORTS');
  }
  return [...new Set(ports)];
}

async function portsInUse(nodeId: number): Promise<Set<number>> {
  const servers = await prisma.server.findMany({
    where: { nodeId },
    select: { Ports: true },
  });
  const used = new Set<number>();
  for (const server of servers) {
    try {
      const entries = JSON.parse(server.Ports);
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        const raw = typeof entry === 'string'
          ? entry
          : entry && typeof entry === 'object' && 'Port' in entry
            ? String((entry as { Port: unknown }).Port)
            : '';
        const port = Number(raw.split(':')[0]);
        if (Number.isInteger(port) && port >= 1024 && port <= 65535) used.add(port);
      }
    } catch {
      // Older rows may hold a non-JSON string; nothing we can safely parse.
    }
  }
  return used;
}

export function listNodes() {
  return prisma.node.findMany({ select: nodeSelect, orderBy: { id: 'asc' } });
}

export function findNode(id: number) {
  return prisma.node.findUnique({ where: { id }, select: nodeSelect });
}

/**
 * The key is returned only from this create call so the UI can show one-time
 * daemon setup commands. Every other node read intentionally omits it.
 */
export async function createNode(input: CreateNodeInput) {
  const fields = validateFields(input);
  const key = randomBytes(32).toString('hex');
  const created = await prisma.node.create({
    data: { ...fields, key, allocatedPorts: '[]' },
    select: { id: true },
  });
  const node = await findNode(created.id);
  return node ? { ...node, key } : null;
}

export async function updateNode(id: number, input: UpdateNodeInput) {
  const existing = await prisma.node.findUnique({
    where: { id },
    select: { id: true, allocatedPorts: true },
  });
  if (!existing) throw notFound('NODE_NOT_FOUND');

  const fields = validateFields(input);
  const ports = parseAllocatedPorts(input.allocatedPorts);

  if (input.allocatedPorts !== undefined) {
    let previousPorts: number[] = [];
    try {
      previousPorts = parseAllocatedPorts(existing.allocatedPorts ?? '[]');
    } catch {
      previousPorts = [];
    }
    const used = await portsInUse(id);
    const next = new Set(ports);
    const droppedInUse = previousPorts.filter((port) => used.has(port) && !next.has(port));
    if (droppedInUse.length > 0) {
      throw new AppError(409, 'PORT_IN_USE', 'Some allocated ports are still used by servers', { ports: droppedInUse });
    }
  }

  const data: Prisma.NodeUpdateInput = {
    ...fields,
    ...(input.allocatedPorts !== undefined ? { allocatedPorts: JSON.stringify(ports) } : {}),
  };
  await prisma.node.update({ where: { id }, data });
  return findNode(id);
}

const nodeKeyPattern = /^[A-Za-z0-9._-]{16,128}$/;

/** Current daemon key for one node. */
export async function getNodeKey(id: number): Promise<string> {
  const node = await prisma.node.findUnique({ where: { id }, select: { key: true } });
  if (!node) throw notFound('NODE_NOT_FOUND');
  return node.key;
}

/**
 * Replace the daemon key of a node. An empty value generates a new random key.
 * The new key is returned once so the UI can show it and rebuild the setup
 * commands; the node stays offline until its daemon uses the new key.
 */
export async function setNodeKey(id: number, raw?: unknown) {
  const existing = await prisma.node.findUnique({ where: { id }, select: { id: true } });
  if (!existing) throw notFound('NODE_NOT_FOUND');

  let key: string | null = null;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const text = String(raw).trim();
    if (!nodeKeyPattern.test(text)) {
      throw badRequest('INVALID_NODE_KEY', { hint: 'Use 16 to 128 characters: letters, digits, dot, dash or underscore.' });
    }
    key = text;
  }
  const nextKey = key ?? randomBytes(32).toString('hex');
  await prisma.node.update({ where: { id }, data: { key: nextKey } });
  const node = await findNode(id);
  return node ? { ...node, key: nextKey } : null;
}

export async function deleteNode(id: number, deleteServers = false) {
  const node = await prisma.node.findUnique({
    where: { id },
    select: { id: true, _count: { select: { servers: true } } },
  });
  if (!node) throw notFound('NODE_NOT_FOUND');
  if (node._count.servers > 0 && !deleteServers) throw conflict('NODE_HAS_SERVERS');

  if (deleteServers) {
    await prisma.server.deleteMany({ where: { nodeId: id } });
  }
  await prisma.node.delete({ where: { id } });
}
