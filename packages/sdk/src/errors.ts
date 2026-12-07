/** Every failure of the SDK. `code` is stable; `message` is for people. */
export class SpernixError extends Error {
  override readonly name = 'SpernixError';
  /** PostgREST/Postgres code (`42501`, `23505`, `PGRST116`) or one of the SDK codes below. */
  readonly code: string;
  /** HTTP status, 0 when there was no response. */
  readonly status: number;
  readonly hint: string | null;
  readonly details: string | null;
  /** The gateway's `x-request-id`, to quote in a bug report. */
  readonly requestId: string | null;

  constructor(
    code: string,
    message: string,
    init: { status?: number; hint?: string | null; details?: string | null; requestId?: string | null } = {},
  ) {
    super(message);
    this.code = code;
    this.status = init.status ?? 0;
    this.hint = init.hint ?? null;
    this.details = init.details ?? null;
    this.requestId = init.requestId ?? null;
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      status: this.status,
      hint: this.hint,
      details: this.details,
      requestId: this.requestId,
    };
  }
}

export const isSpernixError = (value: unknown): value is SpernixError => value instanceof SpernixError;

const STATUS_CODES: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  406: 'not_acceptable',
  409: 'conflict',
  413: 'payload_too_large',
  416: 'range_not_satisfiable',
  429: 'rate_limited',
  500: 'server_error',
  502: 'bad_gateway',
  503: 'unavailable',
  504: 'timeout',
};

/** Maps an HTTP error body (PostgREST JSON or the gateway's `{message}`) to a SpernixError. */
export function errorFromResponse(status: number, body: unknown, requestId: string | null): SpernixError {
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const text = (value: unknown) => (typeof value === 'string' && value.length > 0 ? value : null);
  const code = text(record.code) ?? STATUS_CODES[status] ?? (status >= 500 ? 'server_error' : 'request_failed');
  const message =
    text(record.message) ?? (typeof body === 'string' && body.length > 0 ? body.slice(0, 300) : `Request failed with status ${status}`);
  return new SpernixError(code, message, { status, hint: text(record.hint), details: text(record.details), requestId });
}
