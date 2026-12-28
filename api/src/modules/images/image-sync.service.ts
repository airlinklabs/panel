import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prisma from '../../db';
import { normalizeImport } from './images.service';

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isPterodactylMeta(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) && (parsed.source === 'pterodactyl' || parsed.version === 'PTDL_v2');
  } catch {
    return false;
  }
}

async function catalogPath(): Promise<string | null> {
  const candidates = [
    path.resolve(process.cwd(), 'frontend/public/images/community-images.json'),
    path.resolve(process.cwd(), '../frontend/public/images/community-images.json'),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../frontend/public/images/community-images.json'),
  ];
  for (const candidate of candidates) {
    if (await Bun.file(candidate).exists()) return candidate;
  }
  return null;
}

type CatalogImageEntry = {
  id?: string;
  name?: string;
  aliases?: unknown;
  image?: unknown;
};

const KNOWN_TOKENS = ['paper', 'vanilla', 'fabric', 'node', 'python', 'debian'];

function matchTokens(entry: CatalogImageEntry): string[] {
  const id = (entry.id ?? '').toLowerCase();
  const aliases = Array.isArray(entry.aliases) ? entry.aliases.map((value) => String(value).toLowerCase()) : [];
  return KNOWN_TOKENS.filter((token) => id.includes(token) || aliases.some((alias) => alias.includes(token)));
}

/**
 * Syncs the bundled Airlink v2 (AL_V1) catalog into the Images table.
 * Existing matching rows (including old Pterodactyl Paper/Vanilla rows) are
 * updated in place so servers that use them keep working. Unused old
 * Pterodactyl egg rows are removed.
 */
export async function syncAirlinkImages(): Promise<{ created: number; updated: number; removed: number }> {
  const file = await catalogPath();
  if (!file) return { created: 0, updated: 0, removed: 0 };
  const raw: unknown = await Bun.file(file).json();
  if (!isRecord(raw) || !Array.isArray(raw.images)) return { created: 0, updated: 0, removed: 0 };

  const entries = raw.images.filter(isRecord) as CatalogImageEntry[];
  const rows = await prisma.images.findMany({
    select: { id: true, name: true, meta: true, _count: { select: { servers: true } } },
  });
  const usedIds = new Set<number>();
  let created = 0;
  let updated = 0;

  for (const entry of entries) {
    if (!isRecord(entry.image)) continue;
    let fields;
    try {
      fields = normalizeImport(entry.image);
    } catch {
      continue;
    }
    const names = new Set(
      [entry.name, ...(Array.isArray(entry.aliases) ? entry.aliases : [])]
        .filter((value): value is string => typeof value === 'string' && !!value.trim())
        .map((value) => value.trim().toLowerCase()),
    );
    const tokens = matchTokens(entry);
    let match = rows.find((row) => !usedIds.has(row.id) && names.has((row.name ?? '').trim().toLowerCase()));
    if (!match) {
      match = rows.find(
        (row) =>
          !usedIds.has(row.id) &&
          isPterodactylMeta(row.meta) &&
          tokens.some((token) => (row.name ?? '').toLowerCase().includes(token)),
      );
    }
    if (match) {
      usedIds.add(match.id);
      await prisma.images.update({ where: { id: match.id }, data: fields });
      updated += 1;
    } else {
      const row = await prisma.images.create({ data: fields, select: { id: true } });
      usedIds.add(row.id);
      created += 1;
    }
  }

  const removable = rows.filter((row) => !usedIds.has(row.id) && isPterodactylMeta(row.meta) && row._count.servers === 0);
  if (removable.length > 0) {
    await prisma.images.deleteMany({ where: { id: { in: removable.map((row) => row.id) } } });
  }
  return { created, updated, removed: removable.length };
}
