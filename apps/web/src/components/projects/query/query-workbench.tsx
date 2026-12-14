'use client';

import { useQueryClient } from '@tanstack/react-query';
import { cn } from 'cn';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Group,
  Panel,
  Separator,
  useDefaultLayout,
  type LayoutStorage,
} from 'react-resizable-panels';
import { toast } from 'sonner';
import { IconCode, IconTable, Plus, X, ChevronDown, ChevronRight } from '@/components/icons';
import { StatePanel } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Skeleton } from '@/components/ui/skeleton';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useIsMobile } from '@/hooks/use-mobile';
import { describeError } from '@/lib/api/describe-error';
import { queryApi } from '@/lib/api/endpoints';
import { useOrgAccess } from '@/lib/orgs/queries';
import { statusLabel } from '@/lib/projects/display';
import { useProject } from '@/lib/projects/queries';
import { formatSql } from '@/lib/query/format';
import { queryKeys, useSavedQueryMutations, useSchema } from '@/lib/query/queries';
import { DangerousStatementDialog, SaveQueryDialog, ShortcutsDialog } from './dialogs';
import { ResultsPanel } from './results-panel';
import { RunToolbar } from './run-toolbar';
import { SchemaBrowser } from './schema-browser';
import { SidePanel } from './side-panel';
import type { SqlEditorHandle } from './sql-editor';
import { TableViewer } from './table-viewer';
import {
  isDirty,
  selectFrom,
  type EditorTab,
  type RunMode,
  type RunView,
  type SqlTab,
} from './types';

// Monaco touches `window`: load it in the browser only.
const SqlEditor = dynamic(() => import('./sql-editor'), {
  ssr: false,
  loading: () => <Skeleton className="h-full w-full rounded-none" />,
});

const DEFAULT_SQL = '-- Press Ctrl/⌘ + Enter to run\nSELECT now();\n';
const PREFS_KEY = 'spx-query-prefs';

/** localStorage that never throws (private windows, blocked storage, server render). */
const safeStorage: LayoutStorage = {
  getItem(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Sizes are a convenience; losing them is fine.
    }
  },
};

let tabCounter = 0;
const newId = () => `tab-${Date.now().toString(36)}-${(tabCounter++).toString(36)}`;
const newSqlTab = (sql = DEFAULT_SQL, title?: string, savedQueryId?: string): SqlTab => ({
  kind: 'sql',
  id: newId(),
  title: title ?? `Query ${tabCounter}`,
  sql,
  savedSql: savedQueryId ? sql : '',
  savedQueryId,
});

interface Stored {
  tabs: EditorTab[];
  active: string;
  mode: RunMode;
  limit: number;
}

function loadStored(storageKey: string, canWrite: boolean): Stored {
  const fresh = newSqlTab();
  const result: Stored = { tabs: [fresh], active: fresh.id, mode: 'read', limit: 1000 };
  try {
    const prefs = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? 'null') as {
      limit?: number;
      mode?: RunMode;
    } | null;
    if (prefs?.limit && [100, 1000, 10_000].includes(prefs.limit)) result.limit = prefs.limit;
    if (prefs?.mode === 'write' && canWrite) result.mode = 'write';
    const stored = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null') as {
      tabs: EditorTab[];
      active: string;
    } | null;
    if (stored?.tabs?.length) {
      result.tabs = stored.tabs.map((tab) =>
        tab.kind === 'sql' ? { ...tab, run: undefined } : tab,
      );
      result.active = stored.tabs.some((tab) => tab.id === stored.active)
        ? stored.active
        : stored.tabs[0]!.id;
    }
  } catch {
    // Corrupt or blocked storage: start fresh.
  }
  return result;
}

