'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { MAX_SLUG_LENGTH, slugify } from '@pg-pilot/types';
import { useRouter } from 'next/navigation';
import { useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { FormError } from '@/components/auth/auth-card';
import { VerifyEmailNotice } from '@/components/org/verify-email-notice';
import { Spinner } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { describeError, isVerificationRequired } from '@/lib/api/describe-error';
import { isApiError } from '@/lib/api/errors';
import { useSession } from '@/lib/auth/session';
import { useCreateOrg } from '@/lib/orgs/queries';

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const schema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(100, 'Name is too long'),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .refine((v) => v === '' || (v.length >= 3 && v.length <= MAX_SLUG_LENGTH), {
      message: `Use 3 to ${MAX_SLUG_LENGTH} characters`,
    })
    .refine((v) => v === '' || SLUG_PATTERN.test(v), {
      message: 'Use lowercase letters, digits and single hyphens',
    }),
});
type Values = z.infer<typeof schema>;

export function CreateOrgDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { isVerified } = useSession();
  const create = useCreateOrg();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: '', slug: '' },
  });
  const [name, slug] = useWatch({ control: form.control, name: ['name', 'slug'] });
  const preview = slug.trim() || slugify(name || '');

  const onSubmit = form.handleSubmit(async (values) => {
    if (create.isPending) return;
    try {
      const org = await create.mutateAsync({ name: values.name, slug: values.slug || undefined });
      toast.success(`Created ${org.name}`);
      onOpenChange(false);
      form.reset();
      router.push(`/dashboard/${org.slug}`);
    } catch (error) {
      if (isApiError(error, 409) && error.message.toLowerCase().includes('slug')) {
        form.setError('slug', { message: 'This slug is already taken. Try another one.' });
      } else if (!isVerificationRequired(error)) {
        form.setError('root', { message: describeError(error) });
      }
    }
  });

  const verificationNeeded = !isVerified || isVerificationRequired(create.error);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (create.isPending) return;
        if (!next) form.reset();
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create organization</DialogTitle>
          <DialogDescription>
            Team organizations let you share projects and invite colleagues.
          </DialogDescription>
        </DialogHeader>
        {verificationNeeded && <VerifyEmailNotice action="create organizations" />}
        <FormError message={form.formState.errors.root?.message ?? null} />
        <Form {...form}>
          <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input autoComplete="organization" placeholder="Acme Inc." {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="slug"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    Slug <span className="text-muted-foreground font-normal">(optional)</span>
                  </FormLabel>
                  <FormControl>
                    <Input
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={slugify(name || 'acme')}
                      {...field}
                    />
                  </FormControl>
                  <FormDescription>
                    URL: <span className="font-mono">/dashboard/{preview || '…'}</span>
                    {!slug.trim() && name && ' (a number is added if it is taken)'}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={create.isPending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={create.isPending || !isVerified}>
                {create.isPending && <Spinner label="Creating" />}
                Create organization
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
