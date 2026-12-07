'use client';

import { MAX_PROJECTS_PER_ORG } from '@pg-pilot/types';
import { OrgStorageOverview } from '@/components/projects/storage-insights';
import Link from 'next/link';
import { ArrowRight, IconBucket, IconDatabase, IconUsers } from '@/components/icons';
import { ProjectStatusBadge } from '@/components/projects/badges';
import { projectHref } from '@/components/projects/project-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useSession } from '@/lib/auth/session';
import { formatRelativeTime } from '@/lib/format';
import { useOrgAccess } from '@/lib/orgs/queries';
import { useProjects } from '@/lib/projects/queries';
import { roleLabel } from './role';

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: typeof IconDatabase;
  label: string;
  value: number | undefined;
  hint: string;
}) {
  return (
    <Card className="shadow-card">
      <CardHeader className="gap-3">
        <div className="flex items-center justify-between">
          <CardDescription>{label}</CardDescription>
          <span className="bg-accent text-primary flex size-9 items-center justify-center rounded-lg">
            <Icon className="size-5" aria-hidden="true" />
          </span>
        </div>
        <CardTitle className="text-3xl font-semibold tabular-nums">
          {value === undefined ? <Skeleton className="h-9 w-12" /> : value}
        </CardTitle>
        <p className="text-muted-foreground text-xs">{hint}</p>
      </CardHeader>
    </Card>
  );
}

/** Organization overview: project and member counts plus the latest projects. */
export function OrgOverview({ orgSlug }: { orgSlug: string }) {
  const { user } = useSession();
  const { org, can } = useOrgAccess(orgSlug);
  const canReadProjects = !!org && can('project.read');
  const recent = useProjects(orgSlug, {}, 5, canReadProjects);
  const firstName = user?.name.split(' ')[0] ?? '';
  const latest = recent.data?.pages[0]?.items ?? [];
  const projectCount = recent.data?.pages[0]?.total;

  return (
    <div className="max-w-content mx-auto flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">Welcome, {firstName}</h1>
          {org && <Badge variant="secondary">{roleLabel(org.role)}</Badge>}
        </div>
        <div className="text-muted-foreground">
          {org ? (
            org.type === 'PERSONAL' ? (
              "Here's your workspace overview"
            ) : (
              <span className="text-foreground font-medium">{org.name}</span>
            )
          ) : (
            <Skeleton className="h-5 w-64" />
          )}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard
          icon={IconDatabase}
          label="Projects"
          value={projectCount}
          hint={`Up to ${MAX_PROJECTS_PER_ORG} projects per organization`}
        />
        <StatCard
          icon={IconBucket}
          label="Storage"
          value={0}
          hint="Object storage is coming soon"
        />
        <StatCard
          icon={IconUsers}
          label="Members"
          value={org?.memberCount}
          hint={org?.type === 'PERSONAL' ? 'Personal workspace' : 'People in this organization'}
        />
      </div>

      {canReadProjects && (
        <Card className="shadow-card">
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div className="flex flex-col gap-1">
              <CardTitle>Latest projects</CardTitle>
              <CardDescription>The five most recently created projects.</CardDescription>
            </div>
            <Button variant="outline" size="sm" asChild>
              <Link href={`/dashboard/${orgSlug}/projects`}>
                View all
                <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            {recent.isPending ? (
              <div className="flex flex-col gap-2">
                <Skeleton className="h-10" />
                <Skeleton className="h-10" />
              </div>
            ) : latest.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                No projects yet.{' '}
                <Link
                  href={`/dashboard/${orgSlug}/projects`}
                  className="text-primary font-medium underline-offset-4 hover:underline"
                >
                  Create your first project
                </Link>
                .
              </p>
            ) : (
              <ul className="divide-y">
                {latest.map((project) => (
                  <li key={project.id}>
                    <Link
                      href={projectHref(orgSlug, project)}
                      className="hover:bg-accent/60 -mx-2 flex items-center gap-3 rounded-md px-2 py-2.5"
                    >
                      <IconDatabase className="text-primary size-4 shrink-0" aria-hidden="true" />
                      <span className="flex-1 truncate font-medium">{project.name}</span>
                      <ProjectStatusBadge status={project.status} />
                      <span className="text-muted-foreground hidden text-xs sm:inline">
                        {formatRelativeTime(project.createdAt)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
      <OrgStorageOverview org={orgSlug} />
    </div>
  );
}
