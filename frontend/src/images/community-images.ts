import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The community store ships the Airlink v2 (AL_V1) image catalog from
 * github.com/airlinklabs/images. Each entry carries the full AL_V1 image JSON
 * (including `info.versions`) so it can be imported directly into the Images
 * table with POST /api/images/import.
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
  aliases?: string[];
  group: string;
  category: string;
  description: string;
  readme: string;
  author: string;
  sourceUrl?: string;
  dockerImages: CommunityDockerImage[];
  variables: CommunityVariable[];
  /** Full AL_V1 (v2) image payload. */
  image: Record<string, unknown>;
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
  if (!isRecord(value)) return null;
  const payload = isRecord(value.image) ? value.image : isRecord(value.egg) ? value.egg : null;
  const id = asText(value.id);
  const name = asText(value.name);
  if (!id || !name || !payload) return null;

  return {
    id,
    name,
    aliases: Array.isArray(value.aliases)
      ? value.aliases.filter((entry): entry is string => typeof entry === 'string')
      : undefined,
    group: asText(value.group, 'Uncategorized'),
    category: asText(value.category, 'Generic'),
    description: asText(value.description),
    readme: asText(value.readme, asText(value.description)),
    author: asText(value.author, 'Airlink Labs'),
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
    image: payload,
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

/** Hidden form value for POST /api/images/import: the full AL_V1 image JSON. */
export function imageJson(image: CommunityImage): string {
  return JSON.stringify(image.image);
}
