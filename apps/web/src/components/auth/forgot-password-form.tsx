'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { IconMailCheck } from '@/components/icons';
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
import { Input } from '@/components/ui/input';
import { describeError } from '@/lib/api/describe-error';
import { isApiError } from '@/lib/api/errors';
import { forgotPasswordSchema, type ForgotPasswordValues } from '@/lib/auth/schemas';
import { useForgotPassword } from '@/lib/auth/session';
import { AuthCard, FormError } from './auth-card';
import { AuthStatus } from './auth-status';

export function ForgotPasswordForm() {
  const forgot = useForgotPassword();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useForm<ForgotPasswordValues>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: '' },
  });

  const onSubmit = form.handleSubmit(async ({ email }) => {
    if (forgot.isPending) return;
    setError(null);
    try {
      await forgot.mutateAsync({ email });
      setSentTo(email);
    } catch (err) {
      // Only rate limiting is surfaced; anything else shows the same neutral confirmation.
      if (isApiError(err, 429)) setError(describeError(err));
      else setSentTo(email);
    }
  });

  if (sentTo) {
    return (
      <AuthStatus
        icon={<IconMailCheck className="size-6" aria-hidden="true" />}
        title="Check your email"
        description={
          <>
            If an account exists for <strong className="text-foreground">{sentTo}</strong>, we sent
            a link to reset your password. The link expires in 1 hour.
          </>
        }
      >
        <Button variant="outline" asChild>
          <Link href="/login">Back to log in</Link>
        </Button>
      </AuthStatus>
    );
  }

  return (
    <AuthCard
      title="Forgot your password?"
      description="Enter your email and we will send you a link to reset it."
      footer={
        <Link href="/login" className="text-primary font-medium underline-offset-4 hover:underline">
          Back to log in
        </Link>
      }
    >
      <FormError message={error} />
      <Form {...form}>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Email</FormLabel>
                <FormControl>
                  <Input type="email" autoComplete="username" inputMode="email" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button type="submit" className="w-full" disabled={forgot.isPending}>
            {forgot.isPending && <Spinner label="Sending" />}
            Send reset link
          </Button>
        </form>
      </Form>
    </AuthCard>
  );
}
