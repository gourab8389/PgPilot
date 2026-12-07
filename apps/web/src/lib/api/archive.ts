import type {
  ArchiveRule,
  TransferSelection,
  TransferOptions,
  TransferDryRun,
  ArchiveSchedulePreset,
} from '@pg-pilot/types';
import { apiRequest } from './client';
export interface ArchiveInput {
  name: string;
  selections: TransferSelection[];
  olderThanDays: number;
  newerThanDays?: number;
  schedulePreset: ArchiveSchedulePreset;
  hourUtc: number;
  dayOfWeek?: number;
  dayOfMonth?: number;
  mode: 'COPY' | 'MOVE';
  target:
    | { projectId: string }
    | {
        newProject: {
          name: string;
          tier: 'STARTER' | 'DEDICATED';
          environment: 'DEVELOPMENT' | 'PRODUCTION';
          extraQuotaGb?: number;
        };
      };
  options: TransferOptions & { autoRaiseTarget: boolean; maxExtraQuotaGb: number };
  maxRowsPerRun: number;
  enabled: boolean;
  previewToken?: string;
  confirmName?: string;
  backupAcknowledged?: boolean;
}
export type ArchivePreview = TransferDryRun & {
  previewToken: string;
  cutoff: string;
  rows: number;
};
export interface ArchiveRun {
  id: string;
  trigger: string;
  mode: string;
  status: string;
  slotAt: string | null;
  createdAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
  sourceBackupId: string | null;
}
const base = (org: string, project: string) =>
  `/v1/orgs/${encodeURIComponent(org)}/projects/${encodeURIComponent(project)}/archive-rules`;
export const archiveApi = {
  list: (o: string, p: string) => apiRequest<ArchiveRule[]>(base(o, p)),
  preview: (o: string, p: string, input: ArchiveInput) =>
    apiRequest<ArchivePreview>(base(o, p) + '/preview', { method: 'POST', body: input }),
  save: (o: string, p: string, input: ArchiveInput, id?: string) =>
    apiRequest<ArchiveRule>(base(o, p) + (id ? '/' + id : ''), {
      method: id ? 'PATCH' : 'POST',
      body: input,
    }),
  remove: (o: string, p: string, id: string) =>
    apiRequest<void>(base(o, p) + '/' + id, { method: 'DELETE' }),
  action: (o: string, p: string, id: string, action: 'pause' | 'resume' | 'run-now' | 'dry-run') =>
    apiRequest<{ id: string } | ArchivePreview>(base(o, p) + '/' + id + '/' + action, {
      method: 'POST',
    }),
  runs: (o: string, p: string, id: string) =>
    apiRequest<ArchiveRun[]>(base(o, p) + '/' + id + '/runs'),
};
