'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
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
import { loginSchema, type LoginValues } from '@/lib/auth/schemas';
import { useLogin } from '@/lib/auth/session';
import { useAuthLink, useReturnTo } from '@/lib/auth/use-return-to';
import { AuthCard, FormError } from './auth-card';
import { PasswordInput } from './password-input';

export function LoginForm() {
  const router = useRouter();
  const returnTo = useReturnTo();
  const signupHref = useAuthLink('/signup');
  const login = useLogin();
  const form = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });

  // Stay disabled after success too, while navigating away.
  const busy = login.isPending || login.isSuccess;

  const onSubmit = form.handleSubmit(async (values) => {
    if (busy) return;
    try {
      await login.mutateAsync(values);
      router.replace(returnTo);
    } catch {
      // Rendered from login.error below.
    }
  });

  return (
    <AuthCard
      title="Welcome back"
      description="Log in to your PG Pilot account."
      footer={
        <span>
          New to PG Pilot?{' '}
          <Link
            href={signupHref}
            className="text-primary font-medium underline-offset-4 hover:underline"
          >
            Create an account
          </Link>
        </span>
      }
    >
      <FormError message={login.error ? describeError(login.error) : null} />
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
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center justify-between">
                  <FormLabel>Password</FormLabel>
                  <Link
                    href="/forgot-password"
                    className="text-primary text-sm font-medium underline-offset-4 hover:underline"
                  >
                    Forgot password?
                  </Link>
                </div>
                <FormControl>
                  <PasswordInput autoComplete="current-password" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button type="submit" className="mt-2 w-full" disabled={busy}>
            {busy && <Spinner label="Logging in" />}
            Log in
          </Button>
        </form>
      </Form>
    </AuthCard>
  );
}
