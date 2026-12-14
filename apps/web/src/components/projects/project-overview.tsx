'use client';

import { QuotaUsage } from './quota-usage';
import { ProjectStorageInsights } from './storage-insights';
import { canTransition, type ProjectStatus } from '@pg-pilot/types';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { IconAlertTriangle } from '@/components/icons';
import { Spinner } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { describeError } from '@/lib/api/describe-error';
import type { Project } from '@/lib/api/endpoints';
import { formatDateTime } from '@/lib/format';
import { useOrgAccess } from '@/lib/orgs/queries';
import {
  formatCpu,
  formatMemory,
  PROJECT_ENVIRONMENT_LABELS,
  PROJECT_TIER_DETAILS,
  regionLabel,
} from '@/lib/projects/display';
import { useProject, useProjectAction } from '@/lib/projects/queries';
import { ProjectStatusBadge } from './badges';

const PROGRESS_TEXT: Partial<Record<ProjectStatus, string>> = {
  PENDING: 'Queued. Provisioning starts in a moment.',
  PROVISIONING: 'Creating your Postgres database. This usually takes under a minute.',
  RESTORING: 'Restoring your backup into this new project…',
  DELETING: 'Deleting this project and its database…',
};

/** Indeterminate progress bar for background work. */
function Progress({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-3" role="status" aria-live="polite">
      <p className="text-sm">{label}</p>
      <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full" aria-hidden="true">
        <div className="bg-primary h-full w-1/3 animate-pulse rounded-full" />
      </div>
    </div>
  );
}

/** Status, progress and the actions that make sense for the current status. */
function StatusCard({
  orgSlug,
  project,
  onAwait,
}: {
  orgSlug: string;
  project: Project;
  onAwait: (status: ProjectStatus | null) => void;
}) {
  const { can } = useOrgAccess(orgSlug);
  const canUpdate = can('project.update');
  const pause = useProjectAction(orgSlug, project.slug, 'pause');
  const resume = useProjectAction(orgSlug, project.slug, 'resume');
  const retry = useProjectAction(orgSlug, project.slug, 'retry');
  const [requested, setRequested] = useState<'pause' | 'resume' | null>(null);

  const run = async (
    action: typeof pause,
    expect: ProjectStatus | null,
    message: string,
    kind: 'pause' | 'resume' | null,
  ) => {
    try {
      await action.mutateAsync();
      setRequested(kind);
      onAwait(expect);
      toast.success(message);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  // A pause or resume was accepted and the worker has neither finished nor given up.
  const gaveUp = /^(Pause|Resume) failed/.test(project.statusMessage ?? '');
  const waiting =
    !gaveUp &&
    ((requested === 'pause' && project.status === 'ACTIVE') ||
      (requested === 'resume' && project.status === 'PAUSED'));
  const progress = waiting
    ? requested === 'pause'
      ? 'Pausing: stopping the database…'
      : 'Resuming: starting the database…'
    : PROGRESS_TEXT[project.status];

  return (
    <Card className="shadow-card">
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <CardTitle>Status</CardTitle>
        <ProjectStatusBadge status={project.status} />
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        {progress && <Progress label={progress} />}

        {project.status === 'FAILED' && (
          <div className="flex flex-col gap-3">
            <p className="text-destructive flex items-start gap-2">
              <IconAlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{project.statusMessage ?? 'Provisioning failed.'}</span>
            </p>
            {canUpdate && (
              <Button
                className="w-fit"
                disabled={retry.isPending}
                onClick={() => run(retry, null, 'Retrying provisioning', null)}
              >
                {retry.isPending && <Spinner label="Retrying" />}
                Retry
              </Button>
            )}
          </div>
        )}

        {project.status === 'ACTIVE' && !waiting && (
          <div className="flex flex-col gap-2">
            <p
              className={
                project.statusMessage
                  ? 'flex items-start gap-2 text-amber-600 dark:text-amber-400'
                  : 'text-muted-foreground'
              }
              role={project.statusMessage ? 'alert' : undefined}
            >
              {project.statusMessage && (
                <IconAlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              )}
              <span>
                {project.statusMessage ?? 'Your database is running and accepting connections.'}
              </span>
            </p>
            {canUpdate && /password no longer works/.test(project.statusMessage ?? '') && (
              <Button asChild className="w-fit">
                <Link href={`/dashboard/${orgSlug}/projects/${project.slug}/connect`}>
                  Fix password
                </Link>
              </Button>
            )}
          </div>
        )}
        {project.status === 'PAUSED' && !waiting && (
          <p className="text-muted-foreground">
            {project.statusMessage ?? 'Paused: the database refuses connections until resumed.'}
          </p>
        )}

        {canUpdate && canTransition(project.status, 'PAUSED') && (
          <Button
            variant="outline"
            className="w-fit"
            disabled={pause.isPending || waiting}
            onClick={() => run(pause, 'PAUSED', 'Pausing project', 'pause')}
          >
            {(pause.isPending || waiting) && <Spinner label="Pausing" />}
            Pause
          </Button>
        )}
        {canUpdate && project.status === 'PAUSED' && (
          <Button
            className="w-fit"
            disabled={resume.isPending || waiting}
            onClick={() => run(resume, 'ACTIVE', 'Resuming project', 'resume')}
          >
            {(resume.isPending || waiting) && <Spinner label="Resuming" />}
            Resume
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

export function ProjectOverview({
  orgSlug,
  projectSlug,
}: {
  orgSlug: string;
  projectSlug: string;
}) {
  const [awaiting, setAwaiting] = useState<ProjectStatus | null>(null);
  const { data: project } = useProject(orgSlug, projectSlug, awaiting);
  if (!project) return null;

  const { resources } = project;
  const rows: [string, React.ReactNode][] = [
    ['Environment', PROJECT_ENVIRONMENT_LABELS[project.environment]],
    [
      'Tier',
      `${PROJECT_TIER_DETAILS[project.tier].label}: ${PROJECT_TIER_DETAILS[project.tier].summary}`,
    ],
    ['Postgres version', project.postgresVersion],
    ['Region', regionLabel(project.region)],
    ['CPU', formatCpu(resources.cpuLimit, resources.kind)],
    ['Memory (RAM)', formatMemory(resources.memoryLimitMb)],
    ['Max connections', String(resources.maxConnections)],
    ['Created by', project.createdBy.name],
    ['Created', formatDateTime(project.createdAt)],
    [
      'Project ID',
      <span key="id" className="font-mono text-xs break-all">
        {project.id}
      </span>,
    ],
  ];

  return (
    <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
      <Card className="shadow-card">
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_1fr]">
            {rows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
      <StatusCard orgSlug={orgSlug} project={project} onAwait={(status) => setAwaiting(status)} />
      <QuotaUsage
        orgSlug={orgSlug}
        projectSlug={projectSlug}
        active={project.status === 'ACTIVE'}
      />
      <ProjectStorageInsights
        org={orgSlug}
        project={projectSlug}
        sourceName={project.name}
        active={project.status === 'ACTIVE'}
      />
    </div>
  );
}
