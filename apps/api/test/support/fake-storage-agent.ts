import { randomBytes } from 'node:crypto';
import type {
  AgentBucketUsage,
  AgentPresigned,
  AgentStorageHealth,
  AgentStorageKey,
  AgentStorageListing,
  StorageKeyPermission,
} from '@pg-pilot/types';
import { AgentRequestError } from '../../src/agent/agent-client';
import type { StorageAgent } from '../../src/storage/storage-agent';

interface FakeObject {
  owner?: string | null;
  size: number;
  contentType: string | null;
  lastModified: Date;
}
interface FakeBucket {
  quota: number | null;
  public: boolean;
  cors: string[];
  objects: Map<string, FakeObject>;
  uploads: Map<string, { key: string }>;
}

const notFound = (what: string) =>
  new AgentRequestError('rejected', `${what} not found`, 404, 'not_found');

/**
 * An in-memory stand-in for the agent's storage endpoints. It also plays the engine for the
 * checks the API relies on: `engineUpload` refuses writes over the bucket quota the way Garage
 * does, and keys only see the buckets they were granted.
 */
export class FakeStorageAgent implements Pick<StorageAgent, keyof StorageAgent> {
  readonly buckets = new Map<string, FakeBucket>();
  readonly keys = new Map<string, { name: string; grants: Map<string, StorageKeyPermission> }>();
  readonly calls: { op: string; args: unknown[] }[] = [];
  failNext: string | null = null;

  private record(op: string, ...args: unknown[]) {
    this.calls.push({ op, args });
    if (this.failNext === op) {
      this.failNext = null;
      throw new AgentRequestError('unreachable', 'The agent is not reachable');
    }
  }
  private bucket(name: string): FakeBucket {
    const found = this.buckets.get(name);
    if (!found) throw notFound('Bucket');
    return found;
  }

  // --- engine behaviour used by tests ----------------------------------------------------------

  /** What a PUT to a presigned URL does in the engine. Returns false when the quota refuses it. */
  engineUpload(
    name: string,
    key: string,
    size: number,
    contentType: string | null = null,
    owner?: string,
  ): boolean {
    const bucket = this.bucket(name);
    const current = this.sizeOf(bucket) - (bucket.objects.get(key)?.size ?? 0);
    if (bucket.quota !== null && current + size > bucket.quota) return false;
    bucket.objects.set(key, { size, contentType, owner, lastModified: new Date() });
    return true;
  }

  /** Whether a key may read/write a bucket (the engine's per-key grants). */
  keyCan(accessKeyId: string, name: string, action: 'read' | 'write'): boolean {
    const grant = this.keys.get(accessKeyId)?.grants.get(name);
    if (!grant) return false;
    return action === 'read' || grant === 'READ_WRITE';
  }

  private sizeOf(bucket: FakeBucket) {
    return [...bucket.objects.values()].reduce((sum, object) => sum + object.size, 0);
  }

  // --- StorageAgent ------------------------------------------------------------------------------

  async health(): Promise<AgentStorageHealth> {
    return { ok: true, engine: 'fake', version: '0' };
  }

  async createBucket(
    _url: string,
    name: string,
    body: { quotaBytes: number | null; corsOrigins: string[] },
  ) {
    this.record('createBucket', name, body);
    if (!this.buckets.has(name)) {
      this.buckets.set(name, {
        quota: body.quotaBytes,
        public: false,
        cors: body.corsOrigins,
        objects: new Map(),
        uploads: new Map(),
      });
    }
    return { created: true as const };
  }

  async deleteBucket(_url: string, name: string) {
    this.record('deleteBucket', name);
    const bucket = this.buckets.get(name);
    this.buckets.delete(name);
    for (const key of this.keys.values()) key.grants.delete(name);
    return { deletedObjects: bucket?.objects.size ?? 0 };
  }

  async setQuota(_url: string, name: string, quotaBytes: number | null) {
    this.record('setQuota', name, quotaBytes);
    this.bucket(name).quota = quotaBytes;
    return { ok: true as const };
  }

  async setPublic(_url: string, name: string, isPublic: boolean) {
    this.record('setPublic', name, isPublic);
    this.bucket(name).public = isPublic;
    return { public: isPublic };
  }

  async setCors(_url: string, name: string, corsOrigins: string[]) {
    this.record('setCors', name, corsOrigins);
    this.bucket(name).cors = corsOrigins;
    return { ok: true as const };
  }

  async usage(_url: string, names: string[]): Promise<Record<string, AgentBucketUsage | null>> {
    this.record('usage', names);
    return Object.fromEntries(
      names.map((name) => {
        const bucket = this.buckets.get(name);
        return [name, bucket ? { bytes: this.sizeOf(bucket), objects: bucket.objects.size } : null];
      }),
    );
  }

  async createKey(
    _url: string,
    name: string,
    grants: { bucket: string; permission: StorageKeyPermission }[],
  ): Promise<AgentStorageKey> {
    this.record('createKey', name, grants);
    const accessKeyId = `GK${randomBytes(12).toString('hex')}`;
    this.keys.set(accessKeyId, {
      name,
      grants: new Map(grants.map((grant) => [grant.bucket, grant.permission])),
    });
    return { accessKeyId, secretAccessKey: randomBytes(32).toString('hex') };
  }

