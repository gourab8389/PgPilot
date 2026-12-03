/** Per-project object storage (buckets, keys): shared by the agent, the API and the web app. */

import type { ProjectTier } from './projects.js';

const GIB = 1024 ** 3;

/** Plan limits. A project's buckets share the total. */
export const STORAGE_LIMITS: Readonly<
  Record<ProjectTier, { totalBytes: number; maxBuckets: number }>
> = {
  STARTER: { totalBytes: 2 * GIB, maxBuckets: 5 },
  DEDICATED: { totalBytes: 20 * GIB, maxBuckets: 20 },
};

export const STORAGE = {
  /** Presigned URLs live this long. */
  presignSeconds: 300,
  /** Uploads above this size use multipart. */
  multipartThresholdBytes: 64 * 1024 * 1024,
  /** Size of each multipart part (S3 minimum is 5 MiB, the last part may be smaller). */
  partSizeBytes: 16 * 1024 * 1024,
  maxParts: 1000,
  /** No single object may be larger than this, whatever the bucket says. */
  maxObjectBytes: 5 * GIB,
  maxKeyLength: 1024,
  listPageSize: { default: 100, max: 1000 },
  maxAllowedMimeTypes: 50,
  maxKeyNameLength: 64,
  maxKeysPerProject: 20,
} as const;

/** 3 to 40 characters: lowercase letters, digits and hyphens, not starting or ending with one. */
export const BUCKET_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/** Engine-side bucket name: globally unique and not guessable. */
export const BACKEND_BUCKET_PATTERN = /^spx-[a-z0-9]{8,40}-[a-z0-9]{8}$/;

/** `type/subtype` or `type/*`. */
export const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/(\*|[a-z0-9][a-z0-9!#$&^_.+-]*)$/i;

export const BUCKET_STATUSES = ['ACTIVE', 'DELETING', 'DELETED'] as const;
export type BucketStatus = (typeof BUCKET_STATUSES)[number];

export const STORAGE_KEY_SCOPES = ['PROJECT_ALL', 'BUCKET_LIST'] as const;
export type StorageKeyScope = (typeof STORAGE_KEY_SCOPES)[number];

export const STORAGE_KEY_PERMISSIONS = ['READ_ONLY', 'READ_WRITE'] as const;
export type StorageKeyPermission = (typeof STORAGE_KEY_PERMISSIONS)[number];

/** Whether `mime` is allowed by a list that may hold `type/*` wildcards. Empty or null = any. */
export function mimeAllowed(allowed: readonly string[] | null | undefined, mime: string): boolean {
  if (!allowed || allowed.length === 0) return true;
  const wanted = mime.toLowerCase().split(';')[0]!.trim();
  return allowed.some((rule) => {
    const pattern = rule.toLowerCase();
    return pattern.endsWith('/*') ? wanted.startsWith(pattern.slice(0, -1)) : pattern === wanted;
  });
}

// --- Agent protocol ---------------------------------------------------------------------------

export interface AgentStorageHealth {
  ok: boolean;
  engine: string;
  version: string | null;
}

export interface AgentBucketUsage {
  bytes: number;
  objects: number;
}

export interface AgentStorageGrant {
  bucket: string;
  permission: StorageKeyPermission;
}

export interface AgentStorageKey {
  accessKeyId: string;
  /** Returned only when the key is created. */
  secretAccessKey: string;
}

export interface AgentStorageObject {
  key: string;
  size: number;
  lastModified: string;
  etag: string | null;
}

export interface AgentStorageListing {
  /** Folder-like prefixes directly under the requested prefix (each ends with "/"). */
  prefixes: string[];
  objects: AgentStorageObject[];
  nextCursor: string | null;
}

export interface AgentPresigned {
  url: string;
  method: 'GET' | 'PUT';
  /** Headers the client must send unchanged (content-type, content-length). */
  headers: Record<string, string>;
  expiresInSeconds: number;
}

/** True when the text contains an ASCII control character (including DEL). */
export function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
