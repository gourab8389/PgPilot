/**
 * Backups, exports, restore, schedule and download links against the dev database, Redis and
 * MinIO, with a fake agent. The agent's own work is covered by its Docker tests.
 */
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { NestExpressApplication } from '@nestjs/platform-express';
import { createEncryptStream, createHashStream, ObjectStore } from '@pg-pilot/storage';
import request from 'supertest';
import { BackupJobs } from '../src/backups/backup-jobs.service';
import { StorageService } from '../src/backups/storage.service';
import { MembershipRole, ProjectStatus } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { generateProjectRef } from '../src/projects/project-ref';
import { ProjectStateService } from '../src/provisioning/project-state.service';
import { ProvisioningService } from '../src/provisioning/provisioning.service';
import { cookieHeader, createE2eApp, eventually, Jar, jarFrom, ORIGIN } from './support/e2e-app';
import { FakeAgentClient } from './support/fake-agent-client';

const FIRST = { attemptsMade: 0, maxAttempts: 3 };
const FAKE_DUMP = 'PGDMP-fake-dump-with-secret-row-data';

interface TestUser {
  id: string;
  jar: Jar;
}

describe('Backups (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let agent: FakeAgentClient;
  let provisioning: ProvisioningService;
  let jobs: BackupJobs;
  let store: ObjectStore;
  let storage: StorageService;
  let orgId: string;
  let otherOrgId: string;
  const freshOrgIds: string[] = [];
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
    delete: (path: string) =>
      http().delete(`/v1${path}`).set('Origin', ORIGIN).set('Cookie', cookieHeader(user.jar)),
  });

  async function signup(label: string, role: MembershipRole): Promise<TestUser> {
    const res = await http()
      .post('/v1/auth/signup')
      .set('Origin', ORIGIN)
      .send({
        name: `${label} backups`,
        email: `backups-${label}-${run}@example.com`,
        password: 'correct horse battery',
      })
      .expect(201);
    await prisma.user.update({ where: { id: res.body.id }, data: { emailVerifiedAt: new Date() } });
    await prisma.membership.create({ data: { userId: res.body.id, organizationId: orgId, role } });
    return { id: res.body.id, jar: jarFrom(res) };
  }

  async function activeProject(inOrg = orgId) {
    counter += 1;
    const project = await prisma.project.create({
      data: {
        organizationId: inOrg,
        name: `Backups ${counter}`,
        slug: `backups-${run}-${counter}`,
        ref: generateProjectRef(),
        environment: 'DEVELOPMENT',
        tier: 'STARTER',
        postgresVersion: '17',
        status: ProjectStatus.PENDING,
        createdById: owner.id,
      },
    });
    await provisioning.provision(project.id, FIRST);
    return prisma.project.findUniqueOrThrow({
      where: { id: project.id },
      include: { instance: true },
    });
  }

  /** A new organization (the main one is at the project limit after many tests). */
  async function freshOrg(): Promise<string> {
    counter += 1;
    const org = await prisma.organization.create({
      data: {
        name: `Backups fresh ${counter}`,
        slug: `backups-fresh-${run}-${counter}`,
        type: 'TEAM',
        createdById: owner.id,
      },
    });
    await prisma.membership.create({
      data: { userId: owner.id, organizationId: org.id, role: MembershipRole.OWNER },
    });
    freshOrgIds.push(org.id);
    return org.id;
  }

  type Project = Awaited<ReturnType<typeof activeProject>>;
  const path = (project: { ref: string }, suffix: string, org = orgId) =>
    `/orgs/${org}/projects/${project.ref}/${suffix}`;

  /** A fake agent that really stores an encrypted object, like the real one would. */
  const writeObject = (plain: string) => async (request: { uploadTarget: { key: string } }) => {
    const hash = createHashStream();
    await store.put(
      request.uploadTarget.key,
      Readable.from([Buffer.from(plain)])
        .pipe(createEncryptStream(storage.masters))
        .pipe(hash),
    );
    return { sizeBytes: hash.bytes(), checksumSha256: hash.digest() };
  };

  const completed = (project: Project, id: string, kind = 'backups') =>
    eventually(async () => {
      const res = await as(owner).get(path(project, `${kind}/${id}`, project.organizationId));
      return res.body.status === 'COMPLETED' || res.body.status === 'FAILED' ? res.body : undefined;
    });

  async function backup(project: Project, body = { type: 'FULL', format: 'CUSTOM' }) {
    const res = await as(owner)
      .post(path(project, 'backups', project.organizationId))
      .send(body)
      .expect(202);
    return res.body as { id: string };
  }

  beforeAll(async () => {
    ({ app, agent } = await createE2eApp());
    prisma = app.get(PrismaService);
    provisioning = app.get(ProvisioningService);
    jobs = app.get(BackupJobs);
    storage = app.get(StorageService);
    store = storage.store;
    // These tests create many fake projects; the dev node's real capacity is not the point.
    await prisma.node.updateMany({ data: { maxProjects: 1000 } });
    await store.ensureBucket();

    const first = await http()
      .post('/v1/auth/signup')
      .set('Origin', ORIGIN)
      .send({
        name: 'owner backups',
        email: `backups-owner-${run}@example.com`,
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
          name: `Backups ${run}`,
          slug: `backups-${run}`,
          type: 'TEAM',
          createdById: owner.id,
        },
      })
    ).id;
    otherOrgId = (
      await prisma.organization.create({
        data: {
          name: `Backups other ${run}`,
          slug: `backups-other-${run}`,
          type: 'TEAM',
          createdById: owner.id,
        },
      })
    ).id;
    for (const id of [orgId, otherOrgId]) {
      await prisma.membership.create({
        data: { userId: owner.id, organizationId: id, role: MembershipRole.OWNER },
      });
    }
    users.admin = await signup('admin', MembershipRole.ADMIN);
    users.developer = await signup('developer', MembershipRole.DEVELOPER);
    users.viewer = await signup('viewer', MembershipRole.VIEWER);
    const base = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } });
    const email = `backups-outsider-${run}@example.com`;
    await prisma.user.create({
      data: {
        email,
        name: 'Outsider',
        passwordHash: base.passwordHash,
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
    const objects = await prisma.backup.findMany({
      where: {
        project: { organizationId: { in: [orgId, otherOrgId] } },
        storageKey: { not: null },
      },
      select: { storageKey: true },
    });
    for (const { storageKey } of objects) await store.delete(storageKey!).catch(() => undefined);
    for (const id of [orgId, otherOrgId, ...freshOrgIds]) {
      await prisma.project.updateMany({
        where: { organizationId: id, deletedAt: null },
        data: { status: 'DELETED', deletedAt: new Date() },
      });
    }
    // Every instance these tests made is fake: free the dev node's capacity again.
    await prisma.projectInstance.deleteMany({
      where: { project: { organizationId: { in: [orgId, otherOrgId, ...freshOrgIds] } } },
    });
    await prisma.node.updateMany({ data: { maxProjects: 50 } });
    await app?.close();
  }, 60_000);

  beforeEach(() => {
    agent.outcome = 'completed';
    agent.onBackup = writeObject(FAKE_DUMP);
    agent.onExport = writeObject('fake-zip-bytes');
    agent.backupCalls.length = 0;
    agent.restoreCalls.length = 0;
    agent.exportCalls.length = 0;
  });

  describe('permissions', () => {
    let project: Project;
    let done: { id: string };
    beforeAll(async () => {
      agent.onBackup = writeObject(FAKE_DUMP);
      project = await activeProject();
      done = await backup(project);
      await completed(project, done.id);
    }, 60_000);

    it.each([
      ['owner', 202],
      ['admin', 202],
      ['developer', 202],
      ['viewer', 403],
    ] as const)('%s creating a backup gets %s', async (role, status) => {
      const user = role === 'owner' ? owner : users[role];
      await as(user)
        .post(path(project, 'backups'))
        .send({ type: 'FULL', format: 'CUSTOM' })
        .expect(status);
    });

    it.each([
      ['owner', 200],
      ['admin', 200],
      ['developer', 200],
      ['viewer', 403],
    ] as const)('%s reading backups gets %s', async (role, status) => {
      const user = role === 'owner' ? owner : users[role];
      await as(user).get(path(project, 'backups')).expect(status);
      await as(user)
        .get(path(project, `backups/${done.id}`))
        .expect(status);
    });

    it.each([
      ['owner', 200],
      ['admin', 200],
      ['developer', 403],
      ['viewer', 403],
    ] as const)('%s getting a download link gets %s', async (role, status) => {
      const user = role === 'owner' ? owner : users[role];
      await as(user)
        .post(path(project, `backups/${done.id}/download-link`))
        .expect(status);
    });

    it.each([
      ['developer', 403],
      ['viewer', 403],
    ] as const)('%s restoring, scheduling and deleting get %s', async (role, status) => {
      const user = users[role];
      await as(user)
        .post(path(project, `backups/${done.id}/restore`))
        .send({ newProjectName: 'x' })
        .expect(status);
      await as(user).get(path(project, 'backup-schedule')).expect(status);
      await as(user)
        .put(path(project, 'backup-schedule'))
        .send({ enabled: true, preset: 'DAILY', hourUtc: 3, retentionDays: 7 })
        .expect(status);
      await as(user)
        .delete(path(project, `backups/${done.id}`))
        .expect(status);
    });

    it.each([
      ['owner', 202, 200],
      ['admin', 202, 200],
      ['developer', 202, 200],
      ['viewer', 403, 403],
    ] as const)('%s exporting gets %s and listing %s', async (role, createStatus, listStatus) => {
      const user = role === 'owner' ? owner : users[role];
      await as(user).post(path(project, 'exports')).send({ kind: 'CSV_ZIP' }).expect(createStatus);
      await as(user).get(path(project, 'exports')).expect(listStatus);
    });

    it('other organizations and projects get 404, anonymous gets 401', async () => {
      const foreign = await activeProject(otherOrgId);
      await http()
        .get(`/v1${path(project, 'backups')}`)
        .expect(401);
      await as(users.outsider).get(path(project, 'backups')).expect(404);
      await as(owner).get(path(foreign, 'backups')).expect(404); // foreign project via this org
      await as(owner)
        .post(path(foreign, 'backups'))
        .send({ type: 'FULL', format: 'CUSTOM' })
        .expect(404);
    });

    it('refuses a backup of a project that is not active', async () => {
      const paused = await activeProject();
      await prisma.project.update({ where: { id: paused.id }, data: { status: 'PAUSED' } });
      await as(owner)
        .post(path(paused, 'backups'))
        .send({ type: 'FULL', format: 'CUSTOM' })
        .expect(409);
      await as(owner).post(path(paused, 'exports')).send({ kind: 'CSV_ZIP' }).expect(409);
    });

    it('rejects bad input', async () => {
      await as(owner)
        .post(path(project, 'backups'))
        .send({ type: 'PARTIAL', format: 'CUSTOM' })
        .expect(400);
      await as(owner)
        .post(path(project, 'backups'))
        .send({ type: 'FULL', format: 'TAR' })
        .expect(400);
      await as(owner)
        .post(path(project, 'backups'))
        .send({ type: 'FULL', format: 'CUSTOM', extra: 1 })
        .expect(400);
      await as(owner).post(path(project, 'exports')).send({ kind: 'XML' }).expect(400);
      await as(owner)
        .post(path(project, 'exports'))
        .send({ kind: 'CSV_ZIP', tables: ['nodot'] })
        .expect(409);
    });
  });

  describe('backup lifecycle', () => {
    it('runs to COMPLETED, tells the agent where to upload, and audits without secrets', async () => {
      const project = await activeProject();
      const created = await backup(project);
      const finished = await completed(project, created.id);
      expect(finished).toMatchObject({
        status: 'COMPLETED',
        trigger: 'MANUAL',
        type: 'FULL',
        format: 'CUSTOM',
      });
      expect(finished.sizeBytes).toBeGreaterThan(0);
      expect(finished.expiresAt).toBeNull();
      expect(agent.backupCalls.at(-1)!.request.uploadTarget.key).toBe(
        `backups/${project.ref}/${created.id}`,
      );

      // The object is ciphertext.
      const bytes: Buffer[] = [];
      for await (const part of await store.get(`backups/${project.ref}/${created.id}`))
        bytes.push(part as Buffer);
      const stored = Buffer.concat(bytes);
      expect(stored.subarray(0, 5).toString()).toBe('SPXE1');
      expect(stored.includes('PGDMP')).toBe(false);

      const audit = await prisma.auditLog.findMany({
        where: { organizationId: orgId, targetId: project.id, action: { startsWith: 'backup.' } },
      });
      expect(audit.map((entry) => entry.action).sort()).toEqual([
        'backup.completed',
        'backup.created',
      ]);
      const text = JSON.stringify(audit);
      expect(text).not.toContain('SPXE');
      expect(text).not.toContain(storage.masters.keys.get('v1')!.toString('base64'));
      expect(text).not.toContain('storageKey');
    });

    it('records a failure with the reason and leaves no object', async () => {
      const project = await activeProject();
      agent.outcome = 'failed';
      agent.failure = { error: 'pg_dump: error: could not connect', errorCode: undefined };
      const created = await backup(project);
      const finished = await completed(project, created.id);
      expect(finished).toMatchObject({
        status: 'FAILED',
        errorMessage: 'pg_dump: error: could not connect',
      });
      expect(await store.head(`backups/${project.ref}/${created.id}`)).toBeNull();
      expect(
        await prisma.auditLog.count({ where: { targetId: project.id, action: 'backup.failed' } }),
      ).toBe(1);
    });

    it('answers 409 at the limit of 20 stored backups', async () => {
      const project = await activeProject();
      await prisma.backup.createMany({
        data: Array.from({ length: 20 }, () => ({
          projectId: project.id,
          type: 'FULL' as const,
          format: 'CUSTOM' as const,
          trigger: 'MANUAL' as const,
          status: 'COMPLETED' as const,
          postgresVersion: '17',
        })),
      });
      const res = await as(owner)
        .post(path(project, 'backups'))
        .send({ type: 'FULL', format: 'CUSTOM' })
        .expect(409);
      expect(res.body.message).toMatch(/20 backups/);
      // Deleting one makes room again.
      const [first] = await prisma.backup.findMany({ where: { projectId: project.id }, take: 1 });
      await as(owner)
        .delete(path(project, `backups/${first!.id}`))
        .expect(204);
      await as(owner)
        .post(path(project, 'backups'))
        .send({ type: 'FULL', format: 'CUSTOM' })
        .expect(202);
    });

    it('deletes the object first, then marks the backup DELETED', async () => {
      const project = await activeProject();
      const created = await backup(project);
      await completed(project, created.id);
      const key = `backups/${project.ref}/${created.id}`;
      expect(await store.head(key)).not.toBeNull();
      await as(owner)
        .delete(path(project, `backups/${created.id}`))
        .expect(204);
      expect(await store.head(key)).toBeNull();
      await as(owner)
        .get(path(project, `backups/${created.id}`))
        .expect(404);
      expect((await as(owner).get(path(project, 'backups')).expect(200)).body).toHaveLength(0);
      expect(
        await prisma.auditLog.count({ where: { targetId: project.id, action: 'backup.deleted' } }),
      ).toBe(1);
    });
  });

  describe('download links', () => {
    it('work once signed, stream the decrypted file, and are audited', async () => {
      const project = await activeProject();
      const created = await backup(project);
      await completed(project, created.id);
      const link = await as(owner)
        .post(path(project, `backups/${created.id}/download-link`))
        .expect(200);
      expect(link.body.url).toMatch(/^\/v1\/downloads\//);
      expect(new Date(link.body.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(300_000);
      expect(link.headers['cache-control']).toContain('no-store');

      // No cookies: the link itself is the credential.
      const file = await http().get(link.body.url).buffer(true).parse(binary).expect(200);
      expect(file.headers['content-disposition']).toMatch(/attachment; filename=".*\.dump"/);
      expect(file.headers['cache-control']).toBe('no-store');
      expect((file.body as Buffer).toString()).toBe(FAKE_DUMP);
      expect(
        await prisma.auditLog.count({
          where: { targetId: project.id, action: 'backup.downloaded' },
        }),
      ).toBe(1);
    });

    it('fail after expiry, when tampered with, and when the backup is gone', async () => {
      const project = await activeProject();
      const created = await backup(project);
      await completed(project, created.id);
      const claims = { kind: 'backup' as const, id: created.id, userId: owner.id };
      const fresh = storage.tokens.sign({ ...claims, exp: Math.floor(Date.now() / 1000) + 60 });
      const expired = storage.tokens.sign({ ...claims, exp: Math.floor(Date.now() / 1000) - 1 });
      await http().get(`/v1/downloads/${fresh}`).buffer(true).parse(binary).expect(200);
      await http().get(`/v1/downloads/${expired}`).expect(401);
      await http()
        .get(`/v1/downloads/${fresh.slice(0, -2)}xx`)
        .expect(401);
      await http()
        .get(`/v1/downloads/${fresh.split('.')[0]}.AAAA`)
        .expect(401);
      await http().get('/v1/downloads/not-a-token-at-all-not-a-token').expect(401);
      await as(owner)
        .delete(path(project, `backups/${created.id}`))
        .expect(204);
      await http().get(`/v1/downloads/${fresh}`).expect(404);
    });

    it('are limited to 10 per minute per user', async () => {
      const project = await activeProject();
      const created = await backup(project);
      await completed(project, created.id);
      const statuses: number[] = [];
      for (let i = 0; i < 12; i++) {
        statuses.push(
          (await as(users.admin).post(path(project, `backups/${created.id}/download-link`))).status,
        );
      }
      // 10 per minute per user (this user may have used a few already in this minute).
      const firstLimited = statuses.indexOf(429);
      expect(firstLimited).toBeGreaterThanOrEqual(7);
      expect(firstLimited).toBeLessThanOrEqual(10);
      expect(statuses.slice(firstLimited).every((s) => s === 429)).toBe(true);
    });
  });

  describe('restore', () => {
    it('never exposes the new project as an empty ACTIVE project: it goes straight to RESTORING', async () => {
      const fresh = await freshOrg();
      const source = await activeProject(fresh);
      const created = await backup(source);
      await completed(source, created.id);
      const transitions: string[] = [];
      const state = app.get(ProjectStateService);
      const original = state.transition.bind(state);
      const spy = jest.spyOn(state, 'transition').mockImplementation((id, to, extra) => {
        transitions.push(`${id}:${to}`);
        return original(id, to, extra);
      });
      try {
        const res = await as(owner)
          .post(path(source, `backups/${created.id}/restore`, fresh))
          .send({ newProjectName: `Never empty ${run}` })
          .expect(202);
        await eventually(async () => {
          const job = (await as(owner).get(path(source, `restores/${res.body.id}`, fresh))).body;
          return job.status === 'COMPLETED' ? job : undefined;
        }, 30_000);
        const target = await prisma.restoreJob.findUniqueOrThrow({ where: { id: res.body.id } });
        const own = transitions
          .filter((entry) => entry.startsWith(`${target.targetProjectId}:`))
          .map((entry) => entry.split(':')[1]);
        expect(own[0]).toBe('PROVISIONING');
        expect(own.indexOf('RESTORING')).toBeGreaterThan(-1);
        expect(own.indexOf('ACTIVE')).toBeGreaterThan(own.indexOf('RESTORING'));
        expect(own.filter((status) => status === 'ACTIVE')).toHaveLength(1);
      } finally {
        spy.mockRestore();
      }
    });

    it('creates a NEW project, fills it through the agent and leaves the source untouched', async () => {
      const fresh = await freshOrg();
      const source = await activeProject(fresh);
      const created = await backup(source);
      await completed(source, created.id);

      const res = await as(owner)
        .post(path(source, `backups/${created.id}/restore`, fresh))
        .send({ newProjectName: `Restored ${run}`, tier: 'DEDICATED' })
        .expect(202);
      const restoreId = res.body.id as string;
      const done = await eventually(async () => {
        const status = (
          await as(owner)
            .get(path(source, `restores/${restoreId}`, fresh))
            .expect(200)
        ).body;
        return status.status === 'COMPLETED' || status.status === 'FAILED' ? status : undefined;
      }, 30_000);
      expect(done).toMatchObject({ status: 'COMPLETED', targetProjectName: `Restored ${run}` });

      const target = await prisma.project.findFirstOrThrow({
        where: { slug: done.targetProjectSlug, organizationId: fresh },
        include: { instance: true },
      });
      expect(target.id).not.toBe(source.id);
      expect(target.status).toBe('ACTIVE');
      expect(target.tier).toBe('DEDICATED');
      expect(target.postgresVersion).toBe(source.postgresVersion);
      const call = agent.restoreCalls.at(-1)!;
      expect(call.id).toBe(target.instance!.id); // the NEW instance
      expect(call.id).not.toBe(source.instance!.id);
      expect(call.request.targetInstance).toBe(target.instance!.id);
      expect(call.request.downloadFrom.key).toBe(`backups/${source.ref}/${created.id}`);
      expect((await prisma.project.findUniqueOrThrow({ where: { id: source.id } })).status).toBe(
        'ACTIVE',
      );
      const actions = (
        await prisma.auditLog.findMany({
          where: { targetId: source.id, action: { startsWith: 'backup.restore' } },
        })
      ).map((entry) => entry.action);
      expect(actions.sort()).toEqual(['backup.restore_completed', 'backup.restore_started']);
    });

    it('marks the new project FAILED with the reason when the restore fails; the original is untouched', async () => {
      const fresh = await freshOrg();
      const source = await activeProject(fresh);
      const created = await backup(source);
      await completed(source, created.id);
      agent.outcome = 'failed';
      agent.failure = {
        error: 'The backup file failed its integrity check',
        errorCode: 'integrity',
      };

      const res = await as(owner)
        .post(path(source, `backups/${created.id}/restore`, fresh))
        .send({ newProjectName: `Broken ${run}` })
        .expect(202);
      const done = await eventually(async () => {
        const status = (await as(owner).get(path(source, `restores/${res.body.id}`, fresh))).body;
        return status.status === 'FAILED' || status.status === 'COMPLETED' ? status : undefined;
      }, 30_000);
      expect(done.status).toBe('FAILED');
      expect(done.errorMessage).toContain('integrity');
      const target = await prisma.project.findFirstOrThrow({
        where: { slug: done.targetProjectSlug, organizationId: fresh },
      });
      expect(target.status).toBe('FAILED');
      expect(target.statusMessage).toContain('integrity');
      const sourceNow = await prisma.project.findUniqueOrThrow({ where: { id: source.id } });
      expect(sourceNow.status).toBe('ACTIVE');
      expect(
        await prisma.backup.count({ where: { projectId: source.id, status: 'COMPLETED' } }),
      ).toBe(1);
      expect(
        await prisma.auditLog.count({
          where: { targetId: source.id, action: 'backup.restore_failed' },
        }),
      ).toBe(1);
    });

    it('only restores completed backups', async () => {
      const project = await activeProject();
      agent.outcome = 'running';
      const pending = await backup(project);
      await as(owner)
        .post(path(project, `backups/${pending.id}/restore`))
        .send({ newProjectName: 'Nope' })
        .expect(409);
      // Let the running job finish, so closing the app does not wait for it.
      agent.operations.set(pending.id, {
        id: pending.id,
        kind: 'backup',
        status: 'failed',
        progress: 'Done',
        error: 'stopped by the test',
      });
      await completed(project, pending.id);
    });
  });

  describe('exports', () => {
    it('complete, download, expire after 24 hours and are cleaned up', async () => {
      const project = await activeProject();
      const res = await as(users.developer)
        .post(path(project, 'exports'))
        .send({ kind: 'JSON_LINES_ZIP', tables: ['public.users'] })
        .expect(202);
      const id = res.body.id as string;
      expect(new Date(res.body.expiresAt).getTime() - Date.now()).toBeGreaterThan(23.9 * 3_600_000);
      const done = await eventually(async () => {
        const list = (await as(owner).get(path(project, 'exports')).expect(200)).body as {
          id: string;
          status: string;
        }[];
        const row = list.find((entry) => entry.id === id);
        return row && row.status !== 'PENDING' && row.status !== 'RUNNING' ? row : undefined;
      });
      expect(done.status).toBe('COMPLETED');
      expect(agent.exportCalls.at(-1)!.request).toMatchObject({
        kind: 'JSON_LINES_ZIP',
        tables: ['public.users'],
      });

      const link = await as(users.developer)
        .post(path(project, `exports/${id}/download-link`))
        .expect(200);
      const file = await http().get(link.body.url).buffer(true).parse(binary).expect(200);
      expect(file.headers['content-disposition']).toMatch(/\.zip"/);
      expect((file.body as Buffer).toString()).toBe('fake-zip-bytes');
      expect(
        await prisma.auditLog.count({
          where: { targetId: project.id, action: 'export.downloaded' },
        }),
      ).toBe(1);

      // Simulate the clock: 25 hours later the cleanup removes it and links stop working.
      const key = `exports/${project.ref}/${id}`;
      expect(await store.head(key)).not.toBeNull();
      await prisma.export.update({
        where: { id },
        data: { expiresAt: new Date(Date.now() - 3_600_000) },
      });
      await as(owner)
        .post(path(project, `exports/${id}/download-link`))
        .expect(410);
      const stats = await jobs.cleanup();
      expect(stats.exports).toBeGreaterThanOrEqual(1);
      expect(await store.head(key)).toBeNull();
      expect((await prisma.export.findUniqueOrThrow({ where: { id } })).status).toBe('DELETED');
      await http().get(link.body.url).expect(404);
    });

    it('a failed export is reported and leaves no object', async () => {
      const project = await activeProject();
      agent.outcome = 'failed';
      agent.failure = {
        error: 'The export is larger than the 2048 MB limit',
        errorCode: 'too_large',
      };
      const res = await as(owner)
        .post(path(project, 'exports'))
        .send({ kind: 'CSV_ZIP' })
        .expect(202);
      const done = await eventually(async () => {
        const row = (await as(owner).get(path(project, 'exports'))).body.find(
          (e: { id: string }) => e.id === res.body.id,
        );
        return row.status === 'FAILED' ? row : undefined;
      });
      expect(done.errorMessage).toContain('2048 MB');
      expect(await store.head(`exports/${project.ref}/${res.body.id}`)).toBeNull();
    });
  });

  describe('schedule, scheduler and retention', () => {
    it('validates and stores the schedule', async () => {
      const project = await activeProject();
      const initial = await as(owner).get(path(project, 'backup-schedule')).expect(200);
      expect(initial.body).toMatchObject({ enabled: false, preset: 'DAILY', retentionDays: 7 });
      const put = (body: object) => as(owner).put(path(project, 'backup-schedule')).send(body);
      await put({ enabled: true, preset: 'DAILY', hourUtc: 24, retentionDays: 7 }).expect(400);
      await put({ enabled: true, preset: 'DAILY', hourUtc: 3, retentionDays: 36 }).expect(400);
      await put({ enabled: true, preset: 'DAILY', hourUtc: 3, retentionDays: 0 }).expect(400);
      await put({ enabled: true, preset: 'MONTHLY', hourUtc: 3, retentionDays: 7 }).expect(400);
      const saved = await put({
        enabled: true,
        preset: 'WEEKLY',
        hourUtc: 5,
        retentionDays: 14,
      }).expect(200);
      expect(saved.body).toMatchObject({
        enabled: true,
        preset: 'WEEKLY',
        hourUtc: 5,
        retentionDays: 14,
      });
      expect(new Date(saved.body.nextRunAt).getUTCDay()).toBe(0); // Sunday
      expect(new Date(saved.body.nextRunAt).getUTCHours()).toBe(5);
      await put({ enabled: false, preset: 'WEEKLY', hourUtc: 5, retentionDays: 14 }).expect(200);
      expect((await as(owner).get(path(project, 'backup-schedule'))).body.nextRunAt).toBeNull();
      expect(
        await prisma.auditLog.count({
          where: { targetId: project.id, action: 'backup.schedule_updated' },
        }),
      ).toBe(2);
    });

    it('two schedulers racing for the same slot create exactly one backup', async () => {
      const project = await activeProject();
      await as(owner)
        .put(path(project, 'backup-schedule'))
        .send({ enabled: true, preset: 'DAILY', hourUtc: 3, retentionDays: 10 })
        .expect(200);
      await prisma.backupSchedule.update({
        where: { projectId: project.id },
        data: { nextRunAt: new Date(Date.now() - 60_000) },
      });

      const results = await Promise.all([
        jobs.schedulerTick(),
        jobs.schedulerTick(),
        jobs.schedulerTick(),
      ]);
      expect(results.reduce((sum, n) => sum + n, 0)).toBeGreaterThanOrEqual(1);
      const scheduled = await prisma.backup.findMany({
        where: { projectId: project.id, trigger: 'SCHEDULED' },
      });
      expect(scheduled).toHaveLength(1);
      expect(scheduled[0]!.createdById).toBeNull();
      const days = (scheduled[0]!.expiresAt!.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(9.9);
      expect(days).toBeLessThan(10.1);
      const schedule = await prisma.backupSchedule.findUniqueOrThrow({
        where: { projectId: project.id },
      });
      expect(schedule.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
      expect(schedule.lastRunAt).not.toBeNull();
      // The same slot never fires twice.
      expect(await jobs.schedulerTick()).toBe(0);
      await eventually(async () => {
        const row = await prisma.backup.findUniqueOrThrow({ where: { id: scheduled[0]!.id } });
        return row.status === 'COMPLETED' ? row : undefined;
      });
    });

    it('skips projects that are not active and disabled schedules', async () => {
      const project = await activeProject();
      await as(owner)
        .put(path(project, 'backup-schedule'))
        .send({ enabled: true, preset: 'DAILY', hourUtc: 3, retentionDays: 7 })
        .expect(200);
      await prisma.backupSchedule.update({
        where: { projectId: project.id },
        data: { nextRunAt: new Date(Date.now() - 1000) },
      });
      await prisma.project.update({ where: { id: project.id }, data: { status: 'PAUSED' } });
      await jobs.schedulerTick();
      expect(await prisma.backup.count({ where: { projectId: project.id } })).toBe(0);
    });

    it('retention deletes expired backups, object first, and keeps the others', async () => {
      const project = await activeProject();
      const old = await backup(project);
      const keep = await backup(project);
      await completed(project, old.id);
      await completed(project, keep.id);
      await prisma.backup.update({
        where: { id: old.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await prisma.backup.update({
        where: { id: keep.id },
        data: { expiresAt: new Date(Date.now() + 86_400_000) },
      });

      const stats = await jobs.cleanup();
      expect(stats.backups).toBeGreaterThanOrEqual(1);
      expect(await store.head(`backups/${project.ref}/${old.id}`)).toBeNull();
      expect((await prisma.backup.findUniqueOrThrow({ where: { id: old.id } })).status).toBe(
        'DELETED',
      );
      expect(await store.head(`backups/${project.ref}/${keep.id}`)).not.toBeNull();
      expect((await prisma.backup.findUniqueOrThrow({ where: { id: keep.id } })).status).toBe(
        'COMPLETED',
      );
    });

    it('fails jobs that never finished and removes abandoned temporary objects', async () => {
      const project = await activeProject();
      const stuck = await prisma.backup.create({
        data: {
          projectId: project.id,
          type: 'FULL',
          format: 'CUSTOM',
          trigger: 'MANUAL',
          status: 'RUNNING',
          postgresVersion: '17',
          createdAt: new Date(Date.now() - 5 * 3_600_000),
        },
      });
      await store.put('tmp/abandoned/e2e-object', Readable.from([Buffer.from('x')]));
      const stats = await jobs.cleanup(new Date(Date.now() + 2 * 3_600_000));
      expect(stats.stuck).toBeGreaterThanOrEqual(1);
      expect(stats.temp).toBeGreaterThanOrEqual(1);
      expect((await prisma.backup.findUniqueOrThrow({ where: { id: stuck.id } })).status).toBe(
        'FAILED',
      );
      expect(await store.head('tmp/abandoned/e2e-object')).toBeNull();
    });

    it('fails running jobs the agent no longer knows (startup check) and restores that hang', async () => {
      const fresh = await freshOrg();
      const project = await activeProject(fresh);
      const old = new Date(Date.now() - 10 * 60_000);
      const lostBackup = await prisma.backup.create({
        data: {
          projectId: project.id,
          type: 'FULL',
          format: 'CUSTOM',
          trigger: 'MANUAL',
          status: 'RUNNING',
          postgresVersion: '17',
          createdAt: old,
        },
      });
      const lostExport = await prisma.export.create({
        data: {
          projectId: project.id,
          kind: 'CSV_ZIP',
          status: 'RUNNING',
          tables: ['public.t'],
          createdById: owner.id,
          expiresAt: new Date(Date.now() + 86_400_000),
          createdAt: old,
        },
      });
      const fine = await prisma.backup.create({
        data: {
          projectId: project.id,
          type: 'FULL',
          format: 'CUSTOM',
          trigger: 'MANUAL',
          status: 'RUNNING',
          postgresVersion: '17',
          createdAt: old,
        },
      });
      agent.operations.set(fine.id, {
        id: fine.id,
        status: 'running',
        progress: 'Dumping',
      } as never);

      // Without the agent check nothing is stopped: these are young.
      expect(await jobs.failStuck(new Date(), false)).toBe(0);
      expect(await jobs.failStuck(new Date(), true)).toBeGreaterThanOrEqual(2);
      const status = async (model: 'backup' | 'export', id: string) =>
        (await (prisma[model] as unknown as {
          findUniqueOrThrow: (args: unknown) => Promise<{ status: string; errorMessage: string | null }>;
        }).findUniqueOrThrow({ where: { id } }));
      expect(await status('backup', lostBackup.id)).toMatchObject({
        status: 'FAILED',
        errorMessage: expect.stringContaining('no longer has this operation'),
      });
      expect((await status('export', lostExport.id)).status).toBe('FAILED');
      expect((await status('backup', fine.id)).status).toBe('RUNNING');
      await prisma.backup.update({ where: { id: fine.id }, data: { status: 'FAILED' } });
    });

    it('fails a restore that hangs and marks the new project FAILED with the reason', async () => {
      const fresh = await freshOrg();
      const source = await activeProject(fresh);
      const target = await activeProject(fresh);
      const done = await backup(source);
      await completed(source, done.id);
      await prisma.project.update({ where: { id: target.id }, data: { status: 'RESTORING' } });
      const job = await prisma.restoreJob.create({
        data: {
          backupId: done.id,
          sourceProjectId: source.id,
          targetProjectId: target.id,
          createdById: owner.id,
          status: 'RUNNING',
          createdAt: new Date(Date.now() - 3 * 3_600_000),
        },
      });
      await jobs.failStuck(new Date(), false);
      expect((await prisma.restoreJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe(
        'FAILED',
      );
      const failed = await prisma.project.findUniqueOrThrow({ where: { id: target.id } });
      expect(failed.status).toBe('FAILED');
      expect(failed.statusMessage).toContain('Restore failed: The operation did not finish');
    });
  });

  describe('final backup when deleting a project', () => {
    it('takes a backup before the database is removed and keeps it for 7 days', async () => {
      const project = await activeProject();
      agent.calls.length = 0;
      await as(owner)
        .delete(`/orgs/${orgId}/projects/${project.ref}`)
        .send({ confirmName: project.name, keepFinalBackup: true })
        .expect(204);
      const final = await eventually(async () => {
        const row = await prisma.backup.findFirst({
          where: { projectId: project.id, trigger: 'PRE_DELETE' },
        });
        const gone = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
        return row?.status === 'COMPLETED' && gone.status === 'DELETED' ? row : undefined;
      }, 30_000);
      const days = (final.expiresAt!.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(6.9);
      expect(days).toBeLessThan(7.1);
      const ops = agent.calls.map((call) => call.op);
      expect(ops.indexOf('backup')).toBeGreaterThanOrEqual(0);
      expect(ops.indexOf('backup')).toBeLessThan(ops.indexOf('delete'));
      expect(await store.head(`backups/${project.ref}/${final.id}`)).not.toBeNull();
      await store.delete(`backups/${project.ref}/${final.id}`);
    });

    it('lists deleted projects with a retained final backup and restores one into a NEW project', async () => {
      const fresh = await freshOrg();
      const project = await activeProject(fresh);
      await as(owner)
        .delete(`/orgs/${fresh}/projects/${project.ref}`)
        .send({ confirmName: project.name, keepFinalBackup: true })
        .expect(204);
      const item = await eventually(async () => {
        const list = (await as(owner).get(`/orgs/${fresh}/deleted-projects`)).body as {
          projectId: string;
          name: string;
          daysRemaining: number;
          backupId: string;
        }[];
        return list.find((entry) => entry.projectId === project.id);
      }, 30_000);
      expect(item.name).toBe(project.name);
      expect(item.daysRemaining).toBeGreaterThanOrEqual(6);
      expect(item.daysRemaining).toBeLessThanOrEqual(7);

      // backup.restore only: OWNER and ADMIN may, DEVELOPER and VIEWER may not.
      await as(users.admin).get(`/orgs/${orgId}/deleted-projects`).expect(200);
      await as(users.developer).get(`/orgs/${orgId}/deleted-projects`).expect(403);
      await as(users.viewer).get(`/orgs/${orgId}/deleted-projects`).expect(403);
      await as(users.outsider).get(`/orgs/${orgId}/deleted-projects`).expect(404);

      const started = await as(owner)
        .post(`/orgs/${fresh}/deleted-projects/${project.id}/restore`)
        .send({ newProjectName: `Undeleted ${run}` })
        .expect(202);
      const done = await eventually(async () => {
        const job = (
          await as(owner)
            .get(`/orgs/${fresh}/deleted-projects/${project.id}/restores/${started.body.id}`)
            .expect(200)
        ).body;
        return job.status === 'COMPLETED' || job.status === 'FAILED' ? job : undefined;
      }, 30_000);
      expect(done.status).toBe('COMPLETED');
      expect(done.targetProjectName).toBe(`Undeleted ${run}`);
      expect(
        (await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status,
      ).toBe('DELETED');
    });

    it('does nothing extra by default', async () => {
      const project = await activeProject();
      await as(owner)
        .delete(`/orgs/${orgId}/projects/${project.ref}`)
        .send({ confirmName: project.name })
        .expect(204);
      await eventually(async () => {
        const gone = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
        return gone.status === 'DELETED' ? true : undefined;
      }, 30_000);
      expect(await prisma.backup.count({ where: { projectId: project.id } })).toBe(0);
    });
  });

  describe('secrets', () => {
    it('no response carries storage credentials, keys or storage paths', async () => {
      const project = await activeProject();
      const created = await backup(project);
      await completed(project, created.id);
      const exported = await as(owner)
        .post(path(project, 'exports'))
        .send({ kind: 'CSV_ZIP' })
        .expect(202);
      await eventually(async () => {
        const rows = (await as(owner).get(path(project, 'exports'))).body as { status: string }[];
        return rows[0]!.status === 'COMPLETED' ? true : undefined;
      });
      const bodies = [
        (await as(owner).get(path(project, 'backups'))).text,
        (await as(owner).get(path(project, `backups/${created.id}`))).text,
        (await as(owner).post(path(project, `backups/${created.id}/download-link`))).text,
        (await as(owner).get(path(project, 'exports'))).text,
        (await as(owner).get(path(project, 'backup-schedule'))).text,
        JSON.stringify(exported.body),
      ].join('\n');
      const forbidden = [
        process.env.S3_SECRET_KEY ?? 'spernix-dev-secret',
        storage.masters.keys.get('v1')!.toString('base64'),
        'storageKey',
        'checksum',
        'encryptionKey',
        `backups/${project.ref}`,
        'SPXE1',
      ];
      for (const needle of forbidden) expect(bodies).not.toContain(needle);
    });
  });
});

/** Collects a binary response body for supertest. */
function binary(response: request.Response, callback: (error: Error | null, body: Buffer) => void) {
  const res = response as unknown as NodeJS.ReadableStream;
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
  res.on('error', (error: Error) => callback(error, Buffer.alloc(0)));
}

void randomBytes;
