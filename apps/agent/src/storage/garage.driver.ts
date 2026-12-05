import { Injectable } from '@nestjs/common';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type {
  AgentBucketUsage,
  AgentPresigned,
  AgentStorageGrant,
  AgentStorageHealth,
  AgentStorageKey,
  AgentStorageListing,
} from '@pg-pilot/types';
import type { Readable } from 'node:stream';
import { AgentError } from '../common/agent-error';
import { GarageEngine } from './garage-engine.service';
import type { StorageDriver } from './storage-driver';

interface GarageBucket {
  id: string;
  globalAliases: string[];
  websiteAccess: boolean;
  bytes?: number;
  objects?: number;
  quotas?: { maxSize: number | null; maxObjects: number | null };
}

const isMissing = (error: unknown): boolean => {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e.name === 'NoSuchKey' || e.name === 'NotFound' || e.$metadata?.httpStatusCode === 404;
};

/**
 * Garage behind StorageDriver. Admin API for buckets, keys, quotas and the public flag; the
 * S3 API (with the agent's own owner key) for objects, CORS and presigned URLs.
 */
@Injectable()
export class GarageDriver implements StorageDriver {
  private internal: S3Client | null = null;
  private external: S3Client | null = null;

  constructor(private readonly engine: GarageEngine) {}

  // --- clients ----------------------------------------------------------------------------------

  private async client(): Promise<S3Client> {
    if (this.internal) return this.internal;
    const creds = await this.engine.adminCredentials();
    this.internal = new S3Client({
      endpoint: this.engine.internalEndpoint,
      region: this.engine.region,
      forcePathStyle: true,
      // Presigned URLs must not carry SDK checksum parameters the engine would validate.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: creds,
    });
    return this.internal;
  }

  /** Signs for the public endpoint so the host in the URL is the one clients reach. */
  private async signer(): Promise<S3Client> {
    if (this.external) return this.external;
    const creds = await this.engine.adminCredentials();
    this.external = new S3Client({
      endpoint: this.engine.publicEndpoint,
      region: this.engine.region,
      forcePathStyle: true,
      // Presigned URLs must not carry SDK checksum parameters the engine would validate.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: creds,
    });
    return this.external;
  }

  private async s3<T>(work: (client: S3Client) => Promise<T>): Promise<T> {
    const client = await this.client();
    try {
      return await work(client);
    } catch (error) {
      const e = error as { name?: string; $metadata?: { httpStatusCode?: number }; message?: string };
      if (e.name === 'TimeoutError' || (e as { code?: string }).code === 'ECONNREFUSED') {
        this.engine.reset();
        this.internal = null;
        this.external = null;
        throw AgentError.unavailable('The storage engine is not reachable');
      }
      throw error;
    }
  }

  private async bucketInfo(name: string): Promise<GarageBucket> {
    return this.engine.admin<GarageBucket>(
      'GET',
      `/v2/GetBucketInfo?globalAlias=${encodeURIComponent(name)}`,
    );
  }

  private async bucketInfoOrNull(name: string): Promise<GarageBucket | null> {
    try {
      return await this.bucketInfo(name);
    } catch (error) {
      if (error instanceof AgentError && error.status === 404) return null;
      throw error;
    }
  }

  // --- engine -----------------------------------------------------------------------------------

  async health(): Promise<AgentStorageHealth> {
    const ok = await this.engine.isHealthy();
    return { ok, engine: 'garage', version: ok ? await this.engine.version() : null };
  }

  // --- buckets ----------------------------------------------------------------------------------

  async createBucket(
    bucket: string,
    options: { quotaBytes: number | null; corsOrigins: string[] },
  ): Promise<void> {
    let info = await this.bucketInfoOrNull(bucket);
    if (!info) {
      info = await this.engine.admin<GarageBucket>('POST', '/v2/CreateBucket', {
        globalAlias: bucket,
      });
    }
    const admin = await this.engine.adminCredentials();
    await this.engine.admin('POST', '/v2/AllowBucketKey', {
      bucketId: info.id,
      accessKeyId: admin.accessKeyId,
      permissions: { read: true, write: true, owner: true },
    });
    await this.setQuota(bucket, options.quotaBytes);
    await this.setCors(bucket, options.corsOrigins);
  }

