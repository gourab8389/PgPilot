'use client';

import { BACKUP_FORMAT_LABELS, type BackupFormat, type BackupType } from '@pg-pilot/types';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { describeError } from '@/lib/api/describe-error';
import { useBackupMutations } from '@/lib/backups/queries';

/** What to back up and in which file format. Full and custom are the defaults. */
export function CreateBackupDialog({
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
      <DialogContent className="sm:max-w-md">
        <CreateForm orgSlug={orgSlug} projectRef={projectRef} onDone={() => onOpenChange(false)} />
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
  const [type, setType] = useState<BackupType>('FULL');
  const [format, setFormat] = useState<BackupFormat>('CUSTOM');
  const { create } = useBackupMutations(orgSlug, projectRef);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      await create.mutateAsync({ type, format });
      toast.success('Backup started. It appears in the list below.');
      onDone();
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <DialogHeader>
        <DialogTitle>Create a backup</DialogTitle>
        <DialogDescription>
          A backup is a complete, encrypted copy of your database that you can restore into a new
          project.
        </DialogDescription>
      </DialogHeader>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">What to include</legend>
        <RadioGroup value={type} onValueChange={(value) => setType(value as BackupType)}>
          <div className="flex items-start gap-3">
            <RadioGroupItem value="FULL" id="backup-type-full" className="mt-1" />
            <Label htmlFor="backup-type-full" className="flex flex-col items-start gap-0.5">
              Full backup (recommended)
              <span className="text-muted-foreground text-xs font-normal">
                All tables, data, indexes and functions.
              </span>
            </Label>
          </div>
          <div className="flex items-start gap-3">
            <RadioGroupItem value="SCHEMA_ONLY" id="backup-type-schema" className="mt-1" />
            <Label htmlFor="backup-type-schema" className="flex flex-col items-start gap-0.5">
              Schema only
              <span className="text-muted-foreground text-xs font-normal">
                Structure without rows. Small and quick; not enough to recover your data.
              </span>
            </Label>
          </div>
        </RadioGroup>
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">File format</legend>
        <RadioGroup value={format} onValueChange={(value) => setFormat(value as BackupFormat)}>
          {(['CUSTOM', 'SQL'] as const).map((value) => (
            <div key={value} className="flex items-center gap-3">
              <RadioGroupItem value={value} id={`backup-format-${value}`} />
              <Label htmlFor={`backup-format-${value}`}>{BACKUP_FORMAT_LABELS[value]}</Label>
            </div>
          ))}
        </RadioGroup>
      </fieldset>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={create.isPending}>
          Create backup
        </Button>
      </DialogFooter>
    </form>
  );
}
