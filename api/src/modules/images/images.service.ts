import { Prisma } from '@prisma/client';
import prisma from '../../db';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { metaWithIcon, pictureForImage } from './image-cover';

/**
 * Admin Images are the server-creation templates (the legacy panel called the
 * same rows eggs). The database keeps each complex field as a JSON string so
 * v1 and v2 can share the same database during the migration.
 */
export const imageSelect = {
  id: true,
  UUID: true,
  name: true,
  description: true,
  author: true,
  authorName: true,
  createdAt: true,
  meta: true,
  dockerImages: true,
  startup: true,
  stop: true,
  startup_done: true,
  config_files: true,
  info: true,
  scripts: true,
  variables: true,
  _count: { select: { servers: true } },
} as const;

export type ImageInput = Record<string, unknown>;

type StoredFields = {
  name: string;
  description: string;
  author: string;
  authorName: string;
  startup: string;
  stop: string;
  startup_done: string;
  config_files: string;
  meta: string;
  dockerImages: string;
  info: string;
  scripts: string;
  variables: string;
};

const defaults: StoredFields = {
  name: '',
  description: '',
  author: '',
  authorName: '',
  startup: '',
  stop: 'stop',
  startup_done: '',
  config_files: '{}',
  meta: '{"version":"AL_V1"}',
  dockerImages: '[]',
  info: '{"features":[]}',
  scripts: '{}',
  variables: '[]',
};

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw badRequest('MISSING_FIELD', { field });
  }
  return value.trim();
}

function text(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  return String(value).trim();
}

function parseJson(value: unknown, field: string): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    throw badRequest('INVALID_IMAGE_JSON', { field });
  }
}

type ExistingFields = Partial<Record<keyof StoredFields, string | null | undefined>>;

function supplied(value: unknown, existing: string | null | undefined, fallback: string): unknown {
  if (value === undefined || value === null || value === '') return existing ?? fallback;
  return value;
}

function normalizeObject(value: unknown, field: string, fallback: string): string {
  const parsed = parseJson(value, field);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw badRequest('INVALID_IMAGE_JSON', { field });
  }
  return JSON.stringify(parsed);
}

function normalizeArray(value: unknown, field: string, fallback: string): string {
  const parsed = parseJson(value, field);
  if (!Array.isArray(parsed)) throw badRequest('INVALID_IMAGE_JSON', { field });
  return JSON.stringify(parsed);
}

/**
 * Stored form is an array of one-key objects (v1 compatibility), but imports
 * and textareas may use a simple `{ label: image }` map.
 */
function normalizeDockerImages(value: unknown, field = 'dockerImages'): string {
  const parsed = parseJson(value, field);
  const entries = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? Object.entries(parsed as Record<string, unknown>).map(([label, image]) => ({ [label]: image }))
      : null;

  if (!entries) throw badRequest('INVALID_DOCKER_IMAGES', { field });

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw badRequest('INVALID_DOCKER_IMAGES', { field });
    }
    for (const [label, image] of Object.entries(entry as Record<string, unknown>)) {
      if (!label.trim() || typeof image !== 'string' || image.trim() === '') {
        throw badRequest('INVALID_DOCKER_IMAGES', { field });
      }
    }
  }

  return JSON.stringify(entries);
}

