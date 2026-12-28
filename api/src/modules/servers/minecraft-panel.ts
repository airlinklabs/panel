/**
 * Image-driven server panels.
 *
 * An AL_V1 image can describe its own screens in `info.panel`:
 *   { "screens": [{ "id": "properties", "label": "Properties", "type": "properties",
 *                   "path": "/server.properties",
 *                   "fields": [{ "key": "motd", "label": "MOTD", "type": "text" }] },
 *                 { "id": "plugins", "label": "Plugins", "type": "plugins",
 *                   "plugins": [{ "id": "geyser", "name": "Geyser", "provider": "modrinth",
 *                                 "project": "geyser",
 *                                 "extraPorts": [{ "env": "BEDROCK_PORT", "label": "Bedrock", "protocol": "udp" }] }] },
 *                 { "id": "players", "label": "Players", "type": "players" }] }
 *
 * Screen types: `properties` (key=value file editor), `plugins` (guided
 * installer with port checks), `players` (player list and commands) and
 * `fields` (alias of properties with a custom path, for any image config file).
 */

export type PanelFieldOption = string | { value: string; label: string };

export type PanelField = {
  key: string;
  label: string;
  type?: 'text' | 'number' | 'boolean' | 'select' | 'textarea';
  help?: string;
  placeholder?: string;
  default?: string | number | boolean;
  min?: number;
  max?: number;
  options?: PanelFieldOption[];
};

export type PanelExtraPort = {
  env: string;
  label: string;
  protocol?: 'tcp' | 'udp';
};

export type PanelPlugin = {
  id: string;
  name: string;
  description?: string;
  provider?: 'modrinth' | 'url';
  project?: string;
  url?: string;
  fileName?: string;
  extraPorts?: PanelExtraPort[];
  requiresPlugin?: string;
};

export type PanelScreen = {
  id: string;
  label: string;
  type: 'properties' | 'fields' | 'plugins' | 'players';
  title?: string;
  description?: string;
  path?: string;
  fields?: PanelField[];
  plugins?: PanelPlugin[];
};

export type PanelConfig = { screens: PanelScreen[] };
export type PanelAddress = { label: string; host: string; port: string; protocol: string };

const PROPERTY_FIELDS: PanelField[] = [
  { key: 'motd', label: 'MOTD', type: 'text', help: 'Message shown in the server list.', placeholder: 'A Minecraft Server' },
  { key: 'server-port', label: 'Server port', type: 'number', min: 1, max: 65535, help: 'Java port inside the container. Usually matches the primary allocation.' },
  { key: 'max-players', label: 'Max players', type: 'number', min: 1, max: 1000 },
  { key: 'gamemode', label: 'Game mode', type: 'select', options: ['survival', 'creative', 'adventure', 'spectator'] },
  { key: 'difficulty', label: 'Difficulty', type: 'select', options: ['peaceful', 'easy', 'normal', 'hard'] },
  { key: 'pvp', label: 'PvP', type: 'boolean' },
  { key: 'online-mode', label: 'Online mode', type: 'boolean', help: 'Require Mojang/Microsoft account login. Keep on for public servers.' },
  { key: 'white-list', label: 'Whitelist', type: 'boolean' },
  { key: 'enforce-whitelist', label: 'Enforce whitelist', type: 'boolean' },
  { key: 'hardcore', label: 'Hardcore', type: 'boolean' },
  { key: 'allow-nether', label: 'Allow Nether', type: 'boolean' },
  { key: 'allow-flight', label: 'Allow flight', type: 'boolean' },
  { key: 'enable-command-block', label: 'Command blocks', type: 'boolean' },
  { key: 'view-distance', label: 'View distance', type: 'number', min: 3, max: 32 },
  { key: 'simulation-distance', label: 'Simulation distance', type: 'number', min: 3, max: 32 },
  { key: 'spawn-protection', label: 'Spawn protection', type: 'number', min: 0, max: 1000 },
  { key: 'level-name', label: 'World folder name', type: 'text' },
  { key: 'level-seed', label: 'Level seed', type: 'text' },
  { key: 'enable-status', label: 'Show in server list', type: 'boolean' },
  { key: 'hide-online-players', label: 'Hide online players', type: 'boolean' },
];

const PLUGINS: PanelPlugin[] = [
  {
    id: 'geyser',
    name: 'Geyser',
    description: 'Let Minecraft Bedrock players join your Java server. Needs a second allocation for the Bedrock UDP port.',
    provider: 'modrinth',
    project: 'geyser',
    extraPorts: [{ env: 'BEDROCK_PORT', label: 'Bedrock', protocol: 'udp' }],
  },
  {
    id: 'luckperms',
    name: 'LuckPerms',
    description: 'Advanced permission and rank manager with a web editor and commands.',
    provider: 'modrinth',
    project: 'luckperms',
  },
  {
    id: 'vault',
    name: 'Vault',
    description: 'API bridge that lets economy and permission plugins work together.',
    provider: 'modrinth',
    project: 'vault',
  },
  {
    id: 'essentialsx',
    name: 'EssentialsX',
    description: 'Homes, warps, kits, tpa, economy and many everyday commands.',
    provider: 'modrinth',
    project: 'essentialsx',
  },
  {
    id: 'spark',
    name: 'spark',
    description: 'Profiler that finds lag sources and shows TPS, CPU and memory reports.',
    provider: 'modrinth',
    project: 'spark',
  },
  {
    id: 'chunky',
    name: 'Chunky',
    description: 'Pre-generates world chunks so players do not cause lag while exploring.',
    provider: 'modrinth',
    project: 'chunky',
  },
  {
    id: 'squaremap',
    name: 'squaremap',
    description: 'Web map of your world with live player markers. Works with Geyser.',
    provider: 'modrinth',
    project: 'squaremap',
  },
];

