import { Prisma } from '@prisma/client';
import prisma from '../../db';
import { AppError, badRequest, notFound } from '../../lib/errors';
import { requireString } from '../../lib/validation';
import type { SessionUser } from '../../types/app';
import { serverSelect } from './servers.service';
import { latestVersionForImage } from '../images/versions.service';

/** Creation payloads are deliberately close to the legacy form field names. */
export type CreateServerInput = {
  name?: unknown;
  description?: unknown;
  nodeId?: unknown;
  imageId?: unknown;
  dockerImage?: unknown;
  Memory?: unknown;
  Cpu?: unknown;
  Storage?: unknown;
  ownerId?: unknown;
  port?: unknown;
  variables?: unknown;
  allowStartupEdit?: unknown;
};

export type DockerVariant = { label: string; image: string };

export type ImageVariable = {
  env: string;
  name: string;
  description: string;
  defaultValue: string;
  required: boolean;
  fieldType: string;
};

export type CreationLimits = {
  /** null means the admin is bypassing the per-user server count guard. */
  serverLimit: number | null;
  currentServers: number;
  remaining: number | null;
  maxMemory: number;
  maxCpu: number;
  maxStorage: number;
};

type CreationSettings = {
  allowUserCreateServer: boolean;
  defaultServerLimit: number;
  defaultMaxMemory: number;
  defaultMaxCpu: number;
  defaultMaxStorage: number;
};

type UserLimits = {
  id: number;
  serverLimit: number | null;
  maxMemory: number | null;
  maxCpu: number | null;
  maxStorage: number | null;
};

const userLimitSelect = {
  id: true,
  serverLimit: true,
  maxMemory: true,
  maxCpu: true,
  maxStorage: true,
} as const;

const settingsSelect = {
  allowUserCreateServer: true,
  defaultServerLimit: true,
  defaultMaxMemory: true,
  defaultMaxCpu: true,
  defaultMaxStorage: true,
} as const;

export async function readCreationSettings(): Promise<CreationSettings | null> {
  return prisma.settings.findUnique({ where: { id: 1 }, select: settingsSelect });
}

function toId(value: unknown, field: string): number {
  const id = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('INVALID_ID', { field });
  return id;
}

export async function getCreationLimits(actor: SessionUser, targetId?: number): Promise<CreationLimits> {
  const [actorRow, targetRow] = await Promise.all([
    prisma.users.findUnique({ where: { id: actor.id }, select: userLimitSelect }),
    targetId === undefined
      ? Promise.resolve(null)
      : prisma.users.findUnique({ where: { id: targetId }, select: userLimitSelect }),
  ]);
  if (!actorRow) throw notFound('USER_NOT_FOUND');
  if (targetId !== undefined && !targetRow) throw notFound('USER_NOT_FOUND');

  const owner: UserLimits = actor.isAdmin ? (targetRow ?? actorRow) : actorRow;
  const settings = await readCreationSettings();

  const serverLimit = owner.serverLimit ?? settings?.defaultServerLimit ?? 0;
  const currentServers = await prisma.server.count({ where: { ownerId: owner.id } });

  return {
    serverLimit: actor.isAdmin ? null : serverLimit,
    currentServers,
    remaining: actor.isAdmin ? null : Math.max(0, serverLimit - currentServers),
    maxMemory: Math.max(128, owner.maxMemory ?? settings?.defaultMaxMemory ?? 512),
    maxCpu: Math.max(50, owner.maxCpu ?? settings?.defaultMaxCpu ?? 100),
    maxStorage: Math.max(1, owner.maxStorage ?? settings?.defaultMaxStorage ?? 5),
  };
}

function assertCanCreate(
  actor: SessionUser,
  settings: CreationSettings | null,
  limits: CreationLimits,
): void {
  if (actor.isAdmin) return; // Admin creation is an explicit override of user gating.
  if (!settings?.allowUserCreateServer) {
    throw new AppError(403, 'SERVER_CREATION_DISABLED', 'Server creation is not enabled.');
  }
  if (limits.serverLimit === 0 || limits.remaining === 0) {
    throw new AppError(
      403,
      'SERVER_LIMIT_REACHED',
      limits.serverLimit === 0
        ? 'You are not allowed to create servers.'
        : `You have reached your server limit of ${limits.serverLimit}.`,
    );
  }
}

function boundedInt(value: unknown, field: string, min: number, max: number, code: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new AppError(400, code, `${field} must be between ${min} and ${max}.`, { field, min, max });
  }
  return parsed;
}

