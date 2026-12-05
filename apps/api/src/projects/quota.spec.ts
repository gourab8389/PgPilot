import { ConfigService } from '@nestjs/config';
import { projectQuota, quotaLevel, QUOTA, roleHasPermission } from '@pg-pilot/types';
import { QuotaService } from './quota.service';
import { PrismaService } from '../prisma/prisma.service';
import { AgentClient } from '../agent/agent-client';
import { AuditService } from '../audit/audit.service';
import { MailService } from '../mail/mail.service';
import type { Env } from '../config/env.schema';
describe('project quotas', () => {
  it('uses separate base plus extra limits', () => {
    expect(projectQuota('STARTER', 1)).toMatchObject({
      databaseLimitBytes: 3 * QUOTA.gib,
      fileLimitBytes: 3 * QUOTA.gib,
    });
    expect(projectQuota('DEDICATED', 2)).toMatchObject({
      databaseLimitBytes: 4 * QUOTA.gib,
      fileLimitBytes: 22 * QUOTA.gib,
    });
  });
  it('warns at 80 and 90, and guards only after the configured grace', () => {
    expect([79, 80, 89, 90, 100, 101, 102].map((n) => quotaLevel(n, 100, 2))).toEqual([
      0, 80, 80, 90, 90, 90, 100,
    ]);
  });
  it('defaults to no intentional over-limit grace', () => {
    expect(QUOTA.gracePercent).toBe(0);
    expect(quotaLevel(100, 100)).toBe(100);
  });
  it('restricts quota management to owners and admins', () => {
    expect(
      ['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER'].map((r) =>
        roleHasPermission(r as 'OWNER', 'project.quota.manage'),
      ),
    ).toEqual([true, true, false, false]);
  });
  function setup() {
    let bytes = 0;
    const project = {
      id: 'p',
      organizationId: 'o',
      tier: 'STARTER',
      status: 'ACTIVE',
      statusMessage: null,
      extraQuotaGb: 0,
      quotaWarning: 0,
      quotaReadOnly: false,
      databaseBytes: 0n,
      quotaMeasuredAt: null,
      instance: { id: 'i', node: { agentUrl: 'http://agent' } },
    };
    const db = {
      projectUsageSample: {
        createMany: jest.fn(async () => ({ count: 1 })),
        deleteMany: jest.fn(async () => ({ count: 0 })),
      },
      project: {
        findUniqueOrThrow: jest.fn(async () => ({ ...project })),
        findFirst: jest.fn(async () => ({ ...project })),
        updateMany: jest.fn(async ({ data }) => {
          Object.assign(project, data);
          return { count: 1 };
        }),
        update: jest.fn(async ({ data }) => Object.assign(project, data)),
      },
      membership: {
        findMany: jest.fn(async () => [
          { user: { email: 'owner@example.com' } },
          { user: { email: 'admin@example.com' } },
        ]),
      },
      $queryRaw: jest.fn(),
      $transaction: jest.fn(),
    };
    db.$transaction.mockImplementation(async (work) => work(db));
    const agent = {
        call: jest.fn(async (_url, _method, path) =>
          path.endsWith('/usage') ? { databaseBytes: bytes } : { readOnly: project.quotaReadOnly },
        ),
      },
      audit = { record: jest.fn() },
      mail = { send: jest.fn(async () => undefined) },
      config = { get: (key: string) => (key === 'MAX_EXTRA_QUOTA_GB' ? 10 : 2) };
    const service = new QuotaService(
      db as unknown as PrismaService,
      agent as unknown as AgentClient,
      audit as unknown as AuditService,
      mail as unknown as MailService,
      config as ConfigService<Env, true>,
    );
    return {
      service,
      project,
      agent,
      audit,
      mail,
      set: (n: number) => {
        bytes = n;
      },
    };
  }
  it('deduplicates warnings across repeated polls and threshold oscillation', async () => {
    const s = setup(),
      limit = 2 * QUOTA.gib;
    s.set(Math.ceil(limit * 0.8));
    await s.service.measure('p');
    await s.service.measure('p');
    expect(s.mail.send).toHaveBeenCalledTimes(2);
    s.set(Math.ceil(limit * 0.9));
    await s.service.measure('p');
    s.set(Math.ceil(limit * 0.85));
    await s.service.measure('p');
    s.set(Math.ceil(limit * 0.92));
    await s.service.measure('p');
    expect(s.mail.send).toHaveBeenCalledTimes(4);
    expect(s.audit.record).toHaveBeenCalledTimes(2);
  });
  it('enforces read-only at the limit plus grace and lifts it after raising quota', async () => {
    const s = setup();
    s.set(Math.ceil(2 * QUOTA.gib * 1.02));
    await s.service.measure('p');
    expect(s.project.quotaReadOnly).toBe(true);
    expect(s.agent.call).toHaveBeenCalledWith(
      'http://agent',
      'POST',
      '/v1/instances/i/quota/enforce',
      { readOnly: true },
    );
    await s.service.update('o', 'p', 1, 'u', { ip: null, userAgent: null });
    expect(s.project.quotaReadOnly).toBe(false);
    expect(s.agent.call).toHaveBeenCalledWith(
      'http://agent',
      'POST',
      '/v1/instances/i/quota/enforce',
      { readOnly: false },
    );
  });
  it('shares concurrent measurements for the same project', async () => {
    const s = setup();
    await Promise.all(Array.from({ length: 20 }, () => s.service.measure('p')));
    expect(s.agent.call).toHaveBeenCalledTimes(1);
  });
  it('rejects extra quota above the cap and fractional values', async () => {
    const s = setup();
    await expect(
      s.service.update('o', 'p', 11, 'u', { ip: null, userAgent: null }),
    ).rejects.toThrow('cap');
    await expect(
      s.service.update('o', 'p', 0.5, 'u', { ip: null, userAgent: null }),
    ).rejects.toThrow('cap');
  });
});
