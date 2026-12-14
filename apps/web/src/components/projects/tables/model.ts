import type {
  EditorColumn,
  EditorOperation,
  EditorRow,
  EditorTable,
  EditorValue,
  EditorValues,
} from '@pg-pilot/types';
export interface GridRow {
  id: string;
  source?: EditorRow;
  values: EditorValues;
  kind?: 'insert' | 'update' | 'delete';
}
export const rowKey = (row: EditorRow) => JSON.stringify(row.key);
export const isDefault = (value: EditorValue | undefined) =>
  typeof value === 'object' && value !== null && value.default === true;
export const cellText = (value: EditorValue | undefined) =>
  value === undefined || isDefault(value) ? 'DEFAULT' : value === null ? 'NULL' : String(value);
export function operations(staged: Record<string, GridRow>, overwrite = false): EditorOperation[] {
  return Object.values(staged).map((row) => ({
    kind: row.kind!,
    ...(row.kind !== 'delete' ? { values: row.values } : {}),
    ...(row.source ? { key: row.source.key, version: row.source.version, overwrite } : {}),
  }));
}
export function duplicateValues(table: EditorTable, row: GridRow): EditorValues {
  return Object.fromEntries(
    table.columns
      .filter((column) => column.editable && !table.primaryKey.includes(column.name))
      .filter((column) => !row.source?.clipped.includes(column.name))
      .map((column) => [
        column.name,
        Object.hasOwn(row.values, column.name)
          ? row.values[column.name]!
          : (row.source?.values[column.name] ?? null),
      ]),
  );
}
export function validateCell(column: EditorColumn, value: EditorValue | undefined): string | null {
  if (value === undefined || isDefault(value)) return null;
  if (value === null) return column.nullable ? null : 'This column does not allow NULL';
  if (new TextEncoder().encode(String(value)).length > 65536) return 'Cell exceeds 64 KiB';
  const text = String(value);
  if (column.kind === 'integer' && !/^[+-]?\d+$/.test(text)) return 'Enter a whole number';
  if (column.kind === 'numeric' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text))
    return 'Enter a decimal number';
  if (column.kind === 'boolean' && !['true', 'false'].includes(text)) return 'Choose true or false';
  if (
    column.kind === 'uuid' &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)
  )
    return 'Enter a UUID';
  if (column.kind === 'bytea' && !/^\\x(?:[0-9a-f]{2})*$/i.test(text))
    return 'Use hexadecimal bytea, for example \\x00ff';
  if (column.kind === 'enum' && !column.enumValues.includes(text)) return 'Choose an enum value';
  if (column.kind === 'json') {
    try {
      JSON.parse(text);
    } catch {
      return 'Enter valid JSON';
    }
  }
  if (column.kind === 'array' && !(text.startsWith('{') && text.endsWith('}')))
    return 'Use PostgreSQL array text, for example {one,two}';
  return null;
}
export const selectClass = 'border-input bg-background min-h-9 rounded-md border px-2 py-1 text-sm';
