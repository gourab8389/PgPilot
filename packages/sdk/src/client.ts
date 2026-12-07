/* eslint-disable @typescript-eslint/no-explicit-any */
import { SpernixError } from './errors';
import type { HttpConfig } from './http';
import { warnIfServiceKeyInBrowser } from './key-warning';
import { normalizeUrl, resolveFetch } from './url';
import { rpcBuilder, TableBuilder, type BuilderContext, type QueryBuilder, type RpcOptions } from './query';
import type { ClientOptions } from './result';
import type {
  FunctionName,
  GenericDatabase,
  InsertOf,
  RowOf,
  TableName,
  UntypedDatabase,
  UpdateOf,
  ViewName,
} from './types';

/** The end user session of a project that issues its own `authenticated` JWTs. */
export class AuthClient {
  private token: string | null;
  private readonly listeners = new Set<(token: string | null) => void>();

  constructor(initial: string | null = null) {
    this.token = initial;
  }

  /** Uses this JWT (role `authenticated`) instead of the key for REST calls and the realtime socket. */
  setSession(session: string | { access_token: string }): void {
    this.setAccessToken(typeof session === 'string' ? session : session.access_token);
  }
  setAccessToken(token: string | null): void {
    if (token === this.token) return;
    this.token = token;
    for (const listener of this.listeners) listener(token);
  }
  getSession(): { access_token: string } | null {
    return this.token ? { access_token: this.token } : null;
  }
  clearSession(): void {
    this.setAccessToken(null);
  }
  /** @internal The token in use, if any. */
  get accessToken(): string | null {
    return this.token;
  }
  /** Called when the token changes (the realtime socket reconnects with it). */
  onChange(listener: (token: string | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** `from`, `rpc` and `auth`: everything that needs only HTTP. */
export class DataClient<Db extends GenericDatabase = UntypedDatabase, S extends keyof Db & string = 'public' & keyof Db> {
  readonly auth: AuthClient;
  /** @internal */
  readonly http: HttpConfig;
  private readonly ctx: BuilderContext;

  constructor(
    url: string,
    protected readonly apiKey: string,
    protected readonly options: ClientOptions = {},
  ) {
    if (!apiKey) throw new SpernixError('invalid_key', 'An API key is required');
    warnIfServiceKeyInBrowser(apiKey, options.suppressBrowserKeyWarning);
    this.auth = new AuthClient(options.accessToken ?? null);
    this.http = {
      url: normalizeUrl(url) + '/rest/v1',
      apiKey,
      fetch: resolveFetch(options.fetch),
      headers: { ...options.headers },
      retry: options.retry ?? {},
      getAccessToken: () => this.auth.accessToken,
    };
    this.ctx = { http: this.http, schema: options.schema, throwOnError: options.throwOnError === true };
  }

  from<T extends TableName<Db, S> | ViewName<Db, S>>(
    table: T,
  ): TableBuilder<RowOf<Db, S, T>, InsertOf<Db, S, T>, UpdateOf<Db, S, T>> {
    return new TableBuilder(this.ctx, table);
  }

  rpc<F extends FunctionName<Db, S>>(
    fn: F,
    args?: Db[S] extends { Functions: infer Fs } ? (F extends keyof Fs ? (Fs[F] extends { Args: infer A } ? A : never) : never) : never,
    options: RpcOptions = {},
  ): QueryBuilder<
    Record<string, any>,
    Db[S] extends { Functions: infer Fs } ? (F extends keyof Fs ? (Fs[F] extends { Returns: infer R } ? R : never) : never) : never
  > {
    return rpcBuilder(this.ctx, fn, args as Record<string, unknown> | undefined, options) as any;
  }
}
