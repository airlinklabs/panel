import { AppError, badRequest } from '../../lib/errors';
import type { InstallScript } from '../../lib/daemon';

/**
 * Live server software versions. The version metadata lives in each AL_V1
 * image (`info.versions`); this service reads the upstream release lists,
 * resolves the download URL for install scripts, and applies a selection to
 * server variables or the Docker image.
 */
export type VersionProvider = 'papermc' | 'fabric' | 'mojang' | 'dockerhub';

export type VersionConfig = {
  provider: VersionProvider;
  label: string;
  versionVariable: string;
  buildVariable?: string;
  loaderVariable?: string;
  installerVariable?: string;
  project?: string;
  repository?: string;
  imagePrefix?: string;
  breakAt?: number;
  sourceLabel: string;
  sourceUrl: string;
};

export type VersionGroup = { major: string; versions: string[] };

export type ServerVersionInfo = {
  provider: VersionProvider;
  label: string;
  current: string;
  currentMajor: string;
  latest: string;
  updateAvailable: boolean;
  groups: VersionGroup[];
  target: 'variables' | 'docker';
  sourceLabel: string;
  sourceUrl: string;
};

export type VersionSuggestion = {
  variables?: Record<string, string>;
  dockerImage?: { label: string; image: string };
};

type ImageLike = {
  name?: string | null;
  info?: string | null;
  variables?: string | null;
  dockerImages?: string | null;
};

type ServerLike = {
  Variables?: string | null;
  dockerImage?: string | null;
  image: ImageLike;
};

type CacheEntry = { at: number; data: unknown };

const STABLE_VERSION = /^\d+(\.\d+)+$/;
const DOCKER_VERSION = /^\d+\.\d+\.\d+$/;
const cache = new Map<string, CacheEntry>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function safeParse(value: string | null | undefined): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

async function cachedJson<T>(url: string, ttlMs = 5 * 60_000): Promise<T> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data as T;
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'AirlinkPanel/2' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      throw new AppError(502, 'VERSION_SOURCE_UNAVAILABLE', `Version source returned HTTP ${response.status}.`);
    }
    const data = (await response.json()) as T;
    cache.set(url, { at: Date.now(), data });
    return data;
  } catch (error) {
    // Keep serving the last list when the upstream API has a short outage.
    if (hit) return hit.data as T;
    if (error instanceof AppError) throw error;
    throw new AppError(502, 'VERSION_SOURCE_UNAVAILABLE', 'The version source is unreachable.');
  }
}

function versionParts(version: string): number[] {
  return version
    .split(/[.\-+]/)
    .map((part) => (/^\d+$/.test(part) ? Number(part) : 0));
}

