import type { AgentQueryRequest } from './query.js';
export const TABLE_EDITOR = {
  pageRows: 100,
  maxPageRows: 500,
  maxOperations: 5000,
  maxCellBytes: 65536,
  inlineCellChars: 512,
  maxRequestBytes: 8 * 1024 ** 2,
  maxImportBytes: 128 * 1024 ** 2,
  maxExportBytes: 256 * 1024 ** 2,
  maxImportRows: 1000000,
  maxExportRows: 1000000,
  batchRows: 1000,
  maxErrors: 100,
  lookupRows: 50,
  maxColumns: 200,
} as const;
export type EditorValue = string | null | { default: true };
export type EditorValues = Record<string, EditorValue>;
export interface EditorColumn {
  name: string;
  type: string;
  typeSchema: string;
  typeName: string;
  nullable: boolean;
  default: string | null;
  generated: boolean;
  identity: boolean;
  editable: boolean;
  /** Explicit insert/import values are allowed for BY DEFAULT identities, never ALWAYS identities. */
  insertable?: boolean;
  enumValues: string[];
  kind:
    | 'text'
    | 'integer'
    | 'numeric'
    | 'boolean'
    | 'date'
    | 'timestamp'
    | 'json'
    | 'uuid'
    | 'array'
    | 'bytea'
    | 'enum'
    | 'unsupported';
}
export interface EditorForeignKey {
  name: string;
  columns: string[];
  schema: string;
  table: string;
  references: string[];
}
export interface EditorTable {
  schema: string;
  name: string;
  estimatedRows: number;
  bytes: number;
  rls: boolean;
  primaryKey: string[];
  columns: EditorColumn[];
  foreignKeys: EditorForeignKey[];
}
export interface EditorRow {
  key: Record<string, string | null>;
  values: Record<string, string | null>;
  version: string;
  clipped: string[];
}
export interface EditorFilter {
  column: string;
  operator:
    | 'eq'
    | 'neq'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte'
    | 'like'
    | 'ilike'
    | 'in'
    | 'is null'
    | 'is not null';
  value?: string | null;
  values?: string[];
}
export interface EditorPageInput {
  queryId?: string;
  schema: string;
  table: string;
  limit?: number;
  columns?: string[];
  filters?: EditorFilter[];
  sort?: { column: string; direction: 'asc' | 'desc' };
  cursor?: Record<string, string | null>;
  exactCount?: boolean;
}
export interface EditorPage {
  table: EditorTable;
  rows: EditorRow[];
  nextCursor: Record<string, string | null> | null;
  estimatedRows: number;
  exactCount: number | null;
  readOnly: boolean;
}
export interface EditorOperation {
  kind: 'insert' | 'update' | 'delete';
  values?: EditorValues;
  key?: Record<string, string | null>;
  version?: string;
  overwrite?: boolean;
}
export interface EditorApplyInput {
  queryId?: string;
  schema: string;
  table: string;
  operations: EditorOperation[];
}
export interface EditorApplyResult {
  ok: boolean;
  count: number;
  results: { index: number; kind: string; row?: EditorRow }[];
  error?: { index: number; code: string; message: string; conflict: boolean };
  sqlPreview: string[];
}
export type EditorDefault = { kind: 'literal'; value: string } | { kind: 'now' | 'uuid' | 'none' };
export interface EditorColumnDefinition {
  name: string;
  type: string;
  nullable?: boolean;
  default?: EditorDefault;
  identity?: boolean;
}
export interface EditorStructureOperation {
  kind:
    | 'createTable'
    | 'renameTable'
    | 'dropTable'
    | 'addColumn'
    | 'alterColumn'
    | 'renameColumn'
    | 'dropColumn'
    | 'addPrimaryKey'
    | 'addForeignKey'
    | 'addUnique'
    | 'createIndex'
    | 'dropIndex'
    | 'rebuildIndex'
    | 'dropConstraint'
    | 'enableRLS';
  schema: string;
  table: string;
  name?: string;
  column?: string;
  definition?: EditorColumnDefinition;
  columns?: string[];
  reference?: { schema: string; table: string; columns: string[] };
  method?: 'btree' | 'hash' | 'gin';
  unique?: boolean;
  concurrently?: boolean;
  nullable?: boolean;
  default?: EditorDefault;
  type?: string;
  enabled?: boolean;
}
export interface EditorStructureInput {
  queryId?: string;
  operations: EditorStructureOperation[];
  previewHash?: string;
  confirmations?: string[];
}
export interface EditorStructurePlan {
  sql: string[];
  warnings: string[];
  hash: string;
  confirmations: string[];
  transactional: boolean;
}
export interface EditorImportOptions {
  queryId?: string;
  schema: string;
  table: string;
  format: 'csv' | 'jsonl';
  mapping: Record<string, string>;
  conflict: 'insert' | 'skip' | 'upsert';
  emptyAsNull?: boolean;
  nullMarker?: string;
  bytes: number;
}
export interface EditorImportResult {
  valid: boolean;
  rows: number;
  applied: number;
  errors: { row: number; column?: string; code: string; message: string }[];
  errorCount: number;
  bytes: number;
}
export interface EditorExportInput extends EditorPageInput {
  format: 'csv' | 'jsonl';
  wholeTable?: boolean;
}
export type EditorSession = Omit<AgentQueryRequest, 'sql' | 'params'>;
export interface EditorGraph {
  tables: EditorTable[];
  indexes: {
    schema: string;
    table: string;
    name: string;
    definition: string;
    valid: boolean;
    primary: boolean;
    unique: boolean;
  }[];
  constraints: { schema: string; table: string; name: string; type: string; definition: string }[];
  triggers: { schema: string; table: string; name: string; definition: string }[];
  policies: {
    schema: string;
    table: string;
    name: string;
    command: string;
    roles: string[];
    qual: string | null;
    check: string | null;
  }[];
  functions: { schema: string; name: string; arguments: string; returns: string }[];
  enums: { schema: string; name: string; values: string[] }[];
  extensions: { name: string; version: string }[];
}

export interface EditorBootstrap {
  tables: EditorTable[];
  firstPage: EditorPage | null;
}
