/**
 * SQL query editor contract, shared by the agent (execution), the API (limits, history) and
 * the web app. The agent protocol part is at the top, the public API part below it.
 */

export const QUERY_MODES = ['read', 'write'] as const;
export type QueryMode = (typeof QUERY_MODES)[number];

/** Query ids tie a running query to its cancel request; they end up in application_name. */
export const QUERY_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

/** Limits as constants: defaults, hard maximums and the response cap. */
export const QUERY_LIMITS = {
  timeoutMs: { default: 30_000, max: 60_000, min: 100 },
  maxRows: { default: 1000, max: 10_000 },
  maxResponseBytes: 5 * 1024 * 1024,
  maxSqlBytes: 200_000,
  /** Longest bytea value sent to the browser; the rest is cut off. */
  maxByteaBytes: 4096,
  /** Rows per page of the table viewer. */
  maxPreviewRows: 500,
  historyPerUser: 200,
  maxNotices: 50,
} as const;

// --- Agent protocol ---------------------------------------------------------------------------

export interface AgentQueryRequest {
  sql: string;
  /** Only valid when `sql` holds a single statement. */
  params?: unknown[];
  mode: QueryMode;
  timeoutMs: number;
  maxRows: number;
  maxBytes: number;
  queryId: string;
  /**
   * The project role's credentials travel with every request over the HMAC-signed channel so
   * the agent never stores or decrypts anything. They are never logged (see REDACTED_PATHS).
   */
  database: string;
  role: string;
  password: string;
}

export interface QueryColumn {
  name: string;
  /** Postgres type name, for example "integer", "text[]" or "jsonb". */
  type: string;
}

export interface QueryStatementResult {
  index: number;
  /** Command tag such as SELECT, INSERT or CREATE TABLE. */
  command: string | null;
  rowCount: number | null;
  columns: QueryColumn[];
  /** JSON-safe values, one array per row. bigint and numeric arrive as strings. */
  rows: unknown[][];
  truncated: boolean;
  durationMs: number;
}

export interface QueryNotice {
  severity: string;
  message: string;
}

export const QUERY_RUN_STATUSES = ['ok', 'error', 'cancelled', 'timeout'] as const;
export type QueryRunStatus = (typeof QUERY_RUN_STATUSES)[number];

export interface QueryError {
  message: string;
  /** SQLSTATE */
  code: string | null;
  detail: string | null;
  hint: string | null;
  /** 1-based character offset into the submitted SQL, when Postgres reported one. */
  position: number | null;
  /** 0-based index of the failed statement. */
  statementIndex: number;
}

export interface AgentQueryResponse {
  status: QueryRunStatus;
  statements: QueryStatementResult[];
  error: QueryError | null;
  notices: QueryNotice[];
  truncated: boolean;
  durationMs: number;
}

// --- Introspection ----------------------------------------------------------------------------

export const INTROSPECT_KINDS = [
  'catalog',
  'schemas',
  'tables',
  'views',
  'functions',
  'enums',
  'extensions',
  'tableData',
] as const;
export type IntrospectKind = (typeof INTROSPECT_KINDS)[number];

export interface AgentIntrospectRequest {
  kind: IntrospectKind;
  database: string;
  role: string;
  password: string;
  /** Include pg_catalog, information_schema and pg_toast. */
  showSystem?: boolean;
  schema?: string;
  table?: string;
  /** tableData only */
  limit?: number;
  offset?: number;
  orderBy?: string;
  orderDir?: 'asc' | 'desc';
}

export interface SchemaInfo {
  name: string;
  owner: string;
}

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  default: string | null;
  position: number;
  isPrimaryKey: boolean;
}

export interface ForeignKeyInfo {
  name: string;
  columns: string[];
  referencedSchema: string;
  referencedTable: string;
  referencedColumns: string[];
}

export interface IndexInfo {
  name: string;
  definition: string;
  unique: boolean;
  primary: boolean;
}

