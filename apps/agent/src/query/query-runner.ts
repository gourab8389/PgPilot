import {
  QUERY_LIMITS,
  type AgentQueryRequest,
  type AgentQueryResponse,
  type QueryColumn,
  type QueryError,
  type QueryNotice,
  type QueryRunStatus,
  type QueryStatementResult,
} from '@pg-pilot/types';
import { Client, Query, type QueryConfig } from 'pg';
import { AgentError } from '../common/agent-error';
import { withClient, type Connection } from '../instances/tenant';
import { BUILTIN_TYPES, convertValue, type TypeInfo, type TypeLookup } from './convert';
import { absolutePosition, splitSql, type SqlStatement } from './sql-split';

/** Where a project's database listens, and how the agent reaches the cluster as admin. */
export interface QueryTarget {
  port: number;
  admin: Connection;
}

/** The two internal pg Query callbacks this module replaces to stream rows with a cap. */
interface QueryInternals {
  handleRowDescription(msg: { fields: Array<{ name: string; dataTypeID: number }> }): void;
  handleDataRow(msg: { fields: Array<string | null> }): void;
  handleCommandComplete(msg: { text: string }, connection: unknown): void;
  handleError(error: unknown, connection: unknown): void;
  handleReadyForQuery(): void;
}

interface RawStatement {
  fields: Array<{ name: string; oid: number }>;
  rows: Array<Array<string | null>>;
  command: string | null;
  rowCount: number | null;
  truncated: boolean;
  durationMs: number;
}

export const queryApplicationName = (queryId: string) => `spernix-query-${queryId}`;

