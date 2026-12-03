import { z } from 'zod';
import { TRANSFER } from '@pg-pilot/types';

const port = z.coerce.number().int().min(1).max(65535);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: port.default(4100),
    TRANSFER_MAX_DURATION_MS:z.coerce.number().int().min(1000).max(86400000).default(TRANSFER.maxDurationMs),
    TRANSFER_BATCH_ROWS:z.coerce.number().int().min(1).max(TRANSFER.maxBatchRows).default(TRANSFER.batchRows),
    TRANSFER_BYTES_PER_SECOND:z.coerce.number().int().min(1024*1024).max(TRANSFER.maxBytesPerSecond).default(TRANSFER.bytesPerSecond),
    /** Interface to listen on. Keep 127.0.0.1 unless the API runs on another machine. */
    BIND_HOST: z.string().min(1).default('127.0.0.1'),
    /** HMAC key shared with the API (AGENT_SHARED_SECRET there). */
    AGENT_SHARED_SECRET: z.string().min(32),
    /** Docker socket or named pipe. Empty = dockerode default (DOCKER_HOST or the platform socket). */
    DOCKER_SOCKET: z
      .string()
      .optional()
      .transform((value) => value || undefined),
    /**
     * Superuser password of the shared clusters. Each dedicated container's admin password is
     * derived from it too, so it must stay stable once instances exist.
     */
    SHARED_PG_SUPERUSER_PASSWORD: z
      .string()
      .regex(/^[A-Za-z0-9_-]{24,128}$/, 'Expected 24-128 characters of [A-Za-z0-9_-]'),
    PORT_RANGE_START: port.default(55000),
    PORT_RANGE_END: port.default(55999),
    /** Docker network every PG Pilot Postgres container joins. Created if missing. */
    DATA_NETWORK: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/)
      .default('spernix-data'),
    /** Queries that may run at once for one project, and across the whole agent. */
    QUERY_MAX_PER_INSTANCE: z.coerce.number().int().min(1).max(50).default(3),
    QUERY_MAX_GLOBAL: z.coerce.number().int().min(1).max(500).default(30),
    /** Host ports of the PgBouncer containers (transaction and session mode). */
    POOLER_TX_PORT: port.default(6543),
    /** Defaults to 5432 in production and 15432 elsewhere (5432 is often taken locally). */
    POOLER_SESSION_PORT: port.optional(),
    /** Interface the pooler ports bind to. Use 0.0.0.0 on a public database host. */
    POOLER_BIND_HOST: z.string().min(1).default('127.0.0.1'),
    /** TLS certificate and key for client connections (PEM files on this host). */
    POOLER_TLS_CERT_FILE: z.string().min(1).default('../../infra/certs/pooler.crt'),
    POOLER_TLS_KEY_FILE: z.string().min(1).default('../../infra/certs/pooler.key'),
    /** S3 compatible storage for encrypted backups and exports (MinIO in development). */
    S3_ENDPOINT: z.string().url(),
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_BUCKET_BACKUPS: z.string().min(3),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(1),
    S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    /** Wraps the per-file data keys. Base64 of 32 bytes. Never log it. */
    BACKUP_MASTER_KEY: z.string().refine((value) => Buffer.from(value, 'base64').length === 32, {
      message: 'Expected base64 of exactly 32 bytes (openssl rand -base64 32)',
    }),
    BACKUP_MASTER_KEY_ID: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,32}$/)
      .default('v1'),
    /** Admin API token of the storage engine. Only the agent holds it. Never log it. */
    STORAGE_ADMIN_TOKEN: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
    /** Secret of the storage engine's internal RPC (64 hex characters). */
    STORAGE_RPC_SECRET: z.string().regex(/^[0-9a-f]{64}$/),
    /** Host ports (127.0.0.1 only) of the engine's S3 API and admin API. */
    STORAGE_S3_PORT: port.default(3900),
    STORAGE_ADMIN_PORT: port.default(3903),
    /** Name of the engine container; its data volume is "<name>-data". */
    STORAGE_CONTAINER_NAME: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/)
      .default('spernix-storage-garage'),
    STORAGE_MEMORY_MB: z.coerce.number().int().min(256).max(16384).default(1024),
    /**
     * Base URL clients use for presigned links. The proxy (Prompt 15) will front the engine;
     * until then it is the loopback S3 port.
     */
    STORAGE_PUBLIC_ENDPOINT: z.string().url().optional(),
    /** Memory limit of each PostgREST container (one per enabled Data API). */
    DATAAPI_MEMORY_MB: z.coerce.number().int().min(64).max(4096).default(256),
    DATAAPI_CPUS_STARTER: z.coerce.number().min(0.25).max(8).default(1),
    DATAAPI_CPUS_DEDICATED: z.coerce.number().min(0.25).max(16).default(2),
    DATAAPI_POOL_STARTER: z.coerce.number().int().min(2).max(50).default(8),
    DATAAPI_POOL_DEDICATED: z.coerce.number().int().min(2).max(100).default(20),
    /** Largest data export (bytes, uncompressed zip output). */
    EXPORT_MAX_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(2 * 1024 ** 3),
    /** Memory limit of the short-lived pg_dump / pg_restore helper containers. */
    HELPER_MEMORY_MB: z.coerce.number().int().min(128).max(8192).default(1024),
    /** One backup or export per instance, and this many per agent. */
    BACKUP_MAX_PER_NODE: z.coerce.number().int().min(1).max(20).default(2),
  })
  .refine((env) => env.PORT_RANGE_START <= env.PORT_RANGE_END, {
    path: ['PORT_RANGE_END'],
    message: 'Must be greater than or equal to PORT_RANGE_START',
  });

export type AgentEnv = z.infer<typeof envSchema> & { POOLER_SESSION_PORT: number };

/** Injection token for the validated environment. */
export const AGENT_ENV = Symbol('AGENT_ENV');

/** Validates raw environment variables, throwing one readable error that lists every problem. */
export function validateEnv(raw: Record<string, unknown>): AgentEnv {
  const result = envSchema.safeParse(raw);
  if (result.success) {
    const env = result.data;
    return {
      ...env,
      POOLER_SESSION_PORT:
        env.POOLER_SESSION_PORT ?? (env.NODE_ENV === 'production' ? 5432 : 15432),
    };
  }
  const problems = result.error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
  throw new Error(`Invalid environment configuration:\n${problems}`);
}
