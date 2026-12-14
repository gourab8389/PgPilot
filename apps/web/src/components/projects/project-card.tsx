import Link from 'next/link';
import { IconDatabase } from '@/components/icons';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Project } from '@/lib/api/endpoints';
import { formatDate } from '@/lib/format';
import { PROJECT_TIER_DETAILS } from '@/lib/projects/display';
import { EnvironmentBadge, ProjectStatusBadge } from './badges';

export function projectHref(orgSlug: string, project: Pick<Project, 'slug'>) {
  return `/dashboard/${orgSlug}/projects/${project.slug}`;
}

/** Grid view card; the whole card is one link. */
export function ProjectCard({ orgSlug, project }: { orgSlug: string; project: Project }) {
  return (
    <Link
      href={projectHref(orgSlug, project)}
      className="focus-visible:ring-ring/50 rounded-xl outline-none focus-visible:ring-[3px]"
    >
      <Card className="shadow-card hover:border-primary/40 h-full transition-colors">
        <CardHeader className="flex flex-row items-start gap-3">
          <span className="bg-accent text-primary flex size-10 shrink-0 items-center justify-center rounded-lg">
            <IconDatabase className="size-5" aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <CardTitle className="truncate">{project.name}</CardTitle>
            <span className="text-muted-foreground truncate font-mono text-xs">{project.slug}</span>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <ProjectStatusBadge status={project.status} />
            <EnvironmentBadge environment={project.environment} />
          </div>
          <p className="text-muted-foreground text-xs">
            {PROJECT_TIER_DETAILS[project.tier].label} · Postgres {project.postgresVersion} ·
            Created {formatDate(project.createdAt)}
          </p>
        </CardContent>
      </Card>
    </Link>
  );
}

/** List view row. */
export function ProjectRow({ orgSlug, project }: { orgSlug: string; project: Project }) {
  return (
    <li>
      <Link
        href={projectHref(orgSlug, project)}
        className="hover:bg-accent/60 focus-visible:ring-ring/50 flex flex-col gap-2 px-4 py-3 outline-none focus-visible:ring-[3px] sm:flex-row sm:items-center sm:gap-4"
      >
        <span className="flex min-w-0 flex-1 items-center gap-3">
          <IconDatabase className="text-primary size-5 shrink-0" aria-hidden="true" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{project.name}</span>
            <span className="text-muted-foreground truncate font-mono text-xs">{project.slug}</span>
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-2">
          <ProjectStatusBadge status={project.status} />
          <EnvironmentBadge environment={project.environment} />
          <span className="text-muted-foreground text-xs">
            {PROJECT_TIER_DETAILS[project.tier].label} · {formatDate(project.createdAt)}
          </span>
        </span>
      </Link>
    </li>
  );
}
