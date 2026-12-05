import type { JobsOptions } from 'bullmq';

export const BACKUPS_QUEUE = 'backups';

export interface BackupsOptions {
  /** BullMQ key prefix; tests use their own so they never share jobs with a dev API. */
  prefix: string;
  /** Whether this process registers the repeatable scheduler and cleanup jobs. */
  scheduleRepeatables: boolean;
}
export const BACKUPS_OPTIONS = Symbol('BACKUPS_OPTIONS');
export const DEFAULT_BACKUPS_OPTIONS: BackupsOptions = {
  prefix: 'bull',
  scheduleRepeatables: true,
};

export const BACKUP_JOB = 'backup';
export const EXPORT_JOB = 'export';
export const RESTORE_JOB = 'restore';
/** Every 5 minutes: enqueue the scheduled backups that are due. */
export const SCHEDULER_JOB = 'schedule-tick';
export const SCHEDULER_INTERVAL_MS = 5 * 60_000;
/** Every 15 minutes: retention, 24 hour export expiry, stuck jobs and abandoned temp objects. */
export const CLEANUP_JOB = 'cleanup';
export const CLEANUP_INTERVAL_MS = 15 * 60_000;

export interface BackupJobData {
  /** Backup, export or restore id. */
  id: string;
}

/** One job per backup, export or restore: re-adding the same id is a no-op. */
export const backupsJobId = (name: string, id: string) => `${name}-${id}`;

export const BACKUP_JOB_OPTIONS: JobsOptions = {
  // Retried only when the agent is busy (429). Other failures are recorded and not retried.
  attempts: 6,
  backoff: { type: 'exponential', delay: 20_000 },
  removeOnComplete: true,
  removeOnFail: true,
};
