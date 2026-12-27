import { Hono } from 'hono';
import prisma from '../../db';
import { DaemonClient, daemonScheme } from '../../lib/daemon';
import { parseId } from '../../lib/validation';
import type { AppEnv, SessionUser } from '../../types/app';
import {
  addDomain,
  createWebsite,
  deleteWebsite,
  deployWebsite,
  getWebsite,
  listWebsites,
  removeDomain,
  syncNodeProxy,
  websiteAction,
  websiteLogs,
  writeWebsiteFiles,
} from '../websites/websites.service';
import { publicUserSelect } from '../users/users.service';
import { nodeSelect } from '../nodes/nodes.service';
import { serverSelect } from '../servers/servers.service';
import { buildStartConfig, serverDaemonSelect } from '../servers/servers.daemon';
import { openApiDocument } from './openapi';

/**
 * MCP (Model Context Protocol) server over HTTP JSON-RPC 2.0.
 *
 * Auth is an Airlink API key (`Authorization: Bearer <key>`). Each tool checks
 * one `airlink.api.*` permission, so an MCP client can never do more than the
 * key allows. Transport is plain request/response JSON, which works with MCP
 * clients that talk Streamable HTTP without SSE.
 */

type ApiKeyRow = {
  id: number;
  name: string | null;
  active: boolean;
  permissions: string;
  userId: number | null;
};

type RpcId = string | number | null;

type ToolDefinition = {
  name: string;
  description: string;
  permission?: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>, actor: SessionUser) => Promise<unknown> | unknown;
};

async function sha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function allowed(granted: string[], needed?: string): boolean {
  if (!needed) return true;
  return granted.some(
    (entry) => entry === needed || (entry.endsWith('.*') && needed.startsWith(entry.slice(0, -1))),
  );
}

async function resolveKey(header: string | undefined): Promise<ApiKeyRow | null> {
  if (!header?.startsWith('Bearer ')) return null;
  const rawKey = header.slice(7).trim();
  if (!rawKey) return null;
  const settings = await prisma.settings.findUnique({ where: { id: 1 } });
  const lookupKey = settings?.hashApiKeys ? await sha256(rawKey) : rawKey;
  const key = await prisma.apiKey.findUnique({
    where: { key: lookupKey },
    select: { id: true, name: true, active: true, permissions: true, userId: true },
  });
  if (!key || !key.active) return null;
  return key;
}

