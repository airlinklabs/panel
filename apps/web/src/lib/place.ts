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
