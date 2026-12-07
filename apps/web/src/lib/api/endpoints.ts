import type {
  TransferCatalogResponse,
  TransferDryRun,
  TransferMode,
  TransferOptions,
  TransferReport,
  TransferSelection,
  TransferStatus,
  TransferTableProgress,
} from '@pg-pilot/types';
import type { ProjectUsage } from '@pg-pilot/types';
import type {
  AuditAction,
  OrgRole,
  Permission,
  PostgresVersion,
  ProjectEnvironment,
  ProjectRegion,
  ProjectStatus,
  ProjectTier,
  ProjectResources,
  BackupFormat,
  BackupSchedulePreset,
  BackupTrigger,
  BackupType,
  ExportKind,
  JobStatus,
  ConnectionInfoStrings,
  QueryRunResponse,
  SchemaCatalog,
  TableDataResult,
  TableInfo,
  StorageKeyPermission,
  StorageKeyScope,
} from '@pg-pilot/types';
import { apiRequest, type ApiRequestOptions } from './client';

export type OrgType = 'PERSONAL' | 'TEAM';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
}

export interface MembershipOrganization {
  id: string;
  name: string;
  slug: string;
  type: OrgType;
}

export interface Membership {
  organization: MembershipOrganization;
  role: OrgRole;
}

export interface Me extends AuthUser {
  memberships: Membership[];
}

export interface OrgSummary extends MembershipOrganization {
  role: OrgRole;
  createdAt: string;
}

export interface OrgDetail extends OrgSummary {
  permissions: Permission[];
  memberCount: number;
}

export interface InvitationPreview {
  organizationName: string;
  role: OrgRole;
  inviterName: string;
}

export interface AcceptedInvitation {
  organization: MembershipOrganization;
  role: OrgRole;
}

export interface MessageResponse {
  message: string;
}

const post = <T>(path: string, body?: unknown, options?: ApiRequestOptions) =>
  apiRequest<T>(path, { ...options, method: 'POST', body });

export const authApi = {
  me: (options?: ApiRequestOptions) => apiRequest<Me>('/v1/auth/me', options),
  login: (body: { email: string; password: string }) => post<AuthUser>('/v1/auth/login', body),
  signup: (body: { name: string; email: string; password: string }) =>
    post<AuthUser>('/v1/auth/signup', body),
  logout: () => post<void>('/v1/auth/logout'),
  logoutAll: () => post<void>('/v1/auth/logout-all'),
  resendVerification: () => post<MessageResponse>('/v1/auth/resend-verification'),
  forgotPassword: (body: { email: string }) =>
    post<MessageResponse>('/v1/auth/forgot-password', body),
  resetPassword: (body: { token: string; newPassword: string }) =>
    post<MessageResponse>('/v1/auth/reset-password', body),
  verifyEmail: (body: { token: string }) => post<MessageResponse>('/v1/auth/verify-email', body),
};

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Member {
  userId: string;
  name: string;
  email: string;
  role: OrgRole;
  joinedAt: string;
}

