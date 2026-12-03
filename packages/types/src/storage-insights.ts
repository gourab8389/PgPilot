export interface StorageTableSize {
  schema: string;
  table: string;
  dataBytes: number;
  indexBytes: number;
  toastBytes: number;
  totalBytes: number;
  estimatedRows: number;
  deadRows: number;
  bloatBytesEstimate: number;
  cleanupAllowed: boolean;
  unusedIndexes: { name: string; bytes: number; scans: number; since: string | null }[];
}
export interface ArchiveSuggestion {
  schema: string;
  table: string;
  column: string;
  olderThanDays: number;
  estimatedRows: number;
  estimatedBytes: number;
  share: number;
  sampledRows: number;
  method: string;
}
export interface StorageInventory {
  tables: StorageTableSize[];
  suggestions: ArchiveSuggestion[];
  warnings: string[];
  measuredAt: string;
}
export interface StorageInsights extends StorageInventory {
  databaseBytes: number;
  limitBytes: number;
  guarded: boolean;
  samples: { at: string; bytes: number }[];
  bytesPerDay: number | null;
  daysUntilLimit: number | null;
  growthMethod: string;
}
export interface OrgStorageInsights {
  totalBytes: number;
  totalLimitBytes: number;
  measuredAt: string;
  projects: {
    id: string;
    slug: string;
    name: string;
    status: string;
    bytes: number;
    limitBytes: number;
    percent: number;
    guarded: boolean;
    measuredAt: string | null;
  }[];
}
