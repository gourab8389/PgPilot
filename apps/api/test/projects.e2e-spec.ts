/**
 * Projects API against the dev infrastructure (Postgres + Redis).
 * Start it with `pnpm infra:up` and make sure apps/api/.env exists.
 */
import { randomUUID } from 'node:crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import { EMAIL_VERIFICATION_REQUIRED_MESSAGE, MAX_PROJECTS_PER_ORG } from '@pg-pilot/types';
import request from 'supertest';
import { MembershipRole } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { generateProjectRef } from '../src/projects/project-ref';
import { cookieHeader, createE2eApp, eventually, Jar, jarFrom, ORIGIN } from './support/e2e-app';

interface TestUser {
  id: string;
  email: string;
  jar: Jar;
}

const NEW_PROJECT = { name: 'Billing Service', environment: 'DEVELOPMENT', tier: 'STARTER' };

describe('Projects (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const run = Date.now();

  let owner: TestUser;
  let developer: TestUser;
  let viewer: TestUser;
  let unverified: TestUser;
  let outsider: TestUser;
  let org: { id: string; slug: string; name: string };
  let outsiderOrgId: string;
  let projectId: string;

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
  const projects = () => `/orgs/${org.id}/projects`;

  async function signup(label: string, verified = true): Promise<TestUser> {
    const email = `projects-${label}-${run}@example.com`;
    const res = await http()
      .post('/v1/auth/signup')
      .set('Origin', ORIGIN)
      .send({ name: `${label} tester`, email, password: 'correct horse battery' })
      .expect(201);
    if (verified) {
      await prisma.user.update({
        where: { id: res.body.id },
        data: { emailVerifiedAt: new Date() },
      });
    }
    return { id: res.body.id, email, jar: jarFrom(res) };
  }

  async function addMember(user: TestUser, role: MembershipRole) {
    await prisma.membership.create({ data: { userId: user.id, organizationId: org.id, role } });
  }

  beforeAll(async () => {
    ({ app } = await createE2eApp());
    prisma = app.get(PrismaService);
    owner = await signup('owner');
    developer = await signup('developer');
    viewer = await signup('viewer');
    unverified = await signup('unverified', false);
    outsider = await signup('outsider');

    const created = await as(owner)
      .post('/orgs')
      .send({ name: `Projects ${run}` })
      .expect(201);
    org = { id: created.body.id, slug: created.body.slug, name: created.body.name };
    await addMember(developer, MembershipRole.DEVELOPER);
    await addMember(viewer, MembershipRole.VIEWER);
    await addMember(unverified, MembershipRole.DEVELOPER);
    outsiderOrgId = (
      await as(outsider)
        .post('/orgs')
        .send({ name: `Other ${run}` })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    // Rows inserted directly by the limit test never get a job; retire them with the rest.
    await prisma.project.updateMany({
      where: { organizationId: org.id, status: 'PENDING' },
      data: { status: 'DELETED', deletedAt: new Date() },
    });
    await app?.close(); // also removes what the fake agent created (see createE2eApp)
  }, 30_000);

  it('creates a PENDING project with a slug derived from the name', async () => {
    const res = await as(owner).post(projects()).send(NEW_PROJECT).expect(201);

    expect(res.body).toMatchObject({
      organizationId: org.id,
      name: 'Billing Service',
      slug: 'billing-service',
      environment: 'DEVELOPMENT',
      tier: 'STARTER',
      postgresVersion: '17',
      region: 'REGION_DEFAULT',
      status: 'PENDING',
      statusMessage: null,
      createdBy: { id: owner.id },
    });
    projectId = res.body.id;
  });

  it('adds a numeric suffix when the slug is taken', async () => {
    const res = await as(owner)
      .post(projects())
      .send({ ...NEW_PROJECT, tier: 'DEDICATED', postgresVersion: '16' })
      .expect(201);
    expect(res.body.slug).toBe('billing-service-2');
  });

  it('validates the body', async () => {
    await as(owner)
      .post(projects())
      .send({ ...NEW_PROJECT, tier: 'HUGE' })
      .expect(400);
    await as(owner)
      .post(projects())
      .send({ ...NEW_PROJECT, postgresVersion: '9' })
      .expect(400);
    await as(owner)
      .post(projects())
      .send({ ...NEW_PROJECT, name: '' })
      .expect(400);
  });

  it('lists with cursor pagination, a total, status filter and name search', async () => {
    const first = await as(viewer).get(projects()).query({ limit: 1 }).expect(200);
    expect(first.body.items).toHaveLength(1);
    expect(first.body.total).toBe(2);
    expect(first.body.items[0].slug).toBe('billing-service-2'); // newest first

    const second = await as(viewer)
      .get(projects())
      .query({ limit: 1, cursor: first.body.nextCursor })
      .expect(200);
    expect(second.body.items[0].slug).toBe('billing-service');
    expect(second.body.nextCursor).toBeNull();

    expect(
      (await as(viewer).get(projects()).query({ status: 'FAILED' }).expect(200)).body.total,
    ).toBe(0);
    expect(
      (await as(viewer).get(projects()).query({ search: 'BILLING' }).expect(200)).body.total,
    ).toBe(2);
    expect(
      (await as(viewer).get(projects()).query({ search: 'nothing' }).expect(200)).body.items,
    ).toEqual([]);
  });

  it('gets a project by id or slug', async () => {
    const byId = await as(viewer).get(`${projects()}/${projectId}`).expect(200);
    const bySlug = await as(viewer).get(`${projects()}/billing-service`).expect(200);
    expect(bySlug.body.id).toBe(byId.body.id);
  });

  describe('permission matrix', () => {
    it('VIEWER can read but not create, rename or delete', async () => {
      await as(viewer).get(projects()).expect(200);
      await as(viewer).post(projects()).send(NEW_PROJECT).expect(403);
      await as(viewer).patch(`${projects()}/${projectId}`).send({ name: 'x' }).expect(403);
      await as(viewer)
        .delete(`${projects()}/${projectId}`)
        .send({ confirmName: 'Billing Service' })
        .expect(403);
    });

    it('DEVELOPER can create and rename but not delete', async () => {
      const created = await as(developer)
        .post(projects())
        .send({ ...NEW_PROJECT, name: 'Dev Sandbox' })
        .expect(201);
      await as(developer)
        .patch(`${projects()}/${created.body.id}`)
        .send({ name: 'Dev Sandbox 2' })
        .expect(200);
      const res = await as(developer)
        .delete(`${projects()}/${created.body.id}`)
        .send({ confirmName: 'Dev Sandbox 2' })
        .expect(403);
      expect(res.body.message).toBe('Missing permission: project.delete');
    });

    it('rejects an unverified email with a clear 403', async () => {
      const res = await as(unverified).post(projects()).send(NEW_PROJECT).expect(403);
      expect(res.body.message).toBe(EMAIL_VERIFICATION_REQUIRED_MESSAGE);
      // The same guard protects creating organizations and invitations.
      await as(unverified).post('/orgs').send({ name: 'Nope' }).expect(403);
    });
  });

  it('returns 404 across organizations', async () => {
    // Not a member of the organization.
    await as(outsider).get(`${projects()}/${projectId}`).expect(404);
    await as(outsider).get(projects()).expect(404);
    // A member of another organization asking for this project through their own org.
    await as(outsider).get(`/orgs/${outsiderOrgId}/projects/${projectId}`).expect(404);
    await as(owner).get(`${projects()}/${randomUUID()}`).expect(404);
  });

  it('renames a project and audits the old and new name', async () => {
    const res = await as(owner)
      .patch(`${projects()}/${projectId}`)
      .send({ name: 'Billing API' })
      .expect(200);
    expect(res.body).toMatchObject({ name: 'Billing API', slug: 'billing-service' });

    const audit = await as(owner)
      .get(`/orgs/${org.id}/audit-logs`)
      .query({ action: 'project.updated' })
      .expect(200);
    expect(audit.body.items[0].metadata).toMatchObject({
      projectId,
      oldName: 'Billing Service',
      newName: 'Billing API',
    });
  });

  it('soft-deletes with a typed confirmation and frees the slug once removed', async () => {
    // Deleting is not allowed while provisioning is still running.
    await eventually(async () => {
      const current = await prisma.project.findUnique({ where: { id: projectId } });
      return current?.status === 'ACTIVE' ? true : undefined;
    });
    await as(owner)
      .delete(`${projects()}/${projectId}`)
      .send({ confirmName: 'Billing Service' })
      .expect(400);
    await as(owner)
      .delete(`${projects()}/${projectId}`)
      .send({ confirmName: 'Billing API' })
      .expect(204);

    // DELETING until the worker has removed the database, then DELETED.
    const row = await eventually(async () => {
      const current = await prisma.project.findUnique({ where: { id: projectId } });
      return current?.status === 'DELETED' ? current : undefined;
    });
    expect(row.deletedAt).toBeInstanceOf(Date);
    await as(owner).get(`${projects()}/${projectId}`).expect(404);

    // The partial unique index ignores deleted projects, so the slug can be reused.
    const again = await as(owner).post(projects()).send(NEW_PROJECT).expect(201);
    expect(again.body.slug).toBe('billing-service');
  });

  it(`enforces the limit of ${MAX_PROJECTS_PER_ORG} projects per organization`, async () => {
    const existing = await prisma.project.count({
      where: { organizationId: org.id, deletedAt: null },
    });
    await prisma.project.createMany({
      data: Array.from({ length: MAX_PROJECTS_PER_ORG - existing }, (_, i) => ({
        organizationId: org.id,
        name: `Filler ${i}`,
        slug: `filler-${i}`,
        environment: 'DEVELOPMENT' as const,
        tier: 'STARTER' as const,
        createdById: owner.id,
        ref: generateProjectRef(),
      })),
    });

    const res = await as(owner)
      .post(projects())
      .send({ ...NEW_PROJECT, name: 'One Too Many' })
      .expect(409);
    expect(res.body.message).toBe(
      `An organization can have at most ${MAX_PROJECTS_PER_ORG} projects`,
    );
  });

  it('records project audit entries', async () => {
    const res = await as(owner).get(`/orgs/${org.id}/audit-logs`).query({ limit: 100 }).expect(200);
    const actions = res.body.items.map((e: { action: string }) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining(['project.created', 'project.updated', 'project.deleted']),
    );
    const created = await as(owner)
      .get(`/orgs/${org.id}/audit-logs`)
      .query({ action: 'project.created' })
      .expect(200);
    for (const entry of created.body.items) expect(entry.action).toBe('project.created');
    // Unknown actions are rejected by the shared list.
    await as(owner)
      .get(`/orgs/${org.id}/audit-logs`)
      .query({ action: 'project.exploded' })
      .expect(400);
  });

  it('records old and new name and slug on org.updated', async () => {
    const newSlug = `projects-renamed-${run}`;
    await as(owner)
      .patch(`/orgs/${org.id}`)
      .send({ name: 'Renamed Org', slug: newSlug })
      .expect(200);

    const res = await as(owner)
      .get(`/orgs/${org.id}/audit-logs`)
      .query({ action: 'org.updated' })
      .expect(200);
    expect(res.body.items[0].metadata).toEqual({
      oldName: org.name,
      newName: 'Renamed Org',
      oldSlug: org.slug,
      newSlug,
    });
  });
});
