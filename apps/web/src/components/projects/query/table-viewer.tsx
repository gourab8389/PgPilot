'use client';

import { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  IconTable,
  Loader2,
  RefreshCw,
} from '@/components/icons';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { describeError } from '@/lib/api/describe-error';
import type { TableDataParams } from '@/lib/api/endpoints';
import { approxRows, formatCount } from '@/lib/query/format';
import { useTableData, useTableInfo } from '@/lib/query/queries';
import { ResultGrid, type GridSort } from './result-grid';

const PAGE_SIZES = [50, 100, 200, 500] as const;

/** One table: data grid with paging and sorting, columns, indexes and foreign keys. */
export function TableViewer({
  orgSlug,
  projectRef,
  schema,
  table,
}: {
  orgSlug: string;
  projectRef: string;
  schema: string;
  table: string;
}) {
  const [pageSize, setPageSize] = useState<number>(100);
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<GridSort | undefined>();
  const params: TableDataParams = {
    limit: pageSize,
    offset: page * pageSize,
    ...(sort ? { orderBy: sort.column, orderDir: sort.direction } : {}),
  };
  const info = useTableInfo(orgSlug, projectRef, schema, table);
  const data = useTableData(orgSlug, projectRef, schema, table, params);

  const onSort = (column: string) => {
    setPage(0);
    setSort((current) =>
      current?.column === column
        ? { column, direction: current.direction === 'asc' ? 'desc' : 'asc' }
        : { column, direction: 'asc' },
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
        <IconTable className="text-primary size-4" aria-hidden="true" />
        <h2 className="font-mono text-sm font-semibold">
          {schema}.{table}
        </h2>
        {info.data && (
          <Badge variant="secondary">{approxRows(info.data.approxRows)} rows (approx.)</Badge>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label="Reload table"
          onClick={() => void data.refetch()}
        >
          <RefreshCw className={data.isFetching ? 'animate-spin' : undefined} aria-hidden="true" />
        </Button>
      </div>

      <Tabs defaultValue="data" className="min-h-0 flex-1 gap-0">
        <TabsList className="mx-3 mt-2 h-8 shrink-0">
          <TabsTrigger value="data">Data</TabsTrigger>
          <TabsTrigger value="columns">Columns</TabsTrigger>
          <TabsTrigger value="indexes">Indexes</TabsTrigger>
          <TabsTrigger value="foreign-keys">Foreign keys</TabsTrigger>
        </TabsList>

        <TabsContent value="data" className="mt-2 flex min-h-0 flex-1 flex-col">
          {data.isError ? (
            <Alert variant="destructive" className="m-3">
              <AlertCircle aria-hidden="true" />
              <AlertTitle>Could not read this table</AlertTitle>
              <AlertDescription>{describeError(data.error)}</AlertDescription>
            </Alert>
          ) : !data.data ? (
            <p role="status" className="text-muted-foreground flex items-center gap-2 p-4 text-sm">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              Loading rows…
            </p>
          ) : (
            <>
              <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pb-2 text-xs">
                <span className="text-muted-foreground">
                  Rows {formatCount(data.data.offset + (data.data.rows.length ? 1 : 0))}–
                  {formatCount(data.data.offset + data.data.rows.length)}
                </span>
                <div className="ml-auto flex items-center gap-1.5">
                  <Select
                    value={String(pageSize)}
                    onValueChange={(value) => {
                      setPageSize(Number(value));
                      setPage(0);
                    }}
                  >
                    <SelectTrigger size="sm" className="w-[110px]" aria-label="Rows per page">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PAGE_SIZES.map((size) => (
                        <SelectItem key={size} value={String(size)}>
                          {size} / page
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label="Previous page"
                    disabled={page === 0 || data.isFetching}
                    onClick={() => setPage((current) => current - 1)}
                  >
                    <ArrowLeft aria-hidden="true" />
                  </Button>
                  <span className="text-muted-foreground tabular-nums">Page {page + 1}</span>
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label="Next page"
                    disabled={!data.data.hasMore || data.isFetching}
                    onClick={() => setPage((current) => current + 1)}
                  >
                    <ArrowRight aria-hidden="true" />
                  </Button>
                </div>
              </div>
              <div className="min-h-0 flex-1 border-t">
                {data.data.rows.length === 0 ? (
                  <p className="text-muted-foreground p-4 text-sm">This table has no rows.</p>
                ) : (
                  <ResultGrid
                    columns={data.data.columns}
                    rows={data.data.rows}
                    label={`Rows of ${schema}.${table}`}
                    sort={
                      sort ??
                      (data.data.orderBy[0]
                        ? { column: data.data.orderBy[0], direction: 'asc' }
                        : undefined)
                    }
                    onSort={onSort}
                  />
                )}
              </div>
            </>
          )}
        </TabsContent>

        <TabsContent value="columns" className="min-h-0 flex-1 overflow-auto p-3">
          {info.data && (
            <table className="w-full text-left text-xs">
              <caption className="sr-only">Columns of {table}</caption>
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-1 pr-3 font-medium">#</th>
                  <th className="py-1 pr-3 font-medium">Name</th>
                  <th className="py-1 pr-3 font-medium">Type</th>
                  <th className="py-1 pr-3 font-medium">Nullable</th>
                  <th className="py-1 pr-3 font-medium">Default</th>
                </tr>
              </thead>
              <tbody className="font-mono">
                {info.data.columns.map((column) => (
                  <tr key={column.name} className="border-t">
                    <td className="text-muted-foreground py-1.5 pr-3">{column.position}</td>
                    <td className="py-1.5 pr-3 font-semibold">
                      {column.name}
                      {column.isPrimaryKey && <Badge className="ml-2 font-sans">PK</Badge>}
                    </td>
                    <td className="py-1.5 pr-3">{column.type}</td>
                    <td className="py-1.5 pr-3">{column.nullable ? 'yes' : 'no'}</td>
                    <td className="text-muted-foreground py-1.5 pr-3">{column.default ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </TabsContent>

        <TabsContent value="indexes" className="min-h-0 flex-1 overflow-auto p-3">
          {info.data?.indexes.length === 0 && (
            <p className="text-muted-foreground text-sm">No indexes.</p>
          )}
          <ul className="flex flex-col gap-3">
            {info.data?.indexes.map((index) => (
              <li key={index.name} className="text-xs">
                <p className="flex items-center gap-2 font-semibold">
                  {index.name}
                  {index.primary && <Badge>Primary</Badge>}
                  {index.unique && !index.primary && <Badge variant="secondary">Unique</Badge>}
                </p>
                <code className="bg-muted mt-1 block rounded p-2 break-all">
                  {index.definition}
                </code>
              </li>
            ))}
          </ul>
        </TabsContent>

        <TabsContent value="foreign-keys" className="min-h-0 flex-1 overflow-auto p-3">
          {info.data?.foreignKeys.length === 0 && (
            <p className="text-muted-foreground text-sm">No foreign keys.</p>
          )}
          <ul className="flex flex-col gap-3">
            {info.data?.foreignKeys.map((key) => (
              <li key={key.name} className="text-xs">
                <p className="font-semibold">{key.name}</p>
                <p className="text-muted-foreground font-mono">
                  ({key.columns.join(', ')}) → {key.referencedSchema}.{key.referencedTable} (
                  {key.referencedColumns.join(', ')})
                </p>
              </li>
            ))}
          </ul>
        </TabsContent>
      </Tabs>
    </div>
  );
}
