import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';

/** Where backups live: "an S3 endpoint". MinIO in development, any S3 in production. */
export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle: boolean;
}

/** Objects are written under tmp/ first and moved to their final key when complete. */
export const TEMP_PREFIX = 'tmp/';

export const backupKey = (projectRef: string, backupId: string) =>
  `backups/${projectRef}/${backupId}`;
export const exportKey = (projectRef: string, exportId: string) =>
  `exports/${projectRef}/${exportId}`;

export interface StoredObject {
  key: string;
  size: number;
  lastModified: Date;
}

export class ObjectStore {
  private readonly client: S3Client;
  readonly bucket: string;

  constructor(config: S3Config) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: config.forcePathStyle,
      credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey },
    });
  }

  /** Creates the bucket when it does not exist (development). */
  async ensureBucket(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      await this.client
        .send(new CreateBucketCommand({ Bucket: this.bucket }))
        .catch((error: { name?: string }) => {
          if (error.name !== 'BucketAlreadyOwnedByYou' && error.name !== 'BucketAlreadyExists')
            throw error;
        });
    }
  }

  /**
   * Streams `body` to `key` through a temporary key, then moves it into place, so a failed or
   * interrupted upload never leaves a half-written object at the final key. Memory use is a
   * few multipart parts, whatever the size.
   */
  async put(key: string, body: Readable, signal?: AbortSignal): Promise<void> {
    const temp = `${TEMP_PREFIX}${key}.${randomBytes(6).toString('hex')}`;
    const upload = new Upload({
      client: this.client,
      params: { Bucket: this.bucket, Key: temp, Body: body },
      queueSize: 2,
      partSize: 8 * 1024 * 1024,
      leavePartsOnError: false,
    });
    signal?.addEventListener('abort', () => void upload.abort().catch(() => undefined), {
      once: true,
    });
    try {
      await upload.done();
      await this.client.send(
        new CopyObjectCommand({
          Bucket: this.bucket,
          Key: key,
          CopySource: `${this.bucket}/${encodeURIComponent(temp).replace(/%2F/g, '/')}`,
        }),
      );
    } finally {
      await this.delete(temp).catch(() => undefined);
    }
  }

  async get(key: string, range?: string): Promise<Readable> {
    const result = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: range }),
    );
    return result.Body as Readable;
  }

  async head(key: string): Promise<{ size: number } | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return { size: result.ContentLength ?? 0 };
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async list(prefix: string): Promise<StoredObject[]> {
    const out: StoredObject[] = [];
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      for (const item of page.Contents ?? []) {
        out.push({
          key: item.Key!,
          size: item.Size ?? 0,
          lastModified: item.LastModified ?? new Date(0),
        });
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return out;
  }

  /** Removes abandoned temporary objects older than `olderThanMs`. Returns how many. */
  async sweepTemp(olderThanMs = 60 * 60_000, now = Date.now()): Promise<number> {
    const cutoff = now - olderThanMs;
    let removed = 0;
    for (const object of await this.list(TEMP_PREFIX)) {
      if (object.lastModified.getTime() < cutoff) {
        await this.delete(object.key);
        removed++;
      }
    }
    return removed;
  }

  destroy(): void {
    this.client.destroy();
  }
}
