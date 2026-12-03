import type { InstanceKind } from './agent-protocol.js';
import type { ProjectStatus, ProjectTier } from './projects.js';

/**
 * The project state machine: every status a project may move to from each status. The API
 * applies transitions only through this table; the web app reads it to decide which actions
 * to offer.
 *
 *   PENDING ──> PROVISIONING ──> ACTIVE <──> PAUSED
 *      │             │             │           │
 *      │             └──> FAILED ──┼── retry ──┘ (FAILED -> PENDING)
 *      └───────────────────┴───────┴──> DELETING ──> DELETED
 */
export const PROJECT_TRANSITIONS: Readonly<Record<ProjectStatus, readonly ProjectStatus[]>> = {
  PENDING: ['PROVISIONING', 'DELETING'],
  // A restore target goes PROVISIONING -> RESTORING: it is never ACTIVE while empty.
  PROVISIONING: ['ACTIVE', 'RESTORING', 'FAILED'],
  // RESTORING: a project created by restoring a backup, while its data is loaded.
  ACTIVE: ['PAUSED', 'RESTORING', 'DELETING'],
  RESTORING: ['ACTIVE', 'FAILED', 'DELETING'],
  PAUSED: ['ACTIVE', 'DELETING'],
  FAILED: ['PENDING', 'DELETING'],
  DELETING: ['DELETED'],
  DELETED: [],
};

export function canTransition(from: ProjectStatus, to: ProjectStatus): boolean {
  return PROJECT_TRANSITIONS[from].includes(to);
}

/** Statuses from which a transition to `to` is allowed. */
export function statusesAllowing(to: ProjectStatus): ProjectStatus[] {
  return (Object.keys(PROJECT_TRANSITIONS) as ProjectStatus[]).filter((from) =>
    canTransition(from, to),
  );
}

/** Statuses during which background work is in progress (the web app polls these). */
export const PROJECT_BUSY_STATUSES: readonly ProjectStatus[] = [
  'PENDING',
  'PROVISIONING',
  'RESTORING',
  'DELETING',
];

export interface ProjectResources {
  kind: InstanceKind;
  /** vCPUs. For shared databases this is a nominal share and is not enforced. */
  cpuLimit: number;
  memoryLimitMb: number;
  maxConnections: number;
}

/** What each tier gets. STARTER is a database in a shared cluster; DEDICATED is its own container. */
export const PROJECT_TIER_RESOURCES: Readonly<Record<ProjectTier, ProjectResources>> = {
  STARTER: { kind: 'SHARED_DATABASE', cpuLimit: 0.5, memoryLimitMb: 512, maxConnections: 20 },
  DEDICATED: {
    kind: 'DEDICATED_CONTAINER',
    cpuLimit: 1,
    memoryLimitMb: 1024,
    maxConnections: 50,
  },
};
