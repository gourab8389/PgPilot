'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  StorageInsights,
  OrgStorageInsights,
  StorageTableSize,
  ArchiveSuggestion,
} from '@pg-pilot/types';
import { apiRequest } from '@/lib/api/client';
import { describeError } from '@/lib/api/describe-error';
import { useOrgAccess } from '@/lib/orgs/queries';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { ArchiveWizard } from './archive/project-archive';
const bytes = (n: number) =>
  n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GiB` : `${(n / 1024 ** 2).toFixed(2)} MiB`;
const stamp = (at: string) => new Date(at).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const tableClass = 'w-full text-left text-sm [&_th]:p-2 [&_td]:p-2 [&_tr]:border-b';

function UsageChart({ samples }: { samples: StorageInsights['samples'] }) {
  if (!samples.length)
    return <p>No size samples yet. An hourly sample appears after the next measurement.</p>;
  const max = Math.max(1, ...samples.map((s) => s.bytes)),
    start = Date.parse(samples[0]!.at),
    span = Math.max(1, Date.parse(samples.at(-1)!.at) - start),
    points = samples.map(
      (s) => `${10 + ((Date.parse(s.at) - start) / span) * 580},${140 - (s.bytes / max) * 125}`,
    );
  return (
    <div className="space-y-2">
      <svg
        role="img"
        aria-label={`Database allocation over time, ${samples.length} hourly samples. Data table follows.`}
        viewBox="0 0 600 155"
        className="text-primary h-40 w-full"
      >
        <title>Database allocated bytes over time</title>
        <path d="M10 5V145H595" fill="none" stroke="currentColor" opacity="0.3" />
        <polyline points={points.join(' ')} fill="none" stroke="currentColor" strokeWidth="2" />
        {samples.length === 1 && (
          <circle cx="10" cy={140 - (samples[0]!.bytes / max) * 125} r="4" fill="currentColor" />
        )}
      </svg>
      <p className="text-muted-foreground text-xs">
        {stamp(samples[0]!.at)} to {stamp(samples.at(-1)!.at)}. Vertical scale: 0 to {bytes(max)}.
      </p>
      <details>
        <summary className="cursor-pointer text-sm">View size history as a table</summary>
        <div className="max-h-64 overflow-auto">
          <table className={tableClass}>
            <caption className="sr-only">
              Hourly database size samples, retained for 90 days
            </caption>
            <thead>
              <tr>
                <th scope="col">Measured at (UTC)</th>
                <th scope="col">Allocated size</th>
              </tr>
            </thead>
            <tbody>
              {samples.map((s) => (
                <tr key={s.at}>
                  <td>{stamp(s.at)}</td>
                  <td>{bytes(s.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

export function ProjectStorageInsights({
  org,
  project,
  sourceName,
  active,
}: {
  org: string;
  project: string;
  sourceName: string;
  active: boolean;
}) {
  const access = useOrgAccess(org),
    qc = useQueryClient();
  const [suggestion, setSuggestion] = useState<ArchiveSuggestion | null>(null),
    [cleanup, setCleanup] = useState<StorageTableSize | null>(null);
  const query = useQuery({
    queryKey: ['storage-insights', org, project],
    queryFn: () =>
      apiRequest<StorageInsights>(`/v1/orgs/${org}/projects/${project}/storage-insights`),
    enabled: active && access.can('project.read'),
    staleTime: 30000,
    refetchInterval: active ? 60000 : false,
  });
  const d = query.data;
  return (
    <section
      id="storage-insights"
      aria-label="Storage insights"
      className="min-w-0 scroll-mt-6 lg:col-span-2"
    >
      <Card>
        <CardHeader>
          <CardTitle>Storage insights</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          {!active ? (
            <p>Resume this project to inspect its database storage.</p>
          ) : query.isPending ? (
            <p role="status">Loading storage insights...</p>
          ) : query.isError ? (
            <div role="alert">
              <p>{describeError(query.error)}</p>
              <Button onClick={() => void query.refetch()}>Retry insights</Button>
            </div>
          ) : (
            d && (
              <>
                <dl className="grid gap-3 text-sm sm:grid-cols-3">
                  <div>
                    <dt>Database allocation</dt>
                    <dd>
                      {bytes(d.databaseBytes)} / {bytes(d.limitBytes)}
                    </dd>
                  </div>
                  <div>
                    <dt>Estimated daily growth</dt>
                    <dd>
                      {d.bytesPerDay === null
                        ? 'Needs 24 hours of samples'
                        : `${bytes(d.bytesPerDay)} / day`}
                    </dd>
                  </div>
                  <div>
                    <dt>Estimated days until limit</dt>
                    <dd>{d.daysUntilLimit ?? 'Not enough history or no positive growth'}</dd>
                  </div>
                </dl>
                {d.guarded && (
                  <p role="status" className="rounded border p-3">
                    Storage limit reached. Growth writes are blocked. Use Free space, archive
                    verified rows, or{' '}
                    <Link
                      className="underline"
                      href={`/dashboard/${org}/projects/${project}/settings`}
                    >
                      increase quota in Settings
                    </Link>
                    .
                  </p>
                )}
                <p className="text-muted-foreground text-xs">
                  {d.growthMethod} Measured {stamp(d.measuredAt)}.
                </p>
                <UsageChart samples={d.samples} />
                {d.warnings.map((w) => (
                  <p key={w} className="text-sm">
                    {w}
                  </p>
                ))}
                <div>
                  <h3 className="mb-2 font-medium">Biggest tables</h3>
                  <p className="text-muted-foreground mb-2 text-xs">
                    Physical allocation includes data, indexes, TOAST and auxiliary pages. Partition
                    children are included once under their root. Row/dead-tuple statistics are
                    estimates.
                  </p>
                  {!d.tables.length ? (
                    <p>No project-owned tables yet.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className={tableClass}>
                        <caption className="sr-only">
                          Per-table storage and maintenance hints
                        </caption>
                        <thead>
                          <tr>
                            {['Table', 'Data', 'Indexes', 'TOAST', 'Total', 'Maintenance'].map(
                              (s) => (
                                <th scope="col" key={s}>
                                  {s}
                                </th>
                              ),
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {d.tables.map((t) => (
                            <tr key={`${t.schema}.${t.table}`}>
                              <th scope="row" className="font-mono font-normal">
                                {t.schema}.{t.table}
                              </th>
                              <td>{bytes(t.dataBytes)}</td>
                              <td>{bytes(t.indexBytes)}</td>
                              <td>{bytes(t.toastBytes)}</td>
                              <td>{bytes(t.totalBytes)}</td>
                              <td className="min-w-56 space-y-2">
                                <p>
                                  Estimated dead-tuple space: {bytes(t.bloatBytesEstimate)} (
                                  {t.deadRows.toLocaleString()} dead rows).
                                </p>
                                {t.unusedIndexes.map((i) => (
                                  <p key={i.name} className="text-xs">
                                    {i.name}: zero recorded scans, {bytes(i.bytes)}. Statistics
                                    reset {i.since ? stamp(i.since) : 'unknown'}. Review workload
                                    and constraints before changing indexes.
                                  </p>
                                ))}
                                {access.can('schema.manage') && t.cleanupAllowed && (
                                  <Button variant="outline" size="sm" onClick={() => setCleanup(t)}>
                                    Free space: {t.table}
                                  </Button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <p className="text-muted-foreground mt-2 text-xs">
                    Dead-tuple estimate = heap bytes × dead / (live + dead); this is not a physical
                    bloat scan. VACUUM reuses space and usually does not shrink files. Zero index
                    scans do not prove an index is unnecessary.
                  </p>
                </div>
                <div>
                  <h3 className="mb-2 font-medium">What to archive</h3>
                  <p className="text-muted-foreground mb-3 text-xs">
                    Candidates have at least 25% old rows. Estimated bytes use total table
                    allocation × sampled row share; MOVE makes space reusable and may not reduce the
                    database file size. FK expansion can add rows.
                  </p>
                  {!d.suggestions.length ? (
                    <p>No age-based candidates found in the bounded sample.</p>
                  ) : (
                    <div className="grid gap-3 sm:grid-cols-2">
                      {d.suggestions.map((s) => (
                        <div
                          className="rounded border p-3 text-sm"
                          key={`${s.schema}.${s.table}.${s.column}.${s.olderThanDays}`}
                        >
                          <p className="font-medium">
                            {s.schema}.{s.table} / {s.column}
                          </p>
                          <p>
                            Older than {s.olderThanDays} days: approximately{' '}
                            {s.estimatedRows.toLocaleString()} rows ({Math.round(s.share * 100)}%),{' '}
                            {bytes(s.estimatedBytes)} potentially reusable.
                          </p>
                          <p className="text-muted-foreground my-2 text-xs">
                            {s.method} Sampled rows: {s.sampledRows.toLocaleString()}.
                          </p>
                          {access.can('archive.manage') && (
                            <Button size="sm" onClick={() => setSuggestion(s)}>
                              Create archive rule
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )
          )}
        </CardContent>
      </Card>
      {suggestion && (
        <ArchiveWizard
          org={org}
          project={project}
          sourceName={sourceName}
          suggestion={suggestion}
          onClose={() => setSuggestion(null)}
          onSaved={() => {
            setSuggestion(null);
            void qc.invalidateQueries({ queryKey: ['archive-rules', org, project] });
          }}
        />
      )}
      {cleanup && (
        <FreeSpace
          org={org}
          project={project}
          table={cleanup}
          onClose={() => setCleanup(null)}
          onSaved={async () => {
            setCleanup(null);
            await qc.invalidateQueries({ queryKey: ['storage-insights', org, project] });
            await qc.invalidateQueries({ queryKey: ['project-usage', org, project] });
            await qc.invalidateQueries({ queryKey: ['table-editor-catalog', org, project] });
          }}
        />
      )}
    </section>
  );
}

function FreeSpace({
  org,
  project,
  table,
  onClose,
  onSaved,
}: {
  org: string;
  project: string;
  table: StorageTableSize;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [action, setAction] = useState('vacuum'),
    [typed, setTyped] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Free space</DialogTitle>
          <DialogDescription>
            Structured maintenance for {table.schema}.{table.table}. VACUUM makes dead-row space
            reusable. TRUNCATE and DROP permanently remove data.
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-1 text-sm">
          Action
          <select
            aria-label="Free-space action"
            className="bg-background rounded border p-2"
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
              setTyped('');
            }}
          >
            <option value="vacuum">VACUUM (ANALYZE)</option>
            <option value="truncate">Truncate table</option>
            <option value="drop">Drop table</option>
          </select>
        </label>
        {action !== 'vacuum' && (
          <label className="grid gap-1 text-sm">
            Type table name: {table.table}
            <Input
              aria-label="Confirm table name"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <Button
          disabled={busy || (action !== 'vacuum' && typed !== table.table)}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await apiRequest(`/v1/orgs/${org}/projects/${project}/storage/free-space`, {
                method: 'POST',
                body: {
                  schema: table.schema,
                  table: table.table,
                  action,
                  ...(action !== 'vacuum' ? { confirmName: typed } : {}),
                },
              });
              await onSaved();
            } catch (e) {
              setError(describeError(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Working...' : 'Run maintenance'}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

export function OrgStorageOverview({ org }: { org: string }) {
  const access = useOrgAccess(org);
  const q = useQuery({
    queryKey: ['org-storage-insights', org],
    queryFn: () => apiRequest<OrgStorageInsights>(`/v1/orgs/${org}/storage-insights`),
    enabled: access.can('project.read'),
    refetchInterval: 60000,
  });
  if (!access.can('project.read')) return null;
  return (
    <section id="storage-insights" aria-label="Organization storage overview">
      <Card>
        <CardHeader>
          <CardTitle>Organization storage overview</CardTitle>
        </CardHeader>
        <CardContent>
          {q.isPending ? (
            <p role="status">Loading database usage...</p>
          ) : q.isError ? (
            <div role="alert">
              <p>{describeError(q.error)}</p>
              <Button onClick={() => void q.refetch()}>Retry storage overview</Button>
            </div>
          ) : (
            q.data && (
              <>
                <p className="mb-3">
                  Total database allocation: {bytes(q.data.totalBytes)} /{' '}
                  {bytes(q.data.totalLimitBytes)}.{' '}
                  {q.data.projects.filter((p) => p.percent >= 80).length} projects at or above 80%.
                </p>
                <p className="text-muted-foreground mb-3 text-xs">
                  Latest recorded measurements per project; paused/offline projects may be stale.
                  File storage is separate.
                </p>
                {!q.data.projects.length ? (
                  <p>No projects yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className={tableClass}>
                      <caption className="sr-only">Database allocation by project</caption>
                      <thead>
                        <tr>
                          {['Project', 'Usage', 'Limit', 'Percent', 'State', 'Measured'].map(
                            (s) => (
                              <th key={s} scope="col">
                                {s}
                              </th>
                            ),
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {q.data.projects.map((p) => (
                          <tr key={p.id}>
                            <th scope="row">
                              <Link
                                className="underline"
                                href={`/dashboard/${org}/projects/${p.slug}#storage-insights`}
                              >
                                {p.name}
                              </Link>
                            </th>
                            <td>{bytes(p.bytes)}</td>
                            <td>{bytes(p.limitBytes)}</td>
                            <td>{p.percent.toFixed(1)}%</td>
                            <td>
                              {p.guarded
                                ? 'Limit reached'
                                : p.percent >= 80
                                  ? 'Nearing limit'
                                  : p.status}
                            </td>
                            <td>{p.measuredAt ? stamp(p.measuredAt) : 'Not measured'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )
          )}
        </CardContent>
      </Card>
    </section>
  );
}
