import { createContext, use } from 'react'
import type { Detail } from '../../app/servers.tsx'

export type Ctx = Detail & { can: (p: string) => boolean }
export const ServerContext = createContext<Ctx | null>(null)
/** The server whose pages are open. */
export const useServer = () => use(ServerContext)!
export const at = (s: { id: string }) => ({ path: { serverId: s.id } })
