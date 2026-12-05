/**
 * Docker integration tests for object storage: a real Garage container started by the agent
 * code (own name, volume and loopback ports so it never touches the development engine).
 *   RUN_DOCKER_TESTS=1 pnpm --filter @pg-pilot/agent test:docker storage
 */
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { AgentConfigModule } from '../config/config.module';
import { validateEnv } from '../config/env';
import { DockerService } from '../docker/docker.service';
import { GarageEngine } from './garage-engine.service';
import { bucketNameSchema } from './schemas';
import { STORAGE_DRIVER, type StorageDriver } from './storage-driver';
import { StorageController } from './storage.controller';
import { StorageModule } from './storage.module';

const describeDocker = process.env.RUN_DOCKER_TESTS === '1' ? describe : describe.skip;

const suffix = randomBytes(3).toString('hex');
const bucketName = (tag: string) => `spx-${suffix}${tag}abcdefghijklm-${randomBytes(4).toString('hex')}`;
const MB = 1024 * 1024;

describeDocker('object storage against a real Garage container', () => {
  it('stores owner metadata in invisible multipart uploads and serves exact Range bytes', async () => {
    const bucket = await newBucket('owners');
    const bytes = Buffer.from('hello owner stream');
    const upload = await driver.createMultipart(bucket, 'nested/owned.txt', 'text/plain', 'user-a');
    expect(await driver.head(bucket, 'nested/owned.txt')).toBeNull();
    const part = await driver.uploadPart(bucket, 'nested/owned.txt', upload.uploadId, 1, Readable.from([bytes]), bytes.length);
    await driver.completeMultipart(bucket, 'nested/owned.txt', upload.uploadId, [{ partNumber: 1, etag: part.etag }]);
    expect(await driver.head(bucket, 'nested/owned.txt')).toMatchObject({ size: bytes.length, owner: 'user-a' });
    const object = await driver.getObject(bucket, 'nested/owned.txt', 'bytes=0-4');
    const chunks: Buffer[] = []; for await (const chunk of object!.body) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString()).toBe('hello');
    await driver.copyObject(bucket, 'nested/owned.txt', 'copy.txt', 'user-b');
    expect((await driver.head(bucket, 'copy.txt'))?.owner).toBe('user-b');
  });
  let driver: StorageDriver;
  let engine: GarageEngine;
  let controller: StorageController;
  const buckets: string[] = [];
  const keys: string[] = [];

  const clientFor = (key: { accessKeyId: string; secretAccessKey: string }) =>
    new S3Client({
      endpoint: engine.internalEndpoint,
      region: engine.region,
      forcePathStyle: true,
      credentials: key,
    });

  async function newBucket(tag: string, quotaBytes: number | null = null, cors: string[] = []) {
    const name = bucketName(tag);
    await driver.createBucket(name, { quotaBytes, corsOrigins: cors });
    buckets.push(name);
    return name;
  }

  const errorOf = async (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: { name?: string; $metadata?: { httpStatusCode?: number } }) => error,
    );

  beforeAll(async () => {
    const fromFile = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
    const env = validateEnv({
      ...fromFile,
      ...process.env,
      NODE_ENV: 'test',
      STORAGE_CONTAINER_NAME: `spernix-test-storage-${suffix}`,
      STORAGE_S3_PORT: String(40_000 + Math.floor(Math.random() * 2000)),
      STORAGE_ADMIN_PORT: String(42_100 + Math.floor(Math.random() * 2000)),
    });
    const moduleRef = await Test.createTestingModule({
      imports: [AgentConfigModule.forRoot(env), StorageModule],
    }).compile();
    await moduleRef.init();
    driver = moduleRef.get(STORAGE_DRIVER);
    engine = moduleRef.get(GarageEngine);
    controller = moduleRef.get(StorageController);
    await engine.ensureRunning();
  }, 240_000);

  afterAll(async () => {
    for (const key of keys) await driver.deleteKey(key).catch(() => undefined);
    for (const bucket of buckets) await driver.deleteBucket(bucket).catch(() => undefined);
    await engine?.destroy(true).catch(() => undefined);
  }, 120_000);

  it('is healthy, listens on loopback only and reports its version', async () => {
    const health = await driver.health();
    expect(health).toMatchObject({ ok: true, engine: 'garage', version: 'v2.1.0' });
    const info = await (engine as unknown as { docker: DockerService }).docker.inspect(
      engine.containerName,
    );
    const hostIps = Object.values(info.HostConfig.PortBindings ?? {}).flatMap((bindings) =>
      (bindings as { HostIp: string }[]).map((binding) => binding.HostIp),
    );
    expect(hostIps.length).toBeGreaterThan(0);
    expect(hostIps.every((ip) => ip === '127.0.0.1')).toBe(true);
    expect(info.HostConfig.ReadonlyRootfs).toBe(true);
    expect(info.Config.Image).toBe('dxflrs/garage:v2.1.0');
    expect(info.HostConfig.Binds?.[0]).toContain(`${engine.containerName}-data`);
  });

  it('uploads through a presigned URL and downloads through another', async () => {
    const bucket = await newBucket('a');
    const body = Buffer.from('hello presigned world');
    const put = await driver.presign(bucket, {
      method: 'PUT',
      key: 'docs/hello.txt',
      expiresInSeconds: 60,
      contentType: 'text/plain',
      contentLength: body.length,
    });
    expect(put.url.startsWith(engine.publicEndpoint)).toBe(true);
    const uploaded = await fetch(put.url, {
      method: 'PUT',
      headers: { 'content-type': 'text/plain' },
      body,
    });
    expect(uploaded.status === 200 ? '' : await uploaded.text()).toBe('');

    const get = await driver.presign(bucket, {
      method: 'GET',
      key: 'docs/hello.txt',
      expiresInSeconds: 60,
      downloadName: 'hello.txt',
    });
    const downloaded = await fetch(get.url);
    expect(downloaded.status).toBe(200);
    expect(Buffer.from(await downloaded.arrayBuffer()).equals(body)).toBe(true);
    expect(downloaded.headers.get('content-disposition')).toContain('hello.txt');

    const listing = await driver.list(bucket, { prefix: '', cursor: null, limit: 100 });
    expect(listing.prefixes).toEqual(['docs/']);
    const inside = await driver.list(bucket, { prefix: 'docs/', cursor: null, limit: 100 });
    expect(inside.objects.map((o) => [o.key, o.size])).toEqual([['docs/hello.txt', body.length]]);
    expect((await driver.usage(bucket)).objects).toBe(1);
  });

  it('refuses an upload whose size differs from the signed Content-Length', async () => {
    const bucket = await newBucket('b');
    const put = await driver.presign(bucket, {
      method: 'PUT',
      key: 'sized.bin',
      expiresInSeconds: 60,
      contentLength: 10,
    });
    const tooBig = await fetch(put.url, { method: 'PUT', body: Buffer.alloc(20) });
    expect(tooBig.status).toBeGreaterThanOrEqual(400);
    expect(await driver.head(bucket, 'sized.bin')).toBeNull();
  });

  it('enforces the quota in the engine: an upload that would exceed it is refused', async () => {
    const bucket = await newBucket('q', 2 * MB);
    const key = await driver.createKey('quota-key', [{ bucket, permission: 'READ_WRITE' }]);
    keys.push(key.accessKeyId);
    const client = clientFor(key);
    await client.send(
      new PutObjectCommand({ Bucket: bucket, Key: 'ok.bin', Body: Buffer.alloc(MB) }),
    );
    const refused = await errorOf(
      client.send(new PutObjectCommand({ Bucket: bucket, Key: 'big.bin', Body: Buffer.alloc(2 * MB) })),
    );
    expect(refused?.$metadata?.httpStatusCode).toBe(403);
    expect(await driver.head(bucket, 'big.bin')).toBeNull();
    // Raising the quota lets it through; lowering it to the current size stops further writes.
    await driver.setQuota(bucket, 8 * MB);
    await client.send(
      new PutObjectCommand({ Bucket: bucket, Key: 'big.bin', Body: Buffer.alloc(2 * MB) }),
    );
    await driver.setQuota(bucket, 3 * MB);
    const stopped = await errorOf(
      client.send(new PutObjectCommand({ Bucket: bucket, Key: 'more.bin', Body: Buffer.alloc(MB) })),
    );
    expect(stopped?.$metadata?.httpStatusCode).toBe(403);
  });

  it('a scoped key reaches only its bucket and gets AccessDenied on another', async () => {
    const mine = await newBucket('m');
    const other = await newBucket('o');
    await driver.presign(other, { method: 'GET', key: 'x', expiresInSeconds: 10 });
    const client = clientFor(await adminLike());
    await client.send(new PutObjectCommand({ Bucket: other, Key: 'secret.txt', Body: 'other project' }));

    const key = await driver.createKey('scoped', [{ bucket: mine, permission: 'READ_WRITE' }]);
    keys.push(key.accessKeyId);
    const scoped = clientFor(key);
    await scoped.send(new PutObjectCommand({ Bucket: mine, Key: 'a.txt', Body: 'mine' }));
    const listed = await scoped.send(new ListObjectsV2Command({ Bucket: mine }));
    expect(listed.Contents?.map((c) => c.Key)).toEqual(['a.txt']);

    const read = await errorOf(scoped.send(new GetObjectCommand({ Bucket: other, Key: 'secret.txt' })));
    expect(read?.name).toBe('AccessDenied');
    const list = await errorOf(scoped.send(new ListObjectsV2Command({ Bucket: other })));
    expect(list?.name).toBe('AccessDenied');
    const write = await errorOf(
      scoped.send(new PutObjectCommand({ Bucket: other, Key: 'x', Body: 'x' })),
    );
    expect(write?.name).toBe('AccessDenied');
  });

  it('a read-only key cannot write, and a later grant works on a new bucket', async () => {
    const first = await newBucket('r');
    const key = await driver.createKey('ro', [{ bucket: first, permission: 'READ_ONLY' }]);
    keys.push(key.accessKeyId);
    const client = clientFor(key);
    const denied = await errorOf(
      client.send(new PutObjectCommand({ Bucket: first, Key: 'x', Body: 'x' })),
    );
    expect(denied?.name).toBe('AccessDenied');
    const second = await newBucket('s');
    await driver.grantKey(key.accessKeyId, { bucket: second, permission: 'READ_ONLY' });
    await clientFor(await adminLike()).send(
      new PutObjectCommand({ Bucket: second, Key: 'seen.txt', Body: 'visible' }),
    );
    const got = await client.send(new GetObjectCommand({ Bucket: second, Key: 'seen.txt' }));
    expect(await got.Body!.transformToString()).toBe('visible');
    await driver.revokeGrant(key.accessKeyId, second);
    const revokedGrant = await errorOf(
      client.send(new GetObjectCommand({ Bucket: second, Key: 'seen.txt' })),
    );
    expect(revokedGrant?.name).toBe('AccessDenied');
  });

  it('a revoked (deleted) key stops working', async () => {
    const bucket = await newBucket('k');
    const key = await driver.createKey('temp', [{ bucket, permission: 'READ_WRITE' }]);
    const client = clientFor(key);
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: 'a', Body: 'a' }));
    await driver.deleteKey(key.accessKeyId);
    const after = await errorOf(client.send(new GetObjectCommand({ Bucket: bucket, Key: 'a' })));
    expect(after).not.toBeNull();
    expect([403, 400]).toContain(after?.$metadata?.httpStatusCode);
  });

  it('serves a public bucket and hides a private one', async () => {
    const publicBucket = await newBucket('p');
    const privateBucket = await newBucket('v');
    for (const bucket of [publicBucket, privateBucket]) {
      const put = await driver.presign(bucket, {
        method: 'PUT',
        key: 'page.html',
        expiresInSeconds: 60,
        contentLength: 5,
      });
      await fetch(put.url, { method: 'PUT', body: 'hello' });
    }
    await driver.setPublic(publicBucket, true);

    const chunks: Buffer[] = [];
    const sent: Record<string, string> = {};
    const res = {
      setHeader: (name: string, value: string) => (sent[name] = value),
      on: () => res,
      once: () => res,
      emit: () => true,
      write: (chunk: Buffer) => (chunks.push(Buffer.from(chunk)), true),
      end: (chunk?: Buffer) => (chunk && chunks.push(Buffer.from(chunk)), res),
    };
    await controller.publicObject(publicBucket, { key: 'page.html' }, res as never);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(Buffer.concat(chunks).toString()).toBe('hello');
    expect(sent['x-content-type-options']).toBe('nosniff');

    await expect(
      controller.publicObject(privateBucket, { key: 'page.html' }, res as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    // Neither bucket is readable anonymously over the S3 port.
    const anonymous = await fetch(`${engine.internalEndpoint}/${publicBucket}/page.html`);
    expect(anonymous.status).toBe(403);
    await driver.setPublic(publicBucket, false);
    expect(await driver.isPublic(publicBucket)).toBe(false);
  });

  it('uploads a large file with multipart through presigned part URLs', async () => {
    const bucket = await newBucket('u');
    const { uploadId } = await driver.createMultipart(bucket, 'big/video.bin', 'application/octet-stream');
    const sizes = [5 * MB, 5 * MB, 1 * MB];
    const parts = await driver.presignParts(
      bucket,
      'big/video.bin',
      uploadId,
      sizes.map((contentLength, index) => ({ partNumber: index + 1, contentLength })),
      120,
    );
    const done: { partNumber: number; etag: string }[] = [];
    for (const [index, part] of parts.entries()) {
      const response = await fetch(part.url, {
        method: 'PUT',
        body: Buffer.alloc(sizes[index]!, index + 1),
      });
      expect(response.status).toBe(200);
      done.push({ partNumber: part.partNumber, etag: response.headers.get('etag')! });
    }
    await driver.completeMultipart(bucket, 'big/video.bin', uploadId, done);
    expect((await driver.head(bucket, 'big/video.bin'))?.size).toBe(11 * MB);

    // An abandoned upload can be aborted.
    const abandoned = await driver.createMultipart(bucket, 'big/abandoned.bin', null);
    await driver.abortMultipart(bucket, 'big/abandoned.bin', abandoned.uploadId);
  });

  it('answers the CORS preflight and upload for the allowed browser origin only', async () => {
    const origin = 'http://localhost:3000';
    const bucket = await newBucket('c', null, [origin]);
    const put = await driver.presign(bucket, {
      method: 'PUT',
      key: 'browser.txt',
      expiresInSeconds: 60,
      contentLength: 2,
    });
    const preflight = await fetch(put.url, {
      method: 'OPTIONS',
      headers: { origin, 'access-control-request-method': 'PUT' },
    });
    expect(preflight.status).toBe(200);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
    expect(preflight.headers.get('access-control-allow-methods')).toContain('PUT');
    const upload = await fetch(put.url, { method: 'PUT', headers: { origin }, body: 'hi' });
    expect(upload.headers.get('access-control-allow-origin')).toBe(origin);
    expect(upload.headers.get('access-control-expose-headers')?.toLowerCase()).toContain('etag');
    const evil = await fetch(put.url, {
      method: 'OPTIONS',
      headers: { origin: 'http://evil.example', 'access-control-request-method': 'PUT' },
    });
    expect(evil.status).toBe(403);
  });

  it('copies, makes folders and deletes objects', async () => {
    const bucket = await newBucket('f');
    await driver.putEmptyObject(bucket, 'photos/');
    await clientFor(await adminLike()).send(
      new PutObjectCommand({ Bucket: bucket, Key: 'a.txt', Body: 'a' }),
    );
    await driver.copyObject(bucket, 'a.txt', 'photos/b.txt');
    await driver.deleteObject(bucket, 'a.txt');
    const root = await driver.list(bucket, { prefix: '', cursor: null, limit: 10 });
    expect(root.prefixes).toEqual(['photos/']);
    expect(root.objects).toEqual([]);
    const inside = await driver.list(bucket, { prefix: 'photos/', cursor: null, limit: 10 });
    expect(inside.objects.map((o) => o.key)).toEqual(['photos/b.txt']);
  });

  it('deleting a bucket removes its objects and unfinished uploads; its name is gone', async () => {
    const bucket = await newBucket('d');
    const client = clientFor(await adminLike());
    for (let i = 0; i < 5; i++) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: `f/${i}`, Body: 'x' }));
    }
    await driver.createMultipart(bucket, 'dangling', null);
    const result = await driver.deleteBucket(bucket);
    expect(result.deletedObjects).toBe(5);
    await expect(driver.usage(bucket)).rejects.toMatchObject({ status: 404 });
    expect(await driver.deleteBucket(bucket)).toEqual({ deletedObjects: 0 });
  });

  it('validates identifiers: only spx- bucket names are accepted', async () => {

    for (const bad of ['../etc', 'spernix-test', 'SPX-abc', 'spx-a b-12345678', 'spx-x;rm-12345678', '']) {
      expect(bucketNameSchema.safeParse(bad).success).toBe(false);
    }
    expect(bucketNameSchema.safeParse('spx-abcdefghijklmnopqrst-a1b2c3d4').success).toBe(true);
  });

  it('keeps its data when the engine restarts', async () => {
    const bucket = await newBucket('z');
    await clientFor(await adminLike()).send(
      new PutObjectCommand({ Bucket: bucket, Key: 'persist.txt', Body: 'still here' }),
    );
    const key = await driver.createKey('persist', [{ bucket, permission: 'READ_ONLY' }]);
    keys.push(key.accessKeyId);
    await engine.restart();
    const got = await clientFor(key).send(new GetObjectCommand({ Bucket: bucket, Key: 'persist.txt' }));
    expect(await got.Body!.transformToString()).toBe('still here');
  }, 120_000);

  async function adminLike() {
    return engine.adminCredentials();
  }
});
