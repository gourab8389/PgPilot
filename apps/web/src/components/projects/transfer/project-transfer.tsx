'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  QUOTA,
  TRANSFER,
  type TransferSelection,
  type TransferDryRun,
  type TransferCatalogTable,
} from '@pg-pilot/types';
import { toast } from 'sonner';
import {
  transferApi,
  projectsApi,
  type TransferInput,
  type TransferJob,
} from '@/lib/api/endpoints';
import { describeError } from '@/lib/api/describe-error';
import { useOrgAccess } from '@/lib/orgs/queries';
import { useProject, useProjects } from '@/lib/projects/queries';
import { useSession } from '@/lib/auth/session';
import { env } from '@/env';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { StatePanel } from '@/components/states/states';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
const phases = ['Mode', 'Target', 'Tables', 'Dry run', 'Confirm', 'Progress'];
const active = (j: TransferJob) => !['COMPLETED', 'FAILED', 'CANCELLED'].includes(j.status);
const bytes = (n: number) => `${(n / QUOTA.gib).toFixed(3)} GiB`;
const key = (t: { schema: string; table: string }) => `${t.schema}.${t.table}`;
const selectClass = 'bg-background border-input rounded-md border px-3 py-2 text-sm w-full';
export function ProjectTransfer({
  orgSlug,
  projectSlug,
  initialJobId,
}: {
  orgSlug: string;
  projectSlug: string;
  initialJobId?: string;
}) {
  const access = useOrgAccess(orgSlug),
    session = useSession(),
    source = useProject(orgSlug, projectSlug),
    qc = useQueryClient();
  const allowed = access.can('transfer.read') && session.isVerified;
  const catalog = useQuery({
    queryKey: ['transfer-tables', orgSlug, projectSlug],
    queryFn: () => transferApi.tables(orgSlug, projectSlug),
    enabled: allowed && source.data?.status === 'ACTIVE',
  });
  const history = useQuery({
    queryKey: ['transfers', orgSlug, projectSlug],
    queryFn: () => transferApi.list(orgSlug, projectSlug),
    enabled: allowed,
    refetchInterval: TRANSFER.pollMs,
  });
  const projects = useProjects(orgSlug, {}, 50, allowed && access.can('transfer.create'));
  const [step, setStep] = useState(initialJobId ? 5 : 0),
    [mode, setMode] = useState<'COPY' | 'MOVE'>('COPY'),
    [targetId, setTargetId] = useState('new'),
    [name, setName] = useState(''),
    [tier, setTier] = useState<'STARTER' | 'DEDICATED'>('STARTER'),
    [environment, setEnvironment] = useState<'DEVELOPMENT' | 'PRODUCTION'>('DEVELOPMENT'),
    [extra, setExtra] = useState(0),
    [selected, setSelected] = useState<Record<string, TransferSelection>>({}),
    [conflict, setConflict] = useState<'FAIL' | 'SKIP' | 'UPSERT'>('FAIL'),
    [fk, setFk] = useState<'AUTO' | 'REQUIRE_EXISTING'>('AUTO'),
    [typed, setTyped] = useState(''),
    [ack, setAck] = useState(false),
    [dry, setDry] = useState<TransferDryRun | null>(null),
    [jobId, setJobId] = useState<string | null>(initialJobId ?? null),
    [confirmOpen, setConfirmOpen] = useState(false),
    [secondTyped, setSecondTyped] = useState(''),
    [secondAck, setSecondAck] = useState(false);
  const usage = useQuery({
    queryKey: ['project-usage', orgSlug, targetId === 'new' ? projectSlug : targetId],
    queryFn: () => projectsApi.usage(orgSlug, targetId === 'new' ? projectSlug : targetId),
    enabled: allowed && access.can('transfer.create'),
  });
  const job = useQuery({
    queryKey: ['transfer', orgSlug, projectSlug, jobId],
    queryFn: () => transferApi.get(orgSlug, projectSlug, jobId!),
    enabled: allowed && !!jobId,
    refetchInterval: (q) => (q.state.data && active(q.state.data) ? TRANSFER.pollMs : false),
  });
  const input = (): TransferInput => ({
    mode,
    target:
      targetId === 'new'
        ? { newProject: { name, tier, environment, extraQuotaGb: extra } }
        : { projectId: targetId },
    tables: Object.values(selected),
    options: {
      conflict,
      foreignKeys: fk,
      batchRows: catalog.data?.defaults.batchRows ?? TRANSFER.batchRows,
      bytesPerSecond: catalog.data?.defaults.bytesPerSecond ?? TRANSFER.bytesPerSecond,
    },
    confirmName: typed,
    backupAcknowledged: ack,
  });
  const preview = useMutation({
    mutationFn: () => transferApi.dryRun(orgSlug, projectSlug, input()),
    onSuccess: (r) => {
      setDry(r);
      setStep(3);
    },
    onError: (e) => toast.error(describeError(e)),
  });
  const start = useMutation({
    mutationFn: () => transferApi.create(orgSlug, projectSlug, input()),
    onSuccess: (j) => {
      setJobId(j.id);
      setStep(5);
      void qc.invalidateQueries({ queryKey: ['transfers'] });
      toast.success('Transfer started');
    },
    onError: (e) => toast.error(describeError(e)),
  });
  const increase = useMutation({
    mutationFn: async () => {
      if (targetId === 'new') {
        setExtra((v) => v + 1);
        return;
      }
      await projectsApi.quota(orgSlug, targetId, (usage.data?.extraQuotaGb ?? 0) + 1);
    },
    onSuccess: () => {
      setDry(null);
      void usage.refetch();
      toast.success('Target quota increased. Run the dry run again.');
    },
    onError: (e) => toast.error(describeError(e)),
  });
  const cancel = useMutation({
    mutationFn: () => transferApi.cancel(orgSlug, projectSlug, jobId!),
    onSuccess: () => {
      void job.refetch();
      toast.success('Cancellation requested');
    },
    onError: (e) => toast.error(describeError(e)),
  });
  const confirm = useMutation({
    mutationFn: () => transferApi.confirm(orgSlug, projectSlug, jobId!, secondTyped, secondAck),
    onSuccess: () => {
      setConfirmOpen(false);
      void job.refetch();
      toast.success('Source deletion authorized');
    },
    onError: (e) => toast.error(describeError(e)),
  });
  const download = async (format: 'json' | 'csv') => {
    try {
      const response = await fetch(
        `${env.apiUrl}${transferApi.reportPath(orgSlug, projectSlug, jobId!, format)}`,
        { credentials: 'include' },
      );
      if (!response.ok) throw new Error('Could not download the report');
      const url = URL.createObjectURL(await response.blob()),
        a = document.createElement('a');
      a.href = url;
      a.download = `transfer-${jobId}.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      toast.error(describeError(e));
    }
  };
  const change = (t: TransferCatalogTable, patch: Partial<TransferSelection>) => {
    setSelected((current) => ({
      ...current,
      [key(t)]: { schema: t.schema, table: t.table, mode: 'ALL', ...current[key(t)], ...patch },
    }));
    setDry(null);
  };
  if (access.isLoading || source.isPending) return <p role="status">Loading transfer...</p>;
  if (!access.can('transfer.read'))
    return (
      <StatePanel
        title="Transfers are hidden for your role"
        description="Ask an owner, admin or developer for access."
      />
    );
  if (!session.isVerified)
    return (
      <StatePanel
        title="Verify your email"
        description="Verify your email before accessing transfers."
      />
    );
  const current = job.data,
    canCreate = access.can('transfer.create') && source.data?.status === 'ACTIVE',
    cap = usage.data?.maxExtraQuotaGb ?? 0,
    currentExtra = targetId === 'new' ? extra : (usage.data?.extraQuotaGb ?? 0);
  return (
    <div className="space-y-6">
      <p className="text-muted-foreground text-sm">
        Transferred data lives in another project. Your app&apos;s connection string does not
        change, but queries cannot join across projects.
      </p>
      {canCreate && (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Transfer data</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <ol aria-label="Transfer steps" className="flex flex-wrap gap-3 text-sm">
              {phases.map((p, i) => (
                <li
                  key={p}
                  aria-current={step === i ? 'step' : undefined}
                  className={step === i ? 'text-primary font-semibold' : 'text-muted-foreground'}
                >
                  {i + 1}. {p}
                </li>
              ))}
            </ol>
            {step === 0 && (
              <fieldset className="space-y-4">
                <legend className="font-medium">Choose a transfer mode</legend>
                {(['COPY', 'MOVE'] as const).map((value) => (
                  <label key={value} className="flex items-start gap-3 rounded-md border p-4">
                    <input
                      type="radio"
                      name="transfer-mode"
                      value={value}
                      checked={mode === value}
                      onChange={() => setMode(value)}
                      className="mt-1"
                    />
                    <span>
                      <strong>{value}</strong>
                      <span className="block text-sm">
                        {value === 'COPY'
                          ? 'Copy rows and keep the source unchanged.'
                          : 'Copy and verify rows, back up the source, then request a second typed confirmation before deleting verified source rows.'}
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {step === 1 && (
              <div className="space-y-4">
                <label className="block space-y-1">
                  Target project
                  <select
                    className={selectClass}
                    aria-label="Target project"
                    value={targetId}
                    onChange={(e) => {
                      setTargetId(e.target.value);
                      setDry(null);
                    }}
                  >
                    <option value="new">Create a new project</option>
                    {projects.data?.pages
                      .flatMap((p) => p.items)
                      .filter((p) => p.status === 'ACTIVE' && p.id !== source.data?.id)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </label>
                {projects.hasNextPage && (
                  <Button
                    className="data-[variant=default]:hover:bg-primary!"
                    variant="outline"
                    onClick={() => void projects.fetchNextPage()}
                  >
                    Load more projects
                  </Button>
                )}
                {targetId === 'new' ? (
                  <>
                    <label className="block space-y-1">
                      New project name
                      <Input
                        value={name}
                        maxLength={64}
                        onChange={(e) => setName(e.target.value)}
                      />
                    </label>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <label>
                        Tier
                        <select
                          className={selectClass}
                          value={tier}
                          onChange={(e) => setTier(e.target.value as typeof tier)}
                        >
                          <option value="STARTER">Starter</option>
                          <option value="DEDICATED">Dedicated</option>
                        </select>
                      </label>
                      <label>
                        Environment
                        <select
                          className={selectClass}
                          value={environment}
                          onChange={(e) => setEnvironment(e.target.value as typeof environment)}
                        >
                          <option value="DEVELOPMENT">Development</option>

                          <option value="PRODUCTION">Production</option>
                        </select>
                      </label>
                    </div>
                    <p className="text-sm">
                      Database: 2 GiB base + {extra} GiB extra. The normal provisioning flow clones
                      the source schema.
                    </p>
                  </>
                ) : (
                  <p className="text-muted-foreground text-sm">
                    The dry run checks matching columns, keys and foreign keys. Both projects must
                    be on the same node.
                  </p>
                )}
              </div>
            )}
            {step === 2 && (
              <div className="space-y-4">
                <p className="text-sm">
                  Unchanged tables follow foreign keys when you select a scope. With no selections,
                  all tables are copied. Date ranges include From and exclude To, in UTC; NULL dates
                  do not seed a range. Related rows outside the range can be included.
                </p>
                {catalog.isPending && <p role="status">Loading catalog...</p>}
                {catalog.error && (
                  <p role="alert">
                    {describeError(catalog.error)}{' '}
                    <Button
                      className="data-[variant=default]:hover:bg-primary!"
                      onClick={() => void catalog.refetch()}
                    >
                      Retry catalog
                    </Button>
                  </p>
                )}
                {catalog.data?.tables.length === 0 && (
                  <p>No tables found. Create tables in the query editor first.</p>
                )}
                {catalog.data?.tables.map((t) => {
                  const s = selected[key(t)];
                  return (
                    <fieldset key={key(t)} className="space-y-3 rounded-md border p-3">
                      <legend className="px-1 font-mono text-sm">
                        {key(t)} (~{t.estimatedRows.toLocaleString()} rows)
                      </legend>
                      <label className="block">
                        Scope
                        <select
                          className={selectClass}
                          aria-label="Scope"
                          value={s?.mode ?? 'DEFAULT'}
                          onChange={(e) =>
                            e.target.value === 'DEFAULT'
                              ? setSelected((old) => {
                                  const copy = { ...old };
                                  delete copy[key(t)];
                                  return copy;
                                })
                              : change(t, { mode: e.target.value as TransferSelection['mode'] })
                          }
                        >
                          <option value="DEFAULT">Default (all / follow selected parents)</option>
                          <option value="ALL">Copy all</option>
                          <option value="RANGE">Date range</option>
                          <option value="FOLLOW">Follow parent via foreign key</option>
                          <option value="SKIP">Skip</option>
                        </select>
                      </label>
                      {s?.mode === 'RANGE' && (
                        <div className="grid gap-3 sm:grid-cols-3">
                          <label>
                            Date column
                            <select
                              className={selectClass}
                              aria-label="Date column"
                              value={s.dateColumn ?? ''}
                              onChange={(e) => change(t, { dateColumn: e.target.value })}
                            >
                              <option value="">Choose date column</option>
                              {t.columns
                                .filter((c) => c.date)
                                .map((c) => (
                                  <option key={c.name}>{c.name}</option>
                                ))}
                            </select>
                          </label>
                          <label>
                            From (UTC, inclusive)
                            <Input
                              type="date"
                              value={s.from ?? ''}
                              onChange={(e) => change(t, { from: e.target.value || undefined })}
                            />
                          </label>
                          <label>
                            To (UTC, exclusive)
                            <Input
                              type="date"
                              value={s.to ?? ''}
                              onChange={(e) => change(t, { to: e.target.value || undefined })}
                            />
                          </label>
                        </div>
                      )}
                      {t.foreignKeys.length > 0 && (
                        <p className="text-muted-foreground text-xs">
                          Depends on:{' '}
                          {t.foreignKeys
                            .map((f) => `${f.parentSchema}.${f.parentTable}`)
                            .join(', ')}
                        </p>
                      )}
                      {t.warnings.map((w) => (
                        <p className="text-sm" key={w}>
                          {w}
                        </p>
                      ))}
                    </fieldset>
                  );
                })}
                <div className="grid gap-4 sm:grid-cols-2">
                  <label>
                    Existing primary keys
                    <select
                      className={selectClass}
                      aria-label="Existing primary keys"
                      value={conflict}
                      onChange={(e) => {
                        setConflict(e.target.value as typeof conflict);
                        setDry(null);
                      }}
                    >
                      <option value="FAIL">Fail on conflict</option>
                      <option value="SKIP">Skip existing keys</option>
                      <option value="UPSERT">Upsert existing keys</option>
                    </select>
                  </label>
                  <label>
                    Referenced parent rows
                    <select
                      className={selectClass}
                      value={fk}
                      onChange={(e) => {
                        setFk(e.target.value as typeof fk);
                        setDry(null);
                      }}
                    >
                      <option value="AUTO">Automatically include parents</option>
                      <option value="REQUIRE_EXISTING">Require parents in target</option>
                    </select>
                  </label>
                </div>
              </div>
            )}
            {step === 3 && (
              <div className="space-y-4">
                <h2 className="font-medium">Dry run</h2>
                {dry ? (
                  <>
                    <p>
                      {bytes(dry.estimatedBytes)} estimated; about {dry.estimatedSeconds}s at the
                      configured throttle.
                    </p>
                    <p role="status" className={dry.quotaFits ? '' : 'text-destructive'}>
                      {dry.quotaFits ? 'Target quota fits' : 'Target quota is insufficient'}:{' '}
                      {bytes(dry.targetBytes)} used / {bytes(dry.targetLimitBytes)} limit
                    </p>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <caption className="sr-only">Planned transfer by table</caption>
                        <thead>
                          <tr>
                            <th className="p-2">Table</th>
                            <th>Rows</th>
                            <th>Estimated size</th>
                          </tr>
                        </thead>
                        <tbody>
                          {dry.tables.map((t) => (
                            <tr className="border-t" key={key(t)}>
                              <th scope="row" className="p-2 font-normal">
                                {key(t)}
                              </th>
                              <td>{t.rowsPlanned.toLocaleString()}</td>
                              <td>{bytes(t.bytes)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <h3 className="font-medium">Dependency order</h3>
                    <ol aria-label="Dependency order" className="flex flex-wrap items-center gap-2">
                      {dry.dependencyOrder.map((t, i) => (
                        <li key={t} className="bg-muted rounded px-2 py-1 text-xs">
                          {i + 1}. {t}
                        </li>
                      ))}
                    </ol>
                    <ul className="list-disc space-y-1 pl-5 text-sm">
                      {dry.warnings.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p>Run a dry run to check rows, schema and quota before creating the transfer.</p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    className="data-[variant=default]:hover:bg-primary!"
                    variant="outline"
                    disabled={preview.isPending}
                    onClick={() => preview.mutate()}
                  >
                    {preview.isPending ? 'Checking...' : 'Run dry run again'}
                  </Button>
                  {access.can('project.quota.manage') && (
                    <Button
                      className="data-[variant=default]:hover:bg-primary!"
                      variant="outline"
                      disabled={increase.isPending || !usage.data || currentExtra >= cap}
                      onClick={() => increase.mutate()}
                    >
                      Increase target quota +1 GiB
                    </Button>
                  )}
                </div>
                <p className="text-muted-foreground text-xs">
                  Extra quota: {currentExtra} / {cap} GiB. Each extra GiB increases database and
                  file limits separately.
                </p>
              </div>
            )}
            {step === 4 && (
              <div className="space-y-4">
                <h2 className="font-medium">Confirm {mode}</h2>
                <p>
                  {dry?.tables.reduce((n, t) => n + t.rowsPlanned, 0).toLocaleString()} rows across{' '}
                  {dry?.tables.length} tables. Target:{' '}
                  {targetId === 'new'
                    ? name
                    : projects.data?.pages.flatMap((p) => p.items).find((p) => p.id === targetId)
                        ?.name}
                  .
                </p>
                {mode === 'MOVE' && (
                  <>
                    <p className="text-sm">
                      This starts a verified copy. An encrypted source backup runs after
                      verification. You must confirm again after that backup completes before any
                      source rows are deleted.
                    </p>
                    <label className="block space-y-1">
                      Type source project name: {source.data?.name}
                      <Input
                        value={typed}
                        onChange={(e) => setTyped(e.target.value)}
                        autoComplete="off"
                      />
                    </label>
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={ack}
                        onChange={(e) => setAck(e.target.checked)}
                        className="mt-1"
                      />
                      I acknowledge the automatic backup and the second confirmation required before
                      source deletion.
                    </label>
                  </>
                )}
                <Button
                  className="data-[variant=default]:hover:bg-primary!"
                  disabled={
                    start.isPending ||
                    !dry?.quotaFits ||
                    (mode === 'MOVE' &&
                      (typed !== source.data?.name || !ack || !access.can('transfer.move')))
                  }
                  onClick={() => start.mutate()}
                >
                  {start.isPending ? 'Starting...' : `Start ${mode}`}
                </Button>
              </div>
            )}
            {step === 5 && (
              <div className="space-y-4">
                {job.isPending && <p role="status">Loading progress...</p>}
                {job.error && (
                  <p role="alert">
                    {describeError(job.error)}{' '}
                    <Button
                      className="data-[variant=default]:hover:bg-primary!"
                      onClick={() => void job.refetch()}
                    >
                      Retry progress
                    </Button>
                  </p>
                )}
                {current && (
                  <>
                    <h2 className="font-medium" aria-live="polite">
                      {current.mode}: {current.status.replaceAll('_', ' ')}
                    </h2>
                    {current.errorMessage && <p role="alert">{current.errorMessage}</p>}
                    {current.tables.map((t) => (
                      <div className="space-y-1" key={key(t)}>
                        <div className="flex flex-wrap justify-between gap-2 text-sm">
                          <span className="font-mono">{key(t)}</span>
                          <span>
                            {t.rowsCopied.toLocaleString()} / {t.rowsPlanned.toLocaleString()}{' '}
                            copied; {t.rowsVerified.toLocaleString()} verified;{' '}
                            {t.rowsDeleted.toLocaleString()} deleted
                          </span>
                        </div>
                        <progress
                          className="accent-primary h-2 w-full"
                          aria-label={`${key(t)} copy progress`}
                          value={t.rowsCopied + t.rowsSkipped}
                          max={Math.max(1, t.rowsPlanned)}
                        />
                      </div>
                    ))}
                    {current.report?.warnings.map((w) => (
                      <p className="text-sm" key={w}>
                        {w}
                      </p>
                    ))}
                    {current.awaitingConfirmation && (
                      <div className="space-y-2 rounded-md border p-4">
                        <p>
                          Copy verified. Automatic source backup:{' '}
                          {current.backup?.status ?? 'QUEUED'}.
                        </p>
                        <p className="text-sm">
                          Source rows remain until you authorize deletion again. Changed source rows
                          or target content block deletion.
                        </p>
                        <Button
                          className="data-[variant=default]:hover:bg-primary!"
                          disabled={
                            current.backup?.status !== 'COMPLETED' || !access.can('transfer.move')
                          }
                          onClick={() => {
                            setSecondTyped('');
                            setSecondAck(false);
                            setConfirmOpen(true);
                          }}
                        >
                          Confirm source deletion
                        </Button>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {active(current) && (
                        <Button
                          className="data-[variant=default]:hover:bg-primary!"
                          variant="outline"
                          disabled={cancel.isPending || current.cancelRequested}
                          onClick={() => cancel.mutate()}
                        >
                          {current.cancelRequested ? 'Cancellation requested' : 'Cancel transfer'}
                        </Button>
                      )}
                      <Button
                        className="data-[variant=default]:hover:bg-primary!"
                        variant="outline"
                        onClick={() => void download('json')}
                      >
                        Download JSON report
                      </Button>
                      <Button
                        className="data-[variant=default]:hover:bg-primary!"
                        variant="outline"
                        onClick={() => void download('csv')}
                      >
                        Download CSV report
                      </Button>
                      <Button
                        className="data-[variant=default]:hover:bg-primary!"
                        variant="outline"
                        asChild
                      >
                        <Link
                          href={`/dashboard/${orgSlug}/projects/${current.targetProject.slug}/query`}
                        >
                          Open target query editor
                        </Link>
                      </Button>
                    </div>
                    {!active(current) && (
                      <Button
                        className="data-[variant=default]:hover:bg-primary!"
                        onClick={() => {
                          setStep(0);
                          setJobId(null);
                          setDry(null);
                          setTyped('');
                          setAck(false);
                        }}
                      >
                        New transfer
                      </Button>
                    )}
                  </>
                )}
              </div>
            )}
            {step < 4 && (
              <div className="flex justify-between gap-2">
                {step > 0 ? (
                  <Button
                    className="data-[variant=default]:hover:bg-primary!"
                    variant="outline"
                    onClick={() => setStep((s) => s - 1)}
                  >
                    Back
                  </Button>
                ) : (
                  <span />
                )}
                <Button
                  className="data-[variant=default]:hover:bg-primary!"
                  disabled={
                    preview.isPending ||
                    (step === 1 && targetId === 'new' && !name.trim()) ||
                    (step === 2 && (!catalog.data?.tables.length || catalog.isError)) ||
                    (step === 3 && !dry?.quotaFits)
                  }
                  onClick={() => (step === 2 ? preview.mutate() : setStep((s) => s + 1))}
                >
                  {step === 2 ? (preview.isPending ? 'Checking...' : 'Run dry run') : 'Continue'}
                </Button>
              </div>
            )}
            {step === 4 && (
              <Button
                className="data-[variant=default]:hover:bg-primary!"
                variant="outline"
                onClick={() => setStep(3)}
              >
                Back to dry run
              </Button>
            )}
          </CardContent>
        </Card>
      )}
      {!canCreate && (
        <p className="text-muted-foreground text-sm">
          Owners and admins can start transfers from an active project.
        </p>
      )}
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Transfer history</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {history.isPending && <p role="status">Loading history...</p>}
          {history.error && (
            <p role="alert">
              {describeError(history.error)}{' '}
              <Button
                className="data-[variant=default]:hover:bg-primary!"
                onClick={() => void history.refetch()}
              >
                Retry history
              </Button>
            </p>
          )}
          {history.data?.length === 0 && (
            <p className="text-muted-foreground text-sm">No transfers yet.</p>
          )}
          {history.data?.map((j) => (
            <div
              key={j.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3"
            >
              <span className="text-sm">
                {j.mode} to {j.targetProject.name}: {j.status.replaceAll('_', ' ')}
                <span className="text-muted-foreground block text-xs">
                  {new Date(j.createdAt).toLocaleString()}
                </span>
              </span>
              <Button
                className="data-[variant=default]:hover:bg-primary!"
                variant="outline"
                onClick={() => {
                  setJobId(j.id);
                  setStep(5);
                }}
              >
                View transfer
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>
      {!canCreate && jobId && current && (
        <Card>
          <CardHeader>
            <CardTitle>
              {current.mode}: {current.status}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {current.tables.map((t) => (
              <p key={key(t)}>
                {key(t)}: {t.rowsCopied} copied, {t.rowsVerified} verified, {t.rowsDeleted} deleted
              </p>
            ))}
            <Button
              className="data-[variant=default]:hover:bg-primary!"
              variant="outline"
              onClick={() => void download('json')}
            >
              Download JSON report
            </Button>
            <Button
              className="data-[variant=default]:hover:bg-primary!"
              variant="outline"
              onClick={() => void download('csv')}
            >
              Download CSV report
            </Button>
          </CardContent>
        </Card>
      )}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete verified source rows</DialogTitle>
            <DialogDescription>
              The automatic source backup has completed. This permanently deletes only rows that
              still match the verified copy.
            </DialogDescription>
          </DialogHeader>
          <label className="space-y-1">
            Type source project name: {source.data?.name}
            <Input
              value={secondTyped}
              onChange={(e) => setSecondTyped(e.target.value)}
              autoComplete="off"
            />
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={secondAck}
              onChange={(e) => setSecondAck(e.target.checked)}
              className="mt-1"
            />
            I acknowledge the completed source backup and authorize deletion.
          </label>
          {confirm.error && <p role="alert">{describeError(confirm.error)}</p>}
          <Button
            className="data-[variant=default]:hover:bg-primary!"
            disabled={confirm.isPending || secondTyped !== source.data?.name || !secondAck}
            onClick={() => confirm.mutate()}
          >
            Delete verified rows
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