function parsePermissions(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function textArg(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  return typeof value === 'string' ? value.trim() : '';
}

const tools: ToolDefinition[] = [
  {
    name: 'panel_status',
    description: 'Get panel version, counts of users, nodes, servers and images.',
    inputSchema: { type: 'object', properties: {} },
    async run(_args, actor) {
      if (!actor.isAdmin) {
        const [servers, websites] = await Promise.all([
          prisma.server.count({ where: { ownerId: actor.id } }),
          listWebsites(actor).then((rows) => rows.length),
        ]);
        return { counts: { servers, websites } };
      }
      const [users, nodes, servers, images] = await Promise.all([
        prisma.users.count(),
        prisma.node.count(),
        prisma.server.count(),
        prisma.images.count(),
      ]);
      return { counts: { users, nodes, servers, images } };
    },
  },
  {
    name: 'list_servers',
    description: 'List all servers.',
    permission: 'airlink.api.servers.read',
    inputSchema: { type: 'object', properties: {} },
    run: (_args, actor) =>
      prisma.server.findMany({
        where: actor.isAdmin ? undefined : { ownerId: actor.id },
        select: serverSelect,
      }),
  },
  {
    name: 'get_server',
    description: 'Get one server by UUID.',
    permission: 'airlink.api.servers.read',
    inputSchema: {
      type: 'object',
      required: ['uuid'],
      properties: { uuid: { type: 'string' } },
    },
    async run(args, actor) {
      const uuid = textArg(args, 'uuid');
      const server = await prisma.server.findUnique({ where: { UUID: uuid }, select: serverSelect });
      if (!server || (!actor.isAdmin && server.ownerId !== actor.id)) throw new Error('SERVER_NOT_FOUND');
      return server;
    },
  },
  {
    name: 'list_nodes',
    description: 'List all nodes. Daemon keys are never returned.',
    permission: 'airlink.api.nodes.read',
    inputSchema: { type: 'object', properties: {} },
    async run(_args, actor) {
      if (!actor.isAdmin) throw new Error('ADMIN_REQUIRED');
      return prisma.node.findMany({ select: nodeSelect });
    },
  },
  {
    name: 'get_node',
    description: 'Get one node by numeric id.',
    permission: 'airlink.api.nodes.read',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    async run(args, actor) {
      if (!actor.isAdmin) throw new Error('ADMIN_REQUIRED');
      const node = await prisma.node.findUnique({
        where: { id: parseId(String(args.id ?? '')) },
        select: nodeSelect,
      });
      if (!node) throw new Error('NODE_NOT_FOUND');
      return node;
    },
  },
  {
    name: 'list_users',
    description: 'List users without password hashes.',
    permission: 'airlink.api.users.read',
    inputSchema: { type: 'object', properties: {} },
    async run(_args, actor) {
      if (!actor.isAdmin) throw new Error('ADMIN_REQUIRED');
      return prisma.users.findMany({ select: publicUserSelect });
    },
  },
  {
    name: 'get_user',
    description: 'Get one user by numeric id.',
    permission: 'airlink.api.users.read',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    async run(args, actor) {
      if (!actor.isAdmin) throw new Error('ADMIN_REQUIRED');
      const user = await prisma.users.findUnique({
        where: { id: parseId(String(args.id ?? '')) },
        select: publicUserSelect,
      });
      if (!user) throw new Error('USER_NOT_FOUND');
      return user;
    },
  },
  {
    name: 'list_images',
    description: 'List server images / eggs.',
    permission: 'airlink.api.images.read',
    inputSchema: { type: 'object', properties: {} },
    async run(_args, actor) {
      if (!actor.isAdmin) throw new Error('ADMIN_REQUIRED');
      return prisma.images.findMany({ orderBy: { id: 'asc' } });
    },
  },
  {
    name: 'list_backups',
    description: 'List backups stored for a server (id, name, size, created time).',
    permission: 'airlink.api.servers.read',
    inputSchema: {
      type: 'object',
      required: ['uuid'],
      properties: { uuid: { type: 'string' } },
    },
    async run(args, actor) {
      const uuid = textArg(args, 'uuid');
      const server = await prisma.server.findUnique({
        where: { UUID: uuid },
        select: { ownerId: true },
      });
      if (!server || (!actor.isAdmin && server.ownerId !== actor.id)) throw new Error('SERVER_NOT_FOUND');
      const backups = await prisma.backup.findMany({
        where: { serverId: uuid },
        orderBy: { createdAt: 'desc' },
      });
      return backups.map((backup) => ({
        id: backup.id,
        UUID: backup.UUID,
        name: backup.name,
        serverId: backup.serverId,
        size: backup.size === null ? null : Number(backup.size),
        createdAt: backup.createdAt,
      }));
    },
  },
  {
    name: 'server_power',
    description: 'Send start, stop, kill or restart to a server through its node daemon.',
    permission: 'airlink.api.servers.write',
    inputSchema: {
      type: 'object',
      required: ['uuid', 'action'],
      properties: {
        uuid: { type: 'string' },
        action: { type: 'string', enum: ['start', 'stop', 'kill', 'restart'] },
      },
    },
    async run(args, actor) {
      const uuid = textArg(args, 'uuid');
      const action = textArg(args, 'action');
      if (!['start', 'stop', 'kill', 'restart'].includes(action)) {
        throw new Error('INVALID_POWER_ACTION');
      }
      const server = await prisma.server.findUnique({
        where: actor.isAdmin ? { UUID: uuid } : { UUID: uuid, ownerId: actor.id },
        select: serverDaemonSelect,
      });
      if (!server) throw new Error('SERVER_NOT_FOUND');
      if (action !== 'stop' && action !== 'kill' && server.Suspended) {
        throw new Error('SERVER_SUSPENDED');
      }
      const daemon = new DaemonClient(server.node, await daemonScheme());
      if (action === 'start') return daemon.start(buildStartConfig(server));
      if (action === 'stop') return daemon.stop(server.UUID, server.image.stop ?? undefined);
      if (action === 'kill') return daemon.kill(server.UUID);
      const status = await daemon.status(server.UUID);
      if (status.exists && status.running) {
        await daemon.stop(server.UUID, server.image.stop ?? undefined);
      }
      return daemon.start(buildStartConfig(server));
    },
  },
  {
    name: 'server_command',
    description: 'Send a console command to a running server.',
    permission: 'airlink.api.servers.write',
    inputSchema: {
      type: 'object',
      required: ['uuid', 'command'],
      properties: { uuid: { type: 'string' }, command: { type: 'string' } },
    },
    async run(args, actor) {
      const server = await requireDaemonServer(textArg(args, 'uuid'), actor);
      const command = textArg(args, 'command');
      if (!command) throw new Error('COMMAND_REQUIRED');
      const daemon = new DaemonClient(server.node, await daemonScheme());
      return daemon.command(server.UUID, command);
    },
  },
  {
    name: 'server_files_list',
    description: 'List files and folders in a server volume.',
    permission: 'airlink.api.servers.write',
    inputSchema: {
      type: 'object',
      required: ['uuid'],
      properties: { uuid: { type: 'string' }, path: { type: 'string', description: 'Folder path, default /' } },
    },
    async run(args, actor) {
      const server = await requireDaemonServer(textArg(args, 'uuid'), actor);
      const daemon = new DaemonClient(server.node, await daemonScheme());
      return daemon.fsList(server.UUID, textArg(args, 'path') || '/');
    },
  },
  {
    name: 'server_file_read',
    description: 'Read one text file from a server volume.',
    permission: 'airlink.api.servers.write',
    inputSchema: {
      type: 'object',
      required: ['uuid', 'path'],
      properties: { uuid: { type: 'string' }, path: { type: 'string' } },
    },
    async run(args, actor) {
      const server = await requireDaemonServer(textArg(args, 'uuid'), actor);
      const daemon = new DaemonClient(server.node, await daemonScheme());
      return { path: textArg(args, 'path'), content: await daemon.fsRead(server.UUID, textArg(args, 'path')) };
    },
  },
  {
    name: 'server_file_write',
    description: 'Create or replace a text file in a server volume.',
    permission: 'airlink.api.servers.write',
    inputSchema: {
      type: 'object',
      required: ['uuid', 'path', 'content'],
      properties: {
        uuid: { type: 'string' },
        path: { type: 'string' },
        content: { type: 'string' },
      },
    },
    async run(args, actor) {
      const server = await requireDaemonServer(textArg(args, 'uuid'), actor);
      const daemon = new DaemonClient(server.node, await daemonScheme());
      return daemon.fsWrite(server.UUID, textArg(args, 'path'), textArg(args, 'content'));
    },
  },
  {
    name: 'list_websites',
    description: 'List hosted websites with their domains, status and URLs.',
    permission: 'airlink.api.websites.read',
    inputSchema: { type: 'object', properties: {} },
    run: (_args, actor) => listWebsites(actor),
  },
  {
    name: 'get_website',
    description: 'Get one website by id, including domains, container status and URL.',
    permission: 'airlink.api.websites.read',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    async run(args, actor) {
      return getWebsite(actor, parseId(String(args.id ?? '')));
    },
  },
  {
    name: 'deploy_website',
    description:
      'One-step website deploy: create the site (static, php, node, python, docker or proxy), write the given files, start the container, and add a domain with HTTPS when given. Use this when the user asks to create and publish a website.',
    permission: 'airlink.api.websites.write',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'Website name' },
        kind: { type: 'string', enum: ['static', 'php', 'node', 'python', 'docker', 'proxy'], description: 'Website type, default static' },
        files: {
          type: 'array',
          description: 'Files to write, e.g. [{ path: "index.html", content: "<h1>Hi</h1>" }]',
          items: {
            type: 'object',
            required: ['path', 'content'],
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
              encoding: { type: 'string', enum: ['utf8', 'base64'] },
            },
          },
        },
        env: { type: 'object', description: 'Environment variables as a string map' },
        startCommand: { type: 'string', description: 'Override the container start command' },
        image: { type: 'string', description: 'Docker image for kind=docker or a custom runtime' },
        containerPort: { type: 'integer', description: 'Port the app listens on inside the container' },
        upstream: { type: 'string', description: 'Target http(s) URL for kind=proxy' },
        domain: { type: 'string', description: 'Domain to attach, e.g. site.example.com' },
        ssl: { type: 'string', enum: ['letsencrypt', 'internal', 'none'], description: 'HTTPS mode for the domain, default letsencrypt' },
        nodeId: { type: 'integer', description: 'Node id, default the first node' },
      },
    },
    async run(args, actor) {
      const input: Record<string, unknown> = {
        name: textArg(args, 'name'),
        kind: textArg(args, 'kind') || 'static',
      };
      for (const key of ['env', 'image', 'upstream', 'nodeId', 'containerPort', 'hostPort']) {
        if (args[key] !== undefined) input[key] = args[key];
      }
      const command = textArg(args, 'startCommand');
      if (command) input.command = command;

      const created = await createWebsite(actor, input);
      if (Array.isArray(args.files) && args.files.length > 0) {
        await writeWebsiteFiles(actor, created.id, args.files);
        await deployWebsite(actor, created.id);
      }
      const domain = textArg(args, 'domain');
      if (domain) {
        await addDomain(actor, created.id, { domain, ssl: textArg(args, 'ssl') || 'letsencrypt' });
      }
      return getWebsite(actor, created.id);
    },
  },
  {
    name: 'create_website',
    description: 'Create a website without files. Kinds: static, php, node, python, docker, proxy.',
    permission: 'airlink.api.websites.write',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        kind: { type: 'string', enum: ['static', 'php', 'node', 'python', 'docker', 'proxy'] },
        image: { type: 'string' },
        containerPort: { type: 'integer' },
        command: { type: 'string' },
        upstream: { type: 'string' },
        env: { type: 'object' },
        nodeId: { type: 'integer' },
      },
    },
    run: (args, actor) => createWebsite(actor, args),
  },
  {
    name: 'put_website_files',
    description: 'Write files into a website folder. Use kind static/php immediately, or call website_action restart after.',
    permission: 'airlink.api.websites.write',
    inputSchema: {
      type: 'object',
      required: ['id', 'files'],
      properties: {
        id: { type: 'integer' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            required: ['path', 'content'],
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
              encoding: { type: 'string', enum: ['utf8', 'base64'] },
            },
          },
        },
      },
    },
    run: (args, actor) => writeWebsiteFiles(actor, parseId(String(args.id ?? '')), args.files),
  },
  {
    name: 'website_action',
    description: 'Start, stop or restart (re-deploy) a website container.',
    permission: 'airlink.api.websites.write',
    inputSchema: {
      type: 'object',
      required: ['id', 'action'],
      properties: {
        id: { type: 'integer' },
        action: { type: 'string', enum: ['start', 'stop', 'restart', 'deploy'] },
      },
    },
    async run(args, actor) {
      const id = parseId(String(args.id ?? ''));
      const action = textArg(args, 'action');
      if (action === 'deploy') return deployWebsite(actor, id);
      return websiteAction(actor, id, action);
    },
  },
  {
    name: 'add_website_domain',
    description: 'Attach a domain to a website. HTTPS mode: letsencrypt (default), internal or none. DNS must point at the node.',
    permission: 'airlink.api.websites.write',
    inputSchema: {
      type: 'object',
      required: ['id', 'domain'],
      properties: {
        id: { type: 'integer' },
        domain: { type: 'string' },
        ssl: { type: 'string', enum: ['letsencrypt', 'internal', 'none'] },
      },
    },
    run: (args, actor) => addDomain(actor, parseId(String(args.id ?? '')), {
      domain: args.domain,
      ssl: args.ssl,
    }),
  },
  {
    name: 'remove_website_domain',
    description: 'Remove a domain from a website by domain id.',
    permission: 'airlink.api.websites.write',
    inputSchema: {
      type: 'object',
      required: ['id', 'domainId'],
      properties: { id: { type: 'integer' }, domainId: { type: 'integer' } },
    },
    run: (args, actor) => removeDomain(actor, parseId(String(args.id ?? '')), parseId(String(args.domainId ?? ''))),
  },
  {
    name: 'sync_website_domains',
    description: 'Push all domains of the website node to the Caddy proxy again (reloads HTTPS routes).',
    permission: 'airlink.api.websites.write',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    async run(args, actor) {
      const site = await getWebsite(actor, parseId(String(args.id ?? '')));
      return syncNodeProxy(site.nodeId);
    },
  },
  {
    name: 'website_logs',
    description: 'Read the last log lines of a website container.',
    permission: 'airlink.api.websites.read',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'integer' }, lines: { type: 'integer' } },
    },
    async run(args, actor) {
      const lines = typeof args.lines === 'number' && Number.isFinite(args.lines) ? Math.trunc(args.lines) : 200;
      return websiteLogs(actor, parseId(String(args.id ?? '')), lines);
    },
  },
  {
    name: 'delete_website',
    description: 'Delete a website, its container, files and domains.',
    permission: 'airlink.api.websites.write',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'integer' }, confirm: { type: 'boolean' } },
    },
    async run(args, actor) {
      if (args.confirm !== true) throw new Error('Set confirm: true to delete a website.');
      return deleteWebsite(actor, parseId(String(args.id ?? '')));
    },
  },
];