/** Cancels (or terminates) the sessions of one role with this application_name. */
export async function cancelBackends(
  admin: Connection,
  applicationName: string,
  role: string,
  options: { pid?: number; terminate?: boolean } = {},
): Promise<number> {
  const fn = options.terminate ? 'pg_terminate_backend' : 'pg_cancel_backend';
  return withClient(admin, async (client) => {
    const result = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM (
         SELECT ${fn}(pid) FROM pg_stat_activity
         WHERE usename = $2 AND pid <> pg_backend_pid()
           AND (application_name = $1 OR pid = $3::int)
       ) hit`,
      [applicationName, role, options.pid ?? 0],
    );
    return result.rows[0]?.n ?? 0;
  });
}

/** Opens one short-lived connection as the project role. */
export async function connectAsRole(
  target: QueryTarget,
  credentials: { database: string; role: string; password: string },
  applicationName: string,
  readOnlyDefault: boolean,
): Promise<{ client: Client; notices: QueryNotice[] }> {
  const client = new Client({
    host: '127.0.0.1',
    port: target.port,
    user: credentials.role,
    password: credentials.password,
    database: credentials.database,
    application_name: applicationName,
    connectionTimeoutMillis: 5000,
    // Belt and braces: new transactions are read-only too, should one be started by the SQL.
    options: readOnlyDefault ? '-c default_transaction_read_only=on' : undefined,
  });
  const notices: QueryNotice[] = [];
  client.on('error', () => undefined); // a dropped connection must not crash the agent
  client.on('notice', (notice) => {
    if (notices.length < QUERY_LIMITS.maxNotices) {
      notices.push({ severity: notice.severity ?? 'NOTICE', message: notice.message ?? '' });
    }
  });
  try {
    await client.connect();
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === '28P01' || code === '28000') {
      throw AgentError.failed('The database rejected the project credentials');
    }
    throw AgentError.unavailable('Could not connect to the project database');
  }
  return { client, notices };
}

/** Pulls the txStatus pg tracks after each ReadyForQuery: 'I' idle, 'T' in transaction, 'E' failed. */
const transactionStatus = (client: Client): string | null =>
  (client as unknown as { _txStatus: string | null })._txStatus;

export class QueryRunner {
  /** One connection/deadline/cancellation implementation for SQL and structured editors. */
  private async openSession(
    target: QueryTarget,
    request: Omit<AgentQueryRequest, 'sql' | 'params'>,
  ) {
    const name = queryApplicationName(request.queryId);
    const { client, notices } = await connectAsRole(target, request, name, request.mode === 'read');
    const pid = (client as unknown as { processID: number }).processID;
    const state = {
      client,
      notices,
      timedOut: false,
      cancel: () => cancelBackends(target.admin, name, request.role, { pid }).catch(() => 0),
      close: async () => {
        clearTimeout(soft);
        clearTimeout(hard);
        await client.end().catch(() => undefined);
      },
    };
    const soft = setTimeout(() => {
      state.timedOut = true;
      void state.cancel();
    }, request.timeoutMs + 1500);
    const hard = setTimeout(() => {
      void cancelBackends(target.admin, name, request.role, { pid, terminate: true }).catch(
        () => 0,
      );
      (
        client as unknown as { connection: { stream: { destroy(): void } } }
      ).connection.stream.destroy();
    }, request.timeoutMs + 5000);
    return state;
  }

  async withSession<T>(
    target: QueryTarget,
    request: Omit<AgentQueryRequest, 'sql' | 'params'>,
    work: (context: ManagedQueryContext) => Promise<T>,
    transactional = true,
  ): Promise<T> {
    const session = await this.openSession(target, request),
      start = performance.now();
    let bytes = 0;
    try {
      if (transactional)
        await session.client.query(request.mode === 'read' ? 'BEGIN READ ONLY' : 'BEGIN');
      await session.client.query(
        `SET ${transactional ? 'LOCAL ' : ''}statement_timeout=${Math.trunc(request.timeoutMs)}`,
      );
      await session.client.query(`SET ${transactional ? 'LOCAL ' : ''}lock_timeout=5000`);
      await session.client.query(
        `SET ${transactional ? 'LOCAL ' : ''}idle_in_transaction_session_timeout=${request.timeoutMs + 10000}`,
      );
      await session.client.query(`SET ${transactional ? 'LOCAL ' : ''}timezone='UTC'`);
      const context: ManagedQueryContext = {
        client: session.client,
        queryId: request.queryId,
        check: () => {
          if (session.timedOut || performance.now() - start > request.timeoutMs)
            throw AgentError.conflict('The editor operation exceeded its time limit');
        },
        read: async (text, params = [], maxRows = request.maxRows) => {
          context.check();
          const rows: (string | null)[][] = [];
          let fields: { name: string; oid: number }[] = [];
          let rowCount = 0;
          let overflow = false;
          await execute(session.client, text, params, {
            onFields: (f) => {
              fields = f;
            },
            onRow: (row) => {
              rowCount++;
              const size = row.reduce((n, v) => n + (v === null ? 4 : Buffer.byteLength(v)), 0);
              bytes += size;
              if (rows.length >= maxRows || bytes > request.maxBytes) overflow = true;
              else rows.push(row);
            },
            onComplete: (_command, n) => {
              rowCount = n ?? rowCount;
            },
          });
          if (overflow)
            throw AgentError.badRequest(
              'Editor result exceeds the row or byte cap; reduce the page size or selected columns',
            );
          return { fields, rows, rowCount };
        },
      };
      const result = await work(context);
      // Object keys and SQL previews also consume wire bytes, beyond the raw PostgreSQL cells.
      const encoded = JSON.stringify(result);
      if (encoded !== undefined && Buffer.byteLength(encoded) > request.maxBytes)
        throw AgentError.badRequest(
          'Editor response exceeds the byte cap; reduce the batch size or selected columns',
        );
      context.check();
      if (transactional)
        await session.client.query(request.mode === 'read' ? 'ROLLBACK' : 'COMMIT');
      return result;
    } catch (error) {
      if (transactional) await session.client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      await session.close();
    }
  }

  /**
   * Runs the SQL on one short-lived connection. Read mode runs inside BEGIN READ ONLY and always
   * rolls back; write mode commits when every statement succeeded. The SQL, its parameters and
   * the credentials are never logged by this class.
   */
  async run(target: QueryTarget, request: AgentQueryRequest): Promise<AgentQueryResponse> {
    const started = performance.now();
    const read = request.mode === 'read';
    const statements = splitSql(request.sql);
    if (request.params && statements.length > 1) {
      throw AgentError.badRequest('Parameters can only be used with a single statement');
    }

    const session = await this.openSession(target, request);
    const { client, notices, cancel } = session;
    let overflowCancelled = false;

    const raw: RawStatement[] = [];
    let error: QueryError | null = null;
    let status: QueryRunStatus = 'ok';
    let bytesUsed = 0;
    let overall = false;

    const classify = (err: unknown, index: number, statement: SqlStatement | undefined) => {
      const e = err as {
        message?: string;
        code?: string;
        detail?: string;
        hint?: string;
        position?: string;
      };
      const message = e.message ?? 'Query failed';
      if (e.code === '57014' && overflowCancelled) return; // our own cancel after truncation
      if (e.code === '57014' && (session.timedOut || /statement timeout/.test(message)))
        status = 'timeout';
      else if (e.code === '55P03' || (session.timedOut && !e.code)) status = 'timeout';
      else if (e.code === '57014') status = 'cancelled';
      else status = 'error';
      error = {
        message: status === 'timeout' && !e.code ? 'The query exceeded the time limit' : message,
        code: e.code ?? null,
        detail: e.detail ?? null,
        hint: e.hint ?? null,
        position: statement
          ? absolutePosition(request.sql, statement, e.position ? Number(e.position) : null)
          : null,
        statementIndex: index,
      };
    };

    try {
      await simple(client, read ? 'BEGIN READ ONLY' : 'BEGIN');
      await simple(client, `SET LOCAL statement_timeout = ${Math.trunc(request.timeoutMs)}`);
      await simple(client, 'SET LOCAL lock_timeout = 5000');
      await simple(
        client,
        `SET LOCAL idle_in_transaction_session_timeout = ${Math.trunc(request.timeoutMs) + 10_000}`,
      );
      // Read-only must be set before the first snapshot: after it, SET TRANSACTION READ WRITE
      // is refused by Postgres. SELECT 1 takes that snapshot before any user SQL runs.
      if (read) await simple(client, 'SELECT 1');

      for (const [index, statement] of statements.entries()) {
        const remaining = Math.ceil(request.timeoutMs - (performance.now() - started));
        if (remaining <= 0) {
          session.timedOut = true;
          classify(new Error('The query exceeded the time limit'), index, undefined);
          break;
        }
        if (index > 0) await simple(client, `SET LOCAL statement_timeout = ${remaining}`);

        const entry: RawStatement = {
          fields: [],
          rows: [],
          command: null,
          rowCount: null,
          truncated: false,
          durationMs: 0,
        };
        raw.push(entry);
        const stmtStarted = performance.now();
        let seen = 0;
        try {
          await execute(client, statement.text, request.params, {
            onFields: (fields) => (entry.fields = fields),
            onRow: (row) => {
              seen++;
              if (entry.truncated) return;
              const size = row.reduce(
                (sum, cell) => sum + (cell === null ? 4 : Buffer.byteLength(cell)) + 8,
                0,
              );
              if (entry.rows.length >= request.maxRows || bytesUsed + size > request.maxBytes) {
                entry.truncated = true;
                overall = true;
                if (read && !overflowCancelled) {
                  // Nothing here can be written, so stop the statement instead of reading on.
                  overflowCancelled = true;
                  void cancel();
                }
                return;
              }
              bytesUsed += size;
              entry.rows.push(row);
            },
            onComplete: (command, rowCount) => {
              entry.command = command;
              entry.rowCount = rowCount;
            },
          });
        } catch (err) {
          entry.durationMs = Math.round(performance.now() - stmtStarted);
          entry.rowCount ??= seen;
          classify(err, index, statement);
          if (entry.command === null && !overflowCancelled) raw.pop(); // a failed statement has no result
          break;
        }
        entry.durationMs = Math.round(performance.now() - stmtStarted);
        if (entry.truncated) entry.rowCount = seen;

        if (read && transactionStatus(client) !== 'T') {
          error = {
            message:
              'Read-only mode does not allow ending the transaction. Use Read-write for COMMIT, ROLLBACK or END.',
            code: 'SPX01',
            detail: null,
            hint: null,
            position: null,
            statementIndex: index,
          };
          status = 'error';
          break;
        }
      }

      if (overflowCancelled && !error) {
        // Statements after a truncated result in read mode are skipped.
        notices.push({
          severity: 'NOTICE',
          message: 'Result truncated: the remaining statements were not run',
        });
      }

      // Look up type names inside the transaction while it is healthy, else after the rollback.
      const failed = error !== null || overflowCancelled || transactionStatus(client) === 'E';
      let types = new Map<number, TypeInfo>();
      if (!failed) types = await lookupTypes(client, raw).catch(() => new Map());
      if (read || failed) {
        await simple(client, 'ROLLBACK').catch(() => undefined);
      } else {
        await simple(client, 'COMMIT');
      }
      if (failed) types = await lookupTypes(client, raw).catch(() => new Map());

      const lookup: TypeLookup = (oid) => BUILTIN_TYPES.get(oid) ?? types.get(oid);
      const results: QueryStatementResult[] = raw.map((entry, index) =>
        toResult(entry, index, lookup),
      );
      return {
        status,
        statements: results,
        error,
        notices,
        truncated: overall,
        durationMs: Math.round(performance.now() - started),
      };
    } catch (err) {
      if (err instanceof AgentError) throw err;
      classify(err, raw.length > 0 ? raw.length - 1 : 0, undefined);
      return {
        status: status === 'ok' ? 'error' : status,
        statements: raw.map((entry, index) =>
          toResult(entry, index, (oid) => BUILTIN_TYPES.get(oid)),
        ),
        error,
        notices,
        truncated: overall,
        durationMs: Math.round(performance.now() - started),
      };
    } finally {
      await session.close();
    }
  }
}

function toResult(entry: RawStatement, index: number, lookup: TypeLookup): QueryStatementResult {
  const columns: QueryColumn[] = entry.fields.map((field) => ({
    name: field.name,
    type: lookup(field.oid)?.name ?? `oid:${field.oid}`,
  }));
  return {
    index,
    command: entry.command,
    rowCount: entry.rowCount,
    columns,
    rows: entry.rows.map((row) =>
      row.map((cell, column) => convertValue(cell, entry.fields[column]?.oid ?? 0, lookup)),
    ),
    truncated: entry.truncated,
    durationMs: entry.durationMs,
  };
}

/** Type names for OIDs the built-in table does not know (enums, domains, composites). */
async function lookupTypes(client: Client, raw: RawStatement[]): Promise<Map<number, TypeInfo>> {
  const unknown = new Set<number>();
  for (const entry of raw) {
    for (const field of entry.fields) if (!BUILTIN_TYPES.has(field.oid)) unknown.add(field.oid);
  }
  const types = new Map<number, TypeInfo>();
  if (unknown.size === 0) return types;
  const result = await client.query<{ oid: number; name: string; elem: number; is_array: boolean }>(
    `SELECT oid::int AS oid, format_type(oid, NULL) AS name, typelem::int AS elem,
            (typcategory = 'A') AS is_array
     FROM pg_catalog.pg_type WHERE oid = ANY($1::oid[])`,
    [[...unknown]],
  );
  for (const row of result.rows) {
    types.set(row.oid, { name: row.name, elem: row.is_array ? row.elem : undefined });
  }
  return types;
}

/** Simple internal statements (BEGIN, SET LOCAL, ...). */
async function simple(client: Client, text: string): Promise<void> {
  await client.query(text);
}

/**
 * One statement, extended protocol (a single command only, whatever the text holds). Rows are
 * handed to `onRow` as raw text and never accumulated here, so memory stays bounded.
 */
function execute(
  client: Client,
  text: string,
  values: unknown[] | undefined,
  handlers: {
    onFields(fields: Array<{ name: string; oid: number }>): void;
    onRow(row: Array<string | null>): void;
    onComplete(command: string | null, rowCount: number | null): void;
  },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const query = new Query({ text, values: values ?? [], queryMode: 'extended' } as QueryConfig);
    const internals = query as unknown as QueryInternals;
    internals.handleRowDescription = (msg) =>
      handlers.onFields(msg.fields.map((field) => ({ name: field.name, oid: field.dataTypeID })));
    internals.handleDataRow = (msg) => handlers.onRow(msg.fields);
    internals.handleCommandComplete = (msg) => {
      const tag = msg.text;
      const parts = tag.split(' ');
      const last = parts[parts.length - 1] ?? '';
      const numeric = /^\d+$/.test(last);
      const command = numeric ? parts.slice(0, -1).join(' ') : tag;
      handlers.onComplete(
        // INSERT has the form "INSERT <oid> <rows>"
        command.startsWith('INSERT ') ? 'INSERT' : command,
        numeric ? Number(last) : null,
      );
    };
    let failure: unknown = null;
    internals.handleError = (error) => {
      failure = error;
      reject(error);
    };
    internals.handleReadyForQuery = () => (failure ? reject(failure) : resolve());
    (query as unknown as { handleEmptyQuery(): void }).handleEmptyQuery = () => undefined;
    client.query(query);
  });
}

export interface ManagedQueryContext {
  client: Client;
  queryId: string;
  check(): void;
  read(
    text: string,
    params?: unknown[],
    maxRows?: number,
  ): Promise<{
    fields: { name: string; oid: number }[];
    rows: (string | null)[][];
    rowCount: number;
  }>;
}
