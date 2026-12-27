import type { Context } from 'hono';
import { config } from '../config';
import type { ApiResult } from './types';

/**
 * Server-side API client. The browser's session cookie is forwarded on every
 * call and Set-Cookie is copied back, so login works even while API and UI
 * run on different ports during development.
 */
export async function apiFetch(
  c: Context,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  const cookie = c.req.header('Cookie');
  if (cookie) headers.set('Cookie', cookie);

  const hasBody = init.body !== undefined && init.body !== null;
  if (hasBody && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(`${config.apiBaseUrl}${path}`, {
    ...init,
    headers,
    redirect: 'manual',
  });

  const setCookie = response.headers.get('set-cookie');
  if (setCookie) c.header('Set-Cookie', setCookie);
  return response;
}

export async function apiJson<T>(
  c: Context,
  path: string,
  init: RequestInit = {},
): Promise<ApiResult<T>> {
  const response = await apiFetch(c, path, init);
  let data = null as T;
  try {
    data = (await response.json()) as T;
  } catch {
    // Non-JSON response (e.g. empty 204) - callers can still check status.
  }
  return { ok: response.ok, status: response.status, data };
}

/** API codes are uppercase; old query-string codes are lowercase. Accept both. */
export function errorCode(data: unknown): string {
  if (data && typeof data === 'object' && 'code' in data) {
    return String((data as { code: unknown }).code).toLowerCase();
  }
  return 'unknown_error';
}
