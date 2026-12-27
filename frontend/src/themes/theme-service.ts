/**
 * Theme packages are files, not database rows: the frontend owns them so an
 * admin can drop a CSS file into public/themes without an API migration.
 *
 * Built-ins live directly in `public/themes/<id>/`; installed community themes
 * live in `public/themes/installed/<id>/`. Every package has a `theme.json`
 * manifest, an `info.json` with store copy/preview paths, and an `images/`
 * directory. CSS uses the legacy `--theme-*` contract.
 */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AppearanceSelection,
  CommunityIndex,
  CommunityResult,
  CommunityTheme,
  ThemeInfo,
  ThemeListItem,
  ThemeManifest,
  ThemeMedia,
  ThemeMode,
} from './types';

const PUBLIC_DIR = path.resolve(fileURLToPath(new URL('../../public/', import.meta.url)));
const THEMES_DIR = path.join(PUBLIC_DIR, 'themes');
const INSTALLED_DIR = path.join(THEMES_DIR, 'installed');
const SOURCE_FILE = fileURLToPath(new URL('../../data/theme-sources.json', import.meta.url));
const DEFAULT_INDEX = '/themes/community-index.json';

const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const SAFE_CSS_FILE = /^[A-Za-z0-9_.-]+\.css$/;
const SAFE_FILE_PATH = /^[A-Za-z0-9][A-Za-z0-9_./-]*$/;
const IMAGE_EXTENSION = /\.(png|jpe?g|webp|gif|svg)$/i;
const MODES: ThemeMode[] = ['light', 'dark', 'both'];
const MAX_TEXT_BYTES = 1_000_000;
const MAX_FILE_BYTES = 5_000_000;

/** Resolve a public URL to a real file without allowing directory traversal. */
function resolvePublic(publicUrl: string): string {
  const clean = publicUrl.startsWith('/') ? publicUrl : `/${publicUrl}`;
  if (!/^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(clean) || clean.includes('..')) {
    throw new Error(`Unsafe theme path: ${publicUrl}`);
  }
  const full = path.resolve(PUBLIC_DIR, `.${clean}`);
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + path.sep)) {
    throw new Error(`Unsafe theme path: ${publicUrl}`);
  }
  return full;
}

/** Theme files may be nested (images/...) but must stay inside the package. */
function isSafeRelativeFile(file: string): boolean {
  return (
    typeof file === 'string' &&
    SAFE_FILE_PATH.test(file) &&
    !file.includes('..') &&
    !file.includes('\\') &&
    !file.startsWith('/') &&
    !file.endsWith('/')
  );
}

function isSafeImageFile(file: string): boolean {
  return isSafeRelativeFile(file) && IMAGE_EXTENSION.test(file);
}