function compareVersions(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function majorFor(version: string, breakAt: number): string {
  return version.split('.').slice(0, Math.max(1, breakAt)).join('.');
}

function buildConfig(raw: Record<string, unknown>, fallback: Partial<VersionConfig> = {}): VersionConfig | null {
  const provider = String(raw.provider ?? '').trim().toLowerCase();
  const text = (key: string, fallbackValue: string) =>
    typeof raw[key] === 'string' && String(raw[key]).trim() ? String(raw[key]).trim() : fallbackValue;
  const label = text('label', fallback.label ?? 'Server version');

  if (provider === 'papermc' || provider === 'paper') {
    return {
      provider: 'papermc',
      label,
      versionVariable: text('versionVariable', 'VERSION'),
      buildVariable: text('buildVariable', 'BUILD'),
      project: text('project', 'paper'),
      sourceLabel: text('sourceLabel', 'PaperMC Fill v3'),
      sourceUrl: text('sourceUrl', 'https://fill.papermc.io/v3/projects/paper'),
    };
  }
  if (provider === 'fabric') {
    return {
      provider: 'fabric',
      label,
      versionVariable: text('versionVariable', 'VERSION'),
      loaderVariable: text('loaderVariable', 'FABV'),
      installerVariable: text('installerVariable', 'FABIV'),
      sourceLabel: text('sourceLabel', 'Fabric Meta'),
      sourceUrl: text('sourceUrl', 'https://meta.fabricmc.net'),
    };
  }
  if (provider === 'mojang' || provider === 'vanilla' || provider === 'minecraft') {
    return {
      provider: 'mojang',
      label,
      versionVariable: text('versionVariable', 'VERSION'),
      sourceLabel: text('sourceLabel', 'Mojang version manifest'),
      sourceUrl: text('sourceUrl', 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'),
    };
  }
  if (provider === 'dockerhub' || provider === 'docker') {
    const repository = text('repository', fallback.repository ?? '');
    const imagePrefix = text('imagePrefix', fallback.imagePrefix ?? repository.split('/').pop() ?? '');
    if (!repository || !imagePrefix) return null;
    const breakAt = Number(raw.breakAt ?? fallback.breakAt ?? 1);
    return {
      provider: 'dockerhub',
      label,
      versionVariable: '',
      repository,
      imagePrefix,
      breakAt: Number.isInteger(breakAt) && breakAt > 0 ? breakAt : 1,
      sourceLabel: text('sourceLabel', 'Docker Hub'),
      sourceUrl: text('sourceUrl', `https://hub.docker.com/_/${imagePrefix}`),
    };
  }
  return null;
}

/** Reads `info.versions` from a v2 image, or infers the provider from the name. */
export function versionConfigForImage(image: ImageLike): VersionConfig | null {
  const info = safeParse(image.info);
  if (isRecord(info) && isRecord(info.versions)) {
    const config = buildConfig(info.versions);
    if (config) return config;
  }
  const name = (image.name ?? '').toLowerCase();
  if (name.includes('paper')) {
    return buildConfig({ provider: 'papermc', label: 'Minecraft version' });
  }
  if (name.includes('fabric')) {
    return buildConfig({ provider: 'fabric', label: 'Minecraft version' });
  }
  if (name.includes('vanilla') || name.includes('minecraft')) {
    return buildConfig({ provider: 'mojang', label: 'Minecraft version' });
  }
  if (name.includes('node')) {
    return buildConfig(
      { provider: 'dockerhub', label: 'Node.js version', breakAt: 1 },
      { repository: 'library/node', imagePrefix: 'node', breakAt: 1 },
    );
  }
  if (name.includes('python')) {
    return buildConfig(
      { provider: 'dockerhub', label: 'Python version', breakAt: 2 },
      { repository: 'library/python', imagePrefix: 'python', breakAt: 2 },
    );
  }
  return null;
}

function variableEntries(raw: string | null | undefined): Array<Record<string, unknown>> {
  const parsed = safeParse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((entry): entry is Record<string, unknown> => isRecord(entry));
}

function variableName(entry: Record<string, unknown>): string {
  return String(entry.env_variable ?? entry.env ?? '').trim();
}

/** Image variable defaults overlaid with the saved server values. */
export function serverVariableMap(server: Pick<ServerLike, 'Variables' | 'image'>): Record<string, string> {
  const map: Record<string, string> = {};
  for (const entry of variableEntries(server.image.variables)) {
    const name = variableName(entry);
    if (name) map[name] = String(entry.value ?? entry.default_value ?? '');
  }
  for (const entry of variableEntries(server.Variables)) {
    const name = variableName(entry);
    if (name) map[name] = String(entry.value ?? '');
  }
  return map;
}

function dockerVariants(raw: string | null | undefined): Array<{ label: string; image: string }> {
  const parsed = safeParse(raw);
  const entries: unknown[] = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed)
      ? Object.entries(parsed).map(([label, image]) => ({ [label]: image }))
      : [];
  const variants: Array<{ label: string; image: string }> = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    for (const [label, image] of Object.entries(entry)) {
      if (typeof image === 'string' && image.trim() && label.trim()) {
        variants.push({ label: label.trim(), image: image.trim() });
      }
    }
  }
  return variants;
}

function selectedDockerImage(server: Pick<ServerLike, 'dockerImage' | 'image'>): string {
  const parsed = safeParse(server.dockerImage);
  if (typeof parsed === 'string' && parsed.trim()) return parsed.trim();
  if (isRecord(parsed)) {
    const first = Object.values(parsed).find((value): value is string => typeof value === 'string' && !!value.trim());
    if (first) return first.trim();
  }
  return dockerVariants(server.image.dockerImages)[0]?.image ?? '';
}

