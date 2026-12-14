'use client';
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { EditorColumn, EditorValue } from '@pg-pilot/types';
import { Button } from '@/components/ui/button';
import { useIsMobile } from '@/hooks/use-mobile';
import { cellText, type GridRow } from './model';

const icons: Record<EditorColumn['kind'], string> = {
  text: 'Aa',
  integer: '#',
  numeric: '#.0',
  boolean: '◐',
  date: 'D',
  timestamp: '◷',
  json: '{}',
  uuid: 'ID',
  array: '[]',
  bytea: '01',
  enum: 'E',
  unsupported: '◇',
};
export function TableGrid({
  rows,
  columns,
  widths,
  onWidth,
  freeze,
  selected,
  onSelected,
  canWrite,
  onEdit,
  onStage,
  onDetail,
}: {
  rows: GridRow[];
  columns: EditorColumn[];
  widths: Record<string, number>;
  onWidth: (name: string, width: number) => void;
  freeze: boolean;
  selected: Set<string>;
  onSelected: (selection: Set<string>) => void;
  canWrite: boolean;
  onEdit: (row: GridRow, column: EditorColumn) => void;
  onStage: (row: GridRow, column: EditorColumn, value: EditorValue) => void;
  onDetail: (row: GridRow) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef(false);
  const mobile = useIsMobile();
  const [top, setTop] = useState(0),
    [focus, setFocus] = useState({ row: 0, column: 0 }),
    [anchor, setAnchor] = useState({ row: 0, column: 0 });
  const start = Math.max(0, Math.floor(top / 40) - 6),
    end = Math.min(rows.length, start + 28);
  const sizes = columns.map((column) => widths[column.name] ?? 180);
  const total = 94 + sizes.reduce((sum, width) => sum + width, 0),
    template = `42px 52px ${sizes.map((width) => `${width}px`).join(' ')}`;
  useEffect(() => {
    if (!pendingFocus.current) return;
    const element = container.current?.querySelector<HTMLElement>(
      `[data-cell="${focus.row}:${focus.column}"]`,
    );
    if (document.activeElement?.closest('[data-table-grid]')) {
      element?.focus({ preventScroll: true });
      element?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (element) pendingFocus.current = false;
    }
  }, [focus, start, end]);
  const value = (row: GridRow, column: EditorColumn) =>
    Object.hasOwn(row.values, column.name)
      ? row.values[column.name]
      : row.source?.values[column.name];
  const selectCell = (row: number, column: number, extend = false) => {
    pendingFocus.current = true;
    setFocus({ row, column });
    if (!extend) setAnchor({ row, column });
  };
  const keyboard = (event: KeyboardEvent) => {
    if (!(event.target instanceof HTMLElement) || event.target.getAttribute('role') !== 'gridcell')
      return;
    if (!rows.length || !columns.length) return;
    if (
      event.key === 'Tab' &&
      ((!event.shiftKey && focus.row === rows.length - 1 && focus.column === columns.length - 1) ||
        (event.shiftKey && focus.row === 0 && focus.column === 0))
    )
      return;
    let row = focus.row,
      col = focus.column;
    if (event.key === 'Enter') {
      event.preventDefault();
      onEdit(rows[row]!, columns[col]!);
      return;
    }
    if (event.key === 'Escape') {
      setAnchor(focus);
      return;
    }
    if (event.key === 'Delete' && canWrite) {
      event.preventDefault();
      onStage(rows[row]!, columns[col]!, null);
      return;
    }
    if (event.key === 'ArrowDown') row++;
    else if (event.key === 'ArrowUp') row--;
    else if (event.key === 'ArrowRight') col++;
    else if (event.key === 'ArrowLeft') col--;
    else if (event.key === 'Tab') {
      col += event.shiftKey ? -1 : 1;
      if (col >= columns.length) {
        col = 0;
        row++;
      }
      if (col < 0) {
        col = columns.length - 1;
        row--;
      }
    } else return;
    event.preventDefault();
    row = Math.max(0, Math.min(rows.length - 1, row));
    col = Math.max(0, Math.min(columns.length - 1, col));
    selectCell(row, col, event.shiftKey && event.key !== 'Tab');
    const viewport = container.current;
    if (viewport) {
      const y = row * 40;
      if (y < viewport.scrollTop) viewport.scrollTop = y;
      if (y > viewport.scrollTop + viewport.clientHeight - 80)
        viewport.scrollTop = y - viewport.clientHeight + 80;
    }
  };
  const frozen = (index: number): CSSProperties =>
    freeze && index === 0 ? { position: 'sticky', left: 94, zIndex: 2 } : {};
  return (
    <>
      <p id="table-grid-help" className="text-muted-foreground mb-2 hidden text-xs md:block">
        Arrow keys move · Enter edits · Shift + arrows select a range · Ctrl/Cmd + C/V copies or
        pastes · Delete sets NULL · Esc clears the range.
      </p>
      {!mobile && (
        <div
          className="hidden overflow-auto rounded-md border md:block"
          data-table-grid
          ref={container}
          style={{ height: 520 }}
          onScroll={(event) => setTop(event.currentTarget.scrollTop)}
          role="grid"
          aria-label="Table rows"
          aria-describedby="table-grid-help"
          aria-rowcount={rows.length + 1}
          aria-colcount={columns.length + 2}
          onKeyDown={keyboard}
          onCopy={(event) => {
            const minRow = Math.min(anchor.row, focus.row),
              maxRow = Math.max(anchor.row, focus.row),
              minCol = Math.min(anchor.column, focus.column),
              maxCol = Math.max(anchor.column, focus.column);
            const text = rows
              .slice(minRow, maxRow + 1)
              .map((row) =>
                columns
                  .slice(minCol, maxCol + 1)
                  .map((column) => cellText(value(row, column)))
                  .join('\t'),
              )
              .join('\n');
            event.clipboardData.setData('text/plain', text);
            event.preventDefault();
          }}
          onPaste={(event) => {
            if (!canWrite) return;
            const text = event.clipboardData.getData('text/plain');
            if (new TextEncoder().encode(text).length > 8 * 1024 ** 2) return;
            event.preventDefault();
            const lines = text.replace(/\r\n/g, '\n').split('\n');
            if (lines.at(-1) === '') lines.pop();
            lines.forEach((line, offset) =>
              line.split('\t').forEach((cell, index) => {
                const row = rows[focus.row + offset],
                  column = columns[focus.column + index];
                if (
                  row &&
                  column &&
                  (column.editable || (row.kind === 'insert' && column.insertable)) &&
                  !row.source?.clipped.includes(column.name)
                )
                  onStage(row, column, cell);
              }),
            );
          }}
        >
          <div
            role="row"
            aria-rowindex={1}
            className="bg-muted sticky top-0 z-20 grid h-12 border-b text-xs font-medium"
            style={{ gridTemplateColumns: template, width: total }}
          >
            <div
              role="columnheader"
              className="bg-muted sticky left-0 z-30 flex items-center justify-center"
            >
              <input
                type="checkbox"
                aria-label="Select all loaded rows"
                checked={rows.length > 0 && rows.every((row) => selected.has(row.id))}
                onChange={(event) =>
                  onSelected(event.target.checked ? new Set(rows.map((row) => row.id)) : new Set())
                }
              />
            </div>
            <div
              role="columnheader"
              className="bg-muted sticky left-[42px] z-30 flex items-center justify-center"
            >
              Row
            </div>
            {columns.map((column, index) => (
              <div
                role="columnheader"
                key={column.name}
                className="bg-muted relative flex items-center gap-2 border-r px-3"
                style={frozen(index)}
              >
                <span aria-hidden="true" className="text-muted-foreground font-mono">
                  {icons[column.kind]}
                </span>
                <span className="truncate" title={`${column.name} · ${column.type}`}>
                  {column.name}
                  {!column.editable ? ' 🔒' : ''}
                </span>
                <input
                  aria-label={`Width of ${column.name}`}
                  className="absolute right-0 h-full w-3 cursor-col-resize opacity-0"
                  type="range"
                  min={90}
                  max={600}
                  value={sizes[index]}
                  onChange={(event) => onWidth(column.name, Number(event.target.value))}
                />
              </div>
            ))}
          </div>
          <div
            role="rowgroup"
            style={{ height: rows.length * 40, position: 'relative', width: total }}
          >
            {rows.slice(start, end).map((row, offset) => {
              const rowIndex = start + offset;
              return (
                <div
                  role="row"
                  aria-rowindex={rowIndex + 2}
                  key={row.id}
                  className={`absolute grid h-10 w-full border-b text-sm ${row.kind === 'insert' ? 'bg-emerald-500/10' : row.kind === 'delete' ? 'bg-destructive/10 line-through' : ''}`}
                  style={{ top: rowIndex * 40, gridTemplateColumns: template }}
                >
                  <div
                    role="gridcell"
                    className="bg-background sticky left-0 z-10 flex items-center justify-center"
                  >
                    <input
                      type="checkbox"
                      aria-label={`Select row ${rowIndex + 1}`}
                      checked={selected.has(row.id)}
                      onChange={(event) => {
                        const next = new Set(selected);
                        if (event.target.checked) next.add(row.id);
                        else next.delete(row.id);
                        onSelected(next);
                      }}
                    />
                  </div>
                  <div role="gridcell" className="bg-background sticky left-[42px] z-10">
                    <button
                      className="hover:bg-accent h-full w-full text-xs"
                      aria-label={`Open row ${rowIndex + 1}`}
                      onClick={() => onDetail(row)}
                    >
                      {rowIndex + 1}
                    </button>
                  </div>
                  {columns.map((column, index) => {
                    const changed = Object.hasOwn(row.values, column.name),
                      active = focus.row === rowIndex && focus.column === index,
                      range =
                        rowIndex >= Math.min(anchor.row, focus.row) &&
                        rowIndex <= Math.max(anchor.row, focus.row) &&
                        index >= Math.min(anchor.column, focus.column) &&
                        index <= Math.max(anchor.column, focus.column);
                    const cell = value(row, column);
                    return (
                      <div
                        role="gridcell"
                        aria-colindex={index + 3}
                        aria-selected={range}
                        tabIndex={active ? 0 : -1}
                        data-cell={`${rowIndex}:${index}`}
                        key={column.name}
                        className={`bg-background flex cursor-default items-center overflow-hidden border-r px-3 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${row.kind === 'insert' ? 'bg-emerald-500/10!' : row.kind === 'delete' ? 'bg-destructive/10! line-through' : changed ? 'bg-amber-500/15!' : range ? 'bg-primary/10!' : ''} ${cell === null || !column.editable ? 'text-muted-foreground' : ''} ${cell === null ? 'italic' : ''}`}
                        style={frozen(index)}
                        onClick={(event) => selectCell(rowIndex, index, event.shiftKey)}
                        onDoubleClick={() => onEdit(row, column)}
                        title={`${column.name}: ${cellText(cell).slice(0, 512)}`}
                      >
                        <span className={`truncate ${row.kind === 'delete' ? 'line-through' : ''}`}>
                          {cellText(cell).slice(0, 512)}
                          {row.source?.clipped.includes(column.name)
                            ? ' … (too large to edit)'
                            : ''}
                        </span>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
          {!rows.length && (
            <p className="text-muted-foreground p-10 text-center">No rows match this view.</p>
          )}
        </div>
      )}
      {mobile && (
        <div className="grid gap-3" aria-label="Table row cards">
          {rows.map((row, index) => (
            <article key={row.id} className="rounded-lg border p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="font-medium">Row {index + 1}</h3>
                <Button variant="outline" size="sm" onClick={() => onDetail(row)}>
                  View row
                </Button>
              </div>
              <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2 text-sm">
                {columns.slice(0, 5).map((column) => (
                  <div key={column.name} className="contents">
                    <dt className="text-muted-foreground truncate">{column.name}</dt>
                    <dd className="truncate font-mono">{cellText(value(row, column))}</dd>
                  </div>
                ))}
              </dl>
            </article>
          ))}
          {!rows.length && <p className="text-muted-foreground p-6">No rows match this view.</p>}
          <p className="text-muted-foreground text-xs">
            Rows are read-only on mobile. Use a larger screen to stage changes.
          </p>
        </div>
      )}
    </>
  );
}
