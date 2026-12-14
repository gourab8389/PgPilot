import type { BackupTrigger, JobStatus } from '@pg-pilot/types';

/** 1536 -> "1.5 KB". Binary units, one decimal from KB up. */
export function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  PENDING: 'Queued',
  RUNNING: 'Running',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  DELETED: 'Deleted',
};

export const TRIGGER_LABELS: Record<BackupTrigger, string> = {
  PRE_TRANSFER: 'Before data transfer',
  MANUAL: 'Manual',
  SCHEDULED: 'Scheduled',
  PRE_RESTORE: 'Before restore',
  PRE_DELETE: 'Final backup',
};

/** True while the work is still going and the page should keep polling. */
export const isActiveJob = (status: JobStatus) => status === 'PENDING' || status === 'RUNNING';

/** "08:30 your time (03:00 UTC)": the UTC hour of a schedule in the viewer's own time. */
export function hourInLocalTime(hourUtc: number, locale?: string): string {
  const date = new Date(Date.UTC(2026, 0, 15, hourUtc, 0, 0));
  const local = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return `${local} your time (${String(hourUtc).padStart(2, '0')}:00 UTC)`;
}

/** "in 3 days" / "in 5 h" / "Expired" for an expiry date; "Never" without one. */
export function expiresLabel(expiresAt: string | null, now = Date.now()): string {
  if (!expiresAt) return 'Never';
  const ms = new Date(expiresAt).getTime() - now;
  if (ms <= 0) return 'Expired';
  const hours = ms / 3_600_000;
  if (hours < 1) return `in ${Math.max(1, Math.round(ms / 60_000))} min`;
  if (hours < 48) return `in ${Math.round(hours)} h`;
  return `in ${Math.round(hours / 24)} days`;
}
