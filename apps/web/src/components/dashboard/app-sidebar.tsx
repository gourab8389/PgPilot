'use client';

import { roleHasPermission, type OrgRole } from '@pg-pilot/types';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Logo } from '@/components/brand/logo';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from '@/components/ui/sidebar';
import {
  PROJECT_NAV,
  projectNavHref,
  projectSlugFromPath,
} from '@/components/projects/project-nav';
import { DASHBOARD_NAV, navHref } from './nav-items';

export function AppSidebar({ orgSlug, role }: { orgSlug: string; role: OrgRole | undefined }) {
  const pathname = usePathname();
  const items = DASHBOARD_NAV.filter((item) => role && roleHasPermission(role, item.permission));
  const projectSlug = projectSlugFromPath(pathname);
  const projectItems = PROJECT_NAV.filter(
    (item) => role && roleHasPermission(role, item.permission),
  );

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="h-header justify-center px-3">
        <span className="group-data-[collapsible=icon]:hidden">
          <Logo href={navHref(orgSlug, '')} />
        </span>
        <span className="hidden group-data-[collapsible=icon]:block">
          <Logo href={navHref(orgSlug, '')} showText={false} />
        </span>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Organization</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {items.map((item) => {
                const href = navHref(orgSlug, item.segment);
                const active = item.segment ? pathname.startsWith(href) : pathname === href;
                return (
                  <SidebarMenuItem key={item.label}>
                    <SidebarMenuButton asChild isActive={active} tooltip={item.label}>
                      <Link href={href} aria-current={active ? 'page' : undefined}>
                        <item.icon aria-hidden="true" />
                        <span>{item.label}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {projectSlug && (
          <SidebarGroup>
            <SidebarGroupLabel>Project</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {projectItems.map((item) => {
                  const href = projectNavHref(orgSlug, projectSlug, item.segment);
                  const active = item.segment ? pathname.startsWith(href) : pathname === href;
                  return (
                    <SidebarMenuItem key={item.label}>
                      <SidebarMenuButton asChild isActive={active} tooltip={item.label}>
                        <Link href={href} aria-current={active ? 'page' : undefined}>
                          <item.icon aria-hidden="true" />
                          <span>{item.label}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  );
}
