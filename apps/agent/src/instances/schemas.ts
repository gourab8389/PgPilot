import {
  AGENT_INSTANCE_ID_PATTERN,
  AGENT_PASSWORD_PATTERN,
  INSTANCE_KINDS,
  type AgentInstanceSpec,
} from '@pg-pilot/types';
import { z } from 'zod';
import { SUPPORTED_POSTGRES_VERSIONS } from '../docker/images';
import { isSafeIdentifier } from './tenant';

const identifier = z
  .string()
  .refine(isSafeIdentifier, 'Must match ^[a-z0-9_]{1,40}$ and not be a reserved name');

export const instanceIdSchema = z.string().regex(AGENT_INSTANCE_ID_PATTERN, 'Invalid instance id');

export const instanceSpecSchema = z
  .object({
    kind: z.enum(INSTANCE_KINDS),
    postgresVersion: z.enum(SUPPORTED_POSTGRES_VERSIONS as [string, ...string[]]),
    databaseName: identifier,
    roleName: identifier,
    password: z
      .string()
      .regex(AGENT_PASSWORD_PATTERN, 'Must be 24-128 characters of [A-Za-z0-9_-]'),
    cpuLimit: z.number().positive().max(16),
    memoryLimitMb: z.number().int().min(256).max(65_536),
    maxConnections: z.number().int().min(1).max(1000),
  })
  .strict() satisfies z.ZodType<AgentInstanceSpec>;

export const rotatePasswordSchema = z
  .object({
    password: z
      .string()
      .regex(AGENT_PASSWORD_PATTERN, 'Must be 24-128 characters of [A-Za-z0-9_-]'),
  })
  .strict();
