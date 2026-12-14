'use client';

import { useState } from 'react';
import { IconDatabaseExport, RefreshCw } from '@/components/icons';
import { RestoreDialog } from '@/components/projects/backups/restore-dialog';
import { StatePanel } from '@/components/states/states';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
import type { Backup, DeletedProject } from '@/lib/api/endpoints';
import { formatBytes } from '@/lib/backups/format';
import { useDeletedProjects } from '@/lib/backups/queries';
import { formatDateTime } from '@/lib/format';
import { useOrgAccess } from '@/lib/orgs/queries';

/** The final backup stands in for a `Backup` so the shared restore dialog can show its details. */
const asBackup = (item: DeletedProject): Backup => ({
  id: item.backupId,
  type: 'FULL',
  trigger: 'PRE_DELETE',
  format: 'CUSTOM',
  status: 'COMPLETED',
  progress: null,
  sizeBytes: item.sizeBytes,
  postgresVersion: item.postgresVersion,
  errorMessage: null,
  createdByName: null,
  createdAt: item.deletedAt,
  startedAt: null,
  finishedAt: item.deletedAt,
  expiresAt: item.expiresAt,
});

/** Org page: deleted projects whose final backup is still kept (7 days). */
export function DeletedProjects({ orgSlug }: { orgSlug: string }) {
  const { can, isLoading } = useOrgAccess(orgSlug);
  const allowed = can('backup.restore');
  const deleted = useDeletedProjects(orgSlug, allowed);
  const [restoring, setRestoring] = useState<DeletedProject | null>(null);

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (!allowed) {
    return (
      <StatePanel
        icon={<IconDatabaseExport className="size-6" aria-hidden="true" />}
        title="Deleted projects are hidden for your role"
        description="Ask an owner or admin of this organization for access."
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Deleted projects</h1>
        <p className="text-muted-foreground text-sm">
          Projects deleted with “keep a final backup”. The backup is kept for 7 days; restoring
          creates a new project.
        </p>
      </div>
      <Card className="shadow-card">
        <CardHeader>
          <CardTitle>Recoverable projects</CardTitle>
          <CardDescription>
            After the days remaining run out, the backup is removed.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {deleted.isPending && <Skeleton className="h-32 w-full" />}
          {deleted.isError && (
            <Alert variant="destructive">
              <AlertTitle>Could not load deleted projects</AlertTitle>
              <AlertDescription>
                {describeError(deleted.error)}{' '}
                <Button
                  variant="link"
                  className="h-auto p-0"
                  onClick={() => void deleted.refetch()}
                >
                  <RefreshCw aria-hidden="true" />
                  Try again
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {deleted.data && deleted.data.length === 0 && (
            <div className="text-muted-foreground flex flex-col items-center gap-2 py-8 text-center text-sm">
              <IconDatabaseExport className="size-8" aria-hidden="true" />
              <p className="text-foreground font-medium">Nothing to recover</p>
              <p>Deleted projects with a kept final backup show up here.</p>
            </div>
          )}
          {deleted.data && deleted.data.length > 0 && (
            <Table aria-label="Deleted projects">
              <TableHeader>
                <TableRow>
                  <TableHead>Project</TableHead>
                  <TableHead>Deleted</TableHead>
                  <TableHead className="text-right">Backup size</TableHead>
                  <TableHead>Days remaining</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {deleted.data.map((item) => (
                  <TableRow key={item.projectId}>
                    <TableCell>
                      <span className="font-medium">{item.name}</span>
                      <span className="text-muted-foreground block text-xs">
                        PG {item.postgresVersion}
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {formatDateTime(item.deletedAt)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatBytes(item.sizeBytes)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {item.daysRemaining} {item.daysRemaining === 1 ? 'day' : 'days'}
                      <span className="text-muted-foreground block text-xs">
                        until {formatDateTime(item.expiresAt)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end">
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Restore ${item.name}`}
                          onClick={() => setRestoring(item)}
                        >
                          Restore
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <RestoreDialog
        deleted
        backup={restoring ? asBackup(restoring) : null}
        onClose={() => setRestoring(null)}
        orgSlug={orgSlug}
        projectRef={restoring?.projectId ?? ''}
        projectName={restoring?.name ?? ''}
        defaultTier={restoring?.tier ?? 'STARTER'}
        defaultEnvironment={restoring?.environment ?? 'DEVELOPMENT'}
      />
    </div>
  );
}
