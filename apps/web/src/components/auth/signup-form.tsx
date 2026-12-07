'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm, useWatch } from 'react-hook-form';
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
import { signupSchema, type SignupValues } from '@/lib/auth/schemas';
import { useSignup } from '@/lib/auth/session';
import { useAuthLink, useReturnTo } from '@/lib/auth/use-return-to';
import { AuthCard, FormError } from './auth-card';
import { PasswordInput } from './password-input';
import { PasswordStrengthMeter } from './password-strength-meter';

export function SignupForm() {
  const router = useRouter();
  const returnTo = useReturnTo();
  const loginHref = useAuthLink('/login');
  const signup = useSignup();
  const form = useForm<SignupValues>({
    resolver: zodResolver(signupSchema),
    defaultValues: { name: '', email: '', password: '' },
  });
  const [password, email] = useWatch({ control: form.control, name: ['password', 'email'] });
  const busy = signup.isPending || signup.isSuccess;

  const onSubmit = form.handleSubmit(async (values) => {
    if (busy) return;
    try {
      await signup.mutateAsync(values);
      // The dashboard shows the "verify your email" banner until the link is used.
      router.replace(returnTo);
    } catch {
      // Rendered from signup.error below.
    }
  });

  return (
    <AuthCard
      title="Create your account"
      description="Start with a free personal workspace."
      footer={
        <span>
          Already have an account?{' '}
          <Link
            href={loginHref}
            className="text-primary font-medium underline-offset-4 hover:underline"
          >
            Log in
          </Link>
        </span>
      }
    >
      <FormError message={signup.error ? describeError(signup.error) : null} />
      <Form {...form}>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input autoComplete="name" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Work email</FormLabel>
                <FormControl>
                  <Input type="email" autoComplete="email" inputMode="email" {...field} />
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
                <FormLabel>Password</FormLabel>
                <FormControl>
                  <PasswordInput autoComplete="new-password" {...field} />
                </FormControl>
                <PasswordStrengthMeter
                  id="signup-password-strength"
                  password={password}
                  email={email}
                />
                <FormMessage />
              </FormItem>
            )}
          />
          <p className="text-muted-foreground text-xs">
            By creating an account you agree to the PG Pilot Terms of Service and Privacy Policy.
          </p>
          <Button type="submit" className="w-full" disabled={busy}>
            {busy && <Spinner label="Creating account" />}
            Create account
          </Button>
        </form>
      </Form>
    </AuthCard>
  );
}
