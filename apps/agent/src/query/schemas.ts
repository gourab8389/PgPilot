import {
  AGENT_PASSWORD_PATTERN,
  INTROSPECT_KINDS,
  QUERY_ID_PATTERN,
  QUERY_LIMITS,
  QUERY_MODES,
} from '@pg-pilot/types';
import { z } from 'zod';
import { isSafeIdentifier } from '../instances/tenant';

const identifier = z
  .string()
  .refine(isSafeIdentifier, 'Must match ^[a-z0-9_]{1,40}$ and not be a reserved name');
const password = z.string().regex(AGENT_PASSWORD_PATTERN, 'Invalid password format');

const credentials = {
  database: identifier,
  role: identifier,
  password,
};

export const queryRequestSchema = z
  .object({
    sql: z.string().min(1).max(QUERY_LIMITS.maxSqlBytes),
    params: z
      .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
      .max(100)
      .optional(),
    mode: z.enum(QUERY_MODES),
    timeoutMs: z.number().int().min(QUERY_LIMITS.timeoutMs.min).max(QUERY_LIMITS.timeoutMs.max),
    maxRows: z
      .number()
      .int()
      .min(1)
      .max(QUERY_LIMITS.maxRows.max + 1),
    maxBytes: z.number().int().min(1024).max(QUERY_LIMITS.maxResponseBytes),
    queryId: z.string().regex(QUERY_ID_PATTERN),
    ...credentials,
  })
  .strict();

export const cancelRequestSchema = z.object({ role: identifier }).strict();

export const introspectRequestSchema = z
  .object({
    kind: z.enum(INTROSPECT_KINDS),
    showSystem: z.boolean().optional(),
    schema: z.string().min(1).max(200).optional(),
    table: z.string().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(QUERY_LIMITS.maxPreviewRows).optional(),
    offset: z.number().int().min(0).max(10_000_000).optional(),
    orderBy: z.string().min(1).max(200).optional(),
    orderDir: z.enum(['asc', 'desc']).optional(),
    ...credentials,
  })
  .strict();

export const queryIdSchema = z.string().regex(QUERY_ID_PATTERN);
