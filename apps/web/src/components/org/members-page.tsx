'use client';

import { useState } from 'react';
import { IconUsersPlus } from '@/components/icons';
import { PageSkeleton, StatePanel } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useSession } from '@/lib/auth/session';
import { useOrgAccess } from '@/lib/orgs/queries';
import { InvitationsList } from './invitations-list';
import { InviteDialog } from './invite-dialog';
import { MembersList } from './members-list';

export function MembersPage({ orgSlug }: { orgSlug: string }) {
  const { org, role, can, isLoading } = useOrgAccess(orgSlug);
  const { user } = useSession();
  const [inviting, setInviting] = useState(false);

  if (isLoading || !org || !role || !user) return <PageSkeleton />;
  if (!can('member.read')) {
    return <StatePanel title="No access" description="Your role cannot view members." />;
  }

  const isTeam = org.type === 'TEAM';
  const canInvite = isTeam && can('member.invite');
  const canManageInvitations = isTeam && can('invitation.manage');

  const members = <MembersList orgSlug={orgSlug} currentUserId={user.id} currentRole={role} />;

  return (
    <div className="max-w-content mx-auto flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Members</h1>
          <p className="text-muted-foreground">
            {isTeam
              ? `People with access to ${org.name}.`
              : 'Personal workspaces have a single member. Create a team organization to collaborate.'}
          </p>
        </div>
        {canInvite && (
          <Button onClick={() => setInviting(true)}>
            <IconUsersPlus aria-hidden="true" />
            Invite member
          </Button>
        )}
      </div>

      {canManageInvitations ? (
        <Tabs defaultValue="members">
          <TabsList>
            <TabsTrigger value="members">Members</TabsTrigger>
            <TabsTrigger value="invitations">Invitations</TabsTrigger>
          </TabsList>
          <TabsContent value="members" className="pt-2">
            {members}
          </TabsContent>
          <TabsContent value="invitations" className="pt-2">
            <InvitationsList orgSlug={orgSlug} />
          </TabsContent>
        </Tabs>
      ) : (
        members
      )}

      {canInvite && (
        <InviteDialog
          orgSlug={orgSlug}
          currentRole={role}
          open={inviting}
          onOpenChange={setInviting}
        />
      )}
    </div>
  );
}
