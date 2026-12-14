'use client';

import { canTransition } from '@pg-pilot/types';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { FormError } from '@/components/auth/auth-card';
import { IconAlertTriangle } from '@/components/icons';
import { ConfirmDialog } from '@/components/org/confirm-dialog';
import { Spinner } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { describeError } from '@/lib/api/describe-error';
import type { Project } from '@/lib/api/endpoints';
import { useOrgAccess } from '@/lib/orgs/queries';
import { useDeleteProject, useProject, useRenameProject } from '@/lib/projects/queries';

function RenameCard({
  orgSlug,
  project,
  canEdit,
}: {
  orgSlug: string;
  project: Project;
  canEdit: boolean;
}) {
  const id = useId();
  const rename = useRenameProject(orgSlug, project.slug);
  const [name, setName] = useState(project.name);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (rename.isPending) return;
    if (!trimmed || trimmed.length > 64) {
      setError('Use 1 to 64 characters');
      return;
    }
    setError(null);
    try {
      await rename.mutateAsync(trimmed);
      toast.success('Project renamed');
    } catch (err) {
      setError(describeError(err));
    }
  };

  return (
    <Card className="shadow-card">
      <CardHeader>
        <CardTitle>General</CardTitle>
        <CardDescription>
          {canEdit
            ? 'Renaming keeps the slug, so URLs and connection details stay the same.'
            : 'Your role cannot change project settings.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} noValidate className="grid max-w-xl gap-4">
          <FormError message={error} />
          <div className="flex flex-col gap-2">
            <Label htmlFor={id}>Project name</Label>
            <Input
              id={id}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={!canEdit}
            />
          </div>
          {canEdit && (
            <div>
              <Button type="submit" disabled={rename.isPending || trimmed === project.name}>
                {rename.isPending && <Spinner label="Saving" />}
                Save
              </Button>
            </div>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

export function ProjectSettings({
  orgSlug,
  projectSlug,
}: {
  orgSlug: string;
  projectSlug: string;
}) {
  const router = useRouter();
  const { can } = useOrgAccess(orgSlug);
  const { data: project } = useProject(orgSlug, projectSlug);
  const remove = useDeleteProject(orgSlug, projectSlug);
  const [confirming, setConfirming] = useState(false);
  const [keepBackup, setKeepBackup] = useState(false);
  if (!project) return null;
  const deletable = canTransition(project.status, 'DELETING');

  const onDelete = async () => {
    try {
      await remove.mutateAsync({ confirmName: project.name, keepFinalBackup: keepBackup });
      toast.success(`Deleting ${project.name}…`);
      router.replace(`/dashboard/${orgSlug}/projects`);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <RenameCard orgSlug={orgSlug} project={project} canEdit={can('project.update')} />
      {can('project.delete') && (
        <Card className="border-destructive/40 shadow-card">
          <CardHeader>
            <CardTitle className="text-destructive flex items-center gap-2">
              <IconAlertTriangle className="size-5" aria-hidden="true" />
              Danger zone
            </CardTitle>
            <CardDescription>Deleting a project cannot be undone.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1">
              <p className="font-medium">Delete project</p>
              <p className="text-muted-foreground text-sm">
                Removes {project.name} and its database. The project shows as Deleting until the
                database is gone.
              </p>
              {!deletable && (
                <p className="text-muted-foreground text-sm">
                  {project.status === 'DELETING'
                    ? 'Deletion is in progress.'
                    : 'Wait until provisioning has finished.'}
                </p>
              )}
            </div>
            <Button variant="destructive" disabled={!deletable} onClick={() => setConfirming(true)}>
              {project.status === 'DELETING' ? 'Deleting…' : 'Delete project'}
            </Button>
          </CardContent>
        </Card>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Delete ${project.name}?`}
        description={
          <>
            <p>This cannot be undone.</p>
            {can('backup.create') && (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={keepBackup}
                  disabled={project.status !== 'ACTIVE'}
                  onChange={(event) => setKeepBackup(event.target.checked)}
                  className="accent-primary mt-0.5 size-4"
                />
                <span>
                  Keep a final backup for 7 days
                  <span className="text-muted-foreground block">
                    {project.status === 'ACTIVE'
                      ? 'A last backup is taken before the database is removed.'
                      : 'Resume the project first to keep a final backup.'}
                  </span>
                </span>
              </label>
            )}
          </>
        }
        confirmLabel="Delete project"
        confirmText={project.name}
        destructive
        pending={remove.isPending}
        onConfirm={onDelete}
      />
    </div>
  );
}
