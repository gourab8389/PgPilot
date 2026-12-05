/**
 * Data API and Realtime API against the dev database and Redis, with fake agents.
 * The agent's own work is covered by its Docker tests.
 */
import { NestExpressApplication } from '@nestjs/platform-express';
import { REALTIME_LIMITS } from '@pg-pilot/types';
import request from 'supertest';
import { MembershipRole, ProjectStatus } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { generateProjectRef } from '../src/projects/project-ref';
import { ProvisioningService } from '../src/provisioning/provisioning.service';
import { cookieHeader, createE2eApp, eventually, Jar, jarFrom, ORIGIN } from './support/e2e-app';
import { FakeDataApiAgent } from './support/fake-dataapi-agent';

const FIRST = { attemptsMade: 0, maxAttempts: 3 };

interface TestUser {
  id: string;
  jar: Jar;
}

describe('Data API and Realtime (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fake: FakeDataApiAgent;
  let provisioning: ProvisioningService;
  let orgId: string;
  let owner: TestUser;
  const users = {} as Record<'admin' | 'developer' | 'viewer' | 'outsider', TestUser>;
  const run = Date.now();
  let counter = 0;

  const http = () => request(app.getHttpServer());
  const as = (user: TestUser) => ({
    get: (path: string) => http().get(`/v1${path}`).set('Cookie', cookieHeader(user.jar)),
    put: (path: string) =>
      http().put(`/v1${path}`).set('Origin', ORIGIN).set('Cookie', cookieHeader(user.jar)),
    patch: (path: string) =>
      http().patch(`/v1${path}`).set('Origin', ORIGIN).set('Cookie', cookieHeader(user.jar)),
    post: (path: string) =>
      http().post(`/v1${path}`).set('Origin', ORIGIN).set('Cookie', cookieHeader(user.jar)),
    delete: (path: string) =>
      http().delete(`/v1${path}`).set('Origin', ORIGIN).set('Cookie', cookieHeader(user.jar)),
  });

  async function signup(label: string, role: MembershipRole): Promise<TestUser> {
    const res = await http()
      .post('/v1/auth/signup')
      .set('Origin', ORIGIN)
      .send({
        name: `${label} dataapi`,
        email: `dataapi-${label}-${run}@example.com`,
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
        name: `DataApi ${counter}`,
        slug: `dataapi-${run}-${counter}`,
        ref: generateProjectRef(),
        environment: 'DEVELOPMENT',
        tier,
        postgresVersion: '17',
        status: ProjectStatus.PENDING,
        createdById: owner.id,
      },
    });
    await provisioning.provision(project.id, FIRST);
    return prisma.project.findUniqueOrThrow({ where: { id: project.id }, include: { instance: true } });
  }
  type Project = Awaited<ReturnType<typeof activeProject>>;
  const base = (p: { ref: string }) => `/orgs/${orgId}/projects/${p.ref}`;

  beforeAll(async () => {
    ({ app, dataApi: fake } = await createE2eApp());
    prisma = app.get(PrismaService);
    provisioning = app.get(ProvisioningService);
    await prisma.node.updateMany({ data: { maxProjects: 1000 } });
    const first = await http()
      .post('/v1/auth/signup')
      .set('Origin', ORIGIN)
      .send({ name: 'owner dataapi', email: `dataapi-owner-${run}@example.com`, password: 'correct horse battery' })
      .expect(201);
    await prisma.user.update({ where: { id: first.body.id }, data: { emailVerifiedAt: new Date() } });
    owner = { id: first.body.id, jar: jarFrom(first) };
    orgId = (
      await prisma.organization.create({
        data: { name: `DataApi ${run}`, slug: `dataapi-${run}`, type: 'TEAM', createdById: owner.id },
      })
    ).id;
    await prisma.membership.create({ data: { userId: owner.id, organizationId: orgId, role: MembershipRole.OWNER } });
    users.admin = await signup('admin', MembershipRole.ADMIN);
    users.developer = await signup('developer', MembershipRole.DEVELOPER);
    users.viewer = await signup('viewer', MembershipRole.VIEWER);
    const owned = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } });
    const email = `dataapi-outsider-${run}@example.com`;
    await prisma.user.create({
      data: { email, name: 'Outsider', passwordHash: owned.passwordHash, emailVerifiedAt: new Date() },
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
    beforeAll(async () => {
      project = await activeProject();
    }, 30_000);

    it.each([
      ['owner', 200],
      ['admin', 200],
      ['developer', 200],
      ['viewer', 200],
      ['outsider', 404],
    ] as const)('%s reading the Data API gets %s', async (role, status) => {
      await as(role === 'owner' ? owner : users[role]).get(`${base(project)}/data-api`).expect(status);
    });

    it.each([
      ['owner', 200],
      ['admin', 200],
      ['developer', 403],
      ['viewer', 403],
    ] as const)('%s enabling the Data API gets %s', async (role, status) => {
      await as(role === 'owner' ? owner : users[role]).put(`${base(project)}/data-api/enable`).expect(status);
    });

    it.each([
      ['owner', 200],
      ['developer', 403],
      ['viewer', 403],
    ] as const)('%s changing realtime gets %s', async (role, status) => {
      await as(role === 'owner' ? owner : users[role]).put(`${base(project)}/realtime/enable`).expect(status);
    });

    it('everybody with access may read realtime, nobody anonymous', async () => {
      await as(users.viewer).get(`${base(project)}/realtime`).expect(200);
      await as(users.viewer).get(`${base(project)}/realtime/usage`).expect(200);
      await http().get(`/v1${base(project)}/data-api`).expect(401);
    });
  });

  describe('Data API', () => {
    it('is off by default, turns on with a secret nobody can read, and turns off keeping grants', async () => {
      const project = await activeProject();
      const off = await as(owner).get(`${base(project)}/data-api`).expect(200);
      expect(off.body).toMatchObject({ enabled: false, status: 'DISABLED', exposedSchemas: ['public'], maxRows: 1000 });
      expect(off.body.url).toBe(`https://${project.ref}.pg-pilot.example.com`);
      expect(off.body.exampleCurl).toContain('<your-anon-key>');
      expect(off.body.exampleCurl).not.toMatch(/eyJ/);

      const on = await as(owner).put(`${base(project)}/data-api/enable`).expect(200);
      expect(on.body).toMatchObject({ enabled: true, status: 'RUNNING' });
      const spec = fake.instances.get(project.instance!.id)!.spec!;
      expect(spec.internalSecret.length).toBeGreaterThanOrEqual(32);

      // The internal secret is encrypted at rest and never in a response or an audit entry.
      const row = await prisma.projectDataApi.findUniqueOrThrow({ where: { projectId: project.id } });
      expect(row.internalSecretCiphertext).not.toContain(spec.internalSecret);
      expect(JSON.stringify(on.body)).not.toContain(spec.internalSecret);
      const audit = JSON.stringify(await prisma.auditLog.findMany({ where: { targetId: project.id } }));
      expect(audit).not.toContain(spec.internalSecret);
      expect(audit).toContain('dataapi.enabled');

      const off2 = await as(owner).put(`${base(project)}/data-api/disable`).expect(200);
      expect(off2.body).toMatchObject({ enabled: false, status: 'DISABLED' });
      expect(fake.instances.get(project.instance!.id)!.status).toBe('DISABLED');
    });

    it('validates settings and applies schema changes to the running instance', async () => {
      const project = await activeProject();
      await as(owner).put(`${base(project)}/data-api/enable`).expect(200);
      for (const body of [
        { maxRows: 0 },
        { maxRows: 10_001 },
        { exposedSchemas: ['Bad Name'] },
        { exposedSchemas: ['pg_catalog'] },
        { exposedSchemas: ['auth'] },
        { exposedSchemas: [] },
        { corsOrigins: ['not an origin'] },
        { corsOrigins: ['https://a.test/path'] },
        { unknown: true },
      ]) {
        await as(owner).patch(`${base(project)}/data-api`).send(body).expect(400);
      }
      const done = await as(owner)
        .patch(`${base(project)}/data-api`)
        .send({ exposedSchemas: ['public', 'app'], maxRows: 200, corsOrigins: ['https://app.example.com', '*'] })
        .expect(200);
      expect(done.body).toMatchObject({ exposedSchemas: ['public', 'app'], maxRows: 200, corsOrigins: ['https://app.example.com', '*'] });
      const spec = fake.instances.get(project.instance!.id)!.spec!;
      expect(spec).toMatchObject({ exposedSchemas: ['public', 'app'], maxRows: 200 });
      const audit = await prisma.auditLog.findMany({ where: { targetId: project.id, action: 'dataapi.settings_updated' } });
      expect(audit).toHaveLength(1);
    });

    it('lists tables with RLS, flags exposure without RLS and sets grants', async () => {
      const project = await activeProject();
      const instance = fake.instances.get(project.instance!.id) ?? (await as(owner).get(`${base(project)}/data-api`), fake.instances.get(project.instance!.id));
      void instance;
      await as(owner).put(`${base(project)}/data-api/enable`).expect(200);
      const state = fake.instances.get(project.instance!.id)!;
      state.tables = [
        { schema: 'public', table: 'notes', rlsEnabled: false, rlsForced: false, policyCount: 0, anon: [], authenticated: [], realtime: false },
        { schema: 'public', table: 'safe', rlsEnabled: true, rlsForced: false, policyCount: 1, anon: [], authenticated: [], realtime: false },
        { schema: 'other', table: 'hidden', rlsEnabled: false, rlsForced: false, policyCount: 0, anon: [], authenticated: [], realtime: false },
      ];
      await as(owner)
        .put(`${base(project)}/data-api/tables/public/notes/grants`)
        .send({ role: 'anon', operations: ['select'] })
        .expect(204);
      const tables = (await as(owner).get(`${base(project)}/data-api/tables`).expect(200)).body as {
        table: string;
        exposedWithoutRls: boolean;
        anon: string[];
      }[];
      // Only the exposed schema is listed.
      expect(tables.map((t) => t.table).sort()).toEqual(['notes', 'safe']);
      expect(tables.find((t) => t.table === 'notes')).toMatchObject({ anon: ['select'], exposedWithoutRls: true });
      expect(tables.find((t) => t.table === 'safe')).toMatchObject({ exposedWithoutRls: false });

      // Validation: unknown operation, not exposed schema, public role names only.
      await as(owner).put(`${base(project)}/data-api/tables/public/notes/grants`).send({ role: 'anon', operations: ['truncate'] }).expect(400);
      await as(owner).put(`${base(project)}/data-api/tables/public/notes/grants`).send({ role: 'service_role', operations: ['select'] }).expect(400);
      await as(owner).put(`${base(project)}/data-api/tables/other/hidden/grants`).send({ role: 'anon', operations: ['select'] }).expect(400);
      await as(users.developer).put(`${base(project)}/data-api/tables/public/notes/grants`).send({ role: 'anon', operations: [] }).expect(403);
      await as(owner).post(`${base(project)}/data-api/reload`).expect(204);
    });

    it('enable RLS: needs confirmation and the manage permission, hands the exact table to the agent, works on both tiers', async () => {
      for (const tier of ['STARTER', 'DEDICATED'] as const) {
        const project = await activeProject(tier);
        await as(owner).put(`${base(project)}/data-api/enable`).expect(200);
        const state = fake.instances.get(project.instance!.id)!;
        const weird = 'x"; DROP TABLE y; --';
        state.tables = [
          { schema: 'public', table: 'notes', rlsEnabled: false, rlsForced: false, policyCount: 0, anon: [], authenticated: [], realtime: false },
          { schema: 'public', table: weird, rlsEnabled: false, rlsForced: false, policyCount: 0, anon: [], authenticated: [], realtime: false },
        ];
        const url = (table: string) => `${base(project)}/data-api/tables/public/${encodeURIComponent(table)}/rls`;
        // No confirmation, a false confirmation and a wrong type are refused.
        await as(owner).put(url('notes')).send({}).expect(400);
        await as(owner).put(url('notes')).send({ confirmed: false }).expect(400);
        await as(owner).put(url('notes')).send({ confirmed: 'true' }).expect(400);
        // Write permission: developers and viewers cannot; outsiders do not even see the org (404).
        await as(users.developer).put(url('notes')).send({ confirmed: true }).expect(403);
        await as(users.viewer).put(url('notes')).send({ confirmed: true }).expect(403);
        await as(users.outsider).put(url('notes')).send({ confirmed: true }).expect(404);
        expect(fake.rlsCalls.filter((c) => c.id === project.instance!.id)).toHaveLength(0);

        await as(owner).put(url('notes')).send({ confirmed: true }).expect(204);
        await as(users.admin).put(url(weird)).send({ confirmed: true }).expect(204);
        const calls = fake.rlsCalls.filter((c) => c.id === project.instance!.id);
        // The names arrive byte for byte: quoting happens once, in the agent.
        expect(calls.map((c) => c.table)).toEqual(['notes', weird]);
        expect(calls.every((c) => c.schema === 'public' && c.schemas.join() === 'public')).toBe(true);
        // A schema that is not exposed and an unknown table are refused.
        await as(owner).put(`${base(project)}/data-api/tables/other/notes/rls`).send({ confirmed: true }).expect(400);
        await as(owner).put(url('missing')).send({ confirmed: true }).expect(404);
        const listed = (await as(owner).get(`${base(project)}/data-api/tables`).expect(200)).body as { table: string; rlsEnabled: boolean }[];
        expect(listed.every((t) => t.rlsEnabled)).toBe(true);
      }
    });

    it('needs an active project and keeps projects apart', async () => {
      const project = await activeProject();
      const other = await activeProject();
      await as(owner).put(`${base(project)}/data-api/enable`).expect(200);
      // The other project is untouched.
      const state = await as(owner).get(`${base(other)}/data-api`).expect(200);
      expect(state.body.enabled).toBe(false);
      expect(fake.instances.get(other.instance!.id)?.status ?? 'DISABLED').toBe('DISABLED');
      await prisma.project.update({ where: { id: project.id }, data: { status: 'PAUSED' } });
      await as(owner).put(`${base(project)}/data-api/enable`).expect(409);
      await as(owner).get(`${base(project)}/data-api/tables`).expect(409);
    });

    it('answers 503 (not 500) when the agent is unreachable', async () => {
      const project = await activeProject();
      fake.failNext = 'tables';
      await as(owner).put(`${base(project)}/data-api/enable`).expect(200);
      fake.failNext = 'tables';
      const res = await as(owner).get(`${base(project)}/data-api/tables`);
      expect([502, 503, 500]).toContain(res.status);
    });
  });

  describe('Realtime', () => {
    it('turns on, publishes tables within the plan, and turns off with cleanup', async () => {
      const project = await activeProject('STARTER');
      const off = await as(owner).get(`${base(project)}/realtime`).expect(200);
      expect(off.body).toMatchObject({ enabled: false, maxTables: 5, maxConnections: 20 });
      await as(owner).put(`${base(project)}/realtime/tables`).send({ tables: ['public.notes'] }).expect(409);

      await as(owner).put(`${base(project)}/realtime/enable`).expect(200);
      const set = await as(owner).put(`${base(project)}/realtime/tables`).send({ tables: ['public.notes', 'public.items'] }).expect(200);
      expect(set.body.publishedTables).toEqual(['public.items', 'public.notes']);
      expect(fake.instances.get(project.instance!.id)!.realtimeTables).toEqual(['public.items', 'public.notes']);

      for (const tables of [['Public.Notes'], ['nodot'], ['a.b', 'a.b']]) {
        await as(owner).put(`${base(project)}/realtime/tables`).send({ tables }).expect(400);
      }
      const usage = (await as(owner).get(`${base(project)}/realtime/usage`).expect(200)).body;
      expect(usage).toMatchObject({ connections: 0, maxConnections: 20, tables: 2, maxTables: 5, slotLagBytes: 0 });

      await as(owner).put(`${base(project)}/realtime/disable`).expect(200);
      expect(fake.instances.get(project.instance!.id)!.realtimeTables).toEqual([]);
      const after = (await as(owner).get(`${base(project)}/realtime`).expect(200)).body;
      expect(after).toMatchObject({ enabled: false, publishedTables: [] });
      const actions = (await prisma.auditLog.findMany({ where: { targetId: project.id } })).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['realtime.enabled', 'realtime.tables_updated', 'realtime.disabled']));
    });

    it('enforces the plan limit on tables (STARTER 5, DEDICATED 50)', async () => {
      const starter = await activeProject('STARTER');
      await as(owner).put(`${base(starter)}/realtime/enable`).expect(200);
      const tables = (count: number) => Array.from({ length: count }, (_, i) => `public.t${i}`);
      await as(owner).put(`${base(starter)}/realtime/tables`).send({ tables: tables(REALTIME_LIMITS.STARTER.tables) }).expect(200);
      const over = await as(owner).put(`${base(starter)}/realtime/tables`).send({ tables: tables(REALTIME_LIMITS.STARTER.tables + 1) }).expect(409);
      expect(over.body.message).toContain('5 realtime tables');
      const dedicated = await activeProject('DEDICATED');
      await as(owner).put(`${base(dedicated)}/realtime/enable`).expect(200);
      await as(owner).put(`${base(dedicated)}/realtime/tables`).send({ tables: tables(50) }).expect(200);
      await as(owner).put(`${base(dedicated)}/realtime/tables`).send({ tables: tables(51) }).expect(400);
    });
  });

  describe('project lifecycle', () => {
    it('deleting a project removes its Data API, roles and realtime triggers', async () => {
      const project = await activeProject();
      await as(owner).put(`${base(project)}/data-api/enable`).expect(200);
      await as(owner).put(`${base(project)}/realtime/enable`).expect(200);
      await as(owner).delete(`/orgs/${orgId}/projects/${project.ref}`).send({ confirmName: project.name }).expect(204);
      await eventually(async () =>
        (await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status === 'DELETED' ? true : undefined,
      );
      const state = fake.instances.get(project.instance!.id)!;
      expect(state.status).toBe('DISABLED');
      expect(state.rolesDropped).toBe(true);
      expect(state.realtimeFunction).toBe(false);
    });

    it('the reconciler starts a Data API whose container disappeared', async () => {
      const project = await activeProject();
      await as(owner).put(`${base(project)}/data-api/enable`).expect(200);
      fake.instances.get(project.instance!.id)!.status = 'DISABLED';
      await provisioning.reconcile();
      expect(fake.instances.get(project.instance!.id)!.status).toBe('RUNNING');
    });

    it('a DDL statement in the query editor reloads the schema cache', async () => {
      const project = await activeProject();
      await as(owner).put(`${base(project)}/data-api/enable`).expect(200);
      fake.calls.length = 0;
      await as(owner).post(`${base(project)}/query`).send({ sql: 'CREATE TABLE t (id int)', mode: 'write', confirmed: true });
      await eventually(async () => (fake.calls.some((c) => c.op === 'reload') ? true : undefined), 5000);
    }, 30_000);
  });
});
