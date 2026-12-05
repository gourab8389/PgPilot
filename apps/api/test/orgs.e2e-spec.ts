/**
 * Organizations, RBAC and invitations against the dev infrastructure (Postgres + Redis).
 * Start it with `pnpm infra:up` and make sure apps/api/.env exists.
 */
import { randomUUID } from 'node:crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PERMISSIONS } from '@pg-pilot/types';
import { hashToken } from '../src/auth/tokens/token.util';
import { PrismaService } from '../src/prisma/prisma.service';
import { cookieHeader, createE2eApp, Jar, jarFrom, ORIGIN } from './support/e2e-app';
import { InMemoryMailService } from './support/in-memory-mail.service';

interface TestUser {
  id: string;
  email: string;
  name: string;
  jar: Jar;
}

describe('Organizations, RBAC and invitations (e2e)', () => {
  let app: NestExpressApplication;
  let mail: InMemoryMailService;
  let prisma: PrismaService;

  const run = Date.now();
  let owner: TestUser; // creates the team org
  let viewer: TestUser; // invited as VIEWER, later ADMIN, then OWNER via transfer
  let developer: TestUser; // invited as DEVELOPER
  let outsider: TestUser; // never a member until the resend test
  let org: { id: string; slug: string; name: string };
  const issuedTokens: string[] = [];

  const http = () => request(app.getHttpServer());
  /** Cookie-authenticated requests; unsafe methods carry an allowed Origin for the CSRF check. */
  const as = (user: TestUser) => ({
    get: (path: string) =>
      http()
        .get(`/v1${path}`)
        .set('Cookie', cookieHeader(user.jar))
        .set('User-Agent', 'spernix-e2e'),
    post: (path: string) =>
      http()
        .post(`/v1${path}`)
        .set('Origin', ORIGIN)
        .set('Cookie', cookieHeader(user.jar))
        .set('User-Agent', 'spernix-e2e'),
    patch: (path: string) =>
      http()
        .patch(`/v1${path}`)
        .set('Origin', ORIGIN)
        .set('Cookie', cookieHeader(user.jar))
        .set('User-Agent', 'spernix-e2e'),
    delete: (path: string) =>
      http()
        .delete(`/v1${path}`)
        .set('Origin', ORIGIN)
        .set('Cookie', cookieHeader(user.jar))
        .set('User-Agent', 'spernix-e2e'),
  });

  async function signup(label: string): Promise<TestUser> {
    const email = `orgs-${label}-${run}@example.com`;
    const name = `${label[0]?.toUpperCase()}${label.slice(1)} Tester`;
    const res = await http()
      .post('/v1/auth/signup')
      .set('Origin', ORIGIN)
      .send({ name, email, password: 'correct horse battery' })
      .expect(201);
    // Creating orgs and invitations requires a verified email; the auth suite covers the link.
    await prisma.user.update({ where: { id: res.body.id }, data: { emailVerifiedAt: new Date() } });
    return { id: res.body.id, email, name, jar: jarFrom(res) };
  }

  /** Sends an invitation as `inviter` and returns the emailed token. */
  async function invite(inviter: TestUser, email: string, role: string): Promise<string> {
    mail.clear();
    await as(inviter).post(`/orgs/${org.id}/invitations`).send({ email, role }).expect(201);
    const token = await mail.waitForToken(email, '/accept-invite');
    issuedTokens.push(token);
    return token;
  }

  beforeAll(async () => {
    ({ app, mail } = await createE2eApp());
    prisma = app.get(PrismaService);
    owner = await signup('owner');
    viewer = await signup('viewer');
    developer = await signup('developer');
    outsider = await signup('outsider');
  });

  afterAll(async () => {
    await app?.close();
  });

  it('creates a TEAM organization with the creator as OWNER', async () => {
    const res = await as(owner)
      .post('/orgs')
      .send({ name: `Acme ${run}` })
      .expect(201);

    expect(res.body).toMatchObject({ name: `Acme ${run}`, type: 'TEAM', role: 'OWNER' });
    expect(res.body.slug).toMatch(/^acme-\d+/);
    org = { id: res.body.id, slug: res.body.slug, name: res.body.name };
  });

  it('lists the caller organizations with their role', async () => {
    const res = await as(owner).get('/orgs').expect(200);

    expect(res.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: org.id, role: 'OWNER', type: 'TEAM' }),
        expect.objectContaining({ type: 'PERSONAL', role: 'OWNER' }),
      ]),
    );
  });

  it('resolves an organization by id or slug with role and permissions', async () => {
    const byId = await as(owner).get(`/orgs/${org.id}`).expect(200);
    const bySlug = await as(owner).get(`/orgs/${org.slug}`).expect(200);

    expect(bySlug.body.id).toBe(org.id);
    expect(byId.body).toMatchObject({ role: 'OWNER', memberCount: 1 });
    expect(byId.body.permissions).toEqual(expect.arrayContaining(['org.delete', 'org.transfer']));
    expect(byId.body.permissions).toHaveLength(PERMISSIONS.length);
    expect(byId.body.permissions).toContain('storage.policy.manage');
  });

  it('returns the same 404 to non-members as for organizations that do not exist', async () => {
    const notMember = await as(outsider).get(`/orgs/${org.id}`).expect(404);
    const unknown = await as(outsider).get(`/orgs/${randomUUID()}`).expect(404);

    expect(notMember.body.message).toBe(unknown.body.message);
    await as(outsider).get(`/orgs/${org.slug}/members`).expect(404);
    await as(outsider)
      .post(`/orgs/${org.id}/invitations`)
      .send({ email: outsider.email, role: 'VIEWER' })
      .expect(404);
  });

  it('invites a VIEWER who previews and accepts the invitation', async () => {
    const token = await invite(owner, viewer.email, 'VIEWER');

    const preview = await http().get('/v1/invitations/preview').query({ token }).expect(200);
    expect(preview.body).toEqual({
      organizationName: org.name,
      role: 'VIEWER',
      inviterName: owner.name,
    });

    const accepted = await as(viewer).post('/invitations/accept').send({ token }).expect(200);
    expect(accepted.body).toMatchObject({ role: 'VIEWER', organization: { id: org.id } });
    await as(viewer).post('/invitations/accept').send({ token }).expect(410);

    const detail = await as(viewer).get(`/orgs/${org.id}`).expect(200);
    expect(detail.body.role).toBe('VIEWER');
  });

  it('refuses an invitation accepted by a different email address', async () => {
    const token = await invite(owner, developer.email, 'DEVELOPER');

    const res = await as(outsider).post('/invitations/accept').send({ token }).expect(403);
    expect(res.body.message).toBe('This invitation was sent to a different email address');

    await as(developer).post('/invitations/accept').send({ token }).expect(200);
  });

  it('blocks a VIEWER from inviting', async () => {
    const res = await as(viewer)
      .post(`/orgs/${org.id}/invitations`)
      .send({ email: `someone-${run}@example.com`, role: 'VIEWER' })
      .expect(403);
    expect(res.body.message).toBe('Missing permission: member.invite');
  });

  it('blocks a DEVELOPER from changing roles', async () => {
    await as(developer)
      .patch(`/orgs/${org.id}/members/${viewer.id}`)
      .send({ role: 'DEVELOPER' })
      .expect(403);
  });

  it('paginates members with a cursor', async () => {
    const first = await as(owner).get(`/orgs/${org.id}/members`).query({ limit: 2 }).expect(200);
    expect(first.body.items).toHaveLength(2);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    expect(first.body.items[0]).toEqual({
      userId: owner.id,
      name: owner.name,
      email: owner.email,
      role: 'OWNER',
      joinedAt: expect.any(String),
    });

    const second = await as(owner)
      .get(`/orgs/${org.id}/members`)
      .query({ limit: 2, cursor: first.body.nextCursor })
      .expect(200);
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
  });

  it('lets the OWNER promote to ADMIN, and stops that ADMIN from touching the OWNER', async () => {
    await as(owner)
      .patch(`/orgs/${org.id}/members/${viewer.id}`)
      .send({ role: 'ADMIN' })
      .expect(200);

    const removal = await as(viewer).delete(`/orgs/${org.id}/members/${owner.id}`).expect(403);
    expect(removal.body.message).toBe('Admins cannot modify or remove owners or other admins');
    await as(viewer)
      .patch(`/orgs/${org.id}/members/${owner.id}`)
      .send({ role: 'VIEWER' })
      .expect(403);
  });

  it('does not let the last OWNER leave or demote themselves', async () => {
    const leave = await as(owner).post(`/orgs/${org.id}/leave`).expect(409);
    expect(leave.body.message).toBe('An organization must keep at least one owner');

    await as(owner)
      .patch(`/orgs/${org.id}/members/${owner.id}`)
      .send({ role: 'ADMIN' })
      .expect(403);
  });

  it('transfers ownership, demoting the previous owner to ADMIN', async () => {
    const res = await as(owner)
      .post(`/orgs/${org.id}/transfer-ownership`)
      .send({ newOwnerUserId: viewer.id })
      .expect(200);
    expect(res.body.role).toBe('ADMIN');

    expect((await as(viewer).get(`/orgs/${org.id}`).expect(200)).body.role).toBe('OWNER');
    // The former owner lost the OWNER-only permissions.
    await as(owner).delete(`/orgs/${org.id}`).send({ confirmName: org.name }).expect(403);
  });

  it('fails for expired and revoked invitations', async () => {
    const expired = await invite(viewer, outsider.email, 'VIEWER');
    await prisma.invitation.update({
      where: { tokenHash: hashToken(expired) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await as(outsider).post('/invitations/accept').send({ token: expired }).expect(410);
    await http().get('/v1/invitations/preview').query({ token: expired }).expect(404);

    // The expired invitation no longer blocks a new one for the same email.
    const revoked = await invite(viewer, outsider.email, 'VIEWER');
    const pending = await as(viewer).get(`/orgs/${org.id}/invitations`).expect(200);
    const invitation = pending.body.find((i: { email: string }) => i.email === outsider.email);
    await as(viewer).delete(`/orgs/${org.id}/invitations/${invitation.id}`).expect(204);

    await as(outsider).post('/invitations/accept').send({ token: revoked }).expect(410);
    const after = await as(viewer).get(`/orgs/${org.id}/invitations`).expect(200);
    expect(after.body.map((i: { email: string }) => i.email)).not.toContain(outsider.email);
  });

  it('resends an invitation with a new token, then removes the new member', async () => {
    const original = await invite(viewer, outsider.email, 'VIEWER');
    const pending = await as(viewer).get(`/orgs/${org.id}/invitations`).expect(200);
    const invitation = pending.body.find((i: { email: string }) => i.email === outsider.email);

    mail.clear();
    await as(viewer).post(`/orgs/${org.id}/invitations/${invitation.id}/resend`).expect(200);
    const resent = await mail.waitForToken(outsider.email, '/accept-invite');
    issuedTokens.push(resent);
    expect(resent).not.toBe(original);

    await http().get('/v1/invitations/preview').query({ token: original }).expect(404);
    await as(outsider).post('/invitations/accept').send({ token: resent }).expect(200);

    await as(viewer).delete(`/orgs/${org.id}/members/${outsider.id}`).expect(204);
    await as(outsider).get(`/orgs/${org.id}`).expect(404);
  });

  it('lets a non-owner member leave', async () => {
    await as(owner).post(`/orgs/${org.id}/leave`).expect(204);
    await as(owner).get(`/orgs/${org.id}`).expect(404);
  });

  it('enforces PERSONAL organization rules', async () => {
    const orgs = await as(developer).get('/orgs').expect(200);
    const personal = orgs.body.find((o: { type: string }) => o.type === 'PERSONAL');

    const invitation = await as(developer)
      .post(`/orgs/${personal.id}/invitations`)
      .send({ email: outsider.email, role: 'VIEWER' })
      .expect(400);
    expect(invitation.body.message).toMatch(/Personal organizations cannot have/);
    await as(developer)
      .delete(`/orgs/${personal.id}`)
      .send({ confirmName: personal.name })
      .expect(400);
    await as(developer)
      .post(`/orgs/${personal.id}/transfer-ownership`)
      .send({ newOwnerUserId: viewer.id })
      .expect(400);
  });

  it('records audit log entries with ip and user agent, without tokens', async () => {
    const res = await as(viewer)
      .get(`/orgs/${org.id}/audit-logs`)
      .query({ limit: 100 })
      .expect(200);
    const actions = res.body.items.map((entry: { action: string }) => entry.action);

    expect(actions).toEqual(
      expect.arrayContaining([
        'org.created',
        'invitation.created',
        'invitation.accepted',
        'invitation.revoked',
        'invitation.resent',
        'member.role_changed',
        'member.removed',
        'member.left',
        'org.ownership_transferred',
      ]),
    );
    for (const entry of res.body.items) {
      expect(entry.ip).toEqual(expect.any(String));
      expect(entry.userAgent).toBe('spernix-e2e');
    }
    const serialized = JSON.stringify(res.body);
    for (const token of issuedTokens) expect(serialized).not.toContain(token);

    const filtered = await as(viewer)
      .get(`/orgs/${org.id}/audit-logs`)
      .query({ action: 'member.role_changed' })
      .expect(200);
    expect(filtered.body.items.length).toBeGreaterThan(0);
    for (const entry of filtered.body.items) expect(entry.action).toBe('member.role_changed');

    // DEVELOPER lacks audit.read.
    await as(developer).get(`/orgs/${org.id}/audit-logs`).expect(403);
  });

  it('soft-deletes the organization, after which it is not found', async () => {
    await as(viewer).delete(`/orgs/${org.id}`).send({ confirmName: 'wrong name' }).expect(400);
    await as(viewer).delete(`/orgs/${org.id}`).send({ confirmName: org.name }).expect(204);

    await as(viewer).get(`/orgs/${org.id}`).expect(404);
    await as(developer).get(`/orgs/${org.slug}`).expect(404);
    const orgs = await as(viewer).get('/orgs').expect(200);
    expect(orgs.body.map((o: { id: string }) => o.id)).not.toContain(org.id);

    const row = await prisma.organization.findUnique({ where: { id: org.id } });
    expect(row?.deletedAt).toBeInstanceOf(Date);
  });
});
