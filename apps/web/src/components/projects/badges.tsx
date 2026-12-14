import type { ProjectEnvironment, ProjectStatus } from '@pg-pilot/types';
import { cn } from 'cn';
import { Badge } from '@/components/ui/badge';
import {
  PROJECT_ENVIRONMENT_LABELS,
  isBusy,
  PROJECT_STATUS_TONES,
  statusLabel,
  type StatusTone,
} from '@/lib/projects/display';

/** Tinted badge colors with AA-contrast text in light and dark mode. */
const TONE_CLASSES: Record<StatusTone, string> = {
  pending:
    'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200',
  progress:
    'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200',
  success:
    'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  muted: 'border-border bg-muted text-muted-foreground',
  danger:
    'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200',
};

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  const tone = PROJECT_STATUS_TONES[status];
  return (
    <Badge variant="outline" className={cn('gap-1.5', TONE_CLASSES[tone])}>
      <span
        aria-hidden="true"
        className={cn('size-1.5 rounded-full bg-current', isBusy(status) && 'animate-pulse')}
      />
      {statusLabel(status)}
    </Badge>
  );
}

export function EnvironmentBadge({ environment }: { environment: ProjectEnvironment }) {
  return (
    <Badge variant={environment === 'PRODUCTION' ? 'default' : 'secondary'}>
      {PROJECT_ENVIRONMENT_LABELS[environment]}
    </Badge>
  );
}
