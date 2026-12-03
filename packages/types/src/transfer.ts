export const TRANSFER = {
  batchRows: 1000,
  maxBatchRows: 10000,
  maxTables: 200,
  maxDurationMs: 3600000,
  bytesPerSecond: 16 * 1024 * 1024,
  maxBytesPerSecond: 128 * 1024 * 1024,
  pollMs: 2000,
} as const;
export const TRANSFER_STATUSES = [
  'PENDING',
  'PREPARING',
  'COPYING',
  'VERIFYING',
  'DELETING_SOURCE',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];
export const TRANSFER_MODES = ['COPY', 'MOVE'] as const;
export type TransferMode = (typeof TRANSFER_MODES)[number];
export const TRANSFER_TABLE_MODES = ['ALL', 'RANGE', 'FOLLOW', 'SKIP'] as const;
export type TransferTableMode = (typeof TRANSFER_TABLE_MODES)[number];
export interface TransferSelection {
  schema: string;
  table: string;
  mode: TransferTableMode;
  dateColumn?: string;
  from?: string;
  to?: string;
}
export interface TransferOptions {
  conflict: 'FAIL' | 'SKIP' | 'UPSERT';
  foreignKeys: 'AUTO' | 'REQUIRE_EXISTING';
  batchRows: number;
  bytesPerSecond: number;
}
export interface TransferColumn {
  name: string;
  type: string;
  generated: boolean;
  identity: boolean;
  date: boolean;
  expression: string | null;
}
export interface TransferForeignKey {
  columns: string[];
  parentSchema: string;
  parentTable: string;
  parentColumns: string[];
  deferrable: boolean;
}
export interface TransferCatalogTable {
  schema: string;
  table: string;
  estimatedRows: number;
  totalBytes: number;
  columns: TransferColumn[];
  primaryKey: string[];
  foreignKeys: TransferForeignKey[];
  warnings: string[];
  unsupported?: boolean;
}
export interface TransferTableProgress {
  schema: string;
  table: string;
  mode: TransferTableMode;
  dateColumn?: string;
  from?: string;
  to?: string;
  rowsPlanned: number;
  rowsCopied: number;
  rowsVerified: number;
  rowsDeleted: number;
  rowsSkipped: number;
  bytes: number;
  status: string;
  sourceKeyChecksum: string | null;
  targetKeyChecksum: string | null;
  sourceChecksum: string | null;
  targetChecksum: string | null;
  checkpoint: number;
}
export interface TransferReport {
  id: string;
  mode: TransferMode;
  status: TransferStatus;
  tables: TransferTableProgress[];
  warnings: string[];
  startedAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
  awaitingConfirmation: boolean;
  sourceBackupId?: string;
  bytes: number;
  elapsedMs: number;
  timings?: Record<string, number>;
}
export interface AgentTransferRequest {
  sourceInstanceId: string;
  targetInstanceId: string;
  mode: TransferMode;
  tables: TransferSelection[];
  options: TransferOptions;
  targetLimitBytes: number;
  cloneSchema: boolean;
  /** Scheduler bounds, including foreign-key expansion and resumed work. */
  maxRows?: number;
  maxDurationMs?: number;
}
export interface TransferDryRun {
  tables: TransferTableProgress[];
  warnings: string[];
  dependencyOrder: string[];
  estimatedBytes: number;
  estimatedSeconds: number;
  targetBytes: number;
  targetLimitBytes: number;
  quotaFits: boolean;
}

export interface TransferCatalogResponse {
  tables: TransferCatalogTable[];
  defaults: { batchRows: number; bytesPerSecond: number; maxDurationMs: number };
}
