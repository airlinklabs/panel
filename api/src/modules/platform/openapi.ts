import { env } from '../../config/env';

/**
 * Hand-written OpenAPI 3.1 document. Kept beside the routes so a contributor
 * can add an endpoint and its description in the same pull request. The
 * frontend `/docs` page renders this document directly.
 */

type Schema = Record<string, unknown>;

const string = { type: 'string' } as Schema;
const id = { type: 'integer', minimum: 1 } as Schema;
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });

const dataOf = (schema: Schema): Schema => ({
  type: 'object',
  properties: { data: schema },
});
const envelope = (schema: Schema): Schema => ({
  type: 'object',
  required: ['data'],
  properties: { data: schema },
});
const json = (schema: Schema): Record<string, unknown> => ({
  required: true,
  content: { 'application/json': { schema } },
});

function op(
  method: string,
  summary: string,
  tag: string,
  options: {
    auth?: 'public' | 'session' | 'admin' | 'api-key';
    body?: Schema;
    parameters?: Array<{ name: string; in: 'path' | 'query'; required?: boolean; description?: string; schema?: Schema }>;
    response?: Schema;
    description?: string;
  } = {},
): [string, Record<string, unknown>] {
  const auth = options.auth ?? 'session';
  const operation: Record<string, unknown> = {
    summary,
    tags: [tag],
    description: options.description ?? `Auth: ${auth}`,
    'x-auth': auth,
    security:
      auth === 'public'
        ? []
        : auth === 'api-key'
          ? [{ bearerAuth: [] }]
          : [{ cookieAuth: [] }],
  };
  if (options.parameters?.length) {
    operation.parameters = options.parameters.map((parameter) => ({
      name: parameter.name,
      in: parameter.in,
      required: parameter.in === 'path' ? true : parameter.required === true,
      description: parameter.description,
      schema: parameter.schema ?? string,
    }));
  }
  if (options.body) operation.requestBody = json(options.body);
  operation.responses = {
    '200': json(options.response ?? envelope({ type: 'object' })),
    default: json({ $ref: '#/components/schemas/Error' }),
  };
  return [method, operation];
}

function path(...entries: Array<[string, Record<string, unknown>]>): Record<string, unknown> {
  return Object.fromEntries(entries);
}

const uuidParam = { name: 'uuid', in: 'path', description: 'Server UUID', schema: string } as const;
const idParam = { name: 'id', in: 'path', description: 'Numeric id', schema: id } as const;
const pathQuery = { name: 'path', in: 'query', description: 'Absolute path inside the server volume', schema: string } as const;

