'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { MAX_SLUG_LENGTH } from '@pg-pilot/types';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { FormError } from '@/components/auth/auth-card';
import { SLUG_PATTERN } from '@/components/dashboard/create-org-dialog';
import { IconAlertTriangle, IconUser } from '@/components/icons';
import { PageSkeleton, Spinner } from '@/components/states/states';
import { Alert, AlertDescription } from '@/components/ui/alert';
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
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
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
import { isApiError } from '@/lib/api/errors';
import type { OrgDetail } from '@/lib/api/endpoints';
import { useSession } from '@/lib/auth/session';
import {
  useDeleteOrg,
  useLeaveOrg,
  useMembers,
  useOrgAccess,
  useTransferOwnership,
  useUpdateOrg,
} from '@/lib/orgs/queries';
import { ConfirmDialog } from './confirm-dialog';

const schema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(100, 'Name is too long'),
  slug: z
    .string()
    .trim()
    .min(3, 'Use at least 3 characters')
    .max(MAX_SLUG_LENGTH, `Use at most ${MAX_SLUG_LENGTH} characters`)
    .regex(SLUG_PATTERN, 'Use lowercase letters, digits and single hyphens'),
});
type Values = z.infer<typeof schema>;

function GeneralSettings({ org, canEdit }: { org: OrgDetail; canEdit: boolean }) {
  const router = useRouter();
  const update = useUpdateOrg(org.slug);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    values: { name: org.name, slug: org.slug },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    if (update.isPending) return;
    const body = {
      ...(values.name !== org.name ? { name: values.name } : {}),
      ...(values.slug !== org.slug ? { slug: values.slug } : {}),
    };
    if (!body.name && !body.slug) return;
    try {
      const updated = await update.mutateAsync(body);
      toast.success('Organization updated');
      if (updated.slug !== org.slug) router.replace(`/dashboard/${updated.slug}/settings`);
    } catch (error) {
      if (isApiError(error, 409)) {
        form.setError('slug', { message: 'This slug is already taken. Try another one.' });
      } else {
        form.setError('root', { message: describeError(error) });
      }
    }
  });

  return (
    <Card className="shadow-card">
      <CardHeader>
        <CardTitle>General</CardTitle>
        <CardDescription>
          {canEdit
            ? 'The organization name and the slug used in its URLs.'
            : 'Only owners and admins can change these settings.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <FormError message={form.formState.errors.root?.message ?? null} />
        <Form {...form}>
          <form onSubmit={onSubmit} noValidate className="grid max-w-xl gap-4">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input disabled={!canEdit} autoComplete="organization" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="slug"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Slug</FormLabel>
                  <FormControl>
                    <Input disabled={!canEdit} autoComplete="off" spellCheck={false} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {canEdit && (
              <div>
                <Button type="submit" disabled={update.isPending || !form.formState.isDirty}>
                  {update.isPending && <Spinner label="Saving" />}
                  Save changes
                </Button>
              </div>
            )}
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}

function TransferOwnershipDialog({
  org,
  currentUserId,
  open,
  onOpenChange,
}: {
  org: OrgDetail;
  currentUserId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const members = useMembers(org.slug, open);
  const transfer = useTransferOwnership(org.slug);
  const [newOwner, setNewOwner] = useState('');
  const candidates = (members.data?.pages.flatMap((p) => p.items) ?? []).filter(
    (m) => m.userId !== currentUserId && m.role !== 'OWNER',
  );

  const onConfirm = async () => {
    try {
      await transfer.mutateAsync(newOwner);
      toast.success('Ownership transferred. You are now an admin.');
      onOpenChange(false);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !transfer.isPending && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Transfer ownership</DialogTitle>
          <DialogDescription>
            The new owner gets full control of {org.name}. You will become an admin.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="new-owner">New owner</Label>
          <Select value={newOwner} onValueChange={setNewOwner}>
            <SelectTrigger id="new-owner" className="w-full">
              <SelectValue
                placeholder={members.isPending ? 'Loading members…' : 'Choose a member'}
              />
            </SelectTrigger>
            <SelectContent>
              {candidates.map((m) => (
                <SelectItem key={m.userId} value={m.userId}>
                  {m.name} ({m.email})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!members.isPending && candidates.length === 0 && (
            <p className="text-muted-foreground text-sm">
              Invite someone first: there are no other members who could become the owner.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={transfer.isPending}
          >
            Cancel
          </Button>
          <Button onClick={onConfirm} disabled={!newOwner || transfer.isPending}>
            {transfer.isPending && <Spinner label="Transferring" />}
            Transfer ownership
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DangerRow({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-col gap-1">
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground text-sm">{description}</p>
      </div>
      {action}
    </div>
  );
}

function DangerZone({ org, currentUserId }: { org: OrgDetail; currentUserId: string }) {
  const router = useRouter();
  const { can } = useOrgAccess(org.slug);
  const remove = useDeleteOrg(org.slug);
  const leave = useLeaveOrg(org.slug);
  const [dialog, setDialog] = useState<'transfer' | 'delete' | 'leave' | null>(null);

  if (org.type === 'PERSONAL') {
    return (
      <Alert>
        <IconUser aria-hidden="true" />
        <AlertDescription>
          This is your personal workspace. It cannot be deleted, transferred or left, and it cannot
          have other members. Create a team organization to collaborate.
        </AlertDescription>
      </Alert>
    );
  }

  const onDelete = async (confirmName: string) => {
    try {
      await remove.mutateAsync(confirmName);
      toast.success(`Deleted ${org.name}`);
      router.replace('/dashboard');
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  const onLeave = async () => {
    try {
      await leave.mutateAsync();
      toast.success(`You left ${org.name}`);
      router.replace('/dashboard');
    } catch (error) {
      setDialog(null);
      toast.error(describeError(error));
    }
  };

  return (
    <Card className="border-destructive/40 shadow-card">
      <CardHeader>
        <CardTitle className="text-destructive flex items-center gap-2">
          <IconAlertTriangle className="size-5" aria-hidden="true" />
          Danger zone
        </CardTitle>
        <CardDescription>These actions are hard or impossible to undo.</CardDescription>
      </CardHeader>
      <CardContent className="divide-y">
        {can('org.transfer') && (
          <DangerRow
            title="Transfer ownership"
            description="Make another member the owner. You will become an admin."
            action={
              <Button variant="outline" onClick={() => setDialog('transfer')}>
                Transfer
              </Button>
            }
          />
        )}
        <DangerRow
          title="Leave organization"
          description="You will lose access to its projects. The last owner cannot leave."
          action={
            <Button variant="outline" onClick={() => setDialog('leave')}>
              Leave
            </Button>
          }
        />
        {can('org.delete') && (
          <DangerRow
            title="Delete organization"
            description="Deletes the organization for every member and revokes pending invitations."
            action={
              <Button variant="destructive" onClick={() => setDialog('delete')}>
                Delete organization
              </Button>
            }
          />
        )}
      </CardContent>

      <TransferOwnershipDialog
        org={org}
        currentUserId={currentUserId}
        open={dialog === 'transfer'}
        onOpenChange={(open) => setDialog(open ? 'transfer' : null)}
      />
      <ConfirmDialog
        open={dialog === 'leave'}
        onOpenChange={(open) => setDialog(open ? 'leave' : null)}
        title={`Leave ${org.name}?`}
        description="You will need a new invitation to rejoin."
        confirmLabel="Leave organization"
        destructive
        pending={leave.isPending}
        onConfirm={onLeave}
      />
      <ConfirmDialog
        open={dialog === 'delete'}
        onOpenChange={(open) => setDialog(open ? 'delete' : null)}
        title={`Delete ${org.name}?`}
        description="All members lose access immediately. This cannot be undone."
        confirmLabel="Delete organization"
        confirmText={org.name}
        destructive
        pending={remove.isPending}
        onConfirm={() => onDelete(org.name)}
      />
    </Card>
  );
}

export function OrgSettings({ orgSlug }: { orgSlug: string }) {
  const { org, can, isLoading } = useOrgAccess(orgSlug);
  const { user } = useSession();
  if (isLoading || !org || !user) return <PageSkeleton />;

  return (
    <div className="max-w-content mx-auto flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-muted-foreground">Manage {org.name}.</p>
      </div>
      <GeneralSettings org={org} canEdit={can('org.update')} />
      <DangerZone org={org} currentUserId={user.id} />
    </div>
  );
}
