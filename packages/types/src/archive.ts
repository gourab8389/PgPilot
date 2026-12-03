import type { TransferOptions, TransferSelection, TransferMode } from './transfer.js';
export const ARCHIVE = {
  maxRulesPerProject: 10,
  maxConcurrentPerNode: 2,
  pauseAfterFailures: 3,
  pollMs: 10000,
  runTimeoutMs: 3600000,
  maxRowsPerRun: 1000000,
  previewSeconds: 900,
} as const;
export type ArchiveSchedulePreset = 'DAILY' | 'WEEKLY' | 'MONTHLY';
export interface ArchiveRule {
  id: string;
  projectId: string;
  name: string;
  selections: TransferSelection[];
  olderThanDays: number;
  newerThanDays: number | null;
  schedulePreset: ArchiveSchedulePreset;
  hourUtc: number;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  mode: TransferMode;
  targetProjectId: string;
  options: TransferOptions & {
    autoRaiseTarget?: boolean;
    maxExtraQuotaGb?: number;
    cloneSchema?: boolean;
  };
  maxRowsPerRun: number;
  enabled: boolean;
  consecutiveFailures: number;
  lastRunAt: string | null;
  nextRunAt: string;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  moveAuthorizedAt: string | null;
  targetProject: { id: string; name: string; slug: string; ref: string; status: string };
  lastRun: { id: string; status: string; finishedAt: string | null; createdAt: string } | null;
}
