import { projectQuota } from '@pg-pilot/types';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  BUCKET_NAME_PATTERN,
  mimeAllowed,
  STORAGE,
  storageVerdict,
  validStoragePath,
  type StorageIdentity,
  type StorageOperation,
} from '@pg-pilot/types';
import { encodeAgentStream, signAgentRequest } from '@pg-pilot/types/agent-signing';
import { signHs256, verifyHs256 } from '@pg-pilot/types/project-keys';
import { AgentClient } from './agent';
import { cachedAuthenticate, extractToken, type Principal } from './auth';
import type { DirectoryLike, ProjectInfo, StorageBucketInfo } from './directory';
import type { GatewayEnv } from './env';
import { corsOrigin, hitAll, type Metrics } from './limits';

class StorageFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
function fail(status: number, code: string, message: string): never {
  throw new StorageFailure(status, code, message);
}
const pathSchema = z.string().refine((path) => validStoragePath(path), 'Invalid object path');
const startSchema = z
  .object({
    path: pathSchema,
    size: z.number().int().min(0).max(STORAGE.maxObjectBytes),
    contentType: z.string().min(1).max(200).default('application/octet-stream'),
    upsert: z.boolean().default(false),
    partSize: z
      .number()
      .int()
      .min(5 * 1024 ** 2)
      .max(64 * 1024 ** 2)
      .default(STORAGE.partSizeBytes),
  })
  .strict();
type Head = {
  size: number;
  owner?: string | null;
  contentType?: string | null;
  etag?: string | null;
};
type Part = { partNumber: number; etag: string };
interface Session {
  id: string;
  ref: string;
  projectId: string;
  bucket: StorageBucketInfo;
  agentUrl: string;
  path: string;
  size: number;
  contentType: string;
  owner: string | null;
  identity: StorageIdentity;
  identityId: string;
  version: string;
  uploadId: string;
  partSize: number;
  parts: Part[];
  expires: number;
  reserved: number;
  lock: string;
  completed?: boolean;
}
const version = (p: ProjectInfo) => createHash('sha256').update(p.jwtSecret).digest('hex');
const identityOf = (p: Principal): StorageIdentity => ({
  role: p.role,
  sub: typeof p.claims.sub === 'string' ? p.claims.sub : undefined,
});
const identityId = (p: Principal) => `${p.role}:${p.claims.sub ?? p.keyId}`;
const sessionKey = (id: string) => `sg:session:${id}`;
const lockKey = (bucket: StorageBucketInfo, path: string) =>
  `sg:lock:${bucket.id}:${createHash('sha256').update(path).digest('hex')}`;
const RESERVE = `
 if redis.call('EXISTS',KEYS[3]) == 1 then return -1 end
 if redis.call('SCARD',KEYS[5]) >= tonumber(ARGV[8]) then return -2 end
 if tonumber(redis.call('GET',KEYS[1]) or '0')+tonumber(ARGV[1])+tonumber(ARGV[2]) > tonumber(ARGV[4]) then return -3 end
 if tonumber(redis.call('GET',KEYS[2]) or '0')+tonumber(ARGV[1])+tonumber(ARGV[3]) > tonumber(ARGV[5]) then return -3 end
 redis.call('SET',KEYS[3],ARGV[6],'EX',ARGV[7]); redis.call('SADD',KEYS[4],ARGV[6]); redis.call('SADD',KEYS[5],ARGV[6])
 redis.call('EXPIRE',KEYS[4],ARGV[7]);redis.call('EXPIRE',KEYS[5],ARGV[7]);
 for i=1,2 do redis.call('INCRBY',KEYS[i],ARGV[1]);redis.call('EXPIRE',KEYS[i],ARGV[7]) end
 return 1`;
const RELEASE = `
 redis.call('SREM',KEYS[5],ARGV[2])
 if redis.call('GET',KEYS[3]) == ARGV[2] then redis.call('DEL',KEYS[3]) end
 if redis.call('SREM',KEYS[4],ARGV[2]) == 1 then
 for i=1,2 do local n=redis.call('DECRBY',KEYS[i],ARGV[1]);if n<0 then redis.call('SET',KEYS[i],0,'EX',86400) end end end
 return 1`;

