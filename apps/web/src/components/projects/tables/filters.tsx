'use client';
import { useState } from 'react';
import type { EditorFilter, EditorPageInput, EditorTable } from '@pg-pilot/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { selectClass } from './model';
const operators: EditorFilter['operator'][] = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'like',
  'ilike',
  'in',
  'is null',
  'is not null',
];
export function FilterEditor({
  table,
  filters,
  sort,
  onApply,
}: {
  table: EditorTable;
  filters: EditorFilter[];
  sort: EditorPageInput['sort'];
  onApply: (filters: EditorFilter[], sort: EditorPageInput['sort']) => void;
}) {
  const [draft, setDraft] = useState(filters),
    [column, setColumn] = useState(sort?.column ?? ''),
    [direction, setDirection] = useState<'asc' | 'desc'>(sort?.direction ?? 'asc');
  const change = (index: number, updates: Partial<EditorFilter>) =>
    setDraft(draft.map((filter, i) => (i === index ? { ...filter, ...updates } : filter)));
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer text-sm font-medium">
        Filters and sort{filters.length ? ` (${filters.length})` : ''}
      </summary>
      <form
        className="mt-3 space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          onApply(draft, column ? { column, direction } : undefined);
        }}
      >
        {draft.map((filter, index) => (
          <div className="flex flex-wrap gap-2" key={index}>
            <select
              aria-label={`Filter ${index + 1} column`}
              className={selectClass}
              value={filter.column}
              onChange={(event) => change(index, { column: event.target.value })}
            >
              {table.columns.map((field) => (
                <option key={field.name}>{field.name}</option>
              ))}
            </select>
            <select
              aria-label={`Filter ${index + 1} operator`}
              className={selectClass}
              value={filter.operator}
              onChange={(event) =>
                change(index, { operator: event.target.value as EditorFilter['operator'] })
              }
            >
              {operators.map((operator) => (
                <option key={operator}>{operator}</option>
              ))}
            </select>
            {!filter.operator.startsWith('is ') && (
              <Input
                className="min-w-24 flex-1"
                aria-label={`Filter ${index + 1} value`}
                placeholder={filter.operator === 'in' ? 'Comma-separated values' : 'Value'}
                value={
                  filter.operator === 'in' ? (filter.values?.join(',') ?? '') : (filter.value ?? '')
                }
                onChange={(event) =>
                  change(
                    index,
                    filter.operator === 'in'
                      ? { values: event.target.value.split(',').map((value) => value.trim()) }
                      : { value: event.target.value },
                  )
                }
              />
            )}
            <Button
              type="button"
              variant="outline"
              aria-label={`Remove filter ${index + 1}`}
              onClick={() => setDraft(draft.filter((_, i) => i !== index))}
            >
              Remove
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={draft.length >= 50}
            onClick={() =>
              setDraft([...draft, { column: table.columns[0]!.name, operator: 'eq', value: '' }])
            }
          >
            Add filter
          </Button>
          <label className="flex items-center gap-2 text-sm">
            Sort
            <select
              aria-label="Sort column"
              className={selectClass}
              value={column}
              onChange={(event) => setColumn(event.target.value)}
            >
              <option value="">Primary key</option>
              {table.columns.map((field) => (
                <option key={field.name}>{field.name}</option>
              ))}
            </select>
          </label>
          <select
            aria-label="Sort direction"
            className={selectClass}
            value={direction}
            onChange={(event) => setDirection(event.target.value as typeof direction)}
          >
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
          <Button type="submit">Apply view</Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setDraft([]);
              setColumn('');
              onApply([], undefined);
            }}
          >
            Clear view
          </Button>
        </div>
      </form>
    </details>
  );
}
