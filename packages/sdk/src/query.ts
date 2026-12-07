/* eslint-disable @typescript-eslint/no-explicit-any */
import { SpernixError } from './errors';
import { send, type HttpConfig, type RawRequest } from './http';
import type { Result } from './result';
import type { CountMode, FilterOperator, SelectResult } from './types';

// --- encoding -----------------------------------------------------------------------------------

const enc = encodeURIComponent;

/** A scalar as it appears after `eq.`, `gt.`, ... (no quoting needed there). */
export function scalar(value: unknown): string {
  if (value === null) return 'null';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** An item of an `in.(...)` list: double quoted when it has a character the list syntax uses. */
export function listItem(value: unknown): string {
  const text = scalar(value);
  return text === '' ||
    /[,()":\\\s]/.test(text) ||
    (/^(null|true|false)$/i.test(text) && typeof value === 'string')
    ? `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    : text;
}

export const listOf = (values: readonly unknown[]) => `(${values.map(listItem).join(',')})`;

/** PostgREST's text form of a Postgres array, for rpc arguments passed in a GET query string. */
function arrayLiteral(values: readonly unknown[]): string {
  return `{${values.map((v) => (typeof v === 'string' ? `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : scalar(v))).join(',')}}`;
}

/** `*, other(*)` becomes `*,other(*)`; whitespace inside double quotes stays. */
export function cleanSelect(columns: string): string {
  let quoted = false;
  let out = '';
  for (const char of columns) {
    if (char === '"') quoted = !quoted;
    if (/\s/.test(char) && !quoted) continue;
    out += char;
  }
  return out;
}

// --- the builder ----------------------------------------------------------------------------------

export interface BuilderContext {
  http: HttpConfig;
  /** Set only when the app chose a schema: sent as Accept-Profile / Content-Profile. */
  schema?: string;
  throwOnError: boolean;
}

type Method = RawRequest['method'];
type Item<D> = D extends readonly (infer U)[] ? U : D;

/** Filters, modifiers and execution. `await` runs it. */
export class QueryBuilder<Row = Record<string, any>, Data = Row[]> implements PromiseLike<
  Result<Data>
> {
  private readonly params: string[] = [];
  private readonly headers: Record<string, string> = {};
  private readonly prefer: string[] = [];
  private body: unknown;
  private signal: AbortSignal | undefined;
  private throwing: boolean;
  private idem = false;
  private mode: 'many' | 'single' | 'maybeSingle' = 'many';
  private wantsRows = true;

  constructor(
    private readonly ctx: BuilderContext,
    private method: Method,
    private readonly path: string,
  ) {
    this.throwing = ctx.throwOnError;
  }

  // -- set up by the table builder ---------------------------------------------------------------

  /** @internal */
  _init(init: {
    params?: string[];
    prefer?: string[];
    body?: unknown;
    wantsRows?: boolean;
    idempotent?: boolean;
  }): this {
    this.params.push(...(init.params ?? []));
    this.prefer.push(...(init.prefer ?? []));
    if (init.body !== undefined) this.body = init.body;
    if (init.wantsRows !== undefined) this.wantsRows = init.wantsRows;
    if (init.idempotent) this.idem = true;
    return this;
  }

  // -- filters ------------------------------------------------------------------------------------

  private add(column: string, expression: string): this {
    this.params.push(`${enc(column)}=${enc(expression)}`);
    return this;
  }

  eq<K extends keyof Row & string>(column: K, value: Row[K]): this;
  eq<K extends string>(column: K & (K extends keyof Row ? never : unknown), value: unknown): this;
  eq(column: string, value: unknown): this {
    return this.add(column, `eq.${scalar(value)}`);
  }
  neq<K extends keyof Row & string>(column: K, value: Row[K]): this;
  neq<K extends string>(column: K & (K extends keyof Row ? never : unknown), value: unknown): this;
  neq(column: string, value: unknown): this {
    return this.add(column, `neq.${scalar(value)}`);
  }
  gt<K extends keyof Row & string>(column: K, value: Row[K]): this;
  gt<K extends string>(column: K & (K extends keyof Row ? never : unknown), value: unknown): this;
  gt(column: string, value: unknown): this {
    return this.add(column, `gt.${scalar(value)}`);
  }
  gte<K extends keyof Row & string>(column: K, value: Row[K]): this;
  gte<K extends string>(column: K & (K extends keyof Row ? never : unknown), value: unknown): this;
  gte(column: string, value: unknown): this {
    return this.add(column, `gte.${scalar(value)}`);
  }
  lt<K extends keyof Row & string>(column: K, value: Row[K]): this;
  lt<K extends string>(column: K & (K extends keyof Row ? never : unknown), value: unknown): this;
  lt(column: string, value: unknown): this {
    return this.add(column, `lt.${scalar(value)}`);
  }
  lte<K extends keyof Row & string>(column: K, value: Row[K]): this;
  lte<K extends string>(column: K & (K extends keyof Row ? never : unknown), value: unknown): this;
  lte(column: string, value: unknown): this {
    return this.add(column, `lte.${scalar(value)}`);
  }
  like(column: (keyof Row & string) | (string & {}), pattern: string): this {
    return this.add(column, `like.${pattern}`);
  }
  ilike(column: (keyof Row & string) | (string & {}), pattern: string): this {
    return this.add(column, `ilike.${pattern}`);
  }
  in<K extends keyof Row & string>(column: K, values: readonly Row[K][]): this;
  in<K extends string>(
    column: K & (K extends keyof Row ? never : unknown),
    values: readonly unknown[],
  ): this;
  in(column: string, values: readonly unknown[]): this {
    return this.add(column, `in.${listOf(values)}`);
  }
  is(column: (keyof Row & string) | (string & {}), value: null | boolean): this {
    return this.add(column, `is.${value === null ? 'null' : String(value)}`);
  }
  /** Negates one filter: `not('status', 'eq', 'done')` is `status=not.eq.done`. */
  not(
    column: (keyof Row & string) | (string & {}),
    operator: FilterOperator,
    value: unknown,
  ): this {
    const operand =
      operator === 'in' && Array.isArray(value)
        ? listOf(value)
        : operator === 'is'
          ? String(value)
          : scalar(value);
    return this.add(column, `not.${operator}.${operand}`);
  }
  /** `or('a.eq.1,b.gt.2')`. The text is yours: quote values that contain `,()` with double quotes. */
  or(filters: string, options: { foreignTable?: string } = {}): this {
    this.params.push(
      `${enc(options.foreignTable ? `${options.foreignTable}.or` : 'or')}=${enc(`(${filters})`)}`,
    );
    return this;
  }
  /** `match({ a: 1, b: 'x' })` is `a=eq.1&b=eq.x`. */
  match(query: Partial<Row> | Record<string, unknown>): this {
    for (const [column, value] of Object.entries(query)) this.add(column, `eq.${scalar(value)}`);
    return this;
  }
  filter(column: string, operator: FilterOperator, value: unknown): this {
    return this.add(
      column,
      `${operator}.${Array.isArray(value) && operator === 'in' ? listOf(value) : scalar(value)}`,
    );
  }

  // -- modifiers ----------------------------------------------------------------------------------

  /** After insert/update/upsert/delete: return the written rows. On a read: choose the columns. */
  select<Q extends string = '*'>(columns?: Q): QueryBuilder<Row, SelectResult<Row, Q>[]> {
    this.params.push(`select=${enc(cleanSelect(columns ?? '*'))}`);
    if (this.method !== 'GET' && this.method !== 'HEAD') {
      for (let i = this.prefer.length - 1; i >= 0; i--)
        if (this.prefer[i]!.startsWith('return=')) this.prefer.splice(i, 1);
      this.prefer.unshift('return=representation');
      this.wantsRows = true;
    }
    return this as any;
  }

  order(
    column: (keyof Row & string) | (string & {}),
    options: { ascending?: boolean; nullsFirst?: boolean; foreignTable?: string } = {},
  ): this {
    const key = options.foreignTable ? `${options.foreignTable}.order` : 'order';
    const direction = options.ascending === false ? 'desc' : 'asc';
    const nulls =
      options.nullsFirst === undefined ? '' : options.nullsFirst ? '.nullsfirst' : '.nullslast';
    const existing = this.params.findIndex((p) => p.startsWith(`${key}=`));
    const term = `${column}.${direction}${nulls}`;
    if (existing >= 0) this.params[existing] = `${this.params[existing]},${enc(term)}`;
    else this.params.push(`${key}=${enc(term)}`);
    return this;
  }
  limit(count: number, options: { foreignTable?: string } = {}): this {
    this.params.push(
      `${options.foreignTable ? `${options.foreignTable}.limit` : 'limit'}=${Math.max(0, Math.floor(count))}`,
    );
    return this;
  }
  /** Rows `from` to `to`, both included, zero based. */
  range(from: number, to: number, options: { foreignTable?: string } = {}): this {
    const prefix = options.foreignTable ? `${options.foreignTable}.` : '';
    this.params.push(
      `${prefix}offset=${Math.max(0, Math.floor(from))}`,
      `${prefix}limit=${Math.max(0, Math.floor(to - from + 1))}`,
    );
    return this;
  }
  /** Exactly one row, or an error (`PGRST116`). */
  single(): QueryBuilder<Row, Item<Data>> {
    this.mode = 'single';
    this.headers.accept = 'application/vnd.pgrst.object+json';
    return this as any;
  }
  /** One row, `null` for none, an error for more than one. */
  maybeSingle(): QueryBuilder<Row, Item<Data> | null> {
    this.mode = 'maybeSingle';
    return this as any;
  }
  abortSignal(signal: AbortSignal): this {
    this.signal = signal;
    return this;
  }
  throwOnError(): this {
    this.throwing = true;
    return this;
  }
  /** Says that repeating this request is harmless, so it may be retried after a network error. */
  idempotent(): this {
    this.idem = true;
    return this;
  }

  // -- running ------------------------------------------------------------------------------------

  /** @internal */
  async _run(): Promise<Result<Data>> {
    const headers: Record<string, string> = { ...this.headers };
    if (this.ctx.schema)
      headers[
        this.method === 'GET' || this.method === 'HEAD' ? 'accept-profile' : 'content-profile'
      ] = this.ctx.schema;
    if (this.prefer.length > 0) headers.prefer = this.prefer.join(',');
    const raw = await send(this.ctx.http, {
      method: this.method,
      path: this.path,
      query: this.params.join('&'),
      headers,
      body: this.body,
      signal: this.signal,
      idempotent: this.idem,
    });
    const status = raw.status;
    const statusText = raw.statusText;
    if (raw.error) {
      if (this.throwing) throw raw.error;
      return { data: null, error: raw.error, count: null, status, statusText };
    }
    const range = raw.headers.get('content-range');
    const total = range ? /\/(\d+)$/.exec(range)?.[1] : undefined;
    const count = total === undefined ? null : Number(total);

    let data: unknown = this.method === 'HEAD' || !this.wantsRows ? null : raw.data;
    if (this.mode === 'maybeSingle' && this.wantsRows) {
      const rows = Array.isArray(data) ? data : data === null ? [] : [data];
      if (rows.length > 1) {
        const error = new SpernixError(
          'PGRST116',
          `Results contain ${rows.length} rows, expected at most 1`,
          {
            status: 406,
            requestId: raw.requestId,
          },
        );
        if (this.throwing) throw error;
        return { data: null, error, count: null, status: 406, statusText: 'Not Acceptable' };
      }
      data = rows[0] ?? null;
    }
    return { data: data as Data, error: null, count, status, statusText };
  }

  then<R1 = Result<Data>, R2 = never>(
    onfulfilled?: ((value: Result<Data>) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return this._run().then(onfulfilled, onrejected);
  }
}

// --- the table builder -------------------------------------------------------------------------------

const union = (rows: readonly Record<string, unknown>[]) => [
  ...new Set(rows.flatMap((row) => Object.keys(row))),
];

export interface WriteOptions {
  count?: CountMode;
  /** `representation` returns the rows (same as chaining `.select()`). Default `minimal`. */
  returning?: 'minimal' | 'representation';
}

type WriteData<Row, O> = O extends { returning: 'representation' }
  ? Row[]
  : 'returning' extends keyof O
    ? Row[] | null
    : null;

export class TableBuilder<Row, Ins, Upd> {
  constructor(
    private readonly ctx: BuilderContext,
    private readonly table: string,
  ) {}

  private make<D>(
    method: Method,
    init: Parameters<QueryBuilder['_init']>[0],
  ): QueryBuilder<Row, D> {
    return new QueryBuilder<Row, D>(this.ctx, method, `/${enc(this.table)}`)._init(init);
  }

  private writePrefer(options: WriteOptions): { prefer: string[]; wantsRows: boolean } {
    const prefer: string[] = [];
    const wantsRows = options.returning === 'representation';
    prefer.push(wantsRows ? 'return=representation' : 'return=minimal');
    if (options.count) prefer.push(`count=${options.count}`);
    return { prefer, wantsRows };
  }

  select<Q extends string = '*'>(
    columns?: Q,
    options: { count?: CountMode; head?: boolean } = {},
  ): QueryBuilder<Row, SelectResult<Row, Q>[]> {
    return this.make<SelectResult<Row, Q>[]>(options.head ? 'HEAD' : 'GET', {
      params: [`select=${enc(cleanSelect(columns ?? '*'))}`],
      prefer: options.count ? [`count=${options.count}`] : [],
    });
  }

  insert<O extends WriteOptions & { defaultToNull?: boolean } = Record<never, never>>(
    values: Ins | Ins[],
    options: O = {} as O,
  ): QueryBuilder<Row, WriteData<Row, O>> {
    const { prefer, wantsRows } = this.writePrefer(options);
    const rows = Array.isArray(values) ? (values as Record<string, unknown>[]) : [];
    const params: string[] = [];
    if (rows.length > 0) {
      params.push(
        `columns=${enc(
          union(rows)
            .map((c) => `"${c.replace(/"/g, '""')}"`)
            .join(','),
        )}`,
      );
      if (options.defaultToNull === false) prefer.push('missing=default');
    }
    return this.make<WriteData<Row, O>>('POST', { body: values, prefer, params, wantsRows });
  }

  upsert<
    O extends WriteOptions & {
      onConflict?: string;
      ignoreDuplicates?: boolean;
      defaultToNull?: boolean;
    } = Record<never, never>,
  >(values: Ins | Ins[], options: O = {} as O): QueryBuilder<Row, WriteData<Row, O>> {
    const { prefer, wantsRows } = this.writePrefer(options);
    prefer.push(`resolution=${options.ignoreDuplicates ? 'ignore' : 'merge'}-duplicates`);
    const params: string[] = [];
    if (options.onConflict) params.push(`on_conflict=${enc(options.onConflict)}`);
    const rows = Array.isArray(values) ? (values as Record<string, unknown>[]) : [];
    if (rows.length > 0) {
      params.push(
        `columns=${enc(
          union(rows)
            .map((c) => `"${c.replace(/"/g, '""')}"`)
            .join(','),
        )}`,
      );
      if (options.defaultToNull === false) prefer.push('missing=default');
    }
    // Defaults, generated IDs and triggers can make an upsert non-idempotent too.
    return this.make<WriteData<Row, O>>('POST', { body: values, prefer, params, wantsRows });
  }

  update<O extends WriteOptions = Record<never, never>>(
    values: Upd,
    options: O = {} as O,
  ): QueryBuilder<Row, WriteData<Row, O>> {
    const { prefer, wantsRows } = this.writePrefer(options);
    return this.make<WriteData<Row, O>>('PATCH', { body: values, prefer, wantsRows });
  }

  delete<O extends WriteOptions = Record<never, never>>(
    options: O = {} as O,
  ): QueryBuilder<Row, WriteData<Row, O>> {
    const { prefer, wantsRows } = this.writePrefer(options);
    return this.make<WriteData<Row, O>>('DELETE', { prefer, wantsRows });
  }
}

// --- rpc ---------------------------------------------------------------------------------------------

export interface RpcOptions {
  /** Call with GET (the function must be STABLE or IMMUTABLE). Retried like any read. */
  get?: boolean;
  head?: boolean;
  count?: CountMode;
}

export function rpcBuilder<Data>(
  ctx: BuilderContext,
  fn: string,
  args: Record<string, unknown> | undefined,
  options: RpcOptions,
): QueryBuilder<Record<string, any>, Data> {
  const readOnly = options.get === true || options.head === true;
  const method: Method = options.head ? 'HEAD' : options.get ? 'GET' : 'POST';
  const builder = new QueryBuilder<Record<string, any>, Data>(ctx, method, `/rpc/${enc(fn)}`);
  const prefer = options.count ? [`count=${options.count}`] : [];
  if (readOnly) {
    const params = Object.entries(args ?? {}).map(
      ([key, value]) =>
        `${enc(key)}=${enc(Array.isArray(value) ? arrayLiteral(value) : scalar(value))}`,
    );
    return builder._init({ params, prefer });
  }
  return builder._init({ body: args ?? {}, prefer });
}
