'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Globe, IconBucket, Lock, Plus, RefreshCw } from '@/components/icons';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { describeError } from '@/lib/api/describe-error';
import type { Bucket } from '@/lib/api/endpoints';
import { formatBytes } from '@/lib/backups/format';
import { useBuckets, useStorageUsage } from '@/lib/storage/queries';
import { BucketSettingsDialog } from './bucket-settings-dialog';
import { CreateBucketDialog } from './create-bucket-dialog';
import { UsageBar } from './usage-bar';

export interface StoragePermissions {
  write: boolean;
  delete: boolean;
  keys: boolean;
}

/** The buckets of a project with usage against the plan. */
export function BucketsTab({
  orgSlug,
  projectSlug,
  projectRef,
  can,
}: {
  orgSlug: string;
  projectSlug: string;
  projectRef: string;
  can: StoragePermissions;
}) {
  const buckets = useBuckets(orgSlug, projectRef);
  const usage = useStorageUsage(orgSlug, projectRef);
  const [creating, setCreating] = useState(false);
  const [settings, setSettings] = useState<Bucket | null>(null);
  const atLimit = usage.data ? usage.data.bucketCount >= usage.data.maxBuckets : false;

  return (
    <div className="flex flex-col gap-6">
      <Card className="shadow-card">
        <CardHeader>
          <CardTitle>Storage used</CardTitle>
          <CardDescription>
            All buckets of this project share the plan total. Database backups do not include
            these files.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {usage.isPending ? (
            <Skeleton className="h-10 w-full sm:col-span-2" />
          ) : usage.data ? (
            <>
              <UsageBar
                label="Space"
                used={usage.data.bytesUsed}
                limit={usage.data.limitBytes}
              />
              <UsageBar
                label={`Buckets (${usage.data.bucketCount} of ${usage.data.maxBuckets})`}
                used={usage.data.bucketCount}
                limit={usage.data.maxBuckets}
                format="count"
              />
            </>
          ) : (
            <p className="text-destructive text-sm sm:col-span-2">{describeError(usage.error)}</p>
          )}
        </CardContent>
      </Card>

      <Card className="shadow-card">
        <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1.5">
            <CardTitle>Buckets</CardTitle>
            <CardDescription>Private by default. Open one to browse and upload files.</CardDescription>
          </div>
          {can.write && (
            <Button onClick={() => setCreating(true)} disabled={atLimit}>
              <Plus aria-hidden="true" />
              Create bucket
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {atLimit && can.write && (
            <Alert className="mb-4">
              <AlertTitle>Bucket limit reached</AlertTitle>
              <AlertDescription>
                This plan allows {usage.data?.maxBuckets} buckets. Delete one to create another.
              </AlertDescription>
            </Alert>
          )}
          {buckets.isPending && <Skeleton className="h-32 w-full" />}
          {buckets.isError && (
            <Alert variant="destructive">
              <AlertTitle>Could not load buckets</AlertTitle>
              <AlertDescription>
                {describeError(buckets.error)}{' '}
                <Button variant="link" className="h-auto p-0" onClick={() => void buckets.refetch()}>
                  <RefreshCw aria-hidden="true" />
                  Try again
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {buckets.data && buckets.data.length === 0 && (
            <div className="text-muted-foreground flex flex-col items-center gap-2 py-10 text-center text-sm">
              <IconBucket className="size-8" aria-hidden="true" />
              <p className="text-foreground font-medium">No buckets yet</p>
              <p>Create a bucket to start storing files.</p>
              {can.write && (
                <Button className="mt-2" onClick={() => setCreating(true)}>
                  <Plus aria-hidden="true" />
                  Create your first bucket
                </Button>
              )}
            </div>
          )}
          {buckets.data && buckets.data.length > 0 && (
            <ul className="grid gap-3" aria-label="Buckets">
              {buckets.data.map((bucket) => (
                <li
                  key={bucket.id}
                  className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-col gap-2 sm:w-1/2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/dashboard/${orgSlug}/projects/${projectSlug}/storage/${bucket.name}`}
                        className="text-primary truncate font-medium hover:underline"
                      >
                        {bucket.name}
                      </Link>
                      {bucket.public ? (
                        <Badge variant="outline" className="gap-1 text-amber-600 dark:text-amber-400">
                          <Globe className="size-3" aria-hidden="true" />
                          Public
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="gap-1">
                          <Lock className="size-3" aria-hidden="true" />
                          Private
                        </Badge>
                      )}
                    </div>
                    <p className="text-muted-foreground font-mono text-xs break-all">
                      S3 name: {bucket.s3Name}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {bucket.objectCount} {bucket.objectCount === 1 ? 'file' : 'files'} ·{' '}
                      {formatBytes(bucket.bytesUsed)}
                    </p>
                  </div>
                  <UsageBar
                    className="sm:w-64"
                    label="Bucket limit"
                    used={bucket.bytesUsed}
                    limit={bucket.sizeLimitBytes ?? usage.data?.limitBytes ?? null}
                  />
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" asChild>
                      <Link
                        href={`/dashboard/${orgSlug}/projects/${projectSlug}/storage/${bucket.name}`}
                      >
                        Open
                      </Link>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Settings for ${bucket.name}`}
                      onClick={() => setSettings(bucket)}
                    >
                      Settings
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <CreateBucketDialog
        open={creating}
        onOpenChange={setCreating}
        orgSlug={orgSlug}
        projectRef={projectRef}
      />
      <BucketSettingsDialog
        bucket={settings}
        onClose={() => setSettings(null)}
        orgSlug={orgSlug}
        projectRef={projectRef}
        canWrite={can.write}
        canDelete={can.delete}
      />
    </div>
  );
}
