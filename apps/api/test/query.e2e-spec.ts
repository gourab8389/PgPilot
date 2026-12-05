/**
 * SQL editor endpoints against the dev database with a fake agent: permissions, limits,
 * history, audit hygiene, confirmation hints, isolation between orgs and projects.
 */
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { MembershipRole, ProjectStatus } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { generateProjectRef } from '../src/projects/project-ref';
import { ProvisioningService } from '../src/provisioning/provisioning.service';
import { SecretBox } from '../src/secrets/secret-box';
import { cookieHeader, createE2eApp, Jar, jarFrom, ORIGIN } from './support/e2e-app';
import { FakeAgentClient, okResponse } from './support/fake-agent-client';

const FIRST = { attemptsMade: 0, maxAttempts: 3 };

interface TestUser {
  id: string;
  jar: Jar;
}

describe('Query editor (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let agent: FakeAgentClient;
  let provisioning: ProvisioningService;
  let secrets: SecretBox;
  let orgId: string;
  let otherOrgId: string;
  let owner: TestUser;
  const users = {} as Record<'admin' | 'developer' | 'viewer' | 'outsider', TestUser>;
  const run = Date.now();
  let counter = 0;

  const http = () => request(app.getHttpServer());
  const as = (user: TestUser) => ({
    get: (path: string) => http().get(`/v1${path}`).set('Cookie', cookieHeader(user.jar)),
    post: (path: string) =>
      http().post(`/v1${path}`).set('Origin', ORIGIN).set('Cookie', cookieHeader(user.jar)),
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
        name: `${label} query`,
        email: `query-${label}-${run}@example.com`,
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
        name: `Query ${counter}`,
        slug: `query-${run}-${counter}`,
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

  type Project = Awaited<ReturnType<typeof activeProject>>;
  const path = (project: { ref: string }, suffix: string, org = orgId) =>
    `/orgs/${org}/projects/${project.ref}/${suffix}`;

  beforeAll(async () => {
    ({ app, agent } = await createE2eApp());
    prisma = app.get(PrismaService);
    provisioning = app.get(ProvisioningService);
    secrets = app.get(SecretBox);

    const first = await http()
      .post('/v1/auth/signup')
      .set('Origin', ORIGIN)
      .send({
        name: 'owner query',
        email: `query-owner-${run}@example.com`,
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
        data: { name: `Query ${run}`, slug: `query-${run}`, type: 'TEAM', createdById: owner.id },
      })
    ).id;
    otherOrgId = (
      await prisma.organization.create({
        data: {
          name: `Query other ${run}`,
          slug: `query-other-${run}`,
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

    // An outsider: logs in, belongs to no organization of this test.
    const base = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } });
    const email = `query-outsider-${run}@example.com`;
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
  });

  afterAll(async () => {
    for (const id of [orgId, otherOrgId]) {
      await prisma.project.updateMany({
        where: { organizationId: id, deletedAt: null },
        data: { status: 'DELETED', deletedAt: new Date() },
      });
    }
    await app?.close();
  });

  beforeEach(() => {
    agent.queryResponder = () => okResponse();
    agent.queryCalls.length = 0;
    agent.cancelCalls.length = 0;
    agent.introspectCalls.length = 0;
  });

  describe('permissions', () => {
    let project: Project;
    beforeAll(async () => {
      project = await activeProject();
    });

    it.each([
      ['owner', 200],
      ['admin', 200],
      ['developer', 200],
      ['viewer', 200],
    ] as const)('%s can run a read query (%s)', async (role, status) => {
      const user = role === 'owner' ? owner : users[role];
      await as(user)
        .post(path(project, 'query'))
        .send({ sql: 'select 1', mode: 'read' })
        .expect(status);
    });

    it.each([
      ['owner', 200],
      ['admin', 200],
      ['developer', 200],
      ['viewer', 403],
    ] as const)('%s write mode gets %s', async (role, status) => {
      const user = role === 'owner' ? owner : users[role];
      agent.queryCalls.length = 0;
      await as(user)
        .post(path(project, 'query'))
        .send({ sql: 'create table t (id int)', mode: 'write' })
        .expect(status);
      expect(agent.queryCalls.length).toBe(status === 200 ? 1 : 0);
    });

    it('viewers browse the schema and cannot save queries', async () => {
      await as(users.viewer).get(path(project, 'schema')).expect(200);
      await as(users.viewer).get(path(project, 'schema/tables/public/t/data')).expect(200);
      await as(users.viewer).get(path(project, 'saved-queries')).expect(200);
      await as(users.viewer)
        .post(path(project, 'saved-queries'))
        .send({ name: 'x', sqlText: 'select 1' })
        .expect(403);
    });

    it('rejects bad input', async () => {
      const send = (body: object) => as(owner).post(path(project, 'query')).send(body);
      await send({ sql: '', mode: 'read' }).expect(400);
      await send({ sql: 'select 1', mode: 'admin' }).expect(400);
      await send({ sql: 'select 1', mode: 'read', extra: 1 }).expect(400);
      await send({ sql: 'x'.repeat(200_001), mode: 'read' }).expect(400);
      await send({ sql: 'select 1', mode: 'read', queryId: 'bad id!' }).expect(400);
    });
  });

  describe('isolation', () => {
    it('answers 404 across organizations and projects, 401 anonymously', async () => {
      const project = await activeProject();
      const foreign = await activeProject(otherOrgId);
      const body = { sql: 'select 1', mode: 'read' };

      await http()
        .post(`/v1${path(project, 'query')}`)
        .set('Origin', ORIGIN)
        .send(body)
        .expect(401);
      // Not a member of the organization.
      await as(users.outsider).post(path(project, 'query')).send(body).expect(404);
      await as(users.outsider).get(path(project, 'schema')).expect(404);
      // A project of another organization addressed through this organization.
      await as(owner).post(path(foreign, 'query')).send(body).expect(404);
      await as(owner).get(path(foreign, 'schema')).expect(404);
      await as(owner).get(path(foreign, 'query-history')).expect(404);
      expect(agent.queryCalls).toHaveLength(0);
      // The same project through its own organization works.
      await as(owner)
        .post(path(foreign, 'query', otherOrgId))
        .send(body)
        .expect(200);
    });

    it('refuses projects that are not ACTIVE', async () => {
      const paused = await activeProject();
      await prisma.project.update({ where: { id: paused.id }, data: { status: 'PAUSED' } });
      await as(owner)
        .post(path(paused, 'query'))
        .send({ sql: 'select 1', mode: 'read' })
        .expect(409);
      await as(owner).get(path(paused, 'schema')).expect(409);
      expect(agent.queryCalls).toHaveLength(0);
    });
  });

  describe('limits and credentials', () => {
    let project: Project;
    beforeAll(async () => {
      project = await activeProject();
    });

    it('clamps timeout and row limits, and applies defaults', async () => {
      await as(owner)
        .post(path(project, 'query'))
        .send({ sql: 'select 1', mode: 'read', timeoutMs: 9_999_999, maxRows: 99_999_999 })
        .expect(200);
      await as(owner)
        .post(path(project, 'query'))
        .send({ sql: 'select 1', mode: 'read', timeoutMs: 1, maxRows: 1 })
        .expect(200);
      await as(owner)
        .post(path(project, 'query'))
        .send({ sql: 'select 1', mode: 'read' })
        .expect(200);
      const [huge, tiny, defaults] = agent.queryCalls.map((c) => c.request);
      expect([huge?.timeoutMs, huge?.maxRows, huge?.maxBytes]).toEqual([
        60_000,
        10_000,
        5 * 1024 * 1024,
      ]);
      expect([tiny?.timeoutMs, tiny?.maxRows]).toEqual([100, 1]);
      expect([defaults?.timeoutMs, defaults?.maxRows]).toEqual([30_000, 1000]);
    });

    it("sends the project role's real credentials to the agent and never returns them", async () => {
      const res = await as(owner)
        .post(path(project, 'query'))
        .send({ sql: 'select 1', mode: 'read' })
        .expect(200);
      const sent = agent.queryCalls.at(-1)!.request;
      const real = secrets.open(
        {
          ciphertext: project.instance!.passwordCiphertext,
          keyId: project.instance!.passwordKeyId,
        },
        project.id,
      );
      expect(sent.password).toBe(real);
      expect(sent.role).toBe(project.instance!.roleName);
      expect(sent.database).toBe(project.instance!.databaseName);
      expect(JSON.stringify(res.body)).not.toContain(real);
    });

    it('reports agent failures as 502 and records nothing', async () => {
      const before = await prisma.queryHistory.count({ where: { projectId: project.id } });
      agent.failures.query = 1;
      const res = await as(owner)
        .post(path(project, 'query'))
        .send({ sql: 'select 1', mode: 'read' });
      expect(res.status).toBe(502);
      expect(await prisma.queryHistory.count({ where: { projectId: project.id } })).toBe(before);
    });
  });

  describe('history and audit', () => {
    let project: Project;
    beforeAll(async () => {
      project = await activeProject();
    });

    it('writes history per user and returns only the caller’s own', async () => {
      await as(owner)
        .post(path(project, 'query'))
        .send({ sql: 'select 11', mode: 'read' })
        .expect(200);
      await as(users.developer)
        .post(path(project, 'query'))
        .send({ sql: 'select 22', mode: 'read' })
        .expect(200);
      const mine = await as(owner).get(path(project, 'query-history')).expect(200);
      expect(mine.body.items.map((i: { sqlText: string }) => i.sqlText)).toEqual(['select 11']);
      expect(mine.body.items[0]).toMatchObject({ status: 'SUCCESS', mode: 'read', rowCount: 1 });
      const theirs = await as(users.developer).get(path(project, 'query-history')).expect(200);
      expect(theirs.body.items[0].sqlText).toBe('select 22');

      // Another user cannot delete it; the owner can.
      const id = mine.body.items[0].id as string;
      await as(users.developer)
        .delete(path(project, `query-history/${id}`))
        .expect(404);
      await as(owner)
        .delete(path(project, `query-history/${id}`))
        .expect(204);
      const after = await as(owner).get(path(project, 'query-history')).expect(200);
      expect(after.body.items).toHaveLength(0);
    });

    it('clears only the caller’s own history', async () => {
      await as(owner)
        .post(path(project, 'query'))
        .send({ sql: 'select 7', mode: 'read' })
        .expect(200);
      await as(users.admin)
        .post(path(project, 'query'))
        .send({ sql: 'select 8', mode: 'read' })
        .expect(200);
      await as(owner).delete(path(project, 'query-history')).expect(204);
      expect(
        (await as(owner).get(path(project, 'query-history')).expect(200)).body.items,
      ).toHaveLength(0);
      expect(
        (await as(users.admin).get(path(project, 'query-history')).expect(200)).body.items.length,
      ).toBeGreaterThan(0);
    });

    it('records errors, timeouts and cancellations with the right status', async () => {
      const failures = [
        ['error', 'ERROR'],
        ['timeout', 'TIMEOUT'],
        ['cancelled', 'CANCELLED'],
      ] as const;
      for (const [status] of failures) {
        agent.queryResponder = () =>
          okResponse({
            status,
            statements: [],
            error: {
              message: 'boom',
              code: '57014',
              detail: null,
              hint: null,
              position: 3,
              statementIndex: 0,
            },
          });
        const res = await as(owner)
          .post(path(project, 'query'))
          .send({ sql: `select ${status}`, mode: 'read' })
          .expect(200);
        expect(res.body.status).toBe(status);
        expect(res.body.error.position).toBe(3);
      }
      const rows = await prisma.queryHistory.findMany({
        where: {
          projectId: project.id,
          userId: owner.id,
          sqlText: { in: failures.map(([s]) => `select ${s}`) },
        },
      });
      expect(rows.map((r) => r.status).sort()).toEqual(['CANCELLED', 'ERROR', 'TIMEOUT']);
      expect(rows.every((r) => r.errorMessage === 'boom')).toBe(true);
    });

    it('keeps only the newest 200 rows per user and project', async () => {
      const other = await activeProject();
      const base = new Date('2026-01-01T00:00:00Z').getTime();
      await prisma.queryHistory.createMany({
        data: Array.from({ length: 205 }, (_, i) => ({
          projectId: other.id,
          userId: owner.id,
          sqlText: `select ${i}`,
          sqlHash: 'x'.repeat(64),
          mode: 'READ' as const,
          status: 'SUCCESS' as const,
          durationMs: 1,
          createdAt: new Date(base + i),
        })),
      });
      await as(owner)
        .post(path(other, 'query'))
        .send({ sql: 'select 999', mode: 'read' })
        .expect(200);
      expect(
        await prisma.queryHistory.count({ where: { projectId: other.id, userId: owner.id } }),
      ).toBe(200);
      const newest = await as(owner).get(path(other, 'query-history?limit=1')).expect(200);
      expect(newest.body.items[0].sqlText).toBe('select 999');
      // Other users' history of the same project is untouched.
      await as(users.admin)
        .post(path(other, 'query'))
        .send({ sql: 'select 1', mode: 'read' })
        .expect(200);
      expect(
        await prisma.queryHistory.count({ where: { projectId: other.id, userId: users.admin.id } }),
      ).toBe(1);
    });

    it('audit entries hold metadata only: no SQL text, no results', async () => {
      agent.queryResponder = () =>
        okResponse({
          statements: [
            {
              index: 0,
              command: 'SELECT',
              rowCount: 1,
              columns: [{ name: 'email', type: 'text' }],
              rows: [['leaky-result-value@example.com']],
              truncated: false,
              durationMs: 1,
            },
          ],
        });
      await as(owner)
        .post(path(project, 'query'))
        .send({
          sql: "select email from users where email = 'secret-literal-marker'",
          mode: 'read',
        })
        .expect(200);
      const entries = await prisma.auditLog.findMany({
        where: { organizationId: orgId, action: 'project.query_executed', targetId: project.id },
        orderBy: { id: 'desc' },
        take: 1,
      });
      const json = JSON.stringify(entries[0]);
      expect(json).not.toContain('secret-literal-marker');
      expect(json).not.toContain('leaky-result-value');
      expect(json).not.toContain('email');
      expect(entries[0]?.metadata).toMatchObject({
        statementType: 'SELECT',
        mode: 'read',
        status: 'ok',
        rowCount: 1,
        ref: project.ref,
      });
      const metadata = entries[0]?.metadata as Record<string, unknown>;
      expect(typeof metadata.durationMs).toBe('number');
    });
  });

  describe('requiresConfirmation', () => {
    let project: Project;
    beforeAll(async () => {
      project = await activeProject();
    });

    it.each([
      ['DROP TABLE users', true],
      ['  drop schema x cascade', true],
      ['TRUNCATE users', true],
      ['DELETE FROM users', true],
      ['UPDATE users SET a = 1', true],
      ["UPDATE users SET note = 'where'", true],
      ['-- comment\nDELETE FROM users -- where id = 1', true],
      ['select 1; drop table users', true],
      ['DELETE FROM users WHERE id = 1', false],
      ['update users set a = 1 where id = 2', false],
      ['SELECT * FROM users', false],
      ['INSERT INTO users VALUES (1)', false],
      ['create table drop_me (id int)', false],
    ] as const)('%j -> %s', async (sql, expected) => {
      const res = await as(owner)
        .post(path(project, 'query'))
        .send({ sql, mode: 'write' })
        .expect(200);
      expect(res.body.requiresConfirmation).toBe(expected);
    });
  });

  describe('cancel', () => {
    it('only the user who started a running query can cancel it', async () => {
      const project = await activeProject();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      agent.queryResponder = async () => {
        await gate;
        return okResponse({ status: 'cancelled' });
      };
      const queryId = `cancel-${run}-aaaa`;
      const running = new Promise<request.Response>((resolve) =>
        as(owner)
          .post(path(project, 'query'))
          .send({ sql: 'select pg_sleep(60)', mode: 'read', queryId })
          .end((_err, res) => resolve(res)),
      );
      await new Promise((resolve) => setTimeout(resolve, 400));

      await as(users.developer)
        .post(path(project, `query/${queryId}/cancel`))
        .expect(404);
      await as(owner).post(path(project, 'query/unknown-query-id/cancel')).expect(404);
      expect(agent.cancelCalls).toHaveLength(0);

      // The same query id cannot be reused while it runs.
      await as(users.admin)
        .post(path(project, 'query'))
        .send({ sql: 'select 1', mode: 'read', queryId })
        .expect(409);

      const res = await as(owner)
        .post(path(project, `query/${queryId}/cancel`))
        .expect(200);
      expect(res.body).toEqual({ cancelled: true });
      expect(agent.cancelCalls).toEqual([
        { id: project.instance!.id, queryId, role: project.instance!.roleName },
      ]);
      release();
      expect((await running).body.status).toBe('cancelled');
      // After it ends the id is gone.
      await as(owner)
        .post(path(project, `query/${queryId}/cancel`))
        .expect(404);
    });
  });

  describe('schema', () => {
    it('forwards table data options to the agent and checks them', async () => {
      const project = await activeProject();
      await as(owner)
        .get(
          path(
            project,
            'schema/tables/public/users/data?limit=25&offset=50&orderBy=id&orderDir=desc',
          ),
        )
        .expect(200);
      expect(agent.introspectCalls.at(-1)!.request).toMatchObject({
        kind: 'tableData',
        schema: 'public',
        table: 'users',
        limit: 25,
        offset: 50,
        orderBy: 'id',
        orderDir: 'desc',
        role: project.instance!.roleName,
      });
      await as(owner).get(path(project, 'schema/tables/public/users/data?limit=0')).expect(400);
      await as(owner)
        .get(path(project, 'schema/tables/public/users/data?orderDir=sideways'))
        .expect(400);
      await as(owner).get(path(project, 'schema?showSystem=true')).expect(200);
      expect(agent.introspectCalls.at(-1)!.request).toMatchObject({
        kind: 'catalog',
        showSystem: true,
      });
      await as(owner).get(path(project, 'schema/tables/public/missing')).expect(404);
    });
  });

  describe('saved queries', () => {
    let project: Project;
    beforeAll(async () => {
      project = await activeProject();
    });

    it('private by default, shareable by the creator, deletable by creator or admin when shared', async () => {
      const created = await as(users.developer)
        .post(path(project, 'saved-queries'))
        .send({ name: '  Daily report ', sqlText: 'select 1' })
        .expect(201);
      expect(created.body).toMatchObject({ name: 'Daily report', shared: false, own: true });
      const id = created.body.id as string;

      // Private: invisible to others.
      expect((await as(owner).get(path(project, 'saved-queries')).expect(200)).body).toHaveLength(
        0,
      );
      await as(owner)
        .patch(path(project, `saved-queries/${id}`))
        .send({ name: 'x' })
        .expect(404);
      await as(owner)
        .delete(path(project, `saved-queries/${id}`))
        .expect(404);

      // Share it: visible read-only to others; only the creator edits.
      await as(users.developer)
        .patch(path(project, `saved-queries/${id}`))
        .send({ shared: true })
        .expect(200);
      const seen = await as(users.viewer).get(path(project, 'saved-queries')).expect(200);
      expect(seen.body[0]).toMatchObject({ id, own: false, shared: true });
      await as(users.admin)
        .patch(path(project, `saved-queries/${id}`))
        .send({ name: 'hijack' })
        .expect(403);

      // Another developer cannot delete it, an admin can.
      await as(users.viewer)
        .delete(path(project, `saved-queries/${id}`))
        .expect(403);
      await as(users.admin)
        .delete(path(project, `saved-queries/${id}`))
        .expect(204);
      expect(
        (await as(users.developer).get(path(project, 'saved-queries')).expect(200)).body,
      ).toHaveLength(0);
    });

    it('renames and edits own queries', async () => {
      const created = await as(owner)
        .post(path(project, 'saved-queries'))
        .send({ name: 'a', sqlText: 'select 1' })
        .expect(201);
      const updated = await as(owner)
        .patch(path(project, `saved-queries/${created.body.id}`))
        .send({ name: 'b', sqlText: 'select 2' })
        .expect(200);
      expect(updated.body).toMatchObject({ name: 'b', sqlText: 'select 2' });
      await as(owner)
        .patch(path(project, `saved-queries/${created.body.id}`))
        .send({ name: '' })
        .expect(400);
    });
  });

  describe('Table editor boundaries', () => {
    let project: Project;
    const preview = {
      sql: ['ALTER TABLE public.example ADD COLUMN extra text'],
      warnings: [],
      hash: 'a'.repeat(64),
      confirmations: [],
      transactional: true,
    };
    beforeAll(async () => {
      project = await activeProject();
    });
    beforeEach(() => {
      agent.tableResponder = (route) =>
        route.endsWith('/structure/preview') || route.endsWith('/structure/apply')
          ? preview
          : route.endsWith('/apply')
            ? { ok: true, count: 1, results: [], sqlPreview: [] }
            : [];
    });
    afterAll(() => {
      agent.tableResponder = undefined;
    });
    const tablePath = (suffix: string) => path(project, `tables${suffix}`);
    it.each(['owner', 'admin', 'developer', 'viewer'] as const)(
      'permits %s to browse tables',
      async (role) => {
        await as(role === 'owner' ? owner : users[role])
          .get(tablePath(''))
          .expect(200);
        await as(role === 'owner' ? owner : users[role])
          .get(tablePath('/bootstrap'))
          .expect(200);
      },
    );
    it.each(['owner', 'admin', 'developer'] as const)(
      'permits %s to manage schema',
      async (role) => {
        await as(role === 'owner' ? owner : users[role])
          .post(tablePath('/structure/preview'))
          .send({
            operations: [
              {
                kind: 'addColumn',
                schema: 'public',
                table: 'example',
                definition: { name: 'extra', type: 'text' },
              },
            ],
          })
          .expect(200);
      },
    );
    it('denies Viewer writes and schema changes', async () => {
      await as(users.viewer).post(tablePath('/rows/apply')).send({}).expect(403);
      await as(users.viewer).post(tablePath('/structure/preview')).send({}).expect(403);
      await as(users.viewer).post(tablePath('/import/validate')).expect(403);
    });
    it('requires typed confirmation from a Developer before dropping a table', async () => {
      agent.tableResponder = () => ({
        ...preview,
        sql: ['DROP TABLE public.example'],
        confirmations: ['example'],
      });
      const input = {
        operations: [{ kind: 'dropTable', schema: 'public', table: 'example' }],
        previewHash: preview.hash,
      };
      await as(users.developer).post(tablePath('/structure/apply')).send(input).expect(400);
      await as(users.developer)
        .post(tablePath('/structure/apply'))
        .send({ ...input, confirmations: ['example'] })
        .expect(200);
    });
    it('returns cross-organization 404 and validates every row payload', async () => {
      await as(owner)
        .get(path(project, 'tables', otherOrgId))
        .expect(404);
      await as(users.outsider).get(tablePath('')).expect(404);
      await as(owner)
        .post(tablePath('/rows/apply'))
        .send({
          schema: 'public',
          table: 'example',
          operations: [{ kind: 'update', values: { amount: 9007199254740992 } }],
        })
        .expect(400);
      await as(owner)
        .post(tablePath('/rows/page'))
        .send({ schema: 'public', table: 'example', limit: 501 })
        .expect(400);
      await as(owner)
        .post(tablePath('/rows/page'))
        .send({ schema: 'public', table: 'example', sql: 'SELECT 1' })
        .expect(400);
    });
    it('audits only table, operation and count; records privileged schema history separately', async () => {
      const secret = 'private-cell-value-should-never-be-audited';
      await as(owner)
        .post(tablePath('/rows/apply'))
        .send({
          schema: 'public',
          table: 'example',
          operations: [{ kind: 'insert', values: { extra: secret } }],
        })
        .expect(200);
      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { targetId: project.id, action: 'table.rows_changed' },
        orderBy: { createdAt: 'desc' },
      });
      expect(entry.metadata).toEqual({ table: 'public.example', operation: 'apply', count: 1 });
      expect(JSON.stringify(entry)).not.toContain(secret);
      await as(owner)
        .post(tablePath('/structure/apply'))
        .send({
          operations: [
            {
              kind: 'addColumn',
              schema: 'public',
              table: 'example',
              definition: { name: 'extra', type: 'text' },
            },
          ],
          previewHash: preview.hash,
        })
        .expect(200);
      const history = await as(users.viewer).get(tablePath('/schema/history')).expect(200);
      expect(history.body[0]).toMatchObject({
        success: true,
        actorId: owner.id,
        sqlText: preview.sql[0] + ';',
      });
      await as(users.viewer)
        .get(tablePath('/schema/migration.sql'))
        .expect(200)
        .expect('Content-Type', /application\/sql/);
    });
    it('honors quota read-only state before contacting the agent', async () => {
      await prisma.project.update({ where: { id: project.id }, data: { quotaReadOnly: true } });
      try {
        await as(owner)
          .post(tablePath('/rows/apply'))
          .send({
            schema: 'public',
            table: 'example',
            operations: [{ kind: 'insert', values: { extra: 'x' } }],
          })
          .expect(409);
      } finally {
        await prisma.project.update({ where: { id: project.id }, data: { quotaReadOnly: false } });
      }
    });
    it('keeps saved views private to the requesting user', async () => {
      const created = await as(owner)
        .post(tablePath('/views'))
        .send({
          schemaName: 'public',
          tableName: 'example',
          name: 'My view',
          settings: { columns: ['id'] },
        })
        .expect(201);
      expect(
        (await as(owner).get(tablePath('/views')).expect(200)).body.some(
          (view: { id: string }) => view.id === created.body.id,
        ),
      ).toBe(true);
      expect((await as(users.viewer).get(tablePath('/views')).expect(200)).body).toEqual([]);
      await as(users.viewer)
        .delete(tablePath(`/views/${created.body.id}`))
        .expect(404);
      await as(owner)
        .delete(tablePath(`/views/${created.body.id}`))
        .expect(204);
    });
    it('exports all schema history beyond the list limit and comments every failed SQL line', async () => {
      await prisma.schemaChange.createMany({
        data: Array.from({ length: 205 }, (_, index) => ({
          projectId: project.id,
          actorId: owner.id,
          summary: `Fixture ${index}`,
          sqlText: `SELECT ${index};`,
          success: true,
        })),
      });
      await prisma.schemaChange.create({
        data: {
          projectId: project.id,
          actorId: owner.id,
          summary: 'Failed fixture',
          sqlText: "SELECT 'a\rb';",
          success: false,
        },
      });
      expect((await as(owner).get(tablePath('/schema-history')).expect(200)).body).toHaveLength(
        200,
      );
      const exported = await as(owner).get(tablePath('/schema/migration.sql')).expect(200);
      expect(exported.text).toContain('SELECT 0;');
      expect(exported.text).toContain('SELECT 204;');
      expect(exported.text).toContain("-- SELECT 'a\n-- b';");
    });
  });
  it('permission-checks cleanup, validates typed names, scopes projects and audits no row data', async () => {
    const p = await activeProject(),
      url = path(p, 'storage/free-space');
    const body = {
      schema: 'public',
      table: 'cleanup_demo',
      action: 'drop',
      confirmName: 'cleanup_demo',
    };
    await as(users.viewer).post(url).send(body).expect(403);
    await as(owner)
      .post(url)
      .send({ ...body, confirmName: 'wrong' })
      .expect(400);
    await as(owner)
      .post(url)
      .send({ ...body, action: 'raw-sql' })
      .expect(400);
    await as(owner)
      .post(url)
      .send({ ...body, sql: 'DROP DATABASE anything' })
      .expect(400);
    const foreign = await activeProject(otherOrgId);
    await as(owner).post(path(foreign, 'storage/free-space')).send(body).expect(404);
    await prisma.project.update({ where: { id: p.id }, data: { quotaReadOnly: true } });
    for (const user of [owner, users.admin, users.developer])
      await as(user).post(url).send(body).expect(200);
    const records = await prisma.auditLog.findMany({
      where: { targetId: p.id, action: 'project.storage_cleanup' },
    });
    expect(records).toHaveLength(3);
    for (const record of records)
      expect(record.metadata).toEqual({
        table: 'public.cleanup_demo',
        operation: 'drop',
        count: 1,
      });
  });
  it.each([
    ['DROP TABLE public.demo', 0],
    ['BEGIN READ WRITE; DROP TABLE public.demo', 1],
  ] as const)(
    'directs guarded raw DROP failures to the structured free-space action (%s)',
    async (sql, index) => {
      const p = await activeProject();
      await prisma.project.update({ where: { id: p.id }, data: { quotaReadOnly: true } });
      agent.queryResponder = () =>
        okResponse({
          status: 'error',
          statements: [],
          error: {
            code: '42501',
            message: 'must be owner of table',
            detail: null,
            hint: null,
            position: null,
            statementIndex: index,
          },
        });
      const result = await as(owner)
        .post(path(p, 'query'))
        .send({ mode: 'write', sql, confirmed: true })
        .expect(200);
      expect(result.body.error.message).toContain('Storage insights > Free space > Drop table');
      expect(result.body.error.hint).toContain('structured Free space action');
      expect(result.body.error.code).toBe('42501');
    },
  );
});
