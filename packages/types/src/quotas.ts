import type { ProjectTier } from './projects.js';
import { STORAGE_LIMITS } from './storage.js';
export const QUOTA = {
  gib: 1024 ** 3,
  databaseBaseBytes: 2 * 1024 ** 3,
  maxExtraQuotaGb: 10,
  absoluteMaxExtraQuotaGb: 1000,
  gracePercent: 0,
  reconcileMs: 60000,
} as const;
/** Each extra GiB independently increases both limits; capacity is not a shared pool. */
export function projectQuota(tier: ProjectTier, extraQuotaGb = 0) {
  const extraBytes = extraQuotaGb * QUOTA.gib;
  return {
    databaseBaseBytes: QUOTA.databaseBaseBytes,
    fileBaseBytes: STORAGE_LIMITS[tier].totalBytes,
    extraQuotaGb,
    extraBytes,
    databaseLimitBytes: QUOTA.databaseBaseBytes + extraBytes,
    fileLimitBytes: STORAGE_LIMITS[tier].totalBytes + extraBytes,
  };
}
export interface ProjectUsage extends ReturnType<typeof projectQuota> {
  databaseBytes: number;
  fileBytes: number;
  databasePercent: number;
  filePercent: number;
  readOnly: boolean;
  measuredAt: string | null;
  maxExtraQuotaGb: number;
  gracePercent: number;
}
export function quotaLevel(
  bytes: number,
  limit: number,
  gracePercent: number = QUOTA.gracePercent,
): 0 | 80 | 90 | 100 {
  return bytes >= limit * (1 + gracePercent / 100)
    ? 100
    : bytes >= limit * 0.9
      ? 90
      : bytes >= limit * 0.8
        ? 80
        : 0;
}
