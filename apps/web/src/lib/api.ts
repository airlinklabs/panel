import type { paths } from '@airlink/client'
import {
  keepPreviousData,
  QueryClient,
  type UseQueryOptions,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query'

type Api = { [K in keyof paths as K extends `/api/v1${infer R}` ? R : never]: paths[K] }
type With<M extends string> = {
  [P in keyof Api]: Api[P] extends { [K in M]: { responses: unknown } } ? P : never
}[keyof Api]
type Op<P extends keyof Api, M extends string> = Api[P] extends { [K in M]: infer O } ? O : never
type Json<X> = X extends { content: { 'application/json': infer J } } ? J : undefined
export type Result<P extends keyof Api, M extends string = 'get'> =
  Op<P, M> extends { responses: infer R }
    ? R extends { 200: infer X }
      ? Json<X>
      : R extends { 201: infer X }
        ? Json<X>
        : R extends { 202: infer X }
          ? Json<X>
          : undefined
    : never
type PathOf<O> = O extends { parameters: { path: infer X extends object } } ? { path: X } : { path?: never }
type QueryOf<O> = O extends { parameters: { query?: infer X } } ? { query?: X } : { query?: never }
type BodyOf<O> = O extends { requestBody: { content: { 'application/json': infer X } } }
  ? { body: X }
  : O extends { requestBody?: { content: { 'application/json': infer X } } }
    ? { body?: X }
    : { body?: never }
type Init<O> = PathOf<O> & QueryOf<O> & BodyOf<O>
type Args<O> = Record<never, never> extends Init<O> ? [init?: Init<O>] : [init: Init<O>]
/** One element of a list response. */
export type Item<T> = T extends { items: (infer X)[] } ? X : T extends (infer X)[] ? X : never

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly params: Record<string, any>
  constructor(status: number, code: string, params: Record<string, any> = {}) {
    super(code)
    this.status = status
    this.code = code
    this.params = params
  }
}
/** Asks for the password or a passkey. Set by the elevation dialog. */
export const elevation = { ask: async (): Promise<boolean> => false }
export const session = { expired: () => {} }

/** Requests that only calculate something. Everything else changes data, so the open page is loaded again. */
const quiet = /\/(preview|plan|check|read|typing|report|elevate|download-link|content|chunks?|resize|input)$/
let later: ReturnType<typeof setTimeout> | undefined
/** Loads everything visible again, at most once per moment. */
export function freshen(ms = 250) {
  clearTimeout(later)
  later = setTimeout(() => void client.invalidateQueries(), ms)
}

export interface RawInit {
  method?: string
  query?: Record<string, unknown> | undefined
  body?: unknown
  headers?: Record<string, string>
  signal?: AbortSignal | undefined
  as?: 'json' | 'text' | 'response'
}
export async function raw<T = any>(path: string, init: RawInit = {}): Promise<T> {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(init.query ?? {}))
    for (const x of Array.isArray(v) ? v : [v])
      if (x !== undefined && x !== null && x !== '') q.append(k, String(x))
  const plain =
    init.body === undefined ||
    typeof init.body === 'string' ||
    init.body instanceof Blob ||
    init.body instanceof ArrayBuffer
  const url = `/api/v1${path}${q.size ? `?${q}` : ''}`
  const request = () =>
    fetch(url, {
      method: init.method ?? 'GET',
      body: plain ? ((init.body as BodyInit) ?? null) : JSON.stringify(init.body),
      headers: { ...(plain ? {} : { 'content-type': 'application/json' }), ...init.headers },
      signal: init.signal ?? null,
      credentials: 'same-origin',
    })
  for (let tries = 0; ; tries++) {
    let r: Response
    try {
      r = await request()
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e
      throw new ApiError(0, 'offline')
    }
    if (r.ok) {
      if (init.method && init.method !== 'GET' && !quiet.test(path)) freshen()
      return (
        init.as === 'response'
          ? r
          : init.as === 'text'
            ? await r.text()
            : r.status === 204 || !(r.headers.get('content-type') ?? '').includes('json')
              ? undefined
              : await r.json()
      ) as T
    }
    const p = await r.json().catch(() => null)
    const e = new ApiError(
      r.status,
      p?.code ?? (r.status >= 502 ? 'panel_unavailable' : 'internal'),
      p?.params ?? {},
    )
    if (e.code === 'elevation_required' && !tries && (await elevation.ask())) continue
    if (e.code === 'unauthenticated') session.expired()
    throw e
  }
}
const fill = (path: string, p?: Record<string, unknown>) =>
  path.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(String(p?.[k])))
