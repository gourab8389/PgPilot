'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { AlertCircle, Check, Copy, IconBolt, Loader2, RefreshCw } from '@/components/icons';
import { ConfirmDialog } from '@/components/org/confirm-dialog';
import { StatePanel } from '@/components/states/states';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { describeError } from '@/lib/api/describe-error';
import {
  credentialsApi,
  dataApiApi,
  type DataApiSettings,
  type GrantOp,
  type TableAccess,
} from '@/lib/api/endpoints';
import { useOrgAccess } from '@/lib/orgs/queries';
import { statusLabel } from '@/lib/projects/display';
import { useProject } from '@/lib/projects/queries';

const OPS: GrantOp[] = ['select', 'insert', 'update', 'delete'];
const key = (org: string, ref: string, ...rest: string[]) => ['orgs', org, 'projects', ref, 'api', ...rest];

const STATUS_TEXT: Record<DataApiSettings['status'], string> = {
  DISABLED: 'Off',
  STARTING: 'Starting',
  RUNNING: 'Running',
  IDLE_STOPPED: 'Stopped while idle (starts on the next request)',
  FAILED: 'Failed',
};

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={label}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          },
          () => toast.error('Could not copy. Select the text and copy it by hand.'),
        )
      }
    >
      {done ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {done ? 'Copied' : 'Copy'}
    </Button>
  );
}

/** The API tab: Data API, table access, Realtime and a small explorer. */
export function ProjectApi({ orgSlug, projectSlug }: { orgSlug: string; projectSlug: string }) {
  const { can, isLoading } = useOrgAccess(orgSlug);
  const { data: project } = useProject(orgSlug, projectSlug);
  if (isLoading || !project) return <Skeleton className="h-64 w-full" />;
  if (!can('dataapi.read')) {
    return (
      <StatePanel
        icon={<IconBolt className="size-6" aria-hidden="true" />}
        title="The API is hidden for your role"
        description="Ask an owner or admin of this organization for access."
      />
    );
  }
  if (project.status !== 'ACTIVE') {
    return (
      <StatePanel
        icon={<IconBolt className="size-6" aria-hidden="true" />}
        title="The API is not available yet"
        description={`This project is ${statusLabel(project.status).toLowerCase()}. It appears here once the project is active.`}
      />
    );
  }
  const manage = can('dataapi.manage');
  return (
    <Tabs defaultValue="data-api" className="gap-6">
      <TabsList aria-label="API sections">
        <TabsTrigger value="data-api">Data API</TabsTrigger>
        <TabsTrigger value="tables">Tables and access</TabsTrigger>
        <TabsTrigger value="realtime">Realtime</TabsTrigger>
        <TabsTrigger value="explorer">API explorer</TabsTrigger>
      </TabsList>
      <TabsContent value="data-api">
        <DataApiSection org={orgSlug} ref_={project.ref} manage={manage} />
      </TabsContent>
      <TabsContent value="tables">
        <TablesSection org={orgSlug} ref_={project.ref} manage={manage} canSql={can('query.write')} />
      </TabsContent>
      <TabsContent value="realtime">
        <RealtimeSection org={orgSlug} ref_={project.ref} manage={can('realtime.manage')} />
      </TabsContent>
      <TabsContent value="explorer">
        <Explorer org={orgSlug} ref_={project.ref} canKeys={can('project.credentials.read')} />
      </TabsContent>
    </Tabs>
  );
}

// --- Data API -------------------------------------------------------------------------------------------

