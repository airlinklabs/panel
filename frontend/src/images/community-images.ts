import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The legacy image store cloned three git repositories on startup. v2 uses a
 * pinned catalog shipped with the frontend instead: it is deterministic, needs
 * no network at request time, and each entry carries a Pterodactyl egg that can
 * be handed straight to POST /api/images/import.
 */
export type CommunitySource = {
  id: string;
  label: string;
  url: string;
};

export type CommunityDockerImage = {
  label: string;
  image: string;
};

export type CommunityVariable = {
  name: string;
  env: string;
};

export type CommunityImage = {
  id: string;
  name: string;
  group: string;
  category: string;
  description: string;
  readme: string;
  author: string;
  sourceUrl?: string;
  dockerImages: CommunityDockerImage[];
  variables: CommunityVariable[];
  egg: Record<string, unknown>;
};

export type CommunityImageCatalog = {
  updatedAt: string;
  description: string;
  sources: CommunitySource[];
  images: CommunityImage[];
};

export type CommunityImagesResult = {
  catalog: CommunityImageCatalog;
  error: string | null;
};

const CATALOG_PATH = path.resolve(
  fileURLToPath(new URL('../../public/images/community-images.json', import.meta.url)),
);

const emptyCatalog: CommunityImageCatalog = {
  updatedAt: '',
  description: '',
  sources: [],
  images: [],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function asText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function normalizeImage(value: unknown): CommunityImage | null {
  if (!isRecord(value) || !isRecord(value.egg)) return null;
  const id = asText(value.id);
  const name = asText(value.name);
  if (!id || !name) return null;

  return {
    id,
    name,
    group: asText(value.group, 'Uncategorized'),
    category: asText(value.category, 'Generic'),
    description: asText(value.description),
    readme: asText(value.readme, asText(value.description)),
    author: asText(value.author, 'Pterodactyl community'),
    sourceUrl: asText(value.sourceUrl) || undefined,
    dockerImages: Array.isArray(value.dockerImages)
      ? value.dockerImages
          .filter(isRecord)
          .map((entry) => ({ label: asText(entry.label, 'Docker'), image: asText(entry.image) }))
          .filter((entry) => !!entry.image)
      : [],
    variables: Array.isArray(value.variables)
      ? value.variables
          .filter(isRecord)
          .map((entry) => ({ name: asText(entry.name, asText(entry.env)), env: asText(entry.env) }))
          .filter((entry) => !!entry.env)
      : [],
    egg: value.egg,
  };
}

/** Reads and lightly validates the pinned catalog; a bad file yields a UI error, not a crash. */
export async function loadCommunityImages(): Promise<CommunityImagesResult> {
  try {
    const file = Bun.file(CATALOG_PATH);
    if (!(await file.exists())) {
      return { catalog: emptyCatalog, error: 'The community image catalog is missing.' };
    }

    const raw: unknown = await file.json();
    if (!isRecord(raw) || !Array.isArray(raw.images)) {
      return { catalog: emptyCatalog, error: 'The community image catalog has an invalid format.' };
    }

    const images = raw.images.map(normalizeImage).filter((entry): entry is CommunityImage => !!entry);
    return {
      catalog: {
        updatedAt: asText(raw.updatedAt),
        description: asText(raw.description),
        sources: Array.isArray(raw.sources)
          ? raw.sources.filter(isRecord).map((entry) => ({
              id: asText(entry.id),
              label: asText(entry.label, asText(entry.id)),
              url: asText(entry.url),
            }))
          : [],
        images,
      },
      error: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown catalog error';
    return { catalog: emptyCatalog, error: message };
  }
}

/** Hidden form value for the existing Pterodactyl-import API. */
export function eggJson(image: CommunityImage): string {
  return JSON.stringify(image.egg);
}
