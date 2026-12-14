'use client';

import { useState } from 'react';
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
import { describeError } from '@/lib/api/describe-error';
import { useBucketMutations } from '@/lib/storage/queries';
import { BucketFields, useBucketForm } from './bucket-form';

export function CreateBucketDialog({
  open,
  onOpenChange,
  orgSlug,
  projectRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgSlug: string;
  projectRef: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        {/* Remounted on open so the form always starts empty. */}
        {open && (
          <CreateForm
            orgSlug={orgSlug}
            projectRef={projectRef}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CreateForm({
  orgSlug,
  projectRef,
  onDone,
}: {
  orgSlug: string;
  projectRef: string;
  onDone: () => void;
}) {
  const form = useBucketForm();
  const [error, setError] = useState<string | null>(null);
  const { create } = useBucketMutations(orgSlug, projectRef);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const result = form.read();
    if ('error' in result) return setError(result.error);
    setError(null);
    try {
      await create.mutateAsync({
        name: result.values.name,
        public: result.values.public,
        sizeLimitBytes: result.values.sizeLimitBytes,
        maxFileSizeBytes: result.values.maxFileSizeBytes,
        allowedMimeTypes: result.values.allowedMimeTypes,
      });
      toast.success(`Bucket “${result.values.name}” created`);
      onDone();
    } catch (failure) {
      setError(describeError(failure));
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <DialogHeader>
        <DialogTitle>Create a bucket</DialogTitle>
        <DialogDescription>
          A bucket holds files for one purpose, like avatars or uploads. It is private unless you
          make it public.
        </DialogDescription>
      </DialogHeader>
      <BucketFields
        state={form.state}
        nameError={form.nameError}
        editableName
        idPrefix="create-bucket"
      />
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!form.ready || create.isPending}>
          {create.isPending && <Spinner label="Creating" />}
          Create bucket
        </Button>
      </DialogFooter>
    </form>
  );
}
