import {
  PROJECT_ENVIRONMENT_LABELS,
  PROJECT_REGION_DETAILS,
  PROJECT_STATUS_LABELS,
  PROJECT_TIER_DETAILS,
  PROJECT_BUSY_STATUSES,
  type ProjectRegion,
  type ProjectResources,
  type ProjectStatus,
} from '@pg-pilot/types';

export type StatusTone = 'pending' | 'progress' | 'success' | 'muted' | 'danger';

/** Badge tone per status. */
export const PROJECT_STATUS_TONES: Record<ProjectStatus, StatusTone> = {
  PENDING: 'pending',
  PROVISIONING: 'progress',
  ACTIVE: 'success',
  PAUSED: 'muted',
  FAILED: 'danger',
  RESTORING: 'progress',
  DELETING: 'progress',
  DELETED: 'muted',
};

export function statusLabel(status: ProjectStatus): string {
  return PROJECT_STATUS_LABELS[status];
}

export function regionLabel(region: ProjectRegion): string {
  return PROJECT_REGION_DETAILS[region].label;
}

export { PROJECT_ENVIRONMENT_LABELS, PROJECT_TIER_DETAILS };

/**
 * Whether the caller can create a project, and if not, the reason to show next to the disabled
 * "New project" button.
 */
export function createProjectBlocker(args: {
  canCreate: boolean;
  isVerified: boolean;
  projectCount: number | undefined;
  limit: number;
}): string | null {
  if (!args.canCreate) return 'Your role cannot create projects. Ask an owner or admin.';
  if (!args.isVerified) return 'Verify your email address to create projects.';
  if (args.projectCount !== undefined && args.projectCount >= args.limit) {
    return `This organization has reached the limit of ${args.limit} projects.`;
  }
  return null;
}

/** Background work is running: the UI polls and shows progress. */
export function isBusy(status: ProjectStatus): boolean {
  return PROJECT_BUSY_STATUSES.includes(status);
}

/** How often to refetch a project while work is in progress. */
export const PROJECT_POLL_INTERVAL_MS = 3000;

export function formatCpu(cpu: number, kind: ProjectResources['kind']): string {
  const vcpu = `${cpu} vCPU`;
  return kind === 'SHARED_DATABASE' ? `${vcpu} (shared)` : vcpu;
}

export function formatMemory(memoryMb: number): string {
  return memoryMb >= 1024 && memoryMb % 1024 === 0 ? `${memoryMb / 1024} GB` : `${memoryMb} MB`;
}
