'use client';

import {
  PROJECT_ENVIRONMENT_LABELS,
  PROJECT_TIER_DETAILS,
  PROJECT_ENVIRONMENTS,
  PROJECT_TIERS,
  type ProjectEnvironment,
  type ProjectTier,
} from '@pg-pilot/types';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, AlertCircle, Loader2 } from '@/components/icons';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { describeError } from '@/lib/api/describe-error';
import type { Backup } from '@/lib/api/endpoints';
import { formatBytes } from '@/lib/backups/format';
import {
  useBackupMutations,
  useDeletedRestore,
  useDeletedRestoreJob,
  useRestoreJob,
} from '@/lib/backups/queries';

/**
 * Restoring always creates a NEW project: the form, then a progress view that polls the
 * restore job and links to the new project when it is done.
 */
export function RestoreDialog({
  backup,
  onClose,
  orgSlug,
  projectRef,
  projectName,
  defaultTier,
  defaultEnvironment,
  deleted = false,
}: {
  backup: Backup | null;
  onClose: () => void;
  orgSlug: string;
  projectRef: string;
  projectName: string;
  defaultTier: ProjectTier;
  defaultEnvironment: ProjectEnvironment;
  /** The source project is deleted: `projectRef` is then its id and the restore goes through the org endpoint. */
  deleted?: boolean;
}) {
  return (
    <Dialog open={backup !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {backup && (
          <RestoreFlow
            key={backup.id}
            backup={backup}
            onClose={onClose}
            orgSlug={orgSlug}
            projectRef={projectRef}
            projectName={projectName}
            defaultTier={defaultTier}
            defaultEnvironment={defaultEnvironment}
            deleted={deleted}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RestoreFlow({
  backup,
  onClose,
  orgSlug,
  projectRef,
  projectName,
  defaultTier,
  defaultEnvironment,
  deleted,
}: {
  backup: Backup;
  onClose: () => void;
  orgSlug: string;
  projectRef: string;
  projectName: string;
  defaultTier: ProjectTier;
  defaultEnvironment: ProjectEnvironment;
  deleted: boolean;
}) {
  const [name, setName] = useState(`${projectName} (restored)`.slice(0, 64));
  const [tier, setTier] = useState<ProjectTier>(defaultTier);
  const [environment, setEnvironment] = useState<ProjectEnvironment>(defaultEnvironment);
  const [restoreId, setRestoreId] = useState<string | null>(null);
  const { restore: liveRestore } = useBackupMutations(orgSlug, projectRef);
  const goneRestore = useDeletedRestore(orgSlug);
  const restore = deleted ? goneRestore : liveRestore;
  const liveJob = useRestoreJob(orgSlug, projectRef, deleted ? null : restoreId);
  const goneJob = useDeletedRestoreJob(orgSlug, projectRef, deleted ? restoreId : null);
  const job = deleted ? goneJob : liveJob;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      const body = { newProjectName: name.trim(), tier, environment };
      const started = deleted
        ? await goneRestore.mutateAsync({ projectId: projectRef, ...body })
        : await liveRestore.mutateAsync({ id: backup.id, ...body });
      setRestoreId(started.id);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  if (restoreId) {
    const state = job.data;
    return (
      <div className="flex flex-col gap-5">
        <DialogHeader>
          <DialogTitle>
            {state?.status === 'COMPLETED'
              ? 'Restore complete'
              : state?.status === 'FAILED'
                ? 'Restore failed'
                : 'Restoring your backup'}
          </DialogTitle>
          <DialogDescription>
            {state?.status === 'COMPLETED'
              ? 'The data is in the new project. The original was not changed.'
              : 'You can close this dialog; the restore keeps running.'}
          </DialogDescription>
        </DialogHeader>
        {state?.status === 'COMPLETED' ? (
          <Alert>
            <CheckCircle2 aria-hidden="true" />
            <AlertTitle>{state.targetProjectName} is ready</AlertTitle>
            <AlertDescription>
              <Link
                className="text-primary font-medium underline"
                href={`/dashboard/${orgSlug}/projects/${state.targetProjectSlug}`}
              >
                Open the new project
              </Link>
            </AlertDescription>
          </Alert>
        ) : state?.status === 'FAILED' ? (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertTitle>Could not restore this backup</AlertTitle>
            <AlertDescription>
              {state.errorMessage} The new project was marked as failed; the original is untouched.
            </AlertDescription>
          </Alert>
        ) : (
          <div role="status" aria-live="polite" className="flex flex-col gap-3">
            <p className="flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              {state?.progress ?? 'Starting'}
            </p>
            <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full" aria-hidden="true">
              <div className="bg-primary h-full w-1/3 animate-pulse rounded-full" />
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <DialogHeader>
        <DialogTitle>Restore to a new project</DialogTitle>
        <DialogDescription>
          Backup of {projectName} from {new Date(backup.createdAt).toLocaleString()} (
          {formatBytes(backup.sizeBytes)}, Postgres {backup.postgresVersion}).
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-2">
        <Label htmlFor="restore-name">New project name</Label>
        <Input
          id="restore-name"
          value={name}
          maxLength={64}
          onChange={(event) => setName(event.target.value)}
          autoFocus
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="restore-tier">Tier</Label>
          <Select value={tier} onValueChange={(value) => setTier(value as ProjectTier)}>
            <SelectTrigger id="restore-tier" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PROJECT_TIERS.map((value) => (
                <SelectItem key={value} value={value}>
                  {PROJECT_TIER_DETAILS[value].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="restore-env">Environment</Label>
          <Select
            value={environment}
            onValueChange={(value) => setEnvironment(value as ProjectEnvironment)}
          >
            <SelectTrigger id="restore-env" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PROJECT_ENVIRONMENTS.map((value) => (
                <SelectItem key={value} value={value}>
                  {PROJECT_ENVIRONMENT_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <Alert>
        <AlertTitle>What happens</AlertTitle>
        <AlertDescription>
          This creates a new project and loads the backup into it. {projectName} is not changed. The
          new project uses Postgres {backup.postgresVersion} and counts toward your project limit.
        </AlertDescription>
      </Alert>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={restore.isPending || name.trim().length === 0}>
          Restore to new project
        </Button>
      </DialogFooter>
    </form>
  );
}
