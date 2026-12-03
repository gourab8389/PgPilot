import {
  AGENT_BACKEND_HOST_PATTERN,
  AGENT_SCRAM_VERIFIER_PATTERN,
  type PoolerRoute,
} from '@pg-pilot/types';
import { poolerRoutesHash } from '@pg-pilot/types/agent-signing';
import { z } from 'zod';
import { isSafeIdentifier } from '../instances/tenant';

export type PoolMode = 'transaction' | 'session';

/** PgBouncer listens on this port inside its container; the host port is mapped by Docker. */
export const POOLER_CONTAINER_PORT = 6432;
export const POOLER_CONFIG_DIR = '/etc/pgbouncer';

const identifier = z.string().refine(isSafeIdentifier, 'Invalid identifier');

export const poolerRoutesSchema = z
  .object({
    routes: z
      .array(
        z
          .object({
            databaseName: identifier,
            roleName: identifier,
            scramVerifier: z
              .string()
              .regex(AGENT_SCRAM_VERIFIER_PATTERN, 'Expected a SCRAM verifier'),
            backendHost: z.string().regex(AGENT_BACKEND_HOST_PATTERN, 'Invalid backend host'),
            backendPort: z.number().int().min(1).max(65535),
            maxConnections: z.number().int().min(1).max(1000),
          })
          .strict(),
      )
      .max(5000)
      .refine(
        (routes) => new Set(routes.map((r) => r.databaseName)).size === routes.length,
        'Duplicate databaseName',
      )
      .refine(
        (routes) => new Set(routes.map((r) => r.roleName)).size === routes.length,
        'Duplicate roleName',
      ),
  })
  .strict();

/**
 * How a project's connection limit is split: transaction pooling gets most server
 * connections, session mode some, and a few stay free for maintenance and the agent.
 */
export function poolLimits(maxConnections: number, mode: PoolMode) {
  const reserved = Math.min(2, Math.max(0, maxConnections - 2));
  const usable = maxConnections - reserved;
  const tx = Math.max(1, Math.floor(usable * 0.6));
  const session = Math.max(1, usable - tx);
  const max = mode === 'transaction' ? tx : session;
  return { maxDbConnections: max, poolSize: Math.min(max, 10) };
}

const sorted = (routes: PoolerRoute[]) =>
  [...routes].sort((a, b) => a.databaseName.localeCompare(b.databaseName));

/** Stable hash of the desired routes (order-independent). */
export const routesHash = poolerRoutesHash;

/** userlist.txt: role names with SCRAM verifiers only (never plaintext passwords). */
export function renderUserlist(routes: PoolerRoute[]): string {
  return sorted(routes)
    .map((route) => `"${route.roleName}" "${route.scramVerifier}"`)
    .join('\n')
    .concat('\n');
}

export function renderIni(routes: PoolerRoute[], mode: PoolMode): string {
  const databases = sorted(routes).map((route) => {
    const { maxDbConnections, poolSize } = poolLimits(route.maxConnections, mode);
    return (
      `${route.databaseName} = host=${route.backendHost} port=${route.backendPort} ` +
      `dbname=${route.databaseName} pool_size=${poolSize} max_db_connections=${maxDbConnections}`
    );
  });
  const settings: [string, string | number][] = [
    ['listen_addr', '0.0.0.0'],
    ['listen_port', POOLER_CONTAINER_PORT],
    // No unix socket and no admin users: the admin console is not reachable at all.
    ['unix_socket_dir', ''],
    ['admin_users', ''],
    ['stats_users', ''],
    ['auth_type', 'scram-sha-256'],
    ['auth_file', `${POOLER_CONFIG_DIR}/userlist.txt`],
    ['pool_mode', mode],
    ['max_client_conn', 5000],
    ['default_pool_size', 5],
    ['max_prepared_statements', mode === 'transaction' ? 200 : 0],
    ['client_tls_sslmode', 'require'],
    ['client_tls_cert_file', `${POOLER_CONFIG_DIR}/tls.crt`],
    ['client_tls_key_file', `${POOLER_CONFIG_DIR}/tls.key`],
    ['server_tls_sslmode', 'disable'],
    ['query_wait_timeout', 30],
    // After a password rotation the first server logins fail until the new userlist loads;
    // do not cache that failure for the default 15 seconds.
    ['server_login_retry', 1],
    ['idle_transaction_timeout', 60],
    ['server_idle_timeout', 300],
    ['server_lifetime', 3600],
    ['client_idle_timeout', 0],
    ['ignore_startup_parameters', 'extra_float_digits,options'],
    ['log_connections', 0],
    ['log_disconnections', 0],
  ];
  return [
    '; Managed by the PG Pilot agent. Do not edit.',
    '[databases]',
    ...databases,
    '',
    '[pgbouncer]',
    ...settings.map(([key, value]) => `${key} = ${value}`),
    '',
  ].join('\n');
}
