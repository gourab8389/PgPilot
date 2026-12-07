'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { AlertCircle, IconUsersPlus } from '@/components/icons';
import { Spinner } from '@/components/states/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { describeError } from '@/lib/api/describe-error';
import { invitationsApi } from '@/lib/api/endpoints';
import { isApiError } from '@/lib/api/errors';
import { useAcceptInvitation, useSession } from '@/lib/auth/session';
import { FormError } from './auth-card';
import { AuthStatus } from './auth-status';

function roleLabel(role: string): string {
  return role.charAt(0) + role.slice(1).toLowerCase();
}

function InvalidInvitation({ description }: { description: string }) {
  return (
    <AuthStatus
      tone="destructive"
      icon={<AlertCircle className="size-6" aria-hidden="true" />}
      title="This invitation is no longer valid"
      description={description}
    >
      <Button variant="outline" asChild>
        <Link href="/">Go to PG Pilot</Link>
      </Button>
    </AuthStatus>
  );
}

export function AcceptInvite() {
  const router = useRouter();
  const token = useSearchParams().get('token');
  const { user, isAuthenticated, isLoading: sessionLoading } = useSession();
  const accept = useAcceptInvitation();
  const preview = useQuery({
    queryKey: ['invitation-preview', token],
    queryFn: () => invitationsApi.preview(token ?? ''),
    enabled: !!token,
  });

  if (!token) {
    return (
      <InvalidInvitation description="The invitation link is incomplete. Ask for a new invitation." />
    );
  }
  if (preview.isPending) {
    return (
      <AuthStatus
        icon={<IconUsersPlus className="size-6" aria-hidden="true" />}
        title="Loading invitation"
        description={<Spinner label="Loading invitation" />}
      />
    );
  }
  if (preview.isError) {
    return (
      <InvalidInvitation
        description={
          isApiError(preview.error, 404) || isApiError(preview.error, 400)
            ? 'It may have expired, been revoked or already been accepted. Ask an admin to send a new one.'
            : describeError(preview.error)
        }
      />
    );
  }

  const invitation = preview.data;
  const returnTo = encodeURIComponent(`/accept-invite?token=${token}`);

  const onAccept = async () => {
    if (accept.isPending || accept.isSuccess) return;
    try {
      const result = await accept.mutateAsync(token);
      toast.success(`You joined ${result.organization.name}`);
      router.replace(`/dashboard/${result.organization.slug}`);
    } catch {
      // Rendered below.
    }
  };

  const acceptError = (() => {
    if (!accept.error) return null;
    if (isApiError(accept.error, 403)) {
      return `This invitation was sent to a different email address. You are signed in as ${user?.email ?? 'another account'}.`;
    }
    if (isApiError(accept.error, 410)) return 'This invitation has expired or was revoked.';
    return describeError(accept.error);
  })();

  return (
    <AuthStatus
      icon={<IconUsersPlus className="size-6" aria-hidden="true" />}
      title={`Join ${invitation.organizationName}`}
      description={
        <span className="flex flex-col items-center gap-2">
          <span>
            <strong className="text-foreground">{invitation.inviterName}</strong> invited you to
            join <strong className="text-foreground">{invitation.organizationName}</strong> on
            PG Pilot.
          </span>
          <Badge variant="secondary">Role: {roleLabel(invitation.role)}</Badge>
        </span>
      }
    >
      <FormError message={acceptError} />
      {sessionLoading ? (
        <Spinner className="justify-center" label="Checking your session" />
      ) : isAuthenticated ? (
        <>
          <Button onClick={onAccept} disabled={accept.isPending || accept.isSuccess}>
            {(accept.isPending || accept.isSuccess) && <Spinner label="Accepting" />}
            Accept invitation
          </Button>
          <p className="text-muted-foreground text-xs">Signed in as {user?.email}</p>
        </>
      ) : (
        <>
          <Button asChild>
            <Link href={`/login?returnTo=${returnTo}`}>Log in to accept</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href={`/signup?returnTo=${returnTo}`}>Create an account</Link>
          </Button>
        </>
      )}
    </AuthStatus>
  );
}
