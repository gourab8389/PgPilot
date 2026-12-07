import type { Metadata } from 'next';
import Link from 'next/link';
export const metadata: Metadata = { title: 'Status and maintenance' };
export default function StatusPage() {
  return (
    <section className="max-w-3xl mx-auto px-6 py-20 space-y-6">
      <p className="text-primary text-sm">PG Pilot 0.1 beta</p>
      <h1 className="text-4xl font-semibold tracking-tight">Status and maintenance</h1>
      <p>
        This page is not connected to a live incident feed. No uptime percentage or availability
        guarantee is published here.
      </p>
      <p>
        Check a project’s current state in the dashboard. Provisioning, paused, restoring and error
        states describe that project; they do not establish the health of every platform service.
      </p>
      <p>
        Maintenance and restarts can interrupt connections. Applications should reconnect, retry
        safe operations and refetch after a realtime disconnect.
      </p>
      <p>
        <Link className="text-primary underline" href="/docs/reference/status">
          Read status and maintenance guidance
        </Link>{' '}
        or{' '}
        <Link className="text-primary underline" href="/dashboard">
          open the dashboard
        </Link>
        .
      </p>
    </section>
  );
}
