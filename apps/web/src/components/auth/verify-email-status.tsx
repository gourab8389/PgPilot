'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { AlertCircle, CheckCircle2, IconMailCheck } from '@/components/icons';
import { Spinner } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import { describeError } from '@/lib/api/describe-error';
import { isApiError } from '@/lib/api/errors';
import { useResendVerification, useSession, useVerifyEmail } from '@/lib/auth/session';
import { AuthStatus } from './auth-status';

/** Tokens already submitted in this page load; survives strict-mode remounts. */
const submittedTokens = new Set<string>();

function ResendButton() {
  const resend = useResendVerification();
  const onClick = async () => {
    try {
      await resend.mutateAsync();
      toast.success('Verification email sent', { description: 'Check your inbox for a new link.' });
    } catch (err) {
      if (isApiError(err, 409)) toast.info('Your email address is already verified.');
      else toast.error(describeError(err));
    }
  };
  return (
    <Button onClick={onClick} disabled={resend.isPending}>
      {resend.isPending && <Spinner label="Sending" />}
      Send a new link
    </Button>
  );
}

export function VerifyEmailStatus() {
  const token = useSearchParams().get('token');
  const verify = useVerifyEmail();
  const { isAuthenticated, isVerified } = useSession();
  const started = useRef(false);

  useEffect(() => {
    // Verify exactly once, even when React strict mode runs effects twice.
    if (!token || started.current || submittedTokens.has(token)) return;
    started.current = true;
    submittedTokens.add(token);
    verify.mutate({ token });
  }, [token, verify]);

  const continueHref = isAuthenticated ? '/dashboard' : '/login';
  const continueLabel = isAuthenticated ? 'Go to dashboard' : 'Log in';

  if (verify.isSuccess) {
    return (
      <AuthStatus
        icon={<CheckCircle2 className="size-6" aria-hidden="true" />}
        title="Email verified"
        description="Thanks for confirming your email address. You are all set."
      >
        <Button asChild>
          <Link href={continueHref}>{continueLabel}</Link>
        </Button>
      </AuthStatus>
    );
  }

  if (token && !verify.isError) {
    return (
      <AuthStatus
        icon={<IconMailCheck className="size-6" aria-hidden="true" />}
        title="Verifying your email"
        description={<Spinner label="Verifying" />}
      />
    );
  }

  // No token, or the API rejected it: unknown, already used and expired look the same.
  const invalidLink = !token || isApiError(verify.error, 400);
  return (
    <AuthStatus
      tone="destructive"
      icon={<AlertCircle className="size-6" aria-hidden="true" />}
      title={invalidLink ? 'This link is invalid or has expired' : 'We could not verify your email'}
      description={
        invalidLink
          ? 'Verification links work once and expire after 24 hours.'
          : describeError(verify.error)
      }
    >
      {isAuthenticated && !isVerified ? (
        <ResendButton />
      ) : (
        !isAuthenticated && (
          <p className="text-muted-foreground text-sm">
            Log in to request a new verification link.
          </p>
        )
      )}
      <Button variant="outline" asChild>
        <Link href={continueHref}>{continueLabel}</Link>
      </Button>
    </AuthStatus>
  );
}
