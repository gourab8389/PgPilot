'use client';

import { roleHasPermission } from '@pg-pilot/types';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { cn } from 'cn';
import { ArrowLeft, IconDatabase } from '@/components/icons';
import { NotFoundState, PageSkeleton, StatePanel } from '@/components/states/states';
import { describeError } from '@/lib/api/describe-error';
import { isApiError } from '@/lib/api/errors';
import { useOrgAccess } from '@/lib/orgs/queries';
import { useProject } from '@/lib/projects/queries';
import { EnvironmentBadge, ProjectStatusBadge } from './badges';
import { PROJECT_NAV, projectNavHref } from './project-nav';

/** Header and tab navigation shared by every page of a project. */
export function ProjectShell({
  orgSlug,
  projectSlug,
  children,
}: {
  orgSlug: string;
  projectSlug: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const { role } = useOrgAccess(orgSlug);
  const project = useProject(orgSlug, projectSlug);

  if (project.isPending) return <PageSkeleton />;
  if (project.isError) {
    return isApiError(project.error, 404) ? (
      <NotFoundState href={`/dashboard/${orgSlug}/projects`} label="Back to projects" />
    ) : (
      <StatePanel title="Could not load this project" description={describeError(project.error)} />
    );
  }

  const tabs = PROJECT_NAV.filter((item) => role && roleHasPermission(role, item.permission));

  return (
    <div className="max-w-content mx-auto flex flex-col gap-6">
      <div className="flex flex-col gap-4">
        <Link
          href={`/dashboard/${orgSlug}/projects`}
          className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1 text-sm"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          All projects
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <span className="bg-accent text-primary flex size-11 items-center justify-center rounded-xl">
            <IconDatabase className="size-6" aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-col">
            <h1 className="truncate text-2xl font-semibold tracking-tight">{project.data.name}</h1>
            <span className="text-muted-foreground font-mono text-xs">{project.data.slug}</span>
          </div>
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            <ProjectStatusBadge status={project.data.status} />
            <EnvironmentBadge environment={project.data.environment} />
          </div>
        </div>
      </div>

      <nav aria-label="Project" className="-mb-px overflow-x-auto border-b">
        <ul className="flex gap-1">
          {tabs.map((tab) => {
            const href = projectNavHref(orgSlug, projectSlug, tab.segment);
            const active = tab.segment ? pathname.startsWith(href) : pathname === href;
            return (
              <li key={tab.label}>
                <Link
                  href={href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'focus-visible:ring-ring/50 flex items-center gap-2 border-b-2 px-3 py-2 text-sm whitespace-nowrap outline-none focus-visible:ring-[3px]',
                    active
                      ? 'border-primary text-foreground font-medium'
                      : 'text-muted-foreground hover:text-foreground border-transparent',
                  )}
                >
                  <tab.icon className="size-4" aria-hidden="true" />
                  {tab.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {children}
    </div>
  );
}
