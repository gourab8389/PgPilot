'use client';

import { MAX_PROJECTS_PER_ORG, PROJECT_STATUSES, type ProjectStatus } from '@pg-pilot/types';
import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  IconBucket,
  IconDatabase,
  IconServer,
  LayoutGrid,
  List,
  Plus,
  Search,
} from '@/components/icons';
import { Spinner, StatePanel } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { describeError } from '@/lib/api/describe-error';
import { useSession } from '@/lib/auth/session';
import { useOrgAccess } from '@/lib/orgs/queries';
import { createProjectBlocker, statusLabel } from '@/lib/projects/display';
import { useProjects } from '@/lib/projects/queries';
import { NewProjectDialog } from './new-project-dialog';
import { ProjectCard, ProjectRow } from './project-card';

const ALL = 'all';
const VIEW_KEY = 'spx-projects-view';
type View = 'grid' | 'list';

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

function readView(): View {
  try {
    return window.localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

const noSubscription = () => () => {};

/** Decorative empty-state illustration built from product icons. */
function EmptyIllustration() {
  return (
    <div className="flex items-end gap-3" aria-hidden="true">
      {[IconServer, IconDatabase, IconBucket].map((Icon, index) => (
        <span
          key={index}
          className={`bg-accent text-primary flex items-center justify-center rounded-2xl border ${index === 1 ? 'size-20' : 'size-14'}`}
        >
          <Icon className={index === 1 ? 'size-10' : 'size-7'} />
        </span>
      ))}
    </div>
  );
}

/** "New project" button, disabled with an explanation when creation is not possible. */
export function NewProjectButton({
  blocker,
  onClick,
}: {
  blocker: string | null;
  onClick: () => void;
}) {
  if (!blocker) {
    return (
      <Button onClick={onClick}>
        <Plus aria-hidden="true" />
        New project
      </Button>
    );
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <Tooltip>
        <TooltipTrigger asChild>
          {/* A disabled button cannot be focused, so the wrapper carries the tooltip. */}
          <span tabIndex={0} className="rounded-md">
            <Button disabled aria-describedby="new-project-blocked">
              <Plus aria-hidden="true" />
              New project
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>{blocker}</TooltipContent>
      </Tooltip>
      <p id="new-project-blocked" className="text-muted-foreground max-w-64 text-right text-xs">
        {blocker}
      </p>
    </div>
  );
}

export function ProjectsPage({ orgSlug }: { orgSlug: string }) {
  const { can, org } = useOrgAccess(orgSlug);
  const { isVerified } = useSession();
  // Saved preference (grid during SSR), overridden by the toggle for this visit.
  const storedView = useSyncExternalStore(noSubscription, readView, () => 'grid' as View);
  const [chosenView, setView] = useState<View | null>(null);
  const view = chosenView ?? storedView;
  const [searchInput, setSearchInput] = useState('');
  const [status, setStatus] = useState<ProjectStatus | undefined>();
  const [creating, setCreating] = useState(false);
  const search = useDebounced(searchInput.trim(), 300);
  const filtered = !!search || !!status;

  const projects = useProjects(orgSlug, { search: search || undefined, status });
  const all = useProjects(orgSlug, {}, 1); // total count across all statuses, for the limit
  const items = projects.data?.pages.flatMap((page) => page.items) ?? [];
  const total = projects.data?.pages[0]?.total;

  const blocker = org
    ? createProjectBlocker({
        canCreate: can('project.create'),
        isVerified,
        projectCount: all.data?.pages[0]?.total,
        limit: MAX_PROJECTS_PER_ORG,
      })
    : 'Loading…';
  const showCreate = can('project.create');

  const changeView = (next: string) => {
    if (next !== 'grid' && next !== 'list') return;
    setView(next);
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Preference only.
    }
  };

  return (
    <div className="max-w-content mx-auto flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
          <p className="text-muted-foreground">
            {total === undefined
              ? 'Postgres projects in this organization.'
              : `${total} project${total === 1 ? '' : 's'}`}
          </p>
        </div>
        {showCreate && <NewProjectButton blocker={blocker} onClick={() => setCreating(true)} />}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search projects"
            aria-label="Search projects"
            className="pl-8"
          />
        </div>
        <Select
          value={status ?? ALL}
          onValueChange={(v) => setStatus(v === ALL ? undefined : (v as ProjectStatus))}
        >
          <SelectTrigger className="w-full sm:w-48" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All statuses</SelectItem>
            {PROJECT_STATUSES.filter((s) => s !== 'DELETED').map((s) => (
              <SelectItem key={s} value={s}>
                {statusLabel(s)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <ToggleGroup
          type="single"
          value={view}
          onValueChange={changeView}
          variant="outline"
          aria-label="View"
        >
          <ToggleGroupItem value="grid" aria-label="Grid view">
            <LayoutGrid aria-hidden="true" />
          </ToggleGroupItem>
          <ToggleGroupItem value="list" aria-label="List view">
            <List aria-hidden="true" />
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {projects.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
          <span className="sr-only">Loading projects</span>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
      ) : projects.isError ? (
        <StatePanel title="Could not load projects" description={describeError(projects.error)} />
      ) : items.length === 0 ? (
        filtered ? (
          <StatePanel
            icon={<Search className="size-6" aria-hidden="true" />}
            title="No matching projects"
            description="Try a different search or status."
          >
            <Button variant="outline" onClick={() => (setSearchInput(''), setStatus(undefined))}>
              Clear filters
            </Button>
          </StatePanel>
        ) : (
          <div className="flex flex-col items-center gap-6 rounded-xl border border-dashed px-6 py-16 text-center">
            <EmptyIllustration />
            <div className="flex max-w-md flex-col gap-2">
              <h2 className="text-lg font-semibold">Create your first project</h2>
              <p className="text-muted-foreground text-sm">
                Each project is a managed Postgres database with its own connection details, query
                editor and backups.
              </p>
            </div>
            {showCreate ? (
              <NewProjectButton blocker={blocker} onClick={() => setCreating(true)} />
            ) : (
              <p className="text-muted-foreground text-sm">
                Ask an owner, admin or developer to create one.
              </p>
            )}
          </div>
        )
      ) : view === 'grid' ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((project) => (
            <ProjectCard key={project.id} orgSlug={orgSlug} project={project} />
          ))}
        </div>
      ) : (
        <ul className="bg-card divide-y overflow-hidden rounded-lg border">
          {items.map((project) => (
            <ProjectRow key={project.id} orgSlug={orgSlug} project={project} />
          ))}
        </ul>
      )}

      {projects.hasNextPage && (
        <Button
          variant="outline"
          className="self-center"
          onClick={() => projects.fetchNextPage()}
          disabled={projects.isFetchingNextPage}
        >
          {projects.isFetchingNextPage && <Spinner label="Loading" />}
          Load more
        </Button>
      )}

      {showCreate && (
        <NewProjectDialog
          orgSlug={orgSlug}
          isVerified={isVerified}
          open={creating}
          onOpenChange={setCreating}
        />
      )}
    </div>
  );
}
