'use client';

import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { Eye, EyeOff, IconAlertTriangle } from '@/components/icons';
import { ConfirmDialog } from '@/components/org/confirm-dialog';
import { Spinner } from '@/components/states/states';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { describeError } from '@/lib/api/describe-error';
import { useApiKeys, useRevealApiKeys, useRotateApiKeys } from '@/lib/credentials/queries';
import { CodeBlock } from './code-block';
import { REVEAL_SECONDS, useAutoMask } from './use-auto-mask';

export function ApiKeysCard({
  orgSlug,
  projectRef,
  projectName,
  canRotate,
}: {
  orgSlug: string;
  projectRef: string;
  projectName: string;
  canRotate: boolean;
}) {
  const keys = useApiKeys(orgSlug, projectRef, true);
  const reveal = useRevealApiKeys(orgSlug, projectRef);
  const rotate = useRotateApiKeys(orgSlug, projectRef);
  const [confirming, setConfirming] = useState(false);

  const { reset } = reveal;
  const mask = useCallback(() => reset(), [reset]);
  useAutoMask(reveal.isSuccess, mask);

  if (keys.isPending) {
    return (
      <Card className="shadow-card">
        <CardContent className="flex items-center gap-2 py-8" role="status">
          <Spinner label="Loading API keys" />
          <span className="text-muted-foreground text-sm">Loading API keys…</span>
        </CardContent>
      </Card>
    );
  }
  if (keys.isError) {
    return (
      <Card className="shadow-card">
        <CardContent className="text-destructive py-8 text-sm" role="alert">
          {describeError(keys.error)}
        </CardContent>
      </Card>
    );
  }

  const data = reveal.data ?? keys.data;
  const revealed = reveal.isSuccess;

  const onReveal = async () => {
    try {
      await reveal.mutateAsync();
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  const onRotate = async () => {
    try {
      await rotate.mutateAsync(projectName);
      reset();
      setConfirming(false);
      toast.success('API keys rotated. The old keys no longer work.');
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <Card className="shadow-card">
      <CardHeader>
        <CardTitle>API keys</CardTitle>
        <CardDescription>
          Keys for this project&apos;s API. Both are signed with the project&apos;s secret.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Project URL</h3>
          <CodeBlock code={data.projectUrl} label="Project URL" />
        </div>

        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">
            anon <span className="text-muted-foreground font-normal">(public)</span>
          </h3>
          <p className="text-muted-foreground text-xs">
            Safe to use in browsers and apps when row-level rules protect your data.
          </p>
          <CodeBlock code={data.anonKey} label="Anon key" className="[&_pre]:break-all" />
        </div>

        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">
            service_role <span className="text-muted-foreground font-normal">(secret)</span>
          </h3>
          <Alert>
            <IconAlertTriangle aria-hidden="true" />
            <AlertTitle>Keep this key on your server</AlertTitle>
            <AlertDescription>
              Never use the service_role key in browsers or mobile apps. It bypasses all access
              rules.
            </AlertDescription>
          </Alert>
          <CodeBlock code={data.serviceRoleKey} label="Service role key" />
          <div className="flex flex-wrap items-center gap-3">
            {revealed ? (
              <Button variant="outline" onClick={mask}>
                <EyeOff aria-hidden="true" />
                Hide key
              </Button>
            ) : (
              <Button variant="outline" onClick={onReveal} disabled={reveal.isPending}>
                {reveal.isPending ? <Spinner label="Revealing" /> : <Eye aria-hidden="true" />}
                Reveal service_role key
              </Button>
            )}
            <p className="text-muted-foreground text-xs" aria-live="polite">
              {revealed
                ? `Key visible. It hides again after ${REVEAL_SECONDS} seconds.`
                : 'Revealing the key is recorded in the audit log.'}
            </p>
          </div>
        </div>

        {canRotate && (
          <div className="flex flex-col gap-2 border-t pt-4">
            <p className="text-muted-foreground text-sm">
              Rotating creates a new secret. Both keys change and the old ones stop working.
            </p>
            <Button variant="outline" className="w-fit" onClick={() => setConfirming(true)}>
              Rotate keys
            </Button>
          </div>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Rotate API keys?"
        description={
          <p>
            Both keys change immediately. Anything using the old anon or service_role key stops
            working until you update it.
          </p>
        }
        confirmLabel="Rotate keys"
        confirmText={projectName}
        destructive
        pending={rotate.isPending}
        onConfirm={onRotate}
      />
    </Card>
  );
}
