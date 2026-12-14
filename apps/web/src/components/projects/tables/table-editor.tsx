'use client';
import { TABLE_EDITOR } from '@pg-pilot/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  EditorColumn,
  EditorFilter,
  EditorPageInput,
  EditorStructureOperation,
  EditorTable,
  EditorValue,
} from '@pg-pilot/types';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { StatePanel } from '@/components/states/states';
import { useIsMobile } from '@/hooks/use-mobile';
import { useOrgAccess } from '@/lib/orgs/queries';
import { useProject } from '@/lib/projects/queries';
import { describeError } from '@/lib/api/describe-error';
import { ApiError } from '@/lib/api/errors';
import { download, tableApi, type TableView } from '@/lib/tables/api';
import {
  duplicateValues,
  operations,
  rowKey,
  selectClass,
  validateCell,
  type GridRow,
} from './model';
import { TableGrid } from './grid';
import { CellEditor } from './cell-editor';
import { FilterEditor } from './filters';
import { StructureDialog } from './structure-dialog';
import { ImportDialog, ExportDialog } from './import-export';
import { RelationshipGraph } from './relationship-graph';
import { RowDetail } from './row-detail';

export function TableEditor({ orgSlug, projectSlug }: { orgSlug: string; projectSlug: string }) {
  const access = useOrgAccess(orgSlug),
    project = useProject(orgSlug, projectSlug),
    qc = useQueryClient(),
    mobile = useIsMobile();
  const allowed = access.can('query.read') && project.data?.status === 'ACTIVE';
  const warmed = useRef(false);
  const catalog = useQuery({
    queryKey: ['table-editor-catalog', orgSlug, projectSlug],
    queryFn: async () => {
      if (warmed.current) return tableApi.catalog(orgSlug, projectSlug);
      const result = await tableApi.bootstrap(orgSlug, projectSlug);
      if (result.firstPage) {
        const t = result.firstPage.table;
        const input = {
          schema: t.schema,
          table: t.name,
          filters: [],
          limit: TABLE_EDITOR.pageRows,
          exactCount: false,
        };
        qc.setQueryData(['table-editor-page', orgSlug, projectSlug, input], result.firstPage);
      }
      warmed.current = true;
      return result.tables;
    },
    enabled: allowed,
  });
  const [selected, setSelected] = useState<string | null>(null),
    [search, setSearch] = useState(''),
    [initialFilters, setInitialFilters] = useState<EditorFilter[]>([]),
    [newTable, setNewTable] = useState(false);
  const tables = catalog.data ?? [],
    table =
      tables.find((item) => `${item.schema}.${item.name}` === selected) ??
      (selected === null ? tables[0] : undefined);
  const refresh = async (name?: string, schema = table?.schema ?? 'public') => {
    await qc.invalidateQueries({ queryKey: ['table-editor-catalog', orgSlug, projectSlug] });
    await qc.invalidateQueries({ queryKey: ['table-editor-graph', orgSlug, projectSlug] });
    if (name) setSelected(`${schema}.${name}`);
  };
  if (access.isLoading || project.isPending)
    return <StatePanel title="Loading Table Editor" description="Checking project access…" />;
  if (!access.can('query.read'))
    return (
      <StatePanel
        title="Table access required"
        description="Your role needs query.read to browse this project."
      />
    );
  if (project.isError)
    return <StatePanel title="Project unavailable" description={describeError(project.error)} />;
  if (project.data?.status !== 'ACTIVE')
    return (
      <StatePanel
        title="Table Editor is waiting for this project"
        description="Start or finish provisioning the project to browse its database."
      />
    );
  return (
    <section className="min-w-0 space-y-4" aria-label="Project Table Editor">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Table Editor</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Browse data, stage row changes, and manage your database structure.
          </p>
        </div>
        {access.can('schema.manage') && !project.data.quotaReadOnly && !mobile && (
          <Button onClick={() => requestNavigation(() => setNewTable(true))}>New table</Button>
        )}
      </header>
      {project.data.quotaReadOnly && (
        <p
          role="status"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
        >
          Storage limit reached. Inserts and updates are blocked. Increase quota or use Storage
          insights to free space, transfer or archive data.
        </p>
      )}
      {catalog.isError ? (
        <StatePanel title="Could not load tables" description={describeError(catalog.error)}>
          <Button variant="outline" onClick={() => void catalog.refetch()}>
            Try again
          </Button>
        </StatePanel>
      ) : catalog.isPending ? (
        <p aria-live="polite" className="text-muted-foreground py-10">
          Loading database catalog…
        </p>
      ) : (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
          <aside className="min-w-0 space-y-2 rounded-lg border p-3">
            <Input
              aria-label="Search tables"
              placeholder="Search tables…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <nav
              aria-label="Database tables"
              className="max-h-48 space-y-1 overflow-auto lg:max-h-[720px]"
            >
              {tables
                .filter((item) =>
                  `${item.schema}.${item.name}`.toLowerCase().includes(search.toLowerCase()),
                )
                .map((item) => (
                  <TableChoice
                    key={`${item.schema}.${item.name}`}
                    table={item}
                    active={item === table}
                    onClick={() => {
                      setSelected(`${item.schema}.${item.name}`);
                      setInitialFilters([]);
                    }}
                  />
                ))}
              {!tables.length && (
                <p className="text-muted-foreground p-2 text-sm">No tables yet.</p>
              )}
            </nav>
          </aside>
          {table ? (
            <TableWorkspace
              key={`${table.schema}.${table.name}:${JSON.stringify(table.columns)}`}
              org={orgSlug}
              project={projectSlug}
              table={table}
              tables={tables}
              initialFilters={initialFilters}
              canWrite={access.can('query.write') && !project.data.quotaReadOnly && !mobile}
              canManage={access.can('schema.manage') && !project.data.quotaReadOnly && !mobile}
              onRefresh={refresh}
              onRelated={(target, filters) => {
                setSelected(`${target.schema}.${target.name}`);
                setInitialFilters(filters);
              }}
            />
          ) : (
            <StatePanel
              title="Create your first table"
              description="Start with an id primary key, then add the columns your app needs."
            />
          )}
        </div>
      )}
      {newTable && (
        <NewTableDialog
          org={orgSlug}
          project={projectSlug}
          onClose={() => setNewTable(false)}
          onApplied={(name) => void refresh(name, 'public')}
        />
      )}
    </section>
  );
}