/** config_files can legitimately be a raw file string from a Pterodactyl egg. */
function normalizeConfigFiles(value: unknown, field: string, fallback: string): string {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function buildFields(input: ImageInput, existing?: ExistingFields): StoredFields {
  const get = (key: keyof StoredFields) => supplied(input[key], existing?.[key], defaults[key]);

  // `icon` is an optional custom cover URL kept inside the meta JSON.
  const baseMeta = normalizeObject(get('meta'), 'meta', defaults.meta);
  const meta = typeof input.icon === 'string' ? metaWithIcon(baseMeta, input.icon) : baseMeta;

  return {
    name: requiredText(get('name'), 'name'),
    startup: requiredText(get('startup'), 'startup'),
    description: text(get('description')),
    author: text(get('author')),
    authorName: text(get('authorName')),
    stop: text(get('stop'), defaults.stop) || defaults.stop,
    startup_done: text(get('startup_done')),
    config_files: normalizeConfigFiles(get('config_files'), 'config_files', defaults.config_files),
    meta,
    dockerImages: normalizeDockerImages(get('dockerImages'), 'dockerImages'),
    info: normalizeObject(get('info'), 'info', defaults.info),
    scripts: normalizeObject(get('scripts'), 'scripts', defaults.scripts),
    variables: normalizeArray(get('variables'), 'variables', defaults.variables),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

function isPterodactylEgg(raw: Record<string, unknown>): boolean {
  const meta = raw.meta;
  return isRecord(meta) && meta.version === 'PTDL_v2';
}

/** Parses either `{ json: "<egg>" }` from the UI or a raw JSON object body. */
export function parseImportBody(body: ImageInput): Record<string, unknown> {
  const candidate = body.json ?? body.image ?? body;
  const raw = typeof candidate === 'string' ? parseJson(candidate, 'json') : candidate;
  if (!isRecord(raw)) throw badRequest('INVALID_BODY');
  return raw;
}

/** Keeps the legacy validation essentials without over-validating egg subobjects. */
export function normalizeImport(raw: Record<string, unknown>): StoredFields {
  const errors: string[] = [];
  if (!raw.name) errors.push('name is required');
  if (!raw.startup) errors.push('startup command is required');

  if (isPterodactylEgg(raw)) {
    const docker = raw.docker_images;
    if (!isRecord(docker)) errors.push('docker_images must be an object');
    if (errors.length > 0) throw badRequest('INVALID_IMAGE', { errors });

    const config = isRecord(raw.config) ? raw.config : {};
    const startupConfig = isRecord(config.startup) ? config.startup : {};
    const meta = isRecord(raw.meta) ? raw.meta : {};
    const scripts = isRecord(raw.scripts) ? raw.scripts : {};
    const installation = isRecord(scripts.installation) ? scripts.installation : null;

    return buildFields({
      name: raw.name,
      description: raw.description ?? '',
      author: raw.author ?? '',
      authorName: raw.authorName ?? raw.author ?? '',
      startup: raw.startup,
      stop: typeof config.stop === 'string' ? config.stop : defaults.stop,
      startup_done: typeof startupConfig.done === 'string' ? startupConfig.done : '',
      config_files: config.files ?? {},
      meta: { ...meta, source: 'pterodactyl' },
      dockerImages: docker,
      info: {
        features: stringArray(raw.features),
        file_denylist: stringArray(raw.file_denylist),
      },
      scripts: installation
        ? {
            installation: {
              script: String(installation.script ?? ''),
              container: String(installation.container ?? 'alpine:3.18'),
              entrypoint: String(installation.entrypoint ?? 'bash'),
            },
          }
        : {},
      variables: Array.isArray(raw.variables) ? raw.variables : [],
    });
  }

  const docker = raw.dockerImages ?? raw.docker_images;
  if (docker === undefined || docker === null || docker === '') {
    errors.push('docker images are required');
  }
  if (errors.length > 0) throw badRequest('INVALID_IMAGE', { errors });

  return buildFields({ ...raw, dockerImages: docker });
}

type CoverFields = { name: string | null; meta: string | null };

/** Adds the cover picture (custom `meta.icon`, else the bundled game cover). */
function withIcon<T extends CoverFields>(image: T): T & { icon: string | null } {
  return { ...image, icon: pictureForImage(image) };
}

export async function listImages() {
  const rows = await prisma.images.findMany({ select: imageSelect, orderBy: { createdAt: 'desc' } });
  return rows.map(withIcon);
}

export async function findImage(id: number) {
  const image = await prisma.images.findUnique({ where: { id }, select: imageSelect });
  return image ? withIcon(image) : image;
}

export async function createImage(input: ImageInput) {
  const created = await prisma.images.create({
    data: buildFields(input) as Prisma.ImagesUncheckedCreateInput,
    select: { id: true },
  });
  return findImage(created.id);
}

export async function importImage(body: ImageInput) {
  const created = await prisma.images.create({
    data: normalizeImport(parseImportBody(body)) as Prisma.ImagesUncheckedCreateInput,
    select: { id: true },
  });
  return findImage(created.id);
}

export async function updateImage(id: number, input: ImageInput) {
  const existing = await prisma.images.findUnique({ where: { id }, select: imageSelect });
  if (!existing) throw notFound('IMAGE_NOT_FOUND');

  await prisma.images.update({ where: { id }, data: buildFields(input, existing) });
  return findImage(id);
}

export async function deleteImage(id: number) {
  const image = await prisma.images.findUnique({
    where: { id },
    select: { id: true, name: true, _count: { select: { servers: true } } },
  });
  if (!image) throw notFound('IMAGE_NOT_FOUND');
  if (image._count.servers > 0) throw conflict('IMAGE_HAS_SERVERS');

  await prisma.images.delete({ where: { id } });
}

/** Legacy rows may hold invalid JSON; export must still produce a usable egg. */
function safeParse(value: string | null | undefined, fallback: unknown): unknown {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function dockerImageMap(value: string | null | undefined): Record<string, string> {
  const parsed = safeParse(value, []);
  const result: Record<string, string> = {};
  const entries = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed)
      ? [parsed]
      : [];

  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    for (const [label, image] of Object.entries(entry)) {
      if (typeof image === 'string') result[label] = image;
    }
  }
  return result;
}

/** Pterodactyl-shaped export, matching the legacy `/admin/images/export/:id`. */
export async function exportImage(id: number) {
  const image = await findImage(id);
  if (!image) throw notFound('IMAGE_NOT_FOUND');

  const meta = safeParse(image.meta, {});
  const scripts = safeParse(image.scripts, {});

  return {
    _comment: 'DO NOT EDIT: FILE GENERATED AUTOMATICALLY BY AIRLINK',
    meta: { ...(isRecord(meta) ? meta : {}), version: 'PTDL_v2' },
    name: image.name ?? '',
    description: image.description ?? '',
    author: image.author ?? '',
    startup: image.startup ?? '',
    config: {
      files: safeParse(image.config_files, {}),
      startup: { done: image.startup_done ?? '' },
      logs: {},
      stop: image.stop || defaults.stop,
    },
    docker_images: dockerImageMap(image.dockerImages),
    variables: safeParse(image.variables, []),
    scripts: {
      installation: isRecord(scripts) ? (scripts.installation ?? null) : null,
    },
  };
}
