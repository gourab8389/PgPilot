import type { QueryExecutionResponse } from '@/lib/api/endpoints';

export type RunMode = 'read' | 'write';

export interface RunView {
  status: 'running' | 'done' | 'failed';
  queryId: string;
  startedAt: number;
  mode: RunMode;
  /** The SQL that was sent (the selection, or the whole editor). */
  executedSql: string;
  /** The whole editor text when the query ran; error markers show only while it is unchanged. */
  editorText: string;
  /** Offset of `executedSql` in the editor text, to place error markers. */
  selectionOffset: number;
  response?: QueryExecutionResponse;
  /** The request itself failed (network, permission, project not active...). */
  failure?: string;
}

export interface SqlTab {
  kind: 'sql';
  id: string;
  title: string;
  sql: string;
  /** The text as last saved or loaded; the tab is "unsaved" when `sql` differs. */
  savedSql: string;
  savedQueryId?: string;
  run?: RunView;
}

export interface TableTab {
  kind: 'table';
  id: string;
  schema: string;
  table: string;
}

export type EditorTab = SqlTab | TableTab;

export const isDirty = (tab: SqlTab) => tab.sql !== tab.savedSql;

/** "schema"."table" with quotes only where needed. */
export function quoteIdent(name: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

export function selectFrom(schema: string, table: string, limit = 100): string {
  return `SELECT *\nFROM ${quoteIdent(schema)}.${quoteIdent(table)}\nLIMIT ${limit};`;
}

/** 1-based Postgres position in `sql` to line and column. */
export function lineColumn(sql: string, position: number): { line: number; column: number } {
  const before = sql.slice(0, Math.max(position - 1, 0));
  const lines = before.split('\n');
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}
