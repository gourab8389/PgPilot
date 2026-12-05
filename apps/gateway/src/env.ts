import { DATA_API_LIMITS } from '@pg-pilot/types';
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65535);

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  GATEWAY_PORT: port.default(4200),
  GATEWAY_HOST: z.string().default('127.0.0.1'),
  /** Projects are reached at <ref>.<base domain> (production). */
  GATEWAY_BASE_DOMAIN: z.string().min(3).default('pg-pilot.example.com'),
  AGENT_URL: z.string().url().default('http://127.0.0.1:4100'),
  AGENT_SHARED_SECRET: z.string().min(32),
  SECRETS_ENCRYPTION_KEY: z.string().refine((value) => Buffer.from(value, 'base64').length === 32, {
    message: 'Expected base64 of exactly 32 bytes',
  }),
  REDIS_URL: z.string().min(1),
  /** Read project metadata and append storage events to audit_logs. */
  DATABASE_URL: z.string().min(1),
  /** How long a verified project secret is trusted before it is read again (rotation safety). */
  SECRET_CACHE_TTL_MS: z.coerce.number().int().min(0).max(60_000).default(5000),
  /** Stop a project's PostgREST after this many idle minutes. */
  DATAAPI_IDLE_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  /** Fixed-window request limits per minute (defaults: the platform limits). */
  RATE_LIMIT_PER_PROJECT: z.coerce
    .number()
    .int()
    .min(1)
    .default(DATA_API_LIMITS.rateLimit.perProject),
  RATE_LIMIT_PER_KEY: z.coerce.number().int().min(1).default(DATA_API_LIMITS.rateLimit.perKey),
  /** Request/response size and time caps (defaults: the platform limits; lowered in tests). */
  MAX_BODY_BYTES: z.coerce.number().int().min(1).default(DATA_API_LIMITS.maxBodyBytes),
  MAX_RESPONSE_BYTES: z.coerce.number().int().min(1).default(DATA_API_LIMITS.maxResponseBytes),
  REQUEST_TIMEOUT_MS: z.coerce.number().int().min(100).default(DATA_API_LIMITS.requestTimeoutMs),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  STORAGE_RATE_LIMIT_PER_PROJECT: z.coerce.number().int().min(1).default(6000),
  STORAGE_RATE_LIMIT_PER_KEY: z.coerce.number().int().min(1).default(3000),
  STORAGE_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(100).max(3600000).default(300000),
  /** Optional bearer token for GET /metrics (aggregates only, never payloads). */
  METRICS_TOKEN: z.string().min(16).optional(),
});

export type GatewayEnv = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): GatewayEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid gateway environment: ${problems}`);
  }
  return parsed.data;
}
