import type { ErrorHandler, NotFoundHandler } from 'hono';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';
import type { AppEnv } from '../types/app';

export const errorHandler: ErrorHandler<AppEnv> = (error, c) => {
  if (error instanceof AppError) {
    return c.json(
      {
        error: error.message,
        code: error.code,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
      error.status as 400,
    );
  }

  logger.error('Unhandled API error', error);
  return c.json({ error: 'Internal server error', code: 'INTERNAL' }, 500);
};

export const apiNotFound: NotFoundHandler<AppEnv> = (c) =>
  c.json({ error: 'Route not found', code: 'NOT_FOUND' }, 404);
