'use client';

import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { IconMailCheck } from '@/components/icons';
import { Spinner } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import { describeError } from '@/lib/api/describe-error';
import { isApiError } from '@/lib/api/errors';
import { queryKeys, useResendVerification } from '@/lib/auth/session';

/** Shown until the signed-in user verifies their email address. */
export function VerifyEmailBanner({ email }: { email: string }) {
  const queryClient = useQueryClient();
  const resend = useResendVerification();

  const onResend = async () => {
    try {
      await resend.mutateAsync();
      toast.success('Verification email sent', { description: `Check ${email} for a new link.` });
    } catch (error) {
      if (isApiError(error, 409)) {
        toast.info('Your email address is already verified.');
        await queryClient.invalidateQueries({ queryKey: queryKeys.me });
      } else {
        // 429 (3 per minute) becomes "Too many attempts. Please try again in N seconds."
        toast.error(describeError(error));
      }
    }
  };

  return (
    <div
      role="region"
      aria-label="Email verification"
      className="bg-accent text-accent-foreground flex flex-col gap-3 border-b px-4 py-3 text-sm sm:flex-row sm:items-center sm:px-6"
    >
      <IconMailCheck className="text-primary hidden size-5 shrink-0 sm:block" aria-hidden="true" />
      <p className="flex-1">
        <strong className="font-medium">Verify your email address.</strong> We sent a link to{' '}
        <span className="font-medium">{email}</span>.
      </p>
      <Button size="sm" variant="outline" onClick={onResend} disabled={resend.isPending}>
        {resend.isPending && <Spinner label="Sending" />}
        Resend email
      </Button>
    </div>
  );
}