export interface OrgInvitation {
  id: string;
  email: string;
  role: OrgRole;
  invitedBy: { id: string; name: string };
  expiresAt: string;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  action: AuditAction;
  actor: { id: string; name: string; email: string } | null;
  targetType: string;
  targetId: string;
  metadata: Record<string, unknown>;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

const org = (ref: string) => `/v1/orgs/${encodeURIComponent(ref)}`;
const send = <T>(method: 'PATCH' | 'DELETE' | 'PUT', path: string, body?: unknown) =>
  apiRequest<T>(path, { method, body });

export const orgsApi = {
  list: () => apiRequest<OrgSummary[]>('/v1/orgs'),
  get: (orgRef: string) => apiRequest<OrgDetail>(org(orgRef)),
  create: (body: { name: string; slug?: string }) => post<OrgSummary>('/v1/orgs', body),
  update: (orgRef: string, body: { name?: string; slug?: string }) =>
    send<OrgDetail>('PATCH', org(orgRef), body),
  remove: (orgRef: string, confirmName: string) =>
    send<void>('DELETE', org(orgRef), { confirmName }),
  transferOwnership: (orgRef: string, newOwnerUserId: string) =>
    post<OrgDetail>(`${org(orgRef)}/transfer-ownership`, { newOwnerUserId }),
  leave: (orgRef: string) => post<void>(`${org(orgRef)}/leave`),
};

export const membersApi = {
  list: (orgRef: string, cursor?: string, limit = 20) =>
    apiRequest<CursorPage<Member>>(`${org(orgRef)}/members`, { query: { cursor, limit } }),
  changeRole: (orgRef: string, userId: string, role: OrgRole) =>
    send<Member>('PATCH', `${org(orgRef)}/members/${userId}`, { role }),
  remove: (orgRef: string, userId: string) =>
    send<void>('DELETE', `${org(orgRef)}/members/${userId}`),
};

export const orgInvitationsApi = {
  list: (orgRef: string) => apiRequest<OrgInvitation[]>(`${org(orgRef)}/invitations`),
  create: (orgRef: string, body: { email: string; role: OrgRole }) =>
    post<OrgInvitation>(`${org(orgRef)}/invitations`, body),
  revoke: (orgRef: string, id: string) => send<void>('DELETE', `${org(orgRef)}/invitations/${id}`),
  resend: (orgRef: string, id: string) =>
    post<OrgInvitation>(`${org(orgRef)}/invitations/${id}/resend`),
};

export const auditApi = {
  list: (
    orgRef: string,
    filters: { action?: AuditAction; actorUserId?: string; cursor?: string; limit?: number },
  ) =>
    apiRequest<CursorPage<AuditLogEntry>>(`${org(orgRef)}/audit-logs`, {
      query: { limit: 25, ...filters },
    }),
};

export const invitationsApi = {
  preview: (token: string) =>
    apiRequest<InvitationPreview>('/v1/invitations/preview', { query: { token } }),
  accept: (token: string) => post<AcceptedInvitation>('/v1/invitations/accept', { token }),
};

export interface Project {
  extraQuotaGb?: number;
  quotaReadOnly?: boolean;
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  /** Public identifier used in credential endpoints and API URLs. */
  ref: string;
  region: ProjectRegion;
  environment: ProjectEnvironment;
  postgresVersion: string;
  tier: ProjectTier;
  status: ProjectStatus;
  statusMessage: string | null;
  /** Limits only; connection details are never part of a project response. */
  resources: ProjectResources;
  createdBy: { id: string; name: string };
  createdAt: string;
  updatedAt: string;
}

export interface ProjectPage extends CursorPage<Project> {
  total: number;
}

export interface ProjectFilters {
  status?: ProjectStatus;
  search?: string;
}

export interface CreateProjectInput {
  name: string;
  environment: ProjectEnvironment;
  tier: ProjectTier;
  postgresVersion: PostgresVersion;
}

const projects = (orgRef: string) => `${org(orgRef)}/projects`;
const project = (orgRef: string, projectRef: string) =>
  `${projects(orgRef)}/${encodeURIComponent(projectRef)}`;

export const projectsApi = {
  usage: (orgRef: string, projectRef: string) =>
    apiRequest<ProjectUsage>(`${project(orgRef, projectRef)}/usage`),
  quota: (orgRef: string, projectRef: string, extraQuotaGb: number) =>
    send<ProjectUsage>('PUT', `${project(orgRef, projectRef)}/quota`, { extraQuotaGb }),
  list: (orgRef: string, filters: ProjectFilters & { cursor?: string; limit?: number } = {}) =>
    apiRequest<ProjectPage>(projects(orgRef), { query: { limit: 24, ...filters } }),
  get: (orgRef: string, projectRef: string) => apiRequest<Project>(project(orgRef, projectRef)),
  create: (orgRef: string, body: CreateProjectInput) => post<Project>(projects(orgRef), body),
  rename: (orgRef: string, projectRef: string, name: string) =>
    send<Project>('PATCH', project(orgRef, projectRef), { name }),
  remove: (orgRef: string, projectRef: string, confirmName: string, keepFinalBackup?: boolean) =>
    send<void>('DELETE', project(orgRef, projectRef), {
      confirmName,
      ...(keepFinalBackup ? { keepFinalBackup: true } : {}),
    }),
  pause: (orgRef: string, projectRef: string) =>
    post<Project>(`${project(orgRef, projectRef)}/pause`),
  resume: (orgRef: string, projectRef: string) =>
    post<Project>(`${project(orgRef, projectRef)}/resume`),
  retry: (orgRef: string, projectRef: string) =>
    post<Project>(`${project(orgRef, projectRef)}/retry`),
};

export interface ConnectionInfo {
  host: string;
  pooledPort: number;
  sessionPort: number;
  database: string;
  role: string;
  sslMode: string;
  region: string;
  passwordRevealed: boolean;
  strings: ConnectionInfoStrings;
}

export interface ApiKeys {
  projectUrl: string;
  anonKey: string;
  serviceRoleKey: string;
  serviceRoleRevealed: boolean;
}

const credentials = (orgRef: string, projectRef: string) => `${project(orgRef, projectRef)}`;

export const credentialsApi = {
  connection: (orgRef: string, projectRef: string) =>
    apiRequest<ConnectionInfo>(`${credentials(orgRef, projectRef)}/connection`),
  revealConnection: (orgRef: string, projectRef: string) =>
    post<ConnectionInfo>(`${credentials(orgRef, projectRef)}/connection/reveal`),
  rotatePassword: (orgRef: string, projectRef: string, confirmName: string) =>
    post<ConnectionInfo>(`${credentials(orgRef, projectRef)}/connection/rotate-password`, {
      confirmName,
    }),
  apiKeys: (orgRef: string, projectRef: string) =>
    apiRequest<ApiKeys>(`${credentials(orgRef, projectRef)}/api-keys`),
  revealApiKeys: (orgRef: string, projectRef: string) =>
    post<ApiKeys>(`${credentials(orgRef, projectRef)}/api-keys/reveal`),
  rotateApiKeys: (orgRef: string, projectRef: string, confirmName: string) =>
    post<ApiKeys>(`${credentials(orgRef, projectRef)}/api-keys/rotate`, { confirmName }),
};

// --- SQL query editor ------------------------------------------------------------------------

export type {
  QueryRunResponse,
  QueryExecutionResponse,
  QueryStatementResult,
  QueryColumn,
  QueryError,
  QueryNotice,
  SchemaCatalog,
  TableInfo,
  TableDataResult,
} from '@pg-pilot/types';

export interface QueryHistoryItem {
  id: string;
  sqlText: string;
  mode: 'read' | 'write';
  status: 'SUCCESS' | 'ERROR' | 'CANCELLED' | 'TIMEOUT';
  durationMs: number;
  rowCount: number | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface SavedQuery {
  id: string;
  name: string;
  sqlText: string;
  shared: boolean;
  own: boolean;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface RunQueryBody {
  sql: string;
  mode: 'read' | 'write';
  queryId: string;
  maxRows: number;
  confirmed?: boolean;
}

export interface TableDataParams {
  limit: number;
  offset: number;
  orderBy?: string;
  orderDir?: 'asc' | 'desc';
}

const segment = encodeURIComponent;

export const queryApi = {
  run: (orgRef: string, projectRef: string, body: RunQueryBody, signal?: AbortSignal) =>
    post<QueryRunResponse>(`${project(orgRef, projectRef)}/query`, body, { signal }),
  cancel: (orgRef: string, projectRef: string, queryId: string) =>
    post<{ cancelled: boolean }>(`${project(orgRef, projectRef)}/query/${segment(queryId)}/cancel`),
  schema: (orgRef: string, projectRef: string, showSystem: boolean) =>
    apiRequest<SchemaCatalog>(`${project(orgRef, projectRef)}/schema`, {
      query: { showSystem: showSystem ? 'true' : undefined },
    }),
  table: (orgRef: string, projectRef: string, schema: string, table: string) =>
    apiRequest<TableInfo>(
      `${project(orgRef, projectRef)}/schema/tables/${segment(schema)}/${segment(table)}`,
    ),
  tableData: (
    orgRef: string,
    projectRef: string,
    schema: string,
    table: string,
    params: TableDataParams,
  ) =>
    apiRequest<TableDataResult>(
      `${project(orgRef, projectRef)}/schema/tables/${segment(schema)}/${segment(table)}/data`,
      { query: { ...params } },
    ),
  history: (orgRef: string, projectRef: string, cursor?: string) =>
    apiRequest<CursorPage<QueryHistoryItem>>(`${project(orgRef, projectRef)}/query-history`, {
      query: { cursor, limit: 50 },
    }),
  deleteHistory: (orgRef: string, projectRef: string, id: string) =>
    send<void>('DELETE', `${project(orgRef, projectRef)}/query-history/${segment(id)}`),
  clearHistory: (orgRef: string, projectRef: string) =>
    send<void>('DELETE', `${project(orgRef, projectRef)}/query-history`),
  savedQueries: (orgRef: string, projectRef: string) =>
    apiRequest<SavedQuery[]>(`${project(orgRef, projectRef)}/saved-queries`),
  createSaved: (
    orgRef: string,
    projectRef: string,
    body: { name: string; sqlText: string; shared?: boolean },
  ) => post<SavedQuery>(`${project(orgRef, projectRef)}/saved-queries`, body),
  updateSaved: (
    orgRef: string,
    projectRef: string,
    id: string,
    body: { name?: string; sqlText?: string; shared?: boolean },
  ) =>
    send<SavedQuery>('PATCH', `${project(orgRef, projectRef)}/saved-queries/${segment(id)}`, body),
  deleteSaved: (orgRef: string, projectRef: string, id: string) =>
    send<void>('DELETE', `${project(orgRef, projectRef)}/saved-queries/${segment(id)}`),
};

// --- Backups, exports and restore ------------------------------------------------------------

export interface Backup {
  id: string;
  type: BackupType;
  trigger: BackupTrigger;
  format: BackupFormat;
  status: JobStatus;
  progress: string | null;
  sizeBytes: number | null;
  postgresVersion: string;
  errorMessage: string | null;
  createdByName: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  expiresAt: string | null;
}

export interface DataExport {
  id: string;
  kind: ExportKind;
  tables: string[];
  status: JobStatus;
  progress: string | null;
  sizeBytes: number | null;
  errorMessage: string | null;
  expiresAt: string;
  createdAt: string;
  finishedAt: string | null;
}

export interface BackupSchedule {
  enabled: boolean;
  preset: BackupSchedulePreset;
  hourUtc: number;
  retentionDays: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
}

export interface RestoreJob {
  id: string;
  status: JobStatus;
  progress: string | null;
  errorMessage: string | null;
  targetProjectSlug: string | null;
  targetProjectName: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface DownloadLink {
  /** A path on the API; prefix the API address. */
  url: string;
  expiresAt: string;
}

export interface DeletedProject {
  projectId: string;
  name: string;
  ref: string;
  tier: ProjectTier;
  environment: ProjectEnvironment;
  postgresVersion: string;
  deletedAt: string;
  backupId: string;
  sizeBytes: number | null;
  expiresAt: string;
  daysRemaining: number;
}

/** Deleted projects whose final backup is still retained. */
export const deletedProjectsApi = {
  list: (orgRef: string) => apiRequest<DeletedProject[]>(`${org(orgRef)}/deleted-projects`),
  restore: (
    orgRef: string,
    projectId: string,
    body: { newProjectName: string; tier?: ProjectTier; environment?: ProjectEnvironment },
  ) => post<RestoreJob>(`${org(orgRef)}/deleted-projects/${segment(projectId)}/restore`, body),
  restoreJob: (orgRef: string, projectId: string, id: string) =>
    apiRequest<RestoreJob>(
      `${org(orgRef)}/deleted-projects/${segment(projectId)}/restores/${segment(id)}`,
    ),
};

export const backupsApi = {
  list: (orgRef: string, projectRef: string) =>
    apiRequest<Backup[]>(`${project(orgRef, projectRef)}/backups`),
  create: (orgRef: string, projectRef: string, body: { type: BackupType; format: BackupFormat }) =>
    post<Backup>(`${project(orgRef, projectRef)}/backups`, body),
  remove: (orgRef: string, projectRef: string, id: string) =>
    send<void>('DELETE', `${project(orgRef, projectRef)}/backups/${segment(id)}`),
  downloadLink: (orgRef: string, projectRef: string, id: string) =>
    post<DownloadLink>(`${project(orgRef, projectRef)}/backups/${segment(id)}/download-link`),
  restore: (
    orgRef: string,
    projectRef: string,
    id: string,
    body: { newProjectName: string; tier?: ProjectTier; environment?: ProjectEnvironment },
  ) => post<RestoreJob>(`${project(orgRef, projectRef)}/backups/${segment(id)}/restore`, body),
  restoreJob: (orgRef: string, projectRef: string, id: string) =>
    apiRequest<RestoreJob>(`${project(orgRef, projectRef)}/restores/${segment(id)}`),
  exports: (orgRef: string, projectRef: string) =>
    apiRequest<DataExport[]>(`${project(orgRef, projectRef)}/exports`),
  createExport: (
    orgRef: string,
    projectRef: string,
    body: { kind: ExportKind; tables?: string[] },
  ) => post<DataExport>(`${project(orgRef, projectRef)}/exports`, body),
  exportDownloadLink: (orgRef: string, projectRef: string, id: string) =>
    post<DownloadLink>(`${project(orgRef, projectRef)}/exports/${segment(id)}/download-link`),
  schedule: (orgRef: string, projectRef: string) =>
    apiRequest<BackupSchedule>(`${project(orgRef, projectRef)}/backup-schedule`),
  saveSchedule: (
    orgRef: string,
    projectRef: string,
    body: Pick<BackupSchedule, 'enabled' | 'preset' | 'hourUtc' | 'retentionDays'>,
  ) => apiPut<BackupSchedule>(`${project(orgRef, projectRef)}/backup-schedule`, body),
};

const apiPut = <T>(path: string, body: unknown) => apiRequest<T>(path, { method: 'PUT', body });

// --- Object storage ---------------------------------------------------------------------------

export interface Bucket {
  id: string;
  name: string;
  /** The bucket name S3 clients use with a storage key. */
  s3Name: string;
  public: boolean;
  sizeLimitBytes: number | null;
  allowedMimeTypes: string[];
  maxFileSizeBytes: number | null;
  status: 'ACTIVE' | 'DELETING' | 'DELETED';
  bytesUsed: number;
  objectCount: number;
  publicUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StorageFile {
  key: string;
  name: string;
  size: number;
  lastModified: string;
}

export interface StorageListing {
  folders: string[];
  files: StorageFile[];
  nextCursor: string | null;
}

export interface SignedUpload {
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
  key: string;
  expiresInSeconds: number;
}

export interface MultipartStarted {
  uploadId: string;
  key: string;
  partSizeBytes: number;
  partCount: number;
  expiresInSeconds: number;
}

export interface MultipartPartUrls {
  parts: { partNumber: number; url: string; contentLength: number }[];
  expiresInSeconds: number;
}

export interface StorageKey {
  id: string;
  name: string;
  accessKeyId: string;
  scope: StorageKeyScope;
  bucketIds: string[];
  permission: StorageKeyPermission;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CreatedStorageKey extends StorageKey {
  secretAccessKey: string;
  endpoint: string;
  region: string;
}

export interface StorageUsage {
  bytesUsed: number;
  objectCount: number;
  limitBytes: number;
  bucketCount: number;
  maxBuckets: number;
  refreshedAt: string;
  buckets: {
    id: string;
    name: string;
    bytesUsed: number;
    objectCount: number;
    limitBytes: number | null;
  }[];
  endpoint: string;
  region: string;
}

export interface OrgStorageProject {
  projectId: string;
  name: string;
  slug: string;
  tier: string;
  bytesUsed: number;
  objectCount: number;
  limitBytes: number;
  bucketCount: number;
  maxBuckets: number;
}

export interface BucketInput {
  name: string;
  public?: boolean;
  sizeLimitBytes?: number | null;
  allowedMimeTypes?: string[];
  maxFileSizeBytes?: number | null;
}

const storage = (orgRef: string, projectRef: string) => `${project(orgRef, projectRef)}/storage`;
const bucketPath = (orgRef: string, projectRef: string, bucket: string) =>
  `${storage(orgRef, projectRef)}/buckets/${segment(bucket)}`;

export const storageApi = {
  usage: (orgRef: string, projectRef: string) =>
    apiRequest<StorageUsage>(`${storage(orgRef, projectRef)}/usage`),
  overview: (orgRef: string) => apiRequest<OrgStorageProject[]>(`${org(orgRef)}/storage/overview`),
  buckets: (orgRef: string, projectRef: string) =>
    apiRequest<Bucket[]>(`${storage(orgRef, projectRef)}/buckets`),
  bucket: (orgRef: string, projectRef: string, bucket: string) =>
    apiRequest<Bucket>(bucketPath(orgRef, projectRef, bucket)),
  createBucket: (orgRef: string, projectRef: string, body: BucketInput) =>
    post<Bucket>(`${storage(orgRef, projectRef)}/buckets`, body),
  updateBucket: (
    orgRef: string,
    projectRef: string,
    bucket: string,
    body: Partial<Omit<BucketInput, 'name'>>,
  ) => send<Bucket>('PATCH', bucketPath(orgRef, projectRef, bucket), body),
  deleteBucket: (
    orgRef: string,
    projectRef: string,
    bucket: string,
    body: { confirmName: string; force?: boolean },
  ) => send<{ status: 'DELETING' }>('DELETE', bucketPath(orgRef, projectRef, bucket), body),
  list: (
    orgRef: string,
    projectRef: string,
    bucket: string,
    query: { prefix?: string; cursor?: string; limit?: number },
  ) => apiRequest<StorageListing>(`${bucketPath(orgRef, projectRef, bucket)}/objects`, { query }),
  uploadUrl: (
    orgRef: string,
    projectRef: string,
    bucket: string,
    body: { path: string; size: number; contentType: string },
  ) => post<SignedUpload>(`${bucketPath(orgRef, projectRef, bucket)}/objects/upload-url`, body),
  multipartStart: (
    orgRef: string,
    projectRef: string,
    bucket: string,
    body: { path: string; size: number; contentType: string },
  ) => post<MultipartStarted>(`${bucketPath(orgRef, projectRef, bucket)}/objects/multipart`, body),
  multipartParts: (
    orgRef: string,
    projectRef: string,
    bucket: string,
    body: { path: string; uploadId: string; size: number; partNumbers: number[] },
  ) =>
    post<MultipartPartUrls>(
      `${bucketPath(orgRef, projectRef, bucket)}/objects/multipart/parts`,
      body,
    ),
  multipartComplete: (
    orgRef: string,
    projectRef: string,
    bucket: string,
    body: { path: string; uploadId: string; parts: { partNumber: number; etag: string }[] },
  ) =>
    post<{ key: string; size: number }>(
      `${bucketPath(orgRef, projectRef, bucket)}/objects/multipart/complete`,
      body,
    ),
  multipartAbort: (
    orgRef: string,
    projectRef: string,
    bucket: string,
    body: { path: string; uploadId: string },
  ) => post<void>(`${bucketPath(orgRef, projectRef, bucket)}/objects/multipart/abort`, body),
  downloadUrl: (
    orgRef: string,
    projectRef: string,
    bucket: string,
    body: { path: string; download?: boolean },
  ) =>
    post<{ url: string; expiresInSeconds: number; publicUrl: string | null }>(
      `${bucketPath(orgRef, projectRef, bucket)}/objects/download-url`,
      body,
    ),
  deleteObject: (orgRef: string, projectRef: string, bucket: string, path: string) =>
    send<void>('DELETE', `${bucketPath(orgRef, projectRef, bucket)}/objects?path=${segment(path)}`),
  createFolder: (orgRef: string, projectRef: string, bucket: string, path: string) =>
    post<{ path: string }>(`${bucketPath(orgRef, projectRef, bucket)}/objects/folder`, { path }),
  move: (orgRef: string, projectRef: string, bucket: string, body: { from: string; to: string }) =>
    post<{ path: string }>(`${bucketPath(orgRef, projectRef, bucket)}/objects/move`, body),
  keys: (orgRef: string, projectRef: string) =>
    apiRequest<StorageKey[]>(`${storage(orgRef, projectRef)}/keys`),
  createKey: (
    orgRef: string,
    projectRef: string,
    body: {
      name: string;
      scope: StorageKeyScope;
      bucketIds?: string[];
      permission: StorageKeyPermission;
    },
  ) => post<CreatedStorageKey>(`${storage(orgRef, projectRef)}/keys`, body),
  revokeKey: (orgRef: string, projectRef: string, id: string) =>
    send<void>('DELETE', `${storage(orgRef, projectRef)}/keys/${segment(id)}`),
};

// --- Data API and Realtime --------------------------------------------------------------------

export interface DataApiSettings {
  enabled: boolean;
  status: 'DISABLED' | 'STARTING' | 'RUNNING' | 'IDLE_STOPPED' | 'FAILED';
  statusMessage: string | null;
  exposedSchemas: string[];
  maxRows: number;
  corsOrigins: string[];
  url: string;
  devUrl: string;
  lastRequestAt: string | null;
  exampleCurl: string;
  idleMinutes: number;
}

export type GrantOp = 'select' | 'insert' | 'update' | 'delete';

export interface TableAccess {
  schema: string;
  table: string;
  rlsEnabled: boolean;
  rlsForced: boolean;
  policyCount: number;
  anon: GrantOp[];
  authenticated: GrantOp[];
  realtime: boolean;
  exposedWithoutRls: boolean;
}

export interface RealtimeSettings {
  enabled: boolean;
  status: 'DISABLED' | 'RUNNING' | 'FAILED';
  statusMessage: string | null;
  publishedTables: string[];
  maxTables: number;
  maxConnections: number;
}

export interface RealtimeUsage {
  connections: number;
  maxConnections: number;
  tables: number;
  maxTables: number;
  slotLagBytes: number;
  listening: boolean;
}

const put = <T>(path: string, body?: unknown) => apiRequest<T>(path, { method: 'PUT', body });

export const dataApiApi = {
  get: (orgRef: string, projectRef: string) =>
    apiRequest<DataApiSettings>(`${project(orgRef, projectRef)}/data-api`),
  enable: (orgRef: string, projectRef: string) =>
    put<DataApiSettings>(`${project(orgRef, projectRef)}/data-api/enable`),
  disable: (orgRef: string, projectRef: string) =>
    put<DataApiSettings>(`${project(orgRef, projectRef)}/data-api/disable`),
  update: (
    orgRef: string,
    projectRef: string,
    body: { exposedSchemas?: string[]; maxRows?: number; corsOrigins?: string[] },
  ) => send<DataApiSettings>('PATCH', `${project(orgRef, projectRef)}/data-api`, body),
  tables: (orgRef: string, projectRef: string) =>
    apiRequest<TableAccess[]>(`${project(orgRef, projectRef)}/data-api/tables`),
  setGrants: (
    orgRef: string,
    projectRef: string,
    schema: string,
    table: string,
    body: { role: 'anon' | 'authenticated'; operations: GrantOp[] },
  ) =>
    put<void>(
      `${project(orgRef, projectRef)}/data-api/tables/${segment(schema)}/${segment(table)}/grants`,
      body,
    ),
  enableRls: (orgRef: string, projectRef: string, schema: string, table: string) =>
    put<void>(
      `${project(orgRef, projectRef)}/data-api/tables/${segment(schema)}/${segment(table)}/rls`,
      {
        confirmed: true,
      },
    ),
  reload: (orgRef: string, projectRef: string) =>
    post<void>(`${project(orgRef, projectRef)}/data-api/reload`),
  realtime: (orgRef: string, projectRef: string) =>
    apiRequest<RealtimeSettings>(`${project(orgRef, projectRef)}/realtime`),
  enableRealtime: (orgRef: string, projectRef: string) =>
    put<RealtimeSettings>(`${project(orgRef, projectRef)}/realtime/enable`),
  disableRealtime: (orgRef: string, projectRef: string) =>
    put<RealtimeSettings>(`${project(orgRef, projectRef)}/realtime/disable`),
  setRealtimeTables: (orgRef: string, projectRef: string, tables: string[]) =>
    put<RealtimeSettings>(`${project(orgRef, projectRef)}/realtime/tables`, { tables }),
  realtimeUsage: (orgRef: string, projectRef: string) =>
    apiRequest<RealtimeUsage>(`${project(orgRef, projectRef)}/realtime/usage`),
};

export interface TransferInput {
  mode: TransferMode;
  target: {
    projectId?: string;
    newProject?: {
      name: string;
      tier: ProjectTier;
      environment: ProjectEnvironment;
      extraQuotaGb?: number;
    };
  };
  tables: TransferSelection[];
  options: TransferOptions;
  confirmName?: string;
  backupAcknowledged?: boolean;
}
export interface TransferJob {
  id: string;
  mode: TransferMode;
  status: TransferStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorMessage: string | null;
  cancelRequested: boolean;
  awaitingConfirmation: boolean;
  backup: { id: string; status: string; trigger: string } | null;
  targetProject: { id: string; name: string; slug: string; status: string };
  tables: TransferTableProgress[];
  report: TransferReport | null;
}
export const transferApi = {
  tables: (o: string, p: string) =>
    apiRequest<TransferCatalogResponse>(`${project(o, p)}/transfer/tables`),
  dryRun: (o: string, p: string, body: TransferInput) =>
    post<TransferDryRun>(`${project(o, p)}/transfer/dry-run`, body),
  create: (o: string, p: string, body: TransferInput) =>
    post<TransferJob>(`${project(o, p)}/transfer`, body),
  list: (o: string, p: string) => apiRequest<TransferJob[]>(`${project(o, p)}/transfer`),
  get: (o: string, p: string, id: string) =>
    apiRequest<TransferJob>(`${project(o, p)}/transfer/${segment(id)}`),
  cancel: (o: string, p: string, id: string) =>
    post<TransferJob>(`${project(o, p)}/transfer/${segment(id)}/cancel`),
  confirm: (o: string, p: string, id: string, confirmName: string, backupAcknowledged: boolean) =>
    post<TransferJob>(`${project(o, p)}/transfer/${segment(id)}/confirm-move`, {
      confirmName,
      backupAcknowledged,
    }),
  reportPath: (o: string, p: string, id: string, format: 'json' | 'csv') =>
    `${project(o, p)}/transfer/${segment(id)}/report?format=${format}`,
};
