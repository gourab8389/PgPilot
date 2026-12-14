'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ARCHIVE, TRANSFER, type ArchiveRule, type TransferSelection } from '@pg-pilot/types';
import { toast } from 'sonner';
import { archiveApi, type ArchiveInput, type ArchivePreview } from '@/lib/api/archive';
import { transferApi } from '@/lib/api/endpoints';
import { useOrgAccess } from '@/lib/orgs/queries';
import { useProject, useProjects } from '@/lib/projects/queries';
import { describeError } from '@/lib/api/describe-error';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { StatePanel } from '@/components/states/states';
const selectClass = 'bg-background border-input w-full rounded-md border px-3 py-2 text-sm';
const utc = (value: string) =>
  new Date(value).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
export function ProjectArchive({ orgSlug, projectSlug }: { orgSlug: string; projectSlug: string }) {
  const access = useOrgAccess(orgSlug),
    source = useProject(orgSlug, projectSlug),
    qc = useQueryClient();
  const [wizard, setWizard] = useState<ArchiveRule | 'new' | null>(null),
    [history, setHistory] = useState<ArchiveRule | null>(null),
    [remove, setRemove] = useState<ArchiveRule | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const rules = useQuery({
    queryKey: ['archive-rules', orgSlug, projectSlug],
    queryFn: () => archiveApi.list(orgSlug, projectSlug),
    enabled: access.can('archive.read'),
    refetchInterval: 10000,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['archive-rules', orgSlug, projectSlug] });
  const action = async (rule: ArchiveRule, kind: 'pause' | 'resume' | 'run-now' | 'dry-run') => {
    setBusy(true);
    setError(null);
    try {
      const r = await archiveApi.action(orgSlug, projectSlug, rule.id, kind);
      if (kind === 'run-now') {
        setHistory(rule);
        toast.success('Archive run queued');
      } else if (kind === 'dry-run') {
        const d = r as ArchivePreview;
        toast.info(
          `Preview: ${d.tables.reduce((n, t) => n + t.rowsPlanned, 0).toLocaleString()} rows, including dependencies`,
        );
      }
      await refresh();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  if (access.isLoading || source.isPending)
    return <StatePanel title="Loading archive rules" description="Checking project access..." />;
  if (!access.can('archive.read'))
    return (
      <StatePanel
        title="Archive access required"
        description="Owners, admins and developers can view archive rules. Only owners and admins manage them."
      />
    );
  if (source.isError)
    return <StatePanel title="Project unavailable" description={describeError(source.error)} />;
  return (
    <section aria-label="Project archive rules" className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Archive</h1>
          <p className="text-muted-foreground text-sm">
            Schedule filtered COPY or verified MOVE into another project.
          </p>
        </div>
        {access.can('archive.manage') && (
          <Button disabled={source.data?.status !== 'ACTIVE'} onClick={() => setWizard('new')}>
            Create archive rule
          </Button>
        )}
      </header>
      <p className="rounded border p-3 text-sm">
        Archived data lives in another project and cannot be joined directly with live data. MOVE
        runs verify rows and complete an automatic source backup before deleting them.
      </p>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {rules.isPending ? (
        <p role="status">Loading rules...</p>
      ) : rules.isError ? (
        <StatePanel title="Could not load archive rules" description={describeError(rules.error)}>
          <Button onClick={() => void rules.refetch()}>Try again</Button>
        </StatePanel>
      ) : !rules.data?.length ? (
        <StatePanel
          title="No archive rules yet"
          description="Create a rule to keep recent data here and archive older rows on a UTC schedule."
        />
      ) : (
        <div className="grid gap-4">
          {rules.data.map((rule) => (
            <Card key={rule.id}>
              <CardHeader>
                <CardTitle>{rule.name}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm">
                  {rule.mode} / {rule.enabled ? 'Enabled' : 'Paused'} /{' '}
                  {rule.schedulePreset.toLowerCase()} at {String(rule.hourUtc).padStart(2, '0')}:00
                  UTC
                </p>
                <dl className="grid gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-muted-foreground">Next run</dt>
                    <dd>{rule.enabled ? utc(rule.nextRunAt) : 'Paused'}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Archive project</dt>
                    <dd>
                      {rule.targetProject.name} ({rule.targetProject.status.toLowerCase()})
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Last result</dt>
                    <dd>{rule.lastRun?.status ?? 'No runs yet'}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Consecutive failures</dt>
                    <dd>{rule.consecutiveFailures}</dd>
                  </div>
                </dl>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={() => setHistory(rule)}>
                    Run history
                  </Button>
                  {access.can('archive.manage') && (
                    <>
                      <Button
                        variant="outline"
                        disabled={busy || !rule.enabled}
                        onClick={() => void action(rule, 'run-now')}
                      >
                        Run now
                      </Button>
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => void action(rule, rule.enabled ? 'pause' : 'resume')}
                      >
                        {rule.enabled ? 'Pause' : 'Resume'}
                      </Button>
                      <Button variant="outline" onClick={() => setWizard(rule)}>
                        Edit rule
                      </Button>
                      <Button variant="outline" onClick={() => setRemove(rule)}>
                        Delete rule
                      </Button>
                    </>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {wizard && source.data && (
        <ArchiveWizard
          org={orgSlug}
          project={projectSlug}
          sourceName={source.data.name}
          initial={wizard === 'new' ? undefined : wizard}
          onClose={() => setWizard(null)}
          onSaved={() => {
            setWizard(null);
            void refresh();
          }}
        />
      )}
      {history && (
        <ArchiveRuns
          org={orgSlug}
          project={projectSlug}
          rule={history}
          canManage={access.can('archive.manage')}
          onClose={() => setHistory(null)}
        />
      )}
      {remove && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setRemove(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete {remove.name}?</DialogTitle>
              <DialogDescription>
                This removes the schedule and requests cancellation of its active runs. The archive
                project, copied data and transfer reports are retained.
              </DialogDescription>
            </DialogHeader>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void archiveApi
                  .remove(orgSlug, projectSlug, remove.id)
                  .then(() => {
                    setRemove(null);
                    return refresh();
                  })
                  .catch((e) => setError(describeError(e)))
                  .finally(() => setBusy(false));
              }}
            >
              Delete rule
            </Button>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
export function ArchiveWizard({
  org,
  project,
  sourceName,
  initial,
  suggestion,
  onClose,
  onSaved,
}: {
  org: string;
  project: string;
  sourceName: string;
  initial?: ArchiveRule;
  suggestion?: { schema: string; table: string; column: string; olderThanDays: number };
  onClose: () => void;
  onSaved: () => void;
}) {
  const projects = useProjects(org, {}, 50, true),
    source = useProject(org, project);
  const catalog = useQuery({
    queryKey: ['transfer-tables', org, project],
    queryFn: () => transferApi.tables(org, project),
  });
  const [name, setName] = useState(
      initial?.name ?? (suggestion ? `Archive ${suggestion.table}` : ''),
    ),
    [mode, setMode] = useState<'COPY' | 'MOVE'>(initial?.mode ?? 'COPY'),
    [older, setOlder] = useState(initial?.olderThanDays ?? suggestion?.olderThanDays ?? 30),
    [newer, setNewer] = useState(initial?.newerThanDays?.toString() ?? ''),
    [preset, setPreset] = useState(initial?.schedulePreset ?? 'DAILY'),
    [hour, setHour] = useState(initial?.hourUtc ?? 2),
    [day, setDay] = useState(initial?.dayOfWeek ?? initial?.dayOfMonth ?? 1),
    [target, setTarget] = useState(initial?.targetProjectId ?? 'new'),
    [targetName, setTargetName] = useState(`${sourceName.slice(0, 56)} archive`),
    [tier, setTier] = useState<'STARTER' | 'DEDICATED'>('STARTER'),
    [selection, setSelection] = useState<TransferSelection[]>(
      initial?.selections ??
        (suggestion
          ? [
              {
                schema: suggestion.schema,
                table: suggestion.table,
                mode: 'RANGE',
                dateColumn: suggestion.column,
              },
            ]
          : []),
    ),
    [conflict, setConflict] = useState(initial?.options.conflict ?? 'SKIP'),
    [fk, setFk] = useState(initial?.options.foreignKeys ?? 'AUTO'),
    [batch, setBatch] = useState(initial?.options.batchRows ?? TRANSFER.batchRows),
    [rate, setRate] = useState(
      (initial?.options.bytesPerSecond ?? TRANSFER.bytesPerSecond) / 1024 ** 2,
    ),
    [maxRows, setMaxRows] = useState(initial?.maxRowsPerRun ?? ARCHIVE.maxRowsPerRun),
    [raise, setRaise] = useState(initial?.options.autoRaiseTarget ?? false),
    [cap, setCap] = useState(initial?.options.maxExtraQuotaGb ?? 0),
    [enabled, setEnabled] = useState(initial?.enabled ?? true),
    [step, setStep] = useState(0),
    [preview, setPreview] = useState<{ value: ArchivePreview; config: string } | null>(null),
    [typed, setTyped] = useState(''),
    [ack, setAck] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const input: ArchiveInput = {
    name,
    selections: selection,
    mode,
    olderThanDays: older,
    ...(newer !== '' ? { newerThanDays: Number(newer) } : {}),
    schedulePreset: preset,
    hourUtc: hour,
    ...(preset === 'WEEKLY' ? { dayOfWeek: day } : preset === 'MONTHLY' ? { dayOfMonth: day } : {}),
    target:
      target === 'new'
        ? {
            newProject: {
              name: targetName,
              tier,
              environment: source.data?.environment ?? 'DEVELOPMENT',
            },
          }
        : { projectId: target },
    options: {
      conflict,
      foreignKeys: fk,
      batchRows: batch,
      bytesPerSecond: rate * 1024 ** 2,
      autoRaiseTarget: raise,
      maxExtraQuotaGb: cap,
    },
    maxRowsPerRun: maxRows,
    enabled,
  };
  const current = JSON.stringify(input),
    validPreview = preview?.config === current;
  const run = async (save: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (save) {
        await archiveApi.save(
          org,
          project,
          {
            ...input,
            previewToken: preview!.value.previewToken,
            ...(mode === 'MOVE' ? { confirmName: typed, backupAcknowledged: ack } : {}),
          },
          initial?.id,
        );
        toast.success('Archive rule saved');
        onSaved();
      } else {
        const value = await archiveApi.preview(org, project, input);
        setPreview({ value, config: current });
        setStep(2);
      }
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  const field = (
    label: string,
    value: number,
    onChange: (n: number) => void,
    min: number,
    max: number,
  ) => (
    <label className="grid gap-1 text-sm">
      {label}
      <Input
        aria-label={label}
        type="number"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{initial ? 'Edit archive rule' : 'Create archive rule'}</DialogTitle>
          <DialogDescription>
            {
              ['Rule and schedule', 'Tables and date columns', 'Dry-run preview and confirmation'][
                step
              ]
            }
            . All schedules and age boundaries use UTC.
          </DialogDescription>
        </DialogHeader>
        {step === 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">
              Rule name
              <Input
                aria-label="Rule name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
              />
            </label>
            <label className="grid gap-1 text-sm">
              Archive mode
              <select
                aria-label="Archive mode"
                className={selectClass}
                value={mode}
                onChange={(e) => setMode(e.target.value as typeof mode)}
              >
                <option>COPY</option>
                <option>MOVE</option>
              </select>
            </label>
            {field('Older than days', older, setOlder, 0, 36500)}
            <label className="grid gap-1 text-sm">
              Newer than days (optional)
              <Input
                aria-label="Newer than days"
                type="number"
                min={older + 1}
                max={36500}
                value={newer}
                onChange={(e) => setNewer(e.target.value)}
              />
            </label>
            <label className="grid gap-1 text-sm">
              Schedule
              <select
                aria-label="Schedule"
                className={selectClass}
                value={preset}
                onChange={(e) => {
                  setPreset(e.target.value as typeof preset);
                  setDay(1);
                }}
              >
                <option>DAILY</option>
                <option>WEEKLY</option>
                <option>MONTHLY</option>
              </select>
            </label>
            {field('Hour UTC', hour, setHour, 0, 23)}
            {preset === 'WEEKLY' && field('Weekday (0 Sunday, 6 Saturday)', day, setDay, 0, 6)}
            {preset === 'MONTHLY' && field('Day of month', day, setDay, 1, 28)}
            <label className="grid gap-1 text-sm">
              Archive target
              <select
                aria-label="Archive target"
                className={selectClass}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              >
                {!initial && <option value="new">Create one archive project for this rule</option>}
                {projects.data?.pages
                  .flatMap((page) => page.items)
                  .filter((p) => p.id !== source.data?.id && p.status === 'ACTIVE')
                  .map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </label>
            {target === 'new' && (
              <>
                <label className="grid gap-1 text-sm">
                  Archive project name
                  <Input
                    aria-label="Archive project name"
                    value={targetName}
                    onChange={(e) => setTargetName(e.target.value)}
                    maxLength={64}
                  />
                </label>
                <label className="grid gap-1 text-sm">
                  Archive tier
                  <select
                    aria-label="Archive tier"
                    className={selectClass}
                    value={tier}
                    onChange={(e) => setTier(e.target.value as typeof tier)}
                  >
                    <option>STARTER</option>
                    <option>DEDICATED</option>
                  </select>
                </label>
              </>
            )}
            {field('Max rows per run', maxRows, setMaxRows, 1, ARCHIVE.maxRowsPerRun)}
            {field('Batch rows', batch, setBatch, 1, TRANSFER.maxBatchRows)}
            {field('Throttle MiB/s', rate, setRate, 1, TRANSFER.maxBytesPerSecond / 1024 ** 2)}
            <label className="grid gap-1 text-sm">
              Primary-key conflicts
              <select
                aria-label="Primary-key conflicts"
                className={selectClass}
                value={conflict}
                onChange={(e) => setConflict(e.target.value as typeof conflict)}
              >
                <option>FAIL</option>
                <option>SKIP</option>
                <option>UPSERT</option>
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              Foreign keys
              <select
                aria-label="Foreign keys"
                className={selectClass}
                value={fk}
                onChange={(e) => setFk(e.target.value as typeof fk)}
              >
                <option value="AUTO">Include required parents</option>
                <option value="REQUIRE_EXISTING">Require parents in target</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={raise} onChange={(e) => setRaise(e.target.checked)} />
              Allow automatic target quota increases
            </label>
            {raise && field('Maximum target extra GiB', cap, setCap, 0, 1000)}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              Enable schedule
            </label>
          </div>
        )}
        {step === 1 && (
          <div className="space-y-3">
            {catalog.isPending ? (
              <p role="status">Loading tables...</p>
            ) : catalog.isError ? (
              <p role="alert">{describeError(catalog.error)}</p>
            ) : (
              catalog.data?.tables.map((table) => {
                const picked = selection.find(
                    (s) => s.schema === table.schema && s.table === table.table,
                  ),
                  dates = table.columns.filter((c) => c.date);
                const change = (mode: TransferSelection['mode'], dateColumn?: string) =>
                  setSelection([
                    ...selection.filter(
                      (s) => s.schema !== table.schema || s.table !== table.table,
                    ),
                    ...(mode === 'SKIP'
                      ? []
                      : [
                          {
                            schema: table.schema,
                            table: table.table,
                            mode,
                            ...(dateColumn ? { dateColumn } : {}),
                          },
                        ]),
                  ]);
                return (
                  <fieldset
                    className="grid gap-2 rounded border p-3 sm:grid-cols-2"
                    key={table.schema + '.' + table.table}
                  >
                    <legend className="px-1 text-sm font-medium">
                      {table.schema}.{table.table}
                    </legend>
                    <select
                      aria-label={`Selection for ${table.schema}.${table.table}`}
                      className={selectClass}
                      value={picked?.mode ?? 'SKIP'}
                      onChange={(e) =>
                        change(
                          e.target.value as TransferSelection['mode'],
                          picked?.dateColumn ?? dates[0]?.name,
                        )
                      }
                    >
                      <option value="SKIP">Skip / automatic FK dependency</option>
                      <option value="RANGE" disabled={!dates.length || !table.primaryKey.length}>
                        Filter by age
                      </option>
                      <option value="FOLLOW" disabled={!table.primaryKey.length}>
                        Follow selected parents
                      </option>
                    </select>
                    {picked?.mode === 'RANGE' && (
                      <select
                        aria-label={`Date column for ${table.schema}.${table.table}`}
                        className={selectClass}
                        value={picked.dateColumn ?? ''}
                        onChange={(e) => change('RANGE', e.target.value)}
                      >
                        {dates.map((c) => (
                          <option key={c.name}>{c.name}</option>
                        ))}
                      </select>
                    )}
                    {!table.primaryKey.length && (
                      <p className="text-sm">Add a primary key before archiving this table.</p>
                    )}
                  </fieldset>
                );
              })
            )}
            <p className="text-muted-foreground text-sm">
              FK expansion can include related rows outside the seed age range. The preview counts
              them against your per-run limit.
            </p>
          </div>
        )}
        {step === 2 && preview && (
          <div className="space-y-3">
            <p>Fixed preview cutoff: {utc(preview.value.cutoff)}</p>
            <p>
              {preview.value.rows.toLocaleString()} rows including dependencies;{' '}
              {(preview.value.estimatedBytes / 1024 ** 2).toFixed(2)} MiB estimated.
            </p>
            <div className="overflow-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Archive selection preview</caption>
                <thead>
                  <tr>
                    <th>Table</th>
                    <th>Rows</th>
                    <th>From inclusive</th>
                    <th>To exclusive</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.value.tables.map((t) => (
                    <tr key={t.schema + '.' + t.table}>
                      <td className="p-2">
                        {t.schema}.{t.table}
                      </td>
                      <td>{t.rowsPlanned}</td>
                      <td>{t.from ?? 'Any'}</td>
                      <td>{t.to ?? 'FK dependency'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {preview.value.warnings.map((w) => (
              <p className="text-sm" key={w}>
                {w}
              </p>
            ))}
            {mode === 'MOVE' && (
              <>
                <p className="rounded border border-amber-500 p-3 text-sm">
                  Each MOVE run verifies the copied rows and completes an automatic source backup. A
                  verification or backup failure deletes nothing. Source changes are checked again
                  before deletion.
                </p>
                <label className="grid gap-1 text-sm">
                  Type {sourceName} to authorize scheduled MOVE
                  <Input
                    aria-label="Confirm source project name"
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                  />
                </label>
                <label className="flex gap-2 text-sm">
                  <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                  I authorize scheduled deletion only after successful verification and automatic
                  backup.
                </label>
              </>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => (step ? setStep(step - 1) : onClose())}
          >
            {step ? 'Back' : 'Cancel'}
          </Button>
          {step === 0 ? (
            <Button disabled={!name.trim() || busy} onClick={() => setStep(1)}>
              Choose tables
            </Button>
          ) : step === 1 ? (
            <Button
              disabled={busy || !selection.some((s) => s.mode === 'RANGE')}
              onClick={() => void run(false)}
            >
              {busy ? 'Preparing preview...' : 'Run dry-run preview'}
            </Button>
          ) : (
            <Button
              disabled={
                busy || !validPreview || (mode === 'MOVE' && (typed !== sourceName || !ack))
              }
              onClick={() => void run(true)}
            >
              {busy ? 'Saving...' : 'Save archive rule'}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
function ArchiveRuns({
  org,
  project,
  rule,
  canManage,
  onClose,
}: {
  org: string;
  project: string;
  rule: ArchiveRule;
  canManage: boolean;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const runs = useQuery({
    queryKey: ['archive-runs', org, project, rule.id],
    queryFn: () => archiveApi.runs(org, project, rule.id),
    refetchInterval: 2000,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Runs for {rule.name}</DialogTitle>
          <DialogDescription>
            Each run is a normal data transfer with its own verification, backup and report.
          </DialogDescription>
        </DialogHeader>
        {error && <p role="alert">{error}</p>}
        {runs.isPending ? (
          <p role="status">Loading runs...</p>
        ) : runs.isError ? (
          <p role="alert">{describeError(runs.error)}</p>
        ) : !runs.data?.length ? (
          <p>No runs yet.</p>
        ) : (
          runs.data.map((run) => (
            <div className="space-y-2 rounded border p-3" key={run.id}>
              <p className="text-sm">
                {run.mode} / {run.status} / {utc(run.createdAt)}
              </p>
              <p className="text-muted-foreground text-xs">
                {run.sourceBackupId
                  ? 'Automatic backup recorded'
                  : 'Backup is required before MOVE deletion'}
              </p>
              {run.errorMessage && <p className="text-destructive text-sm">{run.errorMessage}</p>}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" asChild>
                  <Link href={`/dashboard/${org}/projects/${project}/transfer?run=${run.id}`}>
                    Open transfer report
                  </Link>
                </Button>
                {canManage && !['COMPLETED', 'FAILED', 'CANCELLED'].includes(run.status) && (
                  <Button
                    variant="outline"
                    onClick={() =>
                      void transferApi
                        .cancel(org, project, run.id)
                        .then(() => runs.refetch())
                        .catch((e) => setError(describeError(e)))
                    }
                  >
                    Cancel run
                  </Button>
                )}
              </div>
            </div>
          ))
        )}
      </DialogContent>
    </Dialog>
  );
}
