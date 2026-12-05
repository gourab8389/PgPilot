import { Injectable } from '@nestjs/common';
import type {
  AgentBucketUsage,
  AgentPresigned,
  AgentStorageHealth,
  AgentStorageKey,
  AgentStorageListing,
  StorageKeyPermission,
} from '@pg-pilot/types';
import { AGENT_TIMEOUTS_MS, AgentClient } from '../agent/agent-client';

const enc = encodeURIComponent;

/**
 * Typed calls to the agent's storage endpoints. The API never talks to the storage engine and
 * never holds its credentials; everything goes through the signed agent channel.
 */
@Injectable()
export class StorageAgent {
  constructor(private readonly agent: AgentClient) {}

  health(url: string): Promise<AgentStorageHealth> {
    return this.agent.call(url, 'GET', '/v1/storage/health');
  }

  createBucket(
    url: string,
    bucket: string,
    body: { quotaBytes: number | null; corsOrigins: string[] },
  ): Promise<{ created: true }> {
    return this.agent.call(url, 'PUT', `/v1/storage/buckets/${bucket}`, body);
  }

  deleteBucket(url: string, bucket: string): Promise<{ deletedObjects: number }> {
    return this.agent.call(
      url,
      'DELETE',
      `/v1/storage/buckets/${bucket}`,
      undefined,
      AGENT_TIMEOUTS_MS.storageDelete,
    );
  }

  setQuota(url: string, bucket: string, quotaBytes: number | null): Promise<{ ok: true }> {
    return this.agent.call(url, 'POST', `/v1/storage/buckets/${bucket}/quota`, { quotaBytes });
  }

  setPublic(url: string, bucket: string, isPublic: boolean): Promise<{ public: boolean }> {
    return this.agent.call(url, 'POST', `/v1/storage/buckets/${bucket}/policy`, {
      public: isPublic,
    });
  }

  setCors(url: string, bucket: string, corsOrigins: string[]): Promise<{ ok: true }> {
    return this.agent.call(url, 'POST', `/v1/storage/buckets/${bucket}/cors`, { corsOrigins });
  }

  usage(url: string, buckets: string[]): Promise<Record<string, AgentBucketUsage | null>> {
    return this.agent.call(url, 'POST', '/v1/storage/usage', { buckets });
  }

  createKey(
    url: string,
    name: string,
    grants: { bucket: string; permission: StorageKeyPermission }[],
  ): Promise<AgentStorageKey> {
    return this.agent.call(url, 'POST', '/v1/storage/keys', { name, grants });
  }

  grant(
    url: string,
    accessKeyId: string,
    grant: { bucket: string; permission: StorageKeyPermission },
  ): Promise<{ ok: true }> {
    return this.agent.call(url, 'POST', `/v1/storage/keys/${accessKeyId}/grants`, grant);
  }

  revokeGrant(url: string, accessKeyId: string, bucket: string): Promise<{ ok: true }> {
    return this.agent.call(url, 'POST', `/v1/storage/keys/${accessKeyId}/revoke-grant`, { bucket });
  }

  deleteKey(url: string, accessKeyId: string): Promise<{ deleted: true }> {
    return this.agent.call(url, 'DELETE', `/v1/storage/keys/${accessKeyId}`);
  }

  list(
    url: string,
    bucket: string,
    query: { prefix: string; cursor: string | null; limit: number },
  ): Promise<AgentStorageListing> {
    const params = new URLSearchParams({ prefix: query.prefix, limit: String(query.limit) });
    if (query.cursor) params.set('cursor', query.cursor);
    return this.agent.call(url, 'GET', `/v1/storage/buckets/${bucket}/objects?${params}`);
  }

  head(
    url: string,
    bucket: string,
    key: string,
  ): Promise<{ size: number; contentType: string | null; owner?: string | null }> {
    return this.agent.call(url, 'GET', `/v1/storage/buckets/${bucket}/object?key=${enc(key)}`);
  }

  deleteObject(url: string, bucket: string, key: string): Promise<{ deleted: true }> {
    return this.agent.call(url, 'DELETE', `/v1/storage/buckets/${bucket}/object?key=${enc(key)}`);
  }

  copy(url: string, bucket: string, from: string, to: string): Promise<{ copied: true }> {
    return this.agent.call(url, 'POST', `/v1/storage/buckets/${bucket}/objects/copy`, { from, to });
  }

  folder(url: string, bucket: string, prefix: string): Promise<{ created: true }> {
    return this.agent.call(url, 'POST', `/v1/storage/buckets/${bucket}/objects/folder`, { prefix });
  }

  presign(
    url: string,
    bucket: string,
    body: {
      method: 'GET' | 'PUT';
      key: string;
      expiresInSeconds: number;
      contentType?: string;
      contentLength?: number;
      downloadName?: string;
    },
  ): Promise<AgentPresigned> {
    return this.agent.call(url, 'POST', `/v1/storage/buckets/${bucket}/presign`, body);
  }

  startMultipart(
    url: string,
    bucket: string,
    key: string,
    contentType: string | null,
  ): Promise<{ uploadId: string }> {
    return this.agent.call(url, 'POST', `/v1/storage/buckets/${bucket}/multipart`, {
      key,
      contentType,
    });
  }

  partUrls(
    url: string,
    bucket: string,
    body: {
      key: string;
      uploadId: string;
      expiresInSeconds: number;
      parts: { partNumber: number; contentLength: number }[];
    },
  ): Promise<{ parts: { partNumber: number; url: string }[] }> {
    return this.agent.call(url, 'POST', `/v1/storage/buckets/${bucket}/multipart/parts`, body);
  }

  completeMultipart(
    url: string,
    bucket: string,
    body: { key: string; uploadId: string; parts: { partNumber: number; etag: string }[] },
  ): Promise<{ completed: true }> {
    return this.agent.call(url, 'POST', `/v1/storage/buckets/${bucket}/multipart/complete`, body);
  }

  abortMultipart(
    url: string,
    bucket: string,
    body: { key: string; uploadId: string },
  ): Promise<{ aborted: true }> {
    return this.agent.call(url, 'POST', `/v1/storage/buckets/${bucket}/multipart/abort`, body);
  }
}