/** The Query editor tab of a project. */
export function QueryWorkbench({ orgSlug, projectSlug }: { orgSlug: string; projectSlug: string }) {
  const { can, isLoading } = useOrgAccess(orgSlug);
  const { data: project } = useProject(orgSlug, projectSlug);
  if (isLoading || !project) return <Skeleton className="h-96 w-full" />;

  if (!can('query.read')) {
    return (
      <StatePanel
        icon={<IconCode className="size-6" aria-hidden="true" />}
        title="The query editor is hidden for your role"
        description="Ask an owner or admin of this organization for access."
      />
    );
  }
  if (project.status !== 'ACTIVE') {
    return (
      <StatePanel
        icon={<IconCode className="size-6" aria-hidden="true" />}
        title="The query editor is not available yet"
        description={`This project is ${statusLabel(project.status).toLowerCase()}. You can run SQL once it is active.`}
      />
    );
  }
  return (
    <TooltipProvider>
      <Workbench orgSlug={orgSlug} projectRef={project.ref} canWrite={can('query.write')} />
    </TooltipProvider>
  );
}

function Workbench(props: { orgSlug: string; projectRef: string; canWrite: boolean }) {
  // Server render and hydration show a skeleton; the editor mounts once we are in the browser.
  const inBrowser = useSyncExternalStore(
    () => () => undefined,
    () => true,
    () => false,
  );
  return inBrowser ? <WorkbenchBody {...props} /> : <Skeleton className="h-[560px] w-full" />;
}

