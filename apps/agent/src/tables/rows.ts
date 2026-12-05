import {
  TABLE_EDITOR,
  type EditorApplyInput,
  type EditorApplyResult,
  type EditorFilter,
  type EditorPage,
  type EditorPageInput,
  type EditorRow,
  type EditorTable,
  type EditorValues,
} from '@pg-pilot/types';
import { AgentError } from '../common/agent-error';
import type { ManagedQueryContext } from '../query/query-runner';
import { column, qi, qualified, requireTable } from './catalog';

const version = (alias: string) =>
  `encode(sha256(convert_to(to_jsonb(${alias})::text,'UTF8')),'hex')`;
export class Parameters {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}
export function filtersSQL(
  table: EditorTable,
  filters: EditorFilter[],
  params: Parameters,
): string[] {
  if (filters.length > 50) throw AgentError.badRequest('Too many filters');
  return filters.map((filter) => {
    const field = `t.${qi(column(table, filter.column).name)}`;
    if (filter.operator === 'is null' || filter.operator === 'is not null')
      return `${field} ${filter.operator.toUpperCase()}`;
    if (filter.operator === 'in') {
      if (!filter.values?.length || filter.values.length > 500)
        throw AgentError.badRequest('IN requires 1–500 values');
      return `${field} IN (${filter.values.map((value) => params.add(value)).join(',')})`;
    }
    const operators = {
      eq: '=',
      neq: '<>',
      gt: '>',
      gte: '>=',
      lt: '<',
      lte: '<=',
      like: 'LIKE',
      ilike: 'ILIKE',
    };
    const operator = operators[filter.operator];
    if (!operator) throw AgentError.badRequest('Invalid filter operator');
    return `${field} ${operator} ${params.add(filter.value ?? null)}`;
  });
}
function projection(table: EditorTable, names: string[]): string {
  return [
    ...names.map((name) => {
      const value = `t.${qi(column(table, name).name)}::text`;
      return `CASE WHEN octet_length(${value})>${TABLE_EDITOR.maxCellBytes} THEN left(${value},512) ELSE ${value} END`;
    }),
    ...table.primaryKey.map((name) => `t.${qi(name)}::text`),
    version('t'),
    ...names.map(
      (name) => `(octet_length(t.${qi(name)}::text)>${TABLE_EDITOR.maxCellBytes})::text`,
    ),
  ].join(',');
}
function rowOf(table: EditorTable, names: string[], row: (string | null)[]): EditorRow {
  return {
    values: Object.fromEntries(names.map((name, index) => [name, row[index] ?? null])),
    key: Object.fromEntries(
      table.primaryKey.map((name, index) => [name, row[names.length + index] ?? null]),
    ),
    version: row[names.length + table.primaryKey.length]!,
    clipped: names.filter(
      (_, index) => row[names.length + table.primaryKey.length + 1 + index] === 'true',
    ),
  };
}

export async function page(
  context: ManagedQueryContext,
  input: EditorPageInput,
  knownTable?: EditorTable,
): Promise<EditorPage> {
  const table = knownTable ?? (await requireTable(context, input.schema, input.table));
  const names = input.columns ?? table.columns.map((item) => item.name);
  if (names.length > TABLE_EDITOR.maxColumns || new Set(names).size !== names.length)
    throw AgentError.badRequest('Invalid selected columns');
  const limit = input.limit ?? TABLE_EDITOR.pageRows;
  if (!Number.isInteger(limit) || limit < 1 || limit > TABLE_EDITOR.maxPageRows)
    throw AgentError.badRequest('Invalid page size');
  const params = new Parameters();
  const where = filtersSQL(table, input.filters ?? [], params);
  const sort = input.sort ? column(table, input.sort.column).name : undefined;
  const keys = [...new Set([...(sort ? [sort] : []), ...table.primaryKey])];
  const direction = input.sort?.direction === 'desc' ? 'DESC' : 'ASC';
  const countWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const count = input.exactCount
    ? Number(
        (
          await context.read(
            `SELECT count(*)::text FROM ${qualified(table.schema, table.name)} t ${countWhere}`,
            params.values,
            1,
          )
        ).rows[0]?.[0],
      )
    : null;
  if (input.cursor) {
    if (!table.primaryKey.length) throw AgentError.badRequest('Pagination requires a primary key');
    const cursor = input.cursor;
    const alternatives = keys.map((key, index) => {
      if (!(key in cursor)) throw AgentError.badRequest('Incomplete page cursor');
      const prefix = keys
        .slice(0, index)
        .map(
          (previous) => `t.${qi(previous)} IS NOT DISTINCT FROM ${params.add(cursor[previous])}`,
        );
      const value = cursor[key];
      const after =
        value === null
          ? 'FALSE'
          : `(t.${qi(key)} ${direction === 'ASC' ? '>' : '<'} ${params.add(value)} OR t.${qi(key)} IS NULL)`;
      return `(${[...prefix, after].join(' AND ')})`;
    });
    where.push(`(${alternatives.join(' OR ')})`);
  }
  const cursorProjection = keys.map((key) => `t.${qi(key)}::text`);
  const selection = [projection(table, names), ...cursorProjection].filter(Boolean).join(',');
  const result = await context.read(
    `SELECT ${selection} FROM ${qualified(table.schema, table.name)} t ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ${keys.length ? `ORDER BY ${keys.map((key) => `t.${qi(key)} ${direction} NULLS LAST`).join(',')}` : ''} LIMIT ${limit + 1}`,
    params.values,
    limit + 1,
  );
  const loaded = result.rows.slice(0, limit);
  const last = loaded.at(-1);
  const offset = names.length * 2 + table.primaryKey.length + 1;
  return {
    table,
    rows: loaded.map((row) => rowOf(table, names, row)),
    nextCursor:
      result.rows.length > limit && last && table.primaryKey.length
        ? Object.fromEntries(keys.map((key, index) => [key, last[offset + index] ?? null]))
        : null,
    estimatedRows: table.estimatedRows,
    exactCount: count,
    readOnly: !table.primaryKey.length,
  };
}

