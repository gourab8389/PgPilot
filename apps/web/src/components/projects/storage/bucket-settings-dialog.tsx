'use client';

import { AccessPolicies } from './access-policies';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { storageApi } from '@/lib/api/endpoints';
import { storageKeys } from '@/lib/storage/queries';
import { toast } from 'sonner';
import { Spinner } from '@/components/states/states';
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
import { describeError } from '@/lib/api/describe-error';
import type { Bucket } from '@/lib/api/endpoints';
import { useBucketMutations } from '@/lib/storage/queries';
import { BucketFields, useBucketForm } from './bucket-form';

/** Change a bucket's rules, or delete it (typed confirmation; force when it still has files). */
export function BucketSettingsDialog({
  bucket,
  onClose,
  onDeleted,
  orgSlug,
  projectRef,
  canWrite,
  canDelete,
}: {
  bucket: Bucket | null;
  onClose: () => void;
  onDeleted?: () => void;
  orgSlug: string;
  projectRef: string;
  canWrite: boolean;
  canDelete: boolean;
}) {
  return (
    <Dialog open={bucket !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        {bucket && (
          <Settings
            key={bucket.id}
            bucket={bucket}
            onClose={onClose}
            onDeleted={onDeleted}
            orgSlug={orgSlug}
            projectRef={projectRef}
            canWrite={canWrite}
            canDelete={canDelete}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Settings({
  bucket,
  onClose,
  onDeleted,
  orgSlug,
  projectRef,
  canWrite,
  canDelete,
}: {
  bucket: Bucket;
  onClose: () => void;
  onDeleted?: () => void;
  orgSlug: string;
  projectRef: string;
  canWrite: boolean;
  canDelete: boolean;
}) {
  const live = useQuery({
    queryKey: storageKeys.bucket(orgSlug, projectRef, bucket.id),
    queryFn: () => storageApi.bucket(orgSlug, projectRef, bucket.id),
    enabled: canDelete,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchInterval: 5000,
    retry: false,
  });
  const count = live.data?.objectCount;
  const hasFiles = (count ?? 0) > 0;
  const form = useBucketForm(bucket);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState('');
  const [force, setForce] = useState(false);
  const { update, remove } = useBucketMutations(orgSlug, projectRef);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const result = form.read();
    if ('error' in result) return setError(result.error);
    setError(null);
    try {
      await update.mutateAsync({
        bucket: bucket.id,
        body: {
          public: result.values.public,
          sizeLimitBytes: result.values.sizeLimitBytes,
          maxFileSizeBytes: result.values.maxFileSizeBytes,
          allowedMimeTypes: result.values.allowedMimeTypes,
        },
      });
      toast.success('Bucket settings saved');
      onClose();
    } catch (failure) {
      setError(describeError(failure));
    }
  };

  const destroy = async () => {
    try {
      await remove.mutateAsync({ bucket: bucket.id, confirmName: confirm, force });
      toast.success(`Deleting “${bucket.name}”…`);
      onClose();
      onDeleted?.();
    } catch (failure) {
      toast.error(describeError(failure));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={save} className="flex flex-col gap-5">
        <DialogHeader>
          <DialogTitle>Bucket settings</DialogTitle>
          <DialogDescription>
            Changes to the size limit and file types apply to new uploads. Existing files stay.
          </DialogDescription>
        </DialogHeader>
        <fieldset disabled={!canWrite} className="contents">
          <BucketFields
            state={form.state}
            nameError={null}
            editableName={false}
            idPrefix={`settings-${bucket.id.slice(0, 8)}`}
          />
        </fieldset>
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
          {canWrite && (
            <Button type="submit" disabled={update.isPending}>
              {update.isPending && <Spinner label="Saving" />}
              Save changes
            </Button>
          )}
        </DialogFooter>
      </form>

      <AccessPolicies orgSlug={orgSlug} projectRef={projectRef} bucket={bucket.id} />

      {canDelete && (
        <section className="border-destructive/40 flex flex-col gap-3 rounded-lg border p-4">
          <h3 className="text-destructive text-sm font-semibold">Delete this bucket</h3>
          <p className="text-muted-foreground text-sm">
            This removes the bucket
            {count === undefined
              ? ' after verifying its current contents'
              : ` and its ${count} file(s)`}
            . It cannot be undone, and backups of the database do not contain these files.
          </p>
          {live.isFetching && (
            <p role="status" className="text-muted-foreground text-xs">
              Checking current file count...
            </p>
          )}
          {live.error && (
            <p role="alert" className="text-destructive text-sm">
              Could not verify the current file count.{' '}
              <button type="button" className="underline" onClick={() => void live.refetch()}>
                Retry
              </button>
            </p>
          )}
          {hasFiles && (
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={force}
                onChange={(event) => setForce(event.target.checked)}
                className="accent-primary mt-0.5 size-4"
              />
              <span>Delete it even though it still has files</span>
            </label>
          )}
          <div className="flex flex-col gap-2">
            <Label htmlFor={`delete-${bucket.id}`}>
              Type <span className="font-mono font-semibold">{bucket.name}</span> to confirm
            </Label>
            <Input
              id={`delete-${bucket.id}`}
              value={confirm}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setConfirm(event.target.value)}
            />
          </div>
          <Button
            type="button"
            variant="destructive"
            className="w-fit"
            disabled={
              confirm !== bucket.name ||
              remove.isPending ||
              count === undefined ||
              !!live.error ||
              (hasFiles && !force)
            }
            onClick={() => void destroy()}
          >
            {remove.isPending && <Spinner label="Deleting" />}
            Delete bucket
          </Button>
        </section>
      )}
    </div>
  );
}