function WorkbenchBody({
  orgSlug,
  projectRef,
  canWrite,
}: {
  orgSlug: string;
  projectRef: string;
  canWrite: boolean;
}) {
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const storageKey = `spx-query-tabs:${projectRef}`;
  // Drafts and preferences come back from localStorage; this component only renders in the browser.
  const [initial] = useState(() => loadStored(storageKey, canWrite));
  const [tabs, setTabs] = useState<EditorTab[]>(initial.tabs);
  const [activeId, setActiveId] = useState(initial.active);
  const [mode, setMode] = useState<RunMode>(initial.mode);
  const [limit, setLimit] = useState(initial.limit);
  const [showSystem, setShowSystem] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dangerous, setDangerous] = useState<{ tabId: string; sql: string; offset: number } | null>(
    null,
  );
  const editor = useRef<SqlEditorHandle | null>(null);

  const schema = useSchema(orgSlug, projectRef, showSystem);
  const saved = useSavedQueryMutations(orgSlug, projectRef);
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        window.localStorage.setItem(
          storageKey,
          JSON.stringify({
            active: activeId,
            tabs: tabs.map((tab) => (tab.kind === 'sql' ? { ...tab, run: undefined } : tab)),
          }),
        );
        window.localStorage.setItem(PREFS_KEY, JSON.stringify({ limit, mode }));
      } catch {
        // Ignore: drafts are a convenience.
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [tabs, activeId, limit, mode, storageKey]);

  const effectiveMode: RunMode = canWrite ? mode : 'read';
  const active = tabs.find((tab) => tab.id === activeId) ?? tabs[0]!;
  const activeSql = active.kind === 'sql' ? active : null;

  const patchTab = useCallback((id: string, patch: Partial<SqlTab>) => {
    setTabs((current) =>
      current.map((tab) => (tab.id === id && tab.kind === 'sql' ? { ...tab, ...patch } : tab)),
    );
  }, []);

  const execute = useCallback(
    async (tabId: string, sql: string, offset: number, editorText: string, confirmed = false) => {
      if (!sql.trim()) {
        toast.info('Write some SQL first.');
        return;
      }
      const queryId = crypto.randomUUID();
      const base = {
        queryId,
        startedAt: Date.now(),
        mode: effectiveMode,
        executedSql: sql,
        editorText,
        selectionOffset: offset,
      };
      patchTab(tabId, { run: { ...base, status: 'running' } });
      try {
        const response = await queryApi.run(orgSlug, projectRef, {
          sql,
          mode: effectiveMode,
          queryId,
          maxRows: limit,
          confirmed: confirmed || undefined,
        });
        if (!response.executed) {
          patchTab(tabId, { run: undefined });
          setDangerous({ tabId, sql, offset });
          return;
        }
        patchTab(tabId, { run: { ...base, status: 'done', response } });
        // History changed; after a committed write the schema may have too.
        await queryClient.invalidateQueries({ queryKey: queryKeys.history(orgSlug, projectRef) });
        if (effectiveMode === 'write' && response.status === 'ok') {
          await queryClient.invalidateQueries({ queryKey: queryKeys.all(orgSlug, projectRef) });
        }
      } catch (error) {
        patchTab(tabId, { run: { ...base, status: 'failed', failure: describeError(error) } });
      }
    },
    [effectiveMode, limit, orgSlug, projectRef, patchTab, queryClient],
  );

  const runActive = useCallback(
    (selectionOnly: boolean) => {
      if (!activeSql) return;
      if (selectionOnly) {
        const selection = editor.current?.getSelectionText();
        if (!selection) {
          toast.info('Select the SQL to run first.');
          return;
        }
        void execute(activeSql.id, selection.text, selection.startOffset, activeSql.sql);
        return;
      }
      void execute(activeSql.id, activeSql.sql, 0, activeSql.sql);
    },
    [activeSql, execute],
  );

  const cancel = async () => {
    const queryId = activeSql?.run?.queryId;
    if (!queryId) return;
    try {
      await queryApi.cancel(orgSlug, projectRef, queryId);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  const openSql = (sql: string, title?: string, savedQueryId?: string) => {
    if (savedQueryId) {
      const existing = tabs.find((tab) => tab.kind === 'sql' && tab.savedQueryId === savedQueryId);
      if (existing) {
        setActiveId(existing.id);
        return;
      }
    }
    // From the history: replace the text of the current query tab (Ctrl+Z undoes it).
    if (activeSql && !savedQueryId) {
      patchTab(activeSql.id, { sql });
      return;
    }
    const tab = newSqlTab(sql, title, savedQueryId);
    setTabs((current) => [...current, tab]);
    setActiveId(tab.id);
  };

  const openTable = (tableSchema: string, table: string) => {
    const existing = tabs.find(
      (tab) => tab.kind === 'table' && tab.schema === tableSchema && tab.table === table,
    );
    if (existing) return setActiveId(existing.id);
    const tab: EditorTab = { kind: 'table', id: newId(), schema: tableSchema, table };
    setTabs((current) => [...current, tab]);
    setActiveId(tab.id);
  };

  const selectRows = (tableSchema: string, table: string) => {
    const sql = selectFrom(tableSchema, table, 100);
    const tab = newSqlTab(sql, `${table}`);
    setTabs((current) => [...current, tab]);
    setActiveId(tab.id);
    void execute(tab.id, sql, 0, sql);
  };

  const addTab = () => {
    const tab = newSqlTab('');
    setTabs((current) => [...current, tab]);
    setActiveId(tab.id);
  };

  const closeTab = (id: string) => {
    const tab = tabs.find((candidate) => candidate.id === id);
    if (
      tab?.kind === 'sql' &&
      isDirty(tab) &&
      tab.sql.trim() &&
      !window.confirm('Close this tab and discard its unsaved changes?')
    ) {
      return;
    }
    const remaining = tabs.filter((candidate) => candidate.id !== id);
    if (remaining.length === 0) {
      const fresh = newSqlTab();
      setTabs([fresh]);
      setActiveId(fresh.id);
      return;
    }
    setTabs(remaining);
    if (id === activeId) setActiveId(remaining.at(-1)!.id);
  };

  const save = () => {
    if (!activeSql) return;
    if (activeSql.savedQueryId) {
      saved.update.mutate(
        { id: activeSql.savedQueryId, sqlText: activeSql.sql },
        {
          onSuccess: () => {
            patchTab(activeSql.id, { savedSql: activeSql.sql });
            toast.success('Saved query updated');
          },
          onError: (error) => toast.error(describeError(error)),
        },
      );
    } else {
      setSaving(true);
    }
  };

  const marker = useMemo(() => {
    const run = activeSql?.run;
    const error = run?.response?.error;
    if (!run || !error?.position || run.editorText !== activeSql?.sql) return null;
    return { offset: run.selectionOffset + error.position - 1, message: error.message };
  }, [activeSql]);

  const editorPane = activeSql && (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b px-2 py-1.5">
        <RunToolbar
          running={activeSql.run?.status === 'running'}
          startedAt={activeSql.run?.status === 'running' ? activeSql.run.startedAt : null}
          mode={effectiveMode}
          onModeChange={setMode}
          canWrite={canWrite}
          limit={limit}
          onLimitChange={setLimit}
          onRun={() => runActive(false)}
          onCancel={() => void cancel()}
          onFormat={() => patchTab(activeSql.id, { sql: formatSql(activeSql.sql) })}
          onSave={save}
          canSave={canWrite}
          onShortcuts={() => setShortcuts(true)}
        />
      </div>
      <div className="min-h-0 flex-1">
        <SqlEditor
          path={activeSql.id}
          value={activeSql.sql}
          onChange={(sql) => patchTab(activeSql.id, { sql })}
          onRun={() => runActive(false)}
          onRunSelection={() => runActive(true)}
          catalog={schema.data}
          marker={marker}
          handleRef={editor}
          label={`SQL editor, ${activeSql.title}`}
        />
      </div>
    </div>
  );

  const resultsPane = (
    <ResultsPanel
      run={activeSql?.run}
      limit={limit}
      onGoToError={(offset) => editor.current?.reveal(offset)}
    />
  );

  const schemaPane = (
    <SchemaBrowser
      catalog={schema.data}
      loading={schema.isPending}
      error={schema.isError ? describeError(schema.error) : null}
      fetching={schema.isFetching}
      showSystem={showSystem}
      onShowSystemChange={setShowSystem}
      onRefresh={() =>
        void queryClient.invalidateQueries({ queryKey: queryKeys.all(orgSlug, projectRef) })
      }
      onOpenTable={openTable}
      onSelectRows={selectRows}
    />
  );

  const sidePane = (
    <SidePanel orgSlug={orgSlug} projectRef={projectRef} canWrite={canWrite} onLoad={openSql} />
  );

  const tableTab = active.kind === 'table' ? active : null;
  const tableView = tableTab && (
    <TableViewer
      key={tableTab.id}
      orgSlug={orgSlug}
      projectRef={projectRef}
      schema={tableTab.schema}
      table={tableTab.table}
    />
  );

  const tabStrip = (
    <TabStrip
      tabs={tabs}
      activeId={active.id}
      onSelect={setActiveId}
      onClose={closeTab}
      onAdd={addTab}
    />
  );

  const dialogs = (
    <>
      <ShortcutsDialog open={shortcuts} onOpenChange={setShortcuts} />
      <DangerousStatementDialog
        sql={dangerous?.sql ?? null}
        onCancel={() => setDangerous(null)}
        onConfirm={() => {
          if (!dangerous) return;
          const { tabId, sql, offset } = dangerous;
          setDangerous(null);
          const tab = tabs.find((candidate) => candidate.id === tabId);
          void execute(tabId, sql, offset, tab?.kind === 'sql' ? tab.sql : sql, true);
        }}
      />
      <SaveQueryDialog
        open={saving}
        onOpenChange={setSaving}
        title="Save query"
        initialName={activeSql?.title ?? ''}
        initialShared={false}
        busy={saved.create.isPending}
        onSave={(name, shared) => {
          if (!activeSql) return;
          saved.create.mutate(
            { name, sqlText: activeSql.sql, shared },
            {
              onSuccess: (created) => {
                patchTab(activeSql.id, {
                  title: created.name,
                  savedQueryId: created.id,
                  savedSql: activeSql.sql,
                });
                setSaving(false);
                toast.success('Query saved');
              },
              onError: (error) => toast.error(describeError(error)),
            },
          );
        }}
      />
    </>
  );

  if (isMobile) {
    return (
      <div className="flex flex-col gap-3" data-testid="query-workbench">
        <MobileSection title="Schema">
          <div className="h-72">{schemaPane}</div>
        </MobileSection>
        <div className="bg-card overflow-hidden rounded-lg border">
          {tabStrip}
          {tableView ? (
            <div className="h-[28rem]">{tableView}</div>
          ) : (
            <>
              <div className="h-80">{editorPane}</div>
              <div className="h-80 border-t">{resultsPane}</div>
            </>
          )}
        </div>
        <MobileSection title="History and saved queries">
          <div className="h-80">{sidePane}</div>
        </MobileSection>
        {dialogs}
      </div>
    );
  }

  return (
    <div
      className="bg-card h-[max(560px,calc(100dvh-17rem))] overflow-hidden rounded-lg border"
      data-testid="query-workbench"
    >
      <PanelLayout
        schema={schemaPane}
        side={sidePane}
        main={
          <div className="flex h-full min-h-0 flex-col">
            {tabStrip}
            <div className="min-h-0 flex-1">
              {tableView ?? <CenterLayout editor={editorPane} results={resultsPane} />}
            </div>
          </div>
        }
      />
      {dialogs}
    </div>
  );
}

function PanelLayout({
  schema,
  main,
  side,
}: {
  schema: React.ReactNode;
  main: React.ReactNode;
  side: React.ReactNode;
}) {
  const layout = useDefaultLayout({ id: 'spx-query-main', storage: safeStorage });
  return (
    <Group orientation="horizontal" id="spx-query-main" {...layout}>
      <Panel id="schema" defaultSize="20%" minSize="12%" maxSize="38%">
        {schema}
      </Panel>
      <ResizeHandle label="Resize schema browser" />
      <Panel id="main" defaultSize="58%" minSize="30%">
        {main}
      </Panel>
      <ResizeHandle label="Resize history panel" />
      <Panel id="side" defaultSize="22%" minSize="12%" maxSize="38%">
        {side}
      </Panel>
    </Group>
  );
}

function CenterLayout({ editor, results }: { editor: React.ReactNode; results: React.ReactNode }) {
  const layout = useDefaultLayout({ id: 'spx-query-center', storage: safeStorage });
  return (
    <Group orientation="vertical" id="spx-query-center" {...layout}>
      <Panel id="editor" defaultSize="45%" minSize="15%">
        {editor}
      </Panel>
      <ResizeHandle label="Resize results" horizontal />
      <Panel id="results" defaultSize="55%" minSize="15%">
        {results}
      </Panel>
    </Group>
  );
}

function ResizeHandle({ label, horizontal = false }: { label: string; horizontal?: boolean }) {
  return (
    <Separator
      aria-label={label}
      className={cn(
        'bg-border hover:bg-primary/60 focus-visible:bg-primary data-[separator=active]:bg-primary shrink-0 outline-none transition-colors',
        horizontal ? 'h-px' : 'w-px',
      )}
      style={{ touchAction: 'none' }}
    />
  );
}

function TabStrip({
  tabs,
  activeId,
  onSelect,
  onClose,
  onAdd,
}: {
  tabs: EditorTab[];
  activeId: string;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onAdd: () => void;
}) {
  return (
    <div className="bg-muted/40 flex shrink-0 items-center border-b">
      <div role="group" aria-label="Editor tabs" className="flex min-w-0 flex-1 overflow-x-auto">
        {tabs.map((tab) => {
          const label = tab.kind === 'sql' ? tab.title : `${tab.schema}.${tab.table}`;
          const dirty = tab.kind === 'sql' && isDirty(tab);
          return (
            <div
              key={tab.id}
              className={cn(
                'flex shrink-0 items-center border-r',
                tab.id === activeId ? 'bg-card border-b-primary -mb-px border-b-2' : '',
              )}
            >
              <button
                type="button"
                aria-current={tab.id === activeId ? 'true' : undefined}
                onClick={() => onSelect(tab.id)}
                className="focus-visible:ring-ring/50 flex max-w-48 items-center gap-1.5 px-3 py-2 text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
              >
                {tab.kind === 'table' ? (
                  <IconTable className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <IconCode className="size-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">{label}</span>
                {dirty && (
                  <span
                    role="img"
                    aria-label="unsaved changes"
                    className="bg-primary size-1.5 shrink-0 rounded-full"
                  />
                )}
              </button>
              <button
                type="button"
                aria-label={`Close ${label}`}
                onClick={() => onClose(tab.id)}
                className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 mr-1 flex size-6 items-center justify-center rounded outline-none focus-visible:ring-[3px]"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      <Button variant="ghost" size="icon-sm" aria-label="New query tab" onClick={onAdd}>
        <Plus aria-hidden="true" />
      </Button>
    </div>
  );
}

function MobileSection({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="bg-card overflow-hidden rounded-lg border"
    >
      <CollapsibleTrigger className="focus-visible:ring-ring/50 flex w-full items-center gap-2 px-3 py-2.5 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-inset">
        {open ? (
          <ChevronDown className="size-4" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-4" aria-hidden="true" />
        )}
        {title}
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t">{children}</CollapsibleContent>
    </Collapsible>
  );
}

export type { RunView };
