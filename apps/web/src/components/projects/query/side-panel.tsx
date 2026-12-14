'use client';

import { cn } from 'cn';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  IconBookmark,
  IconHistory,
  IconShare,
  Loader2,
  Pencil,
  Search,
  Trash2,
} from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { describeError } from '@/lib/api/describe-error';
import type { QueryHistoryItem, SavedQuery } from '@/lib/api/endpoints';
import { formatRelativeTime } from '@/lib/format';
import { formatDuration } from '@/lib/query/format';
import {
  useClearHistory,
  useDeleteHistory,
  useHistory,
  useSavedQueries,
  useSavedQueryMutations,
} from '@/lib/query/queries';
import { SaveQueryDialog } from './dialogs';

const STATUS_LABEL: Record<QueryHistoryItem['status'], string> = {
  SUCCESS: 'Succeeded',
  ERROR: 'Failed',
  CANCELLED: 'Cancelled',
  TIMEOUT: 'Timed out',
};

const firstLine = (sql: string) => sql.trim().split('\n')[0]?.slice(0, 140) ?? '';

/** History (own, newest first) and saved queries (own and shared). */
export function SidePanel({
  orgSlug,
  projectRef,
  canWrite,
  onLoad,
}: {
  orgSlug: string;
  projectRef: string;
  canWrite: boolean;
  onLoad: (sql: string, title?: string, savedQueryId?: string) => void;
}) {
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const history = useHistory(orgSlug, projectRef);
  const saved = useSavedQueries(orgSlug, projectRef);
  const deleteHistory = useDeleteHistory(orgSlug, projectRef);
  const clearHistory = useClearHistory(orgSlug, projectRef);
  const mutations = useSavedQueryMutations(orgSlug, projectRef);
  const [renaming, setRenaming] = useState<SavedQuery | null>(null);

  const historyItems = (history.data?.pages.flatMap((page) => page.items) ?? []).filter(
    (item) => !needle || item.sqlText.toLowerCase().includes(needle),
  );
  const savedItems = (saved.data ?? []).filter(
    (item) =>
      !needle ||
      item.name.toLowerCase().includes(needle) ||
      item.sqlText.toLowerCase().includes(needle),
  );

  const run = async (action: () => Promise<unknown>, done: string) => {
    try {
      await action();
      toast.success(done);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Tabs defaultValue="history" className="min-h-0 flex-1 gap-0">
        <div className="shrink-0 border-b p-2">
          <TabsList className="h-8 w-full">
            <TabsTrigger value="history" className="gap-1.5">
              <IconHistory className="size-3.5" aria-hidden="true" />
              History
            </TabsTrigger>
            <TabsTrigger value="saved" className="gap-1.5">
              <IconBookmark className="size-3.5" aria-hidden="true" />
              Saved
            </TabsTrigger>
          </TabsList>
          <div className="relative mt-2">
            <Search
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2"
              aria-hidden="true"
            />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search"
              aria-label="Search history and saved queries"
              className="h-8 pl-7 text-xs"
            />
          </div>
        </div>

        <TabsContent value="history" className="min-h-0 flex-1 overflow-auto">
          {history.isPending && <Loading />}
          {history.isError && (
            <p className="text-destructive p-3 text-xs">{describeError(history.error)}</p>
          )}
          {history.data && historyItems.length === 0 && (
            <p className="text-muted-foreground p-3 text-xs">
              {needle
                ? 'Nothing matches your search.'
                : 'Queries you run appear here. The last 200 are kept.'}
            </p>
          )}
          {historyItems.length > 0 && (
            <div className="flex justify-end px-2 pt-2">
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  if (window.confirm('Delete your whole query history for this project?')) {
                    void run(() => clearHistory.mutateAsync(), 'History cleared');
                  }
                }}
              >
                <Trash2 aria-hidden="true" />
                Clear history
              </Button>
            </div>
          )}
          <ul aria-label="Query history">
            {historyItems.map((item) => (
              <li
                key={item.id}
                className="group hover:bg-muted/60 flex items-start gap-1 border-b p-2"
              >
                <button
                  type="button"
                  onClick={() => onLoad(item.sqlText)}
                  className="focus-visible:ring-ring/50 min-w-0 flex-1 rounded text-left outline-none focus-visible:ring-[3px]"
                  title="Load into the editor"
                >
                  <code className="line-clamp-2 font-mono text-xs break-all">
                    {firstLine(item.sqlText)}
                  </code>
                  <span className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 text-[11px]">
                    <span
                      className={cn(
                        'font-medium',
                        item.status === 'SUCCESS'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-destructive',
                      )}
                    >
                      {STATUS_LABEL[item.status]}
                    </span>
                    <span>{item.mode === 'write' ? 'read-write' : 'read-only'}</span>
                    <span>{formatDuration(item.durationMs)}</span>
                    {item.rowCount !== null && <span>{item.rowCount} rows</span>}
                    <span>{formatRelativeTime(item.createdAt)}</span>
                  </span>
                </button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Delete from history"
                  onClick={() =>
                    void run(() => deleteHistory.mutateAsync(item.id), 'Removed from history')
                  }
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
          {history.hasNextPage && (
            <div className="p-2">
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                disabled={history.isFetchingNextPage}
                onClick={() => void history.fetchNextPage()}
              >
                Load more
              </Button>
            </div>
          )}
        </TabsContent>

        <TabsContent value="saved" className="min-h-0 flex-1 overflow-auto">
          {saved.isPending && <Loading />}
          {saved.isError && (
            <p className="text-destructive p-3 text-xs">{describeError(saved.error)}</p>
          )}
          {saved.data && savedItems.length === 0 && (
            <p className="text-muted-foreground p-3 text-xs">
              {needle
                ? 'Nothing matches your search.'
                : canWrite
                  ? 'Use Save in the toolbar to keep a query.'
                  : 'Nothing has been shared with you yet.'}
            </p>
          )}
          <ul aria-label="Saved queries">
            {savedItems.map((item) => (
              <li key={item.id} className="hover:bg-muted/60 flex items-start gap-1 border-b p-2">
                <button
                  type="button"
                  onClick={() => onLoad(item.sqlText, item.name, item.id)}
                  className="focus-visible:ring-ring/50 min-w-0 flex-1 rounded text-left outline-none focus-visible:ring-[3px]"
                  title="Load into the editor"
                >
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    <span className="truncate">{item.name}</span>
                    {item.shared && (
                      <Badge variant="secondary" className="shrink-0">
                        <IconShare className="size-3" aria-hidden="true" />
                        Shared
                      </Badge>
                    )}
                  </span>
                  <code className="text-muted-foreground line-clamp-1 font-mono text-xs break-all">
                    {firstLine(item.sqlText)}
                  </code>
                  {!item.own && (
                    <span className="text-muted-foreground text-[11px]">
                      by {item.createdByName}
                    </span>
                  )}
                </button>
                <div className="flex shrink-0">
                  {item.own && canWrite && (
                    <>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Rename ${item.name}`}
                        onClick={() => setRenaming(item)}
                      >
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={
                          item.shared ? `Stop sharing ${item.name}` : `Share ${item.name}`
                        }
                        aria-pressed={item.shared}
                        onClick={() =>
                          void run(
                            () =>
                              mutations.update.mutateAsync({ id: item.id, shared: !item.shared }),
                            item.shared ? 'No longer shared' : 'Shared with the project',
                          )
                        }
                      >
                        <IconShare aria-hidden="true" />
                      </Button>
                    </>
                  )}
                  {canWrite && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Delete ${item.name}`}
                      onClick={() =>
                        void run(() => mutations.remove.mutateAsync(item.id), 'Saved query deleted')
                      }
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </TabsContent>
      </Tabs>

      <SaveQueryDialog
        open={renaming !== null}
        onOpenChange={(open) => !open && setRenaming(null)}
        title="Rename saved query"
        initialName={renaming?.name ?? ''}
        initialShared={renaming?.shared ?? false}
        busy={mutations.update.isPending}
        onSave={(name, shared) => {
          if (!renaming) return;
          void run(
            () => mutations.update.mutateAsync({ id: renaming.id, name, shared }),
            'Saved query updated',
          ).then(() => setRenaming(null));
        }}
      />
    </div>
  );
}

function Loading() {
  return (
    <p role="status" className="text-muted-foreground flex items-center gap-2 p-3 text-xs">
      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
      Loading…
    </p>
  );
}
