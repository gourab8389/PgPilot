'use client';

import { EXPORT_KINDS, type ExportKind } from '@pg-pilot/types';
import { useState } from 'react';
import { toast } from 'sonner';
import { Download, IconFileExport } from '@/components/icons';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { describeError } from '@/lib/api/describe-error';
import { backupsApi, type DataExport } from '@/lib/api/endpoints';
import { expiresLabel, formatBytes } from '@/lib/backups/format';
import { downloadFrom, useBackupMutations, useExports } from '@/lib/backups/queries';
import { formatDateTime } from '@/lib/format';
import { useSchema } from '@/lib/query/queries';
import { JobStatusBadge } from './status-badge';

const KIND_LABELS: Record<ExportKind, string> = {
  CSV_ZIP: 'CSV files in a zip',
  JSON_LINES_ZIP: 'JSON Lines in a zip',
};

/** Table data as CSV or JSON Lines, for analysis and moving data. Not a backup. */
export function ExportSection({
  orgSlug,
  projectRef,
  projectActive,
}: {
  orgSlug: string;
  projectRef: string;
  projectActive: boolean;
}) {
  const exports = useExports(orgSlug, projectRef, true);
  const schema = useSchema(orgSlug, projectRef, false, projectActive);
  const { createExport } = useBackupMutations(orgSlug, projectRef);
  const [kind, setKind] = useState<ExportKind>('CSV_ZIP');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const tables = (schema.data?.tables ?? []).map((table) => `${table.schema}.${table.name}`);

  const toggle = (name: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const start = async () => {
    try {
      await createExport.mutateAsync({ kind, tables: [...selected] });
      toast.success('Export started. It appears below when it is ready.');
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  const download = async (row: DataExport) => {
    try {
      await downloadFrom(() => backupsApi.exportDownloadLink(orgSlug, projectRef, row.id));
      toast.success('Your download is starting');
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <Card className="shadow-card">
      <CardHeader>
        <CardTitle>Export data</CardTitle>
        <CardDescription>
          Export is for analysis and moving data, it is not a backup. Files are available for 24
          hours.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="grid gap-6 md:grid-cols-2">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Format</legend>
            <RadioGroup value={kind} onValueChange={(value) => setKind(value as ExportKind)}>
              {EXPORT_KINDS.map((value) => (
                <div key={value} className="flex items-center gap-3">
                  <RadioGroupItem value={value} id={`export-kind-${value}`} />
                  <Label htmlFor={`export-kind-${value}`}>{KIND_LABELS[value]}</Label>
                </div>
              ))}
            </RadioGroup>
          </fieldset>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">
              Tables{' '}
              <span className="text-muted-foreground font-normal">
                ({selected.size === 0 ? 'all tables' : `${selected.size} selected`})
              </span>
            </legend>
            {schema.isPending && <Skeleton className="h-16 w-full" />}
            {schema.data && tables.length === 0 && (
              <p className="text-muted-foreground text-sm">This database has no tables yet.</p>
            )}
            {tables.length > 0 && (
              <ul
                className="max-h-40 overflow-auto rounded-md border p-2"
                aria-label="Tables to export"
              >
                {tables.map((name) => (
                  <li key={name}>
                    <label className="hover:bg-muted flex items-center gap-2 rounded px-1.5 py-1 text-sm">
                      <input
                        type="checkbox"
                        checked={selected.has(name)}
                        onChange={() => toggle(name)}
                        className="accent-primary size-4"
                      />
                      <span className="font-mono text-xs">{name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
        </div>

        <div>
          <Button onClick={() => void start()} disabled={createExport.isPending || !projectActive}>
            <IconFileExport aria-hidden="true" />
            Create export
          </Button>
        </div>

        {exports.data && exports.data.length > 0 && (
          <Table aria-label="Exports">
            <TableHeader>
              <TableRow>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Contents</TableHead>
                <TableHead className="text-right">Size</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead className="text-right">Download</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {exports.data.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <div className="flex flex-col gap-1">
                      <JobStatusBadge status={row.status} />
                      {row.status === 'RUNNING' && row.progress && (
                        <span className="text-muted-foreground max-w-56 text-xs">
                          {row.progress}
                        </span>
                      )}
                      {row.status === 'FAILED' && row.errorMessage && (
                        <span className="text-destructive max-w-56 text-xs">
                          {row.errorMessage}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {formatDateTime(row.createdAt)}
                  </TableCell>
                  <TableCell>
                    {row.kind === 'CSV_ZIP' ? 'CSV' : 'JSON Lines'} ·{' '}
                    {row.tables.length === 0 ? 'all tables' : `${row.tables.length} tables`}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatBytes(row.sizeBytes)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{expiresLabel(row.expiresAt)}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={row.status !== 'COMPLETED'}
                      onClick={() => void download(row)}
                      aria-label={`Download export from ${formatDateTime(row.createdAt)}`}
                    >
                      <Download aria-hidden="true" />
                      Download
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {exports.data?.length === 0 && (
          <Alert>
            <AlertDescription>No exports yet.</AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}