/**
 * Every tool runs as the owner of the API key. Admin owners see all resources;
 * other owners only see and control their own servers and websites.
 */
async function requireDaemonServer(uuid: string, actor: SessionUser) {
  if (!uuid) throw new Error('SERVER_UUID_REQUIRED');
  const server = await prisma.server.findUnique({
    where: actor.isAdmin ? { UUID: uuid } : { UUID: uuid, ownerId: actor.id },
    select: serverDaemonSelect,
  });
  if (!server) throw new Error('SERVER_NOT_FOUND');
  return server;
}

const prompts = [
  {
    name: 'create_and_deploy_website',
    title: 'Create a website and deploy it',
    description: 'Build a website from generated files and publish it on this Airlink panel with HTTPS.',
    arguments: [
      { name: 'name', description: 'Name of the website', required: true },
      { name: 'description', description: 'What the website is about', required: false },
      { name: 'domain', description: 'Domain name to attach (optional)', required: false },
      { name: 'kind', description: 'static, php, node, python, docker or proxy (default static)', required: false },
    ],
    text: (args: Record<string, string>) => `Create and deploy a website on this Airlink panel with the Airlink MCP tools.

Website: ${args.name || 'website'}
Description: ${args.description || 'not given'}
Type: ${args.kind || 'static'}
Domain: ${args.domain || 'none yet'}

Steps:
1. Call list_nodes to check that a node is online, and list_websites to avoid name clashes.
2. Write the full website (index.html, styles, scripts, or the app files for node/python/php).
3. Call deploy_website with { name, kind, files: [{ path, content }, ...], domain, ssl: "letsencrypt" }.
4. If a domain is set, tell the user to point its DNS A record at the node address. HTTPS is then handled by Caddy on the node.
5. For later edits call put_website_files, then website_action with action "restart" (node/python/docker) or nothing for static/php.
6. Finish with the website id, its URL, its domain and the remaining DNS step.`,
  },
  {
    name: 'manage_server',
    title: 'Control a game server',
    description: 'Start, stop or restart a server, read files and send console commands.',
    arguments: [
      { name: 'uuid', description: 'Server UUID', required: true },
      { name: 'task', description: 'What to do with the server', required: false },
    ],
    text: (args: Record<string, string>) => `Work on Airlink server ${args.uuid || '(uuid missing)'}.
Task: ${args.task || 'check the server state'}.

Use list_servers / get_server first, then server_power (start, stop, restart, kill), server_command, server_files_list, server_file_read or server_file_write. Report what changed.`,
  },
];

