import { IconMailCheck } from '@/components/icons';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

/** Explains why an action is unavailable until the user verifies their email address. */
export function VerifyEmailNotice({ action }: { action: string }) {
  return (
    <Alert>
      <IconMailCheck aria-hidden="true" />
      <AlertTitle>Verify your email to {action}</AlertTitle>
      <AlertDescription>
        Open the verification link we emailed you. You can resend it from the banner at the top of
        the page.
      </AlertDescription>
    </Alert>
  );
}