// Keeping this button separate lets an unsaved workspace intercept table changes below.
function requestNavigation(action: () => void) {
  if (
    window.dispatchEvent(
      new CustomEvent('spernix:table-navigation', {
        cancelable: true,
        detail: { continue: action },
      }),
    )
  )
    action();
}

function TableChoice({
  table,
  active,
  onClick,
}: {
  table: EditorTable;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={`hover:bg-accent w-full rounded-md p-2 text-left ${active ? 'bg-primary/10 text-primary' : ''}`}
      aria-current={active ? 'page' : undefined}
      onClick={() => {
        requestNavigation(onClick);
      }}
    >
      <span className="block truncate text-sm font-medium">
        {table.schema}.{table.name}
      </span>
      <span className="text-muted-foreground block text-xs">
        ~{table.estimatedRows.toLocaleString()} rows · {(table.bytes / 1024).toFixed(0)} KiB
        {table.rls ? ' · RLS' : ''}
        {!table.primaryKey.length ? ' · no PK' : ''}
      </span>
    </button>
  );
}
function NewTableDialog({
  org,
  project,
  onClose,
  onApplied,
}: {
  org: string;
  project: string;
  onClose: () => void;
  onApplied: (name?: string) => void;
}) {
  const graph = useQuery({
    queryKey: ['table-editor-graph', org, project],
    queryFn: () => tableApi.graph(org, project),
  });
  return (
    <StructureDialog
      org={org}
      project={project}
      table={null}
      graph={graph.data}
      initial="createTable"
      onClose={onClose}
      onApplied={onApplied}
    />
  );
}

