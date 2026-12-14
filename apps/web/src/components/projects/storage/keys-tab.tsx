'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { AlertCircle, Check, Copy, IconKey, Plus, RefreshCw } from '@/components/icons';
import { ConfirmDialog } from '@/components/org/confirm-dialog';
import { Spinner } from '@/components/states/states';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
import type { CreatedStorageKey, StorageKey } from '@/lib/api/endpoints';
import { formatDateTime } from '@/lib/format';
import { useBuckets, useKeyMutations, useStorageKeys } from '@/lib/storage/queries';
import type { StorageKeyPermission, StorageKeyScope } from '@pg-pilot/types';

function CopyField({ label, value, secret = false }: { label: string; value: string; secret?: boolean }) {
  const [copied, setCopied] = useState(false);
  const id = `copy-${label.replace(/\W+/g, '-').toLowerCase()}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Could not copy. Select the text and copy it by hand.');
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          readOnly
          value={value}
          className="font-mono text-xs"
          data-secret={secret ? 'true' : undefined}
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button type="button" variant="outline" size="icon" aria-label={`Copy ${label}`} onClick={() => void copy()}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </Button>
      </div>
    </div>
  );
}

/** Access keys for S3 clients. The secret is shown once, right after creation. */
export function KeysTab({ orgSlug, projectRef }: { orgSlug: string; projectRef: string }) {
  const keys = useStorageKeys(orgSlug, projectRef);
  const { revoke } = useKeyMutations(orgSlug, projectRef);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedStorageKey | null>(null);
  const [revoking, setRevoking] = useState<StorageKey | null>(null);
  const buckets = useBuckets(orgSlug, projectRef);
  const nameOf = (id: string) => buckets.data?.find((bucket) => bucket.id === id)?.name ?? 'deleted bucket';

  const confirmRevoke = async () => {
    if (!revoking) return;
    try {
      await revoke.mutateAsync(revoking.id);
      toast.success(`Key “${revoking.name}” revoked. It stopped working immediately.`);
      setRevoking(null);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <Card className="shadow-card">
      <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1.5">
          <CardTitle>Access keys</CardTitle>
          <CardDescription>
            S3 compatible keys for your apps and tools. A key only reaches this project’s buckets.
          </CardDescription>
        </div>
        <Button onClick={() => setCreating(true)}>
          <Plus aria-hidden="true" />
          Create key
        </Button>
      </CardHeader>
      <CardContent>
        {keys.isPending && <Skeleton className="h-24 w-full" />}
        {keys.isError && (
          <Alert variant="destructive">
            <AlertTitle>Could not load keys</AlertTitle>
            <AlertDescription>
              {describeError(keys.error)}{' '}
              <Button variant="link" className="h-auto p-0" onClick={() => void keys.refetch()}>
                <RefreshCw aria-hidden="true" />
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {keys.data && keys.data.length === 0 && (
          <div className="text-muted-foreground flex flex-col items-center gap-2 py-8 text-center text-sm">
            <IconKey className="size-8" aria-hidden="true" />
            <p className="text-foreground font-medium">No keys yet</p>
            <p>Create one to use these buckets from your code or the AWS CLI.</p>
          </div>
        )}
        {keys.data && keys.data.length > 0 && (
          <Table aria-label="Access keys">
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Access</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Last used</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.data.map((key) => (
                <TableRow key={key.id}>
                  <TableCell>
                    <span className="font-medium">{key.name}</span>
                    <span className="text-muted-foreground block font-mono text-xs">
                      {key.accessKeyId}
                    </span>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">
                        {key.permission === 'READ_WRITE' ? 'Read and write' : 'Read only'}
                      </Badge>
                      {key.revokedAt && <Badge variant="destructive">Revoked</Badge>}
                    </div>
                    <span className="text-muted-foreground mt-1 block text-xs">
                      {key.scope === 'PROJECT_ALL'
                        ? 'All buckets of this project'
                        : key.bucketIds.map(nameOf).join(', ')}
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{formatDateTime(key.createdAt)}</TableCell>
                  <TableCell className="text-muted-foreground whitespace-nowrap">
                    {key.lastUsedAt ? formatDateTime(key.lastUsedAt) : 'Not tracked'}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end">
                      {!key.revokedAt && (
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Revoke ${key.name}`}
                          onClick={() => setRevoking(key)}
                        >
                          Revoke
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

      <CreateKeyDialog
        open={creating}
        onOpenChange={setCreating}
        orgSlug={orgSlug}
        projectRef={projectRef}
        onCreated={setCreated}
      />
      <SecretDialog created={created} onClose={() => setCreated(null)} />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={`Revoke “${revoking?.name ?? ''}”?`}
        description="Anything using this key stops working immediately. This cannot be undone."
        confirmLabel="Revoke key"
        destructive
        pending={revoke.isPending}
        onConfirm={() => void confirmRevoke()}
      />
    </Card>
  );
}

