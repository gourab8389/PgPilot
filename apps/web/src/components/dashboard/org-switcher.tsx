'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Check, ChevronsUpDown, IconBuilding, IconUser, Plus } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import type { OrgSummary } from '@/lib/api/endpoints';
import { CreateOrgDialog } from './create-org-dialog';
import { roleLabel } from './role';

export function OrgSwitcher({
  orgs,
  current,
}: {
  orgs: OrgSummary[] | undefined;
  current: OrgSummary | undefined;
}) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  if (!orgs || !current) return <Skeleton className="h-8 w-40" />;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="max-w-[calc(100vw-13rem)] gap-2 sm:max-w-56">
            {current.type === 'PERSONAL' ? (
              <IconUser className="size-4" aria-hidden="true" />
            ) : (
              <IconBuilding className="size-4" aria-hidden="true" />
            )}
            <span className="truncate font-medium">{current.name}</span>
            {/* The accessible name starts with the visible org name (WCAG 2.5.3). */}
            <span className="sr-only">, switch organization</span>
            <ChevronsUpDown className="text-muted-foreground size-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          <DropdownMenuLabel>Organizations</DropdownMenuLabel>
          {orgs.map((org) => (
            <DropdownMenuItem
              key={org.id}
              onSelect={() => router.push(`/dashboard/${org.slug}`)}
              className="gap-2"
            >
              {org.type === 'PERSONAL' ? (
                <IconUser aria-hidden="true" />
              ) : (
                <IconBuilding aria-hidden="true" />
              )}
              <span className="flex-1 truncate">{org.name}</span>
              {org.type === 'PERSONAL' && <Badge variant="outline">Personal</Badge>}
              <Badge variant="secondary">{roleLabel(org.role)}</Badge>
              {org.id === current.id && <Check className="size-4" aria-label="Current" />}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setCreating(true)} className="gap-2">
            <Plus aria-hidden="true" />
            Create organization
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <CreateOrgDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}