function TableWorkspace({
  org,
  project,
  table,
  tables,
  initialFilters,
  canWrite,
  canManage,
  onRefresh,
  onRelated,
}: {
  org: string;
  project: string;
  table: EditorTable;
  tables: EditorTable[];
  initialFilters: EditorFilter[];
  canWrite: boolean;
  canManage: boolean;
  onRefresh: (name?: string) => Promise<void>;
  onRelated: (table: EditorTable, filters: EditorFilter[]) => void;
}) {
  const qc = useQueryClient();
  const router = useRouter();
  const [tab, setTab] = useState<'rows' | 'structure' | 'relationships' | 'history'>('rows'),
    [filters, setFilters] = useState(initialFilters),
    [sort, setSort] = useState<EditorPageInput['sort']>(),
    [cursors, setCursors] = useState<(Record<string, string | null> | undefined)[]>([undefined]),
    [limit, setLimit] = useState(100),
    [exact, setExact] = useState(false),
    [staged, setStaged] = useState<Record<string, GridRow>>({}),
    [selected, setSelected] = useState<Set<string>>(new Set()),
    [order, setOrder] = useState(table.columns.map((column) => column.name)),
    [hidden, setHidden] = useState<string[]>([]),
    [widths, setWidths] = useState<Record<string, number>>({}),
    [freeze, setFreeze] = useState(true),
    [edit, setEdit] = useState<{ row: GridRow; column: EditorColumn } | null>(null),
    [detail, setDetail] = useState<GridRow | null>(null),
    [review, setReview] = useState(false),
    [busy, setBusy] = useState(false),
    [runningId, setRunningId] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null),
    [conflict, setConflict] = useState(false),
    [repairIndex, setRepairIndex] = useState<string | undefined>(),
    [schemaOperation, setSchemaOperation] = useState<EditorStructureOperation['kind'] | null>(null),
    [importing, setImporting] = useState(false),
    [exporting, setExporting] = useState(false),
    [viewName, setViewName] = useState(''),
    [pendingNavigation, setPendingNavigation] = useState<(() => void) | null>(null);
  const dirty = Object.keys(staged).length > 0,
    writable = canWrite && table.primaryKey.length > 0;
  const input: EditorPageInput = {
    schema: table.schema,
    table: table.name,
    filters,
    ...(sort ? { sort } : {}),
    limit,
    ...(cursors.at(-1) ? { cursor: cursors.at(-1) } : {}),
    exactCount: exact,
  };
  const page = useQuery({
    queryKey: ['table-editor-page', org, project, input],
    queryFn: () => tableApi.page(org, project, input),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
    staleTime: 1000,
  });
  const graph = useQuery({
    queryKey: ['table-editor-graph', org, project],
    queryFn: () => tableApi.graph(org, project),
    enabled: tab !== 'rows' || !!schemaOperation,
  });
  const history = useQuery({
    queryKey: ['table-editor-history', org, project],
    queryFn: () => tableApi.history(org, project),
    enabled: tab === 'history',
  });
  const views = useQuery({
    queryKey: ['table-editor-views', org, project],
    queryFn: () => tableApi.views(org, project),
  });
  const rows = useMemo(
    () => [
      ...(page.data?.rows ?? []).map(
        (source) => staged[rowKey(source)] ?? { id: rowKey(source), source, values: {} },
      ),
      ...Object.values(staged).filter((row) => row.kind === 'insert'),
    ],
    [page.data, staged],
  );
  const columns = order
    .map((name) => table.columns.find((column) => column.name === name))
    .filter((column): column is EditorColumn => !!column && !hidden.includes(column.name));
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    const navigation = (event: Event) => {
      const action = (event as CustomEvent<{ continue: () => void }>).detail.continue;
      if (dirty) {
        event.preventDefault();
        setPendingNavigation(() => action);
      }
    };
    const linkNavigation = (event: MouseEvent) => {
      if (
        !dirty ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
      if (!link || link.target === '_blank' || link.hasAttribute('download')) return;
      const url = new URL(link.href);
      if (url.origin !== location.origin || url.href === location.href) return;
      event.preventDefault();
      event.stopPropagation();
      setPendingNavigation(() => () => router.push(`${url.pathname}${url.search}${url.hash}`));
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('spernix:table-navigation', navigation);
    document.addEventListener('click', linkNavigation, true);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('spernix:table-navigation', navigation);
      document.removeEventListener('click', linkNavigation, true);
    };
  }, [dirty, router]);
  const navigate = (action: () => void) => {
    if (dirty) setPendingNavigation(() => action);
    else action();
  };
  const discard = () => {
    setStaged({});
    setSelected(new Set());
    setError(null);
    setConflict(false);
  };
  const refresh = async () => {
    await page.refetch();
    await onRefresh();
    await qc.invalidateQueries({ queryKey: ['table-editor-history', org, project] });
  };
  const stage = (row: GridRow, column: EditorColumn, value: EditorValue) => {
    if (
      !writable ||
      !(row.kind === 'insert' ? (column.insertable ?? column.editable) : column.editable) ||
      row.kind === 'delete' ||
      row.source?.clipped.includes(column.name)
    )
      return;
    const issue = validateCell(column, value);
    if (issue) {
      toast.error(`${column.name}: ${issue}`);
      return;
    }
    setStaged((previous) => {
      const current = previous[row.id] ?? row;
      const values = { ...current.values, [column.name]: value };
      if (current.source && value === current.source.values[column.name])
        delete values[column.name];
      const next = { ...previous };
      if (!Object.keys(values).length && current.source) delete next[row.id];
      else next[row.id] = { ...current, values, kind: current.source ? 'update' : 'insert' };
      return next;
    });
    setConflict(false);
  };
  const add = (values: GridRow['values'] = {}) => {
    if (Object.keys(staged).length >= TABLE_EDITOR.maxOperations) {
      toast.error(
        `Apply or discard the current ${TABLE_EDITOR.maxOperations.toLocaleString()} changes first`,
      );
      return;
    }
    const id = crypto.randomUUID();
    setStaged((previous) => ({ ...previous, [id]: { id, values, kind: 'insert' } }));
  };
  const removeSelected = () => {
    setStaged((previous) => {
      const next = { ...previous };
      for (const row of rows.filter((row) => selected.has(row.id))) {
        if (row.kind === 'insert') delete next[row.id];
        else next[row.id] = { ...row, values: {}, kind: 'delete' };
      }
      return next;
    });
    setSelected(new Set());
  };
  const apply = async (overwrite = false) => {
    setBusy(true);
    setError(null);
    const id = crypto.randomUUID();
    setRunningId(id);
    try {
      const result = await tableApi.apply(org, project, {
        queryId: id,
        schema: table.schema,
        table: table.name,
        operations: operations(staged, overwrite),
      });
      toast.success(`Applied ${result.count} row changes`);
      discard();
      setReview(false);
      await refresh();
    } catch (issue) {
      setError(describeError(issue));
      setConflict(
        issue instanceof ApiError && issue.status === 409 && /Row changed/.test(issue.message),
      );
    } finally {
      setBusy(false);
      setRunningId(null);
    }
  };
  const saveView = async () => {
    try {
      await tableApi.saveView(org, project, {
        schemaName: table.schema,
        tableName: table.name,
        name: viewName.trim(),
        settings: { filters, sort: sort ?? null, order, hidden, widths, freeze },
      });
      setViewName('');
      await views.refetch();
      toast.success('View saved for your account');
    } catch (issue) {
      toast.error(describeError(issue));
    }
  };
  const loadView = (view: TableView) =>
    navigate(() => {
      discard();
      const settings = view.settings;
      if (Array.isArray(settings.filters)) setFilters(settings.filters as EditorFilter[]);
      if (settings.sort && typeof settings.sort === 'object')
        setSort(settings.sort as EditorPageInput['sort']);
      else setSort(undefined);
      if (Array.isArray(settings.order))
        setOrder([
          ...settings.order.filter(
            (name): name is string =>
              typeof name === 'string' && table.columns.some((column) => column.name === name),
          ),
          ...table.columns
            .map((column) => column.name)
            .filter((name) => !(settings.order as unknown[]).includes(name)),
        ]);
      if (Array.isArray(settings.hidden))
        setHidden(settings.hidden.filter((name): name is string => typeof name === 'string'));
      if (settings.widths && typeof settings.widths === 'object')
        setWidths(settings.widths as Record<string, number>);
      if (typeof settings.freeze === 'boolean') setFreeze(settings.freeze);
      setCursors([undefined]);
    });
  const effectiveDetail = detail ? (staged[detail.id] ?? detail) : null;
  return (
    <div className="min-w-0 space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="break-all text-lg font-semibold">
            {table.schema}.{table.name}
          </h2>
          <p className="text-muted-foreground text-xs">
            {table.primaryKey.length
              ? `Primary key: ${table.primaryKey.join(', ')}`
              : 'No primary key · rows are read-only'}
            {table.rls ? ' · Row-level security enabled' : ''}
          </p>
        </div>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            navigate(() => {
              discard();
              void refresh();
            })
          }
        >
          Refresh table
        </Button>
      </header>
      <div className="flex flex-wrap gap-1 border-b" role="tablist" aria-label="Table workspace">
        {(['rows', 'structure', 'relationships', 'history'] as const).map((item) => (
          <button
            role="tab"
            aria-selected={tab === item}
            aria-controls={`table-panel-${item}`}
            id={`table-tab-${item}`}
            key={item}
            className={`rounded-t px-3 py-2 text-sm capitalize ${tab === item ? 'border-primary text-primary border-b-2 font-medium' : 'text-muted-foreground hover:bg-accent'}`}
            onClick={() => setTab(item)}
          >
            {item}
          </button>
        ))}
      </div>
      {tab === 'rows' && (
        <div
          id="table-panel-rows"
          role="tabpanel"
          aria-labelledby="table-tab-rows"
          className="space-y-3"
        >
          {!table.primaryKey.length && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              <p>Add a primary key to safely edit, import, or page through rows.</p>
              {canManage && (
                <Button variant="outline" onClick={() => setSchemaOperation('addPrimaryKey')}>
                  Add primary key
                </Button>
              )}
            </div>
          )}
          <FilterEditor
            key={JSON.stringify({ filters, sort })}
            table={table}
            filters={filters}
            sort={sort}
            onApply={(next, nextSort) =>
              navigate(() => {
                discard();
                setFilters(next);
                setSort(nextSort);
                setCursors([undefined]);
              })
            }
          />
          <div className="flex flex-wrap items-center gap-2">
            <details className="relative">
              <summary className="border-input cursor-pointer rounded-md border px-3 py-2 text-sm">
                Columns
              </summary>
              <div className="bg-popover absolute left-0 z-40 mt-1 max-h-80 w-72 space-y-2 overflow-auto rounded-md border p-3 shadow-lg">
                <label className="mb-3 flex gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={freeze}
                    onChange={(event) => setFreeze(event.target.checked)}
                  />
                  Freeze first visible column
                </label>
                {order.map((name, index) => (
                  <div key={name} className="flex items-center gap-2">
                    <label className="flex min-w-0 flex-1 gap-2 truncate text-sm">
                      <input
                        type="checkbox"
                        checked={!hidden.includes(name)}
                        disabled={!hidden.includes(name) && columns.length === 1}
                        onChange={(event) =>
                          setHidden(
                            event.target.checked
                              ? hidden.filter((item) => item !== name)
                              : [...hidden, name],
                          )
                        }
                      />
                      {name}
                    </label>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={index === 0}
                      aria-label={`Move ${name} left`}
                      onClick={() => {
                        const next = [...order];
                        [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
                        setOrder(next);
                      }}
                    >
                      ←
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={index === order.length - 1}
                      aria-label={`Move ${name} right`}
                      onClick={() => {
                        const next = [...order];
                        [next[index], next[index + 1]] = [next[index + 1]!, next[index]!];
                        setOrder(next);
                      }}
                    >
                      →
                    </Button>
                  </div>
                ))}
              </div>
            </details>
            <select
              aria-label="Saved view"
              className={`${selectClass} max-w-48`}
              value=""
              onChange={(event) => {
                const view = views.data?.find((item) => item.id === event.target.value);
                if (view) loadView(view);
              }}
            >
              <option value="">Load saved view</option>
              {views.data
                ?.filter(
                  (view) => view.schemaName === table.schema && view.tableName === table.name,
                )
                .map((view) => (
                  <option key={view.id} value={view.id}>
                    {view.name}
                  </option>
                ))}
            </select>
            <Input
              aria-label="View name"
              className="w-36"
              placeholder="View name"
              value={viewName}
              maxLength={63}
              onChange={(event) => setViewName(event.target.value)}
            />
            <Button variant="outline" disabled={!viewName.trim()} onClick={() => void saveView()}>
              Save view
            </Button>
            <span className="flex-1" />
            {writable && (
              <>
                <Button variant="outline" onClick={() => add()}>
                  Add row
                </Button>
                <Button
                  variant="outline"
                  disabled={!selected.size}
                  onClick={() => {
                    for (const row of rows.filter((item) => selected.has(item.id)))
                      add(duplicateValues(table, row));
                  }}
                >
                  Duplicate selected
                </Button>
                <Button variant="outline" disabled={!selected.size} onClick={removeSelected}>
                  Delete selected
                </Button>
                <Button variant="outline" disabled={dirty} onClick={() => setImporting(true)}>
                  Import
                </Button>
              </>
            )}
            <Button variant="outline" onClick={() => setExporting(true)}>
              Export
            </Button>
          </div>
          {dirty && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3"
            >
              <p className="text-sm">
                {Object.keys(staged).length} / {TABLE_EDITOR.maxOperations.toLocaleString()} staged
                changes · {Object.values(staged).filter((row) => row.kind === 'insert').length} new,{' '}
                {Object.values(staged).filter((row) => row.kind === 'update').length} edited,{' '}
                {Object.values(staged).filter((row) => row.kind === 'delete').length} deleted
              </p>
              <div className="flex gap-2">
                <Button variant="outline" disabled={busy} onClick={discard}>
                  Discard changes
                </Button>
                <Button disabled={busy} onClick={() => setReview(true)}>
                  Review changes
                </Button>
              </div>
            </div>
          )}
          {page.isError ? (
            <StatePanel title="Could not load rows" description={describeError(page.error)}>
              <Button variant="outline" onClick={() => void page.refetch()}>
                Try again
              </Button>
            </StatePanel>
          ) : page.isPending ? (
            <p aria-live="polite" className="text-muted-foreground py-12 text-center">
              Loading rows…
            </p>
          ) : (
            <TableGrid
              rows={rows}
              columns={columns}
              widths={widths}
              onWidth={(name, width) => setWidths({ ...widths, [name]: width })}
              freeze={freeze}
              selected={selected}
              onSelected={setSelected}
              canWrite={!!writable}
              onEdit={(row, column) => setEdit({ row, column })}
              onStage={stage}
              onDetail={setDetail}
            />
          )}
          <footer className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <p className="text-muted-foreground" aria-live="polite">
              {page.data?.rows.length ?? 0} loaded ·{' '}
              {page.data?.exactCount !== null && page.data?.exactCount !== undefined
                ? `${page.data.exactCount.toLocaleString()} exact rows`
                : `~${table.estimatedRows.toLocaleString()} estimated rows`}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={exact}
                  onChange={(event) => setExact(event.target.checked)}
                />
                Exact count
              </label>
              <select
                aria-label="Rows per page"
                className={selectClass}
                value={limit}
                onChange={(event) =>
                  navigate(() => {
                    discard();
                    setLimit(Number(event.target.value));
                    setCursors([undefined]);
                  })
                }
              >
                {[50, 100, 250, TABLE_EDITOR.maxPageRows].map((size) => (
                  <option key={size} value={size}>
                    {size} rows
                  </option>
                ))}
              </select>
              <Button
                variant="outline"
                disabled={cursors.length === 1 || page.isFetching}
                onClick={() =>
                  navigate(() => {
                    discard();
                    setCursors(cursors.slice(0, -1));
                  })
                }
              >
                Previous page
              </Button>
              <span className="text-xs">
                Page {cursors.length} (max {TABLE_EDITOR.maxPageRows} rows)
              </span>
              <Button
                variant="outline"
                disabled={!page.data?.nextCursor || page.isFetching}
                onClick={() =>
                  navigate(() => {
                    discard();
                    setCursors([...cursors, page.data!.nextCursor!]);
                  })
                }
              >
                Next page
              </Button>
            </div>
          </footer>
        </div>
      )}
      {tab === 'structure' && (
        <section
          id="table-panel-structure"
          role="tabpanel"
          aria-labelledby="table-tab-structure"
          className="space-y-4"
        >
          <div className="flex flex-wrap justify-between gap-2">
            <h3 className="font-medium">Columns and database objects</h3>
            {canManage && (
              <Button disabled={dirty} onClick={() => setSchemaOperation('addColumn')}>
                Change structure
              </Button>
            )}
          </div>
          {dirty && (
            <p className="text-muted-foreground text-sm">
              Apply or discard staged rows before changing structure.
            </p>
          )}
          <div className="overflow-auto rounded border">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="bg-muted">
                  <th className="p-3">Column</th>
                  <th>Type</th>
                  <th>Nullable</th>
                  <th>Default / generated</th>
                </tr>
              </thead>
              <tbody>
                {table.columns.map((column) => (
                  <tr key={column.name} className="border-t">
                    <td className="p-3 font-medium">
                      {column.name}
                      {table.primaryKey.includes(column.name) ? ' (PK)' : ''}
                    </td>
                    <td className="pr-3 font-mono text-xs">{column.type}</td>
                    <td>{column.nullable ? 'Yes' : 'No'}</td>
                    <td
                      className="max-w-64 truncate pr-3 font-mono text-xs"
                      title={column.default ?? ''}
                    >
                      {column.generated
                        ? 'Generated'
                        : column.identity
                          ? 'Identity'
                          : (column.default ?? '—')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {graph.data?.indexes
            .filter(
              (index) =>
                index.schema === table.schema && index.table === table.name && !index.valid,
            )
            .map((index) => (
              <div
                key={index.name}
                role="status"
                className="rounded border border-amber-500 p-3 text-sm"
              >
                <p>
                  <strong>INVALID index: {index.name}</strong>
                </p>
                <p>
                  PostgreSQL cannot use this index. A cancelled concurrent build can leave it
                  behind.
                </p>
                {canManage && (
                  <Button
                    variant="outline"
                    className="mt-2"
                    onClick={() => {
                      setRepairIndex(index.name);
                      setSchemaOperation('rebuildIndex');
                    }}
                  >
                    Drop and recreate
                  </Button>
                )}
              </div>
            ))}
          {graph.isPending ? (
            <p aria-live="polite">Loading schema details…</p>
          ) : graph.isError ? (
            <p role="alert">{describeError(graph.error)}</p>
          ) : (
            [
              'indexes',
              'constraints',
              'triggers',
              'policies',
              'functions',
              'enums',
              'extensions',
            ].map((category) => (
              <details className="rounded border p-3" key={category}>
                <summary className="cursor-pointer text-sm font-medium capitalize">
                  {category}
                </summary>
                <pre className="bg-muted mt-3 max-h-80 overflow-auto rounded p-3 text-xs">
                  {JSON.stringify(
                    graph.data?.[category as keyof NonNullable<typeof graph.data>].filter(
                      (item) => {
                        const object = item as unknown as { schema?: string; table?: string };
                        return (
                          !object.table ||
                          (object.table === table.name && object.schema === table.schema)
                        );
                      },
                    ),
                    null,
                    2,
                  )}
                </pre>
              </details>
            ))
          )}
        </section>
      )}
      {tab === 'relationships' && (
        <section
          id="table-panel-relationships"
          role="tabpanel"
          aria-labelledby="table-tab-relationships"
        >
          {graph.isPending ? (
            <p aria-live="polite">Loading relationships…</p>
          ) : graph.isError ? (
            <p role="alert">{describeError(graph.error)}</p>
          ) : (
            <RelationshipGraph
              tables={graph.data?.tables ?? tables}
              onTable={(target) =>
                navigate(() => {
                  if (target.schema === table.schema && target.name === table.name) {
                    setFilters([]);
                    setCursors([undefined]);
                    setTab('rows');
                  } else onRelated(target, []);
                })
              }
            />
          )}
        </section>
      )}
      {tab === 'history' && (
        <section
          id="table-panel-history"
          role="tabpanel"
          aria-labelledby="table-tab-history"
          className="space-y-3"
        >
          <div className="flex flex-wrap justify-between gap-2">
            <h3 className="font-medium">Schema change history</h3>
            <Button
              variant="outline"
              onClick={() =>
                void tableApi
                  .migration(org, project)
                  .then((response) => download(response, 'migration.sql'))
                  .catch((issue) => toast.error(describeError(issue)))
              }
            >
              Export migration.sql
            </Button>
          </div>
          {history.isPending ? (
            <p aria-live="polite">Loading schema history…</p>
          ) : history.isError ? (
            <p role="alert">{describeError(history.error)}</p>
          ) : history.data?.length ? (
            history.data.map((change) => (
              <details key={change.id} className="rounded border p-3">
                <summary className="cursor-pointer text-sm">
                  <span
                    className={
                      change.success ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive'
                    }
                  >
                    {change.success ? 'Applied' : 'Failed'}
                  </span>{' '}
                  · {change.summary}
                  <span className="text-muted-foreground mt-1 block text-xs">
                    {new Date(change.createdAt).toLocaleString()} · {change.actor.name}
                  </span>
                </summary>
                <pre className="bg-muted mt-3 overflow-auto rounded p-3 text-xs">
                  {change.sqlText}
                </pre>
              </details>
            ))
          ) : (
            <p className="text-muted-foreground py-8 text-sm">
              No schema changes have been recorded yet.
            </p>
          )}
        </section>
      )}
      {edit && (
        <CellEditor
          key={`${edit.row.id}:${edit.column.name}`}
          org={org}
          project={project}
          table={table}
          column={edit.column}
          value={
            Object.hasOwn(edit.row.values, edit.column.name)
              ? edit.row.values[edit.column.name]
              : edit.row.source?.values[edit.column.name]
          }
          readOnly={
            !writable ||
            !(edit.row.kind === 'insert'
              ? (edit.column.insertable ?? edit.column.editable)
              : edit.column.editable) ||
            edit.row.kind === 'delete' ||
            !!edit.row.source?.clipped.includes(edit.column.name)
          }
          onSave={(value) => stage(edit.row, edit.column, value)}
          onClose={() => setEdit(null)}
        />
      )}
      {effectiveDetail && (
        <RowDetail
          row={effectiveDetail}
          table={table}
          tables={tables}
          canWrite={!!writable}
          onEdit={(column) => setEdit({ row: effectiveDetail, column })}
          onRelated={(target, nextFilters) =>
            navigate(() => {
              setDetail(null);
              if (target.schema === table.schema && target.name === table.name) {
                setFilters(nextFilters);
                setCursors([undefined]);
                setTab('rows');
              } else onRelated(target, nextFilters);
            })
          }
          onClose={() => setDetail(null)}
        />
      )}
      {schemaOperation && (
        <StructureDialog
          org={org}
          project={project}
          table={table}
          graph={graph.data}
          initial={schemaOperation}
          presetName={repairIndex}
          onClose={() => {
            setSchemaOperation(null);
            setRepairIndex(undefined);
          }}
          onApplied={(name) => void onRefresh(name).then(() => refresh())}
        />
      )}
      {importing && (
        <ImportDialog
          org={org}
          project={project}
          table={table}
          onClose={() => setImporting(false)}
          onImported={() => void refresh()}
        />
      )}
      {exporting && (
        <ExportDialog
          org={org}
          project={project}
          input={{
            schema: table.schema,
            table: table.name,
            filters,
            ...(sort ? { sort } : {}),
            columns: columns.map((column) => column.name),
          }}
          onClose={() => setExporting(false)}
        />
      )}
      {review && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setReview(false);
          }}
        >
          <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>Review staged changes</DialogTitle>
              <DialogDescription>
                {Object.keys(staged).length} operations commit together. A conflict or invalid value
                rolls the entire batch back.
              </DialogDescription>
            </DialogHeader>
            <ul className="space-y-1 text-sm">
              {(['insert', 'update', 'delete'] as const).map((kind) => (
                <li key={kind}>
                  {kind}: {Object.values(staged).filter((row) => row.kind === kind).length}
                </li>
              ))}
            </ul>
            <pre
              aria-label="Row SQL preview"
              className="bg-muted max-h-64 overflow-auto rounded p-3 text-xs"
            >
              {operations(staged)
                .slice(0, 30)
                .map((operation) => rowSQLPreview(table, operation))
                .join(';\n')}
              ;{Object.keys(staged).length > 30 ? '\n-- First 30 operations shown.' : ''}
            </pre>
            <p className="text-muted-foreground text-xs">
              Placeholders represent cell values. Values are never interpolated into SQL or stored
              in audit logs.
            </p>
            {error && (
              <p role="alert" className="text-destructive text-sm">
                {error}
              </p>
            )}
            {conflict && (
              <div className="space-y-2 rounded border border-amber-500/40 p-3 text-sm">
                <p>
                  Another session changed a row. Reload to discard this batch, or overwrite matching
                  primary keys with your staged values.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    onClick={() => {
                      discard();
                      setReview(false);
                      void refresh();
                    }}
                  >
                    Reload rows
                  </Button>
                  <Button variant="destructive" disabled={busy} onClick={() => void apply(true)}>
                    Overwrite changed rows
                  </Button>
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" disabled={busy} onClick={() => setReview(false)}>
                Back to grid
              </Button>
              {busy && runningId ? (
                <Button
                  variant="outline"
                  onClick={() =>
                    void tableApi
                      .cancel(org, project, runningId)
                      .catch((issue) => setError(describeError(issue)))
                  }
                >
                  Cancel running changes
                </Button>
              ) : (
                <Button disabled={!dirty || !writable} onClick={() => void apply()}>
                  Apply all changes
                </Button>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
      {pendingNavigation && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingNavigation(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Discard staged changes?</DialogTitle>
              <DialogDescription>
                There are unapplied row changes in this table. Continuing discards them.
              </DialogDescription>
            </DialogHeader>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setPendingNavigation(null)}>
                Keep editing
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  discard();
                  const action = pendingNavigation;
                  setPendingNavigation(null);
                  action();
                }}
              >
                Discard and continue
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function rowSQLPreview(
  table: EditorTable,
  operation: ReturnType<typeof operations>[number],
): string {
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`,
    target = `${quote(table.schema)}.${quote(table.name)}`;
  let parameter = 0;
  const value = () => `$${++parameter}`;
  if (operation.kind === 'insert') {
    const names = Object.keys(operation.values ?? {});
    return `INSERT INTO ${target} ${names.length ? `(${names.map(quote).join(', ')}) VALUES (${names.map(value).join(', ')})` : 'DEFAULT VALUES'}`;
  }
  const key = table.primaryKey.map((name) => `${quote(name)} = ${value()}`).join(' AND ');
  if (operation.kind === 'delete')
    return `DELETE FROM ${target} WHERE ${key} /* original row version checked */`;
  return `UPDATE ${target} SET ${Object.keys(operation.values ?? {})
    .map((name) => `${quote(name)} = ${value()}`)
    .join(', ')} WHERE ${key} /* original row version checked */`;
}
