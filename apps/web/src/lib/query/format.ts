import type { QueryColumn } from '@pg-pilot/types';
import { format as formatWithLibrary } from 'sql-formatter';

export type CellKind = 'null' | 'number' | 'boolean' | 'json' | 'text';

/** How long a value may be in a grid cell before it is cut with an expand control. */
export const MAX_CELL_CHARS = 120;

export function cellKind(value: unknown): CellKind {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'object') return 'json';
  return 'text';
}

/** The full text of a value, as copied or exported. NULL becomes an empty string here. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** One line of a value for a grid cell. */
export function cellPreview(
  value: unknown,
  max = MAX_CELL_CHARS,
): { text: string; truncated: boolean } {
  const text = cellText(value).replace(/\s+/g, ' ');
  return text.length > max
    ? { text: `${text.slice(0, max)}…`, truncated: true }
    : { text, truncated: false };
}

/** Pretty JSON for the cell viewer; strings that hold JSON are parsed first. */
export function prettyJson(value: unknown): string {
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  return JSON.stringify(value, null, 2);
}

/**
 * Spreadsheets run text that starts with = + - @ as a formula. Prefix those cells with a quote.
 * Plain numbers such as -5 or +1.5 are left alone.
 */
function neutralizeFormula(text: string): string {
  if (/^[=@\t\r]/.test(text)) return `'${text}`;
  if (/^[+-]/.test(text) && !/^[+-]\d*\.?\d+(?:e[+-]?\d+)?$/i.test(text)) return `'${text}`;
  return text;
}

function csvField(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** RFC 4180 CSV with a header row. NULL is an empty field. */
export function toCsv(columns: QueryColumn[], rows: unknown[][]): string {
  const lines = [columns.map((column) => csvField(neutralizeFormula(column.name))).join(',')];
  for (const row of rows) {
    lines.push(
      columns
        .map((_, index) => {
          const value = row[index];
          const text = cellText(value);
          return csvField(typeof value === 'string' ? neutralizeFormula(text) : text);
        })
        .join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** An array of objects. Repeated column names get a numeric suffix so nothing is lost. */
export function toJson(columns: QueryColumn[], rows: unknown[][]): string {
  const seen = new Map<string, number>();
  const keys = columns.map((column) => {
    const count = (seen.get(column.name) ?? 0) + 1;
    seen.set(column.name, count);
    return count === 1 ? column.name : `${column.name}_${count}`;
  });
  const objects = rows.map((row) =>
    Object.fromEntries(keys.map((key, index) => [key, row[index] ?? null])),
  );
  return JSON.stringify(objects, null, 2);
}

export function rowToJson(columns: QueryColumn[], row: unknown[]): string {
  return toJson(columns, [row]).slice(1, -1).trim();
}

/** Formats Postgres SQL. Returns the input unchanged if it cannot be parsed. */
export function formatSql(sql: string): string {
  try {
    return formatWithLibrary(sql, { language: 'postgresql', tabWidth: 2, keywordCase: 'upper' });
  } catch {
    return sql;
  }
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  const minutes = Math.floor(ms / 60_000);
  return `${minutes} min ${Math.round((ms % 60_000) / 1000)} s`;
}

/** 1234567 -> "1,234,567" */
export function formatCount(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

/** Approximate row counts from pg_class.reltuples: -1 means never analyzed. */
export function approxRows(value: number): string {
  if (value < 0) return '—';
  if (value >= 1_000_000) return `~${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `~${Math.round(value / 1000)}k`;
  return `~${formatCount(Math.round(value))}`;
}

/** Downloads text as a file in the browser. */
export function downloadText(filename: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
