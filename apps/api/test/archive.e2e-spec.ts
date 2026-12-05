import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { TRANSFER } from '@pg-pilot/types';
import { ArchiveService } from '../src/archive/archive.service';
import { archiveRunId, nextArchiveSlot, ageSelections } from '../src/archive/schedule';
import { PrismaService } from '../src/prisma/prisma.service';
import { FakeAgentClient } from './support/fake-agent-client';
import { InMemoryMailService } from './support/in-memory-mail.service';
import {
  createE2eApp,
  cookieHeader,
  jarFrom,
  eventually,
  ORIGIN,
  type Jar,
} from './support/e2e-app';

describe('archive rules and two scheduler replicas', () => {
  let app: NestExpressApplication,
    replica: NestExpressApplication,
    db: PrismaService,
    scheduler: ArchiveService,
    second: ArchiveService,
    agent: FakeAgentClient,
    mail: InMemoryMailService,
    secondMail: InMemoryMailService,
    org: string,
    source: string,
    target: string,
    other: string;
  const users: Record<string, { id: string; jar: Jar }> = {};
  const http = () => request(app.getHttpServer());
  const auth = (role: string, verb: 'get' | 'post' | 'patch' | 'delete', path: string) =>
    http()
      [verb]('/v1' + path)
      .set('Cookie', cookieHeader(users[role]!.jar))
      .set('Origin', ORIGIN);
  const base = () => `/orgs/${org}/projects/${source}/archive-rules`;
  const body = () => ({
    name: 'Old events',
    selections: [{ schema: 'public', table: 'events', mode: 'RANGE', dateColumn: 'at' }],
    olderThanDays: 30,
    schedulePreset: 'DAILY',
    hourUtc: 3,
    mode: 'COPY',
    target: { projectId: target },
    options: {
      conflict: 'SKIP',
      foreignKeys: 'AUTO',
      batchRows: 1000,
      bytesPerSecond: TRANSFER.bytesPerSecond,
      autoRaiseTarget: false,
      maxExtraQuotaGb: 0,
    },
    maxRowsPerRun: 1000,
    enabled: true,
  });
  async function preview(d = body()) {
    const r = await auth('OWNER', 'post', base() + '/preview')
      .send(d)
      .expect(200);
    return { ...d, previewToken: r.body.previewToken };
  }
  async function create(d = body()) {
    return (
      await auth('OWNER', 'post', base())
        .send(await preview(d))
        .expect(201)
    ).body.id as string;
  }
  beforeAll(async () => {
    ({ app, agent, mail } = await createE2eApp());
    ({ app: replica, mail: secondMail } = await createE2eApp());
    await app.listen(0, '127.0.0.1');
    await replica.listen(0, '127.0.0.1');
    db = app.get(PrismaService);
    scheduler = app.get(ArchiveService);
    second = replica.get(ArchiveService);
    for (const role of ['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER', 'UNVERIFIED']) {
      const r = await http()
        .post('/v1/auth/signup')
        .set('Origin', ORIGIN)
        .send({
          name: role,
          email: `archive-${role}-${randomUUID()}@example.com`,
          password: 'correct horse battery',
        })
        .expect(201);
      users[role] = { id: r.body.id, jar: jarFrom(r) };
      if (role !== 'UNVERIFIED')
        await db.user.update({ where: { id: r.body.id }, data: { emailVerifiedAt: new Date() } });
    }
    org = (
      await auth('OWNER', 'post', '/orgs')
        .send({ name: 'Archive ' + randomUUID().slice(0, 8) })
        .expect(201)
    ).body.id;
    for (const role of ['ADMIN', 'DEVELOPER', 'VIEWER', 'UNVERIFIED'])
      await db.membership.create({
        data: {
          organizationId: org,
          userId: users[role]!.id,
          role: role === 'UNVERIFIED' ? 'ADMIN' : (role as 'ADMIN' | 'DEVELOPER' | 'VIEWER'),
        },
      });
    other = (
      await auth('OWNER', 'post', '/orgs')
        .send({ name: 'Other archive ' + randomUUID().slice(0, 8) })
        .expect(201)
    ).body.id;
    const project = async () => {
      const r = await auth('OWNER', 'post', `/orgs/${org}/projects`)
        .send({
          name: 'Archive ' + randomUUID().slice(0, 8),
          tier: 'STARTER',
          environment: 'DEVELOPMENT',
          postgresVersion: '17',
        })
        .expect(201);
      await eventually(
        async () =>
          (await db.project.findUniqueOrThrow({ where: { id: r.body.id } })).status === 'ACTIVE' ||
          undefined,
      );
      return r.body.id as string;
    };
    source = await project();
    target = await project();
    agent.transferResponder = async () => ({
      tables: [],
      warnings: [],
      dependencyOrder: [],
      estimatedBytes: 100,
      estimatedSeconds: 1,
      targetBytes: 100,
      targetLimitBytes: 2 * 1024 ** 3,
      quotaFits: true,
    });
  }, 120000);
  afterAll(async () => {
    if (db && source) {
      await db.archiveRule.updateMany({ where: { projectId: source }, data: { enabled: false } });
      await db.dataTransfer.updateMany({
        where: { sourceProjectId: source },
        data: { status: 'CANCELLED', finishedAt: new Date() },
      });
    }
    await replica?.close();
    await app?.close();
  }, 60000);
  it.each(['OWNER', 'ADMIN', 'DEVELOPER'])('%s reads rules', async (role) => {
    await auth(role, 'get', base()).expect(200);
  });
  it.each(['DEVELOPER', 'VIEWER', 'UNVERIFIED'])(
    '%s cannot preview/create/manage',
    async (role) => {
      await auth(role, 'post', base() + '/preview')
        .send(body())
        .expect(403);
      await auth(role, 'post', base()).send(body()).expect(403);
    },
  );
  it('hides reads from VIEWER and unverified users', async () => {
    await auth('VIEWER', 'get', base()).expect(403);
    await auth('UNVERIFIED', 'get', base()).expect(403);
  });
  it('validates dates, caps, target exclusivity and requires a bound preview', async () => {
    await auth('OWNER', 'post', base()).send(body()).expect(400);
    for (const change of [
      { newerThanDays: 20 },
      { hourUtc: 24 },
      { maxRowsPerRun: 1000001 },
      { sql: 'private input' },
      { target: { projectId: target, newProject: { name: 'duplicate' } } },
    ])
      await auth('OWNER', 'post', base() + '/preview')
        .send({ ...body(), ...change })
        .expect(400);
    const d = await preview();
    await auth('OWNER', 'post', base())
      .send({ ...d, olderThanDays: 31 })
      .expect(400);
  });
  it('MOVE creation requires typed source name and backup acknowledgement', async () => {
    const d = await preview({ ...body(), mode: 'MOVE' });
    await auth('OWNER', 'post', base()).send(d).expect(400);
    const p = await db.project.findUniqueOrThrow({ where: { id: source } });
    const r = await auth('OWNER', 'post', base())
      .send({ ...d, confirmName: p.name, backupAcknowledged: true })
      .expect(201);
    expect(r.body.moveAuthorizedAt).toBeTruthy();
    await auth('OWNER', 'delete', base() + '/' + r.body.id).expect(204);
  });
  it('CRUD, single-use receipt, scoped 404, dry-run and pause/resume', async () => {
    const d = await preview();
    const r = await auth('ADMIN', 'post', base()).send(d).expect(400); // actor-bound receipt
    void r;
    const id = (await auth('OWNER', 'post', base()).send(d).expect(201)).body.id;
    await auth('OWNER', 'post', base()).send(d).expect(400);
    await auth('OWNER', 'get', `/orgs/${other}/projects/${source}/archive-rules/${id}`).expect(404);
    await auth('DEVELOPER', 'get', base() + '/' + id + '/runs').expect(200);
    await auth('DEVELOPER', 'post', base() + '/' + id + '/pause').expect(403);
    await auth('OWNER', 'post', base() + '/' + id + '/dry-run').expect(200);
    await auth('OWNER', 'post', base() + '/' + id + '/pause').expect(200);
    await auth('OWNER', 'post', base() + '/' + id + '/run-now').expect(409);
    await auth('ADMIN', 'post', base() + '/' + id + '/resume').expect(200);
    await auth('OWNER', 'patch', base() + '/' + id)
      .send(await preview({ ...body(), name: 'Edited' }))
      .expect(200);
    await auth('OWNER', 'delete', base() + '/' + id).expect(204);
    await auth('OWNER', 'get', base() + '/' + id).expect(404);
  });
  it('two real API instances claim exactly one missed slot and do not overlap', async () => {
    const id = await create(),
      slot = new Date(Date.now() - 3 * 86400000),
      now = new Date();
    await db.archiveRule.update({ where: { id }, data: { nextRunAt: slot } });
    const claimed = await Promise.all([scheduler.enqueue(id, now), second.enqueue(id, now)]);
    const jobs = await db.dataTransfer.findMany({ where: { ruleId: id } });
    expect(claimed.filter(Boolean)).toHaveLength(1);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.id).toBe(archiveRunId(id, slot));
    expect(jobs[0]!.slotAt).toEqual(slot);
    const rule = await db.archiveRule.findUniqueOrThrow({ where: { id } });
    expect(rule.nextRunAt.getTime()).toBeGreaterThan(now.getTime());
    expect(await second.enqueue(id, new Date(now.getTime() + 1000), true)).toBeNull();
    const snapshot = jobs[0]!.options as {
      tables: { to: string }[];
      archive: { cutoff: string; maxRows: number };
    };
    expect(snapshot.archive.cutoff).toBe(now.toISOString());
    expect(snapshot.archive.maxRows).toBe(1000);
    expect(snapshot.tables[0]!.to).toBe(new Date(now.getTime() - 30 * 86400000).toISOString());
    await db.dataTransfer.update({
      where: { id: jobs[0]!.id },
      data: { status: 'CANCELLED', finishedAt: new Date() },
    });
    await auth('OWNER', 'delete', base() + '/' + id).expect(204);
  });
  it('settles failures exactly once, auto-pauses and sends counts-only notifications', async () => {
    const id = await create();
    mail.clear();
    secondMail.clear();
    for (let failure = 1; failure <= 3; failure++) {
      const job = await scheduler.enqueue(id, new Date(Date.now() + failure * 1000), true);
      expect(job).toBeTruthy();
      await db.dataTransfer.update({
        where: { id: job! },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          errorMessage: 'driver could contain secret row',
          report: { tables: [], errorMessage: 'private row payload' },
        },
      });
      await Promise.all([scheduler.tick(), second.tick()]);
      await scheduler.tick();
      expect((await db.archiveRule.findUniqueOrThrow({ where: { id } })).consecutiveFailures).toBe(
        failure,
      );
    }
    expect((await db.archiveRule.findUniqueOrThrow({ where: { id } })).enabled).toBe(false);
    const notifications = [...mail.sent, ...secondMail.sent].filter((m) =>
      m.subject.includes('archive'),
    );
    expect(notifications.length).toBeGreaterThanOrEqual(2);
    expect(notifications.some((m) => m.subject.includes('paused'))).toBe(true);
    expect(JSON.stringify(notifications)).not.toMatch(/private row|secret row|driver could/);
    const audits = await db.auditLog.findMany({
      where: { organizationId: org, action: { startsWith: 'archive.' } },
    });
    expect(audits.some((a) => a.action === 'archive.run_failed')).toBe(true);
    expect(JSON.stringify(audits.map((a) => a.metadata))).not.toMatch(/payload|secret|SELECT/);
    await auth('OWNER', 'delete', base() + '/' + id).expect(204);
  });
  it('UTC schedules and fixed age boundaries cross months and leap days', () => {
    expect(
      nextArchiveSlot(
        { schedulePreset: 'MONTHLY', hourUtc: 3, dayOfMonth: 28 },
        new Date('2028-02-28T04:00:00Z'),
      ).toISOString(),
    ).toBe('2028-03-28T03:00:00.000Z');
    expect(
      nextArchiveSlot(
        { schedulePreset: 'WEEKLY', hourUtc: 2, dayOfWeek: 0 },
        new Date('2026-11-22T02:00:00Z'),
      ).toISOString(),
    ).toBe('2026-11-29T02:00:00.000Z');
    expect(
      ageSelections(body().selections as never, 30, 90, new Date('2026-11-24T00:00:00Z'))[0],
    ).toMatchObject({ from: '2026-08-26T00:00:00.000Z', to: '2026-10-25T00:00:00.000Z' });
  });
});