export interface TableInfo {
  schema: string;
  name: string;
  /** Approximate, from pg_class.reltuples (-1 when never analyzed). */
  approxRows: number;
  columns: ColumnInfo[];
  primaryKey: string[];
  foreignKeys: ForeignKeyInfo[];
  indexes: IndexInfo[];
}

export interface ViewInfo {
  schema: string;
  name: string;
  materialized: boolean;
  columns: ColumnInfo[];
}

export interface FunctionInfo {
  schema: string;
  name: string;
  args: string;
  returnType: string;
  kind: 'function' | 'procedure' | 'aggregate' | 'window';
}

export interface EnumInfo {
  schema: string;
  name: string;
  values: string[];
}

export interface ExtensionInfo {
  name: string;
  version: string;
  schema: string;
}

export interface SchemaCatalog {
  schemas: SchemaInfo[];
  tables: TableInfo[];
  views: ViewInfo[];
  functions: FunctionInfo[];
  enums: EnumInfo[];
  extensions: ExtensionInfo[];
}

export interface TableDataResult {
  columns: QueryColumn[];
  rows: unknown[][];
  offset: number;
  limit: number;
  /** More rows exist after this page. */
  hasMore: boolean;
  orderBy: string[];
  truncated: boolean;
}

export type AgentIntrospectResponse =
  | { kind: 'catalog'; catalog: SchemaCatalog }
  | { kind: 'schemas'; schemas: SchemaInfo[] }
  | { kind: 'tables'; tables: TableInfo[] }
  | { kind: 'views'; views: ViewInfo[] }
  | { kind: 'functions'; functions: FunctionInfo[] }
  | { kind: 'enums'; enums: EnumInfo[] }
  | { kind: 'extensions'; extensions: ExtensionInfo[] }
  | { kind: 'tableData'; data: TableDataResult };

// --- Public API (web <-> API) -----------------------------------------------------------------

export const QUERY_HISTORY_STATUSES = ['SUCCESS', 'ERROR', 'CANCELLED', 'TIMEOUT'] as const;
export type QueryHistoryStatus = (typeof QUERY_HISTORY_STATUSES)[number];

export interface QueryExecutionResponse {
  executed: true;
  queryId: string;
  historyId: string;
  status: QueryRunStatus;
  statements: QueryStatementResult[];
  error: QueryError | null;
  notices: QueryNotice[];
  truncated: boolean;
  durationMs: number;
  /** Best effort hint for a confirm dialog. Never a security control. */
  requiresConfirmation: boolean;
}

/**
 * Answer to a write-mode request that needs confirmation (see requiresConfirmation) and was
 * sent without `confirmed: true`. Nothing was executed.
 */
export interface QueryConfirmationRequired {
  executed: false;
  requiresConfirmation: true;
}

export type QueryRunResponse = QueryExecutionResponse | QueryConfirmationRequired;

/** First keyword of the SQL, upper-cased. For labels and the confirm hint only. */
export function statementKeyword(sql: string): string {
  const stripped = sql.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/, '');
  const match = /^[A-Za-z]+/.exec(stripped);
  return match ? match[0].toUpperCase() : 'UNKNOWN';
}

/**
 * Best effort check for statements worth a confirmation: DROP, TRUNCATE, and DELETE or UPDATE
 * without a WHERE clause. Used for a dialog only; roles and Postgres enforce everything.
 */
export function requiresConfirmation(sql: string): boolean {
  return splitForHints(sql).some((statement) => {
    const keyword = statementKeyword(statement);
    if (keyword === 'DROP' || keyword === 'TRUNCATE') return true;
    if (keyword === 'DELETE' || keyword === 'UPDATE')
      return !/\bWHERE\b/i.test(blankLiterals(statement));
    return false;
  });
}

/** Quoted strings and comments replaced by spaces, so a WHERE inside text does not count. */
function blankLiterals(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
}

export function statementKeywordAt(sql: string, index: number): string {
  return Number.isInteger(index) && index >= 0
    ? statementKeyword(splitForHints(sql)[index] ?? '')
    : 'UNKNOWN';
}

function splitForHints(sql: string): string[] {
  return blankLiterals(sql)
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
}