  async grant(
    _url: string,
    accessKeyId: string,
    grant: { bucket: string; permission: StorageKeyPermission },
  ) {
    this.record('grant', accessKeyId, grant);
    const key = this.keys.get(accessKeyId);
    if (!key) throw notFound('Key');
    key.grants.set(grant.bucket, grant.permission);
    return { ok: true as const };
  }

  async revokeGrant(_url: string, accessKeyId: string, bucket: string) {
    this.record('revokeGrant', accessKeyId, bucket);
    this.keys.get(accessKeyId)?.grants.delete(bucket);
    return { ok: true as const };
  }

  async deleteKey(_url: string, accessKeyId: string) {
    this.record('deleteKey', accessKeyId);
    this.keys.delete(accessKeyId);
    return { deleted: true as const };
  }

  async list(
    _url: string,
    name: string,
    query: { prefix: string; cursor: string | null; limit: number },
  ): Promise<AgentStorageListing> {
    this.record('list', name, query);
    const bucket = this.bucket(name);
    const prefixes = new Set<string>();
    const objects: AgentStorageListing['objects'] = [];
    for (const [key, object] of [...bucket.objects.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (!key.startsWith(query.prefix) || key === query.prefix) continue;
      const rest = key.slice(query.prefix.length);
      const slash = rest.indexOf('/');
      if (slash >= 0) prefixes.add(query.prefix + rest.slice(0, slash + 1));
      else {
        objects.push({
          key,
          size: object.size,
          lastModified: object.lastModified.toISOString(),
          etag: '"fake"',
        });
      }
    }
    const start = query.cursor ? Number(query.cursor) : 0;
    const page = objects.slice(start, start + query.limit);
    return {
      prefixes: start === 0 ? [...prefixes] : [],
      objects: page,
      nextCursor: start + query.limit < objects.length ? String(start + query.limit) : null,
    };
  }

  async head(_url: string, name: string, key: string) {
    this.record('head', name, key);
    const object = this.bucket(name).objects.get(key);
    if (!object) throw notFound('Object');
    return { size: object.size, contentType: object.contentType, owner: object.owner };
  }

  async deleteObject(_url: string, name: string, key: string) {
    this.record('deleteObject', name, key);
    this.bucket(name).objects.delete(key);
    return { deleted: true as const };
  }

  async copy(_url: string, name: string, from: string, to: string) {
    this.record('copy', name, from, to);
    const bucket = this.bucket(name);
    const object = bucket.objects.get(from);
    if (!object) throw notFound('Object');
    bucket.objects.set(to, { ...object });
    return { copied: true as const };
  }

  async folder(_url: string, name: string, prefix: string) {
    this.record('folder', name, prefix);
    this.bucket(name).objects.set(prefix, { size: 0, contentType: null, lastModified: new Date() });
    return { created: true as const };
  }

  async presign(
    _url: string,
    name: string,
    body: Parameters<StorageAgent['presign']>[2],
  ): Promise<AgentPresigned> {
    this.record('presign', name, body);
    this.bucket(name);
    const headers: Record<string, string> = {};
    if (body.contentType) headers['content-type'] = body.contentType;
    if (body.contentLength !== undefined) headers['content-length'] = String(body.contentLength);
    return {
      url: `http://fake-storage.test/${name}/${body.key}?X-Amz-Expires=${body.expiresInSeconds}&sig=${randomBytes(4).toString('hex')}`,
      method: body.method,
      headers,
      expiresInSeconds: body.expiresInSeconds,
    };
  }

  async startMultipart(_url: string, name: string, key: string) {
    this.record('startMultipart', name, key);
    const uploadId = randomBytes(8).toString('hex');
    this.bucket(name).uploads.set(uploadId, { key });
    return { uploadId };
  }

  async partUrls(_url: string, name: string, body: Parameters<StorageAgent['partUrls']>[2]) {
    this.record('partUrls', name, body);
    return {
      parts: body.parts.map((part) => ({
        partNumber: part.partNumber,
        url: `http://fake-storage.test/${name}/${body.key}?partNumber=${part.partNumber}&uploadId=${body.uploadId}`,
      })),
    };
  }

  async completeMultipart(
    _url: string,
    name: string,
    body: Parameters<StorageAgent['completeMultipart']>[2],
  ) {
    this.record('completeMultipart', name, body);
    const bucket = this.bucket(name);
    if (!bucket.uploads.has(body.uploadId)) throw notFound('Upload');
    bucket.uploads.delete(body.uploadId);
    const size = this.pendingSizes.get(body.uploadId) ?? 100 * 1024 * 1024;
    bucket.objects.set(body.key, { size, contentType: null, lastModified: new Date() });
    return { completed: true as const };
  }

  /** Size a completed multipart upload will have (tests set it per upload id). */
  readonly pendingSizes = new Map<string, number>();

  async abortMultipart(_url: string, name: string, body: { key: string; uploadId: string }) {
    this.record('abortMultipart', name, body);
    this.bucket(name).uploads.delete(body.uploadId);
    return { aborted: true as const };
  }
}
