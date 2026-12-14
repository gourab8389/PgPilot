import type { Permission } from '@pg-pilot/types';
import {
  IconBolt,
  IconBucket,
  IconCode,
  IconDatabase,
  IconDatabaseExport,
  IconPlugConnected,
  IconSettings,
} from '@/components/icons';

export interface ProjectNavItem {
  /** Path segment under /dashboard/[orgSlug]/projects/[projectSlug]; empty for the overview. */
  segment: string;
  label: string;
  icon: typeof IconDatabase;
  permission: Permission;
}

/** Project tabs, also shown as the "Project" group in the sidebar. */
export const PROJECT_NAV: ProjectNavItem[] = [
  { segment: '', label: 'Overview', icon: IconDatabase, permission: 'project.read' },
  {
    segment: 'connect',
    label: 'Connect',
    icon: IconPlugConnected,
    permission: 'project.credentials.read',
  },
  { segment: 'query', label: 'Query editor', icon: IconCode, permission: 'query.read' },
  { segment: 'tables', label: 'Table Editor', icon: IconDatabase, permission: 'query.read' },
  { segment: 'backups', label: 'Backups', icon: IconDatabaseExport, permission: 'backup.read' },
  { segment: 'api', label: 'API', icon: IconBolt, permission: 'dataapi.read' },
  { segment: 'storage', label: 'Storage', icon: IconBucket, permission: 'storage.read' },
  { segment: 'transfer', label: 'Transfer', icon: IconDatabaseExport, permission: 'transfer.read' },
  { segment: 'archive', label: 'Archive', icon: IconDatabaseExport, permission: 'archive.read' },
  { segment: 'settings', label: 'Settings', icon: IconSettings, permission: 'project.read' },
];

export function projectNavHref(orgSlug: string, projectSlug: string, segment: string): string {
  const base = `/dashboard/${orgSlug}/projects/${projectSlug}`;
  return segment ? `${base}/${segment}` : base;
}

/** Extracts the project slug from a dashboard path, if the path is inside a project. */
export function projectSlugFromPath(pathname: string): string | null {
  const match = /^\/dashboard\/[^/]+\/projects\/([^/]+)/.exec(pathname);
  return match?.[1] ?? null;
}
