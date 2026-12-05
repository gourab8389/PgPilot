/**
 * Object storage API (buckets, objects, keys, usage) against the dev database and Redis, with a
 * fake agent and fake storage agent. The engine itself is covered by the agent's Docker tests.
 */
import { NestExpressApplication } from '@nestjs/platform-express';
import { STORAGE, STORAGE_LIMITS } from '@pg-pilot/types';
import request from 'supertest';
import { MembershipRole, ProjectStatus } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { generateProjectRef } from '../src/projects/project-ref';
import { ProvisioningService } from '../src/provisioning/provisioning.service';
import { StorageUsageService } from '../src/storage/storage-usage.service';
import { cookieHeader, createE2eApp, eventually, Jar, jarFrom, ORIGIN } from './support/e2e-app';
import { FakeStorageAgent } from './support/fake-storage-agent';

const FIRST = { attemptsMade: 0, maxAttempts: 3 };
const MB = 1024 * 1024;

interface TestUser {
  id: string;
  jar: Jar;
}

describe('Object storage (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fake: FakeStorageAgent;
  let provisioning: ProvisioningService;
  let orgId: string;
  let owner: TestUser;
  const users = {} as Record<'admin' | 'developer' | 'viewer' | 'outsider', TestUser>;
  const run = Date.now();
  let counter = 0;

  const http = () => request(app.getHttpServer());
  const as = (user: TestUser) => ({
    get: (path: string) => http().get(`/v1${path}`).set('Cookie', cookieHeader(user.jar)),
    post: (path: string) =>
      http().post(`/v1${path}`).set('Origin', ORIGIN).set('Cookie', cookieHeader(user.jar)),
    put: (path: string) =>
      http().put(`/v1${path}`).set('Origin', ORIGIN).set('Cookie', cookieHeader(user.jar)),
    patch: (path: string) =>
      http().patch(`/v1${path}`).set('Origin', ORIGIN).set('Cookie', cookieHeader(user.jar)),
    delete: (path: string) =>
      http().delete(`/v1${path}`).set('Origin', ORIGIN).set('Cookie', cookieHeader(user.jar)),
  });

  async function signup(label: string, role: MembershipRole): Promise<TestUser> {
    const res = await http()
      .post('/v1/auth/signup')
      .set('Origin', ORIGIN)
      .send({
        name: `${label} storage`,
        email: `ostorage-${label}-${run}@example.com`,
        password: 'correct horse battery',
      })
      .expect(201);
    await prisma.user.update({ where: { id: res.body.id }, data: { emailVerifiedAt: new Date() } });
    await prisma.membership.create({ data: { userId: res.body.id, organizationId: orgId, role } });
    return { id: res.body.id, jar: jarFrom(res) };
  }

  async function activeProject(tier: 'STARTER' | 'DEDICATED' = 'STARTER') {
    counter += 1;
    const project = await prisma.project.create({
      data: {
        organizationId: orgId,
        name: `Storage ${counter}`,
        slug: `ostorage-${run}-${counter}`,
        ref: generateProjectRef(),
        environment: 'DEVELOPMENT',
        tier,
        postgresVersion: '17',
        status: ProjectStatus.PENDING,
        createdById: owner.id,
      },
    });
    await provisioning.provision(project.id, FIRST);
    return prisma.project.findUniqueOrThrow({ where: { id: project.id } });
  }

  type Project = Awaited<ReturnType<typeof activeProject>>;
  const base = (project: { ref: string }) => `/orgs/${orgId}/projects/${project.ref}/storage`;

  async function bucket(project: Project, name: string, extra: Record<string, unknown> = {}) {
    const res = await as(owner)
      .post(`${base(project)}/buckets`)
      .send({ name, ...extra })
      .expect(201);
    return res.body as { id: string; name: string; publicUrl: string | null };
  }

  const backendOf = async (id: string) =>
    (await prisma.bucket.findUniqueOrThrow({ where: { id } })).backendName;

  it('restricts policy management, validates all rules, evaluates stored owners and audits no paths', async () => {
    const project = await activeProject();
    const b = await bucket(project, 'policies');
    const path = `${base(project)}/buckets/${b.id}/policies`;
    const rules = { READ: 'OWNER_ONLY', WRITE: 'AUTHENTICATED', DELETE: 'NONE', LIST: 'ANON' };
    for (const u of [owner, users.admin]) {
      await as(u).get(path).expect(200);
      await as(u).put(path).send(rules).expect(200);
    }
    for (const u of [users.developer, users.viewer]) {
      await as(u).get(path).expect(403);
      await as(u).put(path).send(rules).expect(403);
    }
    await as(users.outsider).get(path).expect(404);
    await as(users.outsider).put(path).send(rules).expect(404);
    await as(owner)
      .put(path)
      .send({ ...rules, WRITE: 'INVALID' })
      .expect(400);
    await as(owner)
      .put(path)
      .send({ ...rules, extra: 'bad' })
      .expect(400);
    await as(owner).put(path).send({ READ: 'NONE' }).expect(400);
    await as(owner)
      .post(`${path}/test`)
      .send({
        role: 'authenticated',
        sub: 'alice',
        operation: 'READ',
        path: 'unknown-private-file',
      })
      .expect(201)
      .expect((res) => expect(res.body.allowed).toBe(false));
    await as(owner)
      .post(`${path}/test`)
      .send({ role: 'authenticated', sub: 'alice', operation: 'WRITE', path: 'new-file' })
      .expect(201)
      .expect((res) => expect(res.body.allowed).toBe(true));
    await as(owner)
      .post(`${path}/test`)
      .send({ role: 'anon', operation: 'READ', path: '../attack' })
      .expect(400);
    fake.engineUpload(await backendOf(b.id), 'actual-owner.txt', 5, 'text/plain', 'alice');
    for (const [sub, allowed] of [
      ['alice', true],
      ['bob', false],
    ] as const) {
      await as(owner)
        .post(`${path}/test`)
        .send({ role: 'authenticated', sub, operation: 'READ', path: 'actual-owner.txt' })
        .expect(201)
        .expect((res) => expect(res.body.allowed).toBe(allowed));
    }
    const audit = await prisma.auditLog.findMany({
      where: { targetId: b.id, action: 'bucket.policy_updated' },
    });
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain('unknown-private-file');
    expect(audit[0]?.metadata).toMatchObject(rules);
  });

  it('reads delete-confirmation file counts from the engine instead of stale metadata', async () => {
    const project = await activeProject();
    const b = await bucket(project, 'live-count');
    const backend = await backendOf(b.id);
    expect((await prisma.bucket.findUniqueOrThrow({ where: { id: b.id } })).objectCount).toBe(0);
    fake.engineUpload(backend, 'first.txt', 3, 'text/plain');
    fake.engineUpload(backend, 'second.txt', 4, 'text/plain');
    await as(owner)
      .get(`${base(project)}/buckets/${b.id}`)
      .expect(200)
      .expect((res) => expect(res.body.objectCount).toBe(2));
    await fake.deleteObject('', backend, 'first.txt');
    await as(owner)
      .get(`${base(project)}/buckets/${b.id}`)
      .expect(200)
      .expect((res) => expect(res.body.objectCount).toBe(1));
  });

  beforeAll(async () => {
    ({ app, storage: fake } = await createE2eApp());
    prisma = app.get(PrismaService);
    provisioning = app.get(ProvisioningService);
    await prisma.node.updateMany({ data: { maxProjects: 1000 } });

    const first = await http()
      .post('/v1/auth/signup')
      .set('Origin', ORIGIN)
      .send({
        name: 'owner storage',
        email: `ostorage-owner-${run}@example.com`,
        password: 'correct horse battery',
      })
      .expect(201);
    await prisma.user.update({
      where: { id: first.body.id },
      data: { emailVerifiedAt: new Date() },
    });
    owner = { id: first.body.id, jar: jarFrom(first) };
    orgId = (
      await prisma.organization.create({
        data: {
          name: `Storage ${run}`,
          slug: `ostorage-${run}`,
          type: 'TEAM',
          createdById: owner.id,
        },
      })
    ).id;
    await prisma.membership.create({
      data: { userId: owner.id, organizationId: orgId, role: MembershipRole.OWNER },
    });
    users.admin = await signup('admin', MembershipRole.ADMIN);
    users.developer = await signup('developer', MembershipRole.DEVELOPER);
    users.viewer = await signup('viewer', MembershipRole.VIEWER);
    const owned = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } });
    const email = `ostorage-outsider-${run}@example.com`;
    await prisma.user.create({
      data: {
        email,
        name: 'Outsider',
        passwordHash: owned.passwordHash,
        emailVerifiedAt: new Date(),
      },
    });
    const login = await http()
      .post('/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ email, password: 'correct horse battery' })
      .expect(200);
    users.outsider = { id: login.body.id as string, jar: jarFrom(login) };
  }, 90_000);

  afterAll(async () => {
    await app.close();
  }, 60_000);

  describe('permissions', () => {
    let project: Project;
    let bucketId: string;
    beforeAll(async () => {
      project = await activeProject('DEDICATED');
      bucketId = (await bucket(project, 'perm-bucket')).id;
    }, 30_000);

    it.each([
      ['owner', 200],
      ['admin', 200],
      ['developer', 200],
      ['viewer', 200],
      ['outsider', 404],
    ] as const)('%s listing buckets gets %s', async (role, status) => {
      const user = role === 'owner' ? owner : users[role];
      await as(user)
        .get(`${base(project)}/buckets`)
        .expect(status);
    });

    it.each([
      ['owner', 201],
      ['admin', 201],
      ['developer', 201],
      ['viewer', 403],
    ] as const)('%s creating a bucket gets %s', async (role, status) => {
      const user = role === 'owner' ? owner : users[role];
      await as(user)
        .post(`${base(project)}/buckets`)
        .send({ name: `made-by-${role}` })
        .expect(status);
    });

    it.each([
      ['owner', 202],
      ['admin', 202],
      ['developer', 403],
      ['viewer', 403],
    ] as const)('%s deleting a bucket gets %s', async (role, status) => {
      const user = role === 'owner' ? owner : users[role];
      const target = await bucket(project, `del-${role}-${Math.floor(Math.random() * 1e6)}`);
      await as(user)
        .delete(`${base(project)}/buckets/${target.id}`)
        .send({ confirmName: target.name, force: true })
        .expect(status);
    });

    it.each([
      ['owner', 200],
      ['admin', 200],
      ['developer', 403],
      ['viewer', 403],
    ] as const)('%s listing keys gets %s', async (role, status) => {
      const user = role === 'owner' ? owner : users[role];
      await as(user)
        .get(`${base(project)}/keys`)
        .expect(status);
    });

    it.each([
      ['developer', 200],
      ['viewer', 403],
    ] as const)('%s signing an upload URL gets %s', async (role, status) => {
      await as(users[role])
        .post(`${base(project)}/buckets/${bucketId}/objects/upload-url`)
        .send({ path: 'a.txt', size: 5, contentType: 'text/plain' })
        .expect(status);
    });

    it('deleting a file needs storage.delete (developers cannot)', async () => {
      fake.engineUpload(await backendOf(bucketId), 'gone.txt', 3, 'text/plain');
      await as(users.developer)
        .delete(`${base(project)}/buckets/${bucketId}/objects?path=gone.txt`)
        .expect(403);
      await as(users.admin)
        .delete(`${base(project)}/buckets/${bucketId}/objects?path=gone.txt`)
        .expect(204);
    });

    it('requires a session', async () => {
      await http()
        .get(`/v1${base(project)}/buckets`)
        .expect(401);
    });
  });

  describe('buckets', () => {
    it('validates the name and keeps names unique per project', async () => {
      const project = await activeProject();
      for (const name of ['ab', '-lead', 'trail-', 'has space', 'x'.repeat(41), 'a_b']) {
        await as(owner)
          .post(`${base(project)}/buckets`)
          .send({ name })
          .expect(400);
      }
      // Names are normalized to lowercase.
      const shouting = await as(owner)
        .post(`${base(project)}/buckets`)
        .send({ name: 'UNIQUE-One' })
        .expect(201);
      expect(shouting.body.name).toBe('unique-one');
      await as(owner)
        .post(`${base(project)}/buckets`)
        .send({ name: 'unique-one' })
        .expect(409);
      // The same name is fine in another project.
      const other = await activeProject();
      await bucket(other, 'unique-one');
    });

    it('creates a non guessable S3 name and defaults to private', async () => {
      const project = await activeProject();
      const created = await bucket(project, 'private-one');
      const row = await prisma.bucket.findUniqueOrThrow({ where: { id: created.id } });
      expect(row.backendName).toMatch(new RegExp(`^spx-${project.ref}-[0-9a-f]{8}$`));
      expect(row.public).toBe(false);
      // The S3 name is what clients with a key use; it is never the friendly name.
      expect((created as unknown as { s3Name: string }).s3Name).toBe(row.backendName);
      expect(created.publicUrl).toBeNull();
      expect(fake.buckets.has(row.backendName)).toBe(true);
    });

    it('enforces the plan bucket limit', async () => {
      const project = await activeProject('STARTER');
      for (let i = 0; i < STORAGE_LIMITS.STARTER.maxBuckets; i++)
        await bucket(project, `plan-${i}`);
      const res = await as(owner)
        .post(`${base(project)}/buckets`)
        .send({ name: 'one-too-many' })
        .expect(409);
      expect(res.body.message).toContain('5 buckets');
    });

    it('rejects limits above the plan or a file limit above the bucket limit', async () => {
      const project = await activeProject('STARTER');
      await as(owner)
        .post(`${base(project)}/buckets`)
        .send({ name: 'too-big', sizeLimitBytes: STORAGE_LIMITS.STARTER.totalBytes + 1 })
        .expect(400);
      await as(owner)
        .post(`${base(project)}/buckets`)
        .send({ name: 'file-bigger', sizeLimitBytes: MB, maxFileSizeBytes: 2 * MB })
        .expect(400);
      await as(owner)
        .post(`${base(project)}/buckets`)
        .send({ name: 'bad-mime', allowedMimeTypes: ['not a mime'] })
        .expect(400);
    });

    it('makes a bucket public with a stable URL and private again', async () => {
      const project = await activeProject();
      const created = await bucket(project, 'pub-one');
      const backend = await backendOf(created.id);
      const made = await as(owner)
        .patch(`${base(project)}/buckets/${created.id}`)
        .send({ public: true })
        .expect(200);
      expect(made.body.publicUrl).toBe(
        `https://${project.ref}.pg-pilot.example.com/storage/v1/object/public/pub-one`,
      );
      expect(fake.buckets.get(backend)!.public).toBe(true);
      await as(owner)
        .patch(`${base(project)}/buckets/${created.id}`)
        .send({ public: false })
        .expect(200);
      expect(fake.buckets.get(backend)!.public).toBe(false);
    });

    it('is found by name as well as by id, and never across projects', async () => {
      const project = await activeProject();
      const other = await activeProject();
      const mine = await bucket(project, 'by-name');
      await as(owner)
        .get(`${base(project)}/buckets/by-name`)
        .expect(200);
      await as(owner)
        .get(`${base(other)}/buckets/${mine.id}`)
        .expect(404);
      await as(owner)
        .get(`${base(other)}/buckets/by-name`)
        .expect(404);
      await as(owner)
        .post(`${base(other)}/buckets/${mine.id}/objects/upload-url`)
        .send({ path: 'x.txt', size: 1, contentType: 'text/plain' })
        .expect(404);
    });

    it('needs typed confirmation, an empty bucket unless forced, then deletes in the background', async () => {
      const project = await activeProject();
      const created = await bucket(project, 'to-delete');
      const backend = await backendOf(created.id);
      fake.engineUpload(backend, 'file.txt', 10, 'text/plain');
      await as(owner)
        .delete(`${base(project)}/buckets/${created.id}`)
        .send({ confirmName: 'wrong' })
        .expect(400);
      await as(owner)
        .delete(`${base(project)}/buckets/${created.id}`)
        .send({ confirmName: 'to-delete' })
        .expect(409);
      const res = await as(owner)
        .delete(`${base(project)}/buckets/${created.id}`)
        .send({ confirmName: 'to-delete', force: true })
        .expect(202);
      expect(res.body).toEqual({ status: 'DELETING' });
      await eventually(async () =>
        (await prisma.bucket.findUniqueOrThrow({ where: { id: created.id } })).status === 'DELETED'
          ? true
          : undefined,
      );
      expect(fake.buckets.has(backend)).toBe(false);
      await as(owner)
        .get(`${base(project)}/buckets/${created.id}`)
        .expect(404);
      // The name can be used again.
      await bucket(project, 'to-delete');
      const actions = (await prisma.auditLog.findMany({ where: { targetId: created.id } })).map(
        (entry) => entry.action,
      );
      expect(actions).toEqual(expect.arrayContaining(['bucket.created', 'bucket.deleted']));
    });

    it('deletes an empty bucket without force', async () => {
      const project = await activeProject();
      const created = await bucket(project, 'empty-one');
      await as(owner)
        .delete(`${base(project)}/buckets/${created.id}`)
        .send({ confirmName: 'empty-one' })
        .expect(202);
    });
  });

  describe('objects and upload rules', () => {
    let project: Project;
    let target: { id: string };
    beforeAll(async () => {
      project = await activeProject();
      target = await bucket(project, 'rules', {
        allowedMimeTypes: ['image/*', 'application/pdf'],
        maxFileSizeBytes: 5 * MB,
        sizeLimitBytes: 8 * MB,
      });
    }, 30_000);

    const sign = (body: Record<string, unknown>) =>
      as(owner)
        .post(`${base(project)}/buckets/${target.id}/objects/upload-url`)
        .send(body);

    it('signs a short lived URL bound to the exact size and type', async () => {
      const res = await sign({ path: 'img/cat.png', size: MB, contentType: 'image/png' }).expect(
        200,
      );
      expect(res.body).toMatchObject({
        method: 'PUT',
        key: 'img/cat.png',
        expiresInSeconds: STORAGE.presignSeconds,
        headers: { 'content-type': 'image/png', 'content-length': String(MB) },
      });
      expect(res.body.url).toContain('fake-storage.test');
      const call = fake.calls.filter((c) => c.op === 'presign').at(-1)!;
      expect(call.args[1]).toMatchObject({
        method: 'PUT',
        contentLength: MB,
        expiresInSeconds: 300,
      });
    });

    it('refuses a disallowed type with 415, and a file over the bucket file limit with 413', async () => {
      await sign({ path: 'a.txt', size: 10, contentType: 'text/plain' }).expect(415);
      await sign({ path: 'big.png', size: 6 * MB, contentType: 'image/png' }).expect(413);
    });

    it('refuses before signing when the bucket limit would be exceeded', async () => {
      const backend = await backendOf(target.id);
      fake.engineUpload(backend, 'fill.pdf', 5 * MB, 'application/pdf');
      await sign({ path: 'one.pdf', size: 2 * MB, contentType: 'application/pdf' }).expect(200);
      const before = fake.calls.filter((c) => c.op === 'presign').length;
      const res = await sign({
        path: 'two.pdf',
        size: 4 * MB,
        contentType: 'application/pdf',
      }).expect(413);
      expect(res.body.message).toContain('size limit');
      expect(fake.calls.filter((c) => c.op === 'presign').length).toBe(before);
    });

    it('rejects unsafe paths', async () => {
      for (const path of [
        '../etc/passwd',
        '/abs.png',
        'a//b.png',
        'a/./b.png',
        'dir/',
        'bad\u0000.png',
      ]) {
        await sign({ path, size: 1, contentType: 'image/png' }).expect(400);
      }
    });

    it('sends big files to multipart', async () => {
      const wide = await bucket(project, 'wide');
      await as(owner)
        .post(`${base(project)}/buckets/${wide.id}/objects/upload-url`)
        .send({
          path: 'huge.bin',
          size: STORAGE.multipartThresholdBytes + 1,
          contentType: 'application/octet-stream',
        })
        .expect(400);
      const started = await as(owner)
        .post(`${base(project)}/buckets/${wide.id}/objects/multipart`)
        .send({ path: 'huge.bin', size: 40 * MB, contentType: 'application/octet-stream' })
        .expect(200);
      expect(started.body).toMatchObject({ partSizeBytes: STORAGE.partSizeBytes, partCount: 3 });
      const parts = await as(owner)
        .post(`${base(project)}/buckets/${wide.id}/objects/multipart/parts`)
        .send({
          path: 'huge.bin',
          uploadId: started.body.uploadId,
          size: 40 * MB,
          partNumbers: [1, 2, 3, 9],
        })
        .expect(200);
      expect(
        parts.body.parts.map((p: { partNumber: number; contentLength: number }) => [
          p.partNumber,
          p.contentLength,
        ]),
      ).toEqual([
        [1, 16 * MB],
        [2, 16 * MB],
        [3, 8 * MB],
      ]);
      const backend = await backendOf(wide.id);
      fake.pendingSizes.set(started.body.uploadId, 40 * MB);
      await as(owner)
        .post(`${base(project)}/buckets/${wide.id}/objects/multipart/complete`)
        .send({
          path: 'huge.bin',
          uploadId: started.body.uploadId,
          parts: [{ partNumber: 1, etag: 'a' }],
        })
        .expect(200);
      expect(fake.buckets.get(backend)!.objects.get('huge.bin')?.size).toBe(40 * MB);
    });

    it('lists folders and files with a cursor, creates folders, moves and deletes', async () => {
      const files = await bucket(project, 'files');
      const backend = await backendOf(files.id);
      for (const key of ['readme.txt', 'docs/a.txt', 'docs/b.txt', 'docs/c.txt']) {
        fake.engineUpload(backend, key, 4, 'text/plain');
      }
      const root = await as(owner)
        .get(`${base(project)}/buckets/${files.id}/objects`)
        .expect(200);
      expect(root.body.folders).toEqual(['docs/']);
      expect(root.body.files.map((f: { name: string }) => f.name)).toEqual(['readme.txt']);
      const page1 = await as(owner)
        .get(`${base(project)}/buckets/${files.id}/objects?prefix=docs/&limit=2`)
        .expect(200);
      expect(page1.body.files).toHaveLength(2);
      const page2 = await as(owner)
        .get(
          `${base(project)}/buckets/${files.id}/objects?prefix=docs/&limit=2&cursor=${page1.body.nextCursor}`,
        )
        .expect(200);
      expect(page2.body.files.map((f: { name: string }) => f.name)).toEqual(['c.txt']);
      await as(owner)
        .get(`${base(project)}/buckets/${files.id}/objects?prefix=../x`)
        .expect(400);

      await as(owner)
        .post(`${base(project)}/buckets/${files.id}/objects/folder`)
        .send({ path: 'new/place' })
        .expect(200);
      expect(fake.buckets.get(backend)!.objects.has('new/place/')).toBe(true);

      await as(owner)
        .post(`${base(project)}/buckets/${files.id}/objects/move`)
        .send({ from: 'readme.txt', to: 'new/place/readme.txt' })
        .expect(200);
      expect(fake.buckets.get(backend)!.objects.has('readme.txt')).toBe(false);
      expect(fake.buckets.get(backend)!.objects.has('new/place/readme.txt')).toBe(true);
      // Never overwrites.
      await as(owner)
        .post(`${base(project)}/buckets/${files.id}/objects/move`)
        .send({ from: 'docs/a.txt', to: 'docs/b.txt' })
        .expect(409);

      await as(owner)
        .delete(`${base(project)}/buckets/${files.id}/objects?path=docs/`)
        .expect(409);
      await as(owner)
        .delete(`${base(project)}/buckets/${files.id}/objects?path=docs/a.txt`)
        .expect(204);
      const audit = await prisma.auditLog.findMany({
        where: { targetId: files.id, action: 'storage.object_deleted' },
      });
      expect(audit).toHaveLength(1);
    });

    it('returns a download URL, and the public URL only for public buckets', async () => {
      const pubs = await bucket(project, 'for-download');
      const backend = await backendOf(pubs.id);
      fake.engineUpload(backend, 'a b.txt', 3, 'text/plain');
      const priv = await as(owner)
        .post(`${base(project)}/buckets/${pubs.id}/objects/download-url`)
        .send({ path: 'a b.txt', download: true })
        .expect(200);
      expect(priv.body.publicUrl).toBeNull();
      await as(owner)
        .post(`${base(project)}/buckets/${pubs.id}/objects/download-url`)
        .send({ path: 'missing.txt' })
        .expect(404);
      await as(owner)
        .patch(`${base(project)}/buckets/${pubs.id}`)
        .send({ public: true })
        .expect(200);
      const pub = await as(owner)
        .post(`${base(project)}/buckets/${pubs.id}/objects/download-url`)
        .send({ path: 'a b.txt' })
        .expect(200);
      expect(pub.body.publicUrl).toBe(
        `https://${project.ref}.pg-pilot.example.com/storage/v1/object/public/for-download/a%20b.txt`,
      );
    });
  });

  describe('quotas and usage', () => {
    it('keeps each engine quota at the smaller of the bucket limit and the plan remainder', async () => {
      const project = await activeProject('STARTER');
      const a = await bucket(project, 'quota-a');
      const b = await bucket(project, 'quota-b', { sizeLimitBytes: 100 * MB });
      const backendA = await backendOf(a.id);
      const backendB = await backendOf(b.id);
      const total = STORAGE_LIMITS.STARTER.totalBytes;
      expect(fake.buckets.get(backendA)!.quota).toBe(total);
      expect(fake.buckets.get(backendB)!.quota).toBe(100 * MB);

      // Bucket A fills most of the plan: B can only use what is left, A's own remainder shrinks.
      fake.engineUpload(backendA, 'big', total - 10 * MB);
      const usage = await as(owner)
        .get(`${base(project)}/usage`)
        .expect(200);
      expect(usage.body.bytesUsed).toBe(total - 10 * MB);
      expect(fake.buckets.get(backendB)!.quota).toBe(10 * MB);
      expect(fake.buckets.get(backendA)!.quota).toBe(total);
    });

    it('stops all writes once the plan total is reached, even for parallel signed uploads', async () => {
      const project = await activeProject('STARTER');
      const a = await bucket(project, 'full-a');
      const b = await bucket(project, 'full-b');
      const backendA = await backendOf(a.id);
      const backendB = await backendOf(b.id);
      const total = STORAGE_LIMITS.STARTER.totalBytes;
      fake.engineUpload(backendA, 'x', total - MB);
      // Signing is refused when the project would go over.
      const res = await as(owner)
        .post(`${base(project)}/buckets/${b.id}/objects/upload-url`)
        .send({ path: 'y.bin', size: 2 * MB, contentType: 'application/octet-stream' })
        .expect(413);
      expect(res.body.message).toContain('storage limit');
      // Two URLs signed while there was room are used together: the engine quota refuses the
      // second one, because the usage job lowered it to what is left.
      await as(owner)
        .post(`${base(project)}/buckets/${b.id}/objects/upload-url`)
        .send({ path: 'one.bin', size: MB, contentType: 'application/octet-stream' })
        .expect(200);
      await app.get(StorageUsageService).refreshAll();
      expect(fake.engineUpload(backendB, 'one.bin', MB)).toBe(true);
      expect(fake.engineUpload(backendB, 'two.bin', MB)).toBe(false);
      await app.get(StorageUsageService).refreshAll();
      expect(fake.buckets.get(backendB)!.quota).toBe(MB);
      expect(fake.engineUpload(backendA, 'more', 1)).toBe(false);
    });

    it('reports usage and the cross-project overview', async () => {
      const project = await activeProject('DEDICATED');
      const only = await bucket(project, 'usage-bucket');
      fake.engineUpload(await backendOf(only.id), 'f1', 3 * MB);
      fake.engineUpload(await backendOf(only.id), 'f2', MB);
      const usage = await as(owner)
        .get(`${base(project)}/usage`)
        .expect(200);
      expect(usage.body).toMatchObject({
        bytesUsed: 4 * MB,
        objectCount: 2,
        limitBytes: STORAGE_LIMITS.DEDICATED.totalBytes,
        bucketCount: 1,
        maxBuckets: STORAGE_LIMITS.DEDICATED.maxBuckets,
      });
      expect(usage.body.buckets[0]).toMatchObject({ name: 'usage-bucket', bytesUsed: 4 * MB });
      const overview = await as(users.viewer).get(`/orgs/${orgId}/storage/overview`).expect(200);
      expect(overview.body.find((p: { slug: string }) => p.slug === project.slug)).toMatchObject({
        bytesUsed: 4 * MB,
        bucketCount: 1,
      });
      await as(users.outsider).get(`/orgs/${orgId}/storage/overview`).expect(404);
    });
  });

  describe('keys', () => {
    it('shows the secret once, never lists it, and keeps it encrypted at rest', async () => {
      const project = await activeProject();
      const one = await bucket(project, 'key-one');
      const created = await as(owner)
        .post(`${base(project)}/keys`)
        .send({ name: 'ci', scope: 'BUCKET_LIST', bucketIds: [one.id], permission: 'READ_WRITE' })
        .expect(201);
      const secret = created.body.secretAccessKey as string;
      expect(secret).toHaveLength(64);
      expect(created.body.accessKeyId).toMatch(/^GK[0-9a-f]{24}$/);

      const listed = await as(owner)
        .get(`${base(project)}/keys`)
        .expect(200);
      expect(JSON.stringify(listed.body)).not.toContain(secret);
      expect(listed.body[0]).not.toHaveProperty('secretAccessKey');
      expect(listed.body[0]).not.toHaveProperty('secretCiphertext');

      const row = await prisma.storageKey.findUniqueOrThrow({ where: { id: created.body.id } });
      expect(row.secretCiphertext).not.toContain(secret);
      const audit = JSON.stringify(
        await prisma.auditLog.findMany({ where: { targetId: created.body.id } }),
      );
      expect(audit).not.toContain(secret);
      expect(audit).toContain('storage.key_created');
    });

    it('scopes keys to chosen buckets and never to another project', async () => {
      const project = await activeProject();
      const other = await activeProject();
      const mine = await bucket(project, 'scoped-a');
      const spare = await bucket(project, 'scoped-b');
      const theirs = await bucket(other, 'theirs');
      const key = await as(owner)
        .post(`${base(project)}/keys`)
        .send({
          name: 'one-bucket',
          scope: 'BUCKET_LIST',
          bucketIds: [mine.id],
          permission: 'READ_ONLY',
        })
        .expect(201);
      const id = key.body.accessKeyId as string;
      expect(fake.keyCan(id, await backendOf(mine.id), 'read')).toBe(true);
      expect(fake.keyCan(id, await backendOf(mine.id), 'write')).toBe(false);
      expect(fake.keyCan(id, await backendOf(spare.id), 'read')).toBe(false);
      expect(fake.keyCan(id, await backendOf(theirs.id), 'read')).toBe(false);

      // A bucket of another project cannot even be named.
      await as(owner)
        .post(`${base(project)}/keys`)
        .send({
          name: 'sneaky',
          scope: 'BUCKET_LIST',
          bucketIds: [theirs.id],
          permission: 'READ_ONLY',
        })
        .expect(400);
      await as(owner)
        .post(`${base(project)}/keys`)
        .send({ name: 'empty', scope: 'BUCKET_LIST', bucketIds: [], permission: 'READ_ONLY' })
        .expect(400);
      // And a project wide key never covers the other project's buckets.
      const all = await as(owner)
        .post(`${base(project)}/keys`)
        .send({ name: 'all', scope: 'PROJECT_ALL', permission: 'READ_WRITE' })
        .expect(201);
      expect(fake.keyCan(all.body.accessKeyId, await backendOf(mine.id), 'write')).toBe(true);
      expect(fake.keyCan(all.body.accessKeyId, await backendOf(theirs.id), 'read')).toBe(false);
      // A bucket created later is added to project wide keys.
      const later = await bucket(project, 'created-later');
      expect(fake.keyCan(all.body.accessKeyId, await backendOf(later.id), 'write')).toBe(true);
      expect(fake.keyCan(id, await backendOf(later.id), 'read')).toBe(false);
    });

    it('revokes a key: it is removed from the engine and marked revoked', async () => {
      const project = await activeProject();
      await bucket(project, 'rev-bucket');
      const key = await as(owner)
        .post(`${base(project)}/keys`)
        .send({ name: 'temp', scope: 'PROJECT_ALL', permission: 'READ_ONLY' })
        .expect(201);
      await as(owner)
        .delete(`${base(project)}/keys/${key.body.id}`)
        .expect(204);
      expect(fake.keys.has(key.body.accessKeyId)).toBe(false);
      const listed = await as(owner)
        .get(`${base(project)}/keys`)
        .expect(200);
      expect(listed.body[0].revokedAt).not.toBeNull();
      // Revoking again is harmless; another project's key is not found.
      await as(owner)
        .delete(`${base(project)}/keys/${key.body.id}`)
        .expect(204);
      const other = await activeProject();
      await as(owner)
        .delete(`${base(other)}/keys/${key.body.id}`)
        .expect(404);
      const audit = await prisma.auditLog.findMany({
        where: { targetId: key.body.id, action: 'storage.key_revoked' },
      });
      expect(audit).toHaveLength(1);
    });

    it('limits the number of active keys', async () => {
      const project = await activeProject();
      await bucket(project, 'many-keys');
      await prisma.storageKey.createMany({
        data: Array.from({ length: STORAGE.maxKeysPerProject }, (_, i) => ({
          projectId: project.id,
          name: `k${i}`,
          accessKeyId: `GK${String(i).padStart(2, '0')}${project.ref}`.slice(0, 26),
          secretCiphertext: 'x',
          secretKeyId: 'x',
          scope: 'PROJECT_ALL' as const,
          permission: 'READ_ONLY' as const,
        })),
      });
      await as(owner)
        .post(`${base(project)}/keys`)
        .send({ name: 'extra', scope: 'PROJECT_ALL', permission: 'READ_ONLY' })
        .expect(409);
    }, 60_000);

    it('cleans up the engine when the key cannot be stored', async () => {
      const project = await activeProject();
      await bucket(project, 'fail-bucket');
      const before = fake.keys.size;
      fake.failNext = 'createKey';
      await as(owner)
        .post(`${base(project)}/keys`)
        .send({ name: 'fails', scope: 'PROJECT_ALL', permission: 'READ_ONLY' })
        .expect(503);
      expect(fake.keys.size).toBe(before);
    });
  });

  describe('project deletion and secrets', () => {
    it('deleting a project removes its buckets, objects and keys', async () => {
      const project = await activeProject();
      const one = await bucket(project, 'gone-one');
      await bucket(project, 'gone-two');
      const backend = await backendOf(one.id);
      fake.engineUpload(backend, 'file', 10);
      const key = await as(owner)
        .post(`${base(project)}/keys`)
        .send({ name: 'gone', scope: 'PROJECT_ALL', permission: 'READ_WRITE' })
        .expect(201);
      await as(owner)
        .delete(`/orgs/${orgId}/projects/${project.ref}`)
        .send({ confirmName: project.name })
        .expect(204);
      await eventually(async () =>
        (await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status === 'DELETED'
          ? true
          : undefined,
      );
      const rows = await prisma.bucket.findMany({ where: { projectId: project.id } });
      expect(rows.every((row) => row.status === 'DELETED')).toBe(true);
      expect(fake.buckets.has(backend)).toBe(false);
      expect(fake.keys.has(key.body.accessKeyId)).toBe(false);
      expect(
        (await prisma.storageKey.findUniqueOrThrow({ where: { id: key.body.id } })).revokedAt,
      ).not.toBeNull();
    });

    it('keeps the project DELETING and retries while the engine cannot confirm', async () => {
      const project = await activeProject();
      const one = await bucket(project, 'stubborn');
      const backend = await backendOf(one.id);
      fake.failNext = 'deleteBucket';
      await as(owner)
        .delete(`/orgs/${orgId}/projects/${project.ref}`)
        .send({ confirmName: project.name })
        .expect(204);
      await eventually(
        async () =>
          (await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status ===
          'DELETED'
            ? true
            : undefined,
        60_000,
      );
      expect(fake.buckets.has(backend)).toBe(false);
    }, 90_000);

    it('keeps secrets and backend names out of every audit entry', async () => {
      const entries = JSON.stringify(
        await prisma.auditLog.findMany({
          where: {
            action: {
              in: ['bucket.created', 'bucket.updated', 'bucket.deleted', 'storage.key_created'],
            },
          },
          take: 200,
        }),
      );
      expect(entries).not.toMatch(/secret/i);
      expect(entries).not.toMatch(/spx-[a-z0-9]{20}-[0-9a-f]{8}/);
    });

    it('does not offer storage on a project that is not active', async () => {
      const project = await activeProject();
      await prisma.project.update({ where: { id: project.id }, data: { status: 'PAUSED' } });
      await as(owner)
        .post(`${base(project)}/buckets`)
        .send({ name: 'paused-one' })
        .expect(409);
    });
  });
});
