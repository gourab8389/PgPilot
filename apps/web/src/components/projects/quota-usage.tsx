'use client';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { toast } from 'sonner';
import { QUOTA } from '@pg-pilot/types';
import { projectsApi } from '@/lib/api/endpoints';
import { describeError } from '@/lib/api/describe-error';
import { useOrgAccess } from '@/lib/orgs/queries';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
export function QuotaUsage({
  orgSlug,
  projectSlug,
  active,
}: {
  orgSlug: string;
  projectSlug: string;
  active: boolean;
}) {
  const [open, setOpen] = useState(false),
    [extra, setExtra] = useState(0);
  const qc = useQueryClient();
  const { can } = useOrgAccess(orgSlug);
  const query = useQuery({
    queryKey: ['project-usage', orgSlug, projectSlug],
    queryFn: () => projectsApi.usage(orgSlug, projectSlug),
    enabled: active,
    refetchInterval: 10000,
  });
  const save = useMutation({
    mutationFn: () => projectsApi.quota(orgSlug, projectSlug, extra),
    onSuccess: () => {
      void qc.invalidateQueries();
      setOpen(false);
      toast.success('Storage quota updated');
    },
  });
  const u = query.data;
  return (
    <Card className="shadow-card lg:col-span-2">
      <CardHeader>
        <CardTitle>Storage usage</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {!active && (
          <p className="text-muted-foreground text-sm">
            Usage refreshes when the project is active.
          </p>
        )}
        {query.isPending && active && <p role="status">Measuring storage...</p>}
        {query.error && (
          <p role="alert">
            {describeError(query.error)}{' '}
            <Button variant="outline" onClick={() => void query.refetch()}>
              Retry
            </Button>
          </p>
        )}
        {u && (
          <>
            {u.readOnly && (
              <div role="alert" className="rounded-lg border border-destructive p-4">
                <strong>Storage limit reached</strong>
                <p>
                  Inserts and updates are blocked. Increase quota, delete or truncate rows, or use
                  Storage insights to free space, transfer or archive data. Deleting rows may free
                  reusable pages without shrinking the allocated database size.
                </p>
              </div>
            )}
            {[
              {
                name: 'Database',
                bytes: u.databaseBytes,
                base: u.databaseBaseBytes,
                percent: u.databasePercent,
                limit: u.databaseLimitBytes,
              },
              {
                name: 'Files',
                bytes: u.fileBytes,
                base: u.fileBaseBytes,
                percent: u.filePercent,
                limit: u.fileLimitBytes,
              },
            ].map((r) => (
              <div key={r.name} className="space-y-2">
                <div className="flex flex-wrap justify-between gap-2 text-sm">
                  <strong>{r.name}</strong>
                  <span>
                    {(r.bytes / QUOTA.gib).toFixed(2)} / {r.limit / QUOTA.gib} GiB (
                    {r.percent.toFixed(1)}%)
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-label={`${r.name} storage`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.min(100, Math.round(r.percent))}
                  className="h-2 overflow-hidden rounded bg-muted"
                >
                  <div
                    className="h-full bg-primary"
                    style={{ width: `${Math.min(100, r.percent)}%` }}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {r.base / QUOTA.gib} GiB base + {u.extraQuotaGb} GiB extra
                </p>
              </div>
            ))}
            <p className="text-sm text-muted-foreground">
              Extra capacity increases each limit independently. The limits are not a shared storage
              pool.
            </p>
            <div className="flex flex-wrap gap-3">
              {can('project.quota.manage') && (
                <Button
                  onClick={() => {
                    setExtra(u.extraQuotaGb);
                    setOpen(true);
                  }}
                >
                  Increase storage
                </Button>
              )}
              <Button variant="outline" asChild>
                <Link href={`/dashboard/${orgSlug}/projects/${projectSlug}#storage-insights`}>
                  Free space
                </Link>
              </Button>
              {can('transfer.read') && (
                <Button variant="outline" asChild>
                  <Link href={`/dashboard/${orgSlug}/projects/${projectSlug}/transfer`}>
                    Transfer data
                  </Link>
                </Button>
              )}
            </div>
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Increase storage</DialogTitle>
                  <DialogDescription>
                    Add capacity in 1 GiB steps to both database and file storage independently.
                  </DialogDescription>
                </DialogHeader>
                <label className="space-y-2">
                  Extra storage (GiB)
                  <Input
                    type="number"
                    min={u.extraQuotaGb}
                    max={u.maxExtraQuotaGb}
                    step={1}
                    value={extra}
                    onChange={(e) => setExtra(Number(e.target.value))}
                  />
                </label>
                <p className="text-sm">
                  New database total: {u.databaseBaseBytes / QUOTA.gib + extra} GiB. New file total:{' '}
                  {u.fileBaseBytes / QUOTA.gib + extra} GiB. Cap: {u.maxExtraQuotaGb} extra GiB.
                </p>
                {save.error && <p role="alert">{describeError(save.error)}</p>}
                <Button
                  disabled={
                    save.isPending ||
                    !Number.isInteger(extra) ||
                    extra <= u.extraQuotaGb ||
                    extra > u.maxExtraQuotaGb
                  }
                  onClick={() => save.mutate()}
                >
                  Save storage quota
                </Button>
              </DialogContent>
            </Dialog>
          </>
        )}
      </CardContent>
    </Card>
  );
}