function parseDockerVariants(raw: string | null | undefined): DockerVariant[] {
  const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
  const entries: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? Object.entries(parsed as Record<string, unknown>).map(([label, image]) => ({ [label]: image }))
      : [];

  const variants: DockerVariant[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    for (const [label, image] of Object.entries(entry as Record<string, unknown>)) {
      if (!label.trim() || typeof image !== 'string' || image.trim() === '') continue;
      variants.push({ label: label.trim(), image: image.trim() });
    }
  }
  return variants;
}

export function dockerVariantsFor(raw: string | null | undefined): DockerVariant[] {
  try {
    return parseDockerVariants(raw);
  } catch {
    throw badRequest('INVALID_IMAGE_DOCKER', { field: 'dockerImages' });
  }
}

function rawVariables(raw: string | null | undefined): Record<string, unknown>[] {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw || '[]');
    } catch {
      // Legacy creation tolerated broken variable JSON by storing an empty list.
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (entry): entry is Record<string, unknown> =>
      !!entry && typeof entry === 'object' && !Array.isArray(entry),
  );
}

export function imageVariablesFor(raw: string | null | undefined): ImageVariable[] {
  return rawVariables(raw).map((entry) => {
    const env = variableEnv(entry);
    const rules = Array.isArray(entry.rules) ? entry.rules.map(String) : [];
    return {
      env,
      name: String(entry.name ?? env),
      description: String(entry.description ?? ''),
      defaultValue: stringValue(entry.default_value ?? entry.value),
      required: rules.includes('required') || entry.required === true,
      fieldType: String(entry.field_type ?? entry.type ?? 'text'),
    };
  }).filter((variable) => variable.env !== '');
}

function variableEnv(entry: Record<string, unknown>): string {
  return String(entry.env_variable ?? entry.env ?? '').trim();
}

function stringValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  return String(value);
}

function submittedVariableValues(input: unknown): Map<string, unknown> {
  let parsed: unknown = input;
  if (typeof input === 'string') {
    if (input.trim() === '') return new Map();
    try {
      parsed = JSON.parse(input);
    } catch {
      throw badRequest('INVALID_VARIABLES');
    }
  }

  const values = new Map<string, unknown>();
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const env = variableEnv(entry as Record<string, unknown>);
      if (env && 'value' in (entry as Record<string, unknown>)) {
        values.set(env, (entry as Record<string, unknown>).value);
      }
    }
  } else if (parsed && typeof parsed === 'object') {
    for (const [env, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (env.trim()) values.set(env.trim(), value);
    }
  }
  return values;
}

function mergeVariables(raw: string | null | undefined, submitted: unknown): Record<string, unknown>[] {
  const values = submittedVariableValues(submitted);
  return rawVariables(raw).map((entry) => {
    const env = variableEnv(entry);
    const value = values.has(env) ? values.get(env) : (entry.value ?? entry.default_value ?? '');
    return { ...entry, value };
  });
}

function primaryPort(value: unknown): number {
  const text = stringValue(value).trim();
  const match = text.match(/^(\d+)(?::\d+)?$/);
  if (!match) throw badRequest('INVALID_PORT');
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw badRequest('INVALID_PORT');
  return port;
}

/** Allocated ports are stored as JSON on the node, matching v1 and the v2 node form. */
export function allocatedPortsFor(raw: string | null | undefined): number[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(Number)
      .filter((port) => Number.isInteger(port) && port >= 1024 && port <= 65535);
  } catch {
    return [];
  }
}

export async function freePortsForNode(nodeId: number) {
  const node = await prisma.node.findUnique({
    where: { id: nodeId },
    select: { id: true, allocatedPorts: true },
  });
  if (!node) throw notFound('NODE_NOT_FOUND');

  const allocated = allocatedPortsFor(node.allocatedPorts);
  const used = new Set<number>();
  const servers = await prisma.server.findMany({ where: { nodeId }, select: { Ports: true } });
  for (const server of servers) {
    try {
      const entries: unknown = JSON.parse(server.Ports);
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
      // Older rows may hold a non-JSON string; ignore them like v1 does.
    }
  }

  return { allocated, used: [...used], free: allocated.filter((port) => !used.has(port)) };
}

function toBoolean(value: unknown): boolean {
  return value === true || value === 'true' || value === 'on' || value === '1';
}

/**
 * DB-only creation. The daemon install call stays in the legacy panel until the
 * v2 HMAC client exists; the new row keeps Queued/Installing at their defaults
 * so a future worker can pick it up without a second migration.
 */
