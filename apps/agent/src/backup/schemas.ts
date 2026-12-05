import { BACKUP_FORMATS, BACKUP_TYPES, EXPORT_KINDS, OBJECT_KEY_PATTERN } from '@pg-pilot/types';
import { z } from 'zod';

const uuid = z.string().regex(/^[0-9a-f-]{36}$/);
const key = z.string().regex(OBJECT_KEY_PATTERN, 'Invalid object key');

export const backupRequestSchema = z
  .object({
    backupId: uuid,
    type: z.enum(BACKUP_TYPES),
    format: z.enum(BACKUP_FORMATS),
    uploadTarget: z.object({ key }).strict(),
  })
  .strict();

export const restoreRequestSchema = z
  .object({
    backupId: uuid,
    format: z.enum(BACKUP_FORMATS),
    downloadFrom: z.object({ key, checksumSha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
    targetInstance: uuid,
  })
  .strict();

export const exportRequestSchema = z
  .object({
    exportId: uuid,
    kind: z.enum(EXPORT_KINDS),
    tables: z.array(z.string().min(3).max(200)).max(500),
    uploadTarget: z.object({ key }).strict(),
  })
  .strict();

export const operationIdSchema = z.string().regex(/^[A-Za-z0-9:_-]{8,100}$/);
