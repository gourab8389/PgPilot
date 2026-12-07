import type { ReactNode } from 'react';
import { AlertCircle } from '@/components/icons';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

/** The form card used by every auth screen. */
export function AuthCard({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Card className="shadow-elevated w-full max-w-form">
      <CardHeader className="gap-1.5">
        <CardTitle className="text-2xl tracking-tight">
          <h1>{title}</h1>
        </CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-6">{children}</CardContent>
      {footer && (
        <CardFooter className="text-muted-foreground justify-center text-sm">{footer}</CardFooter>
      )}
    </Card>
  );
}

/** Server or network error shown above a form. Announced by screen readers. */
export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <Alert variant="destructive" role="alert">
      <AlertCircle aria-hidden="true" />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}
