'use client';

import type { AuditAction } from '@pg-pilot/types';
import { useState } from 'react';
import { ChevronRight, IconListDetails } from '@/components/icons';
import { PageSkeleton, Spinner, StatePanel } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { describeError } from '@/lib/api/describe-error';
import type { AuditLogEntry } from '@/lib/api/endpoints';
import { AUDIT_ACTION_DETAILS, ORG_AUDIT_FILTER_ACTIONS } from '@/lib/audit/actions';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { useAuditLogs, useMembers, useOrgAccess, type AuditFilters } from '@/lib/orgs/queries';

const ALL = 'all';

function When({ value }: { value: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time
          dateTime={value}
          tabIndex={0}
          className="text-muted-foreground cursor-default text-sm whitespace-nowrap"
        >
          {formatRelativeTime(value)}
        </time>
      </TooltipTrigger>
      <TooltipContent>{formatDateTime(value)}</TooltipContent>
    </Tooltip>
  );
}

function AuditEntryRow({ entry }: { entry: AuditLogEntry }) {
  const details = AUDIT_ACTION_DETAILS[entry.action] ?? {
    label: entry.action,
    icon: IconListDetails,
  };
  const Icon = details.icon;
  const hasMetadata = Object.keys(entry.metadata ?? {}).length > 0;

  return (
    <li className="py-3">
      <Collapsible>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
          <span className="bg-accent text-primary flex size-8 shrink-0 items-center justify-center rounded-lg">
            <Icon className="size-4" aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="font-medium">{details.label}</span>
            <span className="text-muted-foreground truncate text-sm">
              {entry.actor ? `${entry.actor.name} · ${entry.actor.email}` : 'System'}
              {' · '}
              <span className="font-mono text-xs">{entry.action}</span>
            </span>
          </div>
          <div className="flex items-center gap-2">
            <When value={entry.createdAt} />
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="group"
                aria-label={`Details for ${details.label}`}
              >
                <ChevronRight
                  className="transition-transform group-data-[state=open]:rotate-90"
                  aria-hidden="true"
                />
                Details
              </Button>
            </CollapsibleTrigger>
          </div>
        </div>
        <CollapsibleContent>
          <dl className="bg-muted/50 mt-3 grid gap-x-4 gap-y-1 rounded-lg p-3 text-sm sm:grid-cols-[8rem_1fr]">
            <dt className="text-muted-foreground">Target</dt>
            <dd className="font-mono text-xs break-all">
              {entry.targetType} {entry.targetId}
            </dd>
            <dt className="text-muted-foreground">IP address</dt>
            <dd className="font-mono text-xs">{entry.ip ?? '—'}</dd>
            <dt className="text-muted-foreground">User agent</dt>
            <dd className="text-xs break-all">{entry.userAgent ?? '—'}</dd>
            <dt className="text-muted-foreground">Metadata</dt>
            <dd>
              {hasMetadata ? (
                <pre className="overflow-x-auto font-mono text-xs">
                  {JSON.stringify(entry.metadata, null, 2)}
                </pre>
              ) : (
                '—'
              )}
            </dd>
          </dl>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/** Groups actions for the filter dropdown: Organization, Members, Invitations, Projects. */
function actionGroups() {
  const groups = new Map<string, AuditAction[]>();
  for (const action of ORG_AUDIT_FILTER_ACTIONS) {
    const group = AUDIT_ACTION_DETAILS[action].group;
    groups.set(group, [...(groups.get(group) ?? []), action]);
  }
  return [...groups.entries()];
}

export function AuditLog({ orgSlug }: { orgSlug: string }) {
  const { can, isLoading } = useOrgAccess(orgSlug);
  const allowed = !isLoading && can('audit.read');
  const [filters, setFilters] = useState<AuditFilters>({});
  const logs = useAuditLogs(orgSlug, filters, allowed);
  const members = useMembers(orgSlug, allowed);
  const memberOptions = members.data?.pages.flatMap((p) => p.items) ?? [];

  if (isLoading) return <PageSkeleton />;
  if (!allowed) {
    return (
      <StatePanel
        icon={<IconListDetails className="size-6" aria-hidden="true" />}
        title="No access to the audit log"
        description="Only owners and admins can view the audit log."
      />
    );
  }

  const entries = logs.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="max-w-content mx-auto flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Audit log</h1>
        <p className="text-muted-foreground">Security-relevant activity in this organization.</p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-action">Action</Label>
          <Select
            value={filters.action ?? ALL}
            onValueChange={(v) =>
              setFilters((f) => ({ ...f, action: v === ALL ? undefined : (v as AuditAction) }))
            }
          >
            <SelectTrigger id="audit-action" className="w-full sm:w-60">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All actions</SelectItem>
              {actionGroups().map(([group, actions]) => (
                <SelectGroup key={group}>
                  <SelectLabel>{group}</SelectLabel>
                  {actions.map((action) => (
                    <SelectItem key={action} value={action}>
                      {AUDIT_ACTION_DETAILS[action].label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-actor">Actor</Label>
          <Select
            value={filters.actorUserId ?? ALL}
            onValueChange={(v) =>
              setFilters((f) => ({ ...f, actorUserId: v === ALL ? undefined : v }))
            }
          >
            <SelectTrigger id="audit-actor" className="w-full sm:w-60">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Anyone</SelectItem>
              {memberOptions.map((m) => (
                <SelectItem key={m.userId} value={m.userId}>
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {logs.isPending ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <span className="sr-only">Loading audit log</span>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : logs.isError ? (
        <StatePanel title="Could not load the audit log" description={describeError(logs.error)} />
      ) : entries.length === 0 ? (
        <StatePanel
          icon={<IconListDetails className="size-6" aria-hidden="true" />}
          title="No matching entries"
          description="Try a different action or actor."
        />
      ) : (
        <ul className="bg-card divide-y rounded-lg border px-4">
          {entries.map((entry) => (
            <AuditEntryRow key={entry.id} entry={entry} />
          ))}
        </ul>
      )}

      {logs.hasNextPage && (
        <Button
          variant="outline"
          className="self-center"
          onClick={() => logs.fetchNextPage()}
          disabled={logs.isFetchingNextPage}
        >
          {logs.isFetchingNextPage && <Spinner label="Loading" />}
          Load more
        </Button>
      )}
    </div>
  );
}
