import {
  BACKEND_BUCKET_PATTERN,
  hasControlChars,
  STORAGE,
  STORAGE_KEY_PERMISSIONS,
  validStoragePath,
} from '@pg-pilot/types';
import { z } from 'zod';

export const bucketNameSchema = z.string().regex(BACKEND_BUCKET_PATTERN, 'Invalid bucket name');
/** Garage access key ids look like GK + 24 hex characters. */
export const accessKeyIdSchema = z.string().regex(/^GK[0-9a-f]{24}$/, 'Invalid access key id');
export const uploadIdSchema = z.string().min(1).max(512);

/** Any UTF-8 name up to 1024 bytes without control characters. */
export const objectKeySchema = z
  .string()
  .min(1)
  .max(STORAGE.maxKeyLength)
  .refine((value) => !hasControlChars(value), 'Control characters are not allowed')
  .refine((value) => validStoragePath(value, true), 'Ambiguous object path')
  .refine((value) => Buffer.byteLength(value, 'utf8') <= STORAGE.maxKeyLength, 'Key too long');

const quota = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable();
const origins = z.array(z.string().url().max(200)).max(20).default([]);

export const createBucketSchema = z
  .object({ quotaBytes: quota.default(null), corsOrigins: origins })
  .strict();
export const quotaSchema = z.object({ quotaBytes: quota }).strict();
export const policySchema = z.object({ public: z.boolean() }).strict();
export const corsSchema = z.object({ corsOrigins: origins }).strict();
export const usageBatchSchema = z.object({ buckets: z.array(bucketNameSchema).max(200) }).strict();

export const grantSchema = z
  .object({ bucket: bucketNameSchema, permission: z.enum(STORAGE_KEY_PERMISSIONS) })
  .strict();
export const createKeySchema = z
  .object({
    name: z.string().min(1).max(STORAGE.maxKeyNameLength),
    grants: z.array(grantSchema).max(200),
  })
  .strict();
export const revokeGrantSchema = z.object({ bucket: bucketNameSchema }).strict();

export const listQuerySchema = z
  .object({
    prefix: z.string().max(STORAGE.maxKeyLength).default(''),
    cursor: z.string().max(2048).nullable().default(null),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(STORAGE.listPageSize.max)
      .default(STORAGE.listPageSize.default),
  })
  .strict();
export const keyQuerySchema = z.object({ key: objectKeySchema }).strict();
export const copySchema = z.object({ from: objectKeySchema, to: objectKeySchema }).strict();
export const folderSchema = z.object({ prefix: objectKeySchema }).strict();

export const presignSchema = z
  .object({
    method: z.enum(['GET', 'PUT']),
    key: objectKeySchema,
    expiresInSeconds: z.number().int().min(10).max(STORAGE.presignSeconds),
    contentType: z.string().max(200).optional(),
    contentLength: z.number().int().min(0).max(STORAGE.maxObjectBytes).optional(),
    downloadName: z.string().max(200).optional(),
  })
  .strict();

export const multipartStartSchema = z
  .object({ key: objectKeySchema, contentType: z.string().max(200).nullable().default(null) })
  .strict();
export const multipartPartsSchema = z
  .object({
    key: objectKeySchema,
    uploadId: uploadIdSchema,
    expiresInSeconds: z.number().int().min(10).max(STORAGE.presignSeconds),
    parts: z
      .array(
        z.object({
          partNumber: z.number().int().min(1).max(STORAGE.maxParts),
          contentLength: z.number().int().min(1).max(STORAGE.maxObjectBytes),
        }),
      )
      .min(1)
      .max(STORAGE.maxParts),
  })
  .strict();
export const multipartCompleteSchema = z
  .object({
    key: objectKeySchema,
    uploadId: uploadIdSchema,
    parts: z
      .array(
        z.object({
          partNumber: z.number().int().min(1).max(STORAGE.maxParts),
          etag: z.string().min(1).max(200),
        }),
      )
      .min(1)
      .max(STORAGE.maxParts),
  })
  .strict();
export const multipartAbortSchema = z
  .object({ key: objectKeySchema, uploadId: uploadIdSchema })
  .strict();