function CreateKeyDialog({
  open,
  onOpenChange,
  orgSlug,
  projectRef,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgSlug: string;
  projectRef: string;
  onCreated: (key: CreatedStorageKey) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        {open && (
          <CreateKeyForm
            orgSlug={orgSlug}
            projectRef={projectRef}
            onClose={() => onOpenChange(false)}
            onCreated={(key) => {
              onOpenChange(false);
              onCreated(key);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CreateKeyForm({
  orgSlug,
  projectRef,
  onClose,
  onCreated,
}: {
  orgSlug: string;
  projectRef: string;
  onClose: () => void;
  onCreated: (key: CreatedStorageKey) => void;
}) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<StorageKeyScope>('PROJECT_ALL');
  const [permission, setPermission] = useState<StorageKeyPermission>('READ_ONLY');
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const buckets = useBuckets(orgSlug, projectRef);
  const { create } = useKeyMutations(orgSlug, projectRef);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (scope === 'BUCKET_LIST' && picked.length === 0) {
      return setError('Choose at least one bucket.');
    }
    setError(null);
    try {
      const key = await create.mutateAsync({
        name: name.trim(),
        scope,
        permission,
        bucketIds: scope === 'BUCKET_LIST' ? picked : undefined,
      });
      onCreated(key);
    } catch (failure) {
      setError(describeError(failure));
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <DialogHeader>
        <DialogTitle>Create an access key</DialogTitle>
        <DialogDescription>
          You will see the secret once. Store it somewhere safe, like a password manager.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-2">
        <Label htmlFor="key-name">Name</Label>
        <Input
          id="key-name"
          value={name}
          maxLength={64}
          autoFocus
          autoComplete="off"
          placeholder="Production uploads"
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Which buckets</legend>
        <RadioGroup value={scope} onValueChange={(value) => setScope(value as StorageKeyScope)}>
          <div className="flex items-start gap-3">
            <RadioGroupItem value="PROJECT_ALL" id="scope-all" className="mt-1" />
            <Label htmlFor="scope-all" className="flex flex-col items-start gap-0.5">
              All buckets
              <span className="text-muted-foreground font-normal">
                Includes buckets you create later.
              </span>
            </Label>
          </div>
          <div className="flex items-start gap-3">
            <RadioGroupItem value="BUCKET_LIST" id="scope-some" className="mt-1" />
            <Label htmlFor="scope-some" className="flex flex-col items-start gap-0.5">
              Only the buckets I choose
            </Label>
          </div>
        </RadioGroup>
        {scope === 'BUCKET_LIST' && (
          <div className="ml-7 flex flex-col gap-1.5" role="group" aria-label="Buckets">
            {buckets.data?.map((bucket) => (
              <label key={bucket.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="accent-primary size-4"
                  checked={picked.includes(bucket.id)}
                  onChange={(event) =>
                    setPicked((list) =>
                      event.target.checked ? [...list, bucket.id] : list.filter((id) => id !== bucket.id),
                    )
                  }
                />
                {bucket.name}
              </label>
            ))}
            {buckets.data?.length === 0 && (
              <p className="text-muted-foreground text-sm">Create a bucket first.</p>
            )}
          </div>
        )}
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">What it may do</legend>
        <RadioGroup
          value={permission}
          onValueChange={(value) => setPermission(value as StorageKeyPermission)}
        >
          <div className="flex items-center gap-3">
            <RadioGroupItem value="READ_ONLY" id="perm-read" />
            <Label htmlFor="perm-read">Read only</Label>
          </div>
          <div className="flex items-center gap-3">
            <RadioGroupItem value="READ_WRITE" id="perm-write" />
            <Label htmlFor="perm-write">Read and write</Label>
          </div>
        </RadioGroup>
      </fieldset>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={name.trim() === '' || create.isPending}>
          {create.isPending && <Spinner label="Creating" />}
          Create key
        </Button>
      </DialogFooter>
    </form>
  );
}

/** The one time the secret is visible. Closing asks for nothing, but says it is gone. */
function SecretDialog({ created, onClose }: { created: CreatedStorageKey | null; onClose: () => void }) {
  return (
    <Dialog open={created !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {created && (
          <div className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>Key “{created.name}” created</DialogTitle>
              <DialogDescription>Use these values in any S3 client.</DialogDescription>
            </DialogHeader>
            <Alert variant="destructive">
              <AlertCircle aria-hidden="true" />
              <AlertTitle>You won’t see this secret again</AlertTitle>
              <AlertDescription>
                Copy it now. If you lose it, revoke this key and create a new one.
              </AlertDescription>
            </Alert>
            <CopyField label="Endpoint" value={created.endpoint} />
            <CopyField label="Region" value={created.region} />
            <CopyField label="Access key ID" value={created.accessKeyId} />
            <CopyField label="Secret access key" value={created.secretAccessKey} secret />
            <DialogFooter>
              <Button onClick={onClose}>I’ve saved the secret</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