export const DEFAULT_PANEL: PanelConfig = {
  screens: [
    {
      id: 'properties',
      label: 'Properties',
      type: 'properties',
      title: 'server.properties',
      description: 'Edit the Minecraft server settings. Values are written to server.properties in the server folder.',
      path: '/server.properties',
      fields: PROPERTY_FIELDS,
    },
    { id: 'plugins', label: 'Plugins', type: 'plugins', title: 'Plugins', description: 'Install plugins with one click. Plugins that need extra ports are checked against your allocations first.', plugins: PLUGINS },
    { id: 'players', label: 'Players', type: 'players', title: 'Players', description: 'See who is online and run common player actions.' },
  ],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function parseJsonRecord(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function panelForImage(image: { name?: string | null; info?: string | null; variables?: string | null } | null | undefined): PanelConfig | null {
  if (!image) return null;
  const info = parseJsonRecord(image.info);
  if (isRecord(info.panel) && Array.isArray(info.panel.screens)) {
    const screens = info.panel.screens.filter(
      (screen): screen is PanelScreen =>
        isRecord(screen) && typeof screen.id === 'string' && typeof screen.label === 'string' && typeof screen.type === 'string',
    );
    if (screens.length > 0) return { screens };
  }
  const features = Array.isArray(info.features) ? info.features.map(String) : [];
  const name = String(image.name ?? '').toLowerCase();
  const looksMinecraft = name.includes('minecraft') || name.includes('paper') || name.includes('vanilla') || name.includes('fabric') || features.includes('players') || features.includes('worlds');
  if (looksMinecraft) return DEFAULT_PANEL;
  return null;
}

/** Reads a `key=value` file and returns the value map and original lines. */
export function parseProperties(text: string): { values: Record<string, string>; lines: string[] } {
  const values: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
    const index = trimmed.indexOf('=');
    if (index <= 0) continue;
    values[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
  }
  return { values, lines };
}

/** Writes updates into a properties file, keeping comments and unknown keys in place. */
export function mergeProperties(text: string, updates: Record<string, string>): string {
  const { lines } = parseProperties(text);
  const remaining = new Map(Object.entries(updates));
  const output = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) return line;
    const index = trimmed.indexOf('=');
    if (index <= 0) return line;
    const key = trimmed.slice(0, index).trim();
    if (!remaining.has(key)) return line;
    const value = remaining.get(key) ?? '';
    remaining.delete(key);
    return `${key}=${value}`;
  });
  if (remaining.size > 0) {
    while (output.length > 0 && output[output.length - 1] === '') output.pop();
    for (const [key, value] of remaining) output.push(`${key}=${value}`);
  }
  return output.join('\n').replace(/\n*$/, '\n');
}

export type PortAllocation = { host: string; container: string; raw: string; primary: boolean };

export function serverAllocations(server: { Ports: string }): PortAllocation[] {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(server.Ports || '[]');
  } catch {
    parsed = null;
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry) => {
    if (typeof entry === 'string' && entry.trim()) {
      const [host, container] = entry.trim().split(':');
      return [{ host: host || '', container: container || host || '', raw: entry.trim(), primary: false }];
    }
    if (!isRecord(entry)) return [];
    const raw = String((entry as { Port?: unknown }).Port ?? '').trim();
    if (!raw) return [];
    const [host, container] = raw.split(':');
    return [{ host: host || '', container: container || host || '', raw, primary: (entry as { primary?: unknown }).primary === true }];
  });
}

export function variableMap(server: { Variables: string | null }): Record<string, string> {
  const map: Record<string, string> = {};
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(server.Variables || '[]');
  } catch {
    parsed = null;
  }
  if (!Array.isArray(parsed)) return map;
  for (const entry of parsed) {
    if (!isRecord(entry)) continue;
    const name = String(entry.env_variable ?? entry.env ?? '').trim();
    if (!name) continue;
    map[name] = entry.value === null || entry.value === undefined ? '' : String(entry.value);
  }
  return map;
}

export function withVariable(current: string | null, env: string, value: string): string {
  let list: Array<Record<string, unknown>> = [];
  try {
    const parsed: unknown = JSON.parse(current || '[]');
    if (Array.isArray(parsed)) list = parsed.filter((entry): entry is Record<string, unknown> => isRecord(entry));
  } catch {
    list = [];
  }
  const existing = list.find((entry) => String(entry.env_variable ?? entry.env ?? '') === env);
  if (existing) existing.value = value;
  else list.push({ env_variable: env, value });
  return JSON.stringify(list);
}

export function addressesFor(server: { Ports: string; Variables: string | null }, node: { address: string }, config: PanelConfig | null): PanelAddress[] {
  const allocations = serverAllocations(server);
  const primary = allocations.find((entry) => entry.primary) ?? allocations[0];
  const host = node.address;
  const addresses: PanelAddress[] = [];
  if (primary) addresses.push({ label: 'Java', host, port: primary.host, protocol: 'tcp' });
  const variables = variableMap(server);
  const seen = new Set<string>();
  for (const screen of config?.screens ?? []) {
    for (const plugin of screen.plugins ?? []) {
      for (const extra of plugin.extraPorts ?? []) {
        const port = variables[extra.env];
        if (!port || seen.has(extra.env)) continue;
        seen.add(extra.env);
        addresses.push({ label: extra.label, host, port, protocol: extra.protocol || 'tcp' });
      }
    }
  }
  return addresses;
}

export { PROPERTY_FIELDS, PLUGINS };
