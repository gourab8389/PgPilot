import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  TRANSFER,
  type TransferReport,
  type AgentTransferRequest,
  type TransferDryRun,
} from '@pg-pilot/types';
import { PrismaService } from '../src/prisma/prisma.service';
import { TransfersService } from '../src/transfers/transfers.service';
import { AgentRequestError } from '../src/agent/agent-client';
import { FakeAgentClient } from './support/fake-agent-client';
import {
  cookieHeader,
  createE2eApp,
  eventually,
  jarFrom,
  ORIGIN,
  type Jar,
} from './support/e2e-app';
type User = { id: string; jar: Jar };
describe('project transfer API safety', () => {
  let app: NestExpressApplication,
    db: PrismaService,
    agent: FakeAgentClient,
    service: TransfersService,
    org: string,
    otherOrg: string,
    source: string,
    target: string,
    foreignTarget: string;
  const users: Record<string, User> = {},
    reports = new Map<string, TransferReport>();
  let quotaFits = true;
  const http = () => request(app.getHttpServer());
  const auth = (role: string, verb: 'get' | 'post' | 'delete', path: string) =>
    http()
      [verb]('/v1' + path)
      .set('Cookie', cookieHeader(users[role]!.jar))
      .set('Origin', ORIGIN);
  const base = () => `/orgs/${org}/projects/${source}/transfer`;
  const body = () => ({
    mode: 'COPY',
    target: { projectId: target },
    tables: [],
    options: {
      conflict: 'FAIL',
      foreignKeys: 'AUTO',
      batchRows: TRANSFER.batchRows,
      bytesPerSecond: TRANSFER.bytesPerSecond,
    },
  });
  const project = async (o: string) => {
    const r = await auth('OWNER', 'post', `/orgs/${o}/projects`)
      .send({
        name: 'Transfer ' + randomUUID().slice(0, 8),
        tier: 'STARTER',
        environment: 'DEVELOPMENT',
        postgresVersion: '17',
      })
      .expect(201);
    await eventually(async () => {
      const p = await db.project.findUniqueOrThrow({ where: { id: r.body.id } });
      return p.status === 'ACTIVE' ? p : undefined;
    });
    return r.body.id as string;
  };
  beforeAll(async () => {
    ({ app, agent } = await createE2eApp());
    db = app.get(PrismaService);
    service = app.get(TransfersService);
    for (const role of ['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER', 'UNVERIFIED']) {
      const r = await http()
        .post('/v1/auth/signup')
        .set('Origin', ORIGIN)
        .send({
          name: role,
          email: `transfer-${role.toLowerCase()}-${Date.now()}@example.com`,
          password: 'correct horse battery',
        })
        .expect(201);
      users[role] = { id: r.body.id, jar: jarFrom(r) };
      if (role !== 'UNVERIFIED')
        await db.user.update({ where: { id: r.body.id }, data: { emailVerifiedAt: new Date() } });
    }
    org = (
      await auth('OWNER', 'post', '/orgs')
        .send({ name: 'Transfer API ' + Date.now() })
        .expect(201)
    ).body.id;
    otherOrg = (
      await auth('OWNER', 'post', '/orgs')
        .send({ name: 'Other transfer ' + Date.now() })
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
    source = await project(org);
    target = await project(org);
    foreignTarget = await project(otherOrg);
    agent.transferResponder = async (_method, path, input) => {
      if (path.endsWith('/analyze'))
        return {
          tables: [],
          defaults: {
            batchRows: 1000,
            bytesPerSecond: TRANSFER.bytesPerSecond,
            maxDurationMs: TRANSFER.maxDurationMs,
          },
        };
      if (path.endsWith('/dry-run'))
        return {
          tables: [],
          warnings: [],
          dependencyOrder: [],
          estimatedBytes: 100,
          estimatedSeconds: 1,
          targetBytes: 100,
          targetLimitBytes: 2 * 1024 ** 3,
          quotaFits,
        } satisfies TransferDryRun;
      const id = path.split('/').at(-2)!;
      if (path.endsWith('/run')) {
        const req = input as AgentTransferRequest;
        const report: TransferReport = {
          id,
          mode: req.mode,
          status: req.mode === 'MOVE' ? 'VERIFYING' : 'COPYING',
          tables: [],
          warnings: [],
          startedAt: new Date().toISOString(),
          finishedAt: null,
          errorMessage: null,
          awaitingConfirmation: req.mode === 'MOVE',
          bytes: 100,
          elapsedMs: 1,
        };
        reports.set(id, report);
        return report;
      }
      const report = reports.get(id);
      if (!report) throw new AgentRequestError('rejected', 'Transfer not found', 404);
      if (path.endsWith('/cancel')) {
        report.status = 'CANCELLED';
        report.awaitingConfirmation = false;
        report.finishedAt = new Date().toISOString();
      }
      if (path.endsWith('/confirm')) {
        report.status = 'COMPLETED';
        report.awaitingConfirmation = false;
        report.finishedAt = new Date().toISOString();
      }
      return structuredClone(report);
    };
  }, 120000);
  afterAll(async () => {
    await db.dataTransfer.updateMany({
      where: {
        sourceProjectId: source,
        status: { in: ['PENDING', 'PREPARING', 'COPYING', 'VERIFYING', 'DELETING_SOURCE'] },
      },
      data: { status: 'CANCELLED', finishedAt: new Date() },
    });
    await app?.close();
  }, 60000);
  it.each(['OWNER', 'ADMIN', 'DEVELOPER'])('%s can read catalog and history', async (role) => {
    await auth(role, 'get', base() + '/tables').expect(200);
    await auth(role, 'get', base()).expect(200);
  });
  it.each(['DEVELOPER', 'VIEWER'])('%s cannot create or preview a transfer', async (role) => {
    await auth(role, 'post', base()).send(body()).expect(403);
    await auth(role, 'post', base() + '/dry-run')
      .send(body())
      .expect(403);
  });
  it('hides every transfer route from VIEWER and requires verified email', async () => {
    await auth('VIEWER', 'get', base()).expect(403);
    await auth('VIEWER', 'get', base() + '/tables').expect(403);
    await auth('UNVERIFIED', 'get', base()).expect(403);
  });
  it('validates structured filters, exclusivity, cap and same-org targets', async () => {
    await auth('OWNER', 'post', base() + '/dry-run')
      .send({
        ...body(),
        tables: [{ schema: 'public', table: 'demo', mode: 'RANGE', from: '2026-02-30' }],
      })
      .expect(400);
    await auth('OWNER', 'post', base() + '/dry-run')
      .send({ ...body(), sql: 'SELECT secret' })
      .expect(400);
    await auth('OWNER', 'post', base() + '/dry-run')
      .send({ ...body(), target: { projectId: foreignTarget } })
      .expect(404);
    await auth('OWNER', 'post', base() + '/dry-run')
      .send({
        ...body(),
        target: {
          projectId: target,
          newProject: { name: 'bad', tier: 'STARTER', environment: 'DEVELOPMENT' },
        },
      })
      .expect(400);
    await auth('OWNER', 'post', base() + '/dry-run')
      .send({
        ...body(),
        target: {
          newProject: {
            name: 'bad',
            tier: 'STARTER',
            environment: 'DEVELOPMENT',
            extraQuotaGb: 11,
          },
        },
      })
      .expect(400);
  });
  it('rejects insufficient target quota before creating a transfer or new project', async () => {
    quotaFits = false;
    const count = await db.project.count({ where: { organizationId: org } });
    await auth('OWNER', 'post', base())
      .send({
        ...body(),
        target: {
          newProject: { name: 'No quota target', tier: 'STARTER', environment: 'DEVELOPMENT' },
        },
      })
      .expect(409);
    expect(await db.project.count({ where: { organizationId: org } })).toBe(count);
    quotaFits = true;
  });
  it('audits dry runs without row data', async () => {
    await auth('ADMIN', 'post', base() + '/dry-run')
      .send(body())
      .expect(200);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { organizationId: org, action: 'transfer.dry_run' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit.metadata).toEqual({ tables: 0, estimatedBytes: 100 });
  });
  it('starts, reports and cancels durably while rejecting simultaneous source work', async () => {
    const r = await auth('OWNER', 'post', base()).send(body()).expect(202);
    await eventually(async () => {
      await service.tick();
      const row = await db.dataTransfer.findUniqueOrThrow({ where: { id: r.body.id } });
      return row.status === 'COPYING' ? row : undefined;
    });
    await auth('ADMIN', 'post', base()).send(body()).expect(409);
    await auth('DEVELOPER', 'get', base() + `/${r.body.id}/report?format=json`).expect(200);
    await auth('DEVELOPER', 'get', base() + `/${r.body.id}/report?format=csv`).expect(200);
    await auth('VIEWER', 'get', base() + `/${r.body.id}`).expect(403);
    await auth('DEVELOPER', 'post', base() + `/${r.body.id}/cancel`).expect(403);
    await auth('ADMIN', 'post', base() + `/${r.body.id}/cancel`).expect(202);
    await eventually(async () => {
      await service.tick();
      return (await db.dataTransfer.findUniqueOrThrow({ where: { id: r.body.id } })).status ===
        'CANCELLED'
        ? true
        : undefined;
    });
  });
  it('requires both typed confirmations and a completed linked PRE_TRANSFER backup before MOVE', async () => {
    const input = { ...body(), mode: 'MOVE', backupAcknowledged: true };
    await auth('OWNER', 'post', base()).send(input).expect(400);
    const p = await db.project.findUniqueOrThrow({ where: { id: source } });
    const r = await auth('OWNER', 'post', base())
      .send({ ...input, confirmName: p.name })
      .expect(202);
    await eventually(async () => {
      await service.tick();
      const row = await db.dataTransfer.findUniqueOrThrow({ where: { id: r.body.id } });
      return row.status === 'VERIFYING' && row.sourceBackupId ? row : undefined;
    });
    const row = await db.dataTransfer.findUniqueOrThrow({ where: { id: r.body.id } });
    const good = { confirmName: p.name, backupAcknowledged: true };
    await auth('DEVELOPER', 'post', base() + `/${row.id}/confirm-move`)
      .send(good)
      .expect(403);
    await auth('OWNER', 'post', base() + `/${row.id}/confirm-move`)
      .send({ ...good, confirmName: 'wrong' })
      .expect(400);
    await eventually(async () => {
      const b = await db.backup.findUniqueOrThrow({ where: { id: row.sourceBackupId! } });
      return b.status === 'COMPLETED' ? true : undefined;
    });
    await auth(
      'OWNER',
      'delete',
      `/orgs/${org}/projects/${source}/backups/${row.sourceBackupId}`,
    ).expect(409);
    await db.backup.update({ where: { id: row.sourceBackupId! }, data: { status: 'PENDING' } });
    await auth('OWNER', 'post', base() + `/${row.id}/confirm-move`)
      .send(good)
      .expect(409);
    expect(reports.get(row.id)?.status).toBe('VERIFYING');
    await db.backup.update({ where: { id: row.sourceBackupId! }, data: { status: 'COMPLETED' } });
    await auth('ADMIN', 'post', base() + `/${row.id}/confirm-move`)
      .send(good)
      .expect(202);
    await eventually(async () => {
      await service.tick();
      return (await db.dataTransfer.findUniqueOrThrow({ where: { id: row.id } })).status ===
        'COMPLETED'
        ? true
        : undefined;
    });
    const audits = await db.auditLog.findMany({
      where: { organizationId: org, action: { startsWith: 'transfer.' } },
    });
    expect(audits.some((a) => a.action === 'transfer.source_deleted')).toBe(true);
    for (const a of audits)
      expect(JSON.stringify(a.metadata)).not.toMatch(
        /fingerprint|password|SELECT secret|rowValues/,
      );
  });
});
