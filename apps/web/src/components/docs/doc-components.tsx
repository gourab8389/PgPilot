import { QUOTA } from '@pg-pilot/types';
import Link from 'next/link';
import type { ReactNode } from 'react';
import data from '@/lib/docs/generated.json';
import { CodeBlock } from './code-block';
import { DocTabs } from './doc-tabs';
export function Callout({
  type = 'note',
  title,
  children,
}: {
  type?: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <aside className={`docs-callout docs-callout-${type}`} aria-label={title ?? type}>
      <strong>
        {title ??
          { note: 'Note', tip: 'Tip', warning: 'Important', danger: 'Take care' }[type] ??
          'Note'}
      </strong>
      <div>{children}</div>
    </aside>
  );
}
export function Card({
  href,
  title,
  children,
}: {
  href: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <Link prefetch={false} className="docs-card" href={href}>
      <strong>{title}</strong>
      <span>{children}</span>
    </Link>
  );
}
export function Cards({ children }: { children: ReactNode }) {
  return <div className="docs-cards">{children}</div>;
}
export function Steps({ children }: { children: ReactNode }) {
  return <div className="docs-steps">{children}</div>;
}
export function Badge({ children }: { children: ReactNode }) {
  return <span className="docs-badge">{children}</span>;
}
export function ApiTable({
  rows,
}: {
  rows: { name: string; type?: string; required?: boolean; description?: string; in?: string }[];
}) {
  return (
    <div className="docs-table-scroll">
      <table>
        <thead>
          <tr>
            <th>Parameter</th>
            <th>Type</th>
            <th>Location</th>
            <th>Required</th>
            <th>Description</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.name + i}>
              <td>
                <code>{r.name}</code>
              </td>
              <td>{r.type ?? '-'}</td>
              <td>{r.in === 'param' ? 'path' : (r.in ?? '-')}</td>
              <td>{r.required ? 'Yes' : 'No'}</td>
              <td>{r.description ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function PermissionMatrix() {
  return (
    <div className="docs-table-scroll">
      <table>
        <caption>Generated from packages/types/src/permissions.ts</caption>
        <thead>
          <tr>
            <th>Permission</th>
            {['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER'].map((r) => (
              <th key={r}>{r}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.permissions.map((p) => (
            <tr key={p.permission}>
              <td>
                <code>{p.permission}</code>
              </td>
              {['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER'].map((r) => (
                <td key={r}>
                  {(p as unknown as Record<string, unknown>)[r] ? 'Allowed' : 'Not allowed'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function LimitsTable() {
  return (
    <div className="docs-table-scroll">
      <table>
        <caption>Generated from shared constants; bytes are exact.</caption>
        <thead>
          <tr>
            <th>Constant</th>
            <th>Value</th>
          </tr>
        </thead>
        <tbody>
          {data.limits.map((row) => (
            <tr key={row.name}>
              <td>
                <code>{row.name}</code>
              </td>
              <td>
                {typeof row.value === 'object' ? JSON.stringify(row.value) : String(row.value)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function PlanLimits() {
  const resource = data.plans.resources,
    storage = data.plans.storage,
    realtime = data.plans.realtime;
  const label: Record<string, string> = {
    kind: 'Isolation',
    cpuLimit: 'CPU allocation (cores)',
    memoryLimitMb: 'Memory allocation (MiB)',
    maxConnections: 'Database connection limit',
    totalBytes: 'Object storage capacity',
    maxBuckets: 'Buckets',
    tables: 'Published tables',
    connections: 'Concurrent connections',
  };
  const display = (key: string, value: unknown) =>
    key === 'totalBytes'
      ? `${Number(value) / 1024 ** 3} GiB`
      : String(value).replaceAll('_', ' ').toLowerCase();
  return (
    <div className="docs-table-scroll">
      <table>
        <caption>Implemented resource allocations. Storage shows the base allowance before extra quota.</caption>
        <thead>
          <tr>
            <th>Limit</th>
            <th>STARTER</th>
            <th>DEDICATED</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th>Database storage (base + extra)</th>
            <td>{QUOTA.databaseBaseBytes / QUOTA.gib} GiB + 0 GiB</td>
            <td>{QUOTA.databaseBaseBytes / QUOTA.gib} GiB + 0 GiB</td>
          </tr>
          {Object.keys(resource.STARTER).map((key) => (
            <tr key={key}>
              <th>{label[key] ?? key}</th>
              {[resource.STARTER, resource.DEDICATED].map((v, i) => (
                <td key={i}>{display(key, (v as unknown as Record<string, unknown>)[key])}</td>
              ))}
            </tr>
          ))}
          {Object.keys(storage.STARTER).map((key) => (
            <tr key={'storage-' + key}>
              <th>Storage: {label[key] ?? key}</th>
              {[storage.STARTER, storage.DEDICATED].map((v, i) => (
                <td key={i}>{display(key, (v as unknown as Record<string, unknown>)[key])}</td>
              ))}
            </tr>
          ))}
          {Object.keys(realtime.STARTER).map((key) => (
            <tr key={'realtime-' + key}>
              <th>Realtime: {label[key] ?? key}</th>
              {[realtime.STARTER, realtime.DEDICATED].map((v, i) => (
                <td key={i}>{display(key, (v as unknown as Record<string, unknown>)[key])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Shared CPU and memory are nominal shares, not per-database OS isolation. See{' '}
        <Link href="/docs/database/pooling">pooling</Link> for backend connection allocation.
      </p>
    </div>
  );
}
export function ErrorCatalog() {
  return (
    <div className="docs-table-scroll">
      <table>
        <thead>
          <tr>
            <th>Code</th>
            <th>HTTP status</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody>
          {data.errors.map((e, i) => (
            <tr key={e.code + i}>
              <td>
                <code>{e.code}</code>
              </td>
              <td>{e.status ?? 'Transport/client'}</td>
              <td>
                <code>{e.source}</code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function ApiReference() {
  return (
    <div className="docs-api">
      <section>
        <h3>Project gateway - project credentials</h3>
        <div className="docs-table-scroll">
          <table>
            <thead>
              <tr>
                <th>Method</th>
                <th>Path</th>
                <th>Authentication</th>
                <th>Behavior</th>
              </tr>
            </thead>
            <tbody>
              {data.gatewayRoutes.map((r, i) => (
                <tr key={i}>
                  {r.map((v, j) => (
                    <td key={j}>{j === 1 ? <code>{v}</code> : v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Source: apps/gateway/src/route-catalog.ts and gateway implementations. Database
          table/function schemas are project-specific and available from the project live OpenAPI
          endpoint.
        </p>
      </section>
      {[false, true].map((internal) => (
        <section key={String(internal)}>
          <h3>
            {internal
              ? 'Internal agent endpoints - not public'
              : 'Platform API - dashboard session or bearer'}
          </h3>
          {internal && (
            <Callout type="warning">
              These HMAC-authenticated infrastructure endpoints are not a customer API. Never expose
              the agent publicly.
            </Callout>
          )}
          {data.routes
            .filter((r) => r.internal === internal)
            .map((route, i) => (
              <details key={route.method + route.path + i}>
                <summary>
                  <Badge>{route.method}</Badge> <code>{route.path}</code>
                </summary>
                <p>{route.summary || 'Route generated from controller metadata.'}</p>
                <p>
                  Authentication: {route.auth}. Permission:{' '}
                  <code>
                    {route.permission ?? (internal ? 'Internal' : 'Route authentication')}
                  </code>
                  .
                </p>
                {route.parameters.length > 0 && <ApiTable rows={route.parameters} />}
                <p className="docs-source">
                  Source: <code>{route.source}</code>. Parameter decorators and DTO constraints are
                  generated; custom runtime checks still apply.
                </p>
                <p>
                  Illustrative request shape:{' '}
                  <code>
                    {route.method} {route.path}
                  </code>
                  . Replace path parameters with your own identifiers; no real project or
                  credentials are shown.
                </p>
              </details>
            ))}
        </section>
      ))}
    </div>
  );
}
export function ArchitectureDiagram() {
  const labels = [
    'Dashboard',
    'Platform API',
    'Agent',
    'Postgres',
    'Gateway',
    'Poolers',
    'Storage',
  ];
  const boxes: [number, number][] = [
    [20, 20],
    [230, 20],
    [440, 20],
    [440, 150],
    [20, 150],
    [230, 150],
    [440, 270],
  ];
  return (
    <figure>
      <svg viewBox="0 0 640 340" role="img" aria-labelledby="architecture-title">
        <title id="architecture-title">
          PG Pilot boundaries: dashboard to API to agent; app gateway to agent and poolers to
          Postgres; only agent accesses storage and Docker.
        </title>
        <g fill="none" stroke="currentColor" opacity="0.5">
          <path d="M180 50H230M390 50H440M520 80V150M180 180H230M390 180H440M100 150V50M520 210V270" />
        </g>
        {labels.map((label, i) => (
          <g key={label}>
            <rect
              x={boxes[i]![0]}
              y={boxes[i]![1]}
              width="160"
              height="60"
              rx="10"
              fill="var(--muted)"
              stroke="var(--border)"
            />
            <text
              x={boxes[i]![0] + 80}
              y={boxes[i]![1] + 35}
              textAnchor="middle"
              fill="currentColor"
              fontSize="16"
            >
              {label}
            </text>
          </g>
        ))}
      </svg>
      <figcaption>
        Only the agent reaches Docker and the storage engine. Application requests use project
        credentials at the gateway.
      </figcaption>
    </figure>
  );
}
export const mdxComponents = {
  Callout,
  Card,
  Cards,
  Steps,
  Badge,
  ApiTable,
  PermissionMatrix,
  LimitsTable,
  PlanLimits,
  ErrorCatalog,
  ApiReference,
  ArchitectureDiagram,
  Tabs: DocTabs,
  CodeBlock,
  pre: CodeBlock,
  a: ({ href = '', children, ...props }: { href?: string; children: ReactNode }) =>
    href.startsWith('/') ? (
      <Link prefetch={false} href={href} {...props}>
        {children}
      </Link>
    ) : (
      <a href={href} {...props}>
        {children}
      </a>
    ),
  table: ({ children }: { children: ReactNode }) => (
    <div className="docs-table-scroll">
      <table>{children}</table>
    </div>
  ),
};
