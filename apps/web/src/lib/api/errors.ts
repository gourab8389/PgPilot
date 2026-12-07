/** Error body returned by every PG Pilot API error (see the API's AllExceptionsFilter). */
export interface ApiErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
  requestId: string | null;
  timestamp: string;
}

/** A failed API call, with the server's error shape normalized. */
export class ApiError extends Error {
  readonly status: number;
  readonly error: string;
  /** Every message from the server (validation errors arrive as a list). */
  readonly messages: string[];
  readonly requestId: string | null;
  readonly timestamp: string | null;
  /** Seconds to wait before retrying, from the Retry-After header on 429 responses. */
  readonly retryAfterSeconds: number | null;

  constructor(init: {
    status: number;
    error: string;
    messages: string[];
    requestId?: string | null;
    timestamp?: string | null;
    retryAfterSeconds?: number | null;
  }) {
    super(init.messages[0] ?? init.error);
    this.name = 'ApiError';
    this.status = init.status;
    this.error = init.error;
    this.messages = init.messages;
    this.requestId = init.requestId ?? null;
    this.timestamp = init.timestamp ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
  }
}

const GENERIC_MESSAGE = 'Something went wrong. Please try again.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

/**
 * Builds an ApiError from a status, an already-parsed JSON body (or anything else when the
 * body was not JSON) and an optional Retry-After header. Never throws.
 */
export function parseApiError(
  status: number,
  body: unknown,
  retryAfterHeader: string | null = null,
): ApiError {
  const retryAfterSeconds = parseRetryAfter(retryAfterHeader);
  if (!isRecord(body)) {
    return new ApiError({ status, error: 'Error', messages: [GENERIC_MESSAGE], retryAfterSeconds });
  }

  const raw = body.message;
  const messages = (Array.isArray(raw) ? raw : [raw]).filter(
    (m): m is string => typeof m === 'string' && m.length > 0,
  );
  return new ApiError({
    status: typeof body.statusCode === 'number' ? body.statusCode : status,
    error: typeof body.error === 'string' ? body.error : 'Error',
    messages: messages.length ? messages : [GENERIC_MESSAGE],
    requestId: typeof body.requestId === 'string' ? body.requestId : null,
    timestamp: typeof body.timestamp === 'string' ? body.timestamp : null,
    retryAfterSeconds,
  });
}

export function isApiError(error: unknown, status?: number): error is ApiError {
  return error instanceof ApiError && (status === undefined || error.status === status);
}
