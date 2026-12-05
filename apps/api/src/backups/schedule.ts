import type { BackupSchedulePreset } from '@pg-pilot/types';

/**
 * The next time a schedule fires after `from`: every day at `hourUtc`:00 UTC, or weekly on
 * Sunday at that hour.
 */
export function computeNextRun(preset: BackupSchedulePreset, hourUtc: number, from: Date): Date {
  const next = new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), hourUtc, 0, 0, 0),
  );
  if (preset === 'WEEKLY') {
    const daysUntilSunday = (7 - next.getUTCDay()) % 7;
    next.setUTCDate(next.getUTCDate() + daysUntilSunday);
  }
  while (next.getTime() <= from.getTime()) {
    next.setUTCDate(next.getUTCDate() + (preset === 'WEEKLY' ? 7 : 1));
  }
  return next;
}
