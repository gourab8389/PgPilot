import { errorFromResponse, SpernixError } from './errors';
import type { FetchLike, RetryOptions } from './result';
import { CLIENT_HEADER } from './version';

export interface HttpConfig {
  /** Project URL without a trailing slash. */
  url: string;
  apiKey: string;
  fetch: FetchLike;
  headers: Record<string, string>;
  retry: RetryOptions | false;
  /** The end user token, when set; replaces the key in Authorization. */
  getAccessToken: () => string | null;
}

export interface RawRequest {
  method: 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Path below the project URL, starting with `/`. */
  path: string;
  /** Already encoded query string without the leading `?`. */
  query?: string;
  headers?: Record<string, string>;
  body?: unknown;
  /** Binary body, passed through without JSON encoding. */
  rawBody?: BodyInit;
  signal?: AbortSignal;
  /** The caller says repeating this request is harmless. */
  idempotent?: boolean;
  /** Return the response body as a Blob instead of parsing it. */
  asBlob?: boolean;
  /** Public object requests never carry project credentials. */
  public?: boolean;
}

export interface RawResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Headers;
  data: unknown;
  error: SpernixError | null;
  requestId: string | null;
}

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

const abortError = () => new SpernixError('aborted', 'The request was aborted');

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/** One logical request: builds headers, retries safe failures with backoff and jitter, maps errors. */
export async function send(config: HttpConfig, request: RawRequest): Promise<RawResponse> {
  const retry = config.retry === false ? null : config.retry;
  const retries = retry ? (retry.retries ?? 2) : 0;
  const baseDelay = retry?.baseDelayMs ?? 300;
  const maxDelay = retry?.maxDelayMs ?? 3000;
  const sleep = retry?.sleep ?? defaultSleep;
  const random = retry?.random ?? Math.random;
  const mayRetry =
    request.method === 'GET' ||
    request.method === 'HEAD' ||
    request.idempotent === true ||
    retry?.writes === true;

  const url = `${config.url}${request.path}${request.query ? `?${request.query}` : ''}`;
  const token = config.getAccessToken() ?? config.apiKey;
  const headers: Record<string, string> = {
    ...config.headers,
    ...(request.public ? {} : { apikey: config.apiKey, authorization: `Bearer ${token}` }),
    'x-spernix-client': CLIENT_HEADER,
    ...request.headers,
  };
  let body: BodyInit | undefined = request.rawBody;
  if (request.rawBody === undefined && request.body !== undefined) {
    body = JSON.stringify(request.body);
    headers['content-type'] ??= 'application/json';
  }

  for (let attempt = 0; ; attempt++) {
    if (request.signal?.aborted) return failed(abortError());
    let waitHint = 0;
    try {
      const response = await config.fetch(url, {
        method: request.method,
        headers,
        body,
        signal: request.signal,
        ...(typeof ReadableStream !== 'undefined' && body instanceof ReadableStream
          ? { duplex: 'half' }
          : {}),
      });
      const requestId = response.headers.get('x-request-id');
      const retryable =
        !response.ok && mayRetry && attempt < retries && RETRYABLE_STATUS.has(response.status);
      if (!retryable) return await read(response, requestId, request.asBlob === true);
      waitHint = retryAfterMs(response.headers.get('retry-after'));
      // Free the connection; do not wait for it.
      void response.body?.cancel().catch(() => undefined);
    } catch (error) {
      if (request.signal?.aborted) return failed(abortError());
      if (!(mayRetry && attempt < retries)) {
        const reason = error instanceof Error ? error.message : 'unknown error';
        return failed(new SpernixError('network_error', `Could not reach the project: ${reason}`));
      }
    }
    // Full jitter: a random wait up to the exponential ceiling; Retry-After raises the floor.
    const ceiling = Math.min(maxDelay, baseDelay * 2 ** attempt);
    const wait = Math.max(Math.min(waitHint, maxDelay), Math.floor(random() * ceiling));
    try {
      await sleep(wait, request.signal);
    } catch {
      return failed(abortError());
    }
  }
}

function retryAfterMs(value: string | null): number {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? 0 : Math.max(0, date - Date.now());
}

function failed(error: SpernixError): RawResponse {
  return {
    ok: false,
    status: 0,
    statusText: error.code,
    headers: new Headers(),
    data: null,
    error,
    requestId: null,
  };
}

async function read(
  response: Response,
  requestId: string | null,
  asBlob: boolean,
): Promise<RawResponse> {
  // 206 Partial Content is a normal answer to a paginated read.
  const ok = response.ok || response.status === 206;
  const base = {
    ok,
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    requestId,
  };
  if (asBlob && ok) return { ...base, data: await response.blob(), error: null };
  // A broken or aborted response body is a transport failure, never a successful empty result.
  const text = await response.text();
  const type = response.headers.get('content-type') ?? '';
  let data: unknown = text.length === 0 ? null : text;
  if (text.length > 0 && /json/i.test(type)) {
    try {
      data = JSON.parse(text);
    } catch {
      return {
        ...base,
        ok: false,
        data: null,
        error: new SpernixError('invalid_response', 'The server sent invalid JSON', {
          status: response.status,
          requestId,
        }),
      };
    }
  }
  if (!ok)
    return { ...base, data: null, error: errorFromResponse(response.status, data, requestId) };
  return { ...base, data, error: null };
}