export function openApiDocument(origin: string) {
  const doc = {
    openapi: '3.1.0',
    info: {
      title: 'Airlink API',
      version: env.version,
      description:
        'API-first panel for Airlink. All panel screens and tools use these JSON endpoints. ' +
        'Browser calls use the session cookie (`connect.sid`); server-to-server calls use an API key ' +
        '(`Authorization: Bearer <key>`) with `airlink.api.<resource>.<read|write>` permissions.',
    },
    servers: [{ url: origin, description: 'Current panel API origin' }],
    tags: [
      { name: 'Health' },
      { name: 'Setup' },
      { name: 'Auth' },
      { name: 'Account' },
      { name: 'API keys' },
      { name: 'Settings' },
      { name: 'Users' },
      { name: 'Nodes' },
      { name: 'Images' },
      { name: 'Servers' },
      { name: 'Client API', description: 'API-key access for every user to their own servers and websites.' },
      { name: 'Application API', description: 'API-key access for admin keys to all panel resources.' },
      { name: 'Websites' },
      { name: 'Folders' },
      { name: 'Search' },
      { name: 'Analytics' },
      { name: 'System' },
      { name: 'API keys (v1)' },
      { name: 'Platform' },
    ],
    paths: {
      '/api/health': path(
        op('get', 'Health and active drivers', 'Health', { auth: 'public' }),
      ),
      '/api/v1/ping': path(
        op('get', 'v1 compatibility ping', 'Health', { auth: 'public' }),
      ),
      '/api/setup/status': path(
        op('get', 'Is first-run setup required?', 'Setup', { auth: 'public' }),
      ),
      '/api/setup/admin': path(
        op('post', 'Create the first admin account', 'Setup', {
          auth: 'public',
          body: {
            type: 'object',
            required: ['email', 'username', 'password', 'confirmPassword'],
            properties: {
              email: string,
              username: string,
              password: string,
              confirmPassword: string,
              panelName: string,
              language: string,
            },
          },
        }),
      ),
      '/api/auth/registration-status': path(
        op('get', 'Registration status', 'Auth', { auth: 'public' }),
      ),
      '/api/auth/login': path(
        op('post', 'Log in with email or username', 'Auth', {
          auth: 'public',
          body: {
            type: 'object',
            required: ['identifier', 'password'],
            properties: { identifier: string, password: string },
          },
        }),
      ),
      '/api/auth/register': path(
        op('post', 'Register a public account (after setup, if enabled)', 'Auth', {
          auth: 'public',
          body: {
            type: 'object',
            required: ['email', 'username', 'password'],
            properties: { email: string, username: string, password: string },
          },
        }),
      ),
      '/api/auth/logout': path(op('post', 'Destroy the current session', 'Auth', { auth: 'session' })),
      '/api/auth/me': path(op('get', 'Current session user or null', 'Auth', { auth: 'public' })),
      '/api/account/profile': path(
        op('put', 'Update your own email, username and description', 'Account', {
          auth: 'session',
          body: { type: 'object', properties: { email: string, username: string, description: string } },
        }),
      ),
      '/api/account/password': path(
        op('put', 'Change your password (requires the current password)', 'Account', {
          auth: 'session',
          body: { type: 'object', required: ['currentPassword', 'newPassword'], properties: { currentPassword: string, newPassword: string } },
        }),
      ),
      '/api/account/login-history': path(
        op('get', 'Recent login history for your account', 'Account', { auth: 'session' }),
      ),
      '/api/keys': path(
        op('get', 'List API keys (raw key hidden)', 'API keys', { auth: 'admin' }),
        op('post', 'Create an API key (raw key returned once)', 'API keys', {
          auth: 'admin',
          body: {
            type: 'object',
            required: ['name'],
            properties: {
              name: string,
              description: string,
              permissions: { type: 'array', items: string },
            },
          },
        }),
      ),
      '/api/keys/{id}': path(
        op('patch', 'Enable, disable, rename or change permissions of a key', 'API keys', {
          auth: 'admin',
          parameters: [idParam],
          body: {
            type: 'object',
            properties: {
              name: string,
              description: string,
              active: { type: 'boolean' },
              permissions: { type: 'array', items: string },
            },
          },
        }),
        op('delete', 'Delete an API key', 'API keys', { auth: 'admin', parameters: [idParam] }),
      ),
      '/api/settings/public': path(op('get', 'Public panel branding and settings', 'Settings', { auth: 'public' })),
      '/api/settings/appearance': path(
        op('get', 'Active theme ids', 'Settings', { auth: 'public' }),
        op('put', 'Set active theme ids', 'Settings', {
          auth: 'admin',
          body: {
            type: 'object',
            properties: { theme: string, lightTheme: string, darkTheme: string },
          },
        }),
      ),
      '/api/settings/security': path(
        op('get', 'Security settings (registration, rate limit, login lockout, banned IPs, daemon HTTPS)', 'Settings', { auth: 'admin' }),
        op('put', 'Update security settings', 'Settings', {
          auth: 'admin',
          body: {
            type: 'object',
            properties: {
              allowRegistration: { type: 'boolean' },
              rateLimitEnabled: { type: 'boolean' },
              rateLimitRpm: { type: 'integer' },
              bannedIps: { type: 'array', items: string },
              loginMaxAttempts: { type: 'integer' },
              loginLockoutMinutes: { type: 'integer' },
              enforceDaemonHttps: { type: 'boolean' },
              behindReverseProxy: { type: 'boolean' },
              hashApiKeys: { type: 'boolean' },
              uploadLimit: { type: 'integer' },
            },
          },
        }),
      ),
      '/api/settings/security/ban-ip': path(
        op('post', 'Add an IP address to the banned list', 'Settings', {
          auth: 'admin',
          body: { type: 'object', required: ['ip'], properties: { ip: string } },
        }),
      ),
      '/api/settings/security/unban-ip': path(
        op('post', 'Remove an IP address from the banned list', 'Settings', {
          auth: 'admin',
          body: { type: 'object', required: ['ip'], properties: { ip: string } },
        }),
      ),
      '/api/settings/server-creation': path(
        op('get', 'Server creation limits and toggle', 'Settings', { auth: 'admin' }),
        op('put', 'Update server creation limits and toggle', 'Settings', {
          auth: 'admin',
          body: {
            type: 'object',
            properties: {
              allowUserCreateServer: { type: 'boolean' },
              defaultServerLimit: id,
              defaultMaxMemory: id,
              defaultMaxCpu: id,
              defaultMaxStorage: id,
            },
          },
        }),
      ),
      '/api/users': path(
        op('get', 'List users', 'Users', { auth: 'admin' }),
        op('post', 'Create user', 'Users', {
          auth: 'admin',
          body: {
            type: 'object',
            required: ['email', 'username', 'password'],
            properties: { email: string, username: string, password: string, description: string, isAdmin: { type: 'boolean' } },
          },
        }),
      ),
      '/api/users/{id}': path(
        op('get', 'Get user', 'Users', { auth: 'admin', parameters: [idParam] }),
        op('put', 'Update user', 'Users', {
          auth: 'admin',
          parameters: [idParam],
          body: {
            type: 'object',
            properties: {
              email: string,
              username: string,
              password: string,
              description: string,
              isAdmin: { type: 'boolean' },
              serverLimit: { type: ['integer', 'null'] },
              maxMemory: { type: ['integer', 'null'] },
              maxCpu: { type: ['integer', 'null'] },
              maxStorage: { type: ['integer', 'null'] },
            },
          },
        }),
        op('delete', 'Delete user (guards: self, last admin, owned servers)', 'Users', {
          auth: 'admin',
          parameters: [idParam],
        }),
      ),
      '/api/nodes': path(
        op('get', 'List nodes (keys hidden)', 'Nodes', { auth: 'admin' }),
        op('post', 'Create node (returns the daemon key once)', 'Nodes', {
          auth: 'admin',
          body: {
            type: 'object',
            required: ['name', 'address', 'port', 'ram', 'cpu', 'disk'],
            properties: {
              name: string,
              address: string,
              port: { type: 'integer' },
              ram: { type: 'number' },
              cpu: { type: 'number' },
              disk: { type: 'number' },
            },
          },
        }),
      ),
      '/api/nodes/{id}': path(
        op('get', 'Get node', 'Nodes', { auth: 'admin', parameters: [idParam] }),
        op('put', 'Update node', 'Nodes', {
          auth: 'admin',
          parameters: [idParam],
          body: {
            type: 'object',
            properties: {
              name: string,
              address: string,
              port: { type: 'integer' },
              ram: { type: 'number' },
              cpu: { type: 'number' },
              disk: { type: 'number' },
              allocatedPorts: { type: 'array', items: { type: 'integer' } },
            },
          },
        }),
        op('delete', 'Delete node', 'Nodes', { auth: 'admin', parameters: [idParam] }),
      ),
      '/api/nodes/{id}/key': path(
        op('get', 'Read the daemon key of a node (admin). Used to build the node setup command.', 'Nodes', {
          auth: 'admin',
          parameters: [idParam],
        }),
        op('put', 'Change the daemon key of a node. Send an empty key or no key to generate a random one. Returns the new key once.', 'Nodes', {
          auth: 'admin',
          parameters: [idParam],
          body: {
            type: 'object',
            properties: {
              key: { type: 'string', description: '16 to 128 characters: letters, digits, dot, dash, underscore. Omit to generate.' },
            },
          },
        }),
      ),
      '/api/images': path(
        op('get', 'List images / eggs', 'Images', { auth: 'admin' }),
        op('post', 'Create image', 'Images', { auth: 'admin', body: { type: 'object' } }),
      ),
      '/api/images/import': path(
        op('post', 'Import a Pterodactyl or Airlink egg JSON', 'Images', {
          auth: 'admin',
          body: { type: 'object', properties: { json: string } },
        }),
      ),
      '/api/images/{id}': path(
        op('get', 'Get image', 'Images', { auth: 'admin', parameters: [idParam] }),
        op('put', 'Update image', 'Images', { auth: 'admin', parameters: [idParam], body: { type: 'object' } }),
        op('delete', 'Delete image', 'Images', { auth: 'admin', parameters: [idParam] }),
      ),
      '/api/images/{id}/export': path(
        op('get', 'Export image as a Pterodactyl egg', 'Images', { auth: 'admin', parameters: [idParam], response: { type: 'object' } }),
      ),
      '/api/servers': path(
        op('get', 'List servers visible to the current user', 'Servers', { auth: 'session' }),
        op('post', 'Create a server', 'Servers', {
          auth: 'session',
          body: {
            type: 'object',
            required: ['name', 'nodeId', 'imageId'],
            properties: {
              name: string,
              description: string,
              nodeId: id,
              imageId: id,
              dockerImage: { type: 'string', description: 'Optional; first variant is used when omitted' },
              Memory: { type: 'integer' },
              Cpu: { type: 'integer' },
              Storage: { type: 'integer' },
              ownerId: id,
              port: string,
              variables: { type: 'string' },
              allowStartupEdit: { type: 'boolean' },
            },
          },
        }),
      ),
      '/api/servers/catalog': path(
        op('get', 'Server creation catalog (nodes, images, limits)', 'Servers', { auth: 'session' }),
      ),
      '/api/servers/{uuid}': path(
        op('get', 'Get server', 'Servers', { auth: 'session', parameters: [uuidParam] }),
        op('put', 'Rename or update description', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
          body: { type: 'object', properties: { name: string, description: string } },
        }),
        op('delete', 'Delete a server (admin, or any owner when allowUserDeleteServer is on)', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
        }),
      ),
      '/api/servers/{uuid}/status': path(
        op('get', 'Container status from the daemon', 'Servers', { auth: 'session', parameters: [uuidParam] }),
      ),
      '/api/servers/{uuid}/stats': path(
        op('get', 'Container stats from the daemon', 'Servers', { auth: 'session', parameters: [uuidParam] }),
      ),
      '/api/servers/{uuid}/startup': path(
        op('get', 'Startup command, image and variables', 'Servers', { auth: 'session', parameters: [uuidParam] }),
        op('put', 'Update start command, Docker image or variable values', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
          body: {
            type: 'object',
            properties: {
              startCommand: string,
              dockerImage: { type: 'string', description: 'Must be one of the image Docker variants' },
              variables: { type: 'array', items: { type: 'object', properties: { env_variable: string, value: string } } },
            },
          },
        }),
      ),
      '/api/servers/{uuid}/backups': path(
        op('get', 'List backups stored for this server', 'Servers', { auth: 'session', parameters: [uuidParam] }),
        op('post', 'Create a backup on the node daemon', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
          body: { type: 'object', required: ['name'], properties: { name: string } },
        }),
      ),
      '/api/servers/{uuid}/backups/{id}': path(
        op('delete', 'Delete a backup from the node daemon and the panel', 'Servers', {
          auth: 'session',
          parameters: [uuidParam, idParam],
        }),
      ),
      '/api/servers/{uuid}/backups/{id}/restore': path(
        op('post', 'Restore a backup (stops the container and replaces the volume)', 'Servers', {
          auth: 'session',
          parameters: [uuidParam, idParam],
        }),
      ),
      '/api/servers/{uuid}/backups/{id}/download': path(
        op('get', 'Download a backup archive', 'Servers', {
          auth: 'session',
          parameters: [uuidParam, idParam],
          response: { type: 'string', format: 'binary' },
        }),
      ),
      '/api/servers/{uuid}/sftp': path(
        op('get', 'Current SFTP credentials or null', 'Servers', { auth: 'session', parameters: [uuidParam] }),
        op('post', 'Generate or regenerate SFTP credentials on the daemon', 'Servers', { auth: 'session', parameters: [uuidParam] }),
        op('delete', 'Revoke SFTP credentials', 'Servers', { auth: 'session', parameters: [uuidParam] }),
      ),
      '/api/servers/{uuid}/players': path(
        op('get', 'Minecraft player list from the node daemon', 'Servers', { auth: 'session', parameters: [uuidParam] }),
      ),
      '/api/servers/{uuid}/worlds': path(
        op('get', 'Minecraft world folders (they contain level.dat)', 'Servers', { auth: 'session', parameters: [uuidParam] }),
      ),
      '/api/servers/{uuid}/eula': path(
        op('post', 'Write eula.txt in the server volume', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
          body: { type: 'object', properties: { accept: { type: 'boolean', description: 'default true' } } },
        }),
      ),
      '/api/servers/{uuid}/reinstall': path(
        op('post', 'Remove the container and run the image install scripts again', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
        }),
      ),
      '/api/admin/analytics/summary': path(
        op('get', 'Totals, allocated resources, top servers, images, player history and recent logins', 'Analytics', { auth: 'admin' }),
      ),
      '/api/admin/analytics/collect': path(
        op('post', 'Collect one Minecraft player stats sample now', 'Analytics', { auth: 'admin' }),
      ),
      '/api/servers/{uuid}/power/{action}': path(
        op('post', 'Power action: start, stop, kill or restart', 'Servers', {
          auth: 'session',
          parameters: [uuidParam, { name: 'action', in: 'path', schema: { type: 'string', enum: ['start', 'stop', 'kill', 'restart'] } }],
        }),
      ),
      '/api/servers/{uuid}/console/command': path(
        op('post', 'Send a console command', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
          body: { type: 'object', required: ['command'], properties: { command: string } },
        }),
      ),
      '/api/servers/{uuid}/files': path(
        op('get', 'List a directory', 'Servers', { auth: 'session', parameters: [uuidParam, pathQuery] }),
        op('delete', 'Delete a file or folder', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
          body: { type: 'object', required: ['path'], properties: { path: string } },
        }),
      ),
      '/api/servers/{uuid}/files/content': path(
        op('get', 'Read a text file', 'Servers', { auth: 'session', parameters: [uuidParam, { ...pathQuery, required: true }], response: string }),
      ),
      '/api/servers/{uuid}/files/save': path(
        op('post', 'Write a text file (creates it when missing)', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
          body: { type: 'object', required: ['path', 'content'], properties: { path: string, content: string } },
        }),
      ),
      '/api/servers/{uuid}/files/upload': path(
        op('post', 'Upload a file (base64 data URL or byte array)', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
          body: { type: 'object', required: ['fileName', 'fileContent'], properties: { path: string, fileName: string, fileContent: { oneOf: [string, { type: 'array', items: { type: 'integer' } }] } } },
        }),
      ),
      '/api/servers/{uuid}/files/download': path(
        op('get', 'Download a file', 'Servers', { auth: 'session', parameters: [uuidParam, { ...pathQuery, required: true }], response: { type: 'string', format: 'binary' } }),
      ),
      '/api/servers/{uuid}/files/rename': path(
        op('post', 'Rename a file or folder', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
          body: { type: 'object', required: ['path'], properties: { path: string, newName: string, newPath: string } },
        }),
      ),
      '/api/servers/{uuid}/files/mkdir': path(
        op('post', 'Create a directory', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
          body: { type: 'object', required: ['path'], properties: { path: string } },
        }),
      ),
      '/api/servers/{uuid}/files/zip': path(
        op('post', 'Zip paths into an archive', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
          body: { type: 'object', required: ['paths', 'zipname'], properties: { paths: { type: 'array', items: string }, zipname: string } },
        }),
      ),
      '/api/servers/{uuid}/files/unzip': path(
        op('post', 'Extract an archive', 'Servers', {
          auth: 'session',
          parameters: [uuidParam],
          body: { type: 'object', required: ['zipname'], properties: { path: string, zipname: string } },
        }),
      ),
      '/api/client': path(
        op('get', 'Client API info: key owner, key and endpoint map (Bearer key)', 'Client API', { auth: 'api-key' }),
      ),
      '/api/client/account/profile': path(
        op('put', 'Update your own profile through the Client API', 'Client API', {
          auth: 'api-key',
          body: { type: 'object', properties: { email: string, username: string, description: string } },
        }),
      ),
      '/api/client/account/keys': path(
        op('get', 'List your own API keys', 'Client API', { auth: 'api-key' }),
        op('post', 'Create an own API key (only server and website scopes; raw key shown once)', 'Client API', {
          auth: 'api-key',
          body: {
            type: 'object',
            required: ['name'],
            properties: {
              name: string,
              description: string,
              permissions: { type: 'array', items: { type: 'string', enum: ['airlink.api.servers.read', 'airlink.api.servers.write', 'airlink.api.websites.read', 'airlink.api.websites.write'] } },
            },
          },
        }),
      ),
      '/api/client/account/keys/{id}': path(
        op('delete', 'Delete one of your own API keys', 'Client API', { auth: 'api-key', parameters: [idParam] }),
      ),
      '/api/client/servers': path(
        op('get', 'List your own servers', 'Client API', { auth: 'api-key' }),
      ),
      '/api/client/servers/{uuid}': path(
        op('get', 'Get one of your own servers (workspace view)', 'Client API', { auth: 'api-key', parameters: [uuidParam] }),
        op('put', 'Rename your server or change its description', 'Client API', {
          auth: 'api-key',
          parameters: [uuidParam],
          body: { type: 'object', properties: { name: string, description: string } },
        }),
        op('delete', 'Delete your server (when the panel allows user deletes)', 'Client API', { auth: 'api-key', parameters: [uuidParam] }),
      ),
      '/api/client/servers/{uuid}/status': path(
        op('get', 'Container status from the node daemon', 'Client API', { auth: 'api-key', parameters: [uuidParam] }),
      ),
      '/api/client/servers/{uuid}/stats': path(
        op('get', 'Container CPU, memory and disk stats', 'Client API', { auth: 'api-key', parameters: [uuidParam] }),
      ),
      '/api/client/servers/{uuid}/power/{action}': path(
        op('post', 'Power action on your server: start, stop, kill or restart', 'Client API', {
          auth: 'api-key',
          parameters: [uuidParam, { name: 'action', in: 'path', schema: { type: 'string', enum: ['start', 'stop', 'kill', 'restart'] } }],
        }),
      ),
      '/api/client/servers/{uuid}/console/command': path(
        op('post', 'Send a console command to your server', 'Client API', {
          auth: 'api-key',
          parameters: [uuidParam],
          body: { type: 'object', required: ['command'], properties: { command: string } },
        }),
      ),
      '/api/client/servers/{uuid}/files': path(
        op('get', 'List a folder in your server volume', 'Client API', { auth: 'api-key', parameters: [uuidParam, pathQuery] }),
        op('delete', 'Delete a file or folder in your server volume', 'Client API', {
          auth: 'api-key',
          parameters: [uuidParam],
          body: { type: 'object', required: ['path'], properties: { path: string } },
        }),
      ),
      '/api/client/servers/{uuid}/files/save': path(
        op('post', 'Write a text file into your server volume', 'Client API', {
          auth: 'api-key',
          parameters: [uuidParam],
          body: { type: 'object', required: ['path', 'content'], properties: { path: string, content: string } },
        }),
      ),
      '/api/client/servers/{uuid}/startup': path(
        op('get', 'Startup command, image and variables of your server', 'Client API', { auth: 'api-key', parameters: [uuidParam] }),
        op('put', 'Change the startup command, image or variables of your server', 'Client API', {
          auth: 'api-key',
          parameters: [uuidParam],
          body: { type: 'object', properties: { startCommand: string, dockerImage: string, variables: { type: 'array', items: { type: 'object' } } } },
        }),
      ),
      '/api/client/servers/{uuid}/backups': path(
        op('get', 'List backups of your server', 'Client API', { auth: 'api-key', parameters: [uuidParam] }),
        op('post', 'Create a backup on the node daemon', 'Client API', {
          auth: 'api-key',
          parameters: [uuidParam],
          body: { type: 'object', required: ['name'], properties: { name: string } },
        }),
      ),
      '/api/client/servers/{uuid}/sftp': path(
        op('get', 'Current SFTP credentials or null', 'Client API', { auth: 'api-key', parameters: [uuidParam] }),
        op('post', 'Generate SFTP credentials on the daemon', 'Client API', { auth: 'api-key', parameters: [uuidParam] }),
        op('delete', 'Revoke SFTP credentials', 'Client API', { auth: 'api-key', parameters: [uuidParam] }),
      ),
      '/api/client/websites/kinds': path(
        op('get', 'Website type presets', 'Client API', { auth: 'api-key' }),
      ),
      '/api/client/websites': path(
        op('get', 'List your own websites', 'Client API', { auth: 'api-key' }),
        op('post', 'Create a website (kind static, php, node, python, docker or proxy)', 'Client API', {
          auth: 'api-key',
          body: { type: 'object', required: ['name'], properties: { name: string, kind: string, files: { type: 'array', items: { type: 'object' } }, env: { type: 'object' } } },
        }),
      ),
      '/api/client/websites/{id}': path(
        op('get', 'Get one of your own websites', 'Client API', { auth: 'api-key', parameters: [idParam] }),
        op('put', 'Update your website settings', 'Client API', { auth: 'api-key', parameters: [idParam], body: { type: 'object' } }),
        op('delete', 'Delete your website, its container, files and domains', 'Client API', { auth: 'api-key', parameters: [idParam] }),
      ),
      '/api/client/websites/{id}/deploy': path(
        op('post', 'Create or recreate your website container', 'Client API', { auth: 'api-key', parameters: [idParam] }),
      ),
      '/api/client/websites/{id}/action': path(
        op('post', 'Website container action: start, stop or restart', 'Client API', {
          auth: 'api-key',
          parameters: [idParam],
          body: { type: 'object', required: ['action'], properties: { action: { type: 'string', enum: ['start', 'stop', 'restart'] } } },
        }),
      ),
      '/api/client/websites/{id}/files': path(
        op('post', 'Write files into your website folder', 'Client API', {
          auth: 'api-key',
          parameters: [idParam],
          body: { type: 'object', required: ['files'], properties: { files: { type: 'array', items: { type: 'object' } } } },
        }),
        op('delete', 'Delete one file from your website folder', 'Client API', {
          auth: 'api-key',
          parameters: [idParam],
          body: { type: 'object', required: ['path'], properties: { path: string } },
        }),
      ),
      '/api/client/websites/{id}/logs': path(
        op('get', 'Last log lines of your website container', 'Client API', { auth: 'api-key', parameters: [idParam] }),
      ),
      '/api/client/websites/{id}/domains': path(
        op('post', 'Add a domain with HTTPS (letsencrypt, internal or none)', 'Client API', {
          auth: 'api-key',
          parameters: [idParam],
          body: { type: 'object', required: ['domain'], properties: { domain: string, ssl: { type: 'string', enum: ['letsencrypt', 'internal', 'none'] } } },
        }),
      ),
      '/api/client/websites/{id}/domains/{domainId}': path(
        op('delete', 'Remove a domain from your website', 'Client API', {
          auth: 'api-key',
          parameters: [idParam, { name: 'domainId', in: 'path', description: 'Domain row id', schema: id }],
        }),
      ),
      '/api/application': path(
        op('get', 'Application API info: admin key owner, key and endpoint map (Bearer key of an admin)', 'Application API', { auth: 'api-key' }),
      ),
      '/api/application/users': path(
        op('get', 'List users', 'Application API', { auth: 'api-key' }),
        op('post', 'Create a user', 'Application API', { auth: 'api-key', body: { type: 'object', required: ['email', 'username', 'password'], properties: { email: string, username: string, password: string, description: string, isAdmin: { type: 'boolean' } } } }),
      ),
      '/api/application/users/{id}': path(
        op('get', 'Get a user', 'Application API', { auth: 'api-key', parameters: [idParam] }),
        op('put', 'Update a user', 'Application API', { auth: 'api-key', parameters: [idParam], body: { type: 'object' } }),
        op('delete', 'Delete a user', 'Application API', { auth: 'api-key', parameters: [idParam] }),
      ),
      '/api/application/nodes': path(
        op('get', 'List nodes', 'Application API', { auth: 'api-key' }),
        op('post', 'Create a node (returns the daemon key once)', 'Application API', { auth: 'api-key', body: { type: 'object' } }),
      ),
      '/api/application/nodes/{id}': path(
        op('get', 'Get a node', 'Application API', { auth: 'api-key', parameters: [idParam] }),
        op('put', 'Update a node', 'Application API', { auth: 'api-key', parameters: [idParam], body: { type: 'object' } }),
        op('delete', 'Delete a node', 'Application API', { auth: 'api-key', parameters: [idParam] }),
      ),
      '/api/application/images': path(
        op('get', 'List images / eggs', 'Application API', { auth: 'api-key' }),
        op('post', 'Create an image', 'Application API', { auth: 'api-key', body: { type: 'object' } }),
      ),
      '/api/application/images/{id}': path(
        op('get', 'Get an image', 'Application API', { auth: 'api-key', parameters: [idParam] }),
        op('put', 'Update an image', 'Application API', { auth: 'api-key', parameters: [idParam], body: { type: 'object' } }),
        op('delete', 'Delete an image', 'Application API', { auth: 'api-key', parameters: [idParam] }),
      ),
      '/api/application/servers': path(
        op('get', 'List all servers', 'Application API', { auth: 'api-key' }),
        op('post', 'Create a server for any owner', 'Application API', { auth: 'api-key', body: { type: 'object' } }),
      ),
      '/api/application/servers/{uuid}': path(
        op('get', 'Get a server', 'Application API', { auth: 'api-key', parameters: [uuidParam] }),
        op('put', 'Update a server', 'Application API', { auth: 'api-key', parameters: [uuidParam], body: { type: 'object' } }),
        op('delete', 'Delete a server', 'Application API', { auth: 'api-key', parameters: [uuidParam] }),
      ),
      '/api/application/servers/{uuid}/power/{action}': path(
        op('post', 'Server power action: start, stop, kill or restart', 'Application API', {
          auth: 'api-key',
          parameters: [uuidParam, { name: 'action', in: 'path', schema: { type: 'string', enum: ['start', 'stop', 'kill', 'restart'] } }],
        }),
      ),
      '/api/application/websites': path(
        op('get', 'List every website on the panel', 'Application API', { auth: 'api-key' }),
        op('post', 'Create a website for any user (nodeId selects the node)', 'Application API', { auth: 'api-key', body: { type: 'object' } }),
      ),
      '/api/application/websites/{id}': path(
        op('get', 'Get a website', 'Application API', { auth: 'api-key', parameters: [idParam] }),
        op('put', 'Update a website', 'Application API', { auth: 'api-key', parameters: [idParam], body: { type: 'object' } }),
        op('delete', 'Delete a website', 'Application API', { auth: 'api-key', parameters: [idParam] }),
      ),
      '/api/application/keys': path(
        op('get', 'List every API key', 'Application API', { auth: 'api-key' }),
        op('post', 'Create an API key (raw key shown once)', 'Application API', { auth: 'api-key', body: { type: 'object', required: ['name'], properties: { name: string, permissions: { type: 'array', items: string } } } }),
      ),
      '/api/application/keys/{id}': path(
        op('patch', 'Change an API key', 'Application API', { auth: 'api-key', parameters: [idParam], body: { type: 'object' } }),
        op('delete', 'Delete an API key', 'Application API', { auth: 'api-key', parameters: [idParam] }),
      ),
      '/api/application/settings/server-creation': path(
        op('get', 'Server creation limits and toggle', 'Application API', { auth: 'api-key' }),
        op('put', 'Update server creation limits and toggle', 'Application API', { auth: 'api-key', body: { type: 'object' } }),
      ),
      '/api/account/keys': path(
        op('get', 'List your own API keys (session)', 'Account', { auth: 'session' }),
        op('post', 'Create an own API key for the Client API and MCP (session)', 'Account', {
          auth: 'session',
          body: { type: 'object', required: ['name'], properties: { name: string, description: string, permissions: { type: 'array', items: string } } },
        }),
      ),
      '/api/account/keys/{id}': path(
        op('delete', 'Delete one of your own API keys (session)', 'Account', { auth: 'session', parameters: [idParam] }),
      ),
      '/api/websites/kinds': path(
        op('get', 'Website type presets (static, php, node, python, docker, proxy)', 'Websites', { auth: 'session' }),
      ),
      '/api/websites': path(
        op('get', 'List your websites (admins see all)', 'Websites', { auth: 'session' }),
        op('post', 'Create a website and deploy it on a node (returns the new website)', 'Websites', {
          auth: 'session',
          body: {
            type: 'object',
            required: ['name'],
            properties: {
              name: string,
              kind: { type: 'string', enum: ['static', 'php', 'node', 'python', 'docker', 'proxy'], description: 'Default static' },
              image: { type: 'string', description: 'Docker image for kind=docker or a custom runtime' },
              containerPort: { type: 'integer', description: 'Port the app listens on inside the container' },
              command: string,
              upstream: { type: 'string', description: 'Target http(s) URL for kind=proxy' },
              env: { type: 'object', additionalProperties: string },
              nodeId: { ...id, description: 'Node id (admins); other users use the first node' },
              files: {
                type: 'array',
                description: 'Optional files written before the container starts',
                items: { type: 'object', required: ['path', 'content'], properties: { path: string, content: string, encoding: { type: 'string', enum: ['utf8', 'base64'] } } },
              },
            },
          },
        }),
      ),
      '/api/websites/{id}': path(
        op('get', 'Get a website with domains, status and URL', 'Websites', { auth: 'session', parameters: [idParam] }),
        op('put', 'Update name, image, port, command, upstream or env', 'Websites', {
          auth: 'session',
          parameters: [idParam],
          body: {
            type: 'object',
            properties: {
              name: string,
              image: string,
              containerPort: { type: 'integer' },
              command: string,
              upstream: string,
              env: { type: 'object', additionalProperties: string },
            },
          },
        }),
        op('delete', 'Delete a website, its container, files and domains', 'Websites', { auth: 'session', parameters: [idParam] }),
      ),
      '/api/websites/{id}/deploy': path(
        op('post', 'Create or recreate the website container and sync node domains', 'Websites', { auth: 'session', parameters: [idParam] }),
      ),
      '/api/websites/{id}/action': path(
        op('post', 'Website container action: start, stop or restart', 'Websites', {
          auth: 'session',
          parameters: [idParam],
          body: { type: 'object', required: ['action'], properties: { action: { type: 'string', enum: ['start', 'stop', 'restart'] } } },
        }),
      ),
      '/api/websites/{id}/logs': path(
        op('get', 'Last log lines of the website container', 'Websites', {
          auth: 'session',
          parameters: [idParam, { name: 'lines', in: 'query', schema: { type: 'integer' }, description: 'Default 200' }],
        }),
      ),
      '/api/websites/{id}/files': path(
        op('post', 'Write files into the website folder', 'Websites', {
          auth: 'session',
          parameters: [idParam],
          body: {
            type: 'object',
            required: ['files'],
            properties: {
              files: {
                type: 'array',
                items: { type: 'object', required: ['path', 'content'], properties: { path: string, content: string, encoding: { type: 'string', enum: ['utf8', 'base64'] } } },
              },
            },
          },
        }),
        op('delete', 'Delete one file from the website folder', 'Websites', {
          auth: 'session',
          parameters: [idParam],
          body: { type: 'object', required: ['path'], properties: { path: string } },
        }),
      ),
      '/api/websites/{id}/domains': path(
        op('post', 'Attach a domain with HTTPS (letsencrypt, internal or none) and sync the node proxy', 'Websites', {
          auth: 'session',
          parameters: [idParam],
          body: {
            type: 'object',
            required: ['domain'],
            properties: { domain: string, ssl: { type: 'string', enum: ['letsencrypt', 'internal', 'none'], description: 'Default letsencrypt' } },
          },
        }),
      ),
      '/api/websites/{id}/domains/sync': path(
        op('post', 'Rebuild and reload the Caddy proxy config on the website node', 'Websites', { auth: 'session', parameters: [idParam] }),
      ),
      '/api/websites/{id}/domains/{domainId}': path(
        op('delete', 'Remove a domain from the website and sync the node proxy', 'Websites', {
          auth: 'session',
          parameters: [idParam, { name: 'domainId', in: 'path', description: 'Domain row id', schema: id }],
        }),
      ),
      '/api/folders': path(
        op('get', 'List the current user folders and their servers', 'Folders', { auth: 'session' }),
        op('post', 'Create a folder', 'Folders', {
          auth: 'session',
          body: { type: 'object', required: ['name'], properties: { name: string } },
        }),
      ),
      '/api/folders/{id}': path(
        op('patch', 'Rename a folder', 'Folders', {
          auth: 'session',
          parameters: [idParam],
          body: { type: 'object', required: ['name'], properties: { name: string } },
        }),
        op('delete', 'Delete a folder (servers stay, they are only unfolded)', 'Folders', {
          auth: 'session',
          parameters: [idParam],
        }),
      ),
      '/api/folders/{id}/servers': path(
        op('post', 'Move a server into a folder', 'Folders', {
          auth: 'session',
          parameters: [idParam],
          body: { type: 'object', required: ['serverUUID'], properties: { serverUUID: string } },
        }),
      ),
      '/api/folders/servers/{serverUUID}': path(
        op('delete', 'Remove a server from its folder', 'Folders', {
          auth: 'session',
          parameters: [uuidParam],
        }),
      ),
      '/api/search': path(
        op('get', 'Search servers (and users, nodes, images for admins)', 'Search', {
          auth: 'session',
          parameters: [{ name: 'q', in: 'query', required: true, schema: string }],
        }),
      ),
      '/api/system/status': path(
        op('get', 'Host info, counts and signed node health status', 'System', { auth: 'session' }),
      ),
      '/api/system/test-node-connection': path(
        op('post', 'Test a daemon connection by nodeId or by address, port and key', 'System', {
          auth: 'admin',
          body: {
            type: 'object',
            properties: { nodeId: id, address: string, port: { type: 'integer' }, key: string },
          },
        }),
      ),
      '/api/v1/users': path(op('get', 'List users (API key)', 'API keys (v1)', { auth: 'api-key' })),
      '/api/v1/users/{id}': path(op('get', 'Get user (API key)', 'API keys (v1)', { auth: 'api-key', parameters: [idParam] })),
      '/api/v1/servers': path(op('get', 'List servers (API key)', 'API keys (v1)', { auth: 'api-key' })),
      '/api/v1/servers/{uuid}': path(op('get', 'Get server (API key)', 'API keys (v1)', { auth: 'api-key', parameters: [uuidParam] })),
      '/api/v1/nodes': path(op('get', 'List nodes (API key)', 'API keys (v1)', { auth: 'api-key' })),
      '/api/v1/nodes/{id}': path(op('get', 'Get node (API key)', 'API keys (v1)', { auth: 'api-key', parameters: [idParam] })),
      '/api/openapi.json': path(
        op('get', 'This OpenAPI document', 'Platform', { auth: 'public', response: { type: 'object' } }),
      ),
      '/api/mcp': path(
        op('get', 'MCP server information', 'Platform', { auth: 'api-key' }),
        op('post', 'MCP JSON-RPC 2.0 endpoint (initialize, tools/list, tools/call, prompts/list, prompts/get)', 'Platform', {
          auth: 'api-key',
          body: {
            type: 'object',
            required: ['jsonrpc', 'method'],
            properties: {
              jsonrpc: { const: '2.0' },
              id: { oneOf: [string, { type: 'integer' }] },
              method: string,
              params: { type: 'object' },
            },
          },
        }),
      ),
    },
    components: {
      securitySchemes: {
        cookieAuth: { type: 'apiKey', in: 'cookie', name: 'connect.sid' },
        bearerAuth: { type: 'http', scheme: 'bearer', description: 'Airlink API key' },
      },
      schemas: {
        Error: {
          type: 'object',
          required: ['error', 'code'],
          properties: { error: string, code: string, details: { type: 'object' } },
        },
        Server: ref('Object'),
        Object: { type: 'object' },
      },
    },
  };
  return doc;
}
