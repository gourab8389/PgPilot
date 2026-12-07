'use client';

import { roleHasPermission, type OrgRole } from '@pg-pilot/types';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  IconBuilding,
  IconCode,
  IconDatabase,
  IconBolt,
  IconBucket,
  IconDatabaseExport,
  IconPlugConnected,
  Search,
} from '@/components/icons';
import { projectHref } from '@/components/projects/project-card';
import { projectNavHref, projectSlugFromPath } from '@/components/projects/project-nav';
import { useProjects } from '@/lib/projects/queries';
import { Button } from '@/components/ui/button';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import type { OrgSummary } from '@/lib/api/endpoints';
import { DASHBOARD_NAV, navHref } from './nav-items';

/** Cmd/Ctrl+K palette. For now: navigation within the org and switching organizations. */
export function CommandPalette({
  orgSlug,
  role,
  orgs,
}: {
  orgSlug: string;
  role: OrgRole | undefined;
  orgs: OrgSummary[] | undefined;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const currentProject = projectSlugFromPath(pathname);
  const canConnect = !!role && roleHasPermission(role, 'project.credentials.read');
  const canQuery = !!role && roleHasPermission(role, 'query.read');
  const canBackup = !!role && roleHasPermission(role, 'backup.read');
  const canTransfer = !!role && roleHasPermission(role, 'transfer.read');
  const canArchive = !!role && roleHasPermission(role, 'archive.read');
  const canApi = !!role && roleHasPermission(role, 'dataapi.read');
  const canStorage = !!role && roleHasPermission(role, 'storage.read');
  const [open, setOpen] = useState(false);
  const canReadProjects = !!role && roleHasPermission(role, 'project.read');
  // Loaded when the palette opens; cmdk filters the names as you type.
  const projects = useProjects(orgSlug, {}, 50, open && canReadProjects);
  const projectItems = projects.data?.pages.flatMap((page) => page.items) ?? [];

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="text-muted-foreground hidden w-56 justify-start gap-2 md:flex"
        onClick={() => setOpen(true)}
      >
        <Search aria-hidden="true" />
        <span className="flex-1 text-left">Search…</span>
        <kbd className="bg-muted rounded border px-1.5 text-[10px] font-medium">Ctrl K</kbd>
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="md:hidden"
        aria-label="Open command palette"
        onClick={() => setOpen(true)}
      >
        <Search aria-hidden="true" />
      </Button>
      <CommandDialog open={open} onOpenChange={setOpen}>
        <CommandInput placeholder="Type a command or search…" />
        <CommandList>
          <CommandEmpty>No results.</CommandEmpty>
          <CommandGroup heading="Navigate">
            {DASHBOARD_NAV.filter((item) => role && roleHasPermission(role, item.permission)).map(
              (item) => (
                <CommandItem key={item.label} onSelect={() => go(navHref(orgSlug, item.segment))}>
                  <item.icon aria-hidden="true" />
                  {item.label}
                </CommandItem>
              ),
            )}
          </CommandGroup>
          {currentProject &&
            (canConnect || canQuery || canBackup || canStorage || canApi || canTransfer) && (
              <CommandGroup heading="This project">
                {canConnect && (
                  <CommandItem
                    value={`connect ${currentProject}`}
                    onSelect={() => go(projectNavHref(orgSlug, currentProject, 'connect'))}
                  >
                    <IconPlugConnected aria-hidden="true" />
                    Connect
                  </CommandItem>
                )}
                {canQuery && (
                  <CommandItem
                    value={`query editor sql ${currentProject}`}
                    onSelect={() => go(projectNavHref(orgSlug, currentProject, 'query'))}
                  >
                    <IconCode aria-hidden="true" />
                    Query editor
                  </CommandItem>
                )}
                {canQuery && (
                  <CommandItem
                    value={`table editor database spreadsheet ${currentProject}`}
                    onSelect={() => go(projectNavHref(orgSlug, currentProject, 'tables'))}
                  >
                    <IconDatabase aria-hidden="true" />
                    Table Editor
                  </CommandItem>
                )}
                {canTransfer && (
                  <CommandItem
                    value={`transfer copy move ${currentProject}`}
                    onSelect={() => go(projectNavHref(orgSlug, currentProject, 'transfer'))}
                  >
                    <IconDatabaseExport aria-hidden="true" />
                    Transfer
                  </CommandItem>
                )}
                {canReadProjects && (
                  <CommandItem
                    value={`storage insights database size growth quota ${currentProject}`}
                    onSelect={() =>
                      go(projectNavHref(orgSlug, currentProject, '') + '#storage-insights')
                    }
                  >
                    <IconDatabase aria-hidden="true" />
                    Storage insights
                  </CommandItem>
                )}
                {canArchive && (
                  <CommandItem
                    value={`archive rules schedule ${currentProject}`}
                    onSelect={() => go(projectNavHref(orgSlug, currentProject, 'archive'))}
                  >
                    <IconDatabaseExport aria-hidden="true" />
                    Archive
                  </CommandItem>
                )}
                {canBackup && (
                  <CommandItem
                    value={`backups restore export ${currentProject}`}
                    onSelect={() => go(projectNavHref(orgSlug, currentProject, 'backups'))}
                  >
                    <IconDatabaseExport aria-hidden="true" />
                    Backups
                  </CommandItem>
                )}
                {canApi && (
                  <CommandItem
                    value={`api data api rest realtime explorer ${currentProject}`}
                    onSelect={() => go(projectNavHref(orgSlug, currentProject, 'api'))}
                  >
                    <IconBolt aria-hidden="true" />
                    API
                  </CommandItem>
                )}
                {canStorage && (
                  <CommandItem
                    value={`storage files buckets upload ${currentProject}`}
                    onSelect={() => go(projectNavHref(orgSlug, currentProject, 'storage'))}
                  >
                    <IconBucket aria-hidden="true" />
                    Storage
                  </CommandItem>
                )}
              </CommandGroup>
            )}
          {projectItems.length > 0 && (
            <>
              <CommandSeparator />
              <CommandGroup heading="Projects">
                {projectItems.map((project) => (
                  <CommandItem
                    key={project.id}
                    value={`project ${project.name} ${project.slug}`}
                    onSelect={() => go(projectHref(orgSlug, project))}
                  >
                    <IconDatabase aria-hidden="true" />
                    {project.name}
                  </CommandItem>
                ))}
              </CommandGroup>
            </>
          )}
          {orgs && orgs.length > 1 && (
            <>
              <CommandSeparator />
              <CommandGroup heading="Switch organization">
                {orgs.map((org) => (
                  <CommandItem key={org.id} onSelect={() => go(`/dashboard/${org.slug}`)}>
                    <IconBuilding aria-hidden="true" />
                    {org.name}
                  </CommandItem>
                ))}
              </CommandGroup>
            </>
          )}
        </CommandList>
      </CommandDialog>
    </>
  );
}
