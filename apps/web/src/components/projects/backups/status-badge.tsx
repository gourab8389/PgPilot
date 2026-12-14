import type { JobStatus } from '@pg-pilot/types';
import { cn } from 'cn';
import { Badge } from '@/components/ui/badge';
import { isActiveJob, JOB_STATUS_LABELS } from '@/lib/backups/format';

/** Tinted badge colors with AA-contrast text in light and dark mode. */
const TONES: Record<JobStatus, string> = {
  PENDING:
    'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200',
  RUNNING:
    'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200',
  COMPLETED:
    'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  FAILED:
    'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200',
  DELETED: 'border-border bg-muted text-muted-foreground',
};

export function JobStatusBadge({ status }: { status: JobStatus }) {
  return (
    <Badge variant="outline" className={cn('gap-1.5', TONES[status])}>
      <span
        aria-hidden="true"
        className={cn('size-1.5 rounded-full bg-current', isActiveJob(status) && 'animate-pulse')}
      />
      {JOB_STATUS_LABELS[status]}
    </Badge>
  );
}
