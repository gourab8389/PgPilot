'use client';

import { CONNECTION_FORMAT_LABELS, CONNECTION_FORMATS, type ConnectionMode } from '@pg-pilot/types';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Eye, EyeOff } from '@/components/icons';
import { Spinner } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { describeError } from '@/lib/api/describe-error';
import type { ConnectionInfo } from '@/lib/api/endpoints';
import { useConnection, useRevealConnection } from '@/lib/credentials/queries';
import { CodeBlock } from './code-block';
import { REVEAL_SECONDS, useAutoMask } from './use-auto-mask';

const MODE_TEXT: Record<ConnectionMode, { title: string; text: string }> = {
  pooled: {
    title: 'Pooled connection',
    text: 'Best for apps, serverless and many short-lived connections.',
  },
  session: {
    title: 'Direct connection',
    text: 'Best for migrations and tools that need long sessions.',
  },
};

function Detail({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="font-mono text-sm break-all">{value}</dd>
    </div>
  );
}

export function ConnectionCard({
  orgSlug,
  projectRef,
  passwordVersion,
}: {
  orgSlug: string;
  projectRef: string;
  /** Changes when the password is reset, which hides any revealed password. */
  passwordVersion: number;
}) {
  const connection = useConnection(orgSlug, projectRef, true);
  const reveal = useRevealConnection(orgSlug, projectRef);
  const [mode, setMode] = useState<ConnectionMode>('pooled');

  const { reset } = reveal;
  const mask = useCallback(() => reset(), [reset]);
  useAutoMask(reveal.isSuccess, mask);
  // A password reset invalidates whatever was revealed.
  useEffect(() => {
    reset();
  }, [passwordVersion, reset]);

  if (connection.isPending) {
    return (
      <Card className="shadow-card">
        <CardContent className="flex items-center gap-2 py-8" role="status">
          <Spinner label="Loading connection details" />
          <span className="text-muted-foreground text-sm">Loading connection details…</span>
        </CardContent>
      </Card>
    );
  }
  if (connection.isError) {
    return (
      <Card className="shadow-card">
        <CardContent className="text-destructive py-8 text-sm" role="alert">
          {describeError(connection.error)}
        </CardContent>
      </Card>
    );
  }

  const info: ConnectionInfo = reveal.data ?? connection.data;
  const revealed = reveal.isSuccess;
  const port = mode === 'pooled' ? info.pooledPort : info.sessionPort;

  const onReveal = async () => {
    try {
      await reveal.mutateAsync();
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <Card className="shadow-card">
      <CardHeader className="gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <CardTitle>Connection string</CardTitle>
            <CardDescription>
              Connections use TLS (<span className="font-mono">sslmode=require</span>).
            </CardDescription>
          </div>
          <ToggleGroup
            type="single"
            variant="outline"
            value={mode}
            onValueChange={(value) => value && setMode(value as ConnectionMode)}
            aria-label="Connection type"
          >
            <ToggleGroupItem value="pooled">Pooled</ToggleGroupItem>
            <ToggleGroupItem value="session">Direct</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <p className="text-sm">
          <span className="font-medium">{MODE_TEXT[mode].title}:</span>{' '}
          <span className="text-muted-foreground">{MODE_TEXT[mode].text}</span>
        </p>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <Detail label="Host" value={info.host} />
          <Detail label="Port" value={port} />
          <Detail label="Database" value={info.database} />
          <Detail label="User" value={info.role} />
          <Detail label="SSL mode" value={info.sslMode} />
          <Detail label="Region" value={info.region} />
        </dl>

        <Tabs defaultValue="uri">
          <div className="overflow-x-auto">
            <TabsList>
              {CONNECTION_FORMATS.map((format) => (
                <TabsTrigger key={format} value={format}>
                  {CONNECTION_FORMAT_LABELS[format]}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {CONNECTION_FORMATS.map((format) => (
            <TabsContent key={format} value={format} className="mt-3">
              <CodeBlock
                code={info.strings[mode][format]}
                label={`${CONNECTION_FORMAT_LABELS[format]} connection`}
              />
            </TabsContent>
          ))}
        </Tabs>

        <div className="flex flex-wrap items-center gap-3">
          {revealed ? (
            <Button variant="outline" onClick={mask}>
              <EyeOff aria-hidden="true" />
              Hide password
            </Button>
          ) : (
            <Button variant="outline" onClick={onReveal} disabled={reveal.isPending}>
              {reveal.isPending ? <Spinner label="Revealing" /> : <Eye aria-hidden="true" />}
              Reveal password
            </Button>
          )}
          <p className="text-muted-foreground text-xs" aria-live="polite">
            {revealed
              ? `Password visible. It hides again after ${REVEAL_SECONDS} seconds.`
              : 'Revealing the password is recorded in the audit log.'}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
