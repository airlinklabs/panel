/** Where a page of a plugin belongs: under Administration, in a server, for everyone signed in, or for visitors. */
export type Area = 'server' | 'admin' | 'user' | 'public'
export interface Plugin {
  id: string
  slots: string[]
  pages: { path: string; scope: Area }[]
}
const base = (area: Area, server = '$server') =>
  ({ server: `/servers/${server}`, admin: '/admin', user: '', public: '/p' })[area]

/** The panel's own addresses. A plugin never gets one of them. */
let own: string[] = []
const served = ['/api', '/assets', '/health', '/mcp']
export const reserve = (paths: string[]) => {
  own = [...served, ...paths]
}
const taken = (at: string) => own.some((p) => p === at || p.startsWith(`${at}/`))

const lives = (p: Plugin, area: Area) =>
  p.pages.some((x) => x.scope === area) || (area === 'server' && p.slots.includes('server.tab'))
/** From short to long. The id itself has a dot, so it never clashes with the panel. */
const names = (id: string) => [id.split('.').at(-1)!, id.replaceAll('.', '-'), id]
/** The shortest name that is free. If two plugins want the same one, neither gets it, so no link changes its meaning. */
const nameOf = (list: Plugin[], p: Plugin, area: Area) =>
  names(p.id).find(
    (n) =>
      !taken(`${base(area)}/${n}`) &&
      !list.some((q) => q.id !== p.id && lives(q, area) && names(q.id).includes(n)),
  ) ?? p.id

/** The address of a page. The first page of a plugin needs only the name, and without a page it is the tab of a server. */
export function pluginPath(list: Plugin[], p: Plugin, area: Area, page?: string, server?: string) {
  const at = `${base(area, server)}/${nameOf(list, p, area)}`
  const first = p.pages.find((x) => x.scope === area)?.path
  const bare = !page || (page === first && !(area === 'server' && p.slots.includes('server.tab')))
  return bare ? at : `${at}/${page}`
}
/** Finds what an address means. The full id works too, also with a page that belongs somewhere else. */
export function findPage<P extends Plugin>(list: P[], area: Area, name: string, page?: string) {
  const plugin =
    list.find((p) => p.id === name) ?? list.find((p) => lives(p, area) && nameOf(list, p, area) === name)
  if (!plugin) return null
  if (!page && area === 'server' && plugin.slots.includes('server.tab')) return { plugin, area, page }
  const fits = plugin.pages.filter((x) => !page || x.path === page)
  // Pages of a server need one, so they cannot be reached from elsewhere.
  const found = fits.find((x) => x.scope === area) ?? fits.find((x) => page && x.scope !== 'server')
  return found ? { plugin, area: found.scope as Area, page: found.path } : null
}
