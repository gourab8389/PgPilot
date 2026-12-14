import { formatBytes } from '@/lib/backups/format';
import { percent } from '@/lib/storage/format';

/** Used space against a limit. Warns from 80% and turns red at the limit. */
export function UsageBar({
  used,
  limit,
  label,
  className,
  format = 'bytes',
}: {
  used: number;
  limit: number | null;
  label: string;
  className?: string;
  format?: 'bytes' | 'count';
}) {
  const show = (value: number) => (format === 'count' ? String(value) : formatBytes(value));
  const share = percent(used, limit);
  const tone = share >= 100 ? 'bg-destructive' : share >= 80 ? 'bg-amber-500' : 'bg-primary';
  return (
    <div className={className}>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums">
          {show(used)} {limit !== null ? `of ${show(limit)}` : '· no limit'}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={limit === null ? undefined : share}
        aria-valuetext={
          limit === null ? `${show(used)} used` : `${share}% used (${show(used)})`
        }
        className="bg-muted h-2 w-full overflow-hidden rounded-full"
      >
        <div className={`${tone} h-full rounded-full transition-all`} style={{ width: `${share}%` }} />
      </div>
    </div>
  );
}
