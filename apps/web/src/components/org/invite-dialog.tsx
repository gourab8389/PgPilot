'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { invitableRoles, type OrgRole } from '@pg-pilot/types';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { FormError } from '@/components/auth/auth-card';
import { roleLabel } from '@/components/dashboard/role';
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
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { describeError, isVerificationRequired } from '@/lib/api/describe-error';
import { useSession } from '@/lib/auth/session';
import { useInvite } from '@/lib/orgs/queries';
import { VerifyEmailNotice } from './verify-email-notice';

const ROLE_HINTS: Partial<Record<OrgRole, string>> = {
  ADMIN: 'Manage members, invitations, settings and all projects.',
  DEVELOPER: 'Create and update projects and run queries.',
  VIEWER: 'Read-only access to projects and members.',
};

const schema = z.object({
  email: z
    .string()
    .trim()
    .min(1, 'Enter an email address')
    .pipe(z.email('Enter a valid email address')),
  role: z.enum(['ADMIN', 'DEVELOPER', 'VIEWER']),
});
type Values = z.infer<typeof schema>;

export function InviteDialog({
  orgSlug,
  currentRole,
  open,
  onOpenChange,
}: {
  orgSlug: string;
  currentRole: OrgRole;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { isVerified } = useSession();
  const invite = useInvite(orgSlug);
  const roles = invitableRoles(currentRole);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', role: 'DEVELOPER' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    if (invite.isPending) return;
    try {
      await invite.mutateAsync(values);
      toast.success(`Invitation sent to ${values.email}`);
      form.reset();
      onOpenChange(false);
    } catch (error) {
      // 429 (20 per minute) and 409 (already a member / invited / 50 pending) read naturally.
      if (!isVerificationRequired(error)) form.setError('root', { message: describeError(error) });
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (invite.isPending) return;
        if (!next) form.reset();
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite a member</DialogTitle>
          <DialogDescription>
            They will get an email with a link that is valid for 7 days.
          </DialogDescription>
        </DialogHeader>
        {(!isVerified || isVerificationRequired(invite.error)) && (
          <VerifyEmailNotice action="invite members" />
        )}
        <FormError message={form.formState.errors.root?.message ?? null} />
        <Form {...form}>
          <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Email</FormLabel>
                  <FormControl>
                    <Input
                      type="email"
                      autoComplete="off"
                      placeholder="teammate@company.com"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Role</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {roles.map((role) => (
                        <SelectItem key={role} value={role}>
                          {roleLabel(role)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormDescription>{ROLE_HINTS[field.value]}</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={invite.isPending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={invite.isPending || !isVerified}>
                {invite.isPending && <Spinner label="Sending" />}
                Send invitation
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
