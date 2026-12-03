/** Backups, data exports and restore: shared by the agent, the API and the web app. */

export const BACKUP_TYPES = ['FULL', 'SCHEMA_ONLY'] as const;
export type BackupType = (typeof BACKUP_TYPES)[number];

export const BACKUP_FORMATS = ['CUSTOM', 'SQL'] as const;
export type BackupFormat = (typeof BACKUP_FORMATS)[number];

export const BACKUP_TRIGGERS = [
  'MANUAL',
  'SCHEDULED',
  'PRE_RESTORE',
  'PRE_DELETE',
  'PRE_TRANSFER',
] as const;
export type BackupTrigger = (typeof BACKUP_TRIGGERS)[number];

export const JOB_STATUSES = ['PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'DELETED'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const EXPORT_KINDS = ['CSV_ZIP', 'JSON_LINES_ZIP'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export const BACKUP_SCHEDULE_PRESETS = ['DAILY', 'WEEKLY'] as const;
export type BackupSchedulePreset = (typeof BACKUP_SCHEDULE_PRESETS)[number];

export const BACKUP_LIMITS = {
  /** Stored backups per project; more is a 409 until some are deleted. */
  maxPerProject: 20,
  exportTtlHours: 24,
  retentionDays: { default: 7, min: 1, max: 35 },
  /** Retention of the automatic final backup kept when a project is deleted. */
  finalBackupDays: 7,
  downloadLinkSeconds: 300,
  /** Unfinished exports and backups older than this are failed by the cleanup job. */
  stuckAfterMinutes: 180,
} as const;

export const BACKUP_FORMAT_LABELS: Record<BackupFormat, string> = {
  CUSTOM: 'Custom (.dump), recommended',
  SQL: 'Plain SQL (.sql)',
};

export const BACKUP_FILE_EXTENSIONS: Record<BackupFormat, string> = {
  CUSTOM: 'dump',
  SQL: 'sql',
};

/** Object keys the agent accepts: backups/<ref>/<id> or exports/<ref>/<id>. */
export const OBJECT_KEY_PATTERN = /^(backups|exports)\/[a-z0-9]{20}\/[0-9a-f-]{36}$/;

// --- Agent protocol ------------------------------------------------------------------------

export interface AgentBackupRequest {
  backupId: string;
  type: BackupType;
  format: BackupFormat;
  uploadTarget: { key: string };
}

export interface AgentRestoreRequest {
  backupId: string;
  format: BackupFormat;
  /** The encrypted object and the SHA-256 recorded when it was written. */
  downloadFrom: { key: string; checksumSha256: string };
  /** The NEW instance to load the data into. Must equal the instance in the path. */
  targetInstance: string;
}

export interface AgentExportRequest {
  exportId: string;
  kind: ExportKind;
  /** "schema.table" names; empty means every table. */
  tables: string[];
  uploadTarget: { key: string };
}

export interface AgentOperation {
  id: string;
  kind: 'backup' | 'restore' | 'export';
  status: 'running' | 'completed' | 'failed';
  progress: string;
  sizeBytes?: number;
  checksumSha256?: string;
  encryptionKeyId?: string;
  error?: string;
  /** "integrity" when a checksum or decryption check failed. */
  errorCode?: string;
}
