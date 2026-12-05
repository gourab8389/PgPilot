import type { JobsOptions } from 'bullmq';

export const PROVISIONING_QUEUE = 'provisioning';

export interface ProvisioningOptions {
  /** BullMQ key prefix in Redis. Tests use their own so they never share jobs with a dev API. */
  prefix: string;
  /** Whether this process schedules the reconciler (tests turn it off). */
  scheduleReconciler: boolean;
}
export const PROVISIONING_OPTIONS = Symbol('PROVISIONING_OPTIONS');
export const DEFAULT_PROVISIONING_OPTIONS: ProvisioningOptions = {
  prefix: 'bull',
  scheduleReconciler: true,
};

export const PROVISIONING_JOBS = ['provision', 'deprovision', 'pause', 'resume'] as const;
export type ProvisioningJobName = (typeof PROVISIONING_JOBS)[number];
export const RECONCILE_JOB = 'reconcile';
export const RECONCILE_INTERVAL_MS = 60_000;

/** Who asked for an operation, for the audit entry written when it completes. */
export interface JobActor {
  userId: string | null;
  ip: string | null;
  userAgent: string | null;
}

export interface ProvisioningJobData {
  projectId: string;
  actor?: JobActor;
  /** deprovision only: a backup to finish before the database is removed. */
  finalBackupId?: string;
}

/**
 * One job per project and operation: adding a job whose id exists is a no-op, so duplicate
 * requests and reconciler re-enqueues never run an operation twice in parallel.
 */
export function provisioningJobId(name: ProvisioningJobName, projectId: string): string {
  return `${name}-${projectId}`;
}

export const PROVISIONING_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
  // Finished jobs are removed so the same id can be enqueued again (e.g. Retry after FAILED).
  // Outcomes live on the project (status, statusMessage) and in the audit log.
  removeOnComplete: true,
  removeOnFail: true,
};

/** Prefix of statusMessage values written by the reconciler. */
export const DRIFT_PREFIX = 'Drift detected:';

/** The agent no longer knows the instance. Nothing is deleted; the project stays as it is. */
export const MISSING_DRIFT = `${DRIFT_PREFIX} the database instance is missing on its node. Nothing was deleted; restore from a backup if one exists`;
/** Set when the stored password no longer authenticates; the web app offers "Fix password". */
export const PASSWORD_DRIFT = `${DRIFT_PREFIX} the stored database password no longer works. Use Fix password to rotate it`;
/** The password check runs at most this often per project (the reconciler runs every minute). */
export const PASSWORD_CHECK_EVERY_MS = 5 * 60_000;
