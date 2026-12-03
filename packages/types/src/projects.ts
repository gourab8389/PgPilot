/**
 * Project enums shared by the API and the web app. Values match the Prisma enums in
 * apps/api/prisma/schema.prisma; display names live here, not in the database.
 */

export const PROJECT_STATUSES = [
  'PENDING',
  'PROVISIONING',
  'ACTIVE',
  'PAUSED',
  'FAILED',
  'RESTORING',
  'DELETING',
  'DELETED',
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  PENDING: 'Queued',
  PROVISIONING: 'Provisioning',
  ACTIVE: 'Active',
  PAUSED: 'Paused',
  FAILED: 'Failed',
  RESTORING: 'Restoring',
  DELETING: 'Deleting',
  DELETED: 'Deleted',
};

export const PROJECT_ENVIRONMENTS = ['DEVELOPMENT', 'PRODUCTION'] as const;
export type ProjectEnvironment = (typeof PROJECT_ENVIRONMENTS)[number];

export const PROJECT_ENVIRONMENT_LABELS: Record<ProjectEnvironment, string> = {
  DEVELOPMENT: 'Development',
  PRODUCTION: 'Production',
};

export const PROJECT_TIERS = ['STARTER', 'DEDICATED'] as const;
export type ProjectTier = (typeof PROJECT_TIERS)[number];

export const PROJECT_TIER_DETAILS: Record<ProjectTier, { label: string; summary: string }> = {
  STARTER: {
    label: 'Starter',
    summary: 'Shared compute for side projects, prototypes and development databases.',
  },
  DEDICATED: {
    label: 'Dedicated',
    summary: 'Isolated compute and storage for production workloads.',
  },
};

/** Regions are abstract in the database; only a friendly name is shown to users. */
export const PROJECT_REGIONS = ['REGION_DEFAULT'] as const;
export type ProjectRegion = (typeof PROJECT_REGIONS)[number];

export const PROJECT_REGION_DETAILS: Record<ProjectRegion, { label: string }> = {
  REGION_DEFAULT: { label: 'India' },
};

/** Versions the agent can run; each maps to a pinned image tag in apps/agent. */
export const POSTGRES_VERSIONS = ['17', '16'] as const;
export type PostgresVersion = (typeof POSTGRES_VERSIONS)[number];
export const DEFAULT_POSTGRES_VERSION: PostgresVersion = '17';

/** Maximum projects per organization that are not deleted. */
export const MAX_PROJECTS_PER_ORG = 10;