export function editableValues(
  table: EditorTable,
  values: EditorValues,
  inserting: boolean,
): [string, string | null | { default: true }][] {
  return Object.entries(values).map(([name, value]) => {
    const field = column(table, name);
    if (
      !(inserting ? (field.insertable ?? field.editable) : field.editable) &&
      !(inserting && field.identity && typeof value === 'object' && value?.default)
    )
      throw AgentError.badRequest('Column is read-only');
    if (
      value !== null &&
      typeof value !== 'string' &&
      !(typeof value === 'object' && value.default === true)
    )
      throw AgentError.badRequest('Cell values must be text, NULL or DEFAULT');
    if (typeof value === 'string' && Buffer.byteLength(value) > TABLE_EDITOR.maxCellBytes)
      throw AgentError.badRequest('Cell exceeds 64 KiB');
    return [name, value];
  });
}

export async function apply(
  context: ManagedQueryContext,
  input: EditorApplyInput,
): Promise<EditorApplyResult> {
  const table = await requireTable(context, input.schema, input.table);
  if (!table.primaryKey.length)
    throw AgentError.badRequest('Add a primary key before editing rows');
  if (!input.operations.length || input.operations.length > TABLE_EDITOR.maxOperations)
    throw AgentError.badRequest('Apply requires 1–5000 changes');
  await context.client.query(
    `LOCK TABLE ${qualified(table.schema, table.name)} IN ROW EXCLUSIVE MODE`,
  );
  const results: EditorApplyResult['results'] = [];
  const sqlPreview: string[] = [];
  const names = table.columns.map((item) => item.name);
  for (let index = 0; index < input.operations.length; index++) {
    context.check();
    const operation = input.operations[index]!;
    try {
      const params = new Parameters();
      const entries = editableValues(table, operation.values ?? {}, operation.kind === 'insert');
      const valueSQL = (value: string | null | { default: true }) =>
        typeof value === 'object' && value?.default ? 'DEFAULT' : params.add(value);
      let sql: string;
      if (operation.kind === 'insert') {
        const inserted = entries.filter(
          ([, value]) => !(typeof value === 'object' && value?.default),
        );
        sql = `INSERT INTO ${qualified(table.schema, table.name)} AS t ${inserted.length ? `(${inserted.map(([name]) => qi(name)).join(',')}) VALUES (${inserted.map(([, value]) => valueSQL(value)).join(',')})` : 'DEFAULT VALUES'}`;
      } else {
        if (
          !operation.key ||
          table.primaryKey.some((key) => typeof operation.key?.[key] !== 'string') ||
          Object.keys(operation.key).length !== table.primaryKey.length
        )
          throw AgentError.badRequest('A complete original primary key is required');
        const predicate = table.primaryKey.map(
          (key) => `t.${qi(key)}=${params.add(operation.key![key])}`,
        );
        if (!operation.overwrite) {
          if (!operation.version || !/^[a-f0-9]{64}$/.test(operation.version))
            throw AgentError.badRequest('Original row version is required');
          predicate.push(`${version('t')}=${params.add(operation.version)}`);
        }
        if (operation.kind === 'delete')
          sql = `DELETE FROM ${qualified(table.schema, table.name)} AS t WHERE ${predicate.join(' AND ')}`;
        else if (operation.kind === 'update' && entries.length)
          sql = `UPDATE ${qualified(table.schema, table.name)} AS t SET ${entries.map(([name, value]) => `${qi(name)}=${valueSQL(value)}`).join(',')} WHERE ${predicate.join(' AND ')}`;
        else throw AgentError.badRequest('Invalid or empty row operation');
      }
      sqlPreview.push(sql);
      const response = await context.read(
        `${sql} RETURNING ${projection(table, names)}`,
        params.values,
        1,
      );
      if (response.rowCount !== 1) {
        const error = AgentError.conflict(
          'Row changed or is no longer accessible; reload or explicitly overwrite',
        );
        Object.assign(error, { operationIndex: index });
        throw error;
      }
      results.push({ index, kind: operation.kind, row: rowOf(table, names, response.rows[0]!) });
    } catch (error) {
      if (error instanceof AgentError)
        throw new AgentError(error.status, error.code, `Change ${index + 1}: ${error.message}`);
      const code = (error as { code?: string }).code;
      const safe = AgentError.badRequest(
        `Change ${index + 1} failed (${code && /^[A-Z0-9]{5}$/.test(code) ? code : 'database_error'}); all changes rolled back`,
      );
      Object.assign(safe, { operationIndex: index });
      throw safe;
    }
  }
  return { ok: true, count: results.length, results, sqlPreview };
}
