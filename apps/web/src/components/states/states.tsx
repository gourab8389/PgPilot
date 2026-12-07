import Link from 'next/link';
import type { ReactNode } from 'react';
import { cn } from 'cn';
import { AlertCircle, IconListDetails, Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/** Centered message block used by not-found, error and empty states. */
export function StatePanel({
  icon,
  title,
  description,
  children,
  className,
}: {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'mx-auto flex max-w-md flex-col items-center gap-4 px-4 py-16 text-center',
        className,
      )}
    >
      {icon && (
        <div className="bg-accent text-primary flex size-12 items-center justify-center rounded-xl">
          {icon}
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="text-muted-foreground text-sm">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap justify-center gap-2">{children}</div>}
    </div>
  );
}

export function NotFoundState({
  href = '/',
  label = 'Go home',
}: {
  href?: string;
  label?: string;
}) {
  return (
    <StatePanel
      icon={<IconListDetails className="size-6" aria-hidden="true" />}
      title="Page not found"
      description="The page you are looking for does not exist or has moved."
    >
      <Button asChild>
        <Link href={href}>{label}</Link>
      </Button>
    </StatePanel>
  );
}

export function ErrorState({ reset, digest }: { reset: () => void; digest?: string }) {
  return (
    <StatePanel
      icon={<AlertCircle className="size-6" aria-hidden="true" />}
      title="Something went wrong"
      description={
        <>
          An unexpected error occurred. Please try again.
          {digest && <span className="mt-1 block font-mono text-xs">Reference: {digest}</span>}
        </>
      }
    >
      <Button onClick={reset}>Try again</Button>
    </StatePanel>
  );
}

/** Generic page-level loading placeholder. */
export function PageSkeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn('max-w-content mx-auto flex flex-col gap-4 px-4 py-10', className)}
      aria-busy="true"
    >
      <span className="sr-only">Loading</span>
      <Skeleton className="h-8 w-1/3" />
      <Skeleton className="h-4 w-2/3" />
      <div className="grid gap-4 pt-4 sm:grid-cols-3">
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
      </div>
    </div>
  );
}

export function Spinner({ className, label = 'Loading' }: { className?: string; label?: string }) {
  return (
    <span role="status" className={cn('inline-flex items-center gap-2', className)}>
      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  );
}