/** Storage policy boundary. Only signed agent calls know engine bucket names. */
export class StorageGateway {
  private readonly agent: AgentClient;
  private readonly sweeper: NodeJS.Timeout;
  constructor(
    private readonly env: GatewayEnv,
    private readonly redis: Redis,
    private readonly directory: DirectoryLike,
    private readonly metrics: Metrics,
  ) {
    this.agent = new AgentClient(env.AGENT_SHARED_SECRET);
    this.sweeper = setInterval(() => void this.sweep().catch(() => undefined), 10000);
    this.sweeper.unref();
  }
  close() {
    clearInterval(this.sweeper);
  }

  private async control<T = Record<string, unknown>>(
    project: Pick<ProjectInfo, 'agentUrl'>,
    bucket: StorageBucketInfo,
    body: object,
  ): Promise<T> {
    try {
      return await this.agent.call<T>(
        project.agentUrl!,
        'POST',
        `/v1/storage/gateway/${bucket.backendName}/control`,
        body,
        this.env.STORAGE_REQUEST_TIMEOUT_MS,
      );
    } catch {
      return fail(503, 'storage_unavailable', 'Storage operation could not complete');
    }
  }
  private async bucket(project: ProjectInfo, name: string) {
    if (!BUCKET_NAME_PATTERN.test(name)) return fail(404, 'not_found', 'Bucket not found');
    const bucket = await this.directory.storageBucket?.(project.projectId, name);
    if (!bucket) return fail(404, 'not_found', 'Bucket not found');
    return bucket;
  }
  private check(
    bucket: StorageBucketInfo,
    identity: StorageIdentity,
    operation: StorageOperation,
    head?: Head | null,
    creating = false,
  ) {
    const verdict = storageVerdict({
      identity,
      operation,
      rule: bucket.policies[operation],
      public: bucket.public,
      owner: head?.owner,
      creating,
    });
    if (!verdict.allowed) fail(403, 'forbidden', verdict.reason);
  }
  private head(project: Pick<ProjectInfo, 'agentUrl'>, bucket: StorageBucketInfo, path: string) {
    return this.control<{ object: Head | null }>(project, bucket, { op: 'head', key: path }).then(
      (result) => result.object,
    );
  }
  private async audit(
    bucket: StorageBucketInfo,
    action: string,
    metadata: Record<string, string | number>,
  ) {
    await this.directory.storageAudit?.(bucket, action, metadata).catch(() => undefined);
  }
  private async json(request: FastifyRequest): Promise<unknown> {
    if (request.body && !(request.body instanceof Readable) && !Buffer.isBuffer(request.body))
      return request.body;
    const chunks: Buffer[] = [];
    let size = 0;
    const source = Buffer.isBuffer(request.body)
      ? Readable.from([request.body])
      : (request.body as Readable);
    if (source)
      for await (const value of source) {
        const chunk = Buffer.from(value);
        size += chunk.length;
        if (size > 65536) fail(413, 'payload_too_large', 'Storage control body exceeds 64 KiB');
        chunks.push(chunk);
      }
    try {
      return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    } catch {
      return fail(400, 'bad_request', 'Invalid JSON body');
    }
  }
  private validateFile(bucket: StorageBucketInfo, size: number, mime: string) {
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > Math.min(STORAGE.maxObjectBytes, bucket.maxFileSizeBytes ?? STORAGE.maxObjectBytes)
    )
      fail(413, 'payload_too_large', 'The file exceeds the bucket file limit');
    if (!mimeAllowed(bucket.allowedMimeTypes, mime))
      fail(415, 'unsupported_media_type', 'This MIME type is not allowed');
  }
  private async used(project: ProjectInfo, bucket: StorageBucketInfo) {
    const names = (await this.directory.storageBuckets?.(project.projectId)) ?? [
      bucket.backendName,
    ];
    const usage = await this.agent.call<Record<string, { bytes: number } | null>>(
      project.agentUrl!,
      'POST',
      '/v1/storage/usage',
      { buckets: names },
    );
    if (Object.values(usage).some((item) => item === null))
      fail(503, 'storage_unavailable', 'Could not verify storage quota');
    return {
      project: Object.values(usage).reduce((n, item) => n + (item?.bytes ?? 0), 0),
      bucket: usage[bucket.backendName]?.bytes ?? 0,
    };
  }
  private keys(session: Pick<Session, 'projectId' | 'bucket' | 'lock'>) {
    return [
      `sg:reserved:p:${session.projectId}`,
      `sg:reserved:b:${session.bucket.id}`,
      session.lock,
      `sg:sessions:${session.projectId}`,
      `sg:active:${session.projectId}`,
    ];
  }
  private async release(session: Session) {
    await this.redis.eval(RELEASE, 5, ...this.keys(session), session.reserved, session.id);
    await this.redis.del(sessionKey(session.id));
    await this.redis.zrem('sg:expires', session.id);
  }
  private async save(session: Session) {
    await this.redis.set(sessionKey(session.id), JSON.stringify(session));
    await this.redis.zadd('sg:expires', session.expires, session.id);
  }
  private async sweep() {
    const ids = await this.redis.zrangebyscore('sg:expires', 0, Date.now(), 'LIMIT', 0, 100);
    for (const id of ids) {
      const raw = await this.redis.get(sessionKey(id));
      if (!raw) {
        await this.redis.zrem('sg:expires', id);
        continue;
      }
      const s = JSON.parse(raw) as Session;
      if (!s.completed && s.uploadId) {
        try {
          await this.control({ agentUrl: s.agentUrl }, s.bucket, {
            op: 'abort',
            key: s.path,
            uploadId: s.uploadId,
          });
        } catch {
          continue;
        }
      }
      await this.release(s);
    }
  }
  private async start(
    project: ProjectInfo,
    bucket: StorageBucketInfo,
    principal: Principal,
    input: z.infer<typeof startSchema>,
  ) {
    this.validateFile(bucket, input.size, input.contentType);
    const old = await this.head(project, bucket, input.path);
    this.check(bucket, identityOf(principal), 'WRITE', old, !old);
    if (old && !input.upsert)
      fail(409, 'object_exists', 'Object already exists; enable upsert to replace it');
    if (Math.ceil(input.size / input.partSize) > STORAGE.maxParts)
      fail(413, 'payload_too_large', 'Too many parts');
    const usage = await this.used(project, bucket);
    const session: Session = {
      id: randomUUID(),
      ref: project.ref,
      projectId: project.projectId,
      bucket,
      agentUrl: project.agentUrl!,
      path: input.path,
      size: input.size,
      contentType: input.contentType,
      owner: old ? (old.owner ?? null) : (identityOf(principal).sub ?? null),
      identity: identityOf(principal),
      identityId: identityId(principal),
      version: version(project),
      uploadId: '',
      partSize: input.partSize,
      parts: [],
      expires: Date.now() + 86400000,
      reserved: Math.max(0, input.size - (old?.size ?? 0)),
      lock: lockKey(bucket, input.path),
    };
    const reserved = Number(
      await this.redis.eval(
        RESERVE,
        5,
        ...this.keys(session),
        session.reserved,
        usage.project,
        usage.bucket,
        projectQuota(project.tier, project.extraQuotaGb).fileLimitBytes,
        bucket.sizeLimitBytes ?? projectQuota(project.tier, project.extraQuotaGb).fileLimitBytes,
        session.id,
        86400,
        project.tier === 'STARTER' ? 20 : 200,
      ),
    );
    if (reserved === -1) fail(409, 'object_busy', 'The object is being modified');
    if (reserved === -2) fail(429, 'upload_limit', 'Too many active uploads');
    if (reserved !== 1) fail(413, 'quota_exceeded', 'Storage quota would be exceeded');
    try {
      await this.save(session);
      if (input.size > 0) {
        const begun = await this.control<{ uploadId: string }>(project, bucket, {
          op: 'start',
          key: session.path,
          owner: session.owner,
          contentType: session.contentType,
        });
        session.uploadId = begun.uploadId;
        await this.save(session);
      }
      return session;
    } catch (error) {
      await this.release(session);
      throw error;
    }
  }
  private async load(
    project: ProjectInfo,
    principal: Principal,
    bucket: StorageBucketInfo,
    id: string,
  ) {
    if (!/^[\da-f-]{36}$/.test(id)) fail(404, 'not_found', 'Upload not found');
    const raw = await this.redis.get(sessionKey(id));
    if (!raw) return fail(404, 'not_found', 'Upload not found');
    const session = JSON.parse(raw) as Session;
    if (
      session.projectId !== project.projectId ||
      session.bucket.id !== bucket.id ||
      session.identityId !== identityId(principal) ||
      session.version !== version(project)
    )
      fail(403, 'forbidden', 'Upload does not belong to this identity');
    if (session.expires < Date.now() || session.completed)
      fail(410, 'upload_expired', 'Upload expired');
    this.validateFile(bucket, session.size, session.contentType);
    const current = await this.head(project, bucket, session.path);
    this.check(bucket, identityOf(principal), 'WRITE', current, !current);
    return session;
  }
  private async part(request: FastifyRequest, session: Session, number: number, single = false) {
    const count = Math.max(1, Math.ceil(session.size / session.partSize));
    if (!Number.isInteger(number) || number < 1 || number > count)
      fail(400, 'bad_request', 'Invalid part number');
    const size = Math.min(session.partSize, session.size - (number - 1) * session.partSize);
    const declared = request.headers['content-length'];
    if (declared && Number(declared) !== size)
      fail(400, 'size_mismatch', 'Part length does not match');
    const meta = Buffer.from(
      JSON.stringify({
        key: session.path,
        uploadId: session.uploadId,
        partNumber: number,
        size,
        abortOnError: single,
      }),
    ).toString('base64url');
    const path = `/v1/storage/gateway/${session.bucket.backendName}/part?meta=${meta}`;
    const signed = signAgentRequest(this.env.AGENT_SHARED_SECRET, {
      method: 'PUT',
      path,
      body: '',
    });
    const input = request.body as Readable;
    const body = Readable.from(
      encodeAgentStream(
        input ?? request.raw,
        this.env.AGENT_SHARED_SECRET,
        signed['x-spx-signature']!,
      ),
    );
    body.on('error', () => undefined);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.env.STORAGE_REQUEST_TIMEOUT_MS);
    request.raw.on('aborted', () => controller.abort());
    try {
      const url = new URL(`${session.agentUrl}${path}`);
      let outgoing!: ReturnType<typeof httpRequest>;
      const response = new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
        outgoing = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
          url,
          {
            method: 'PUT',
            headers: { ...signed, 'content-type': 'application/octet-stream' },
            signal: controller.signal,
          },
          (incoming) => {
            void (async () => {
              const chunks: Buffer[] = [];
              let length = 0;
              for await (const chunk of incoming) {
                length += chunk.length;
                if (length > 65536) throw new Error('Invalid storage response');
                chunks.push(Buffer.from(chunk));
              }
              return { status: incoming.statusCode ?? 502, body: Buffer.concat(chunks) };
            })().then(resolve, reject);
          },
        );
        outgoing.on('error', reject);
      });
      // Native HTTP writable backpressure bounds queued frames even on Node 20.
      const [, received] = await Promise.all([pipeline(body, outgoing), response]);
      if (received.status < 200 || received.status >= 300)
        fail(400, 'upload_failed', 'Upload was interrupted, invalid, or refused by storage');
      const result = JSON.parse(received.body.toString()) as { etag: string };
      if (!result.etag) fail(502, 'invalid_response', 'Storage did not return an ETag');
      // Distinct concurrent parts update one Redis hash atomically, not a lost-update JSON array.
      await this.redis.hset(`sg:parts:${session.id}`, String(number), result.etag);
      await this.redis.expire(`sg:parts:${session.id}`, 86400);
      return { partNumber: number, etag: result.etag };
    } finally {
      clearTimeout(timer);
      body.destroy();
    }
  }
  private async complete(project: ProjectInfo, session: Session) {
    if (session.size === 0)
      await this.control(project, session.bucket, {
        op: 'empty',
        key: session.path,
        owner: session.owner,
        contentType: session.contentType,
      });
    else {
      const manifest = await this.redis.hgetall(`sg:parts:${session.id}`);
      const count = Math.ceil(session.size / session.partSize);
      const parts = Array.from({ length: count }, (_, i) => ({
        partNumber: i + 1,
        etag: manifest[String(i + 1)],
      }));
      if (parts.some((p) => !p.etag))
        fail(400, 'incomplete_upload', 'Not all parts have been uploaded');
      await this.control(project, session.bucket, {
        op: 'complete',
        key: session.path,
        uploadId: session.uploadId,
        parts,
      });
    }
    return this.finish(project, session);
  }
  private async finish(project: ProjectInfo, session: Session) {
    const head = await this.head(project, session.bucket, session.path);
    if (head?.size !== session.size) {
      await this.control(project, session.bucket, { op: 'delete', key: session.path });
      fail(413, 'size_mismatch', 'Completed object size did not match');
    }
    await this.redis.del(`sg:parts:${session.id}`);
    // Keep a short conservative quota reservation while Garage's usage counters settle.
    await this.redis.srem(`sg:active:${session.projectId}`, session.id);
    session.completed = true;
    session.expires = Date.now() + 10000;
    await this.save(session);
    await this.redis.eval(
      "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",
      1,
      session.lock,
      session.id,
    );
    await this.audit(session.bucket, 'storage.object_uploaded', { bytes: session.size });
    return { path: session.path, size: session.size, etag: head.etag ?? null };
  }
  private async abort(project: ProjectInfo, session: Session) {
    if (session.uploadId)
      await this.control(project, session.bucket, {
        op: 'abort',
        key: session.path,
        uploadId: session.uploadId,
      });
    await this.redis.del(`sg:parts:${session.id}`);
    await this.release(session);
    return { aborted: true };
  }
  private async download(
    request: FastifyRequest,
    reply: FastifyReply,
    project: ProjectInfo,
    bucket: StorageBucketInfo,
    path: string,
    head: Head,
  ) {
    if (request.headers.range && !/^bytes=\d*-\d*$/.test(String(request.headers.range)))
      fail(400, 'bad_request', 'Invalid byte range');
    if (request.headers['if-none-match'] === head.etag) return reply.code(304).send();
    reply
      .header('etag', head.etag ?? '')
      .header('cache-control', bucket.public ? 'public, max-age=60' : 'private, no-store');
    if (request.method === 'HEAD')
      return reply
        .header('content-length', head.size)
        .header('content-type', head.contentType ?? 'application/octet-stream')
        .send();
    const agentPath = `/v1/storage/gateway/${bucket.backendName}/download?key=${encodeURIComponent(path)}`;
    const signed = this.agent.signed(project.agentUrl!, 'GET', agentPath);
    const range = typeof request.headers.range === 'string' ? request.headers.range : undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.env.STORAGE_REQUEST_TIMEOUT_MS);
    reply.raw.once('close', () => {
      clearTimeout(timer);
      controller.abort();
    });
    const response = await fetch(signed.url, {
      ...signed.init,
      headers: { ...signed.init.headers, ...(range ? { range } : {}) },
      signal: controller.signal,
    });
    if (!response.ok || !response.body) {
      clearTimeout(timer);
      return fail(response.status === 404 ? 404 : 502, 'download_failed', 'Object download failed');
    }
    for (const name of [
      'content-type',
      'content-length',
      'content-range',
      'etag',
      'accept-ranges',
      'x-content-type-options',
      'content-security-policy',
    ]) {
      const value = response.headers.get(name);
      if (value) reply.header(name, value);
    }
    // Aggregate private reads once per minute, not an audit row per public read.
    if (!bucket.public && (await this.redis.set(`sg:read-audit:${bucket.id}`, '1', 'EX', 60, 'NX')))
      await this.audit(bucket, 'storage.object_downloaded', { aggregationWindowSeconds: 60 });
    return reply.code(response.status).send(Readable.fromWeb(response.body as never));
  }

  async handle(request: FastifyRequest, reply: FastifyReply, project: ProjectInfo, route: string) {
    const started = Date.now();
    try {
      const origin =
        typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
      const cors = corsOrigin(origin, project.dataApi.corsOrigins);
      if (cors) reply.header('access-control-allow-origin', cors).header('vary', 'Origin');
      reply.header(
        'access-control-expose-headers',
        'etag, content-range, x-request-id, retry-after',
      );
      if (request.method === 'OPTIONS') {
        if (cors)
          reply
            .header('access-control-allow-methods', 'GET, HEAD, POST, PUT, DELETE, OPTIONS')
            .header(
              'access-control-allow-headers',
              'apikey, authorization, content-type, x-spernix-client, x-upload-size, x-upsert, range, if-none-match',
            );
        return reply.code(204).send();
      }
      if (project.status !== 'ACTIVE' || !project.agentUrl)
        fail(404, 'not_found', 'Project not found');
      const segments = route.slice('/storage/v1/'.length).split('/');
      const kind = segments.shift()!;
      let name = decodeURIComponent(segments.shift() ?? '');
      let transfer: { bucket: string; from: string; to: string; upsert: boolean } | undefined;
      const transferOp =
        kind === 'object' && (name === 'move' || name === 'copy') && request.method === 'POST'
          ? name
          : null;
      if (transferOp) {
        transfer = z
          .object({
            bucket: z.string(),
            from: pathSchema,
            to: pathSchema,
            upsert: z.boolean().default(false),
          })
          .strict()
          .parse(await this.json(request));
        name = transfer.bucket;
      }
      const bucket = await this.bucket(project, name);
      let principal: Principal | null = null;
      let signedClaims: Record<string, unknown> | null = null;
      const query = new URL(request.url, 'http://gateway').searchParams;
      if (kind === 'signed') {
        signedClaims = verifyHs256(query.get('token') ?? '', project.jwtSecret);
        if (
          !signedClaims ||
          signedClaims.iss !== 'spernix-storage-v1' ||
          signedClaims.role !== 'storage_capability' ||
          signedClaims.ref !== project.ref ||
          signedClaims.bucket !== bucket.id ||
          signedClaims.method !== request.method
        )
          fail(401, 'unauthorized', 'Invalid or expired storage capability');
        const role = signedClaims.grantedRole;
        if (role !== 'anon' && role !== 'authenticated' && role !== 'service_role')
          fail(401, 'unauthorized', 'Invalid capability identity');
        principal = { role, claims: { sub: signedClaims.sub }, keyId: String(signedClaims.keyId) };
      } else {
        const token = extractToken(request.headers);
        principal = token ? cachedAuthenticate(token, project) : null;
      }
      if (!principal) fail(401, 'unauthorized', 'Invalid or missing API key');
      const user = identityOf(principal);
      const rate = await hitAll(this.redis, [
        { key: `storage:p:${project.ref}`, limit: this.env.STORAGE_RATE_LIMIT_PER_PROJECT },
        {
          key: `storage:k:${project.ref}:${principal.keyId}`,
          limit: this.env.STORAGE_RATE_LIMIT_PER_KEY,
        },
      ]);
      if (!rate.allowed)
        return reply
          .code(429)
          .header('retry-after', rate.resetSeconds)
          .send({ code: 'rate_limited', message: 'Too many storage requests' });
      if (transfer && transferOp) {
        const source = await this.head(project, bucket, transfer.from);
        this.check(bucket, user, 'READ', source);
        if (transferOp === 'move') this.check(bucket, user, 'DELETE', source);
        if (!source) fail(404, 'not_found', 'Source object not found');
        if (transfer.from === transfer.to) {
          this.check(bucket, user, 'WRITE', source);
          return reply.send({ path: transfer.to, size: source.size, etag: source.etag ?? null });
        }
        const sourceLock = lockKey(bucket, transfer.from);
        const owner = randomUUID();
        if (!(await this.redis.set(sourceLock, owner, 'EX', 300, 'NX')))
          fail(409, 'object_busy', 'Source object is being modified');
        let session: Session | undefined;
        try {
          session = await this.start(project, bucket, principal, {
            path: transfer.to,
            size: source.size,
            contentType: source.contentType ?? 'application/octet-stream',
            partSize: STORAGE.partSizeBytes,
            upsert: transfer.upsert,
          });
          if (session.uploadId)
            await this.control(project, bucket, {
              op: 'abort',
              key: session.path,
              uploadId: session.uploadId,
            });
          session.uploadId = '';
          if (user.role === 'service_role') session.owner = source.owner ?? null;
          await this.control(project, bucket, {
            op: 'copy',
            from: transfer.from,
            to: transfer.to,
            owner: session.owner,
          });
          const result = await this.finish(project, session);
          if (transferOp === 'move')
            await this.control(project, bucket, { op: 'delete', key: transfer.from });
          return reply.send(result);
        } catch (error) {
          if (session && !session.completed)
            await this.abort(project, session).catch(() => undefined);
          throw error;
        } finally {
          await this.redis.eval(
            "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",
            1,
            sourceLock,
            owner,
          );
        }
      }
      if (kind === 'bucket' && request.method === 'GET') {
        const allowed = (['READ', 'WRITE', 'DELETE', 'LIST'] as const).some(
          (operation) =>
            storageVerdict({
              identity: user,
              operation,
              rule: bucket.policies[operation],
              public: bucket.public,
              owner: user.sub,
              creating: true,
            }).allowed,
        );
        if (!allowed) fail(403, 'forbidden', 'Bucket metadata requires a permitted operation');
        return reply.send({
          name: bucket.name,
          public: bucket.public,
          maxFileSizeBytes: bucket.maxFileSizeBytes,
          allowedMimeTypes: bucket.allowedMimeTypes,
        });
      }
      if (kind === 'list' && request.method === 'POST') {
        const input = z
          .object({
            prefix: z
              .string()
              .refine((v) => validStoragePath(v, true))
              .default(''),
            cursor: z.string().max(2048).nullable().default(null),
            limit: z.number().int().min(1).max(1000).default(100),
            search: z.string().max(200).optional(),
          })
          .strict()
          .parse(await this.json(request));
        const ownerOnly = user.role !== 'service_role' && bucket.policies.LIST === 'OWNER_ONLY';
        this.check(bucket, user, 'LIST', ownerOnly ? { size: 0, owner: user.sub } : null);
        return reply.send(
          await this.control(project, bucket, {
            op: 'list',
            ...input,
            ...(ownerOnly ? { owner: user.sub } : {}),
          }),
        );
      }
      if (kind === 'sign' && request.method === 'POST') {
        const input = z
          .object({
            path: pathSchema,
            method: z.enum(['GET', 'PUT']).default('GET'),
            expiresIn: z.number().int().min(1).max(604800).default(60),
            size: z.number().int().min(0).max(STORAGE.maxObjectBytes).optional(),
            contentType: z.string().min(1).max(200).default('application/octet-stream'),
            upsert: z.boolean().default(false),
          })
          .strict()
          .parse(await this.json(request));
        const head = await this.head(project, bucket, input.path);
        this.check(bucket, user, input.method === 'GET' ? 'READ' : 'WRITE', head, !head);
        if (input.method === 'GET' && !head) fail(404, 'not_found', 'Object not found');
        if (input.method === 'PUT') {
          if (input.size === undefined || input.expiresIn > 3600)
            fail(
              400,
              'bad_request',
              'Upload links require an exact size and expire within one hour',
            );
          this.validateFile(bucket, input.size, input.contentType);
          const used = await this.used(project, bucket);
          const delta = Math.max(0, input.size - (head?.size ?? 0));
          const pending = await this.redis.mget(
            `sg:reserved:p:${project.projectId}`,
            `sg:reserved:b:${bucket.id}`,
          );
          if (
            used.project + delta + Number(pending[0] ?? 0) >
              projectQuota(project.tier, project.extraQuotaGb).fileLimitBytes ||
            used.bucket + delta + Number(pending[1] ?? 0) >
              (bucket.sizeLimitBytes ??
                projectQuota(project.tier, project.extraQuotaGb).fileLimitBytes)
          )
            fail(413, 'quota_exceeded', 'Storage quota would be exceeded');
        }
        const token = signHs256(project.jwtSecret, {
          iss: 'spernix-storage-v1',
          role: 'storage_capability',
          grantedRole: user.role,
          sub: user.sub ?? null,
          keyId: principal.keyId,
          ref: project.ref,
          bucket: bucket.id,
          path: input.path,
          method: input.method,
          size: input.method === 'GET' ? head?.size : input.size,
          etag: input.method === 'GET' ? head?.etag : null,
          mime: input.contentType,
          upsert: input.upsert,
          exp: Math.floor(Date.now() / 1000) + input.expiresIn,
        });
        await this.audit(bucket, 'storage.signed_url_created', {
          method: input.method,
          expiresIn: input.expiresIn,
        });
        const prefix = request.url.split('/storage/v1/')[0];
        return reply.send({
          signedUrl: `${prefix}/storage/v1/signed/${encodeURIComponent(bucket.name)}/${input.path.split('/').map(encodeURIComponent).join('/')}?token=${token}`,
          expiresIn: input.expiresIn,
        });
      }
      if (kind === 'multipart') {
        if (segments[0] === 'start' && request.method === 'POST') {
          const session = await this.start(
            project,
            bucket,
            principal,
            startSchema.parse(await this.json(request)),
          );
          return reply.send({
            uploadId: session.id,
            partSize: session.partSize,
            expiresAt: new Date(session.expires).toISOString(),
            parts: [],
          });
        }
        const session = await this.load(project, principal, bucket, segments[0] ?? '');
        if (request.method === 'GET') {
          const parts = await this.redis.hgetall(`sg:parts:${session.id}`);
          return reply.send({
            uploadId: session.id,
            partSize: session.partSize,
            parts: Object.entries(parts).map(([number, etag]) => ({
              partNumber: Number(number),
              etag,
            })),
          });
        }
        if (request.method === 'PUT')
          return reply.send(await this.part(request, session, Number(segments[1])));
        if (request.method === 'POST' && segments[1] === 'complete')
          return reply.send(await this.complete(project, session));
        if (request.method === 'DELETE') return reply.send(await this.abort(project, session));
      }
      if ((kind === 'object' || kind === 'signed') && segments.length > 0) {
        const path = segments.map(decodeURIComponent).join('/');
        if (!validStoragePath(path)) fail(400, 'invalid_path', 'Invalid object path');
        if (signedClaims && signedClaims.path !== path)
          fail(401, 'unauthorized', 'Capability path mismatch');
        const head = await this.head(project, bucket, path);
        if (request.method === 'GET' || request.method === 'HEAD') {
          this.check(bucket, user, 'READ', head);
          if (!head) fail(404, 'not_found', 'Object not found');
          if (signedClaims && (signedClaims.size !== head.size || signedClaims.etag !== head.etag))
            fail(410, 'object_changed', 'The signed object has changed');
          return await this.download(request, reply, project, bucket, path, head);
        }
        if (
          (kind === 'object' && request.method === 'POST') ||
          (kind === 'signed' && request.method === 'PUT')
        ) {
          const size = signedClaims
            ? Number(signedClaims.size)
            : Number(request.headers['x-upload-size'] ?? request.headers['content-length']);
          const contentType = signedClaims
            ? String(signedClaims.mime)
            : String(request.headers['content-type'] ?? 'application/octet-stream').split(';')[0]!;
          if (signedClaims && request.headers['content-type'] !== contentType)
            fail(415, 'unsupported_media_type', 'Signed MIME type mismatch');
          const session = await this.start(project, bucket, principal, {
            path,
            size,
            contentType,
            upsert: signedClaims
              ? signedClaims.upsert === true
              : request.headers['x-upsert'] === 'true',
            partSize: Math.max(5 * 1024 ** 2, size),
          });
          try {
            if (size > 0) await this.part(request, session, 1, true);
            else {
              const stream = request.body as Readable;
              if (stream)
                for await (const chunk of stream)
                  if (Buffer.byteLength(chunk)) fail(400, 'size_mismatch', 'Expected empty body');
            }
            return reply.send(await this.complete(project, session));
          } catch (error) {
            await this.abort(project, session).catch(() => undefined);
            throw error;
          }
        }
      }
      if (kind === 'object' && request.method === 'DELETE' && segments.length === 0) {
        const input = z
          .object({ paths: z.array(pathSchema).min(1).max(100) })
          .strict()
          .parse(await this.json(request));
        const locks: string[] = [];
        const lockOwner = randomUUID();
        try {
          for (const path of [...new Set(input.paths)].sort()) {
            const key = lockKey(bucket, path);
            if (!(await this.redis.set(key, lockOwner, 'EX', 300, 'NX')))
              fail(409, 'object_busy', 'Object is being modified');
            locks.push(key);
          }
          // Authorize the whole batch before deleting any member.
          for (const path of input.paths)
            this.check(bucket, user, 'DELETE', await this.head(project, bucket, path));
          for (const path of input.paths)
            await this.control(project, bucket, { op: 'delete', key: path });
        } finally {
          for (const key of locks)
            await this.redis.eval(
              "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",
              1,
              key,
              lockOwner,
            );
        }
        await this.audit(bucket, 'storage.object_deleted', { count: input.paths.length });
        return reply.send(input.paths.map((path) => ({ name: path })));
      }
      fail(404, 'not_found', 'Storage route not found');
    } catch (error) {
      if (error instanceof StorageFailure)
        return reply.code(error.status).send({ code: error.code, message: error.message });
      if (error instanceof z.ZodError || error instanceof URIError)
        return reply.code(400).send({ code: 'bad_request', message: 'Invalid storage request' });
      return reply
        .code(503)
        .send({ code: 'storage_unavailable', message: 'Storage is temporarily unavailable' });
    } finally {
      this.metrics.record(project.ref, 'storage', reply.statusCode, Date.now() - started);
    }
  }
}