  async deleteBucket(bucket: string): Promise<{ deletedObjects: number }> {
    const info = await this.bucketInfoOrNull(bucket);
    if (!info) return { deletedObjects: 0 };
    let deleted = 0;
    // Unfinished multipart uploads hold space and block deletion.
    const uploads = await this.s3((c) => c.send(new ListMultipartUploadsCommand({ Bucket: bucket })));
    for (const upload of uploads.Uploads ?? []) {
      await this.abortMultipart(bucket, upload.Key!, upload.UploadId!).catch(() => undefined);
    }
    let cursor: string | undefined;
    do {
      const page = await this.s3((c) =>
        c.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: cursor })),
      );
      const keys = (page.Contents ?? []).map((object) => ({ Key: object.Key! }));
      if (keys.length > 0) {
        await this.s3((c) =>
          c.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys, Quiet: true } })),
        );
        deleted += keys.length;
      }
      cursor = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (cursor);
    await this.engine.admin('POST', `/v2/DeleteBucket?id=${encodeURIComponent(info.id)}`);
    return { deletedObjects: deleted };
  }

  async setQuota(bucket: string, quotaBytes: number | null): Promise<void> {
    const info = await this.bucketInfo(bucket);
    await this.engine.admin('POST', `/v2/UpdateBucket?id=${encodeURIComponent(info.id)}`, {
      quotas: { maxSize: quotaBytes, maxObjects: null },
    });
  }

  async setPublic(bucket: string, isPublic: boolean): Promise<void> {
    const info = await this.bucketInfo(bucket);
    await this.engine.admin('POST', `/v2/UpdateBucket?id=${encodeURIComponent(info.id)}`, {
      websiteAccess: isPublic ? { enabled: true, indexDocument: 'index.html' } : { enabled: false },
    });
  }

  async isPublic(bucket: string): Promise<boolean> {
    return (await this.bucketInfoOrNull(bucket))?.websiteAccess === true;
  }

  async setCors(bucket: string, origins: string[]): Promise<void> {
    if (origins.length === 0) return;
    await this.s3((c) =>
      c.send(
        new PutBucketCorsCommand({
          Bucket: bucket,
          CORSConfiguration: {
            CORSRules: [
              {
                AllowedOrigins: origins,
                AllowedMethods: ['GET', 'PUT', 'HEAD'],
                AllowedHeaders: ['*'],
                ExposeHeaders: ['ETag'],
                MaxAgeSeconds: 600,
              },
            ],
          },
        }),
      ),
    );
  }

  async usage(bucket: string): Promise<AgentBucketUsage> {
    const info = await this.bucketInfo(bucket);
    return { bytes: info.bytes ?? 0, objects: info.objects ?? 0 };
  }

  // --- keys -------------------------------------------------------------------------------------

  async createKey(name: string, grants: AgentStorageGrant[]): Promise<AgentStorageKey> {
    const key = await this.engine.admin<AgentStorageKey>('POST', '/v2/CreateKey', { name });
    try {
      for (const grant of grants) await this.grantKey(key.accessKeyId, grant);
    } catch (error) {
      await this.deleteKey(key.accessKeyId).catch(() => undefined);
      throw error;
    }
    return { accessKeyId: key.accessKeyId, secretAccessKey: key.secretAccessKey };
  }

  async grantKey(accessKeyId: string, grant: AgentStorageGrant): Promise<void> {
    const info = await this.bucketInfo(grant.bucket);
    await this.engine.admin('POST', '/v2/AllowBucketKey', {
      bucketId: info.id,
      accessKeyId,
      permissions: { read: true, write: grant.permission === 'READ_WRITE', owner: false },
    });
    if (grant.permission === 'READ_ONLY') {
      // AllowBucketKey only adds flags; take write away if the key had it.
      await this.engine.admin('POST', '/v2/DenyBucketKey', {
        bucketId: info.id,
        accessKeyId,
        permissions: { read: false, write: true, owner: false },
      });
    }
  }

  async revokeGrant(accessKeyId: string, bucket: string): Promise<void> {
    const info = await this.bucketInfoOrNull(bucket);
    if (!info) return;
    await this.engine.admin('POST', '/v2/DenyBucketKey', {
      bucketId: info.id,
      accessKeyId,
      permissions: { read: true, write: true, owner: true },
    });
  }

  async deleteKey(accessKeyId: string): Promise<void> {
    try {
      await this.engine.admin('POST', `/v2/DeleteKey?id=${encodeURIComponent(accessKeyId)}`);
    } catch (error) {
      if (!(error instanceof AgentError && error.status === 404)) throw error;
    }
  }

  // --- objects ----------------------------------------------------------------------------------

  async list(
    bucket: string,
    options: { prefix: string; cursor: string | null; limit: number; recursive?: boolean },
  ): Promise<AgentStorageListing> {
    const page = await this.s3((c) =>
      c.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: options.prefix,
          Delimiter: options.recursive ? undefined : '/',
          MaxKeys: options.limit,
          ContinuationToken: options.cursor ?? undefined,
        }),
      ),
    );
    return {
      prefixes: (page.CommonPrefixes ?? []).map((p) => p.Prefix!),
      objects: (page.Contents ?? [])
        // The folder marker of the listed prefix itself is not a file.
        .filter((object) => object.Key !== options.prefix)
        .map((object) => ({
          key: object.Key!,
          size: object.Size ?? 0,
          lastModified: (object.LastModified ?? new Date(0)).toISOString(),
          etag: object.ETag ?? null,
        })),
      nextCursor: page.IsTruncated ? (page.NextContinuationToken ?? null) : null,
    };
  }

  async head(
    bucket: string,
    key: string,
  ): Promise<{ size: number; contentType: string | null; owner: string | null; etag: string | null } | null> {
    try {
      const result = await this.s3((c) => c.send(new HeadObjectCommand({ Bucket: bucket, Key: key })));
      return { size: result.ContentLength ?? 0, contentType: result.ContentType ?? null, owner: result.Metadata?.['spx-owner'] ?? null, etag: result.ETag ?? null };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    await this.s3((c) => c.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })));
  }

  async copyObject(bucket: string, from: string, to: string, owner?: string | null): Promise<void> {
    const source = owner !== undefined ? await this.head(bucket, from) : null;
    await this.s3((c) =>
      c.send(
        new CopyObjectCommand({
          Bucket: bucket,
          Key: to,
          CopySource: `${bucket}/${encodeURIComponent(from).replace(/%2F/g, '/')}`,
          ...(owner !== undefined ? { MetadataDirective: 'REPLACE' as const, Metadata: owner ? { 'spx-owner': owner } : {}, ContentType: source?.contentType ?? 'application/octet-stream' } : {}),
        }),
      ),
    );
  }

  async putEmptyObject(bucket: string, key: string, owner?: string | null, contentType?: string): Promise<void> {
    await this.s3((c) => c.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: '', Metadata: owner ? { 'spx-owner': owner } : {}, ContentType: contentType })));
  }

  async getObject(bucket: string, key: string, range?: string) {
    try {
      const result = await this.s3((c) => c.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: range })));
      return {
        contentRange: result.ContentRange ?? null,
        body: result.Body as Readable,
        size: result.ContentLength ?? null,
        contentType: result.ContentType ?? null,
        etag: result.ETag ?? null,
      };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  // --- presigned URLs and multipart ---------------------------------------------------------------

  async presign(
    bucket: string,
    input: {
      method: 'GET' | 'PUT';
      key: string;
      expiresInSeconds: number;
      contentType?: string;
      contentLength?: number;
      downloadName?: string;
    },
  ): Promise<AgentPresigned> {
    const client = await this.signer();
    if (input.method === 'GET') {
      const url = await getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: bucket,
          Key: input.key,
          ResponseContentDisposition: input.downloadName
            ? `attachment; filename="${input.downloadName.replace(/[^\w.\- ]/g, '_')}"`
            : undefined,
        }),
        { expiresIn: input.expiresInSeconds },
      );
      return { url, method: 'GET', headers: {}, expiresInSeconds: input.expiresInSeconds };
    }
    const headers: Record<string, string> = {};
    const signed = new Set<string>();
    if (input.contentType) {
      headers['content-type'] = input.contentType;
      signed.add('content-type');
    }
    if (input.contentLength !== undefined) {
      headers['content-length'] = String(input.contentLength);
      signed.add('content-length');
    }
    const url = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: bucket,
        Key: input.key,
        ContentType: input.contentType,
        ContentLength: input.contentLength,
      }),
      { expiresIn: input.expiresInSeconds, signableHeaders: signed, unhoistableHeaders: signed },
    );
    return { url, method: 'PUT', headers, expiresInSeconds: input.expiresInSeconds };
  }

  async createMultipart(
    bucket: string,
    key: string,
    contentType: string | null,
    owner?: string | null,
  ): Promise<{ uploadId: string }> {
    const result = await this.s3((c) =>
      c.send(
        new CreateMultipartUploadCommand({
          Bucket: bucket,
          Key: key,
          ContentType: contentType ?? undefined,
          Metadata: owner ? { 'spx-owner': owner } : {},
        }),
      ),
    );
    return { uploadId: result.UploadId! };
  }

  async uploadPart(bucket: string, key: string, uploadId: string, part: number, body: Readable, size: number) {
    const result = await this.s3((c) => c.send(new UploadPartCommand({ Bucket: bucket, Key: key, UploadId: uploadId, PartNumber: part, Body: body, ContentLength: size })));
    return { etag: result.ETag! };
  }

  async presignParts(
    bucket: string,
    key: string,
    uploadId: string,
    parts: { partNumber: number; contentLength: number }[],
    expiresInSeconds: number,
  ): Promise<{ partNumber: number; url: string }[]> {
    const client = await this.signer();
    const out: { partNumber: number; url: string }[] = [];
    for (const part of parts) {
      const signed = new Set(['content-length']);
      out.push({
        partNumber: part.partNumber,
        url: await getSignedUrl(
          client,
          new UploadPartCommand({
            Bucket: bucket,
            Key: key,
            UploadId: uploadId,
            PartNumber: part.partNumber,
            ContentLength: part.contentLength,
          }),
          { expiresIn: expiresInSeconds, signableHeaders: signed, unhoistableHeaders: signed },
        ),
      });
    }
    return out;
  }

  async completeMultipart(
    bucket: string,
    key: string,
    uploadId: string,
    parts: { partNumber: number; etag: string }[],
  ): Promise<void> {
    await this.s3((c) =>
      c.send(
        new CompleteMultipartUploadCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: parts
              .sort((a, b) => a.partNumber - b.partNumber)
              .map((part) => ({ PartNumber: part.partNumber, ETag: part.etag })),
          },
        }),
      ),
    );
  }

  async abortMultipart(bucket: string, key: string, uploadId: string): Promise<void> {
    await this.s3((c) =>
      c.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId })),
    ).catch((error: unknown) => { if (!isMissing(error)) throw error; });
  }
}
