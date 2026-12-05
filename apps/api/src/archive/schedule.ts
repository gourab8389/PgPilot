import { createHash } from 'node:crypto';
import type { ArchiveSchedulePreset, TransferSelection } from '@pg-pilot/types';
export interface Schedule {
  schedulePreset: ArchiveSchedulePreset;
  hourUtc: number;
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
}
export function nextArchiveSlot(rule: Schedule, after: Date): Date {
  const next = new Date(
    Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate(), rule.hourUtc),
  );
  if (rule.schedulePreset === 'DAILY') {
    if (next <= after) next.setUTCDate(next.getUTCDate() + 1);
  } else if (rule.schedulePreset === 'WEEKLY') {
    next.setUTCDate(next.getUTCDate() + ((rule.dayOfWeek! - next.getUTCDay() + 7) % 7));
    if (next <= after) next.setUTCDate(next.getUTCDate() + 7);
  } else {
    next.setUTCDate(rule.dayOfMonth!);
    if (next <= after) next.setUTCMonth(next.getUTCMonth() + 1);
  }
  return next;
}
export function archiveRunId(ruleId: string, slot: Date): string {
  const hash = createHash('sha1')
    .update(Buffer.from('954af480cf354c96a4533b22190a1653', 'hex'))
    .update(ruleId + ':' + slot.toISOString())
    .digest()
    .subarray(0, 16);
  hash[6] = (hash[6]! & 15) | 80;
  hash[8] = (hash[8]! & 63) | 128;
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export function ageSelections(
  selections: TransferSelection[],
  older: number,
  newer: number | null | undefined,
  cutoff: Date,
): TransferSelection[] {
  const to = new Date(cutoff.getTime() - older * 86400000).toISOString(),
    from =
      newer === null || newer === undefined
        ? undefined
        : new Date(cutoff.getTime() - newer * 86400000).toISOString();
  return selections.map((s) =>
    s.mode === 'SKIP' || s.mode === 'FOLLOW'
      ? { schema: s.schema, table: s.table, mode: s.mode }
      : {
          schema: s.schema,
          table: s.table,
          mode: 'RANGE',
          dateColumn: s.dateColumn,
          to,
          ...(from ? { from } : {}),
        },
  );
}
