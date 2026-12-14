'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { IconAlertTriangle } from '@/components/icons';
import { ConfirmDialog } from '@/components/org/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { describeError } from '@/lib/api/describe-error';
import { useRotatePassword } from '@/lib/credentials/queries';

export function ResetPasswordCard({
  orgSlug,
  projectRef,
  projectName,
  onReset,
}: {
  orgSlug: string;
  projectRef: string;
  projectName: string;
  onReset: () => void;
}) {
  const rotate = useRotatePassword(orgSlug, projectRef);
  const [confirming, setConfirming] = useState(false);

  const onConfirm = async () => {
    try {
      await rotate.mutateAsync(projectName);
      setConfirming(false);
      onReset();
      toast.success('Database password reset. Reveal the new one in the connection string.');
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <Card className="border-destructive/40 shadow-card">
      <CardHeader>
        <CardTitle className="text-destructive flex items-center gap-2">
          <IconAlertTriangle className="size-5" aria-hidden="true" />
          Reset database password
        </CardTitle>
        <CardDescription>
          Creates a new password. Existing connections are dropped immediately.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-muted-foreground text-sm">
          Applications using the old password cannot connect until you update them.
        </p>
        <Button variant="destructive" onClick={() => setConfirming(true)}>
          Reset password
        </Button>
      </CardContent>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Reset the database password?"
        description={
          <>
            <p>
              Every existing connection to <strong>{projectName}</strong> is closed and the old
              password stops working right away.
            </p>
            <p>Update your applications with the new password afterwards.</p>
          </>
        }
        confirmLabel="Reset password"
        confirmText={projectName}
        destructive
        pending={rotate.isPending}
        onConfirm={onConfirm}
      />
    </Card>
  );
}