function dockerTag(image: string): string {
  const colon = image.lastIndexOf(':');
  if (colon <= image.lastIndexOf('/')) return '';
  return image.slice(colon + 1).split('@')[0] ?? '';
}

function javaVariantFor(rawDockerImages: string | null | undefined, java: number | null | undefined) {
  if (!java) return undefined;
  const variants = dockerVariants(rawDockerImages);
  const labelPattern = new RegExp(`(^|\\D)${java}(\\D|$)`);
  const tagPattern = new RegExp(`:${java}([^0-9]|$)`);
  return variants.find((variant) => labelPattern.test(variant.label) || tagPattern.test(variant.image));
}

async function paperGroups(project: string): Promise<VersionGroup[]> {
  const data = await cachedJson<unknown>(`https://fill.papermc.io/v3/projects/${encodeURIComponent(project)}`);
  const raw = isRecord(data) && isRecord(data.versions) ? data.versions : {};
  const groups: VersionGroup[] = [];
  for (const [major, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    const versions = list.filter((version): version is string => typeof version === 'string' && STABLE_VERSION.test(version));
    if (versions.length > 0) groups.push({ major, versions });
  }
  return groups;
}

async function fabricGroups(): Promise<VersionGroup[]> {
  const data = await cachedJson<unknown>('https://meta.fabricmc.net/v2/versions/game');
  const list = Array.isArray(data) ? data : [];
  const map = new Map<string, string[]>();
  for (const entry of list) {
    if (!isRecord(entry) || entry.stable !== true) continue;
    const version = typeof entry.version === 'string' ? entry.version : '';
    if (!STABLE_VERSION.test(version)) continue;
    const major = majorFor(version, 2);
    const bucket = map.get(major) ?? [];
    if (!bucket.includes(version)) bucket.push(version);
    map.set(major, bucket);
  }
  return [...map.entries()].map(([major, versions]) => ({ major, versions }));
}

async function mojangGroups(): Promise<VersionGroup[]> {
  const data = await cachedJson<unknown>('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
  const list = isRecord(data) && Array.isArray(data.versions) ? data.versions : [];
  const map = new Map<string, string[]>();
  for (const entry of list) {
    if (!isRecord(entry) || entry.type !== 'release') continue;
    const version = typeof entry.id === 'string' ? entry.id : '';
    if (!STABLE_VERSION.test(version)) continue;
    const major = majorFor(version, 2);
    const bucket = map.get(major) ?? [];
    if (!bucket.includes(version)) bucket.push(version);
    map.set(major, bucket);
  }
  return [...map.entries()].map(([major, versions]) => ({ major, versions }));
}

async function dockerhubGroups(repository: string, breakAt: number): Promise<VersionGroup[]> {
  const versions = new Set<string>();
  for (let page = 1; page <= 3; page += 1) {
    const data = await cachedJson<unknown>(
      `https://hub.docker.com/v2/repositories/${repository}/tags?page_size=100&page=${page}&ordering=last_updated`,
    );
    const results = isRecord(data) && Array.isArray(data.results) ? data.results : [];
    for (const entry of results) {
      if (!isRecord(entry) || typeof entry.name !== 'string') continue;
      if (DOCKER_VERSION.test(entry.name)) versions.add(entry.name);
    }
    if (results.length < 100) break;
  }
  const sorted = [...versions].sort((a, b) => compareVersions(b, a));
  const map = new Map<string, string[]>();
  for (const version of sorted) {
    const major = majorFor(version, breakAt);
    const bucket = map.get(major) ?? [];
    if (bucket.length < 25) bucket.push(version);
    map.set(major, bucket);
  }
  return [...map.entries()]
    .sort((a, b) => compareVersions(b[0], a[0]))
    .map(([major, list]) => ({ major, versions: list }));
}

function groupsForConfig(config: VersionConfig): Promise<VersionGroup[]> {
  if (config.provider === 'papermc') return paperGroups(config.project || 'paper');
  if (config.provider === 'fabric') return fabricGroups();
  if (config.provider === 'mojang') return mojangGroups();
  return dockerhubGroups(config.repository || 'library/node', config.breakAt ?? 1);
}

function ensureCurrentInGroups(groups: VersionGroup[], current: string, breakAt: number): void {
  if (!current) return;
  if (groups.some((group) => group.versions.includes(current))) return;
  const major = majorFor(current, breakAt);
  let group = groups.find((entry) => entry.major === major);
  if (!group) {
    group = { major, versions: [] };
    groups.push(group);
    groups.sort((a, b) => compareVersions(b.major, a.major));
  }
  group.versions.push(current);
  group.versions.sort((a, b) => compareVersions(b, a));
}

const PAPER_BASE = 'https://fill.papermc.io/v3';

export async function resolvePaperBuild(project: string, version: string) {
  const base = `${PAPER_BASE}/projects/${encodeURIComponent(project)}/versions/${encodeURIComponent(version)}`;
  const [build, detail] = await Promise.all([
    cachedJson<unknown>(`${base}/builds/latest`, 2 * 60_000),
    cachedJson<unknown>(base, 10 * 60_000).catch(() => null),
  ]);
  const downloads = isRecord(build) && isRecord(build.downloads) ? build.downloads : {};
  const chosen = downloads['server:default'] ?? Object.values(downloads)[0];
  if (!isRecord(chosen) || typeof chosen.url !== 'string') {
    throw new AppError(502, 'VERSION_SOURCE_UNAVAILABLE', 'PaperMC did not return a download for this version.');
  }
  const java = isRecord(detail) && isRecord(detail.version) && isRecord(detail.version.java) &&
    isRecord(detail.version.java.version) && typeof detail.version.java.version.minimum === 'number'
    ? detail.version.java.version.minimum
    : null;
  const fileName = typeof chosen.name === 'string' ? chosen.name : `paper-${version}.jar`;
  return {
    build: String(isRecord(build) ? build.id ?? '' : ''),
    url: chosen.url,
    fileName,
    java: java === null ? null : Number(java),
  };
}

async function resolveMojangVersion(version: string) {
  const manifest = await cachedJson<unknown>('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json', 10 * 60_000);
  const list = isRecord(manifest) && Array.isArray(manifest.versions) ? manifest.versions : [];
  const entry = list.find((item): item is Record<string, unknown> => isRecord(item) && item.id === version);
  if (!entry || typeof entry.url !== 'string') throw badRequest('VERSION_NOT_FOUND', { version });
  const detail = await cachedJson<unknown>(entry.url, 30 * 60_000);
  const downloads = isRecord(detail) && isRecord(detail.downloads) ? detail.downloads : {};
  const server = downloads.server;
  if (!isRecord(server) || typeof server.url !== 'string') {
    throw new AppError(502, 'VERSION_SOURCE_UNAVAILABLE', 'Mojang did not return a server download for this version.');
  }
  const java = isRecord(detail) && isRecord(detail.javaVersion) && typeof detail.javaVersion.majorVersion === 'number'
    ? detail.javaVersion.majorVersion
    : null;
  return { url: server.url, java };
}

async function resolveFabricLoader(version: string): Promise<string> {
  const data = await cachedJson<unknown>(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(version)}`);
  const list = Array.isArray(data) ? data : [];
  const picked = list.find((entry) => isRecord(entry) && isRecord(entry.loader) && entry.loader.stable === true) ?? list[0];
  const loader = isRecord(picked) && isRecord(picked.loader) ? picked.loader.version : null;
  if (typeof loader !== 'string' || !loader) {
    throw new AppError(502, 'VERSION_SOURCE_UNAVAILABLE', 'Fabric did not return a loader for this version.');
  }
  return loader;
}

async function resolveFabricInstaller(): Promise<string> {
  const data = await cachedJson<unknown>('https://meta.fabricmc.net/v2/versions/installer');
  const list = Array.isArray(data) ? data : [];
  const picked = list.find((entry) => isRecord(entry) && entry.stable === true) ?? list[0];
  const version = isRecord(picked) ? picked.version : null;
  if (typeof version !== 'string' || !version) {
    throw new AppError(502, 'VERSION_SOURCE_UNAVAILABLE', 'Fabric did not return an installer version.');
  }
  return version;
}

async function buildVersionUpdate(
  config: VersionConfig,
  server: { image: ImageLike },
  version: string,
): Promise<VersionSuggestion> {
  if (config.provider === 'papermc') {
    const build = await resolvePaperBuild(config.project || 'paper', version);
    const variables: Record<string, string> = { [config.versionVariable]: version };
    if (config.buildVariable) variables[config.buildVariable] = build.build || '1';
    return { variables, dockerImage: javaVariantFor(server.image.dockerImages, build.java) };
  }
  if (config.provider === 'fabric') {
    const [loader, installer, game] = await Promise.all([
      resolveFabricLoader(version),
      resolveFabricInstaller(),
      resolveMojangVersion(version).catch(() => null),
    ]);
    const variables: Record<string, string> = { [config.versionVariable]: version };
    if (config.loaderVariable) variables[config.loaderVariable] = loader;
    if (config.installerVariable) variables[config.installerVariable] = installer;
    return { variables, dockerImage: javaVariantFor(server.image.dockerImages, game?.java ?? null) };
  }
  if (config.provider === 'mojang') {
    const detail = await resolveMojangVersion(version);
    return {
      variables: { [config.versionVariable]: version },
      dockerImage: javaVariantFor(server.image.dockerImages, detail.java),
    };
  }
  const displayPrefix = config.imagePrefix === 'node'
    ? 'Node'
    : config.imagePrefix === 'python'
      ? 'Python'
      : config.imagePrefix ?? 'Docker';
  return {
    dockerImage: {
      label: `${displayPrefix} ${version}`,
      image: `${config.imagePrefix}:${version}`,
    },
  };
}

/** Current + live version groups for the Startup page selector. */
export async function getServerVersionInfo(server: ServerLike): Promise<ServerVersionInfo | null> {
  const config = versionConfigForImage(server.image);
  if (!config) return null;
  const groups = await groupsForConfig(config);
  if (groups.length === 0) return null;

  let current = '';
  if (config.provider === 'dockerhub') {
    current = dockerTag(selectedDockerImage(server));
  } else {
    const vars = serverVariableMap(server);
    current = (vars[config.versionVariable] ?? '').trim();
  }
  const breakAt = config.provider === 'dockerhub'
    ? config.breakAt ?? 1
    : 2;
  ensureCurrentInGroups(groups, current, breakAt);
  const sortedGroups = [...groups].sort((a, b) => compareVersions(b.major, a.major));
  const latest = sortedGroups[0]?.versions[0] ?? '';
  const currentMajor = sortedGroups.find((group) => group.versions.includes(current))?.major ?? sortedGroups[0]?.major ?? '';
  return {
    provider: config.provider,
    label: config.label,
    current,
    currentMajor,
    latest,
    updateAvailable: !!current && current !== latest,
    groups: sortedGroups,
    target: config.provider === 'dockerhub' ? 'docker' : 'variables',
    sourceLabel: config.sourceLabel,
    sourceUrl: config.sourceUrl,
  };
}

/** Validates and resolves one version selection into variable and/or Docker updates. */
export async function applyServerVersion(
  server: ServerLike,
  requestedVersion: string,
): Promise<VersionSuggestion & { version: string }> {
  const config = versionConfigForImage(server.image);
  if (!config) throw badRequest('VERSION_NOT_SUPPORTED');
  const groups = await groupsForConfig(config);
  const requested = requestedVersion.trim();
  const version = requested === 'latest' ? groups[0]?.versions[0] ?? '' : requested;
  if (!version) throw badRequest('INVALID_VERSION');
  const known = groups.some((group) => group.versions.includes(version));
  if (!known) {
    if (config.provider === 'dockerhub' && /^\d+(\.\d+)*$/.test(version)) {
      // Existing servers may use a short tag such as node:21 or python:3.12.
    } else {
      throw badRequest('VERSION_NOT_FOUND', { version });
    }
  }
  const update = await buildVersionUpdate(config, server, version);
  return { ...update, version };
}

/** Latest defaults applied when a new server is created from the image. */
export async function latestVersionForImage(image: ImageLike): Promise<VersionSuggestion | null> {
  const config = versionConfigForImage(image);
  if (!config) return null;
  const groups = await groupsForConfig(config);
  const latest = groups[0]?.versions[0];
  if (!latest) return null;
  return buildVersionUpdate(config, { image }, latest);
}

function substituteAlvkt(url: string, env: Record<string, string>): string {
  return url.replace(/\$ALVKT\(([^)]+)\)/g, (_match, name: string) => env[name] ?? '');
}

async function resolveScriptEntry(
  record: Record<string, unknown>,
  env: Record<string, string>,
  fallbackSource?: { url: string; fileName: string },
): Promise<InstallScript | null> {
  const fileName = typeof record.fileName === 'string' && record.fileName.trim()
    ? record.fileName.trim()
    : fallbackSource?.fileName ?? '';
  const rawUrl = typeof record.url === 'string' && record.url.trim()
    ? record.url.trim()
    : fallbackSource?.url ?? '';
  const source = typeof record.source === 'string' ? record.source.trim().toLowerCase() : '';

  if (source === 'papermc') {
    const versionVar = typeof record.versionVariable === 'string' ? record.versionVariable : 'VERSION';
    const project = typeof record.project === 'string' ? record.project : 'paper';
    const version = env[versionVar] || String(record.version ?? '') || (await paperGroups(project))[0]?.versions[0] || '';
    if (!version) throw badRequest('VERSION_NOT_FOUND');
    const build = await resolvePaperBuild(project, version);
    return { url: build.url, fileName: fileName || build.fileName, ALVKT: false };
  }
  if (source === 'mojang' || source === 'vanilla') {
    const versionVar = typeof record.versionVariable === 'string' ? record.versionVariable : 'VERSION';
    const version = env[versionVar] || String(record.version ?? '');
    if (!version) throw badRequest('VERSION_NOT_FOUND');
    const resolved = await resolveMojangVersion(version);
    return { url: resolved.url, fileName: fileName || 'server.jar', ALVKT: false };
  }
  if (!fileName || !rawUrl) return null;

  const expanded = substituteAlvkt(rawUrl, env);
  const isPaperUrl = expanded.includes('api.papermc.io/v2/projects/paper') || expanded.includes('fill.papermc.io/v3/projects/paper');
  if (isPaperUrl) {
    const versionVar = typeof record.versionVariable === 'string' ? record.versionVariable : 'VERSION';
    const version = env[versionVar] || env.VERSION || (await paperGroups('paper'))[0]?.versions[0] || '';
    if (!version) throw badRequest('VERSION_NOT_FOUND');
    const build = await resolvePaperBuild('paper', version);
    return { url: build.url, fileName, ALVKT: false };
  }
  const isVanillaRedirect = expanded.includes('mcjarfiles.com/api/get-jar/vanilla/release/');
  if (isVanillaRedirect) {
    const versionVar = typeof record.versionVariable === 'string' ? record.versionVariable : 'VERSION';
    const version = env[versionVar] || env.VERSION || '';
    if (version) {
      const resolved = await resolveMojangVersion(version);
      return { url: resolved.url, fileName, ALVKT: false };
    }
  }
  // Daemon-side substitution still works for static or Fabric URLs.
  return { url: rawUrl, fileName, ALVKT: record.ALVKT === true };
}

/** Resolves Paper/Mojang source scripts to real URLs; keeps Fabric/ALVKT URLs for the daemon. */
export async function resolveInstallScripts(
  raw: string | null | undefined,
  env: Record<string, string>,
): Promise<InstallScript[]> {
  const parsed = safeParse(raw);
  if (isRecord(parsed) && Array.isArray(parsed.install)) {
    const resolved: InstallScript[] = [];
    for (const entry of parsed.install) {
      if (!isRecord(entry)) continue;
      const script = await resolveScriptEntry(entry, env);
      if (script) resolved.push(script);
    }
    return resolved;
  }
  if (isRecord(parsed) && isRecord(parsed.installation) && typeof parsed.installation.script === 'string') {
    const regex = /curl\s+-Lo\s+(?:"([^"]+)"|(\S+))\s+(?:"([^"]+)"|(\S+))/g;
    const resolved: InstallScript[] = [];
    let match: RegExpExecArray | null;
    while ((match = regex.exec(parsed.installation.script)) !== null) {
      const fileName = match[1] || match[2];
      const url = match[3] || match[4];
      if (!fileName || !url) continue;
      const script = await resolveScriptEntry({ url, fileName, ALVKT: false }, env);
      if (script) resolved.push(script);
    }
    return resolved;
  }
  return [];
}
