// Types for the server part of a plugin. The panel passes `ctx` to `setup`, so this package has no runtime code
// besides `definePlugin`. Marked experimental until 1.0.
export type RouteAccess = 'public' | 'user' | 'admin' | { server: string | true }
export interface PluginRequest {
  params: Record<string, string>
  query: Record<string, string>
  body: any
  user: { id: string; username: string; locale: string } | null
}
/** What a guard gets to know. `origin` tells who asks: a person, an API key, an automation, another plugin or the panel. */
interface Asked {
  origin: 'user' | 'apikey' | 'automation' | 'system' | 'plugin'
  /** Language of the person, for the message. */
  locale: string
}
export interface Guards {
  /** Every start or restart that goes through the panel. Not the restart after a crash or waking up, which the node does itself. */
  'server.start': Asked & { serverId: string; userId: string | null; action: 'start' | 'restart' }
  'server.create': Asked & {
    ownerId: string
    userId: string | null
    imageId: string
    limits: Record<string, any>
    /** False when people create a server for themselves. */
    admin: boolean
  }
  /** Every start or restart of a virtual machine that goes through the panel. */
  'vm.start': Asked & { vmId: string; userId: string | null; action: 'start' | 'restart' }
  'server.delete': Asked & { serverId: string; userId: string | null }
  'user.register': Asked & { email: string; username: string; ip: string; invited: boolean }
}
/** `deny` with a text shows it to the person. Nothing means yes. */
export type GuardAnswer = { deny: string | true } | null | undefined | void
export interface PluginContext {
  id: string
  log: Record<'info' | 'warn' | 'error', (...values: unknown[]) => void>
  /** Calls the panel's REST API (without `/api/v1`) with exactly the permissions the administrator granted. */
  api<T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T>
  /** The plugin's own PostgreSQL schema. Needs the permission `database`. */
  db: { query<T = any>(text: string, values?: unknown[]): Promise<{ rows: T[]; rowCount: number | null }> }
  /** Small values without a database. */
  kv: {
    get<T = any>(key: string): Promise<T | null>
    set(key: string, value: unknown): Promise<void>
    delete(key: string): Promise<void>
  }
  /** Needs `http:<host>`. Private addresses are blocked. */
  fetch(
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ): Promise<{ status: number; headers: Record<string, string>; text: string }>
  settings<T = Record<string, any>>(): Promise<T>
  /** Runs the plugin's WebAssembly part on the node of the server. */
  daemon<T = any>(serverId: string, input: unknown): Promise<{ output: T; log: string[] }>
  /** `'admins'` reaches everyone who may manage extensions. */
  notify(userIds: string[] | 'admins', message: string): Promise<void>
  enqueue(
    name: string,
    input: unknown,
    options?: { serverId?: string; delaySeconds?: number; maxAttempts?: number },
  ): Promise<string>
  /** Served under `/api/v1/plugins/<id>/…`. The panel checks `access` before the plugin sees the request. */
  route(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    options: {
      access: RouteAccess
      /** One sentence on what this does. The assistant finds the route with it. */
      summary?: string
      /** JSON Schema of the body, also for the assistant. */
      input?: object
    },
    handler: (req: PluginRequest) => unknown,
  ): void
  /** An action for automations. Declare it in the manifest under `actions`. */
  action(name: string, handler: (serverId: string, input: Record<string, any>) => unknown): void
  job(name: string, handler: (input: any, info: { jobId: string; attempt: number }) => unknown): void
  /** Events of the panel, such as `server.state`, `server.crash`, `server.player`, `server.created`, `server.trashed` and `user.created`. Needs `admin.servers.read`. `vm.state`, `vm.created` and `vm.deleted` need `admin.vms.read`. */
  on(event: string, handler: (data: any) => unknown): void
  /**
   * Decides whether an operation may go on. Needs the permission `guard:<operation>`. Answer quickly: after 10 seconds,
   * and when the handler throws, the answer is no. The plugin's own calls are not asked about.
   */
  guard<K extends keyof Guards>(
    operation: K,
    handler: (info: Guards[K]) => GuardAnswer | Promise<GuardAnswer>,
  ): void
  /** Five fields, in UTC. */
  cron(expression: string, handler: () => unknown): void
  onUninstall(handler: () => unknown): void
}
export interface Plugin {
  setup(ctx: PluginContext): void | Promise<void>
}
export const definePlugin = (plugin: Plugin): Plugin => plugin
