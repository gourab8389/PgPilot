/** Applied to every tenant role, and as server defaults in dedicated containers. */
export const STATEMENT_TIMEOUT = '60s';
export const IDLE_IN_TRANSACTION_SESSION_TIMEOUT = '300s';
/** Server connections kept beyond the tenant's limit, for the agent's admin and superusers. */
export const RESERVED_CONNECTIONS = 5;

export interface TuningInput {
  memoryLimitMb: number;
  /** Connections the tenant may open. */
  maxConnections: number;
}

/**
 * `postgres -c` arguments sized to the container's memory limit: shared_buffers about 25%,
 * effective_cache_size about 75%, and work_mem from what is left per possible connection.
 */
export function postgresServerArgs({ memoryLimitMb, maxConnections }: TuningInput): string[] {
  const sharedBuffersMb = Math.max(32, Math.floor(memoryLimitMb * 0.25));
  const effectiveCacheMb = Math.max(64, Math.floor(memoryLimitMb * 0.75));
  const serverConnections = maxConnections + RESERVED_CONNECTIONS;
  const workMemKb = Math.min(
    64 * 1024,
    Math.max(
      1024,
      Math.floor(((memoryLimitMb - sharedBuffersMb) * 1024) / (serverConnections * 3)),
    ),
  );

  const settings: Record<string, string> = {
    shared_buffers: `${sharedBuffersMb}MB`,
    effective_cache_size: `${effectiveCacheMb}MB`,
    max_connections: String(serverConnections),
    work_mem: `${workMemKb}kB`,
    statement_timeout: STATEMENT_TIMEOUT,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_SESSION_TIMEOUT,
    password_encryption: 'scram-sha-256',
  };
  return Object.entries(settings).flatMap(([name, value]) => ['-c', `${name}=${value}`]);
}
