'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { IconUsersPlus, RefreshCw, Trash2 } from '@/components/icons';
import { StatePanel } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { describeError } from '@/lib/api/describe-error';
import type { OrgInvitation } from '@/lib/api/endpoints';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { useInvitations, useResendInvitation, useRevokeInvitation } from '@/lib/orgs/queries';
import { ConfirmDialog } from './confirm-dialog';
import { RoleBadge } from './role-badge';

function Expiry({ invitation }: { invitation: OrgInvitation }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time
          dateTime={invitation.expiresAt}
          className="text-muted-foreground cursor-default text-sm"
          tabIndex={0}
        >
          Expires {formatRelativeTime(invitation.expiresAt)}
        </time>
      </TooltipTrigger>
      <TooltipContent>{formatDateTime(invitation.expiresAt)}</TooltipContent>
    </Tooltip>
  );
}

/** Pending invitations with resend and revoke. */
export function InvitationsList({ orgSlug }: { orgSlug: string }) {
  const invitations = useInvitations(orgSlug);
  const resend = useResendInvitation(orgSlug);
  const revoke = useRevokeInvitation(orgSlug);
  const [revoking, setRevoking] = useState<OrgInvitation | null>(null);

  const onResend = async (invitation: OrgInvitation) => {
    try {
      await resend.mutateAsync(invitation.id);
      toast.success(`New invitation sent to ${invitation.email}`);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  const onRevoke = () => {
    if (!revoking) return;
    const target = revoking;
    setRevoking(null);
    // Optimistic: the row disappears right away and comes back if the request fails.
    revoke.mutate(target.id, {
      onSuccess: () => toast.success(`Revoked the invitation for ${target.email}`),
      onError: (error) => toast.error(describeError(error)),
    });
  };

  if (invitations.isPending) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <span className="sr-only">Loading invitations</span>
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }
  if (invitations.isError) {
    return (
      <StatePanel
        title="Could not load invitations"
        description={describeError(invitations.error)}
      />
    );
  }
  if (invitations.data.length === 0) {
    return (
      <StatePanel
        icon={<IconUsersPlus className="size-6" aria-hidden="true" />}
        title="No pending invitations"
        description="Invitations you send appear here until they are accepted, revoked or expire."
      />
    );
  }

  const actions = (invitation: OrgInvitation) => (
    <div className="flex gap-1">
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Resend invitation to ${invitation.email}`}
        disabled={resend.isPending}
        onClick={() => onResend(invitation)}
      >
        <RefreshCw aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Revoke invitation to ${invitation.email}`}
        onClick={() => setRevoking(invitation)}
      >
        <Trash2 aria-hidden="true" />
      </Button>
    </div>
  );

  return (
    <>
      <div className="hidden rounded-lg border md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Email</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Invited by</TableHead>
              <TableHead>Expiry</TableHead>
              <TableHead className="w-24">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {invitations.data.map((invitation) => (
              <TableRow key={invitation.id}>
                <TableCell className="font-medium">{invitation.email}</TableCell>
                <TableCell>
                  <RoleBadge role={invitation.role} />
                </TableCell>
                <TableCell className="text-muted-foreground">{invitation.invitedBy.name}</TableCell>
                <TableCell>
                  <Expiry invitation={invitation} />
                </TableCell>
                <TableCell>{actions(invitation)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 md:hidden">
        {invitations.data.map((invitation) => (
          <li key={invitation.id} className="bg-card flex flex-col gap-2 rounded-lg border p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium">{invitation.email}</span>
              <RoleBadge role={invitation.role} />
            </div>
            <Expiry invitation={invitation} />
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground text-xs">By {invitation.invitedBy.name}</span>
              {actions(invitation)}
            </div>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title="Revoke invitation?"
        description={`The link sent to ${revoking?.email ?? ''} will stop working.`}
        confirmLabel="Revoke invitation"
        destructive
        onConfirm={onRevoke}
      />
    </>
  );
}