export async function createServer(actor: SessionUser, input: CreateServerInput) {
  const name = requireString(input.name, 'name');
  if (name.length > 64) throw badRequest('INVALID_SERVER_NAME', { field: 'name', max: 64 });

  const descriptionInput = input.description === undefined || input.description === null
    ? ''
    : String(input.description).trim();
  const description = descriptionInput.slice(0, 128) || null;

  const nodeId = toId(input.nodeId, 'nodeId');
  const imageId = toId(input.imageId, 'imageId');
  const ownerId = actor.isAdmin && input.ownerId !== undefined && input.ownerId !== ''
    ? toId(input.ownerId, 'ownerId')
    : actor.id;

  const settings = await readCreationSettings();
  const limits = await getCreationLimits(actor, actor.isAdmin ? ownerId : undefined);
  assertCanCreate(actor, settings, limits);

  const memory = boundedInt(input.Memory, 'Memory', 128, limits.maxMemory, 'INVALID_MEMORY');
  const cpu = boundedInt(input.Cpu, 'Cpu', 50, limits.maxCpu, 'INVALID_CPU');
  const storage = boundedInt(input.Storage, 'Storage', 1, limits.maxStorage, 'INVALID_STORAGE');

  const image = await prisma.images.findUnique({
    where: { id: imageId },
    select: { id: true, name: true, dockerImages: true, startup: true, variables: true, info: true },
  });
  if (!image) throw notFound('IMAGE_NOT_FOUND');

  // New servers start on the latest live version when the image has version metadata.
  let latest: Awaited<ReturnType<typeof latestVersionForImage>> = null;
  try {
    latest = await latestVersionForImage(image);
  } catch {
    latest = null;
  }

  return prisma.$transaction(async (tx) => {
    const node = await tx.node.findUnique({
      where: { id: nodeId },
      select: { id: true, allocatedPorts: true },
    });
    if (!node) throw notFound('NODE_NOT_FOUND');

    const allocated = allocatedPortsFor(node.allocatedPorts);
    const used = new Set<number>();
    const existing = await tx.server.findMany({ where: { nodeId }, select: { Ports: true } });
    for (const server of existing) {
      try {
        const entries: unknown = JSON.parse(server.Ports);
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
        // Ignore malformed legacy port rows, same as the node editor.
      }
    }

    let port: number;
    if (actor.isAdmin && input.port !== undefined && input.port !== null && input.port !== '') {
      port = primaryPort(input.port);
      if (!allocated.includes(port)) {
        throw badRequest('PORT_NOT_ALLOCATED', { port });
      }
      if (used.has(port)) {
        throw new AppError(409, 'PORT_UNAVAILABLE', `Port ${port} is already in use on this node.`);
      }
    } else {
      port = allocated.find((candidate) => !used.has(candidate)) ?? -1;
      if (port === -1) {
        throw new AppError(503, 'NO_AVAILABLE_PORTS', 'No available ports on the selected node.');
      }
    }

    const variants = dockerVariantsFor(image.dockerImages);
    // `dockerImage` is optional: when omitted, use the latest version image or
    // the image's first variant so simple clients only need name, node and image.
    const requestedLabel = typeof input.dockerImage === 'string' ? input.dockerImage.trim() : '';
    const variant = requestedLabel
      ? variants.find((entry) => entry.label === requestedLabel)
      : (latest?.dockerImage ?? variants[0]);
    if (!variant) {
      throw badRequest('DOCKER_VARIANT_NOT_FOUND', { field: 'dockerImage', label: requestedLabel });
    }

    const startup = typeof image.startup === 'string' ? image.startup.trim() : '';
    if (!startup) throw new AppError(500, 'IMAGE_STARTUP_MISSING', 'Image has no startup command.');

    let baseVariables = rawVariables(image.variables);
    if (latest?.variables) {
      const latestVariables = latest.variables;
      baseVariables = baseVariables.map((entry) => {
        const env = variableEnv(entry);
        return env && env in latestVariables ? { ...entry, value: latestVariables[env] } : entry;
      });
    }
    const variables = actor.isAdmin
      ? mergeVariables(JSON.stringify(baseVariables), input.variables)
      : baseVariables;

    const data: Prisma.ServerUncheckedCreateInput = {
      name,
      description,
      ownerId,
      nodeId,
      imageId,
      Ports: JSON.stringify([{ Port: `${port}:${port}`, primary: true }]),
      Memory: memory,
      Cpu: cpu,
      Storage: storage,
      Variables: JSON.stringify(variables),
      StartCommand: startup,
      dockerImage: JSON.stringify({ [variant.label]: variant.image }),
      allowStartupEdit: actor.isAdmin && toBoolean(input.allowStartupEdit),
    };

    return tx.server.create({ data, select: serverSelect });
  });
}
