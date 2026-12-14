'use client';

import type { QueryColumn } from '@pg-pilot/types';
import { cn } from 'cn';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChevronDown, Copy, IconBraces } from '@/components/icons';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cellKind, cellPreview, cellText, prettyJson, rowToJson } from '@/lib/query/format';

export const ROW_HEIGHT = 30;
const OVERSCAN = 12;
const NUMBER_COLUMN = 56;

export interface GridSort {
  column: string;
  direction: 'asc' | 'desc';
}

function columnWidth(column: QueryColumn): number {
  return Math.min(Math.max(column.name.length * 9 + 40, column.type.length * 7 + 24, 120), 280);
}

async function copyText(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error('Could not copy. Select the text and copy it manually.');
  }
}

/**
 * Virtualized results grid: only the rows in view are in the DOM, so 10,000 rows scroll
 * smoothly. Sticky header with column types, NULL shown distinctly, long values cut with an
 * expand control, JSON cells open in a viewer, copy cell or row.
 */
export function ResultGrid({
  columns,
  rows,
  label,
  sort,
  onSort,
  className,
}: {
  columns: QueryColumn[];
  rows: unknown[][];
  label: string;
  sort?: GridSort;
  onSort?: (column: string) => void;
  className?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(400);
  const [selection, setSelection] = useState<{
    rows: unknown[][];
    row: number;
    column: number;
  } | null>(null);
  // The selection belongs to one result: a new result starts without it.
  const selected = selection?.rows === rows ? selection : null;
  const setSelected = useCallback(
    (next: { row: number; column: number } | null) => setSelection(next ? { rows, ...next } : null),
    [rows],
  );
  const [viewing, setViewing] = useState<{ column: QueryColumn; value: unknown } | null>(null);

  const widths = useMemo(() => columns.map(columnWidth), [columns]);
  const totalWidth = NUMBER_COLUMN + widths.reduce((sum, width) => sum + width, 0);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setViewport(element.clientHeight));
    observer.observe(element);
    setViewport(element.clientHeight);
    return () => observer.disconnect();
  }, []);

  // A new result starts at the top.
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0, left: 0 });
  }, [rows]);

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + OVERSCAN);

  const move = useCallback(
    (row: number, column: number) => {
      const nextRow = Math.min(Math.max(row, 0), rows.length - 1);
      const nextColumn = Math.min(Math.max(column, 0), columns.length - 1);
      setSelected({ row: nextRow, column: nextColumn });
      const element = scroller.current;
      if (!element) return;
      const top = nextRow * ROW_HEIGHT;
      if (top < element.scrollTop) element.scrollTop = top;
      else if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight - ROW_HEIGHT) {
        element.scrollTop = top + ROW_HEIGHT * 2 - element.clientHeight;
      }
    },
    [rows.length, columns.length, setSelected],
  );

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!selected) return;
    const { row, column } = selected;
    const key = event.key;
    if (key === 'ArrowDown') move(row + 1, column);
    else if (key === 'ArrowUp') move(row - 1, column);
    else if (key === 'ArrowRight') move(row, column + 1);
    else if (key === 'ArrowLeft') move(row, column - 1);
    else if (key === 'PageDown') move(row + 10, column);
    else if (key === 'PageUp') move(row - 10, column);
    else if (key === 'Home') move(row, 0);
    else if (key === 'End') move(row, columns.length - 1);
    else if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'c') {
      void copyText(cellText(rows[row]?.[column]), 'Cell');
    } else if (key === 'Enter') {
      const value = rows[row]?.[column];
      const col = columns[column];
      if (col && value !== null && value !== undefined) setViewing({ column: col, value });
    } else return;
    event.preventDefault();
  };

  if (columns.length === 0) return null;

  return (
    <>
      <div
        ref={scroller}
        role="grid"
        aria-label={label}
        aria-rowcount={rows.length + 1}
        aria-colcount={columns.length + 1}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onFocus={() => {
          if (!selected && rows.length > 0) setSelected({ row: 0, column: 0 });
        }}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        className={cn(
          'focus-visible:ring-ring/50 relative h-full min-h-24 overflow-auto font-mono text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-inset',
          className,
        )}
      >
        <div style={{ width: totalWidth, minWidth: '100%' }}>
          <div
            role="row"
            aria-rowindex={1}
            className="bg-muted sticky top-0 z-10 flex border-b"
            style={{ height: ROW_HEIGHT + 10 }}
          >
            <div
              role="columnheader"
              className="text-muted-foreground flex shrink-0 items-center justify-end px-2"
              style={{ width: NUMBER_COLUMN }}
            >
              #
            </div>
            {columns.map((column, index) => (
              <div
                key={`${column.name}-${index}`}
                role="columnheader"
                aria-sort={
                  sort?.column === column.name
                    ? sort.direction === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : undefined
                }
                className="flex shrink-0 flex-col justify-center overflow-hidden border-l px-2"
                style={{ width: widths[index] }}
              >
                {onSort ? (
                  <button
                    type="button"
                    onClick={() => onSort(column.name)}
                    className="hover:text-primary focus-visible:ring-ring/50 flex items-center gap-1 truncate rounded text-left font-semibold outline-none focus-visible:ring-[3px]"
                    title={`Sort by ${column.name}`}
                  >
                    <span className="truncate">{column.name}</span>
                    {sort?.column === column.name && (
                      <ChevronDown
                        aria-hidden="true"
                        className={cn('size-3 shrink-0', sort.direction === 'asc' && 'rotate-180')}
                      />
                    )}
                  </button>
                ) : (
                  <span className="truncate font-semibold" title={column.name}>
                    {column.name}
                  </span>
                )}
                <span className="text-muted-foreground truncate font-normal" title={column.type}>
                  {column.type}
                </span>
              </div>
            ))}
          </div>

          <div style={{ height: rows.length * ROW_HEIGHT, position: 'relative' }}>
            {rows.slice(first, last).map((row, offset) => {
              const rowIndex = first + offset;
              return (
                <div
                  key={rowIndex}
                  role="row"
                  aria-rowindex={rowIndex + 2}
                  className={cn(
                    'group hover:bg-muted/60 absolute flex w-full border-b',
                    rowIndex % 2 === 1 && 'bg-muted/25',
                  )}
                  style={{ top: rowIndex * ROW_HEIGHT, height: ROW_HEIGHT }}
                >
                  <div
                    role="rowheader"
                    className="text-muted-foreground flex shrink-0 items-center justify-end gap-1 px-1"
                    style={{ width: NUMBER_COLUMN }}
                  >
                    <button
                      type="button"
                      aria-label={`Copy row ${rowIndex + 1} as JSON`}
                      title="Copy row as JSON"
                      onClick={() => void copyText(rowToJson(columns, row), 'Row')}
                      className="hover:text-foreground focus-visible:ring-ring/50 hidden size-5 items-center justify-center rounded outline-none group-focus-within:flex group-hover:flex focus-visible:ring-[3px]"
                    >
                      <Copy className="size-3" aria-hidden="true" />
                    </button>
                    <span>{rowIndex + 1}</span>
                  </div>
                  {columns.map((column, columnIndex) => (
                    <Cell
                      key={columnIndex}
                      value={row[columnIndex]}
                      width={widths[columnIndex]!}
                      selected={selected?.row === rowIndex && selected.column === columnIndex}
                      onSelect={() => setSelected({ row: rowIndex, column: columnIndex })}
                      onExpand={() => setViewing({ column, value: row[columnIndex] })}
                      columnName={column.name}
                      columnIndex={columnIndex}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <Dialog open={viewing !== null} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{viewing?.column.name}</DialogTitle>
            <DialogDescription>{viewing?.column.type}</DialogDescription>
          </DialogHeader>
          <pre
            tabIndex={0}
            aria-label="Value"
            className="bg-muted max-h-[60vh] overflow-auto rounded-md border p-3 font-mono text-xs whitespace-pre-wrap break-all"
          >
            {viewing
              ? typeof viewing.value === 'object' || viewing.column.type.startsWith('json')
                ? prettyJson(viewing.value)
                : cellText(viewing.value)
              : ''}
          </pre>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => viewing && void copyText(cellText(viewing.value), 'Value')}
            >
              <Copy aria-hidden="true" />
              Copy value
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Cell({
  value,
  width,
  selected,
  onSelect,
  onExpand,
  columnName,
  columnIndex,
}: {
  value: unknown;
  width: number;
  selected: boolean;
  onSelect: () => void;
  onExpand: () => void;
  columnName: string;
  columnIndex: number;
}) {
  const kind = cellKind(value);
  const preview = kind === 'null' ? null : cellPreview(value);
  const expandable = kind === 'json' || preview?.truncated;
  return (
    <div
      role="gridcell"
      aria-colindex={columnIndex + 2}
      aria-selected={selected}
      onClick={onSelect}
      onDoubleClick={expandable ? onExpand : undefined}
      className={cn(
        'flex shrink-0 items-center gap-1 overflow-hidden border-l px-2',
        kind === 'number' && 'justify-end',
        selected && 'bg-primary/15 ring-primary ring-1 ring-inset',
      )}
      style={{ width }}
    >
      {kind === 'null' ? (
        <span
          aria-label={`${columnName}: NULL`}
          className="bg-muted text-muted-foreground rounded px-1 text-[10px] font-medium italic"
        >
          NULL
        </span>
      ) : (
        <>
          <span
            className={cn('truncate', kind === 'boolean' && 'text-primary font-medium')}
            title={preview?.truncated ? undefined : preview?.text}
          >
            {preview?.text}
          </span>
          {expandable && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onExpand();
              }}
              aria-label={`Expand ${columnName}`}
              title={kind === 'json' ? 'View JSON' : 'Show full value'}
              className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 ml-auto flex size-5 shrink-0 items-center justify-center rounded outline-none focus-visible:ring-[3px]"
            >
              <IconBraces className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </>
      )}
    </div>
  );
}
