/**
 * One error shape for the whole API: { error, code, details? }.
 * Routes throw AppError; middleware/error-handler.ts turns it into a response.
 */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    public readonly details?: unknown,
  ) {
    super(message ?? code);
    this.name = 'AppError';
  }
}

export const badRequest = (code = 'BAD_REQUEST', details?: unknown) =>
  new AppError(400, code, undefined, details);
export const unauthorized = (code = 'UNAUTHORIZED') => new AppError(401, code);
export const forbidden = (code = 'FORBIDDEN') => new AppError(403, code);
export const notFound = (code = 'NOT_FOUND') => new AppError(404, code);
export const conflict = (code = 'CONFLICT') => new AppError(409, code);
