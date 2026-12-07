'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { AlertCircle } from '@/components/icons';
import { Spinner } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { describeError } from '@/lib/api/describe-error';
import { isApiError } from '@/lib/api/errors';
import { resetPasswordSchema, type ResetPasswordValues } from '@/lib/auth/schemas';
import { useResetPassword } from '@/lib/auth/session';
import { AuthCard, FormError } from './auth-card';
import { AuthStatus } from './auth-status';
import { PasswordInput } from './password-input';
import { PasswordStrengthMeter } from './password-strength-meter';

/** The API answers 400 with this message for unknown, used or expired tokens. */
const INVALID_TOKEN_MESSAGE = 'Invalid or expired token';

function InvalidLink() {
  return (
    <AuthStatus
      tone="destructive"
      icon={<AlertCircle className="size-6" aria-hidden="true" />}
      title="This reset link is invalid or has expired"
      description="Reset links work once and expire after 1 hour. Request a new one to continue."
    >
      <Button asChild>
        <Link href="/forgot-password">Request a new link</Link>
      </Button>
    </AuthStatus>
  );
}

export function ResetPasswordForm() {
  const router = useRouter();
  const token = useSearchParams().get('token');
  const reset = useResetPassword();
  const [invalidToken, setInvalidToken] = useState(false);
  const form = useForm<ResetPasswordValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { password: '', confirmPassword: '' },
  });
  const password = useWatch({ control: form.control, name: 'password' });
  const busy = reset.isPending || reset.isSuccess;

  if (!token || invalidToken) return <InvalidLink />;

  const onSubmit = form.handleSubmit(async ({ password: newPassword }) => {
    if (busy) return;
    try {
      await reset.mutateAsync({ token, newPassword });
      toast.success('Password updated', { description: 'Log in with your new password.' });
      router.replace('/login');
    } catch (err) {
      if (isApiError(err, 400) && err.messages.includes(INVALID_TOKEN_MESSAGE)) {
        setInvalidToken(true);
      }
    }
  });

  return (
    <AuthCard
      title="Choose a new password"
      description="Signing in with the new password will be required on all your devices."
    >
      <FormError message={reset.error ? describeError(reset.error) : null} />
      <Form {...form}>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <FormLabel>New password</FormLabel>
                <FormControl>
                  <PasswordInput autoComplete="new-password" {...field} />
                </FormControl>
                <PasswordStrengthMeter id="reset-password-strength" password={password} />
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="confirmPassword"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Confirm new password</FormLabel>
                <FormControl>
                  <PasswordInput autoComplete="new-password" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button type="submit" className="w-full" disabled={busy}>
            {busy && <Spinner label="Updating password" />}
            Update password
          </Button>
        </form>
      </Form>
    </AuthCard>
  );
}
