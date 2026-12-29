import { createBrowserHistory, createMemoryHistory } from '@tanstack/react-router'

/**
 * Where the panel is. A demo inside a page of someone else cannot change the address there, so it keeps its place in memory.
 * Read this instead of `location`, and leave with `go`.
 */
const saved = () => {
  try {
    return sessionStorage.getItem('airlink.place') ?? '/'
  } catch {
    return '/'
  }
}
export const history = __EMBED__ ? createMemoryHistory({ initialEntries: [saved()] }) : createBrowserHistory()
export const place = {
  get pathname() {
    return history.location.pathname
  },
  get search() {
    return history.location.search
  },
}
/** Leaves with a full reload. */
export function go(to: string) {
  if (!__EMBED__) return location.assign(to)
  sessionStorage.setItem('airlink.place', to)
  location.reload()
}
/**
 * What is dragged is also a link, so it can be dropped into other programs, such as the desktop app. Chosen files are
 * packed, because some systems change special characters on the way.
 */
export function dragLink(d: DataTransfer, to: string, files?: { root: string; names: string[] }) {
  const url = new URL(to, location.origin)
  if (files) {
    if (files.root) url.searchParams.set('path', files.root)
    const bytes = new TextEncoder().encode(JSON.stringify([files.root, ...files.names]))
    const text = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
    url.searchParams.set('take', text.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, ''))
  }
  d.setData('text/uri-list', url.href)
  d.setData('text/plain', url.href)
  d.effectAllowed = 'copyMove'
}