/** Local `/themes/...` paths are read from disk; http(s) packages are downloaded. */
async function readThemeBinary(source: string, maxBytes = MAX_FILE_BYTES): Promise<Buffer> {
  if (source.startsWith('/')) {
    const data = await readFile(resolvePublic(source));
    if (data.byteLength > maxBytes) throw new Error(`Theme file is too large: ${source}`);
    return data;
  }
  if (/^https?:\/\//.test(source)) {
    const response = await fetch(source, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Could not download ${source} (${response.status})`);
    const data = Buffer.from(await response.arrayBuffer());
    if (data.byteLength > maxBytes) throw new Error(`Theme file is too large: ${source}`);
    return data;
  }
  throw new Error(`Unsupported theme file source: ${source}`);
}

async function readThemeFile(source: string, maxBytes = MAX_TEXT_BYTES): Promise<string> {
  return (await readThemeBinary(source, maxBytes)).toString('utf8');
}

function parseManifest(raw: string): ThemeManifest {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('theme.json is not valid JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('theme.json must be an object');
  }
  const record = data as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id : '';
  if (!SAFE_ID.test(id)) throw new Error('theme.json needs a safe id (letters, numbers, dashes)');

  const mode = MODES.includes(record.mode as ThemeMode) ? (record.mode as ThemeMode) : 'both';
  const css = typeof record.css === 'string' ? record.css : undefined;
  if (css && !SAFE_CSS_FILE.test(css)) throw new Error(`Unsafe CSS filename: ${css}`);

  return {
    id,
    name: typeof record.name === 'string' && record.name.trim() ? record.name : id,
    author: typeof record.author === 'string' ? record.author : undefined,
    version: typeof record.version === 'string' ? record.version : undefined,
    description: typeof record.description === 'string' ? record.description : undefined,
    mode,
    css,
    source: typeof record.source === 'string' ? record.source : undefined,
  };
}

function parseInfo(raw: string): ThemeInfo {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('info.json is not valid JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('info.json must be an object');
  }
  const record = data as Record<string, unknown>;
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  if (!name) throw new Error('info.json needs a name');

  const images = Array.isArray(record.images)
    ? record.images
        .filter((image): image is string => typeof image === 'string' && isSafeImageFile(image))
        .slice(0, 24)
    : [];
  if (images.length === 0) throw new Error('info.json needs at least one safe image path');

  return {
    name,
    version: typeof record.version === 'string' ? record.version : undefined,
    author: typeof record.author === 'string' ? record.author : undefined,
    description: typeof record.description === 'string' ? record.description : undefined,
    longDescription: typeof record.longDescription === 'string' ? record.longDescription : undefined,
    images,
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : undefined,
  };
}

function mediaFromInfo(info: ThemeInfo, urlBase: string): ThemeMedia {
  const imageUrls = info.images.map((image) => `${urlBase}/${image}`);
  return { info, coverUrl: imageUrls[0] ?? null, imageUrls };
}

async function readPackageMedia(dir: string, urlBase: string): Promise<ThemeMedia> {
  try {
    return mediaFromInfo(parseInfo(await readFile(path.join(dir, 'info.json'), 'utf8')), urlBase);
  } catch {
    // Keep third-party packages without info.json visible; they just have no gallery.
    return { coverUrl: null, imageUrls: [] };
  }
}

async function readPackage(dir: string, origin: ThemeListItem['origin']): Promise<ThemeListItem | null> {
  try {
    const manifest = parseManifest(await readFile(path.join(dir, 'theme.json'), 'utf8'));
    const packageDir = origin === 'installed' ? manifest.id : path.basename(dir);
    const urlBase = origin === 'installed' ? `/themes/installed/${packageDir}` : `/themes/${packageDir}`;
    const media = await readPackageMedia(dir, urlBase);
    return {
      ...manifest,
      ...media,
      origin,
      cssUrl: manifest.css ? `${urlBase}/${manifest.css}` : null,
    };
  } catch {
    // A broken package must not take down the settings page; it is simply hidden.
    return null;
  }
}

function isDirectory(entry: { isDirectory: () => boolean }): boolean {
  return entry.isDirectory();
}

/** Built-ins plus installed packages, one record per manifest. */
export async function listThemes(): Promise<ThemeListItem[]> {
  const themes: ThemeListItem[] = [];
  let builtins: import('node:fs').Dirent[] = [];
  let installed: import('node:fs').Dirent[] = [];
  try {
    builtins = (await readdir(THEMES_DIR, { withFileTypes: true })).filter(isDirectory);
  } catch {
    // No public/themes directory at all - treat as an empty store.
  }
  try {
    installed = (await readdir(INSTALLED_DIR, { withFileTypes: true })).filter(isDirectory);
  } catch {
    // First install - installed/ may not exist yet.
  }

  for (const entry of builtins) {
    if (entry.name === 'installed' || entry.name === 'community-packages') continue;
    const theme = await readPackage(path.join(THEMES_DIR, entry.name), 'builtin');
    if (theme) themes.push(theme);
  }
  for (const entry of installed) {
    const theme = await readPackage(path.join(INSTALLED_DIR, entry.name), 'installed');
    if (theme) themes.push(theme);
  }
  return themes;
}

/** URL of one installed package's CSS, or null when it has no stylesheet. */
function cssUrlForTheme(id: string): string | null {
  if (!id || id === 'default' || !SAFE_ID.test(id)) return null;
  const candidates = [
    { dir: INSTALLED_DIR, url: `/themes/installed/${id}` },
    { dir: THEMES_DIR, url: `/themes/${id}` },
  ];
  for (const candidate of candidates) {
    const manifestPath = path.join(candidate.dir, id, 'theme.json');
    if (!existsSync(manifestPath)) continue;
    try {
      const manifest = parseManifest(readFileSync(manifestPath, 'utf8'));
      const css = manifest.css ?? 'theme.css';
      if (!existsSync(path.join(path.dirname(manifestPath), css))) return null;
      return `${candidate.url}/${css}`;
    } catch {
      return null;
    }
  }
  return null;
}

/** Resolve the active light/dark CSS links for the synchronous SSR document head. */
export function appearanceCssUrlsSync(appearance: AppearanceSelection): {
  light: string | null;
  dark: string | null;
} {
  const lightId = appearance.lightTheme === 'default' ? appearance.theme : appearance.lightTheme;
  const darkId = appearance.darkTheme === 'default' ? appearance.theme : appearance.darkTheme;
  return { light: cssUrlForTheme(lightId), dark: cssUrlForTheme(darkId) };
}

/** Where the community store reads its index from. Admins can change it in the UI. */
export function getCommunityIndexSource(): string {
  try {
    const stored = JSON.parse(readFileSync(SOURCE_FILE, 'utf8')) as { source?: unknown };
    if (typeof stored.source === 'string' && stored.source.trim()) return stored.source;
  } catch {
    // No override file yet - use the environment or the local seed index.
  }
  return Bun.env.COMMUNITY_THEMES_INDEX || DEFAULT_INDEX;
}

export async function setCommunityIndexSource(source: string): Promise<void> {
  const clean = source.trim();
  if (!/^\/themes\/[A-Za-z0-9_./-]+$/.test(clean) && !/^https?:\/\//.test(clean)) {
    throw new Error('Index source must be a /themes/ path or an http(s) URL');
  }
  await mkdir(path.dirname(SOURCE_FILE), { recursive: true });
  await writeFile(SOURCE_FILE, JSON.stringify({ source: clean }, null, 2) + '\n');
}

function resolveSiblingFile(manifestSource: string, fileName: string): string {
  if (/^https?:\/\//.test(manifestSource)) return new URL(fileName, manifestSource).toString();
  const directory = manifestSource.slice(0, manifestSource.lastIndexOf('/') + 1);
  return `${directory}${fileName}`;
}

function cleanFiles(value: unknown): Record<string, string> {
  const files: Record<string, string> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return files;
  for (const [name, source] of Object.entries(value as Record<string, unknown>)) {
    if (
      isSafeRelativeFile(name) &&
      typeof source === 'string' &&
      (source.startsWith('/themes/') || /^https?:\/\//.test(source))
    ) {
      files[name] = source;
    }
  }
  return files;
}

function httpUrl(value: unknown): string | undefined {
  return typeof value === 'string' && /^https?:\/\//.test(value) ? value : undefined;
}

function resolveIndexedFile(
  files: Record<string, string>,
  fileName: string,
  infoSource?: string,
  manifestSource?: string,
): string | undefined {
  if (files[fileName]) return files[fileName];
  if (infoSource && isSafeRelativeFile(fileName)) return resolveSiblingFile(infoSource, fileName);
  if (manifestSource && isSafeRelativeFile(fileName)) return resolveSiblingFile(manifestSource, fileName);
  return undefined;
}

async function parseCommunityEntry(raw: unknown): Promise<CommunityTheme | null> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== 'string' || !SAFE_ID.test(record.id)) return null;

  try {
    const manifest = parseManifest(JSON.stringify(record));
    const files = cleanFiles(record.files);
    const manifestSource = files['theme.json'];
    const infoSource = files['info.json'] ??
      (manifestSource ? resolveSiblingFile(manifestSource, 'info.json') : undefined);

    let info: ThemeInfo | undefined;
    if (infoSource) {
      try {
        info = parseInfo(await readThemeFile(infoSource));
      } catch {
        // Keep the entry visible even if its metadata is temporarily unavailable.
      }
    }

    const imageUrls: string[] = [];
    for (const image of info?.images ?? []) {
      const source = resolveIndexedFile(files, image, infoSource, manifestSource);
      if (source && (source.startsWith('/') || /^https?:\/\//.test(source))) imageUrls.push(source);
    }

    return {
      ...manifest,
      files,
      sourceUrl: httpUrl(record.sourceUrl),
      info,
      coverUrl: imageUrls[0] ?? null,
      imageUrls,
    };
  } catch {
    return null;
  }
}

export async function loadCommunityIndex(): Promise<CommunityResult> {
  const source = getCommunityIndexSource();
  try {
    const raw = await readThemeFile(source);
    const parsed = JSON.parse(raw) as Partial<CommunityIndex>;
    const rawThemes = Array.isArray(parsed.themes) ? parsed.themes : [];
    const themes = (await Promise.all(rawThemes.map(parseCommunityEntry))).filter(
      (theme): theme is CommunityTheme => theme !== null,
    );
    return {
      source,
      themes,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
    };
  } catch (error) {
    return {
      source,
      themes: [],
      error: error instanceof Error ? error.message : 'Could not load the community index',
    };
  }
}

/** Download every file in a package, respecting text/binary size limits. */
async function downloadPackageFiles(sources: Record<string, string>): Promise<Record<string, Buffer>> {
  const files: Record<string, Buffer> = {};
  for (const [name, source] of Object.entries(sources)) {
    if (!isSafeRelativeFile(name)) throw new Error(`Unsafe theme file name: ${name}`);
    files[name] =
      name === 'theme.json' || name === 'info.json' || name.endsWith('.css')
        ? Buffer.from(await readThemeFile(source), 'utf8')
        : await readThemeBinary(source);
  }
  return files;
}

/** Write all package files (manifest, CSS, info.json, images) into installed/<id>/. */
async function installPackage(manifest: ThemeManifest, files: Record<string, Buffer>): Promise<ThemeManifest> {
  const root = path.join(INSTALLED_DIR, manifest.id);
  const contents: Record<string, Buffer> = {
    ...files,
    'theme.json': Buffer.from(
      JSON.stringify({ ...manifest, source: manifest.source ?? 'community' }, null, 2) + '\n',
      'utf8',
    ),
  };

  await mkdir(root, { recursive: true });
  for (const [name, data] of Object.entries(contents)) {
    if (!isSafeRelativeFile(name)) throw new Error(`Unsafe theme file name: ${name}`);
    const target = path.resolve(root, name);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`Unsafe theme file path: ${name}`);
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data);
  }
  return manifest;
}

async function installFromSources(manifest: ThemeManifest, sources: Record<string, string>): Promise<ThemeManifest> {
  const cssFile = manifest.css ?? 'theme.css';
  if (!sources[cssFile]) throw new Error(`Theme ${manifest.id} has no ${cssFile} in its package`);
  const buffers = await downloadPackageFiles(sources);
  if (!(buffers[cssFile]?.toString('utf8').trim())) {
    throw new Error(`Theme ${manifest.id} has an empty ${cssFile}`);
  }
  return installPackage(manifest, buffers);
}

/** Add info.json + every preview image to a source map when available. */
async function addInfoSources(sources: Record<string, string>, manifestSource: string): Promise<ThemeInfo | undefined> {
  if (!sources['info.json']) {
    const sibling = resolveSiblingFile(manifestSource, 'info.json');
    try {
      parseInfo(await readThemeFile(sibling));
      sources['info.json'] = sibling;
    } catch {
      return undefined;
    }
  }

  const info = parseInfo(await readThemeFile(sources['info.json']));
  const base = sources['info.json'];
  for (const image of info.images) {
    if (!sources[image]) sources[image] = resolveSiblingFile(base, image);
  }
  return info;
}

/** Install an entry from the community index (local seed package or remote files). */
export async function installCommunityTheme(entry: CommunityTheme): Promise<ThemeManifest> {
  const sources: Record<string, string> = { ...(entry.files ?? {}) };
  const manifestSource = sources['theme.json'];
  if (!manifestSource) throw new Error(`Theme ${entry.id} has no theme.json in the index`);

  const manifest = parseManifest(await readThemeFile(manifestSource));
  if (entry.id && manifest.id !== entry.id) {
    throw new Error(`Index id ${entry.id} does not match theme.json id ${manifest.id}`);
  }
  const cssFile = manifest.css ?? 'theme.css';
  if (!sources[cssFile]) sources[cssFile] = resolveSiblingFile(manifestSource, cssFile);
  await addInfoSources(sources, manifestSource);
  return installFromSources(manifest, sources);
}

/** Admin "install by URL": point at a raw theme.json; assets resolve beside it. */
export async function installThemeFromUrl(manifestUrl: string): Promise<ThemeManifest> {
  if (!/^https?:\/\//.test(manifestUrl)) throw new Error('Enter an http(s) URL to theme.json');
  const manifest = parseManifest(await readThemeFile(manifestUrl));
  const cssFile = manifest.css ?? 'theme.css';
  const sources: Record<string, string> = {
    'theme.json': manifestUrl,
    [cssFile]: resolveSiblingFile(manifestUrl, cssFile),
  };
  await addInfoSources(sources, manifestUrl);
  return installFromSources(manifest, sources);
}

export async function uninstallTheme(id: string): Promise<void> {
  if (!SAFE_ID.test(id)) throw new Error('Unsafe theme id');
  const dir = path.join(INSTALLED_DIR, id);
  await rm(dir, { recursive: true, force: true });
}
