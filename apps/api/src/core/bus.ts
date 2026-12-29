import { EventEmitter } from 'node:events'

/** Live events. `topic` is what clients subscribe to, for example `server:<id>`, `user:<id>` or `admin`. */
export interface LiveEvent {
  topic: string
  type: string
  data: unknown
}
/** Domain events that modules and plugins react to. */
export interface DomainEvents {
  'server.state': { serverId: string; state: string; previous: string; detail?: any }
  'server.crash': { serverId: string; detail: any }
  'server.created': { serverId: string }
  /** Moved to the bin. It can still come back until `server.deleted`. */
  'server.trashed': { serverId: string }
  'server.restored': { serverId: string }
  'server.deleted': { serverId: string }
  /** `state`: offline, starting, running or stopping. */
  'vm.state': { vmId: string; state: string; previous: string }
  'vm.created': { vmId: string }
  'vm.deleted': { vmId: string }
  'user.created': { userId: string }
  'server.player': { serverId: string; kind: 'join' | 'leave'; player: string }
  'server.metrics': { serverId: string; cpu: number; mem: number; disk: number; players: number | null }
  'server.console': { serverId: string; pattern: string; line: string }
  'node.status': { nodeId: string; status: 'online' | 'offline' }
  'job.finished': {
    jobId: string
    type: string
    status: string
    serverId: string | null
    nodeId: string | null
    actorId: string | null
  }
  audit: {
    action: string
    actorId: string | null
    serverId: string | null
    targetId: string | null
    changes: unknown
  }
}
const live = new EventEmitter({ captureRejections: true }).setMaxListeners(0)
const domain = new EventEmitter().setMaxListeners(0)

export const bus = {
  live: (e: LiveEvent) => void live.emit('e', e),
  onLive(fn: (e: LiveEvent) => void) {
    live.on('e', fn)
    return () => void live.off('e', fn)
  },
  emit<K extends keyof DomainEvents>(name: K, data: DomainEvents[K]) {
    domain.emit(name, data)
    domain.emit('*', name, data)
  },
  on<K extends keyof DomainEvents>(name: K, fn: (d: DomainEvents[K]) => void | Promise<void>) {
    const wrapped = (d: DomainEvents[K]) => {
      Promise.resolve()
        .then(() => fn(d))
        .catch((err) =>
          import('./log.ts').then(({ log }) => log.error({ err, event: name }, 'event handler failed')),
        )
    }
    domain.on(name, wrapped)
    return () => void domain.off(name, wrapped)
  },
  onAny(fn: (name: keyof DomainEvents, data: any) => void) {
    domain.on('*', fn)
    return () => void domain.off('*', fn)
  },
}
