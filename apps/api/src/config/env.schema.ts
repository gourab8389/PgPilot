import { z } from 'zod';
import { QUOTA } from '@pg-pilot/types';

const port = z.coerce.number().int().min(1).max(65535);
const optionalString = z
  .string()
  .optional()
  .transform((value) => value || undefined);

/** A base64 string that decodes to exactly 32 bytes (an AES-256 key). */
const base64Key32 = z
  .string()
  .refine(
    (value) => /^[A-Za-z0-9+/]{43}=$/.test(value) && Buffer.from(value, 'base64').length === 32,
    'Expected 32 random bytes, base64 encoded (openssl rand -base64 32)',
  );

const DURATION_UNITS_IN_SECONDS = { s: 1, m: 60, h: 3600, d: 86_400 } as const;

/** Parses durations such as "15m", "12h" or "30d" into seconds. */
const durationInSeconds = z
  .string()
  .regex(/^\d+[smhd]$/, 'Expected a duration such as 15m, 12h or 30d')
  .transform((value) => {
    const unit = value.slice(-1) as keyof typeof DURATION_UNITS_IN_SECONDS;
    return Number(value.slice(0, -1)) * DURATION_UNITS_IN_SECONDS[unit];
  })
  .pipe(z.number().int().positive());

/** SMTP hosts allowed in development without ALLOW_REAL_SMTP=1 (local Mailpit). */
const DEV_SMTP_HOSTS = ['localhost', '127.0.0.1', 'mailpit'];

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PROJECT_METADATA_RETENTION_DAYS: z.coerce.number().int().min(1).max(36500).default(30),
    PROJECT_METADATA_PURGE_DRY_RUN: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    PORT: port.default(4000),
    MAX_EXTRA_QUOTA_GB: z.coerce
      .number()
      .int()
      .min(0)
      .max(QUOTA.absoluteMaxExtraQuotaGb)
      .default(QUOTA.maxExtraQuotaGb),
    ARCHIVE_MAX_RULES_PER_PROJECT: z.coerce.number().int().min(1).max(100).default(10),
    ARCHIVE_MAX_CONCURRENT_PER_NODE: z.coerce.number().int().min(1).max(10).default(2),
    ARCHIVE_FAILURE_PAUSE_THRESHOLD: z.coerce.number().int().min(1).max(20).default(3),
    ARCHIVE_RUN_TIMEOUT_MS: z.coerce.number().int().min(60000).max(3600000).default(3600000),
    ARCHIVE_POLL_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
    QUOTA_GRACE_PERCENT: z.coerce.number().min(0).max(10).default(QUOTA.gracePercent),
    /**
     * Reverse proxies in front of the API (Express "trust proxy" hops). 0 = none, so req.ip is
     * the socket address; set 1 behind a single proxy such as Caddy so rate limits and audit
     * logs see the client IP from X-Forwarded-For.
     */
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),

    APP_URL: z.url(),
    API_URL: z.url(),
    CORS_ORIGINS: z
      .string()
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url()).min(1)),

    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),

    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_ACCESS_TTL: durationInSeconds.default(15 * 60),
    JWT_REFRESH_TTL: durationInSeconds.default(30 * 86_400),
    /** Optional cookie Domain attribute, e.g. ".pg-pilot.example.com" in production. */
    COOKIE_DOMAIN: optionalString,

    SMTP_HOST: z.string().min(1),
    SMTP_PORT: port,
    SMTP_USER: optionalString,
    SMTP_PASSWORD: optionalString,
    SMTP_FROM: z.string().min(1),
    /** Development guard: set to 1 to allow a real SMTP server while NODE_ENV=development. */
    ALLOW_REAL_SMTP: z.enum(['0', '1']).default('0'),

    /** Public host, pooled port and session port shown in connection strings. */
    DB_PUBLIC_HOST: z.string().min(1).default('localhost'),
    DB_POOLED_PORT: port.default(6543),
    /** Defaults to 5432 in production and 15432 elsewhere, matching the agent. */
    DB_SESSION_PORT: port.optional(),

    /** Base URL of the agent on the local node (seeded as node "local-1" on startup). */
    AGENT_URL: z.url({ protocol: /^https?$/ }),
    /** HMAC key for requests to agents; must equal AGENT_SHARED_SECRET in apps/agent. */
    AGENT_SHARED_SECRET: z.string().min(32),
    /** AES-256-GCM key for secrets stored in the database (instance passwords). */
    SECRETS_ENCRYPTION_KEY: base64Key32,

    /** S3 compatible storage for encrypted backups and exports (MinIO in development). */
    S3_ENDPOINT: z.url({ protocol: /^https?$/ }),
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_BUCKET_BACKUPS: z.string().min(3),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(1),
    S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    /** Wraps the per-file data keys; must equal BACKUP_MASTER_KEY of the agent. */
    BACKUP_MASTER_KEY: base64Key32,
    /** Base URL of the object storage S3 API as clients reach it (shown in key setup snippets). */
    STORAGE_PUBLIC_ENDPOINT: z.string().url().default('http://127.0.0.1:3900'),
    /** Where the gateway is reachable (shown in the Data API settings for development). */
    GATEWAY_PUBLIC_URL: z.string().url().default('http://localhost:4200'),
    GATEWAY_BASE_DOMAIN: z.string().min(3).default('pg-pilot.example.com'),
    /** A backup, export or restore still running after this long is marked FAILED. */
    BACKUP_STUCK_AFTER_MINUTES: z.coerce.number().int().min(10).max(1440).default(120),
    BACKUP_MASTER_KEY_ID: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,32}$/)
      .default('v1'),
  })
  .refine((env) => env.NODE_ENV === 'development' || env.ALLOW_REAL_SMTP === '0', {
    path: ['ALLOW_REAL_SMTP'],
    message:
      'ALLOW_REAL_SMTP=1 is a development-only override; remove it when NODE_ENV is not development',
  })
  .refine(
    (env) =>
      env.NODE_ENV !== 'development' ||
      env.ALLOW_REAL_SMTP === '1' ||
      DEV_SMTP_HOSTS.includes(env.SMTP_HOST.toLowerCase()),
    {
      path: ['SMTP_HOST'],
      message: `In development only ${DEV_SMTP_HOSTS.join(', ')} are allowed (Mailpit); set ALLOW_REAL_SMTP=1 to send real email`,
    },
  )
  .transform((env) => ({
    ...env,
    DB_SESSION_PORT: env.DB_SESSION_PORT ?? (env.NODE_ENV === 'production' ? 5432 : 15432),
  }));

export type Env = z.infer<typeof envSchema>;

/** Validates raw environment variables, throwing one readable error that lists every problem. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (result.success) return result.data;

  const problems = result.error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
  throw new Error(`Invalid environment configuration:\n${problems}`);
}