const PROTOCOL_VERSION = '2025-06-18';

function rpcResult(id: RpcId, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id: RpcId, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export const platformRoutes = new Hono<AppEnv>();

platformRoutes.get('/api/openapi.json', (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(openApiDocument(new URL(c.req.url).origin));
});

platformRoutes.get('/api/mcp', async (c) => {
  const key = await resolveKey(c.req.header('Authorization'));
  if (!key) return c.json({ error: 'Invalid API key', code: 'API_KEY_INVALID' }, 401);
  return c.json({
    name: 'airlink',
    protocolVersion: PROTOCOL_VERSION,
    transport: 'http-jsonrpc',
    endpoint: '/api/mcp',
    tools: tools.map((tool) => ({ name: tool.name, description: tool.description, permission: tool.permission ?? null })),
    prompts: prompts.map((prompt) => ({ name: prompt.name, description: prompt.description })),
  });
});

platformRoutes.post('/api/mcp', async (c) => {
  const key = await resolveKey(c.req.header('Authorization'));
  if (!key) return c.json(rpcError(null, -32001, 'Invalid or missing API key'), 401);
  const owner = key.userId === null ? null : await prisma.users.findUnique({ where: { id: key.userId } });
  if (!owner) return c.json(rpcError(null, -32001, 'API key has no valid owner user'), 401);
  const actor: SessionUser = {
    id: owner.id,
    email: owner.email,
    username: owner.username ?? owner.email,
    isAdmin: owner.isAdmin,
    description: owner.description ?? '',
  };

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(rpcError(null, -32700, 'Parse error'), 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json(rpcError(null, -32600, 'Invalid Request'), 400);
  }
  const request = body as Record<string, unknown>;
  const id = (typeof request.id === 'string' || typeof request.id === 'number') ? request.id : null;
  const method = typeof request.method === 'string' ? request.method : '';
  const params = request.params && typeof request.params === 'object' && !Array.isArray(request.params)
    ? request.params as Record<string, unknown>
    : {};
  const granted = parsePermissions(key.permissions);

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return c.body(null, 202);
  }

  if (method === 'initialize') {
    return c.json(rpcResult(id, {
      protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
      serverInfo: { name: 'airlink', version: '0.2.0' },
      instructions:
        'Airlink panel and website hosting tools. To publish a website: call list_nodes, then deploy_website with the site name, kind (static, php, node, python, docker or proxy), the files to write and a domain. ' +
        'Domains get HTTPS from Caddy on the node (ssl: letsencrypt, internal or none); point the DNS A record of the domain at the node address first. ' +
        'For later changes use put_website_files and website_action. Servers can be controlled with server_power, server_command and the server_file_* tools. ' +
        'Every tool checks one airlink.api.* permission on the API key. Request the prompt create_and_deploy_website for the full workflow.',
    }));
  }

  if (method === 'prompts/list') {
    return c.json(rpcResult(id, {
      prompts: prompts.map((prompt) => ({
        name: prompt.name,
        description: prompt.description,
        arguments: prompt.arguments,
      })),
    }));
  }

  if (method === 'prompts/get') {
    const name = typeof params.name === 'string' ? params.name : '';
    const prompt = prompts.find((entry) => entry.name === name);
    if (!prompt) return c.json(rpcError(id, -32602, `Unknown prompt: ${name}`), 200);
    const rawArgs = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
      ? params.arguments as Record<string, unknown>
      : {};
    const args: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawArgs)) {
      if (typeof value === 'string') args[key] = value;
    }
    return c.json(rpcResult(id, {
      description: prompt.description,
      messages: [{ role: 'user', content: { type: 'text', text: prompt.text(args) } }],
    }));
  }

  if (method === 'ping') return c.json(rpcResult(id, {}));

  if (method === 'tools/list') {
    return c.json(rpcResult(id, {
      tools: tools
        .filter((tool) => allowed(granted, tool.permission))
        .map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
    }));
  }

  if (method === 'tools/call') {
    const name = typeof params.name === 'string' ? params.name : '';
    const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
      ? params.arguments as Record<string, unknown>
      : {};
    const tool = tools.find((entry) => entry.name === name);
    if (!tool) return c.json(rpcError(id, -32602, `Unknown tool: ${name}`), 200);
    if (!allowed(granted, tool.permission)) {
      return c.json(rpcError(id, -32003, `API key lacks permission ${tool.permission}`), 200);
    }
    try {
      const result = await tool.run(args, actor);
      return c.json(rpcResult(id, {
        content: [{ type: 'text', text: JSON.stringify(result) }],
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Tool failed';
      return c.json(rpcResult(id, {
        isError: true,
        content: [{ type: 'text', text: message }],
      }));
    }
  }

  return c.json(rpcError(id, -32601, `Method not found: ${method}`), 200);
});
