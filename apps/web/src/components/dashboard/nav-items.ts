import type { Permission } from '@pg-pilot/types';
import {
  IconBucket,
  IconDatabase,
  IconHistory,
  IconHome,
  IconListDetails,
  IconSettings,
  IconUsers,
} from '@/components/icons';

export interface DashboardNavItem {
  /** Path segment under /dashboard/[orgSlug]; empty for the overview. */
  segment: string;
  label: string;
  icon: typeof IconHome;
  /** Hidden for roles without this permission (see ROLE_PERMISSIONS in @pg-pilot/types). */
  permission: Permission;
}

export const DASHBOARD_NAV: DashboardNavItem[] = [
  { segment: '', label: 'Overview', icon: IconHome, permission: 'org.read' },
  { segment: 'projects', label: 'Projects', icon: IconDatabase, permission: 'project.read' },
  { segment: 'storage', label: 'Storage', icon: IconBucket, permission: 'storage.read' },
  { segment: 'members', label: 'Members', icon: IconUsers, permission: 'member.read' },
  {
    segment: 'deleted-projects',
    label: 'Deleted projects',
    icon: IconHistory,
    permission: 'backup.restore',
  },
  { segment: 'audit-log', label: 'Audit log', icon: IconListDetails, permission: 'audit.read' },
  { segment: 'settings', label: 'Settings', icon: IconSettings, permission: 'org.update' },
];

export function navHref(orgSlug: string, segment: string): string {
  return segment ? `/dashboard/${orgSlug}/${segment}` : `/dashboard/${orgSlug}`;
}