const send =
  <M extends 'post' | 'put' | 'patch' | 'delete' | 'get'>(method: M) =>
  <P extends With<M> & string>(path: P, ...[init]: Args<Op<P, M>>): Promise<Result<P, M>> => {
    const i = (init ?? {}) as { path?: any; query?: any; body?: unknown }
    return raw(fill(path, i.path), { method: method.toUpperCase(), query: i.query, body: i.body })
  }
export const api = {
  get: send('get'),
  post: send('post'),
  put: send('put'),
  patch: send('patch'),
  delete: send('delete'),
}

export const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: (n, e) =>
        n < 2 && e instanceof ApiError && (e.status === 0 || e.status >= 500) && e.code !== 'node_offline',
      refetchOnWindowFocus: true,
    },
  },
})
type Opt = Partial<Pick<UseQueryOptions<any>, 'enabled' | 'refetchInterval' | 'staleTime' | 'retry'>> & {
  keep?: boolean
}
/** Reads an endpoint. The path template is the first part of the cache key, so `refresh('/servers/{serverId}/backups')` finds it. */
export function useApi<P extends With<'get'> & string>(
  path: P,
  init?: Omit<Init<Op<P, 'get'>>, 'body'> | null,
  o: Opt = {},
) {
  const { keep, ...rest } = o
  const i = (init ?? {}) as { path?: any; query?: any }
  return useQuery<Result<P>, ApiError>({
    queryKey: [path, i.path ?? null, i.query ?? null],
    queryFn: ({ signal }: { signal: AbortSignal }) => raw(fill(path, i.path), { query: i.query, signal }),
    ...(keep ? { placeholderData: keepPreviousData as any } : {}),
    ...rest,
    enabled: init !== null && (rest.enabled ?? true),
  } as any)
}
/** The same for endpoints that return pages. */
export function usePages<P extends With<'get'> & string>(
  path: P,
  init?: Omit<Init<Op<P, 'get'>>, 'body'> | null,
  o: Opt = {},
) {
  const i = (init ?? {}) as { path?: any; query?: any }
  const q = useInfiniteQuery({
    queryKey: [path, i.path ?? null, { ...i.query, pages: true }],
    initialPageParam: undefined as string | undefined,
    placeholderData: keepPreviousData,
    enabled: init !== null && ((o.enabled as boolean) ?? true),
    queryFn: ({ signal, pageParam }): Promise<{ items: Item<Result<P>>[]; nextCursor: string | null }> =>
      raw(fill(path, i.path), { query: { ...i.query, cursor: pageParam }, signal }),
    getNextPageParam: (l) => l.nextCursor ?? undefined,
  })
  return {
    items: q.data?.pages.flatMap((p) => p.items) ?? [],
    first: q.data?.pages[0] as Result<P> | undefined,
    more: q.hasNextPage ? () => void q.fetchNextPage() : null,
    loadingMore: q.isFetchingNextPage,
    isLoading: q.isLoading,
    error: q.error as ApiError | null,
    refetch: q.refetch,
  }
}
export const refresh = (...parts: (keyof Api | (string & {}))[]) =>
  Promise.all(
    parts.map((p) =>
      client.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith(p as string) }),
    ),
  )
export const key = (path: keyof Api, p?: Record<string, unknown>, q?: Record<string, unknown>) => [
  path,
  p ?? null,
  q ?? null,
]
