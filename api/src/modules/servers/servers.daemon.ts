import prisma from '../../db';
import { DaemonClient, daemonScheme, envRecord, type EnvValue, type InstallScript } from '../../lib/daemon';
import { badRequest, forbidden, notFound as notFoundError } from '../../lib/errors';
import type { SessionUser } from '../../types/app';
import { dockerVariantsFor } from './servers.create';
import { resolveInstallScripts } from '../images/versions.service';

/**
 * Internal-only read: includes node.key so it can sign daemon requests.
 * Handlers must map this to a public shape before responding.
 */
export const serverDaemonSelect = {
  UUID: true,
  name: true,
  Ports: true,
  Memory: true,
  Cpu: true,
  Storage: true,
  Variables: true,
  StartCommand: true,
  dockerImage: true,
  Installing: true,
  Suspended: true,
  ownerId: true,
  image: { select: { id: true, name: true, stop: true, dockerImages: true, scripts: true, info: true, variables: true } },
  node: {
    select: {
      id: true,
      name: true,
      address: true,
      port: true,
      sftpPort: true,
      key: true,
    },
  },
} as const;

export async function findServerDaemonContext(user: SessionUser, uuid: string) {
  const server = await prisma.server.findUnique({
    where: { UUID: uuid },
    select: serverDaemonSelect,
  });
  if (!server) return null;
  if (!user.isAdmin && server.ownerId !== user.id) return undefined;
  const scheme = await daemonScheme();
  return { server, node: server.node, daemon: new DaemonClient(server.node, scheme) };
}

/** Like findServerDaemonContext, but turns 403/404 into the standard API errors. */
export async function requireDaemonContext(user: SessionUser, uuid: string) {
  const context = await findServerDaemonContext(user, uuid);
  if (context === undefined) throw forbidden('SERVER_ACCESS_DENIED');
  if (context === null) throw notFoundError('SERVER_NOT_FOUND');
  return context;
}

function parseJson(value: string | null | undefined): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function selectedDockerImage(server: {
  dockerImage: string | null;
  image: { dockerImages: string | null };
}): string {
  const selected = parseJson(server.dockerImage);
  if (typeof selected === 'string' && selected.trim()) return selected.trim();
  if (selected && typeof selected === 'object' && !Array.isArray(selected)) {
    const images = Object.values(selected as Record<string, unknown>)
      .filter((value): value is string => typeof value === 'string' && value.trim() !== '');
    if (images.length > 0) return images[0].trim();
  }
  const variant = dockerVariantsFor(server.image.dockerImages)[0];
  if (variant) return variant.image;
  throw badRequest('DOCKER_IMAGE_MISSING');
}

function portEntries(server: { Ports: string }): Array<{ value: string; primary: boolean }> {
  const entries = parseJson(server.Ports);
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => {
    if (typeof entry === 'string' && entry.trim()) return [{ value: entry.trim(), primary: false }];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const raw = String((entry as { Port?: unknown }).Port ?? '').trim();
    if (!raw) return [];
    return [{ value: raw, primary: (entry as { primary?: unknown }).primary === true }];
  });
}

export function primaryPort(server: { Ports: string }): string | null {
  const entries = portEntries(server);
  const selected = entries.find((entry) => entry.primary) ?? entries[0];
  if (!selected) return null;
  const host = selected.value.split(':')[0];
  return /^\d+$/.test(host) ? host : null;
}

export function serverEnvValues(server: {
  Ports: string;
  Memory: number;
  Cpu: number;
  Variables: string | null;
}): Record<string, string> {
  const env: Record<string, string> = {};
  const variables = parseJson(server.Variables);
  if (Array.isArray(variables)) {
    for (const entry of variables) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const record = entry as Record<string, unknown>;
      const name = String(record.env_variable ?? record.env ?? '').trim();
      if (!name) continue;
      const value = record.value ?? record.default_value ?? '';
      env[name] = value === null || value === undefined ? '' : String(value);
    }
  }
  const port = primaryPort(server);
  if (port) env.SERVER_PORT = port;
  env.SERVER_MEMORY = String(server.Memory);
  env.SERVER_CPU = String(server.Cpu);
  return env;
}

export function buildStartConfig(server: {
  UUID: string;
  Ports: string;
  Memory: number;
  Cpu: number;
  Variables: string | null;
  StartCommand: string | null;
  dockerImage: string | null;
  image: { dockerImages: string | null };
}) {
  const ports = portEntries(server).map((entry) => entry.value).filter(Boolean);
  const env: Record<string, EnvValue> = serverEnvValues(server);

  return {
    id: server.UUID,
    image: selectedDockerImage(server),
    ports: ports.join(','),
    env: envRecord(env),
    Memory: server.Memory,
    Cpu: server.Cpu,
    StartCommand: server.StartCommand ?? '',
  };
}

/** Reads the installer scripts from an image row. Supports both the new url+fileName format and the legacy installation.script string format. */
export function installScripts(raw: string | null | undefined): InstallScript[] {
  const parsed = parseJson(raw);
  // Try the new url+fileName format first.
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { install?: unknown }).install)) {
    const list = (parsed as { install: unknown[] }).install;
    return list.flatMap((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
      const record = entry as Record<string, unknown>;
      const url = typeof record.url === 'string' ? record.url.trim() : '';
      const fileName = typeof record.fileName === 'string' ? record.fileName.trim() : '';
      if (!url || !fileName) return [];
      return [{ url, fileName, ALVKT: record.ALVKT === true }];
    });
  }
  // Fall back to the legacy installation.script string format.
  if (parsed && typeof parsed === 'object') {
    const installation = (parsed as any).installation;
    const script = installation && typeof installation === 'object' ? installation.script : null;
    if (typeof script !== 'string') return [];
    // Extract curl -Lo "fileName" "url" patterns (quoted or unquoted).
    const regex = /curl\s+-Lo\s+(?:"([^"]+)"|(\S+))\s+(?:"([^"]+)"|(\S+))/g;
    const matches: { fileName: string; url: string }[] = [];
    let m;
    while ((m = regex.exec(script)) !== null) {
      const fileName = m[1] || m[2];
      const url = m[3] || m[4];
      if (fileName && url) matches.push({ fileName, url });
    }
    if (matches.length === 0) return [];
    return matches.map((match) => ({ url: match.url, fileName: match.fileName, ALVKT: false }));
  }
  return [];
}

/**
 * Runs the image install scripts through the daemon and marks the server as
 * ready when that works. A failed or offline daemon leaves the server queued
 * so an admin can reinstall it later.
 */
export async function provisionServer(uuid: string): Promise<{ ok: boolean; error?: string }> {
  const server = await prisma.server.findUnique({
    where: { UUID: uuid },
    select: serverDaemonSelect,
  });
  if (!server) return { ok: false, error: 'SERVER_NOT_FOUND' };

  const daemon = new DaemonClient(server.node, await daemonScheme());
  const start = buildStartConfig(server);
  try {
    const scripts = await resolveInstallScripts(server.image.scripts, serverEnvValues(server));
    await daemon.install({
      id: server.UUID,
      image: start.image,
      env: start.env,
      scripts,
    });
    await prisma.server.update({
      where: { UUID: uuid },
      data: { Queued: false, Installing: false },
    });
    return { ok: true };
  } catch (error) {
    await prisma.server.update({ where: { UUID: uuid }, data: { Queued: false } }).catch(() => {});
    return { ok: false, error: error instanceof Error ? error.message : 'The daemon is unreachable.' };
  }
}
