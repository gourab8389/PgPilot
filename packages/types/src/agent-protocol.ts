/**
 * Wire contract between the API and the agent (apps/agent). Pure data, safe for any runtime;
 * the Node-only signing helpers live in `@pg-pilot/types/agent-signing`.
 *
 * Every request except GET /health is signed: HMAC-SHA256 with the shared secret over
 * `METHOD\nPATH\nTIMESTAMP\nSHA256(BODY)` (see agentSigningPayload), hex encoded.
 */

export const AGENT_TIMESTAMP_HEADER = 'x-spx-timestamp';
export const AGENT_SIGNATURE_HEADER = 'x-spx-signature';
/** Random per request, part of the signature: two identical calls in one second are not replays. */
export const AGENT_NONCE_HEADER = 'x-spx-nonce';
export const AGENT_NONCE_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
/** Requests whose timestamp differs from the agent clock by more than this are rejected. */
export const AGENT_MAX_CLOCK_SKEW_SECONDS = 60;

/** Database and role names: random, lowercase, safe to quote as Postgres identifiers. */
export const AGENT_IDENTIFIER_PATTERN = /^[a-z0-9_]{1,40}$/;
/** Instance ids are ProjectInstance ids (lowercase UUIDs). */
export const AGENT_INSTANCE_ID_PATTERN = /^[a-f0-9-]{36}$/;
/** Generated passwords are base64url, so they never need escaping. */
export const AGENT_PASSWORD_PATTERN = /^[A-Za-z0-9_-]{24,128}$/;

export const INSTANCE_KINDS = ['SHARED_DATABASE', 'DEDICATED_CONTAINER'] as const;
export type InstanceKind = (typeof INSTANCE_KINDS)[number];

export const AGENT_INSTANCE_STATUSES = ['RUNNING', 'STOPPED', 'MISSING', 'UNHEALTHY'] as const;
export type AgentInstanceStatus = (typeof AGENT_INSTANCE_STATUSES)[number];

/** Body of PUT /v1/instances/:id (create or ensure). */
export interface AgentInstanceSpec {
  kind: InstanceKind;
  postgresVersion: string;
  databaseName: string;
  roleName: string;
  password: string;
  cpuLimit: number;
  memoryLimitMb: number;
  maxConnections: number;
}

export interface AgentInstance {
  status: AgentInstanceStatus;
  kind?: InstanceKind;
  host?: string;
  port?: number;
  containerName?: string;
  volumeName?: string | null;
  /** Safe, human-readable detail for UNHEALTHY. */
  detail?: string;
}

export interface AgentCapacity {
  dockerReachable: boolean;
  containersRunning: number;
  portsFree: number;
}

export interface AgentErrorBody {
  error: string;
  message: string;
}

export function agentSigningPayload(
  method: string,
  path: string,
  timestamp: string,
  bodySha256Hex: string,
  nonce?: string,
): string {
  const base = `${method.toUpperCase()}\n${path}\n${timestamp}\n${bodySha256Hex}`;
  return nonce ? `${base}\n${nonce}` : base;
}

/** SCRAM-SHA-256 verifier as stored by Postgres. Never a plaintext password. */
export const AGENT_SCRAM_VERIFIER_PATTERN =
  /^SCRAM-SHA-256\$\d{4,6}:[A-Za-z0-9+/=]{16,64}\$[A-Za-z0-9+/=]{44}:[A-Za-z0-9+/=]{44}$/;
/** Backend hosts are PG Pilot container names on the data network. */
export const AGENT_BACKEND_HOST_PATTERN = /^spernix-[a-z0-9-]{1,80}$/;

/** One pooler route: a project's database, reachable through both PgBouncer instances. */
export interface PoolerRoute {
  databaseName: string;
  roleName: string;
  scramVerifier: string;
  backendHost: string;
  backendPort: number;
  maxConnections: number;
}

export interface PoolerState {
  routesHash: string | null;
  routeCount: number;
  containers: { name: string; mode: 'transaction' | 'session'; status: string }[];
}
