'use client';

import type { SchemaCatalog, TableInfo, ViewInfo } from '@pg-pilot/types';
import { cn } from 'cn';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  IconBraces,
  IconColumns,
  IconEye,
  IconFunction,
  IconList,
  IconPlayerPlay,
  IconPuzzle,
  IconSchema,
  IconTable,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  Search,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { approxRows } from '@/lib/query/format';
import { quoteIdent } from './types';

interface Relation {
  schema: string;
  name: string;
  columns: TableInfo['columns'];
  approx?: number;
  view: boolean;
  materialized?: boolean;
}

function relations(catalog: SchemaCatalog): Relation[] {
  const tables = catalog.tables.map<Relation>((table) => ({
    schema: table.schema,
    name: table.name,
    columns: table.columns,
    approx: table.approxRows,
    view: false,
  }));
  const views = catalog.views.map<Relation>((view: ViewInfo) => ({
    schema: view.schema,
    name: view.name,
    columns: view.columns,
    view: true,
    materialized: view.materialized,
  }));
  return [...tables, ...views];
}

/** Tree of schemas with tables, views, functions, enums and extensions. */
export function SchemaBrowser({
  catalog,
  loading,
  error,
  fetching,
  showSystem,
  onShowSystemChange,
  onRefresh,
  onOpenTable,
  onSelectRows,
}: {
  catalog: SchemaCatalog | undefined;
  loading: boolean;
  error: string | null;
  fetching: boolean;
  showSystem: boolean;
  onShowSystemChange: (value: boolean) => void;
  onRefresh: () => void;
  onOpenTable: (schema: string, table: string) => void;
  onSelectRows: (schema: string, table: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expandedTables, setExpandedTables] = useState<Set<string>>(new Set());
  const needle = search.trim().toLowerCase();

  const groups = useMemo(() => {
    if (!catalog) return [];
    const all = relations(catalog);
    return catalog.schemas.map((schema) => {
      const matches = (name: string) => !needle || name.toLowerCase().includes(needle);
      return {
        name: schema.name,
        tables: all.filter((r) => r.schema === schema.name && !r.view && matches(r.name)),
        views: all.filter((r) => r.schema === schema.name && r.view && matches(r.name)),
        functions: catalog.functions.filter((f) => f.schema === schema.name && matches(f.name)),
        enums: catalog.enums.filter((e) => e.schema === schema.name && matches(e.name)),
      };
    });
  }, [catalog, needle]);

  const extensions = catalog?.extensions.filter(
    (e) => !needle || e.name.toLowerCase().includes(needle),
  );

  const toggle = (set: Set<string>, key: string, update: (next: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    update(next);
  };
  const copyName = async (schema: string, name: string) => {
    try {
      await navigator.clipboard.writeText(`${quoteIdent(schema)}.${quoteIdent(name)}`);
      toast.success('Name copied');
    } catch {
      toast.error('Could not copy the name');
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-2 border-b p-2">
        <div className="flex items-center gap-1">
          <div className="relative flex-1">
            <Search
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2"
              aria-hidden="true"
            />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search schema"
              aria-label="Search schema"
              className="h-8 pl-7 text-xs"
            />
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh schema"
            onClick={onRefresh}
            disabled={fetching}
          >
            <RefreshCw className={cn(fetching && 'animate-spin')} aria-hidden="true" />
          </Button>
        </div>
        <label className="text-muted-foreground flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={showSystem}
            onChange={(event) => onShowSystemChange(event.target.checked)}
            className="accent-primary size-3.5"
          />
          Show system schemas
        </label>
      </div>

      <div
        className="min-h-0 flex-1 overflow-auto p-1 text-sm"
        aria-label="Schema browser"
        role="region"
        tabIndex={0}
      >
        {loading && (
          <p className="text-muted-foreground flex items-center gap-2 p-3 text-xs" role="status">
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            Loading schema…
          </p>
        )}
        {error && <p className="text-destructive p-3 text-xs">{error}</p>}
        {catalog &&
          groups.every(
            (g) => !g.tables.length && !g.views.length && !g.functions.length && !g.enums.length,
          ) &&
          !extensions?.length && (
            <p className="text-muted-foreground p-3 text-xs">
              {needle ? 'Nothing matches your search.' : 'This database has no tables yet.'}
            </p>
          )}
        <ul className="flex flex-col gap-0.5">
          {groups.map((group) => {
            const empty =
              !group.tables.length &&
              !group.views.length &&
              !group.functions.length &&
              !group.enums.length;
            if (needle && empty) return null;
            const open = needle ? true : !collapsed.has(group.name);
            return (
              <li key={group.name}>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => toggle(collapsed, group.name, setCollapsed)}
                  className="hover:bg-muted focus-visible:ring-ring/50 flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left font-medium outline-none focus-visible:ring-[3px]"
                >
                  {open ? (
                    <ChevronDown className="size-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="size-3.5" aria-hidden="true" />
                  )}
                  <IconSchema className="text-primary size-4" aria-hidden="true" />
                  <span className="truncate">{group.name}</span>
                </button>
                {open && (
                  <ul className="border-border ml-3 flex flex-col gap-0.5 border-l pl-1.5">
                    {[...group.tables, ...group.views].map((relation) => {
                      const key = `${relation.schema}.${relation.name}`;
                      const expanded = expandedTables.has(key);
                      return (
                        <li key={key}>
                          <div className="group hover:bg-muted flex items-center rounded">
                            <button
                              type="button"
                              aria-label={`${expanded ? 'Hide' : 'Show'} columns of ${relation.name}`}
                              aria-expanded={expanded}
                              onClick={() => toggle(expandedTables, key, setExpandedTables)}
                              className="focus-visible:ring-ring/50 flex size-6 shrink-0 items-center justify-center rounded outline-none focus-visible:ring-[3px]"
                            >
                              {expanded ? (
                                <ChevronDown className="size-3.5" aria-hidden="true" />
                              ) : (
                                <ChevronRight className="size-3.5" aria-hidden="true" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenTable(relation.schema, relation.name)}
                              className="focus-visible:ring-ring/50 flex min-w-0 flex-1 items-center gap-1.5 rounded py-1 text-left outline-none focus-visible:ring-[3px]"
                              aria-label={`Open ${key}`}
                              title={`Open ${key}`}
                            >
                              {relation.view ? (
                                <IconEye
                                  className="text-muted-foreground size-4 shrink-0"
                                  aria-hidden="true"
                                />
                              ) : (
                                <IconTable
                                  className="text-muted-foreground size-4 shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                              <span className="truncate">{relation.name}</span>
                              {relation.approx !== undefined && (
                                <span className="text-muted-foreground ml-auto pr-1 text-[10px]">
                                  {approxRows(relation.approx)}
                                </span>
                              )}
                            </button>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={`Actions for ${relation.name}`}
                                >
                                  <MoreHorizontal aria-hidden="true" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem
                                  onSelect={() => onOpenTable(relation.schema, relation.name)}
                                >
                                  <IconTable aria-hidden="true" />
                                  Open table
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onSelect={() => onSelectRows(relation.schema, relation.name)}
                                >
                                  <IconPlayerPlay aria-hidden="true" />
                                  Select 100 rows
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onSelect={() => void copyName(relation.schema, relation.name)}
                                >
                                  <Copy aria-hidden="true" />
                                  Copy name
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                          {expanded && (
                            <ul className="ml-7 flex flex-col pb-1">
                              {relation.columns.map((column) => (
                                <li
                                  key={column.name}
                                  className="text-muted-foreground flex items-center gap-1.5 py-0.5 text-xs"
                                >
                                  <IconColumns className="size-3 shrink-0" aria-hidden="true" />
                                  <span
                                    className={cn(
                                      'truncate',
                                      column.isPrimaryKey && 'text-foreground font-medium',
                                    )}
                                  >
                                    {column.name}
                                  </span>
                                  <span className="ml-auto truncate pl-2 text-[10px]">
                                    {column.type}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                    {group.functions.map((fn) => (
                      <li
                        key={`${fn.name}(${fn.args})`}
                        className="text-muted-foreground flex items-center gap-1.5 px-1.5 py-1 text-xs"
                        title={`${fn.name}(${fn.args}) → ${fn.returnType}`}
                      >
                        <IconFunction className="size-4 shrink-0" aria-hidden="true" />
                        <span className="truncate">
                          {fn.name}({fn.args})
                        </span>
                        <span className="ml-auto truncate pl-2 text-[10px]">{fn.returnType}</span>
                      </li>
                    ))}
                    {group.enums.map((item) => (
                      <li
                        key={item.name}
                        className="text-muted-foreground flex items-center gap-1.5 px-1.5 py-1 text-xs"
                        title={item.values.join(', ')}
                      >
                        <IconList className="size-4 shrink-0" aria-hidden="true" />
                        <span className="truncate">{item.name}</span>
                        <span className="ml-auto truncate pl-2 text-[10px]">
                          enum · {item.values.length}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
          {!!extensions?.length && (
            <li>
              <p className="flex items-center gap-1.5 px-1.5 pt-2 pb-1 text-xs font-medium">
                <IconPuzzle className="text-primary size-4" aria-hidden="true" />
                Extensions
              </p>
              <ul className="border-border ml-3 border-l pl-1.5">
                {extensions.map((extension) => (
                  <li
                    key={extension.name}
                    className="text-muted-foreground flex items-center gap-1.5 px-1.5 py-1 text-xs"
                  >
                    <IconBraces className="size-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{extension.name}</span>
                    <span className="ml-auto text-[10px]">{extension.version}</span>
                  </li>
                ))}
              </ul>
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
