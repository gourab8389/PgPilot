import type { SpernixError } from './errors';

export type Result<T> =
  | { data: T; error: null; count: number | null; status: number; statusText: string }
  | { data: null; error: SpernixError; count: null; status: number; statusText: string };

export interface RetryOptions {
  /** Extra attempts after the first (default 2). */
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Also retry POST/PATCH/PUT/DELETE. Off by default: a retried write can run twice. */
  writes?: boolean;
  /** For tests: replace the wait and the random source. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  /** Schema for requests (`Accept-Profile` / `Content-Profile`). Default `public`. */
  schema?: string;
  headers?: Record<string, string>;
  fetch?: FetchLike;
  /** Throw a SpernixError instead of returning `{ error }`. */
  throwOnError?: boolean;
  /** `false` turns retries off. */
  retry?: RetryOptions | false;
  /** Initial end user JWT (role `authenticated`). */
  accessToken?: string;
  suppressBrowserKeyWarning?: boolean;
}
