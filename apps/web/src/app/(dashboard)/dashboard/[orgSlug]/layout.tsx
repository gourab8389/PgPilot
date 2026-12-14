import { cookies } from 'next/headers';
import { DashboardShell } from '@/components/dashboard/dashboard-shell';

/** The shadcn sidebar stores its open/collapsed state in this cookie. */
const SIDEBAR_STATE_COOKIE = 'sidebar_state';

export default async function OrgLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ orgSlug: string }>;
}) {
  const [{ orgSlug }, cookieStore] = await Promise.all([params, cookies()]);
  // Read on the server so a collapsed sidebar stays collapsed on reload, without a flicker.
  const defaultOpen = cookieStore.get(SIDEBAR_STATE_COOKIE)?.value !== 'false';

  return (
    <DashboardShell orgSlug={orgSlug} defaultOpen={defaultOpen}>
      {children}
    </DashboardShell>
  );
}
