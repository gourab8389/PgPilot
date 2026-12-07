import type { ReactNode } from 'react';
import { Card, CardContent } from '@/components/ui/card';

/** Result/state screen inside the auth layout (link expired, email verified, ...). */
export function AuthStatus({
  icon,
  title,
  description,
  children,
  tone = 'default',
}: {
  icon: ReactNode;
  title: string;
  description: ReactNode;
  children?: ReactNode;
  tone?: 'default' | 'destructive';
}) {
  return (
    <Card className="shadow-elevated w-full max-w-form">
      <CardContent className="flex flex-col items-center gap-4 py-6 text-center">
        <span
          className={
            tone === 'destructive'
              ? 'bg-destructive/10 text-destructive flex size-12 items-center justify-center rounded-xl'
              : 'bg-accent text-primary flex size-12 items-center justify-center rounded-xl'
          }
        >
          {icon}
        </span>
        <div className="flex flex-col gap-1.5">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          <div className="text-muted-foreground text-sm">{description}</div>
        </div>
        {children && <div className="flex w-full flex-col gap-2">{children}</div>}
      </CardContent>
    </Card>
  );
}
