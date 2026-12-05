import { escapeIdentifier as qi, escapeLiteral as ql, type Client } from 'pg';
import type {
  TransferCatalogTable,
  TransferSelection,
  TransferOptions,
  TransferForeignKey,
} from '@pg-pilot/types';
import { AgentError } from '../common/agent-error';
export { qi, ql };
export const keyOf = (t: { schema: string; table: string }) => JSON.stringify([t.schema, t.table]);
export const tableSql = (t: { schema: string; table: string }) => `${qi(t.schema)}.${qi(t.table)}`;
export const rowHash = (alias: string) =>
  `encode(sha256(convert_to(to_jsonb(${alias})::text,'UTF8')),'hex')`;
export const rowKey = (t: TransferCatalogTable, alias: string) =>
  `jsonb_build_object(${t.primaryKey.flatMap((k) => [ql(k), `${alias}.${qi(k)}`]).join(',')})`;
export const joinKey = (t: TransferCatalogTable, alias: string, key: string) =>
  t.primaryKey
    .map((k) => `${alias}.${qi(k)}=(jsonb_populate_record(NULL::${tableSql(t)},${key})).${qi(k)}`)
    .join(' AND ');
export async function catalog(c: Client): Promise<TransferCatalogTable[]> {
  const tables = await c.query(
    `SELECT c.oid,n.nspname AS schema,c.relname AS "table",greatest(c.reltuples,0)::float8 AS "estimatedRows",pg_total_relation_size(c.oid)::float8 AS "totalBytes" FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p') AND NOT c.relispartition AND n.nspname NOT IN ('pg_catalog','information_schema','spernix_transfer','spernix_quota') AND n.nspname NOT LIKE 'pg_%' ORDER BY n.nspname,c.relname`,
  );
  const result: TransferCatalogTable[] = [];
  for (const table of tables.rows) {
    const columns = await c.query(
      `SELECT a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,a.attgenerated<>'' AS generated,a.attidentity<>'' AS identity,a.atttypid IN (1082,1114,1184) AS date,pg_get_expr(d.adbin,d.adrelid) AS expression FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=$1 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,
      [table.oid],
    );
    const pk = await c.query(
      `SELECT a.attname AS name FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum WHERE i.indrelid=$1 AND i.indisprimary ORDER BY k.ord`,
      [table.oid],
    );
    const fks = await c.query(
      `SELECT ARRAY(SELECT a.attname::text FROM unnest(f.conkey) WITH ORDINALITY x(k,ord) JOIN pg_attribute a ON a.attrelid=f.conrelid AND a.attnum=x.k ORDER BY x.ord) AS columns,pn.nspname AS "parentSchema",p.relname AS "parentTable",ARRAY(SELECT a.attname::text FROM unnest(f.confkey) WITH ORDINALITY x(k,ord) JOIN pg_attribute a ON a.attrelid=f.confrelid AND a.attnum=x.k ORDER BY x.ord) AS "parentColumns",f.condeferrable AS deferrable FROM pg_constraint f JOIN pg_class p ON p.oid=f.confrelid JOIN pg_namespace pn ON pn.oid=p.relnamespace WHERE f.contype='f' AND f.conrelid=$1`,
      [table.oid],
    );
    const unsafe = await c.query(
      "SELECT (SELECT count(*) FROM pg_trigger WHERE tgrelid=$1 AND tgenabled IN ('A','R'))+(SELECT count(*) FROM pg_rewrite WHERE ev_class=$1 AND ev_enabled IN ('A','R') AND rulename<>'_RETURN') AS n",
      [table.oid],
    );
    const warnings: string[] = [];
    if (Number(unsafe.rows[0].n))
      warnings.push(
        'Unsupported: always/replica triggers or rewrite rules would bypass trigger suppression.',
      );
    if (!pk.rowCount) warnings.push('No primary key; this table cannot be transferred.');
    if (columns.rows.some((col) => col.type === 'oid' || col.type === 'lo'))
      warnings.push('Large-object references are unsupported.');
    const triggers = await c.query(
      'SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid=$1 AND NOT tgisinternal',
      [table.oid],
    );
    if (triggers.rows[0].n)
      warnings.push(
        'Target triggers are suppressed during transfer; MOVE also suppresses source delete side effects.',
      );
    result.push({
      schema: table.schema,
      table: table.table,
      estimatedRows: table.estimatedRows,
      totalBytes: table.totalBytes,
      columns: columns.rows,
      primaryKey: pk.rows.map((r) => String(r.name)),
      foreignKeys: fks.rows as TransferForeignKey[],
      warnings,
      unsupported: Number(unsafe.rows[0].n) > 0,
    });
  }
  return result;
}
export function validateSelections(tables: TransferCatalogTable[], input: TransferSelection[]) {
  if (input.length > 200) throw AgentError.badRequest('Too many tables');
  const known = new Map(tables.map((t) => [keyOf(t), t]));
  const seen = new Set<string>();
  const selections = input.length
    ? input
    : tables.map((t) => ({ schema: t.schema, table: t.table, mode: 'ALL' as const }));
  for (const s of selections) {
    const key = keyOf(s),
      t = known.get(key);
    if (!t || seen.has(key)) throw AgentError.badRequest('Unknown or repeated catalog table');
    seen.add(key);
    if (s.mode === 'SKIP') continue;
    if (
      t.unsupported ||
      !t.primaryKey.length ||
      t.columns.some((c) => ['oid', 'lo'].includes(c.type))
    )
      throw AgentError.badRequest(
        'Selected table has no primary key or has unsupported large-object columns',
      );
    if (s.mode === 'RANGE') {
      if (!t.columns.some((c) => c.name === s.dateColumn && c.date))
        throw AgentError.badRequest('Choose a catalog date/timestamp column');
      if (!s.from && !s.to) throw AgentError.badRequest('Provide at least one date boundary');
      for (const value of [s.from, s.to])
        if (
          value &&
          (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(
            value,
          ) ||
            !Number.isFinite(Date.parse(value)))
        )
          throw AgentError.badRequest(
            'Dates must be ISO dates or timestamps with an explicit offset',
          );
      if (s.from && s.to && Date.parse(s.from) > Date.parse(s.to))
        throw AgentError.badRequest('From must precede to');
    }
  }
  return selections;
}
export function ordered(tables: TransferCatalogTable[]) {
  const out: TransferCatalogTable[] = [],
    remaining = new Map(tables.map((t) => [keyOf(t), t]));
  while (remaining.size) {
    const ready = [...remaining.values()].filter((t) =>
      t.foreignKeys.every(
        (f) => !remaining.has(keyOf({ schema: f.parentSchema, table: f.parentTable })),
      ),
    );
    if (!ready.length) {
      out.push(...remaining.values());
      break;
    }
    for (const t of ready) {
      out.push(t);
      remaining.delete(keyOf(t));
    }
  }
  return out;
}
export async function compatible(source: TransferCatalogTable[], target: TransferCatalogTable[]) {
  const found = new Map(target.map((t) => [keyOf(t), t]));
  for (const s of source) {
    const reject = (reason: string): never => {
      throw AgentError.conflict(
        `Transfer schemas are incompatible for ${tableSql(s)}: ${reason}. Align the existing target schema with the source, or choose a new target project to clone the schema.`,
      );
    };
    // Keep the existing compatibility rules. Report metadata only, never expressions or rows.
    const targetTable = found.get(keyOf(s)) ?? reject('table is missing from the target');
    if (s.unsupported) reject('source has always/replica triggers or rewrite rules');
    if (targetTable.unsupported) reject('target has always/replica triggers or rewrite rules');
    const sourceNames = new Set(s.columns.map((c) => c.name));
    const targetColumns = new Map(targetTable.columns.map((c) => [c.name, c]));
    for (const column of s.columns) {
      const targetColumn =
        targetColumns.get(column.name) ?? reject(`target column ${qi(column.name)} is missing`);
      if (column.type !== targetColumn.type)
        reject(
          `target column ${qi(column.name)} has type ${targetColumn.type}; expected ${column.type}`,
        );
      if (column.generated !== targetColumn.generated)
        reject(`generated-column setting differs for ${qi(column.name)}`);
      if (column.identity !== targetColumn.identity)
        reject(`identity-column setting differs for ${qi(column.name)}`);
      if (column.generated && column.expression !== targetColumn.expression)
        reject(`generated expression differs for ${qi(column.name)}`);
    }
    const extra = targetTable.columns.find((c) => !sourceNames.has(c.name));
    if (extra) reject(`target has an extra column ${qi(extra.name)}`);
    if (s.columns.some((c, i) => c.name !== targetTable.columns[i]?.name))
      reject('column order differs');
    if (JSON.stringify(s.primaryKey) !== JSON.stringify(targetTable.primaryKey))
      reject('primary-key columns or their order differ');
    const foreignKeys = (table: TransferCatalogTable) =>
      JSON.stringify(
        table.foreignKeys
          .map((f) => [f.columns, f.parentSchema, f.parentTable, f.parentColumns])
          .sort(),
      );
    if (foreignKeys(s) !== foreignKeys(targetTable)) reject('foreign-key relationships differ');
  }
}
export interface Selection {
  table: TransferCatalogTable;
  input: TransferSelection;
  keys: string;
  count: number;
}
/** Temp selection tables exist before the read-only transaction; writes to temp tables are permitted. */
export async function selection(
  c: Client,
  tables: TransferCatalogTable[],
  input: TransferSelection[],
  options: TransferOptions,
): Promise<Selection[]> {
  const seeds = validateSelections(tables, input),
    explicit = new Map(seeds.map((s) => [keyOf(s), s]));
  const selected = new Map<string, Selection>();
  // Allocate eligible dependencies as FOLLOW; SKIP always remains explicit.
  for (const [i, t] of tables.entries()) {
    const s = explicit.get(keyOf(t)) ?? {
      schema: t.schema,
      table: t.table,
      mode: 'FOLLOW' as const,
    };
    if (
      s.mode === 'SKIP' ||
      !t.primaryKey.length ||
      t.columns.some((c) => ['oid', 'lo'].includes(c.type))
    )
      continue;
    const keys = qi('spx_transfer_selection_' + i);
    await c.query(
      `CREATE TEMP TABLE ${keys}(pk jsonb PRIMARY KEY,fingerprint text,follow boolean NOT NULL DEFAULT false,ordinal bigint GENERATED ALWAYS AS IDENTITY) ON COMMIT PRESERVE ROWS`,
    );
    await c.query(`CREATE INDEX ON ${keys}(ordinal)`);
    selected.set(keyOf(t), { table: t, input: s, keys, count: 0 });
  }
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  if (tables.length)
    await c.query(`LOCK TABLE ${tables.map(tableSql).join(',')} IN ACCESS SHARE MODE`);
  for (const item of selected.values()) {
    const { table: t, input: s, keys } = item;
    if (s.mode === 'FOLLOW') continue;
    const dateType = t.columns.find((c) => c.name === s.dateColumn)?.type;
    const boundary = (value: string) =>
      dateType === 'timestamp with time zone'
        ? `${ql(value)}::timestamptz`
        : dateType === 'date'
          ? `(${ql(value)}::timestamptz AT TIME ZONE 'UTC')::date`
          : `(${ql(value)}::timestamptz AT TIME ZONE 'UTC')`;
    if (s.mode === 'RANGE' && s.from && s.to) {
      const comparison = await c.query('SELECT $1::timestamptz < $2::timestamptz AS valid', [
        s.from,
        s.to,
      ]);
      if (!comparison.rows[0].valid) throw AgentError.badRequest('From must precede to');
    }
    const where =
      s.mode === 'RANGE'
        ? [
            s.from ? `s.${qi(s.dateColumn!)}>=${boundary(s.from)}` : '',
            s.to ? `s.${qi(s.dateColumn!)}<${boundary(s.to)}` : '',
          ]
            .filter(Boolean)
            .join(' AND ')
        : 'true';
    await c.query(
      `INSERT INTO ${keys}(pk,follow) SELECT ${rowKey(t, 's')},true FROM ${tableSql(t)} s WHERE ${where} ON CONFLICT DO NOTHING`,
    );
  }
  for (let pass = 0; pass < 200; pass++) {
    let changed = 0;
    for (const child of selected.values())
      for (const fk of child.table.foreignKeys) {
        const parent = selected.get(keyOf({ schema: fk.parentSchema, table: fk.parentTable }));
        if (!parent) continue;
        const relation = fk.columns
          .map((col, i) => `c.${qi(col)}=p.${qi(fk.parentColumns[i]!)}`)
          .join(' AND ');
        const down = await c.query(
          `INSERT INTO ${child.keys}(pk,follow) SELECT DISTINCT ${rowKey(child.table, 'c')},true FROM ${tableSql(child.table)} c JOIN ${tableSql(parent.table)} p ON ${relation} JOIN ${parent.keys} k ON ${joinKey(parent.table, 'p', 'k.pk')} WHERE k.follow ON CONFLICT(pk) DO UPDATE SET follow=true WHERE NOT ${child.keys}.follow`,
        );
        changed += down.rowCount ?? 0;
        if (options.foreignKeys === 'AUTO') {
          const up = await c.query(
            `INSERT INTO ${parent.keys}(pk) SELECT DISTINCT ${rowKey(parent.table, 'p')} FROM ${tableSql(parent.table)} p JOIN ${tableSql(child.table)} c ON ${relation} JOIN ${child.keys} k ON ${joinKey(child.table, 'c', 'k.pk')} WHERE true ON CONFLICT DO NOTHING`,
          );
          changed += up.rowCount ?? 0;
        }
      }
    if (!changed) break;
    if (pass === 199) throw AgentError.conflict('Foreign-key closure exceeded the iteration limit');
  }
  for (const item of selected.values()) {
    const r = await c.query(`SELECT count(*)::text AS n FROM ${item.keys}`);
    item.count = Number(r.rows[0].n);
  }
  return ordered(
    [...selected.values()]
      .filter((s) => s.count > 0 || s.input.mode !== 'FOLLOW')
      .map((s) => s.table),
  ).map((t) => selected.get(keyOf(t))!);
}
