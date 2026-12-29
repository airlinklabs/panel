export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly params: Record<string, unknown>
  constructor(status: number, code: string, params: Record<string, unknown> = {}) {
    super(code)
    this.status = status
    this.code = code
    this.params = params
  }
}
export const notFound = (what = 'resource') => new ApiError(404, 'not_found', { what })
export const forbidden = (permission?: string) =>
  new ApiError(403, 'forbidden', permission ? { permission } : {})
export const conflict = (code: string, params?: Record<string, unknown>) => new ApiError(409, code, params)
export const invalid = (code: string, params?: Record<string, unknown>) => new ApiError(422, code, params)
export const isUnique = (e: unknown) => (e as { code?: string })?.code === '23505'
/** PostgreSQL 18 has a code of its own for `on delete restrict`. */
export const isForeignKey = (e: unknown) => ['23503', '23001'].includes((e as { code?: string })?.code ?? '')
