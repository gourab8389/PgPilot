'use client';

import type { ProjectEnvironment, ProjectTier } from '@pg-pilot/types';
import { useState } from 'react';
import { toast } from 'sonner';
import { Download, IconDatabaseExport, Plus, RefreshCw, Trash2 } from '@/components/icons';
import { ConfirmDialog } from '@/components/org/confirm-dialog';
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
import { backupsApi, type Backup } from '@/lib/api/endpoints';
import { expiresLabel, formatBytes, TRIGGER_LABELS } from '@/lib/backups/format';
import { downloadFrom, useBackupMutations, useBackups } from '@/lib/backups/queries';
import { formatDateTime } from '@/lib/format';
import { CreateBackupDialog } from './create-backup-dialog';
import { RestoreDialog } from './restore-dialog';
import { JobStatusBadge } from './status-badge';

export interface BackupPermissions {
  create: boolean;
  download: boolean;
  restore: boolean;
  remove: boolean;
}

/** The list of backups and what can be done with each. */
export function BackupsSection({
  orgSlug,
  projectRef,
  projectName,
  tier,
  environment,
  can,
  projectActive,
}: {
  orgSlug: string;
  projectRef: string;
  projectName: string;
  tier: ProjectTier;
  environment: ProjectEnvironment;
  can: BackupPermissions;
  projectActive: boolean;
}) {
  const backups = useBackups(orgSlug, projectRef, true);
  const { remove } = useBackupMutations(orgSlug, projectRef);
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState<Backup | null>(null);
  const [deleting, setDeleting] = useState<Backup | null>(null);

  const download = async (backup: Backup) => {
    try {
      await downloadFrom(() => backupsApi.downloadLink(orgSlug, projectRef, backup.id));
      toast.success('Your download is starting');
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await remove.mutateAsync(deleting.id);
      toast.success('Backup deleted');
      setDeleting(null);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <Card className="shadow-card">
      <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1.5">
          <CardTitle>Backups</CardTitle>
          <CardDescription>
            A backup is a complete, encrypted, restorable copy of your database. Restoring creates a
            new project and never changes this one. Files in Storage buckets are not part of
            backups.
          </CardDescription>
        </div>
        {can.create && (
          <Button onClick={() => setCreating(true)} disabled={!projectActive}>
            <Plus aria-hidden="true" />
            Create backup
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {backups.isPending && <Skeleton className="h-32 w-full" />}
        {backups.isError && (
          <Alert variant="destructive">
            <AlertTitle>Could not load backups</AlertTitle>
            <AlertDescription>
              {describeError(backups.error)}{' '}
              <Button variant="link" className="h-auto p-0" onClick={() => void backups.refetch()}>
                <RefreshCw aria-hidden="true" />
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {backups.data && backups.data.length === 0 && (
          <div className="text-muted-foreground flex flex-col items-center gap-2 py-8 text-center text-sm">
            <IconDatabaseExport className="size-8" aria-hidden="true" />
            <p className="text-foreground font-medium">No backups yet</p>
            <p>Create one to have a copy you can restore from.</p>
          </div>
        )}
        {backups.data && backups.data.length > 0 && (
          <Table aria-label="Backups">
            <TableHeader>
              <TableRow>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="text-right">Size</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {backups.data.map((backup) => (
                <TableRow key={backup.id}>
                  <TableCell>
                    <div className="flex flex-col gap-1">
                      <JobStatusBadge status={backup.status} />
                      {backup.status === 'RUNNING' && backup.progress && (
                        <span className="text-muted-foreground text-xs">{backup.progress}</span>
                      )}
                      {backup.status === 'FAILED' && backup.errorMessage && (
                        <span className="text-destructive max-w-56 text-xs">
                          {backup.errorMessage}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {formatDateTime(backup.createdAt)}
                    <span className="text-muted-foreground block text-xs">
                      {TRIGGER_LABELS[backup.trigger]}
                      {backup.createdByName ? ` · ${backup.createdByName}` : ''}
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {backup.type === 'FULL' ? 'Full' : 'Schema only'}
                    <span className="text-muted-foreground block text-xs">
                      {backup.format === 'CUSTOM' ? '.dump' : '.sql'} · PG {backup.postgresVersion}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatBytes(backup.sizeBytes)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {expiresLabel(backup.expiresAt)}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      {can.download && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={backup.status !== 'COMPLETED'}
                          onClick={() => void download(backup)}
                          aria-label={`Download backup from ${formatDateTime(backup.createdAt)}`}
                        >
                          <Download aria-hidden="true" />
                          Download
                        </Button>
                      )}
                      {can.restore && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={backup.status !== 'COMPLETED'}
                          onClick={() => setRestoring(backup)}
                          aria-label={`Restore backup from ${formatDateTime(backup.createdAt)} to a new project`}
                        >
                          Restore
                        </Button>
                      )}
                      {can.remove && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          disabled={backup.status === 'RUNNING' || backup.status === 'PENDING'}
                          onClick={() => setDeleting(backup)}
                          aria-label={`Delete backup from ${formatDateTime(backup.createdAt)}`}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <CreateBackupDialog
        open={creating}
        onOpenChange={setCreating}
        orgSlug={orgSlug}
        projectRef={projectRef}
      />
      <RestoreDialog
        backup={restoring}
        onClose={() => setRestoring(null)}
        orgSlug={orgSlug}
        projectRef={projectRef}
        projectName={projectName}
        defaultTier={tier}
        defaultEnvironment={environment}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete this backup?"
        description="The stored file is removed for good. Projects restored from it are not affected."
        confirmLabel="Delete backup"
        destructive
        pending={remove.isPending}
        onConfirm={() => void confirmDelete()}
      />
    </Card>
  );
}
