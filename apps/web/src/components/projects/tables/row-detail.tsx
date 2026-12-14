'use client';
import { TABLE_EDITOR } from '@pg-pilot/types';
import type { EditorColumn, EditorFilter, EditorTable } from '@pg-pilot/types';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { cellText, type GridRow } from './model';
export function RowDetail({
  row,
  table,
  tables,
  canWrite,
  onEdit,
  onRelated,
  onClose,
}: {
  row: GridRow;
  table: EditorTable;
  tables: EditorTable[];
  canWrite: boolean;
  onEdit: (column: EditorColumn) => void;
  onRelated: (table: EditorTable, filters: EditorFilter[]) => void;
  onClose: () => void;
}) {
  const value = (name: string) =>
    Object.hasOwn(row.values, name) ? row.values[name] : row.source?.values[name];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="inset-y-0! right-0! left-auto! h-dvh! max-h-dvh! w-full! translate-x-0! translate-y-0! overflow-auto rounded-none! sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Row details · {table.name}</DialogTitle>
          <DialogDescription>
            {canWrite ? 'Edits are staged until you apply them.' : 'Read-only row details.'}{' '}
            {table.primaryKey.map((name) => `${name}: ${cellText(value(name))}`).join(' · ')}
          </DialogDescription>
        </DialogHeader>
        <dl className="space-y-4">
          {table.columns.map((column) => (
            <div key={column.name} className="rounded-md border p-3">
              <dt className="mb-2 flex items-center justify-between gap-2 text-sm font-medium">
                <span>
                  {column.name}
                  <span className="text-muted-foreground ml-2 text-xs">
                    {column.type}
                    {column.generated ? ' · generated' : ''}
                    {column.identity ? ' · identity' : ''}
                  </span>
                </span>
                <Button size="sm" variant="outline" onClick={() => onEdit(column)}>
                  {canWrite &&
                  (row.kind === 'insert' ? (column.insertable ?? column.editable) : column.editable)
                    ? 'Edit'
                    : 'Expand'}
                </Button>
              </dt>
              <dd className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-xs">
                {cellText(value(column.name))}
                {row.source?.clipped.includes(column.name)
                  ? ' … (cell exceeds the 64 KiB editor cap)'
                  : ''}
              </dd>
            </div>
          ))}
        </dl>
        <section className="space-y-2">
          <h3 className="font-medium">Related rows</h3>
          {table.foreignKeys.map((foreign) => {
            const target = tables.find(
              (item) => item.schema === foreign.schema && item.name === foreign.table,
            );
            if (!target) return null;
            return (
              <Button
                key={foreign.name}
                variant="outline"
                className="mr-2"
                onClick={() =>
                  onRelated(
                    target,
                    foreign.references.map((column, index) => ({
                      column,
                      operator: value(foreign.columns[index]!) === null ? 'is null' : 'eq',
                      value:
                        typeof value(foreign.columns[index]!) === 'string'
                          ? String(value(foreign.columns[index]!))
                          : null,
                    })),
                  )
                }
              >
                Open {target.name} ({foreign.name})
              </Button>
            );
          })}
          {tables.flatMap((target) =>
            target.foreignKeys
              .filter((foreign) => foreign.schema === table.schema && foreign.table === table.name)
              .map((foreign) => (
                <Button
                  key={`${target.schema}.${target.name}.${foreign.name}`}
                  variant="outline"
                  className="mr-2"
                  onClick={() =>
                    onRelated(
                      target,
                      foreign.columns.map((column, index) => ({
                        column,
                        operator: value(foreign.references[index]!) === null ? 'is null' : 'eq',
                        value:
                          typeof value(foreign.references[index]!) === 'string'
                            ? String(value(foreign.references[index]!))
                            : null,
                      })),
                    )
                  }
                >
                  Find {target.name} rows ({foreign.name})
                </Button>
              )),
          )}
          {!table.foreignKeys.length &&
            !tables.some((target) =>
              target.foreignKeys.some(
                (foreign) => foreign.schema === table.schema && foreign.table === table.name,
              ),
            ) && (
              <p className="text-muted-foreground text-sm">
                No foreign-key relationships for this table.
              </p>
            )}
        </section>
      </DialogContent>
    </Dialog>
  );
}
