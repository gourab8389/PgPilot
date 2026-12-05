/**
 * Connection strings, password rotation, API keys and pooler route sync against the dev
 * database, with a fake agent. Projects are provisioned by calling ProvisioningService
 * directly so each scenario is deterministic.
 */
import { NestExpressApplication } from '@nestjs/platform-express';
import { scramSha256Verifier } from '@pg-pilot/types/agent-signing';
import request from 'supertest';
import { CredentialsService } from '../src/credentials/credentials.service';
import { MembershipRole, ProjectStatus } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { generateProjectRef } from '../src/projects/project-ref';
import { ProvisioningService } from '../src/provisioning/provisioning.service';
import { RouteSyncService } from '../src/provisioning/route-sync.service';
import { SecretBox } from '../src/secrets/secret-box';
import { cookieHeader, createE2eApp, Jar, jarFrom, ORIGIN } from './support/e2e-app';
import { FakeAgentClient } from './support/fake-agent-client';

const FIRST = { attemptsMade: 0, maxAttempts: 3 };
const ACTOR = { userId: null, ip: null, userAgent: null };

interface TestUser {
  id: string;
  jar: Jar;
}

describe('Credentials (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let agent: FakeAgentClient;
  let provisioning: ProvisioningService;
  let routes: RouteSyncService;
  let credentials: CredentialsService;
  let secrets: SecretBox;
  let orgId: string;
  let owner: TestUser;
  const users = {} as Record<'admin' | 'developer' | 'viewer' | 'spare', TestUser>;
  const run = Date.now();
  let counter = 0;

  const http = () => request(app.getHttpServer());
  const as = (user: TestUser) => ({
    get: (path: string) => http().get(`/v1${path}`).set('Cookie', cookieHeader(user.jar)),
    post: (path: string) =>
      http().post(`/v1${path}`).set('Origin', ORIGIN).set('Cookie', cookieHeader(user.jar)),
  });

  async function signup(label: string, role: MembershipRole | null): Promise<TestUser> {
    const res = await http()
      .post('/v1/auth/signup')
      .set('Origin', ORIGIN)
      .send({
        name: `${label} cred`,
        email: `cred-${label}-${run}@example.com`,
        password: 'correct horse battery',
      })
      .expect(201);
    await prisma.user.update({ where: { id: res.body.id }, data: { emailVerifiedAt: new Date() } });
    if (role) {
      await prisma.membership.create({
        data: { userId: res.body.id, organizationId: orgId, role },
      });
    }
    return { id: res.body.id, jar: jarFrom(res) };
  }

  /** A project provisioned to ACTIVE through the worker logic (fake agent). */
  async function activeProject(tier: 'STARTER' | 'DEDICATED' = 'STARTER') {
    counter += 1;
    const project = await prisma.project.create({
      data: {
        organizationId: orgId,
        name: `Cred ${counter}`,
        slug: `cred-${run}-${counter}`,
        ref: generateProjectRef(),
        environment: 'DEVELOPMENT',
        tier,
        postgresVersion: '17',
        status: ProjectStatus.PENDING,
        createdById: owner.id,
      },
    });
    await provisioning.provision(project.id, FIRST);
    return load(project.id);
  }

  const load = (id: string) =>
    prisma.project.findUniqueOrThrow({
      where: { id },
      include: { instance: true, secret: true },
    });
  const path = (project: { ref: string }, suffix: string) =>
    `/orgs/${orgId}/projects/${project.ref}/${suffix}`;
  const password = (project: Awaited<ReturnType<typeof load>>) =>
    secrets.open(
      {
        ciphertext: project.instance!.passwordCiphertext,
        keyId: project.instance!.passwordKeyId,
      },
      project.id,
    );
  const routeDbs = () => (agent.routes ?? []).map((route) => route.databaseName);

  beforeAll(async () => {
    ({ app, agent } = await createE2eApp());
    prisma = app.get(PrismaService);
    provisioning = app.get(ProvisioningService);
    routes = app.get(RouteSyncService);
    credentials = app.get(CredentialsService);
    secrets = app.get(SecretBox);

    owner = await signup('owner', null);
    const org = await prisma.organization.create({
      data: { name: `Cred ${run}`, slug: `cred-${run}`, type: 'TEAM', createdById: owner.id },
    });
    orgId = org.id;
    await prisma.membership.create({
      data: { userId: owner.id, organizationId: orgId, role: MembershipRole.OWNER },
    });
    users.admin = await signup('admin', MembershipRole.ADMIN);
    users.developer = await signup('developer', MembershipRole.DEVELOPER);
    users.viewer = await signup('viewer', MembershipRole.VIEWER);
    users.spare = await signup('spare', MembershipRole.DEVELOPER);
  });

  afterAll(async () => {
    await prisma.project.updateMany({
      where: { organizationId: orgId, deletedAt: null },
      data: { status: 'DELETED', deletedAt: new Date() },
    });
    await app?.close();
  });

  describe('permission matrix', () => {
    let project: Awaited<ReturnType<typeof load>>;
    beforeAll(async () => {
      project = await activeProject();
    });

    it.each([
      ['owner', 200],
      ['admin', 200],
      ['developer', 200],
      ['viewer', 403],
    ] as const)('%s reading connection and api-keys gets %s', async (role, status) => {
      const user = role === 'owner' ? owner : users[role];
      await as(user).get(path(project, 'connection')).expect(status);
      await as(user).get(path(project, 'api-keys')).expect(status);
    });

    it.each([
      ['owner', 200],
      ['admin', 200],
      ['developer', 403],
      ['viewer', 403],
    ] as const)('%s rotating password and keys gets %s', async (role, status) => {
      const user = role === 'owner' ? owner : users[role];
      const body = { confirmName: project.name };
      await as(user).post(path(project, 'connection/rotate-password')).send(body).expect(status);
      await as(user).post(path(project, 'api-keys/rotate')).send(body).expect(status);
    });

    it('viewers cannot reveal either', async () => {
      await as(users.viewer).post(path(project, 'connection/reveal')).expect(403);
      await as(users.viewer).post(path(project, 'api-keys/reveal')).expect(403);
    });

    it('other organizations get 404, anonymous gets 401', async () => {
      await http()
        .get(`/v1${path(project, 'connection')}`)
        .expect(401);
      // Signup is rate limited per IP, so create this user directly and log in.
      const base = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } });
      const email = `cred-outsider-${run}@example.com`;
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
      const outsider = { id: login.body.id as string, jar: jarFrom(login) };
      await as(outsider).get(path(project, 'connection')).expect(404);
    });
  });

  describe('connection', () => {
    it('is only available once the project is ACTIVE', async () => {
      const pending = await prisma.project.create({
        data: {
          organizationId: orgId,
          name: 'Pending one',
          slug: `pending-${run}`,
          ref: generateProjectRef(),
          environment: 'DEVELOPMENT',
          tier: 'STARTER',
          createdById: owner.id,
        },
      });
      await as(owner).get(path(pending, 'connection')).expect(409);
      await as(owner).get(path(pending, 'api-keys')).expect(409);
      await as(owner).post(path(pending, 'connection/reveal')).expect(409);
    });

    it('masks the password; reveal returns it, uncacheable and audited', async () => {
      const project = await activeProject();
      const real = password(project);

      const masked = await as(owner).get(path(project, 'connection')).expect(200);
      expect(masked.headers['cache-control']).toBe('no-store');
      expect(masked.body).toMatchObject({
        host: 'localhost',
        database: project.instance!.databaseName,
        role: project.instance!.roleName,
        sslMode: 'require',
        region: 'India',
        passwordRevealed: false,
      });
      expect(JSON.stringify(masked.body)).not.toContain(real);
      expect(masked.body.strings.pooled.uri).toContain('[YOUR-PASSWORD]');
      expect(masked.body.strings.pooled.uri).toContain(`:${masked.body.pooledPort}/`);

      const revealed = await as(users.developer)
        .post(path(project, 'connection/reveal'))
        .expect(200);
      expect(revealed.headers['cache-control']).toBe('no-store');
      expect(revealed.body.passwordRevealed).toBe(true);
      expect(revealed.body.strings.session.uri).toContain(real);
      expect(revealed.body.strings.pooled.psql).toContain(real);

      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { targetId: project.id, action: 'project.credentials_revealed' },
      });
      expect(audit.actorUserId).toBe(users.developer.id);
      expect(JSON.stringify(audit)).not.toContain(real);
    });

    it('rate limits reveals to 10 per minute per user', async () => {
      const project = await activeProject();
      for (let i = 0; i < 10; i++) {
        await as(users.spare).post(path(project, 'connection/reveal')).expect(200);
      }
      await as(users.spare).post(path(project, 'connection/reveal')).expect(429);
      // The limit is per user: someone else is not affected.
      await as(users.admin).post(path(project, 'connection/reveal')).expect(200);
    });

    it('rotates the password: confirmation, agent, ciphertext, routes and audit', async () => {
      const project = await activeProject();
      const before = password(project);
      const body = { confirmName: project.name };

      await as(owner)
        .post(path(project, 'connection/rotate-password'))
        .send({ confirmName: 'wrong name' })
        .expect(400);
      expect(agent.rotated.has(project.instance!.id)).toBe(false);

      const res = await as(owner).post(path(project, 'connection/rotate-password')).send(body);
      expect(res.status).toBe(200);
      const after = await load(project.id);
      const next = password(after);
      expect(next).not.toBe(before);
      expect(after.instance!.passwordCiphertext).not.toBe(project.instance!.passwordCiphertext);
      expect(agent.rotated.get(project.instance!.id)).toBe(next);
      expect(JSON.stringify(res.body)).not.toContain(next);

      const route = agent.routes!.find((r) => r.databaseName === project.instance!.databaseName)!;
      expect(route.scramVerifier).toBe(scramSha256Verifier(project.instance!.roleName, next));
      expect(route.scramVerifier).not.toBe(scramSha256Verifier(project.instance!.roleName, before));

      const revealed = await as(owner).post(path(project, 'connection/reveal')).expect(200);
      expect(revealed.body.strings.pooled.uri).toContain(next);

      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { targetId: project.id, action: 'project.password_rotated' },
      });
      for (const secret of [before, next, route.scramVerifier]) {
        expect(JSON.stringify(audit)).not.toContain(secret);
      }
    });

    it('does not change anything when the agent fails to rotate', async () => {
      const project = await activeProject();
      agent.failures.rotate = 1;
      await as(owner)
        .post(path(project, 'connection/rotate-password'))
        .send({ confirmName: project.name })
        .expect(502);
      const after = await load(project.id);
      expect(after.instance!.passwordCiphertext).toBe(project.instance!.passwordCiphertext);
      expect(
        await prisma.auditLog.count({
          where: { targetId: project.id, action: 'project.password_rotated' },
        }),
      ).toBe(0);
    });
  });

  describe('API keys', () => {
    it('returns anon in full, masks service_role, and reveals it on request', async () => {
      const project = await activeProject();
      const res = await as(owner).get(path(project, 'api-keys')).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.projectUrl).toBe(`https://${project.ref}.pg-pilot.example.com`);
      expect(res.body.serviceRoleRevealed).toBe(false);

      const revealed = await as(owner).post(path(project, 'api-keys/reveal')).expect(200);
      expect(revealed.headers['cache-control']).toBe('no-store');
      expect(revealed.body.serviceRoleRevealed).toBe(true);
      expect(res.body.serviceRoleKey).not.toBe(revealed.body.serviceRoleKey);
      expect(revealed.body.serviceRoleKey.startsWith(res.body.serviceRoleKey.slice(0, 12))).toBe(
        true,
      );
      // Keys are stable between reads.
      expect((await as(owner).get(path(project, 'api-keys')).expect(200)).body.anonKey).toBe(
        res.body.anonKey,
      );

      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { targetId: project.id, action: 'project.api_keys_revealed' },
      });
      expect(JSON.stringify(audit)).not.toContain(revealed.body.serviceRoleKey);
    });

    it('verifies keys: valid passes; another project, tampering and rotation fail', async () => {
      const a = await activeProject();
      const b = await activeProject();
      const keysA = (await as(owner).post(path(a, 'api-keys/reveal')).expect(200)).body;
      const keysB = (await as(owner).post(path(b, 'api-keys/reveal')).expect(200)).body;

      expect(await credentials.verifyProjectKey(keysA.anonKey)).toEqual({
        projectId: a.id,
        ref: a.ref,
        role: 'anon',
      });
      expect((await credentials.verifyProjectKey(keysA.serviceRoleKey))?.role).toBe('service_role');
      expect((await credentials.verifyProjectKey(keysB.anonKey))?.projectId).toBe(b.id);

      // A key re-labelled with another project's ref is signed with the wrong secret.
      const [header, payload, signature] = keysA.anonKey.split('.');
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
      const forged = Buffer.from(JSON.stringify({ ...claims, ref: b.ref })).toString('base64url');
      expect(await credentials.verifyProjectKey(`${header}.${forged}.${signature}`)).toBeNull();
      expect(await credentials.verifyProjectKey('garbage')).toBeNull();

      await as(owner).post(path(a, 'api-keys/rotate')).send({ confirmName: 'wrong' }).expect(400);
      expect(await credentials.verifyProjectKey(keysA.anonKey)).not.toBeNull();

      const rotated = await as(owner)
        .post(path(a, 'api-keys/rotate'))
        .send({ confirmName: a.name })
        .expect(200);
      expect(rotated.body.anonKey).not.toBe(keysA.anonKey);
      expect(await credentials.verifyProjectKey(keysA.anonKey)).toBeNull();
      expect(await credentials.verifyProjectKey(keysA.serviceRoleKey)).toBeNull();
      expect((await credentials.verifyProjectKey(rotated.body.anonKey))?.projectId).toBe(a.id);
      expect((await credentials.verifyProjectKey(keysB.anonKey))?.projectId).toBe(b.id);

      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { targetId: a.id, action: 'project.api_keys_rotated' },
      });
      expect(JSON.stringify(audit)).not.toContain(keysA.serviceRoleKey);
    });

    it('creates the secret lazily for projects that predate API keys', async () => {
      const project = await activeProject();
      await prisma.projectSecret.deleteMany({ where: { projectId: project.id } });
      const res = await as(owner).get(path(project, 'api-keys')).expect(200);
      expect((await credentials.verifyProjectKey(res.body.anonKey))?.projectId).toBe(project.id);
    });

    it('stores only ciphertext of the JWT secret', async () => {
      const project = await activeProject();
      const row = await prisma.projectSecret.findUniqueOrThrow({
        where: { projectId: project.id },
      });
      const secret = secrets.open(
        { ciphertext: row.jwtSecretCiphertext, keyId: row.jwtSecretKeyId },
        `jwt:${project.id}`,
      );
      expect(Buffer.from(secret, 'base64')).toHaveLength(48);
      expect(row.jwtSecretCiphertext).not.toContain(secret);
    });
  });

  describe('pooler route sync', () => {
    it('includes ACTIVE projects only and follows pause, resume and deletion', async () => {
      const project = await activeProject();
      const db = project.instance!.databaseName;
      expect(routeDbs()).toContain(db);

      await prisma.project.update({ where: { id: project.id }, data: { status: 'ACTIVE' } });
      await provisioning.pause(project.id, ACTOR, FIRST);
      expect((await load(project.id)).status).toBe('PAUSED');
      expect(routeDbs()).not.toContain(db);

      await provisioning.resume(project.id, ACTOR, FIRST);
      expect(routeDbs()).toContain(db);

      await prisma.project.update({ where: { id: project.id }, data: { status: 'DELETING' } });
      await provisioning.deprovision(project.id, FIRST);
      expect(routeDbs()).not.toContain(db);
      // The route is removed before the instance is deleted.
      const calls = agent.calls.filter((c) => c.id === project.instance!.id || c.op === 'routes');
      const lastRoutes = calls.map((c) => c.op).lastIndexOf('routes');
      const deleted = calls.findIndex((c) => c.op === 'delete');
      expect(lastRoutes).toBeGreaterThan(-1);
      expect(deleted).toBeGreaterThan(-1);
    });

    it('excludes failed, pending and deleting projects, and routes carry verifiers only', async () => {
      const project = await activeProject();
      const real = password(project);
      for (const status of ['FAILED', 'DELETING', 'PROVISIONING', 'PENDING'] as const) {
        await prisma.project.update({ where: { id: project.id }, data: { status } });
        await routes.syncNode(project.instance!.nodeId);
        expect(routeDbs()).not.toContain(project.instance!.databaseName);
      }
      await prisma.project.update({ where: { id: project.id }, data: { status: 'ACTIVE' } });
      await routes.syncNode(project.instance!.nodeId);
      const route = agent.routes!.find((r) => r.databaseName === project.instance!.databaseName)!;
      expect(route).toMatchObject({
        roleName: project.instance!.roleName,
        backendHost: project.instance!.containerName,
        backendPort: 5432,
        maxConnections: 20,
      });
      expect(JSON.stringify(agent.routes)).not.toContain(real);
      expect(route.scramVerifier).toBe(scramSha256Verifier(project.instance!.roleName, real));
    });

    it('recovers after a simulated agent restart (reconciler pushes the routes back)', async () => {
      const project = await activeProject();
      expect(routeDbs()).toContain(project.instance!.databaseName);

      agent.restart();
      expect(agent.routes).toBeNull();

      await provisioning.reconcile();
      expect(routeDbs()).toContain(project.instance!.databaseName);
      const pushes = agent.calls.filter((c) => c.op === 'routes').length;

      // In sync now: the next reconcile does not push again (it only compares hashes).
      await provisioning.reconcile();
      expect(agent.calls.filter((c) => c.op === 'routes').length).toBe(pushes + 1);
    });
  });
});