function DataApiSection({ org, ref_, manage }: { org: string; ref_: string; manage: boolean }) {
  const client = useQueryClient();
  const settings = useQuery({
    queryKey: key(org, ref_, 'settings'),
    queryFn: () => dataApiApi.get(org, ref_),
    refetchInterval: (query) => (query.state.data?.status === 'STARTING' ? 2000 : false),
  });
  const keys = useQuery({
    queryKey: key(org, ref_, 'keys'),
    queryFn: () => credentialsApi.apiKeys(org, ref_),
    retry: false,
  });
  const toggle = useMutation({
    mutationFn: (on: boolean) => (on ? dataApiApi.enable(org, ref_) : dataApiApi.disable(org, ref_)),
    onSuccess: (data) => client.setQueryData(key(org, ref_, 'settings'), data),
  });
  const save = useMutation({
    mutationFn: (body: Parameters<typeof dataApiApi.update>[2]) => dataApiApi.update(org, ref_, body),
    onSuccess: (data) => client.setQueryData(key(org, ref_, 'settings'), data),
  });
  const [schemas, setSchemas] = useState<string | null>(null);
  const [rows, setRows] = useState<string | null>(null);
  const [cors, setCors] = useState<string | null>(null);

  if (settings.isPending) return <Skeleton className="h-48 w-full" />;
  if (settings.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not load the Data API</AlertTitle>
        <AlertDescription>
          {describeError(settings.error)}{' '}
          <Button variant="link" className="h-auto p-0" onClick={() => void settings.refetch()}>
            <RefreshCw aria-hidden="true" />
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  const data = settings.data;
  const wildcard = data.corsOrigins.includes('*');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      await save.mutateAsync({
        exposedSchemas: (schemas ?? data.exposedSchemas.join(', ')).split(/[\s,]+/).filter(Boolean),
        maxRows: Number(rows ?? data.maxRows),
        corsOrigins: (cors ?? data.corsOrigins.join('\n')).split(/[\s,]+/).filter(Boolean),
      });
      toast.success('Data API settings saved');
      setSchemas(null);
      setRows(null);
      setCors(null);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <Card className="shadow-card">
        <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1.5">
            <CardTitle className="flex items-center gap-2">
              Data API
              <Badge variant={data.status === 'RUNNING' ? 'default' : data.status === 'FAILED' ? 'destructive' : 'outline'}>
                {STATUS_TEXT[data.status]}
              </Badge>
            </CardTitle>
            <CardDescription>
              Turns your tables into a REST API at the project URL. It is off until you turn it on, and
              nothing is public until you grant access to a table. Settings and grants are not part of
              database backups beyond the schema.
            </CardDescription>
          </div>
          {manage && (
            <Button
              variant={data.enabled ? 'outline' : 'default'}
              disabled={toggle.isPending}
              aria-pressed={data.enabled}
              onClick={() =>
                toggle.mutate(!data.enabled, {
                  onError: (error) => toast.error(describeError(error)),
                })
              }
            >
              {toggle.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
              {data.enabled ? 'Turn off' : 'Turn on'}
            </Button>
          )}
        </CardHeader>
        {data.statusMessage && (
          <CardContent>
            <p role="alert" className="text-destructive text-sm">
              {data.statusMessage}
            </p>
          </CardContent>
        )}
      </Card>

      {data.enabled && (
        <>
          <Card className="shadow-card">
            <CardHeader>
              <CardTitle>Project URL and keys</CardTitle>
              <CardDescription>
                The anon key is safe in a browser. The service_role key bypasses row security: keep it on
                servers.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex items-center gap-2">
                <code className="bg-muted min-w-0 flex-1 truncate rounded px-2 py-1.5 text-xs" aria-label="Project URL">
                  {data.url}
                </code>
                <CopyButton text={data.url} label="Copy project URL" />
              </div>
              <p className="text-muted-foreground text-xs">
                REST API: <span className="font-mono">/rest/v1/</span> · Realtime:{' '}
                <span className="font-mono">/realtime/v1/websocket</span> · local gateway:{' '}
                <span className="font-mono">{data.devUrl}</span>
              </p>
              {keys.data && (
                <div className="flex items-center gap-2">
                  <code className="bg-muted min-w-0 flex-1 truncate rounded px-2 py-1.5 text-xs" aria-label="Anon key">
                    {keys.data.anonKey}
                  </code>
                  <CopyButton text={keys.data.anonKey} label="Copy anon key" />
                </div>
              )}
              <pre className="bg-muted overflow-x-auto rounded-lg p-3 text-xs" tabIndex={0} aria-label="curl example">
                <code>{data.exampleCurl}</code>
              </pre>
              <pre className="bg-muted overflow-x-auto rounded-lg p-3 text-xs" tabIndex={0} aria-label="fetch example">
                <code>{`const res = await fetch('${data.url}/rest/v1/<table>?select=*', {
  headers: { apikey: ANON_KEY, Authorization: \`Bearer \${ANON_KEY}\` },
});
const rows = await res.json();`}</code>
              </pre>
            </CardContent>
          </Card>

          <Card className="shadow-card">
            <CardHeader>
              <CardTitle>Settings</CardTitle>
              <CardDescription>Stopped after {data.idleMinutes} idle minutes and started again on demand.</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={submit} className="flex flex-col gap-4">
                <fieldset disabled={!manage} className="flex flex-col gap-4">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="api-schemas">Exposed schemas</Label>
                    <Input
                      id="api-schemas"
                      value={schemas ?? data.exposedSchemas.join(', ')}
                      onChange={(event) => setSchemas(event.target.value)}
                      spellCheck={false}
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="api-rows">Maximum rows per request</Label>
                    <Input
                      id="api-rows"
                      type="number"
                      min={1}
                      max={10000}
                      value={rows ?? String(data.maxRows)}
                      onChange={(event) => setRows(event.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="api-cors">Allowed browser origins (one per line)</Label>
                    <textarea
                      id="api-cors"
                      className="border-input bg-background min-h-20 rounded-md border px-3 py-2 text-sm"
                      value={cors ?? data.corsOrigins.join('\n')}
                      onChange={(event) => setCors(event.target.value)}
                      spellCheck={false}
                    />
                    {(wildcard || (cors ?? '').includes('*')) && (
                      <Alert variant="destructive">
                        <AlertCircle aria-hidden="true" />
                        <AlertTitle>Any website can call your API</AlertTitle>
                        <AlertDescription>
                          Use * only for read-only public data with the anon key.
                        </AlertDescription>
                      </Alert>
                    )}
                  </div>
                </fieldset>
                {manage && (
                  <Button type="submit" className="w-fit" disabled={save.isPending}>
                    {save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
                    Save settings
                  </Button>
                )}
              </form>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

// --- Tables and access ------------------------------------------------------------------------------------

function TablesSection({ org, ref_, manage, canSql }: { org: string; ref_: string; manage: boolean; canSql: boolean }) {
  const client = useQueryClient();
  const settings = useQuery({ queryKey: key(org, ref_, 'settings'), queryFn: () => dataApiApi.get(org, ref_) });
  const tables = useQuery({
    queryKey: key(org, ref_, 'tables'),
    queryFn: () => dataApiApi.tables(org, ref_),
    enabled: settings.data?.enabled === true,
  });
  const grant = useMutation({
    mutationFn: (input: { table: TableAccess; role: 'anon' | 'authenticated'; operations: GrantOp[] }) =>
      dataApiApi.setGrants(org, ref_, input.table.schema, input.table.table, {
        role: input.role,
        operations: input.operations,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: key(org, ref_, 'tables') }),
    onError: (error) => toast.error(describeError(error)),
  });
  const rls = useMutation({
    mutationFn: (table: TableAccess) => dataApiApi.enableRls(org, ref_, table.schema, table.table),
    onSuccess: () => {
      toast.success('Row level security is on. Add a policy to allow rows.');
      void client.invalidateQueries({ queryKey: key(org, ref_, 'tables') });
    },
    onError: (error) => toast.error(describeError(error)),
  });
  const [enabling, setEnabling] = useState<TableAccess | null>(null);

  if (settings.isPending) return <Skeleton className="h-40 w-full" />;
  if (!settings.data?.enabled) {
    return (
      <StatePanel
        icon={<IconBolt className="size-6" aria-hidden="true" />}
        title="Turn on the Data API first"
        description="Tables are listed here once the Data API is on."
      />
    );
  }
  return (
    <Card className="shadow-card">
      <CardHeader>
        <CardTitle>Tables and access</CardTitle>
        <CardDescription>
          New tables are private. Choose what <strong>anon</strong> (anyone with the anon key) and{' '}
          <strong>authenticated</strong> (your signed-in users) may do. Turn on row level security so
          they only reach the rows you allow.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {tables.isPending && <Skeleton className="h-32 w-full" />}
        {tables.isError && <p className="text-destructive text-sm">{describeError(tables.error)}</p>}
        {tables.data?.length === 0 && <p className="text-muted-foreground text-sm">No tables in the exposed schemas yet.</p>}
        {tables.data?.map((table) => (
          <div key={`${table.schema}.${table.table}`} className="flex flex-col gap-3 rounded-lg border p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-medium">
                {table.schema}.{table.table}
              </span>
              <Badge variant={table.rlsEnabled ? 'default' : 'outline'}>
                {table.rlsEnabled ? `RLS on · ${table.policyCount} ${table.policyCount === 1 ? 'policy' : 'policies'}` : 'RLS off'}
              </Badge>
              {!table.rlsEnabled && manage && canSql && (
                <Button variant="outline" size="sm" onClick={() => setEnabling(table)}>
                  Enable RLS
                </Button>
              )}
            </div>
            {table.exposedWithoutRls && (
              <Alert variant="destructive">
                <AlertCircle aria-hidden="true" />
                <AlertTitle>Anyone with your anon key can read this table</AlertTitle>
                <AlertDescription>
                  It has public grants but no row level security. Enable RLS and add a policy, or remove the grants.
                </AlertDescription>
              </Alert>
            )}
            {(['anon', 'authenticated'] as const).map((role) => (
              <fieldset key={role} className="flex flex-wrap items-center gap-x-4 gap-y-2" disabled={!manage || grant.isPending}>
                <legend className="sr-only">{role} access to {table.table}</legend>
                <span className="w-28 text-sm font-medium">{role}</span>
                {OPS.map((op) => (
                  <label key={op} className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      className="accent-primary size-4"
                      checked={table[role].includes(op)}
                      aria-label={`${role} ${op} on ${table.table}`}
                      onChange={(event) =>
                        grant.mutate({
                          table,
                          role,
                          operations: event.target.checked ? [...table[role], op] : table[role].filter((o) => o !== op),
                        })
                      }
                    />
                    {op}
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
        ))}
      </CardContent>
      <ConfirmDialog
        open={enabling !== null}
        onOpenChange={(open) => !open && setEnabling(null)}
        title="Turn on row level security?"
        description={
          <>
            <span className="font-mono">{enabling ? `${enabling.schema}.${enabling.table}` : ''}</span> will deny every
            row to anon and authenticated until you add a policy. Your own SQL as the project owner is not affected.
          </>
        }
        confirmLabel="Enable RLS"
        pending={rls.isPending}
        onConfirm={() => {
          if (enabling) rls.mutate(enabling, { onSettled: () => setEnabling(null) });
        }}
      />
    </Card>
  );
}

// --- Realtime -------------------------------------------------------------------------------------------------

function RealtimeSection({ org, ref_, manage }: { org: string; ref_: string; manage: boolean }) {
  const client = useQueryClient();
  const settings = useQuery({ queryKey: key(org, ref_, 'realtime'), queryFn: () => dataApiApi.realtime(org, ref_) });
  const usage = useQuery({
    queryKey: key(org, ref_, 'realtime-usage'),
    queryFn: () => dataApiApi.realtimeUsage(org, ref_),
    enabled: settings.data?.enabled === true,
    refetchInterval: 5000,
  });
  const tables = useQuery({
    queryKey: key(org, ref_, 'tables'),
    queryFn: () => dataApiApi.tables(org, ref_),
    enabled: settings.data?.enabled === true,
    retry: false,
  });
  const toggle = useMutation({
    mutationFn: (on: boolean) => (on ? dataApiApi.enableRealtime(org, ref_) : dataApiApi.disableRealtime(org, ref_)),
    onSuccess: (data) => client.setQueryData(key(org, ref_, 'realtime'), data),
    onError: (error) => toast.error(describeError(error)),
  });
  const pick = useMutation({
    mutationFn: (list: string[]) => dataApiApi.setRealtimeTables(org, ref_, list),
    onSuccess: (data) => client.setQueryData(key(org, ref_, 'realtime'), data),
    onError: (error) => toast.error(describeError(error)),
  });
  if (settings.isPending) return <Skeleton className="h-40 w-full" />;
  const data = settings.data;
  if (!data) return <p className="text-destructive text-sm">{describeError(settings.error)}</p>;

  return (
    <Card className="shadow-card">
      <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1.5">
          <CardTitle className="flex items-center gap-2">
            Realtime <Badge variant={data.enabled ? 'default' : 'outline'}>{data.enabled ? 'On' : 'Off'}</Badge>
          </CardTitle>
          <CardDescription>
            Pushes inserts, updates and deletes of the tables you choose to connected apps. Each subscriber
            only receives rows its role could read through the REST API. Delivery is at most once with no
            replay: refetch after a reconnect.
          </CardDescription>
        </div>
        {manage && (
          <Button variant={data.enabled ? 'outline' : 'default'} disabled={toggle.isPending} aria-pressed={data.enabled} onClick={() => toggle.mutate(!data.enabled)}>
            {toggle.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            {data.enabled ? 'Turn off' : 'Turn on'}
          </Button>
        )}
      </CardHeader>
      {data.enabled && (
        <CardContent className="flex flex-col gap-5">
          {usage.data && (
            <div className="grid gap-4 sm:grid-cols-3">
              <Meter label="Connections" used={usage.data.connections} limit={usage.data.maxConnections} />
              <Meter label="Published tables" used={usage.data.tables} limit={usage.data.maxTables} />
              <div className="text-sm">
                <div className="text-muted-foreground text-xs">Change source</div>
                <div>{usage.data.listening ? 'Listening' : 'Idle (starts with the first subscriber)'}</div>
                <div className="text-muted-foreground text-xs">Lag held back: {usage.data.slotLagBytes} bytes (no replication slot)</div>
              </div>
            </div>
          )}
          <fieldset className="flex flex-col gap-2" disabled={!manage || pick.isPending}>
            <legend className="mb-1 text-sm font-medium">Tables that publish changes</legend>
            {tables.data?.length === 0 && <p className="text-muted-foreground text-sm">No tables yet.</p>}
            {tables.data?.map((table) => {
              const ref = `${table.schema}.${table.table}`;
              const on = data.publishedTables.includes(ref);
              return (
                <label key={ref} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="accent-primary size-4"
                    checked={on}
                    onChange={(event) =>
                      pick.mutate(event.target.checked ? [...data.publishedTables, ref] : data.publishedTables.filter((t) => t !== ref))
                    }
                  />
                  <span className="font-mono">{ref}</span>
                </label>
              );
            })}
            <p className="text-muted-foreground text-xs">
              Up to {data.maxTables} tables on this plan. A table needs a primary key.
            </p>
          </fieldset>
          <pre className="bg-muted overflow-x-auto rounded-lg p-3 text-xs" tabIndex={0} aria-label="Realtime example">
            <code>{`const ws = new WebSocket('wss://<ref>.pg-pilot.example.com/realtime/v1/websocket?apikey=ANON_KEY');
ws.onopen = () => ws.send(JSON.stringify({ type: 'subscribe', id: 'a', table: 'public.notes' }));
ws.onmessage = (e) => console.log(JSON.parse(e.data)); // { type: 'event', event: 'INSERT', new: {...} }`}</code>
          </pre>
        </CardContent>
      )}
    </Card>
  );
}

function Meter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const share = Math.min(100, Math.round((used / limit) * 100));
  return (
    <div>
      <div className="mb-1 flex justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums">
          {used} of {limit}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={share}
        className="bg-muted h-2 overflow-hidden rounded-full"
      >
        <div className={`${share >= 100 ? 'bg-destructive' : share >= 80 ? 'bg-amber-500' : 'bg-primary'} h-full rounded-full`} style={{ width: `${share}%` }} />
      </div>
    </div>
  );
}

// --- API explorer ---------------------------------------------------------------------------------------------

function Explorer({ org, ref_, canKeys }: { org: string; ref_: string; canKeys: boolean }) {
  const settings = useQuery({ queryKey: key(org, ref_, 'settings'), queryFn: () => dataApiApi.get(org, ref_) });
  const keys = useQuery({
    queryKey: key(org, ref_, 'keys'),
    queryFn: () => credentialsApi.apiKeys(org, ref_),
    enabled: canKeys,
    retry: false,
  });
  const [table, setTable] = useState('');
  const [method, setMethod] = useState<'GET' | 'POST' | 'PATCH' | 'DELETE'>('GET');
  const [filter, setFilter] = useState('');
  const [body, setBody] = useState('');
  const [result, setResult] = useState<{ status: number; text: string; ms: number } | null>(null);
  const [busy, setBusy] = useState(false);

  if (settings.isPending) return <Skeleton className="h-40 w-full" />;
  if (!settings.data?.enabled) {
    return (
      <StatePanel
        icon={<IconBolt className="size-6" aria-hidden="true" />}
        title="Turn on the Data API first"
        description="The explorer calls your project through the gateway with the anon key."
      />
    );
  }
  const anon = keys.data?.anonKey;
  const path = `/rest/v1/${table}${filter ? `?${filter.replace(/^\?/, '')}` : '?select=*'}`;
  const url = `${settings.data.devUrl}${path}`;
  const curl = `curl -X ${method} '${url}' \\\n  -H "apikey: <anon-key>" \\\n  -H "Authorization: Bearer <anon-key>"${body && method !== 'GET' ? ` \\\n  -H "Content-Type: application/json" -d '${body}'` : ''}`;

  const run = async () => {
    if (!anon) return;
    setBusy(true);
    const started = performance.now();
    try {
      const response = await fetch(url, {
        method,
        headers: {
          apikey: anon,
          authorization: `Bearer ${anon}`,
          ...(method !== 'GET' ? { 'content-type': 'application/json', prefer: 'return=representation' } : {}),
        },
        body: method === 'GET' || method === 'DELETE' ? undefined : body,
      });
      const text = await response.text();
      let pretty = text;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // not JSON
      }
      setResult({ status: response.status, text: pretty, ms: Math.round(performance.now() - started) });
    } catch {
      setResult({ status: 0, text: 'The request could not reach the gateway. Is it running, and is your origin allowed under CORS?', ms: 0 });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="shadow-card">
      <CardHeader>
        <CardTitle>API explorer</CardTitle>
        <CardDescription>Calls your project through the gateway with the anon key, exactly like your app would.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!anon && <p className="text-muted-foreground text-sm">{canKeys ? 'Loading your anon key…' : 'You need access to project keys to use the explorer.'}</p>}
        <div className="grid gap-3 sm:grid-cols-[8rem_1fr_1fr]">
          <div className="flex flex-col gap-2">
            <Label htmlFor="ex-method">Method</Label>
            <select id="ex-method" className="border-input bg-background h-9 rounded-md border px-2 text-sm" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
              {['GET', 'POST', 'PATCH', 'DELETE'].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="ex-table">Table</Label>
            <Input id="ex-table" value={table} onChange={(e) => setTable(e.target.value)} placeholder="notes" spellCheck={false} />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="ex-filter">Query</Label>
            <Input id="ex-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="select=*&id=eq.1&limit=10" spellCheck={false} />
          </div>
        </div>
        {method !== 'GET' && method !== 'DELETE' && (
          <div className="flex flex-col gap-2">
            <Label htmlFor="ex-body">JSON body</Label>
            <textarea id="ex-body" className="border-input bg-background min-h-20 rounded-md border px-3 py-2 font-mono text-xs" value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} />
          </div>
        )}
        <div className="flex items-center gap-2">
          <Button onClick={() => void run()} disabled={busy || !anon || table === ''}>
            {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
            Send request
          </Button>
          <CopyButton text={curl} label="Copy curl" />
        </div>
        <pre className="bg-muted overflow-x-auto rounded-lg p-3 text-xs" tabIndex={0} aria-label="curl command">
          <code>{curl}</code>
        </pre>
        {result && (
          <div className="flex flex-col gap-1">
            <p className="text-sm" aria-live="polite">
              <Badge variant={result.status >= 200 && result.status < 300 ? 'default' : 'destructive'}>{result.status || 'Error'}</Badge>{' '}
              <span className="text-muted-foreground text-xs">{result.ms} ms</span>
            </p>
            <pre className="bg-muted max-h-80 overflow-auto rounded-lg p-3 text-xs" tabIndex={0} aria-label="Response">
              <code>{result.text}</code>
            </pre>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
