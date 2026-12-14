'use client';

import { assignableRoles, removalViolation, type OrgRole } from '@pg-pilot/types';
import { useState } from 'react';
import { toast } from 'sonner';
import { roleLabel } from '@/components/dashboard/role';
import { IconUsers, UserMinus } from '@/components/icons';
import { StatePanel, Spinner } from '@/components/states/states';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
import type { Member } from '@/lib/api/endpoints';
import { formatDate } from '@/lib/format';
import { initials } from '@/lib/format';
import { useChangeRole, useMembers, useRemoveMember } from '@/lib/orgs/queries';
import { ConfirmDialog } from './confirm-dialog';
import { RoleBadge } from './role-badge';

interface MemberActions {
  roles: OrgRole[];
  canRemove: boolean;
}

function RoleControl({
  member,
  actions,
  onChange,
}: {
  member: Member;
  actions: MemberActions;
  onChange: (role: OrgRole) => void;
}) {
  if (actions.roles.length === 0) return <RoleBadge role={member.role} />;
  return (
    <Select value={member.role} onValueChange={(value) => onChange(value as OrgRole)}>
      <SelectTrigger size="sm" className="w-32" aria-label={`Role for ${member.name}`}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {[member.role, ...actions.roles].map((role) => (
          <SelectItem key={role} value={role}>
            {roleLabel(role)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function MemberIdentity({ member, isYou }: { member: Member; isYou: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar className="size-8">
        <AvatarFallback className="bg-accent text-primary text-xs font-medium">
          {initials(member.name)}
        </AvatarFallback>
      </Avatar>
      <div className="flex min-w-0 flex-col">
        <span className="truncate font-medium">
          {member.name}
          {isYou && <span className="text-muted-foreground font-normal"> (you)</span>}
        </span>
        <span className="text-muted-foreground truncate text-sm">{member.email}</span>
      </div>
    </div>
  );
}

/** Members with role and removal controls limited to what the caller may do. */
export function MembersList({
  orgSlug,
  currentUserId,
  currentRole,
}: {
  orgSlug: string;
  currentUserId: string;
  currentRole: OrgRole;
}) {
  const members = useMembers(orgSlug);
  const changeRole = useChangeRole(orgSlug);
  const removeMember = useRemoveMember(orgSlug);
  const [removing, setRemoving] = useState<Member | null>(null);

  const all = members.data?.pages.flatMap((page) => page.items) ?? [];
  // Counted from the loaded pages; the API re-checks the "last owner" rule regardless.
  const ownerCount = all.filter((m) => m.role === 'OWNER').length;
  const actor = { userId: currentUserId, role: currentRole };
  const actionsFor = (member: Member): MemberActions => ({
    roles: assignableRoles({ actor, target: member, ownerCount }),
    canRemove: removalViolation({ actor, target: member, ownerCount }) === null,
  });

  const onRoleChange = async (member: Member, role: OrgRole) => {
    try {
      await changeRole.mutateAsync({ userId: member.userId, role });
      toast.success(`${member.name} is now ${roleLabel(role).toLowerCase()}`);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  const onRemove = async () => {
    if (!removing) return;
    try {
      await removeMember.mutateAsync(removing.userId);
      toast.success(`Removed ${removing.name}`);
      setRemoving(null);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  if (members.isPending) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <span className="sr-only">Loading members</span>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-14 w-full" />
        ))}
      </div>
    );
  }
  if (members.isError) {
    return <StatePanel title="Could not load members" description={describeError(members.error)} />;
  }
  if (all.length === 0) {
    return (
      <StatePanel
        icon={<IconUsers className="size-6" aria-hidden="true" />}
        title="No members yet"
        description="Invite teammates to collaborate in this organization."
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Desktop: table */}
      <div className="hidden rounded-lg border md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Member</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Joined</TableHead>
              <TableHead className="w-12">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {all.map((member) => {
              const actions = actionsFor(member);
              return (
                <TableRow key={member.userId}>
                  <TableCell>
                    <MemberIdentity member={member} isYou={member.userId === currentUserId} />
                  </TableCell>
                  <TableCell>
                    <RoleControl
                      member={member}
                      actions={actions}
                      onChange={(r) => onRoleChange(member, r)}
                    />
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatDate(member.joinedAt)}
                  </TableCell>
                  <TableCell>
                    {actions.canRemove && (
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove ${member.name}`}
                        onClick={() => setRemoving(member)}
                      >
                        <UserMinus aria-hidden="true" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {/* Mobile: cards */}
      <ul className="flex flex-col gap-3 md:hidden">
        {all.map((member) => {
          const actions = actionsFor(member);
          return (
            <li key={member.userId} className="bg-card flex flex-col gap-3 rounded-lg border p-4">
              <MemberIdentity member={member} isYou={member.userId === currentUserId} />
              <div className="flex items-center justify-between gap-2">
                <RoleControl
                  member={member}
                  actions={actions}
                  onChange={(r) => onRoleChange(member, r)}
                />
                <span className="text-muted-foreground text-xs">
                  Joined {formatDate(member.joinedAt)}
                </span>
              </div>
              {actions.canRemove && (
                <Button variant="outline" size="sm" onClick={() => setRemoving(member)}>
                  <UserMinus aria-hidden="true" />
                  Remove
                </Button>
              )}
            </li>
          );
        })}
      </ul>

      {members.hasNextPage && (
        <Button
          variant="outline"
          className="self-center"
          onClick={() => members.fetchNextPage()}
          disabled={members.isFetchingNextPage}
        >
          {members.isFetchingNextPage && <Spinner label="Loading" />}
          Load more
        </Button>
      )}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.name ?? 'member'}?`}
        description={`${removing?.email ?? ''} will lose access to this organization and its projects.`}
        confirmLabel="Remove member"
        destructive
        pending={removeMember.isPending}
        onConfirm={onRemove}
      />
    </div>
  );
}
