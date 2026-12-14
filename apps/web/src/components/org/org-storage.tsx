'use client';

import Link from 'next/link';
import { IconBucket, RefreshCw } from '@/components/icons';
import { UsageBar } from '@/components/projects/storage/usage-bar';
import { StatePanel } from '@/components/states/states';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { describeError } from '@/lib/api/describe-error';
import { formatBytes } from '@/lib/backups/format';
import { useOrgAccess } from '@/lib/orgs/queries';
import { useOrgStorageOverview } from '@/lib/storage/queries';

/** Organization level Storage page: usage of every project at a glance. */
export function OrgStorage({ orgSlug }: { orgSlug: string }) {
  const { can, isLoading } = useOrgAccess(orgSlug);
  const allowed = can('storage.read');
  const overview = useOrgStorageOverview(orgSlug, allowed);

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (!allowed) {
    return (
      <StatePanel
        icon={<IconBucket className="size-6" aria-hidden="true" />}
        title="Storage is hidden for your role"
        description="Ask an owner or admin of this organization for access."
      />
    );
  }

  const totalBytes = overview.data?.reduce((sum, project) => sum + project.bytesUsed, 0) ?? 0;
  const totalBuckets = overview.data?.reduce((sum, project) => sum + project.bucketCount, 0) ?? 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Storage</h1>
        <p className="text-muted-foreground text-sm">
          File storage used by each project. Open a project to manage its buckets and files.
        </p>
      </div>
      <Card className="shadow-card">
        <CardHeader>
          <CardTitle>Usage by project</CardTitle>
          <CardDescription>
            {overview.data
              ? `${formatBytes(totalBytes)} in ${totalBuckets} ${totalBuckets === 1 ? 'bucket' : 'buckets'} across ${overview.data.length} ${overview.data.length === 1 ? 'project' : 'projects'}. Numbers refresh about once a minute.`
              : 'Numbers refresh about once a minute.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {overview.isPending && <Skeleton className="h-32 w-full" />}
          {overview.isError && (
            <Alert variant="destructive">
              <AlertTitle>Could not load storage usage</AlertTitle>
              <AlertDescription>
                {describeError(overview.error)}{' '}
                <Button variant="link" className="h-auto p-0" onClick={() => void overview.refetch()}>
                  <RefreshCw aria-hidden="true" />
                  Try again
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {overview.data && overview.data.length === 0 && (
            <div className="text-muted-foreground flex flex-col items-center gap-2 py-10 text-center text-sm">
              <IconBucket className="size-8" aria-hidden="true" />
              <p className="text-foreground font-medium">No projects yet</p>
              <p>Create a project to get storage buckets.</p>
            </div>
          )}
          {overview.data && overview.data.length > 0 && (
            <ul className="grid gap-3" aria-label="Projects">
              {overview.data.map((project) => (
                <li
                  key={project.projectId}
                  className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-col gap-1 sm:w-1/3">
                    <Link
                      href={`/dashboard/${orgSlug}/projects/${project.slug}/storage`}
                      className="text-primary truncate font-medium hover:underline"
                    >
                      {project.name}
                    </Link>
                    <span className="text-muted-foreground text-xs">
                      {project.bucketCount} of {project.maxBuckets} buckets · {project.objectCount}{' '}
                      {project.objectCount === 1 ? 'file' : 'files'}
                    </span>
                  </div>
                  <UsageBar
                    className="sm:w-80"
                    label={`Space used by ${project.name}`}
                    used={project.bytesUsed}
                    limit={project.limitBytes}
                  />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
