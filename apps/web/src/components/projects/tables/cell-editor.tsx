'use client';
import { TABLE_EDITOR } from '@pg-pilot/types';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { EditorColumn, EditorTable, EditorValue } from '@pg-pilot/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { tableApi } from '@/lib/tables/api';
import { isDefault, selectClass, validateCell } from './model';

export function CellEditor({
  org,
  project,
  table,
  column,
  value,
  readOnly,
  onSave,
  onClose,
}: {
  org: string;
  project: string;
  table: EditorTable;
  column: EditorColumn;
  value: EditorValue | undefined;
  readOnly: boolean;
  onSave: (value: EditorValue) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(
    value === null || isDefault(value) || value === undefined
      ? column.kind === 'boolean'
        ? 'false'
        : ''
      : String(value),
  );
  const [error, setError] = useState<string | null>(null),
    [search, setSearch] = useState('');
  const foreign = table.foreignKeys.find(
    (key) => key.columns.length === 1 && key.columns[0] === column.name,
  );
  const lookup = useQuery({
    queryKey: ['table-fk', org, project, foreign?.name, search],
    queryFn: () =>
      tableApi.lookup(org, project, {
        schema: foreign!.schema,
        table: foreign!.table,
        column: foreign!.references[0]!,
        search,
      }),
    enabled: !!foreign && !readOnly,
  });
  const save = (next: EditorValue) => {
    const issue = validateCell(column, next);
    if (issue) {
      setError(issue);
      return;
    }
    onSave(next);
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {readOnly ? 'View' : 'Edit'} {column.name}
          </DialogTitle>
          <DialogDescription>
            Limit: {TABLE_EDITOR.maxCellBytes / 1024} KiB per cell. {column.type} ·{' '}
            {column.nullable ? 'nullable' : 'required'}
            {column.generated ? ' · generated' : ''}
            {column.identity ? ' · identity' : ''}. Current value:{' '}
            {value === null
              ? 'SQL NULL'
              : isDefault(value) || value === undefined
                ? 'database default'
                : 'stored text'}
            .
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save(text);
          }}
          className="space-y-4"
        >
          <label className="grid gap-2 text-sm" htmlFor="table-cell-value">
            Value
          </label>
          {column.kind === 'boolean' ? (
            <div className="flex items-center gap-3">
              <input
                id="table-cell-value"
                type="checkbox"
                role="switch"
                checked={text === 'true'}
                disabled={readOnly}
                onChange={(event) => setText(event.target.checked ? 'true' : 'false')}
              />
              <span className="font-mono text-sm">{text}</span>
            </div>
          ) : column.kind === 'enum' ? (
            <select
              id="table-cell-value"
              className={`${selectClass} w-full`}
              value={text}
              disabled={readOnly}
              onChange={(event) => setText(event.target.value)}
            >
              <option value="">Choose a value</option>
              {column.enumValues.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          ) : ['json', 'array', 'text', 'unsupported', 'bytea'].includes(column.kind) ? (
            <textarea
              id="table-cell-value"
              className={`${selectClass} min-h-44 w-full font-mono`}
              value={text}
              readOnly={readOnly}
              onChange={(event) => setText(event.target.value)}
              autoFocus
              spellCheck={false}
            />
          ) : (
            <Input
              id="table-cell-value"
              value={text}
              type={column.kind === 'date' ? 'date' : 'text'}
              inputMode={['integer', 'numeric'].includes(column.kind) ? 'decimal' : undefined}
              readOnly={readOnly}
              onChange={(event) => setText(event.target.value)}
              autoFocus
            />
          )}
          <p className="text-muted-foreground text-xs">
            {column.kind === 'array'
              ? 'Use PostgreSQL array text such as {one,two}.'
              : column.kind === 'timestamp'
                ? 'Include the timezone offset when editing timestamptz.'
                : column.kind === 'json'
                  ? 'JSON source text is preserved without converting large numbers.'
                  : column.kind === 'bytea'
                    ? 'Hexadecimal PostgreSQL format, for example \\x00ff.'
                    : 'Empty text and SQL NULL are separate values.'}
          </p>
          {column.kind === 'uuid' && !readOnly && (
            <Button type="button" variant="outline" onClick={() => setText(crypto.randomUUID())}>
              Generate UUID
            </Button>
          )}
          {foreign && !readOnly && (
            <fieldset className="grid gap-2 rounded-md border p-3">
              <legend className="px-1 text-sm">Find related {foreign.table}</legend>
              <Input
                aria-label="Search referenced rows"
                placeholder="Search key or label"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <div className="max-h-32 overflow-auto">
                {lookup.isPending ? (
                  <p className="text-sm">Loading references…</p>
                ) : lookup.isError ? (
                  <p role="alert" className="text-sm">
                    Could not load referenced rows.
                  </p>
                ) : (
                  lookup.data?.options.map((option, index) => (
                    <button
                      type="button"
                      className="hover:bg-accent block w-full rounded px-2 py-1 text-left text-sm"
                      key={`${option.value}-${index}`}
                      onClick={() => setText(option.value ?? '')}
                    >
                      {option.label ?? option.value}{' '}
                      <span className="text-muted-foreground">{option.value}</span>
                    </button>
                  ))
                )}
              </div>
            </fieldset>
          )}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {readOnly ? 'Close' : 'Cancel'}
            </Button>
            {!readOnly && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!column.nullable}
                  onClick={() => save(null)}
                >
                  Set NULL
                </Button>
                <Button type="button" variant="outline" onClick={() => save({ default: true })}>
                  Use default
                </Button>
                <Button type="submit">Stage value</Button>
              </>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
