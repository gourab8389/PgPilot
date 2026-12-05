import { StringDecoder } from 'node:string_decoder';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { from as copyFrom } from 'pg-copy-streams';
import { TABLE_EDITOR, type EditorImportOptions, type EditorImportResult } from '@pg-pilot/types';
import { AgentError } from '../common/agent-error';
import type { ManagedQueryContext } from '../query/query-runner';
import { column, qi, qualified, requireTable } from './catalog';
import { jsonLineRecord } from './json-record';

/** Incremental RFC-4180 parser. A field, rather than the file, is the largest buffered unit. */
type CsvRecord = string[] & { quotedFields?: boolean[] };
async function* csvBatches(source: AsyncIterable<Uint8Array>): AsyncGenerator<CsvRecord[]> {
  const decoder = new StringDecoder('utf8');
  let field = '',
    record: string[] = [],
    quoted = false,
    afterQuote = false,
    skipLF = false,
    started = false;
  let wasQuoted = false,
    quotedFields: boolean[] = [];
  let fieldBytes = 0;
  function append(value: string) {
    fieldBytes += Buffer.byteLength(value);
    if (fieldBytes > TABLE_EDITOR.maxCellBytes)
      throw AgentError.badRequest('CSV cell exceeds 64 KiB');
    field += value;
  }
  function* parse(text: string): Generator<CsvRecord> {
    let offset = 0;
    const special = /[",\r\n]/g;
    while (offset < text.length) {
      if (skipLF) {
        skipLF = false;
        if (text[offset] === '\n') {
          offset++;
          continue;
        }
      }
      started = true;
      if (quoted) {
        const quote = text.indexOf('"', offset);
        if (quote < 0) {
          append(text.slice(offset));
          return;
        }
        append(text.slice(offset, quote));
        offset = quote + 1;
        quoted = false;
        afterQuote = true;
        continue;
      }
      special.lastIndex = offset;
      const match = special.exec(text),
        end = match?.index ?? text.length;
      if (end > offset) {
        if (afterQuote) throw AgentError.badRequest('Unexpected character after closing CSV quote');
        append(text.slice(offset, end));
        offset = end;
      }
      if (!match) return;
      const character = text[offset++]!;
      if (afterQuote && character === '"') {
        append('"');
        quoted = true;
        afterQuote = false;
        continue;
      }
      if (character === ',') {
        record.push(field);
        quotedFields.push(wasQuoted);
        wasQuoted = false;
        field = '';
        fieldBytes = 0;
        afterQuote = false;
        if (record.length >= TABLE_EDITOR.maxColumns)
          throw AgentError.badRequest('Too many CSV columns');
        continue;
      }
      if (character === '\r' || character === '\n') {
        record.push(field);
        quotedFields.push(wasQuoted);
        wasQuoted = false;
        yield Object.assign(record, { quotedFields });
        quotedFields = [];
        record = [];
        field = '';
        fieldBytes = 0;
        afterQuote = false;
        started = false;
        skipLF = character === '\r';
        continue;
      }
      if (character === '"') {
        if (field.length) throw AgentError.badRequest('Quote inside an unquoted CSV field');
        quoted = true;
        wasQuoted = true;
      }
    }
  }
  for await (const chunk of source) {
    const buffer = Buffer.from(chunk);
    for (let offset = 0; offset < buffer.length; offset += 65536) {
      const batch = [...parse(decoder.write(buffer.subarray(offset, offset + 65536)))];
      if (batch.length) yield batch;
    }
  }
  const tail = [...parse(decoder.end())];
  if (tail.length) yield tail;
  if (quoted) throw AgentError.badRequest('Unterminated quoted CSV field');
  if (started || record.length || field.length) {
    record.push(field);
    quotedFields.push(wasQuoted);
    yield [Object.assign(record, { quotedFields })];
  }
}
export async function* csvRecords(source: AsyncIterable<Uint8Array>): AsyncGenerator<CsvRecord> {
  for await (const batch of csvBatches(source)) yield* batch;
}
async function* jsonBatches(
  source: AsyncIterable<Uint8Array>,
): AsyncGenerator<Record<string, unknown>[]> {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  const parse = (line: string): Record<string, unknown> => {
    if (Buffer.byteLength(line) > TABLE_EDITOR.maxRequestBytes)
      throw AgentError.badRequest('JSON Lines record is too large');
    return jsonLineRecord(line);
  };
  for await (const chunk of source) {
    pending += decoder.write(Buffer.from(chunk));
    const batch: Record<string, unknown>[] = [];
    let index: number;
    while ((index = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, index);
      pending = pending.slice(index + 1);
      if (line.trim()) batch.push(parse(line));
    }
    if (Buffer.byteLength(pending) > TABLE_EDITOR.maxRequestBytes)
      throw AgentError.badRequest('JSON Lines record is too large');
    if (batch.length) yield batch;
  }
  pending += decoder.end();
  if (pending.trim()) yield [parse(pending)];
}
function copyText(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('\t', '\\t')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r');
}

export async function importRows(
  context: ManagedQueryContext,
  options: EditorImportOptions,
  source: AsyncIterable<Uint8Array>,
  dryRun: boolean,
): Promise<EditorImportResult> {
  if (
    !Number.isSafeInteger(options.bytes) ||
    options.bytes < 1 ||
    options.bytes > TABLE_EDITOR.maxImportBytes
  )
    throw AgentError.badRequest('Import must be 1 byte–128 MiB');
  const table = await requireTable(context, options.schema, options.table);
  if (!table.primaryKey.length) throw AgentError.badRequest('Add a primary key before importing');
  const mapping = Object.entries(options.mapping);
  if (
    !mapping.length ||
    mapping.length > TABLE_EDITOR.maxColumns ||
    new Set(mapping.map(([, target]) => target)).size !== mapping.length
  )
    throw AgentError.badRequest('Provide a unique target for each mapped column');
  for (const [, name] of mapping) {
    const field = column(table, name);
    if (!(field.insertable ?? field.editable))
      throw AgentError.badRequest('Import mapping contains a read-only column');
  }
  if (!['insert', 'skip', 'upsert'].includes(options.conflict))
    throw AgentError.badRequest('Invalid conflict mode');
  if (
    options.conflict === 'upsert' &&
    table.primaryKey.some((key) => !mapping.some(([, name]) => name === key))
  )
    throw AgentError.badRequest('Upsert requires mapping every primary-key column');
  await context.client.query('SAVEPOINT table_import');
  await context.client.query(
    'CREATE TEMP TABLE spernix_editor_import (row_number bigint NOT NULL,data jsonb NOT NULL) ON COMMIT DROP',
  );
  let rows = 0,
    bytes = 0;
  const result: EditorImportResult = {
    valid: true,
    rows: 0,
    applied: 0,
    errors: [],
    errorCount: 0,
    bytes: 0,
  };
  async function* bounded() {
    for await (const chunk of source) {
      context.check();
      bytes += chunk.byteLength;
      if (bytes > options.bytes || bytes > TABLE_EDITOR.maxImportBytes)
        throw AgentError.badRequest('Import exceeds declared size');
      yield chunk;
    }
    if (bytes !== options.bytes)
      throw AgentError.badRequest('Import size does not match declaration');
  }
  async function* records(): AsyncGenerator<Record<string, unknown>[]> {
    if (options.format === 'jsonl') {
      yield* jsonBatches(bounded());
      return;
    }
    if (options.format !== 'csv') throw AgentError.badRequest('Unsupported import format');
    let headers: string[] | null = null;
    for await (const batch of csvBatches(bounded())) {
      const result: Record<string, unknown>[] = [];
      for (const values of batch) {
        if (!headers) {
          headers = values.map((v, i) => (i === 0 ? v.replace(/^\uFEFF/, '') : v));
          if (
            new Set(headers).size !== headers.length ||
            mapping.some(([key]) => !headers!.includes(key))
          )
            throw AgentError.badRequest('CSV headers are duplicate or missing mapped columns');
          continue;
        }
        if (values.length !== headers.length)
          throw AgentError.badRequest('CSV record has an unexpected field count');
        result.push(
          Object.fromEntries(
            headers.map((name, index) => [
              name,
              values[index] === options.nullMarker && !values.quotedFields?.[index]
                ? null
                : values[index],
            ]),
          ),
        );
      }
      if (result.length) yield result;
    }
  }
  async function* copyRows() {
    let pending = '';
    for await (const batch of records()) {
      for (const record of batch) {
        context.check();
        if (++rows > TABLE_EDITOR.maxImportRows)
          throw AgentError.badRequest('Import exceeds one million rows');
        const data = Object.create(null) as Record<string, string | null>;
        for (const [key, target] of mapping) {
          const raw = record[key];
          if (raw === undefined) continue;
          // JSONL parsing preserves numeric and nested JSON tokens as their exact source text.
          if (raw !== null && typeof raw !== 'string' && typeof raw !== 'boolean')
            throw AgentError.badRequest(
              'JSON Lines cells must be strings, booleans or NULL; encode numeric and JSON cells as strings',
            );
          const value = raw === null ? null : String(raw);
          if (value !== null && Buffer.byteLength(value) > TABLE_EDITOR.maxCellBytes)
            throw AgentError.badRequest('Import cell exceeds 64 KiB');
          data[target] = options.emptyAsNull && value === '' ? null : value;
        }
        pending += `${rows}\t${copyText(JSON.stringify(data))}\n`;
        if (pending.length >= 65536) {
          yield pending;
          pending = '';
        }
      }
    }
    if (pending) yield pending;
  }
  try {
    await pipeline(
      Readable.from(copyRows()),
      context.client.query(copyFrom('COPY spernix_editor_import (row_number,data) FROM STDIN')),
    );
    result.rows = rows;
    result.bytes = bytes;
    const validationFields = table.columns.filter(
      (field) =>
        mapping.some(([, name]) => name === field.name) ||
        (!field.nullable && field.default === null && !field.generated && !field.identity),
    );
    const checks = validationFields.map((field, index) => {
      return `SELECT row_number,$${index * 2 + 1}::text AS column_name FROM spernix_editor_import WHERE ((data ? $${index * 2 + 1}) AND ((data->>$${index * 2 + 1} IS NOT NULL AND NOT pg_input_is_valid(data->>$${index * 2 + 1},$${index * 2 + 2}))${!field.nullable ? ` OR data->>$${index * 2 + 1} IS NULL` : ''}))${!field.nullable && field.default === null && !field.generated && !field.identity ? ` OR NOT (data ? $${index * 2 + 1})` : ''}`;
    });
    const params = validationFields.flatMap((field) => [field.name, field.type]);
    const invalid = await context.read(
      `SELECT row_number::text,column_name,count(*) OVER()::text FROM (${checks.join(' UNION ALL ')}) invalid ORDER BY row_number,column_name LIMIT ${TABLE_EDITOR.maxErrors}`,
      params,
      TABLE_EDITOR.maxErrors,
    );
    if (invalid.rows.length) {
      result.valid = false;
      result.errorCount = Number(invalid.rows[0]![2]);
      result.errors = invalid.rows.map((row) => ({
        row: Number(row[0]),
        column: row[1]!,
        code: 'invalid_value',
        message: 'Value does not match the column type or nullability',
      }));
    } else {
      const fields = table.columns.filter(
        (field) =>
          !field.generated &&
          field.kind !== 'unsupported' &&
          (!field.identity ||
            (field.insertable && mapping.some(([, name]) => name === field.name))),
      );
      const mergeParams: string[] = [];
      const expressions = fields.map((field) => {
        const placeholder = `$${mergeParams.push(field.name)}`;
        // Defaults are trusted catalog expressions, never user-provided SQL.
        const fallback = field.identity
          ? `nextval(pg_get_serial_sequence($${mergeParams.push(qualified(table.schema, table.name))},${placeholder})::regclass)`
          : (field.default ?? 'NULL');
        return `CASE WHEN data ? ${placeholder} THEN (data->>${placeholder})::${field.type} ELSE ${fallback} END`;
      });
      let conflict = '';
      if (options.conflict === 'skip') conflict = ' ON CONFLICT DO NOTHING';
      if (options.conflict === 'upsert') {
        const mutable = mapping
          .map(([, name]) => name)
          .filter((name) => !table.primaryKey.includes(name));
        conflict = ` ON CONFLICT (${table.primaryKey.map(qi).join(',')}) ${mutable.length ? `DO UPDATE SET ${mutable.map((name) => `${qi(name)}=EXCLUDED.${qi(name)}`).join(',')}` : 'DO NOTHING'}`;
      }
      // INSERT SELECT needs a WHERE clause to disambiguate ON CONFLICT from JOIN ON.
      const response = await context.client.query(
        `INSERT INTO ${qualified(table.schema, table.name)} (${fields.map((field) => qi(field.name)).join(',')}) SELECT ${expressions.join(',')} FROM spernix_editor_import WHERE true ORDER BY row_number${conflict}`,
        mergeParams,
      );
      result.applied = dryRun ? 0 : (response.rowCount ?? 0);
    }
    if (dryRun || !result.valid) await context.client.query('ROLLBACK TO SAVEPOINT table_import');
    await context.client.query('RELEASE SAVEPOINT table_import');
    return result;
  } catch (error) {
    await context.client.query('ROLLBACK TO SAVEPOINT table_import').catch(() => undefined);
    if (error instanceof AgentError) throw error;
    const code = (error as { code?: string }).code;
    if (code && /^[A-Z0-9]{5}$/.test(code))
      return {
        ...result,
        valid: false,
        rows,
        bytes,
        applied: 0,
        errorCount: 1,
        errors: [
          { row: 0, code, message: 'Import failed a database constraint; all rows rolled back' },
        ],
      };
    throw AgentError.badRequest('Import stream is invalid or incomplete; all rows rolled back');
  }
}
