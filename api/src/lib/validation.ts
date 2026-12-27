/** Input helpers kept intentionally small and dependency-free. */
import { badRequest } from './errors';

export const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const usernamePattern = /^[a-zA-Z0-9]{3,20}$/;
export const passwordPattern = /^(?=.*[A-Za-z])(?=.*\d).{8,}$/;

export function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw badRequest('MISSING_FIELD', { field });
  }
  return value.trim();
}

export function parseId(value: string | undefined, field = 'id'): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw badRequest('INVALID_ID', { field, value });
  }
  return id;
}

/** Never log keys/passwords; show only enough to correlate a request. */
export function fingerprint(value: string): string {
  return `${value.slice(0, 4)}…(${value.length})`;
}
