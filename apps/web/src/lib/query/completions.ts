import type { SchemaCatalog } from '@pg-pilot/types';

export interface CompletionEntry {
  label: string;
  insertText: string;
  detail?: string;
  kind: 'keyword' | 'table' | 'column' | 'function' | 'schema';
  sortText: string;
}

const KEYWORDS = [
  'SELECT',
  'FROM',
  'WHERE',
  'GROUP BY',
  'ORDER BY',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'JOIN',
  'LEFT JOIN',
  'RIGHT JOIN',
  'INNER JOIN',
  'FULL JOIN',
  'ON',
  'AS',
  'AND',
  'OR',
  'NOT',
  'IN',
  'EXISTS',
  'BETWEEN',
  'LIKE',
  'ILIKE',
  'IS NULL',
  'IS NOT NULL',
  'DISTINCT',
  'UNION',
  'UNION ALL',
  'INSERT INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE FROM',
  'RETURNING',
  'CREATE TABLE',
  'ALTER TABLE',
  'DROP TABLE',
  'CREATE INDEX',
  'WITH',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'COUNT(*)',
  'EXPLAIN ANALYZE',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
];

const quote = (name: string) =>
  /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;

const RESERVED_AFTER_TABLE = new Set([
  'where',
  'on',
  'join',
  'left',
  'right',
  'inner',
  'full',
  'group',
  'order',
  'limit',
  'union',
  'using',
  'natural',
  'cross',
  'set',
]);

/** `FROM users u` / `JOIN public.orders AS o` -> alias -> table name */
export function parseAliases(sql: string): Map<string, string> {
  const aliases = new Map<string, string>();
  const pattern = /\b(?:from|join)\s+((?:"[^"]+"|\w+)(?:\.(?:"[^"]+"|\w+))?)(?:\s+as)?\s+(\w+)/gi;
  for (const match of sql.matchAll(pattern)) {
    const table = (match[1] ?? '').split('.').pop()!.replace(/"/g, '');
    const alias = match[2] ?? '';
    if (!RESERVED_AFTER_TABLE.has(alias.toLowerCase())) {
      aliases.set(alias.toLowerCase(), table.toLowerCase());
    }
  }
  return aliases;
}

/**
 * Completion items for the text before the cursor. After `name.` only the columns of that
 * table (or alias) are offered; otherwise keywords, schemas, tables, views and functions.
 */
export function buildCompletions(
  catalog: SchemaCatalog | undefined,
  textBeforeCursor: string,
): CompletionEntry[] {
  const dotted = /("[^"]+"|\w+)\.\w*$/.exec(textBeforeCursor);
  if (dotted) {
    const owner = dotted[1]!.replace(/"/g, '').toLowerCase();
    const aliases = parseAliases(textBeforeCursor);
    const tableName = aliases.get(owner) ?? owner;
    const entries: CompletionEntry[] = [];
    if (!catalog) return entries;
    const relations = [...catalog.tables, ...catalog.views];
    for (const table of relations) {
      if (table.name.toLowerCase() !== tableName) continue;
      for (const column of table.columns) {
        entries.push({
          label: column.name,
          insertText: quote(column.name),
          detail: `${column.type}${column.nullable ? '' : ' not null'}`,
          kind: 'column',
          sortText: `0${String(column.position).padStart(4, '0')}`,
        });
      }
    }
    if (entries.length === 0 && catalog.schemas.some((s) => s.name.toLowerCase() === owner)) {
      for (const table of relations) {
        if (table.schema.toLowerCase() !== owner) continue;
        entries.push({
          label: table.name,
          insertText: quote(table.name),
          detail: `${table.schema} table`,
          kind: 'table',
          sortText: `1${table.name}`,
        });
      }
    }
    return entries;
  }

  const entries: CompletionEntry[] = KEYWORDS.map((keyword) => ({
    label: keyword,
    insertText: keyword,
    kind: 'keyword',
    sortText: `9${keyword}`,
  }));
  if (!catalog) return entries;
  for (const schema of catalog.schemas) {
    entries.push({
      label: schema.name,
      insertText: quote(schema.name),
      kind: 'schema',
      detail: 'schema',
      sortText: `3${schema.name}`,
    });
  }
  for (const table of catalog.tables) {
    entries.push({
      label: table.name,
      insertText: quote(table.name),
      kind: 'table',
      detail: `${table.schema}.${table.name}`,
      sortText: `1${table.name}`,
    });
    entries.push({
      label: `${table.schema}.${table.name}`,
      insertText: `${quote(table.schema)}.${quote(table.name)}`,
      kind: 'table',
      detail: 'table',
      sortText: `2${table.schema}.${table.name}`,
    });
  }
  for (const view of catalog.views) {
    entries.push({
      label: view.name,
      insertText: quote(view.name),
      kind: 'table',
      detail: `${view.schema}.${view.name} (view)`,
      sortText: `1${view.name}`,
    });
  }
  for (const fn of catalog.functions) {
    entries.push({
      label: fn.name,
      insertText: `${quote(fn.name)}(`,
      kind: 'function',
      detail: `(${fn.args}) → ${fn.returnType}`,
      sortText: `4${fn.name}`,
    });
  }
  // Columns of every table too, so `SELECT em` can suggest `email`.
  const seen = new Set<string>();
  for (const table of catalog.tables) {
    for (const column of table.columns) {
      if (seen.has(column.name)) continue;
      seen.add(column.name);
      entries.push({
        label: column.name,
        insertText: quote(column.name),
        kind: 'column',
        detail: `${table.name}.${column.name}: ${column.type}`,
        sortText: `5${column.name}`,
      });
    }
  }
  return entries;
}
