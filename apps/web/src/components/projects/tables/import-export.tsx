'use client';
import { TABLE_EDITOR } from '@pg-pilot/types';
import { useState } from 'react';
import type { EditorExportInput, EditorImportResult, EditorTable } from '@pg-pilot/types';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { describeError } from '@/lib/api/describe-error';
import { download, tableApi } from '@/lib/tables/api';
import { selectClass } from './model';

function csvHeader(text: string): string[] {
  const fields: string[] = [];
  let field = '',
    quoted = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!;
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        field += '"';
        index++;
      } else quoted = !quoted;
    } else if (!quoted && (character === ',' || character === '\n' || character === '\r')) {
      fields.push(field);
      field = '';
      if (character !== ',')
        return fields.map((value, index) => (index === 0 ? value.replace(/^\uFEFF/, '') : value));
    } else field += character;
  }
  if (quoted) throw new Error('Header is incomplete; use a CSV header shorter than 64 KiB');
  fields.push(field);
  return fields;
}
export function ImportDialog({
  org,
  project,
  table,
  onClose,
  onImported,
}: {
  org: string;
  project: string;
  table: EditorTable;
  onClose: () => void;
  onImported: () => void;
}) {
  const [file, setFile] = useState<File | null>(null),
    [format, setFormat] = useState<'csv' | 'jsonl'>('csv'),
    [headers, setHeaders] = useState<string[]>([]),
    [mapping, setMapping] = useState<Record<string, string>>({}),
    [conflict, setConflict] = useState<'insert' | 'skip' | 'upsert'>('insert'),
    [emptyAsNull, setEmptyAsNull] = useState(false),
    [nullMarker, setNullMarker] = useState('\\N'),
    [result, setResult] = useState<EditorImportResult | null>(null),
    [validated, setValidated] = useState(false),
    [busy, setBusy] = useState(false),
    [queryId, setQueryId] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null);
  const missingUpsertKey =
    conflict === 'upsert' && table.primaryKey.some((key) => !Object.values(mapping).includes(key));
  const choose = async (selected: File | undefined) => {
    setFile(null);
    setHeaders([]);
    setResult(null);
    setValidated(false);
    setError(null);
    if (!selected) return;
    try {
      if (selected.size > TABLE_EDITOR.maxImportBytes || !selected.size)
        throw new Error(
          `Choose a nonempty file up to ${TABLE_EDITOR.maxImportBytes / 1024 ** 2} MiB`,
        );
      const nextFormat = selected.name.toLowerCase().endsWith('.jsonl') ? 'jsonl' : 'csv';
      const text = await selected.slice(0, TABLE_EDITOR.maxCellBytes).text();
      const nextHeaders =
        nextFormat === 'csv'
          ? csvHeader(text)
          : Object.keys(JSON.parse(text.split(/\r?\n/)[0]!) as object);
      if (
        !nextHeaders.length ||
        nextHeaders.length > TABLE_EDITOR.maxColumns ||
        new Set(nextHeaders).size !== nextHeaders.length
      )
        throw new Error('File headers must be unique, with at most 200 columns');
      setFormat(nextFormat);
      setHeaders(nextHeaders);
      setMapping(
        Object.fromEntries(
          nextHeaders
            .filter((name) =>
              table.columns.some(
                (column) => column.name === name && (column.insertable ?? column.editable),
              ),
            )
            .map((name) => [name, name]),
        ),
      );
      setFile(selected);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Could not read file headers');
    }
  };
  const run = async (dryRun: boolean) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    const id = crypto.randomUUID();
    setQueryId(id);
    try {
      const response = await tableApi.import(
        org,
        project,
        {
          queryId: id,
          schema: table.schema,
          table: table.name,
          format,
          mapping,
          conflict,
          emptyAsNull,
          nullMarker,
          bytes: file.size,
        },
        file,
        dryRun,
      );
      setResult(response);
      setValidated(dryRun && response.valid);
      if (!dryRun && response.valid) {
        toast.success(`Imported ${response.applied.toLocaleString()} rows`);
        onImported();
      }
    } catch (issue) {
      setValidated(false);
      setError(describeError(issue));
    } finally {
      setBusy(false);
      setQueryId(null);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import rows into {table.name}</DialogTitle>
          <DialogDescription>
            Upload → map columns → validate → import. Up to{' '}
            {TABLE_EDITOR.maxImportBytes / 1024 ** 2} MiB /{' '}
            {TABLE_EDITOR.maxImportRows.toLocaleString()} rows. Every run validates again and
            commits atomically.
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-2 text-sm">
          CSV or JSON Lines file
          <Input
            aria-label="Import file"
            type="file"
            accept=".csv,.jsonl,text/csv,application/x-ndjson"
            disabled={busy}
            onChange={(event) => void choose(event.target.files?.[0])}
          />
        </label>
        {file && (
          <>
            <p className="text-muted-foreground text-sm">
              {file.name} · {(file.size / 1024 ** 2).toFixed(2)} MiB · {format.toUpperCase()}
            </p>
            <fieldset className="grid gap-2 rounded border p-3" disabled={busy}>
              <legend className="px-1 text-sm">Map file columns</legend>
              {headers.map((header) => (
                <label key={header} className="grid grid-cols-2 items-center gap-2 text-sm">
                  <span className="truncate" title={header}>
                    {header}
                  </span>
                  <select
                    aria-label={`Map ${header}`}
                    className={selectClass}
                    value={mapping[header] ?? ''}
                    onChange={(event) => {
                      const next = { ...mapping };
                      if (event.target.value) next[header] = event.target.value;
                      else delete next[header];
                      setMapping(next);
                      setValidated(false);
                      setResult(null);
                    }}
                  >
                    <option value="">Skip this column</option>
                    {table.columns
                      .filter((column) => column.insertable ?? column.editable)
                      .map((column) => (
                        <option key={column.name} value={column.name}>
                          {column.name} ({column.type})
                        </option>
                      ))}
                  </select>
                </label>
              ))}
            </fieldset>
            <label className="grid gap-2 text-sm">
              On primary-key conflict
              <select
                aria-label="Import conflict strategy"
                className={selectClass}
                value={conflict}
                disabled={busy}
                onChange={(event) => {
                  setConflict(event.target.value as typeof conflict);
                  setValidated(false);
                }}
              >
                <option value="insert">Insert only (fail on conflict)</option>
                <option value="skip">Skip conflicting rows</option>
                <option value="upsert">Update conflicting rows (upsert)</option>
              </select>
            </label>
            {format === 'csv' && (
              <>
                <label className="grid gap-2 text-sm">
                  Unquoted NULL marker
                  <Input
                    aria-label="NULL marker"
                    value={nullMarker}
                    disabled={busy}
                    onChange={(event) => {
                      setNullMarker(event.target.value);
                      setValidated(false);
                    }}
                  />
                </label>
                <label className="flex gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={emptyAsNull}
                    disabled={busy}
                    onChange={(event) => {
                      setEmptyAsNull(event.target.checked);
                      setValidated(false);
                    }}
                  />
                  Treat empty fields as SQL NULL
                </label>
              </>
            )}
            <p className="text-muted-foreground text-xs">
              Omitted fields use defaults. Empty text remains empty unless selected above. Large
              numeric values and JSON cells preserve source text.
            </p>
            {missingUpsertKey && (
              <p role="status" className="text-sm">
                Map every primary-key column before upserting. ALWAYS identity keys remain read-only
                for imports.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={busy || !Object.keys(mapping).length || missingUpsertKey}
                onClick={() => void run(true)}
              >
                Validate import
              </Button>
              <Button disabled={busy || !validated} onClick={() => void run(false)}>
                Import validated file
              </Button>
              {busy && queryId && (
                <Button
                  variant="outline"
                  onClick={() =>
                    void tableApi
                      .cancel(org, project, queryId)
                      .catch((issue) => setError(describeError(issue)))
                  }
                >
                  Cancel import
                </Button>
              )}
            </div>
          </>
        )}
        <div aria-live="polite" className="text-sm">
          {busy ? (
            'Processing file…'
          ) : result ? (
            <p>
              {result.valid
                ? result.applied
                  ? `Imported ${result.applied.toLocaleString()} rows.`
                  : `Validation passed for ${result.rows.toLocaleString()} rows.`
                : `Validation failed: ${result.errorCount.toLocaleString()} errors; no rows imported.`}
            </p>
          ) : null}
        </div>
        {result?.errors.length ? (
          <div className="max-h-48 overflow-auto rounded border">
            <table className="w-full text-left text-xs">
              <thead>
                <tr>
                  <th className="p-2">Row</th>
                  <th>Column</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {result.errors.map((issue, index) => (
                  <tr key={index}>
                    <td className="p-2">{issue.row || 'Batch'}</td>
                    <td>{issue.column ?? '—'}</td>
                    <td>
                      {issue.message} ({issue.code})
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-muted-foreground p-2 text-xs">
              Showing the first {result.errors.length} errors.
            </p>
          </div>
        ) : null}
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ExportDialog({
  org,
  project,
  input,
  onClose,
}: {
  org: string;
  project: string;
  input: Omit<EditorExportInput, 'format'>;
  onClose: () => void;
}) {
  const [format, setFormat] = useState<'csv' | 'jsonl'>('csv'),
    [whole, setWhole] = useState(false),
    [busy, setBusy] = useState(false),
    [queryId, setQueryId] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    const id = crypto.randomUUID();
    setQueryId(id);
    try {
      await download(
        await tableApi.export(org, project, { ...input, queryId: id, format, wholeTable: whole }),
        `${input.table}.${format}`,
      );
      toast.success('Export downloaded');
      onClose();
    } catch (issue) {
      setError(describeError(issue));
    } finally {
      setBusy(false);
      setQueryId(null);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Export {input.table}</DialogTitle>
          <DialogDescription>
            Downloads stored data with the selected columns. Staged changes are excluded. Limit:{' '}
            {TABLE_EDITOR.maxExportBytes / 1024 ** 2} MiB /{' '}
            {TABLE_EDITOR.maxExportRows.toLocaleString()} rows.
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-2 text-sm">
          Format
          <select
            aria-label="Export format"
            className={selectClass}
            value={format}
            onChange={(event) => setFormat(event.target.value as typeof format)}
          >
            <option value="csv">CSV (NULL is unquoted \\N)</option>
            <option value="jsonl">JSON Lines (values encoded as text)</option>
          </select>
        </label>
        <label className="flex gap-2 text-sm">
          <input
            type="checkbox"
            checked={whole}
            onChange={(event) => setWhole(event.target.checked)}
          />
          Export the whole table (ignore filters)
        </label>
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Close
          </Button>
          {busy && queryId ? (
            <Button
              variant="outline"
              onClick={() =>
                void tableApi
                  .cancel(org, project, queryId)
                  .catch((issue) => setError(describeError(issue)))
              }
            >
              Cancel export
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => void run()}>
              Download export
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
