import { env } from '@/env';
import { parseApiError, type ApiError } from './errors';
import { createRefreshCoordinator, type RefreshOutcome } from './refresh';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface ApiRequestOptions {
  method?: Method;
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  signal?: AbortSignal;
  /**
   * What to do when the session cannot be recovered after a 401:
   * - 'redirect' (default): clear client state and go to /login?returnTo=<current path>
   * - 'throw': just throw the 401 ApiError (public pages that merely check for a session)
   */
  onUnauthenticated?: 'redirect' | 'throw';
}

/** Auth flow endpoints never trigger a refresh: their 401s mean bad credentials or tokens. */
const NO_REFRESH_PATHS = new Set([
  '/v1/auth/login',
  '/v1/auth/signup',
  '/v1/auth/refresh',
  '/v1/auth/logout',
  '/v1/auth/verify-email',
  '/v1/auth/forgot-password',
  '/v1/auth/reset-password',
]);

let sessionExpiredHandler: () => void = () => {
  const returnTo = `${window.location.pathname}${window.location.search}`;
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full reload drops all client state on purpose
  window.location.assign(`/login?returnTo=${encodeURIComponent(returnTo)}`);
};

/** Lets the session provider clear cached data before redirecting to login. */
export function setSessionExpiredHandler(handler: () => void): void {
  sessionExpiredHandler = handler;
}

function send(path: string, options: ApiRequestOptions): Promise<Response> {
  const url = new URL(`${env.apiUrl}${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const hasBody = options.body !== undefined;
  return fetch(url, {
    method: options.method ?? 'GET',
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    },
    body: hasBody ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });
}

async function toApiError(response: Response): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null);
  return parseApiError(response.status, body, response.headers.get('retry-after'));
}

const ensureRefreshed: () => Promise<RefreshOutcome> = createRefreshCoordinator({
  refresh: async () => {
    try {
      return (await send('/v1/auth/refresh', { method: 'POST' })).ok;
    } catch {
      return false;
    }
  },
  locks: typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : null,
  storage: typeof window !== 'undefined' ? window.localStorage : null,
});

/**
 * Typed JSON fetch against the PG Pilot API with cookie credentials. On a 401 from a non-auth
 * endpoint it refreshes the session once (shared across concurrent calls and tabs) and retries
 * the request once. Failures throw ApiError.
 */
export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  let response = await send(path, options);

  if (response.status === 401 && !NO_REFRESH_PATHS.has(path)) {
    const outcome = await ensureRefreshed();
    if (outcome !== 'failed') response = await send(path, options);
    if (response.status === 401 && (options.onUnauthenticated ?? 'redirect') === 'redirect') {
      sessionExpiredHandler();
    }
  }

  if (!response.ok) throw await toApiError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** File uploads and downloads share the JSON client's session refresh and error handling. */
export async function apiRawRequest(path: string, init: RequestInit): Promise<Response> {
  const sendRaw = () => fetch(`${env.apiUrl}${path}`, { ...init, credentials: 'include' });
  let response = await sendRaw();
  if (response.status === 401) {
    const outcome = await ensureRefreshed();
    if (outcome !== 'failed') response = await sendRaw();
    if (response.status === 401) sessionExpiredHandler();
  }
  if (!response.ok) throw await toApiError(response);
  return response;
}
