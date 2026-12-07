'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { NotFoundState, PageSkeleton } from '@/components/states/states';
import { ThemeSwitcher } from '@/components/theme/theme-switcher';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Separator } from '@/components/ui/separator';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { useSession } from '@/lib/auth/session';
import { useOrgs } from '@/lib/orgs/queries';
import { AppSidebar } from './app-sidebar';
import { CommandPalette } from './command-palette';
import { DASHBOARD_NAV, navHref } from './nav-items';
import { OrgSwitcher } from './org-switcher';
import { UserMenu } from './user-menu';
import { VerifyEmailBanner } from './verify-email-banner';

/**
 * Authenticated app frame for /dashboard/[orgSlug]: collapsible sidebar (a sheet on mobile),
 * topbar and the email verification banner. The proxy already sent visitors without a session
 * hint to /login; this also handles a hint whose session has expired.
 */
export function DashboardShell({
  orgSlug,
  defaultOpen,
  children,
}: {
  orgSlug: string;
  defaultOpen: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { user, isLoading } = useSession();
  const orgs = useOrgs();
  const current = orgs.data?.find((org) => org.slug === orgSlug);
  const page = DASHBOARD_NAV.find(
    (item) => item.segment && pathname.startsWith(navHref(orgSlug, item.segment)),
  );

  useEffect(() => {
    if (!isLoading && !user) router.replace(`/login?returnTo=${encodeURIComponent(pathname)}`);
  }, [isLoading, user, pathname, router]);

  if (isLoading || !user) return <PageSkeleton />;

  return (
    <SidebarProvider defaultOpen={defaultOpen}>
      <AppSidebar orgSlug={orgSlug} role={current?.role} />
      <SidebarInset>
        <header className="bg-background/80 sticky top-0 z-30 flex h-header items-center gap-2 border-b px-3 backdrop-blur sm:px-4">
          <SidebarTrigger aria-label="Toggle sidebar" />
          <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-5" />
          <OrgSwitcher orgs={orgs.data} current={current} />
          {current && (
            <Breadcrumb className="hidden lg:block">
              <BreadcrumbList>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  {page ? (
                    <BreadcrumbLink asChild>
                      <Link href={navHref(orgSlug, '')}>Overview</Link>
                    </BreadcrumbLink>
                  ) : (
                    <BreadcrumbPage>Overview</BreadcrumbPage>
                  )}
                </BreadcrumbItem>
                {page && (
                  <>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                      <BreadcrumbPage>{page.label}</BreadcrumbPage>
                    </BreadcrumbItem>
                  </>
                )}
              </BreadcrumbList>
            </Breadcrumb>
          )}
          <div className="ml-auto flex items-center gap-1 sm:gap-2">
            <CommandPalette orgSlug={orgSlug} role={current?.role} orgs={orgs.data} />
            <ThemeSwitcher />
            <UserMenu user={user} />
          </div>
        </header>
        {!user.emailVerified && <VerifyEmailBanner email={user.email} />}
        <main id="main" className="flex-1 p-4 sm:p-6">
          {orgs.isSuccess && !current ? (
            <NotFoundState href="/dashboard" label="Go to my dashboard" />
          ) : (
            children
          )}
        </main>
      </SidebarInset>
    </SidebarProvider>
  );
}
