import type { Readable } from 'node:stream';
import type {
  AgentBucketUsage,
  AgentPresigned,
  AgentStorageGrant,
  AgentStorageHealth,
  AgentStorageKey,
  AgentStorageListing,
  StorageKeyPermission,
} from '@pg-pilot/types';

/**
 * Everything the platform needs from an object storage engine. The agent is the only caller;
 * swapping the engine means writing another implementation of this interface (see
 * docs/decisions/storage-engine.md). Bucket names are the engine-side names
 * (`spx-<ref>-<random8>`); callers validate them before they get here.
 */
export interface StorageDriver {
  health(): Promise<AgentStorageHealth>;

  /** Idempotent. */
  createBucket(bucket: string, options: { quotaBytes: number | null; corsOrigins: string[] }): Promise<void>;
  /** Removes the bucket, all its objects and unfinished uploads. Missing is fine. */
  deleteBucket(bucket: string): Promise<{ deletedObjects: number }>;
  /** `null` removes the limit. Enforced by the engine on writes. */
  setQuota(bucket: string, quotaBytes: number | null): Promise<void>;
  /** The engine-level marker for "anonymous reads allowed". */
  setPublic(bucket: string, isPublic: boolean): Promise<void>;
  isPublic(bucket: string): Promise<boolean>;
  setCors(bucket: string, origins: string[]): Promise<void>;
  usage(bucket: string): Promise<AgentBucketUsage>;

  /** Creates a key limited to the given grants. The secret is only returned here. */
  createKey(name: string, grants: AgentStorageGrant[]): Promise<AgentStorageKey>;
  /** Adds or changes grants of an existing key. */
  grantKey(accessKeyId: string, grant: AgentStorageGrant): Promise<void>;
  revokeGrant(accessKeyId: string, bucket: string): Promise<void>;
  deleteKey(accessKeyId: string): Promise<void>;

  list(
    bucket: string,
    options: { prefix: string; cursor: string | null; limit: number; recursive?: boolean },
  ): Promise<AgentStorageListing>;
  head(bucket: string, key: string): Promise<{ size: number; contentType: string | null; owner?: string | null; etag?: string | null } | null>;
  uploadPart(bucket: string, key: string, uploadId: string, part: number, body: Readable, size: number): Promise<{ etag: string }>;
  deleteObject(bucket: string, key: string): Promise<void>;
  /** Server-side copy inside one bucket. */
  copyObject(bucket: string, from: string, to: string, owner?: string | null): Promise<void>;
  putEmptyObject(bucket: string, key: string, owner?: string | null, contentType?: string): Promise<void>;
  /** Streams an object (used for public reads). */
  getObject(
    bucket: string,
    key: string,
    range?: string,
  ): Promise<{
    body: Readable;
    size: number | null;
    contentType: string | null;
    etag: string | null;
    contentRange: string | null;
  } | null>;

  presign(
    bucket: string,
    input: {
      method: 'GET' | 'PUT';
      key: string;
      expiresInSeconds: number;
      contentType?: string;
      contentLength?: number;
      downloadName?: string;
    },
  ): Promise<AgentPresigned>;
  createMultipart(bucket: string, key: string, contentType: string | null, owner?: string | null): Promise<{ uploadId: string }>;
  presignParts(
    bucket: string,
    key: string,
    uploadId: string,
    parts: { partNumber: number; contentLength: number }[],
    expiresInSeconds: number,
  ): Promise<{ partNumber: number; url: string }[]>;
  completeMultipart(
    bucket: string,
    key: string,
    uploadId: string,
    parts: { partNumber: number; etag: string }[],
  ): Promise<void>;
  abortMultipart(bucket: string, key: string, uploadId: string): Promise<void>;
}

export const STORAGE_DRIVER = Symbol('STORAGE_DRIVER');

export type { StorageKeyPermission };
