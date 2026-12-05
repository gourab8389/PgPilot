import type { EditorColumn, EditorTable } from '@pg-pilot/types';
import { escapeIdentifier } from 'pg';
import { AgentError } from '../common/agent-error';
import type { ManagedQueryContext } from '../query/query-runner';

export const qi = escapeIdentifier;
export const qualified = (schema: string, table: string) => `${qi(schema)}.${qi(table)}`;
export function allowedSchema(schema: string): boolean {
  return (
    schema !== 'information_schema' &&
    schema !== 'spernix_transfer' &&
    schema !== 'spernix_quota' &&
    !schema.startsWith('pg_')
  );
}
export function newName(value: string | undefined): string {
  if (
    !value ||
    !/^[a-z_][a-z0-9_]*$/.test(value) ||
    Buffer.byteLength(value) > 63 ||
    !allowedSchema(value)
  ) {
    throw AgentError.badRequest('Use a lowercase identifier of at most 63 bytes');
  }
  return value;
}
export function column(table: EditorTable, name: string): EditorColumn {
  const result = table.columns.find((item) => item.name === name);
  if (!result) throw AgentError.badRequest('Column does not exist');
  return result;
}
function kind(name: string, category: string, enums: string[]): EditorColumn['kind'] {
  if (enums.length) return 'enum';
  if (category === 'A') return 'array';
  if (['int2', 'int4', 'int8'].includes(name)) return 'integer';
  if (['numeric', 'float4', 'float8'].includes(name)) return 'numeric';
  if (name === 'bool') return 'boolean';
  if (name === 'date') return 'date';
  if (['timestamp', 'timestamptz', 'time', 'timetz'].includes(name)) return 'timestamp';
  if (['json', 'jsonb'].includes(name)) return 'json';
  if (name === 'uuid' || name === 'bytea') return name;
  return ['text', 'varchar', 'bpchar', 'name', 'citext'].includes(name) ? 'text' : 'unsupported';
}

export async function catalog(
  context: ManagedQueryContext,
  schema?: string,
  name?: string,
): Promise<EditorTable[]> {
  const result = await context.read(
    `SELECT n.nspname,c.relname,c.reltuples::bigint::text,
    pg_total_relation_size(c.oid)::text,c.relrowsecurity::text,
    COALESCE((SELECT json_agg(a.attname ORDER BY k.ord) FROM pg_index i
      CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(num,ord)
      JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.num WHERE i.indrelid=c.oid AND i.indisprimary),'[]')::text,
    COALESCE((SELECT json_agg(json_build_object('name',a.attname,'type',format_type(a.atttypid,a.atttypmod),
      'typeSchema',tn.nspname,'typeName',t.typname,'nullable',NOT a.attnotnull,
      'default',pg_get_expr(d.adbin,d.adrelid),'generated',a.attgenerated<>'','identity',a.attidentity<>'',
      'insertable',a.attgenerated='' AND a.attidentity<>'a',
      'category',t.typcategory,'enumValues',COALESCE((SELECT json_agg(e.enumlabel ORDER BY e.enumsortorder)
      FROM pg_enum e WHERE e.enumtypid=t.oid),'[]')) ORDER BY a.attnum)
      FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid JOIN pg_namespace tn ON tn.oid=t.typnamespace
      LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),'[]')::text,
    COALESCE((SELECT json_agg(json_build_object('name',f.conname,'schema',rn.nspname,'table',r.relname,
      'columns',(SELECT json_agg(a.attname ORDER BY k.ord) FROM unnest(f.conkey) WITH ORDINALITY k(num,ord)
        JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.num),
      'references',(SELECT json_agg(a.attname ORDER BY k.ord) FROM unnest(f.confkey) WITH ORDINALITY k(num,ord)
        JOIN pg_attribute a ON a.attrelid=r.oid AND a.attnum=k.num)))
      FROM pg_constraint f JOIN pg_class r ON r.oid=f.confrelid JOIN pg_namespace rn ON rn.oid=r.relnamespace
      WHERE f.conrelid=c.oid AND f.contype='f'),'[]')::text
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p') AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
      AND n.nspname NOT IN ('information_schema','spernix_transfer','spernix_quota')
      AND ($1::text IS NULL OR n.nspname=$1) AND ($2::text IS NULL OR c.relname=$2)
      AND has_table_privilege(c.oid,'SELECT') ORDER BY n.nspname,c.relname LIMIT 2000`,
    [schema ?? null, name ?? null],
    2000,
  );
  return result.rows.map((row) => ({
    schema: row[0]!,
    name: row[1]!,
    estimatedRows: Math.max(0, Number(row[2])),
    bytes: Number(row[3]),
    rls: row[4] === 'true',
    primaryKey: JSON.parse(row[5]!),
    foreignKeys: JSON.parse(row[7]!),
    columns: (JSON.parse(row[6]!) as (EditorColumn & { category: string })[]).map((entry) => {
      const cellKind = kind(entry.typeName, entry.category, entry.enumValues);
      return {
        ...entry,
        kind: cellKind,
        editable: !entry.generated && !entry.identity && cellKind !== 'unsupported',
        insertable: entry.insertable === true && cellKind !== 'unsupported',
      };
    }),
  }));
}
export async function requireTable(
  context: ManagedQueryContext,
  schema: string,
  name: string,
): Promise<EditorTable> {
  if (!allowedSchema(schema)) throw AgentError.notFound('Table not found');
  const table = (await catalog(context, schema, name))[0];
  if (!table) throw AgentError.notFound('Table not found');
  return table;
}
