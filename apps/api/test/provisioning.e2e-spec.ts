/**
 * Provisioning worker and project lifecycle against the dev database, with a fake agent.
 * ProvisioningService methods are called directly (as the worker would) so every scenario,
 * including retries and crash re-runs, is deterministic.
 */
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { MembershipRole, ProjectStatus } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { generateProjectRef } from '../src/projects/project-ref';
import {
  DRIFT_PREFIX,
  MISSING_DRIFT,
  PASSWORD_DRIFT,
} from '../src/provisioning/provisioning.constants';
import { ProvisioningService } from '../src/provisioning/provisioning.service';
import { SecretBox } from '../src/secrets/secret-box';
import { cookieHeader, createE2eApp, eventually, Jar, jarFrom, ORIGIN } from './support/e2e-app';
import { FakeAgentClient } from './support/fake-agent-client';

const FIRST = { attemptsMade: 0, maxAttempts: 3 };
const LAST = { attemptsMade: 2, maxAttempts: 3 };
const ACTOR = { userId: null, ip: null, userAgent: null };

describe('Provisioning (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let agent: FakeAgentClient;
  let provisioning: ProvisioningService;
  let owner: { id: string; jar: Jar };
  let orgId: string;
  const run = Date.now();
  let counter = 0;

  const http = () => request(app.getHttpServer());
  const post = (path: string) =>
    http().post(`/v1${path}`).set('Origin', ORIGIN).set('Cookie', cookieHeader(owner.jar));
  const get = (path: string) => http().get(`/v1${path}`).set('Cookie', cookieHeader(owner.jar));

  /** A project row without a queued job, so only the test drives it. */
  async function project(
    tier: 'STARTER' | 'DEDICATED' = 'STARTER',
    status: ProjectStatus = ProjectStatus.PENDING,
  ) {
    counter += 1;
    return prisma.project.create({
      data: {
        organizationId: orgId,
        name: `Worker ${counter}`,
        slug: `worker-${run}-${counter}`,
        environment: 'DEVELOPMENT',
        tier,
        postgresVersion: '17',
        status,
        createdById: owner.id,
        ref: generateProjectRef(),
      },
    });
  }

  const load = (id: string) =>
    prisma.project.findUniqueOrThrow({ where: { id }, include: { instance: true } });
  const auditActions = async (id: string) =>
    (
      await prisma.auditLog.findMany({ where: { targetId: id }, orderBy: { createdAt: 'asc' } })
    ).map((entry) => entry.action);

  beforeAll(async () => {
    ({ app, agent } = await createE2eApp());
    prisma = app.get(PrismaService);
    provisioning = app.get(ProvisioningService);

    const res = await http()
      .post('/v1/auth/signup')
      .set('Origin', ORIGIN)
      .send({
        name: 'Worker owner',
        email: `worker-${run}@example.com`,
        password: 'correct horse battery',
      })
      .expect(201);
    owner = { id: res.body.id, jar: jarFrom(res) };
    await prisma.user.update({ where: { id: owner.id }, data: { emailVerifiedAt: new Date() } });
    const org = await prisma.organization.create({
      data: { name: `Worker ${run}`, slug: `worker-${run}`, type: 'TEAM', createdById: owner.id },
    });
    orgId = org.id;
    await prisma.membership.create({
      data: { userId: owner.id, organizationId: orgId, role: MembershipRole.OWNER },
    });
  });

  afterEach(() => {
    agent.unreachable = false;
    for (const key of Object.keys(agent.failures)) delete agent.failures[key as 'ensure'];
  });

  afterAll(async () => {
    await prisma.projectInstance.deleteMany({ where: { project: { organizationId: orgId } } });
    await prisma.project.updateMany({
      where: { organizationId: orgId },
      data: { status: 'DELETED', deletedAt: new Date() },
    });
    await app?.close();
  });

  it('provisions: PENDING -> ACTIVE with tier limits and only an encrypted password', async () => {
    const p = await project('DEDICATED');
    await provisioning.provision(p.id, FIRST);

    const done = await load(p.id);
    expect(done.status).toBe('ACTIVE');
    expect(done.statusMessage).toBeNull();
    const instance = done.instance!;
    expect(instance).toMatchObject({
      kind: 'DEDICATED_CONTAINER',
      memoryLimitMb: 1024,
      maxConnections: 50,
      host: '127.0.0.1',
      port: 55_432,
    });
    expect(Number(instance.cpuLimit)).toBe(1);

    // The agent got the plaintext; the database only has ciphertext that decrypts to it.
    const sent = agent.instances.get(instance.id)!.spec;
    expect(instance.passwordCiphertext).not.toContain(sent.password);
    expect(JSON.stringify(done)).not.toContain(sent.password);
    const box = app.get(SecretBox);
    expect(
      box.open({ ciphertext: instance.passwordCiphertext, keyId: instance.passwordKeyId }, p.id),
    ).toBe(sent.password);
    expect(await auditActions(p.id)).toContain('project.provisioned');
  });

  it('uses the STARTER tier for shared databases', async () => {
    const p = await project('STARTER');
    await provisioning.provision(p.id, FIRST);
    const { instance } = await load(p.id);
    expect(instance).toMatchObject({ kind: 'SHARED_DATABASE', maxConnections: 20 });
  });

  it('keeps PROVISIONING and rethrows on an early failure, then succeeds on retry', async () => {
    const p = await project();
    agent.failures.ensure = 1;
    await expect(provisioning.provision(p.id, FIRST)).rejects.toThrow('Simulated ensure failure');
    const between = await load(p.id);
    expect(between.status).toBe('PROVISIONING');
    expect(between.statusMessage).toMatch(/Attempt 1 failed .*retrying/);

    await provisioning.provision(p.id, { attemptsMade: 1, maxAttempts: 3 });
    expect((await load(p.id)).status).toBe('ACTIVE');
  });

  it('marks FAILED with a safe message and cleans up after the last attempt', async () => {
    const p = await project();
    agent.failures.ensure = 3;
    await expect(provisioning.provision(p.id, FIRST)).rejects.toThrow();
    await expect(
      provisioning.provision(p.id, { attemptsMade: 1, maxAttempts: 3 }),
    ).rejects.toThrow();
    const instanceId = (await load(p.id)).instance!.id;
    await expect(provisioning.provision(p.id, LAST)).rejects.toThrow();

    const failed = await load(p.id);
    expect(failed.status).toBe('FAILED');
    expect(failed.statusMessage).toBe('Provisioning failed: Simulated ensure failure');
    expect(failed.instance).toBeNull();
    expect(agent.calls).toContainEqual({ op: 'delete', id: instanceId });
    expect(await auditActions(p.id)).toContain('project.provision_failed');
  });

  it('retries from FAILED through the API and provisions again', async () => {
    const p = await project('STARTER', ProjectStatus.FAILED);
    const res = await post(`/orgs/${orgId}/projects/${p.id}/retry`).expect(202);
    expect(res.body.status).toBe('PENDING');
    expect(await auditActions(p.id)).toContain('project.retried');

    // The retry enqueued a provision job, which the worker runs.
    await eventually(async () => ((await load(p.id)).status === 'ACTIVE' ? true : undefined));
    await post(`/orgs/${orgId}/projects/${p.id}/retry`).expect(409);
  });

  it('re-runs safely after a crash mid-provisioning (same instance, no duplicates)', async () => {
    const p = await project();
    // Crash after the instance row was written and the agent was called, before ACTIVE.
    agent.failures.status = 1;
    await expect(provisioning.provision(p.id, FIRST)).rejects.toThrow();
    const first = (await load(p.id)).instance!;
    expect((await load(p.id)).status).toBe('PROVISIONING');

    await provisioning.provision(p.id, { attemptsMade: 1, maxAttempts: 3 });
    const done = await load(p.id);
    expect(done.status).toBe('ACTIVE');
    expect(done.instance!.id).toBe(first.id);
    expect(done.instance!.passwordCiphertext).toBe(first.passwordCiphertext);
    expect(await prisma.projectInstance.count({ where: { projectId: p.id } })).toBe(1);
  });

  it('ignores a provision job for a project that moved on', async () => {
    const p = await project('STARTER', ProjectStatus.DELETING);
    await provisioning.provision(p.id, FIRST);
    expect((await load(p.id)).status).toBe('DELETING');
    expect(agent.calls.filter((c) => c.op === 'ensure' && c.id === p.id)).toHaveLength(0);
  });

  it('pauses and resumes through the API; illegal requests get 409', async () => {
    const p = await project();
    await provisioning.provision(p.id, FIRST);
    await post(`/orgs/${orgId}/projects/${p.id}/resume`).expect(409);
    const statusIs = (status: string) => async () =>
      (await load(p.id)).status === status ? true : undefined;

    // 202: accepted; the worker stops the database, then the project becomes PAUSED.
    await post(`/orgs/${orgId}/projects/${p.id}/pause`).expect(202);
    await eventually(statusIs('PAUSED'));
    await post(`/orgs/${orgId}/projects/${p.id}/pause`).expect(409);

    await post(`/orgs/${orgId}/projects/${p.id}/resume`).expect(202);
    await eventually(statusIs('ACTIVE'));
    expect(await auditActions(p.id)).toEqual(
      expect.arrayContaining(['project.paused', 'project.resumed']),
    );
    const paused = await prisma.auditLog.findFirstOrThrow({
      where: { targetId: p.id, action: 'project.paused' },
    });
    expect(paused.actorUserId).toBe(owner.id);
  });

  it('a pause job is a no-op unless the project is ACTIVE', async () => {
    const p = await project('STARTER', ProjectStatus.FAILED);
    await provisioning.pause(p.id, ACTOR, FIRST);
    expect((await load(p.id)).status).toBe('FAILED');
  });

  it('never returns connection details or secrets from the API', async () => {
    const p = await project('DEDICATED');
    await provisioning.provision(p.id, FIRST);
    const res = await get(`/orgs/${orgId}/projects/${p.id}`).expect(200);
    expect(res.body.resources).toEqual({
      kind: 'DEDICATED_CONTAINER',
      cpuLimit: 1,
      memoryLimitMb: 1024,
      maxConnections: 50,
    });
    const body = JSON.stringify(res.body);
    const instance = (await load(p.id)).instance!;
    for (const secret of [
      instance.passwordCiphertext,
      instance.roleName,
      instance.databaseName,
      String(instance.port),
      'host',
      'password',
    ]) {
      expect(body).not.toContain(secret);
    }
  });

  it('keeps DELETING while the agent fails, records it, and finishes on retry', async () => {
    const p = await project();
    await provisioning.provision(p.id, FIRST);
    await prisma.project.update({ where: { id: p.id }, data: { status: 'DELETING' } });

    agent.failures.delete = 1;
    await expect(provisioning.deprovision(p.id, FIRST)).rejects.toThrow();
    const stuck = await load(p.id);
    expect(stuck.status).toBe('DELETING');
    expect(stuck.statusMessage).toMatch(/Deletion failed .*retrying/);
    expect(await auditActions(p.id)).toContain('project.delete_failed');

    await provisioning.deprovision(p.id, { attemptsMade: 1, maxAttempts: 3 });
    const gone = await load(p.id);
    expect(gone.status).toBe('DELETED');
    expect(gone.deletedAt).toBeInstanceOf(Date);
    expect(gone.instance).toBeNull();
  });

  it('reconciler records drift without deleting anything, and clears it', async () => {
    const p = await project();
    await provisioning.provision(p.id, FIRST);
    const instanceId = (await load(p.id)).instance!.id;
    agent.instances.get(instanceId)!.status = 'STOPPED';

    await provisioning.reconcile();
    const drifted = await load(p.id);
    expect(drifted.status).toBe('ACTIVE');
    expect(drifted.statusMessage).toBe(`${DRIFT_PREFIX} expected RUNNING, agent reports STOPPED`);
    expect(drifted.instance).not.toBeNull();
    expect(agent.calls.filter((c) => c.op === 'delete' && c.id === instanceId)).toHaveLength(0);

    agent.instances.get(instanceId)!.status = 'RUNNING';
    await provisioning.reconcile();
    expect((await load(p.id)).statusMessage).toBeNull();

    const node = await prisma.node.findUniqueOrThrow({ where: { name: 'local-1' } });
    expect(node.status).toBe('ONLINE');
    expect(node.lastHeartbeatAt).toBeInstanceOf(Date);
  });

  it('flags an ACTIVE project whose instance the agent reports MISSING, and deletes nothing', async () => {
    const p = await project();
    await provisioning.provision(p.id, FIRST);
    const instanceId = (await load(p.id)).instance!.id;
    agent.instances.delete(instanceId);

    await provisioning.reconcile();
    const flagged = await load(p.id);
    expect(flagged.status).toBe('ACTIVE');
    expect(flagged.statusMessage).toBe(MISSING_DRIFT);
    expect(flagged.instance).not.toBeNull();
    expect(agent.calls.filter((c) => c.op === 'delete' && c.id === instanceId)).toHaveLength(0);
    expect(await auditActions(p.id)).toContain('project.instance_missing');

    // Running again does not repeat the audit entry.
    await provisioning.reconcile();
    const entries = (await auditActions(p.id)).filter((a) => a === 'project.instance_missing');
    expect(entries).toHaveLength(1);
  });

  it('flags a stored password that no longer authenticates', async () => {
    const p = await project();
    await provisioning.provision(p.id, FIRST);
    const authFailure = {
      status: 'error' as const,
      statements: [],
      notices: [],
      truncated: false,
      durationMs: 1,
      error: {
        message: 'password authentication failed',
        code: '28P01',
        detail: null,
        hint: null,
        position: null,
        statementIndex: 0,
      },
    };
    const original = agent.queryResponder;
    agent.queryResponder = () => authFailure;
    try {
      await provisioning.reconcile();
      const flagged = await load(p.id);
      expect(flagged.statusMessage).toBe(PASSWORD_DRIFT);
      expect(await auditActions(p.id)).toContain('project.password_mismatch');
      expect(JSON.stringify(agent.queryCalls.at(-1)?.request.sql)).toBe('"SELECT 1"');
    } finally {
      agent.queryResponder = original;
    }
    // Once the password works again the note clears.
    await provisioning.reconcile();
    expect((await load(p.id)).statusMessage).toBeNull();
  });
});
