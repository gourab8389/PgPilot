import {
  QUERY_LIMITS,
  type AgentIntrospectRequest,
  type AgentIntrospectResponse,
  type ColumnInfo,
  type EnumInfo,
  type ExtensionInfo,
  type ForeignKeyInfo,
  type FunctionInfo,
  type IndexInfo,
  type SchemaCatalog,
  type SchemaInfo,
  type TableInfo,
  type ViewInfo,
} from '@pg-pilot/types';
import type { Client } from 'pg';
import { escapeIdentifier } from 'pg';
import { AgentError } from '../common/agent-error';
import { connectAsRole, QueryRunner, type QueryTarget } from './query-runner';

const INTROSPECT_TIMEOUT_MS = 15_000;

/** Hides Postgres internals unless asked ($1 = showSystem). Only pg_catalog is queried. */
const visible = (alias: string) =>
  `($1::boolean OR (${alias}.nspname NOT IN ('pg_catalog', 'information_schema', 'spernix_transfer', 'spernix_quota')
     AND ${alias}.nspname NOT LIKE 'pg\\_toast%' AND ${alias}.nspname NOT LIKE 'pg\\_temp\\_%'))`;

/** Reads the catalog as the project role, in a read-only transaction with a short timeout. */
export async function introspect(
  target: QueryTarget,
  runner: QueryRunner,
  request: AgentIntrospectRequest,
): Promise<AgentIntrospectResponse> {
  if (request.kind === 'tableData') return tableData(target, runner, request);

  const { client } = await connectAsRole(target, request, 'spernix-introspect', true);
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = ${INTROSPECT_TIMEOUT_MS}`);
    const show = request.showSystem === true;
    switch (request.kind) {
      case 'schemas':
        return { kind: 'schemas', schemas: await schemas(client, show) };
      case 'tables':
        return {
          kind: 'tables',
          tables: await tables(client, show, request.schema, request.table),
        };
      case 'views':
        return { kind: 'views', views: await views(client, show) };
      case 'functions':
        return { kind: 'functions', functions: await functions(client, show) };
      case 'enums':
        return { kind: 'enums', enums: await enums(client, show) };
      case 'extensions':
        return { kind: 'extensions', extensions: await extensions(client) };
      default: {
        const catalog: SchemaCatalog = {
          schemas: await schemas(client, show),
          tables: await tables(client, show),
          views: await views(client, show),
          functions: await functions(client, show),
          enums: await enums(client, show),
          extensions: await extensions(client),
        };
        return { kind: 'catalog', catalog };
      }
    }
  } catch (error) {
    if (error instanceof AgentError) throw error;
    const code = (error as { code?: string }).code;
    if (code === '57014') throw AgentError.unavailable('Reading the schema timed out');
    throw AgentError.failed('Reading the schema failed');
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}

async function schemas(client: Client, show: boolean): Promise<SchemaInfo[]> {
  const result = await client.query<SchemaInfo>(
    `SELECT n.nspname AS name, pg_catalog.pg_get_userbyid(n.nspowner) AS owner
     FROM pg_catalog.pg_namespace n WHERE ${visible('n')} ORDER BY n.nspname`,
    [show],
  );
  return result.rows;
}

interface ClassRow {
  rel: string;
  schema: string;
  name: string;
  approx: number;
  materialized: boolean;
}

async function columnsFor(client: Client, rels: string[]): Promise<Map<string, ColumnInfo[]>> {
  const out = new Map<string, ColumnInfo[]>();
  if (rels.length === 0) return out;
  const result = await client.query<{
    rel: string;
    name: string;
    type: string;
    nullable: boolean;
    default: string | null;
    position: number;
    pk: boolean;
  }>(
    `SELECT a.attrelid::bigint AS rel, a.attname::text AS name,
            pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
            NOT a.attnotnull AS nullable,
            pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS "default",
            a.attnum::int AS position,
            COALESCE(a.attnum = ANY (pk.conkey), false) AS pk
     FROM pg_catalog.pg_attribute a
     LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     LEFT JOIN pg_catalog.pg_constraint pk ON pk.conrelid = a.attrelid AND pk.contype = 'p'
     WHERE a.attrelid = ANY ($1::bigint[]::oid[]) AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY a.attrelid, a.attnum`,
    [rels],
  );
  for (const row of result.rows) {
    const list = out.get(row.rel) ?? [];
    list.push({
      name: row.name,
      type: row.type,
      nullable: row.nullable,
      default: row.default,
      position: row.position,
      isPrimaryKey: row.pk,
    });
    out.set(row.rel, list);
  }
  return out;
}

async function tables(
  client: Client,
  show: boolean,
  schema?: string,
  table?: string,
): Promise<TableInfo[]> {
  const classes = await client.query<ClassRow>(
    `SELECT c.oid::bigint AS rel, n.nspname AS schema, c.relname AS name,
            c.reltuples::float8 AS approx, false AS materialized
     FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p') AND ${visible('n')}
       AND ($2::text IS NULL OR n.nspname = $2) AND ($3::text IS NULL OR c.relname = $3)
     ORDER BY n.nspname, c.relname`,
    [show, schema ?? null, table ?? null],
  );
  const rels = classes.rows.map((row) => row.rel);
  const columns = await columnsFor(client, rels);

  const foreignKeys = new Map<string, ForeignKeyInfo[]>();
  const indexes = new Map<string, IndexInfo[]>();
  if (rels.length > 0) {
    const fks = await client.query<{
      rel: string;
      name: string;
      columns: string[];
      ref_schema: string;
      ref_table: string;
      ref_columns: string[];
    }>(
      `SELECT c.conrelid::bigint AS rel, c.conname::text AS name,
              (SELECT array_agg(a.attname::text ORDER BY k.ord)
                 FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
                 JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS columns,
              rn.nspname::text AS ref_schema, rc.relname::text AS ref_table,
              (SELECT array_agg(a.attname::text ORDER BY k.ord)
                 FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord)
                 JOIN pg_catalog.pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) AS ref_columns
       FROM pg_catalog.pg_constraint c
       JOIN pg_catalog.pg_class rc ON rc.oid = c.confrelid
       JOIN pg_catalog.pg_namespace rn ON rn.oid = rc.relnamespace
       WHERE c.contype = 'f' AND c.conrelid = ANY ($1::bigint[]::oid[])
       ORDER BY c.conname`,
      [rels],
    );
    for (const row of fks.rows) {
      const list = foreignKeys.get(row.rel) ?? [];
      list.push({
        name: row.name,
        columns: row.columns,
        referencedSchema: row.ref_schema,
        referencedTable: row.ref_table,
        referencedColumns: row.ref_columns,
      });
      foreignKeys.set(row.rel, list);
    }
    const idx = await client.query<{
      rel: string;
      name: string;
      definition: string;
      unique: boolean;
      primary: boolean;
    }>(
      `SELECT i.indrelid::bigint AS rel, ic.relname::text AS name,
              pg_catalog.pg_get_indexdef(i.indexrelid) AS definition,
              i.indisunique AS "unique", i.indisprimary AS "primary"
       FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
       WHERE i.indrelid = ANY ($1::bigint[]::oid[]) ORDER BY ic.relname`,
      [rels],
    );
    for (const row of idx.rows) {
      const list = indexes.get(row.rel) ?? [];
      list.push({
        name: row.name,
        definition: row.definition,
        unique: row.unique,
        primary: row.primary,
      });
      indexes.set(row.rel, list);
    }
  }

  return classes.rows.map((row) => {
    const cols = columns.get(row.rel) ?? [];
    return {
      schema: row.schema,
      name: row.name,
      approxRows: Number(row.approx),
      columns: cols,
      primaryKey: cols.filter((column) => column.isPrimaryKey).map((column) => column.name),
      foreignKeys: foreignKeys.get(row.rel) ?? [],
      indexes: indexes.get(row.rel) ?? [],
    };
  });
}

async function views(client: Client, show: boolean): Promise<ViewInfo[]> {
  const classes = await client.query<ClassRow & { kind: string }>(
    `SELECT c.oid::bigint AS rel, n.nspname AS schema, c.relname AS name, c.relkind AS kind
     FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('v', 'm') AND ${visible('n')} ORDER BY n.nspname, c.relname`,
    [show],
  );
  const columns = await columnsFor(
    client,
    classes.rows.map((row) => row.rel),
  );
  return classes.rows.map((row) => ({
    schema: row.schema,
    name: row.name,
    materialized: row.kind === 'm',
    columns: columns.get(row.rel) ?? [],
  }));
}

async function functions(client: Client, show: boolean): Promise<FunctionInfo[]> {
  const result = await client.query<{
    schema: string;
    name: string;
    args: string;
    returns: string | null;
    prokind: string;
  }>(
    `SELECT n.nspname AS schema, p.proname AS name,
            pg_catalog.pg_get_function_arguments(p.oid) AS args,
            pg_catalog.pg_get_function_result(p.oid) AS returns, p.prokind::text AS prokind
     FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE ${visible('n')}
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
     ORDER BY n.nspname, p.proname, 3 LIMIT 2000`,
    [show],
  );
  const kinds = { f: 'function', p: 'procedure', a: 'aggregate', w: 'window' } as const;
  return result.rows.map((row) => ({
    schema: row.schema,
    name: row.name,
    args: row.args,
    returnType: row.returns ?? '',
    kind: kinds[row.prokind as keyof typeof kinds] ?? 'function',
  }));
}

async function enums(client: Client, show: boolean): Promise<EnumInfo[]> {
  const result = await client.query<EnumInfo>(
    `SELECT n.nspname AS schema, t.typname::text AS name,
            array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS values
     FROM pg_catalog.pg_type t
     JOIN pg_catalog.pg_enum e ON e.enumtypid = t.oid
     JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
     WHERE ${visible('n')} GROUP BY n.nspname, t.typname ORDER BY n.nspname, t.typname`,
    [show],
  );
  return result.rows;
}

async function extensions(client: Client): Promise<ExtensionInfo[]> {
  const result = await client.query<ExtensionInfo>(
    `SELECT e.extname::text AS name, e.extversion AS version, n.nspname::text AS schema
     FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
     ORDER BY e.extname`,
  );
  return result.rows;
}

/**
 * A page of rows from one table or view. Table and column names are checked against the
 * catalog first; the SQL is built from the names the catalog returned (quoted), never from the
 * raw request text.
 */
async function tableData(
  target: QueryTarget,
  runner: QueryRunner,
  request: AgentIntrospectRequest,
): Promise<AgentIntrospectResponse> {
  if (!request.schema || !request.table)
    throw AgentError.badRequest('schema and table are required');
  const limit = Math.min(
    Math.max(Math.trunc(request.limit ?? 100), 1),
    QUERY_LIMITS.maxPreviewRows,
  );
  const offset = Math.max(Math.trunc(request.offset ?? 0), 0);

  const { client } = await connectAsRole(target, request, 'spernix-introspect', true);
  let schema: string;
  let table: string;
  let columns: string[];
  let primaryKey: string[];
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = ${INTROSPECT_TIMEOUT_MS}`);
    const found = await client.query<{ rel: string; schema: string; name: string }>(
      `SELECT c.oid::bigint AS rel, n.nspname AS schema, c.relname AS name
       FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`,
      [request.schema, request.table],
    );
    const row = found.rows[0];
    if (!row) throw AgentError.notFound('Table not found');
    schema = row.schema;
    table = row.name;
    const cols = await columnsFor(client, [row.rel]);
    const list = cols.get(row.rel) ?? [];
    columns = list.map((column) => column.name);
    primaryKey = list.filter((column) => column.isPrimaryKey).map((column) => column.name);
  } catch (error) {
    if (error instanceof AgentError) throw error;
    throw AgentError.failed('Reading the table failed');
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end().catch(() => undefined);
  }

  let orderBy = primaryKey;
  if (request.orderBy !== undefined) {
    if (!columns.includes(request.orderBy)) throw AgentError.badRequest('Unknown column');
    orderBy = [request.orderBy];
  }
  const direction = request.orderDir === 'desc' ? 'DESC' : 'ASC';
  const order =
    orderBy.length > 0
      ? ` ORDER BY ${orderBy.map((name) => `${escapeIdentifier(name)} ${direction}`).join(', ')}`
      : '';
  const sql =
    `SELECT * FROM ${escapeIdentifier(schema)}.${escapeIdentifier(table)}${order} ` +
    `LIMIT ${limit + 1} OFFSET ${offset}`;

  const result = await runner.run(target, {
    sql,
    mode: 'read',
    timeoutMs: INTROSPECT_TIMEOUT_MS,
    maxRows: limit + 1,
    maxBytes: QUERY_LIMITS.maxResponseBytes,
    queryId: `preview-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    database: request.database,
    role: request.role,
    password: request.password,
  });
  if (result.status !== 'ok' || !result.statements[0]) {
    throw AgentError.failed(result.error?.message ?? 'Reading the table failed');
  }
  const first = result.statements[0];
  return {
    kind: 'tableData',
    data: {
      columns: first.columns,
      rows: first.rows.slice(0, limit),
      offset,
      limit,
      hasMore: first.rows.length > limit,
      orderBy,
      truncated: first.truncated,
    },
  };
}
