'use client';

import { IconDatabaseExport } from '@/components/icons';
import { StatePanel } from '@/components/states/states';
import { Skeleton } from '@/components/ui/skeleton';
import { useOrgAccess } from '@/lib/orgs/queries';
import { statusLabel } from '@/lib/projects/display';
import { useProject } from '@/lib/projects/queries';
import { BackupsSection } from './backups-section';
import { ExportSection } from './export-section';
import { ScheduleSection } from './schedule-section';

/** The Backups tab: backups, data export and the automatic schedule. */
export function ProjectBackups({ orgSlug, projectSlug }: { orgSlug: string; projectSlug: string }) {
  const { can, isLoading } = useOrgAccess(orgSlug);
  const { data: project } = useProject(orgSlug, projectSlug);
  if (isLoading || !project) return <Skeleton className="h-64 w-full" />;

  if (!can('backup.read')) {
    return (
      <StatePanel
        icon={<IconDatabaseExport className="size-6" aria-hidden="true" />}
        title="Backups are hidden for your role"
        description="Ask an owner, admin or developer of this organization for access."
      />
    );
  }
  const active = project.status === 'ACTIVE';
  const paused = project.status === 'PAUSED';
  if (!active && !paused) {
    return (
      <StatePanel
        icon={<IconDatabaseExport className="size-6" aria-hidden="true" />}
        title="Backups are not available yet"
        description={`This project is ${statusLabel(project.status).toLowerCase()}. Backups appear here once it is active.`}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <BackupsSection
        orgSlug={orgSlug}
        projectRef={project.ref}
        projectName={project.name}
        tier={project.tier}
        environment={project.environment}
        projectActive={active}
        can={{
          create: can('backup.create'),
          download: can('backup.download'),
          restore: can('backup.restore'),
          remove: can('backup.delete'),
        }}
      />
      {(can('export.create') || can('export.download')) && (
        <ExportSection orgSlug={orgSlug} projectRef={project.ref} projectActive={active} />
      )}
      {can('backup.schedule') && <ScheduleSection orgSlug={orgSlug} projectRef={project.ref} />}
    </div>
  );
}
