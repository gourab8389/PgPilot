import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaService } from '../src/prisma/prisma.service';
import { QuotaService } from '../src/projects/quota.service';
import { FakeAgentClient } from './support/fake-agent-client';
import {
  createE2eApp,
  cookieHeader,
  jarFrom,
  eventually,
  ORIGIN,
  type Jar,
} from './support/e2e-app';
describe('storage insight scope and hourly retention', () => {
  let app: NestExpressApplication,
    db: PrismaService,
    agent: FakeAgentClient,
    org: string,
    other: string,
    project: string;
  const jars: Record<string, Jar> = {};
  const http = () => request(app.getHttpServer());
  const get = (role: string, path: string) =>
    http()
      .get('/v1' + path)
      .set('Cookie', cookieHeader(jars[role]!));
  beforeAll(async () => {
    ({ app, agent } = await createE2eApp());
    db = app.get(PrismaService);
    await app.listen(0, '127.0.0.1');
    const ids: Record<string, string> = {};
    for (const role of ['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER']) {
      const r = await http()
        .post('/v1/auth/signup')
        .set('Origin', ORIGIN)
        .send({
          name: role,
          email: `insights-${role}-${randomUUID()}@example.com`,
          password: 'correct horse battery',
        })
        .expect(201);
      jars[role] = jarFrom(r);
      ids[role] = r.body.id;
      await db.user.update({ where: { id: r.body.id }, data: { emailVerifiedAt: new Date() } });
    }
    const post = (path: string, body: unknown) =>
      http()
        .post('/v1' + path)
        .set('Cookie', cookieHeader(jars.OWNER!))
        .set('Origin', ORIGIN)
        .send(body as object);
    org = (await post('/orgs', { name: 'Insights ' + randomUUID().slice(0, 8) }).expect(201)).body
      .id;
    other = (
      await post('/orgs', { name: 'Other insights ' + randomUUID().slice(0, 8) }).expect(201)
    ).body.id;
    for (const role of ['ADMIN', 'DEVELOPER', 'VIEWER'])
      await db.membership.create({
        data: {
          organizationId: org,
          userId: ids[role]!,
          role: role as 'ADMIN' | 'DEVELOPER' | 'VIEWER',
        },
      });
    project = (
      await post(`/orgs/${org}/projects`, {
        name: 'Storage proof',
        tier: 'STARTER',
        environment: 'DEVELOPMENT',
        postgresVersion: '17',
      }).expect(201)
    ).body.id;
    await eventually(
      async () =>
        (await db.project.findUniqueOrThrow({ where: { id: project } })).status === 'ACTIVE' ||
        undefined,
    );
    agent.databaseBytes = 1024 * 1024;
  }, 120000);
  afterAll(async () => {
    await app?.close();
  }, 60000);
  it.each(['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER'])(
    '%s can read scoped project and org storage metadata',
    async (role) => {
      const r = await get(role, `/orgs/${org}/projects/${project}/storage-insights`).expect(200);
      expect(r.body.databaseBytes).toBe(1024 * 1024);
      expect(r.body.daysUntilLimit).toBeNull();
      expect(r.headers['cache-control']).toContain('no-store');
      const o = await get(role, `/orgs/${org}/storage-insights`).expect(200);
      expect(o.body.projects).toHaveLength(1);
      expect(o.body.totalBytes).toBe(1024 * 1024);
    },
  );
  it('returns scoped 404 and requires membership', async () => {
    await get('OWNER', `/orgs/${other}/projects/${project}/storage-insights`).expect(404);
    await get('VIEWER', `/orgs/${other}/storage-insights`).expect(404);
  });
  it('deduplicates hourly samples across concurrent calls and prunes beyond 90 days', async () => {
    const quota = app.get(QuotaService),
      now = new Date();
    now.setUTCMinutes(0, 0, 0);
    await db.projectUsageSample.deleteMany({ where: { projectId: project } });
    const old = new Date(Date.now() - 91 * 86400000);
    await db.projectUsageSample.create({
      data: { projectId: project, hourAt: old, sampledAt: old, bytes: 1n },
    });
    await Promise.all([quota.measure(project), quota.measure(project)]);
    await quota.measure(project);
    const samples = await db.projectUsageSample.findMany({ where: { projectId: project } });
    expect(samples).toHaveLength(1);
    expect(samples[0]!.hourAt).toEqual(now);
    expect(samples[0]!.bytes).toBe(1024n * 1024n);
  });
});
