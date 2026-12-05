import { TABLE_EDITOR, type EditorExportInput } from '@pg-pilot/types';
import { AgentError } from '../common/agent-error';
import type { ManagedQueryContext } from '../query/query-runner';
import { column, qi, qualified, requireTable } from './catalog';
import { filtersSQL, Parameters } from './rows';

const csv = (value: string | null) => (value === null ? '\\N' : `"${value.replaceAll('"', '""')}"`);
export async function exportRows(
  context: ManagedQueryContext,
  input: EditorExportInput,
  write: (chunk: string) => Promise<void>,
): Promise<number> {
  const table = await requireTable(context, input.schema, input.table);
  const names = input.columns ?? table.columns.map((field) => field.name);
  if (!names.length || names.length > TABLE_EDITOR.maxColumns)
    throw AgentError.badRequest('Select 1–200 columns');
  const params = new Parameters();
  const filters = filtersSQL(table, input.wholeTable ? [] : (input.filters ?? []), params);
  const sort = input.sort ? column(table, input.sort.column).name : undefined;
  const keys = [...new Set([...(sort ? [sort] : []), ...table.primaryKey])];
  const direction = input.sort?.direction === 'desc' ? 'DESC' : 'ASC';
  const cells = names.map((name) => `t.${qi(column(table, name).name)}::text`);
  const select = [
    ...cells.map(
      (value) =>
        `CASE WHEN octet_length(${value})<=${TABLE_EDITOR.maxCellBytes} THEN ${value} ELSE NULL END`,
    ),
    `COALESCE((${cells.map((value) => `octet_length(${value})>${TABLE_EDITOR.maxCellBytes}`).join(' OR ')}),false)::text`,
  ].join(',');
  // Keep a wide export bounded too; one very wide row is the minimum fetch unit.
  const batchRows = Math.max(
    1,
    Math.min(32, Math.floor((4 * 1024 ** 2) / (names.length * TABLE_EDITOR.maxCellBytes))),
  );
  await context.client.query(
    `DECLARE spernix_editor_export NO SCROLL CURSOR FOR SELECT ${select} FROM ${qualified(table.schema, table.name)} t ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''} ${keys.length ? `ORDER BY ${keys.map((name) => `t.${qi(name)} ${direction} NULLS LAST`).join(',')}` : ''}`,
    params.values,
  );
  let rows = 0,
    bytes = 0;
  const send = async (chunk: string) => {
    context.check();
    bytes += Buffer.byteLength(chunk);
    if (bytes > TABLE_EDITOR.maxExportBytes) throw AgentError.badRequest('Export exceeds 256 MiB');
    await write(chunk);
  };
  if (input.format === 'csv') await send(`${names.map(csv).join(',')}\r\n`);
  try {
    for (;;) {
      context.check();
      const result = await context.client.query<(string | null)[]>({
        text: `FETCH FORWARD ${batchRows} FROM spernix_editor_export`,
        rowMode: 'array',
      });
      if (!result.rows.length) break;
      for (const record of result.rows) {
        if (record[names.length] === 'true')
          throw AgentError.badRequest('Export contains a cell larger than 64 KiB');
        const values = record.slice(0, names.length);
        if (++rows > TABLE_EDITOR.maxExportRows)
          throw AgentError.badRequest('Export exceeds one million rows');
        if (
          values.some(
            (value) => value !== null && Buffer.byteLength(value) > TABLE_EDITOR.maxCellBytes,
          )
        )
          throw AgentError.badRequest('Export contains a cell larger than 64 KiB');
        await send(
          input.format === 'csv'
            ? `${values.map(csv).join(',')}\r\n`
            : `${JSON.stringify(Object.fromEntries(names.map((name, index) => [name, values[index] ?? null])))}\n`,
        );
      }
    }
  } finally {
    await context.client.query('CLOSE spernix_editor_export').catch(() => undefined);
  }
  return rows;
}
