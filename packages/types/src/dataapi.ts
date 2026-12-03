/** Data API (PostgREST) and Realtime: shared by the agent, gateway, API and web app. */
import type { ProjectTier } from './projects.js';

export const DATA_API_STATUSES = ['DISABLED', 'STARTING', 'RUNNING', 'IDLE_STOPPED', 'FAILED'] as const;
export type DataApiStatus = (typeof DATA_API_STATUSES)[number];

export const REALTIME_STATUSES = ['DISABLED', 'RUNNING', 'FAILED'] as const;
export type RealtimeStatus = (typeof REALTIME_STATUSES)[number];

export const DATA_API_LIMITS = {
  maxRows: { default: 1000, min: 1, max: 10_000 },
  maxExposedSchemas: 10,
  maxCorsOrigins: 20,
  /** Stopped after this many minutes without a request; started again by the next one. */
  idleMinutes: 15,
  /** Request body and response caps at the gateway. */
  maxBodyBytes: 2 * 1024 * 1024,
  maxResponseBytes: 20 * 1024 * 1024,
  requestTimeoutMs: 30_000,
  /** Requests per minute per project, and per key. */
  rateLimit: { perProject: 6000, perKey: 3000 },
  internalJwtSeconds: 60,
} as const;

export const REALTIME_LIMITS: Readonly<
  Record<ProjectTier, { tables: number; connections: number }>
> = {
  STARTER: { tables: 5, connections: 20 },
  DEDICATED: { tables: 50, connections: 200 },
};

export const REALTIME_MAX_PAYLOAD_BYTES = 256 * 1024;
export const REALTIME_EVENTS = ['INSERT', 'UPDATE', 'DELETE'] as const;
export type RealtimeEvent = (typeof REALTIME_EVENTS)[number];

/** `schema.table`, both parts plain lowercase identifiers. */
export const TABLE_REF_PATTERN = /^[a-z_][a-z0-9_]{0,62}\.[a-z_][a-z0-9_]{0,62}$/;
export const SCHEMA_NAME_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

export const GRANT_OPERATIONS = ['select', 'insert', 'update', 'delete'] as const;
export type GrantOperation = (typeof GRANT_OPERATIONS)[number];
export const GRANT_ROLES = ['anon', 'authenticated'] as const;
export type GrantRole = (typeof GRANT_ROLES)[number];

/** Public role names. The namespaced database roles are never exposed to clients. */
export type GatewayRole = 'anon' | 'authenticated' | 'service_role';

// --- Agent protocol ------------------------------------------------------------------------------

export interface AgentDataApiSpec {
  exposedSchemas: string[];
  maxRows: number;
  /** Sizes the container (CPU, connection pool). Defaults to STARTER. */
  tier?: 'STARTER' | 'DEDICATED';
  /** HS256 secret shared by the gateway and this project's PostgREST. Never logged. */
  internalSecret: string;
}

export interface AgentDataApiStatus {
  status: DataApiStatus;
  /** Loopback port of the PostgREST container, when it runs. */
  port: number | null;
  statusMessage: string | null;
}

export interface AgentTableGrants {
  schema: string;
  table: string;
  rlsEnabled: boolean;
  rlsForced: boolean;
  policyCount: number;
  anon: GrantOperation[];
  authenticated: GrantOperation[];
  realtime: boolean;
}

export interface AgentRealtimeChange {
  op: RealtimeEvent;
  schema: string;
  table: string;
  /** Primary key as JSON (column -> value). */
  pk: Record<string, unknown>;
  /** Commit-ordered sequence per instance stream. */
  seq: number;
}
