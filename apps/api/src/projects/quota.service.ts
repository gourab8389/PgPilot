import {
  BadRequestException,
  NotFoundException,
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { projectQuota, quotaLevel, type ProjectUsage } from '@pg-pilot/types';
import { PrismaService } from '../prisma/prisma.service';
import { AgentClient } from '../agent/agent-client';
import { AuditService } from '../audit/audit.service';
import { MailService } from '../mail/mail.service';
import type { Env } from '../config/env.schema';
import type { RequestContext } from '../auth/auth.types';
import { findProject } from './project-lookup';
import { setQuotaReconcile } from './quota-hook';
const system = { ip: null, userAgent: null };
@Injectable()
export class QuotaService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private fastBusy = false;
  private lastSamplePruneHour = -1;
  private measuring = new Map<string, ReturnType<QuotaService['measureOnce']>>();
  constructor(
    private readonly db: PrismaService,
    private readonly agent: AgentClient,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly config: ConfigService<Env, true>,
  ) {}
  get maxExtraQuotaGb() {
    return this.config.get('MAX_EXTRA_QUOTA_GB', { infer: true });
  }
  async onModuleInit() {
    const cap = this.config.get('MAX_EXTRA_QUOTA_GB', { infer: true });
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM quota_configuration WHERE id=1 FOR UPDATE`;
      if (await tx.project.count({ where: { extraQuotaGb: { gt: cap } } }))
        throw new Error(
          'MAX_EXTRA_QUOTA_GB is below an existing project allocation; lower those allocations first.',
        );
      await tx.quotaConfiguration.update({ where: { id: 1 }, data: { maxExtraQuotaGb: cap } });
    });
    setQuotaReconcile(() => this.reconcile());
    if (process.env.NODE_ENV !== 'test') {
      this.timer = setInterval(() => void this.nearLimit().catch(() => undefined), 10000);
      this.timer.unref();
    }
  }
  onModuleDestroy() {
    clearInterval(this.timer);
    setQuotaReconcile(null);
  }
  async reconcile() {
    const projects = await this.db.project.findMany({
      where: { status: 'ACTIVE', deletedAt: null },
      select: { id: true },
    });
    for (const p of projects) await this.measure(p.id).catch(() => undefined);
  }
  private async nearLimit() {
    if (this.fastBusy) return;
    this.fastBusy = true;
    try {
      const hour = Math.floor(Date.now() / 3600000);
      if (hour !== this.lastSamplePruneHour) {
        await this.db.projectUsageSample.deleteMany({ where: { hourAt: { lt: new Date(Date.now() - 90 * 86400000) } } });
        this.lastSamplePruneHour = hour;
      }
      const projects = await this.db.project.findMany({
        where: { status: 'ACTIVE', deletedAt: null },
        select: {
          id: true,
          tier: true,
          extraQuotaGb: true,
          databaseBytes: true,
          quotaReadOnly: true,
        },
      });
      for (const p of projects)
        if (
          p.quotaReadOnly ||
          Number(p.databaseBytes) >= projectQuota(p.tier, p.extraQuotaGb).databaseLimitBytes * 0.95
        )
          await this.measure(p.id).catch(() => undefined);
    } finally {
      this.fastBusy = false;
    }
  }
  measure(id: string) {
    const pending = this.measuring.get(id);
    if (pending) return pending;
    const task = this.measureOnce(id).finally(() => this.measuring.delete(id));
    this.measuring.set(id, task);
    return task;
  }
  private async measureOnce(id: string) {
    const p = await this.db.project.findUniqueOrThrow({
      where: { id },
      include: { instance: { include: { node: true } } },
    });
    if (p.status !== 'ACTIVE' || !p.instance) return p;
    const result = await this.agent.call<{
      databaseBytes: number;
      readOnly?: boolean;
      guarded?: boolean;
    }>(p.instance.node.agentUrl, 'POST', `/v1/instances/${p.instance.id}/quota/usage`, {});
    const sampledAt = new Date(),
      hourAt = new Date(sampledAt);
    hourAt.setUTCMinutes(0, 0, 0);
    const sample = await this.db.projectUsageSample.createMany({
      data: [{ projectId: p.id, hourAt, sampledAt, bytes: BigInt(result.databaseBytes) }],
      skipDuplicates: true,
    });
    if (sample.count)
      await this.db.projectUsageSample.deleteMany({
        where: { hourAt: { lt: new Date(sampledAt.getTime() - 90 * 86400000) } },
      });
    const limits = projectQuota(p.tier, p.extraQuotaGb),
      level = quotaLevel(
        result.databaseBytes,
        limits.databaseLimitBytes,
        this.config.get('QUOTA_GRACE_PERCENT', { infer: true }),
      );
    const readOnly = p.quotaReadOnly
      ? result.databaseBytes >= limits.databaseLimitBytes
      : level === 100;
    if (readOnly !== (result.readOnly ?? p.quotaReadOnly) || (readOnly && result.guarded === false))
      await this.agent.call(
        p.instance.node.agentUrl,
        'POST',
        `/v1/instances/${p.instance.id}/quota/enforce`,
        { readOnly },
      );
    const warning = level === 0 ? 0 : Math.max(p.quotaWarning, level),
      changed = level > p.quotaWarning;
    const ownMessage =
      p.statusMessage === null ||
      p.statusMessage.startsWith('Database storage') ||
      p.statusMessage.startsWith('Storage limit reached');
    const updated = await this.db.project.updateMany({
      where: {
        id,
        extraQuotaGb: p.extraQuotaGb,
        quotaWarning: p.quotaWarning,
        quotaReadOnly: p.quotaReadOnly,
      },
      data: {
        databaseBytes: BigInt(result.databaseBytes),
        quotaMeasuredAt: new Date(),
        quotaWarning: warning,
        quotaReadOnly: readOnly,
        ...(ownMessage
          ? {
              statusMessage: readOnly
                ? 'Storage limit reached. Inserts and updates are blocked. Increase quota, delete or truncate rows, or transfer/archive data. Use Free space to vacuum or drop a table.'
                : level >= 80
                  ? `Database storage is at ${Math.floor((result.databaseBytes / limits.databaseLimitBytes) * 100)}%. Increase storage or transfer data.`
                  : null,
            }
          : {}),
      },
    });
    if (updated.count && (changed || readOnly !== p.quotaReadOnly)) {
      await this.audit.record({
        action:
          readOnly !== p.quotaReadOnly
            ? readOnly
              ? 'project.quota_readonly'
              : 'project.quota_restored'
            : 'project.quota_warning',
        organizationId: p.organizationId,
        targetType: 'project',
        targetId: id,
        metadata: { threshold: level, readOnly },
        ctx: system,
      });
      if (changed) {
        const members = await this.db.membership.findMany({
          where: { organizationId: p.organizationId, role: { in: ['OWNER', 'ADMIN'] } },
          include: { user: true },
        });
        for (const member of members)
          await this.mail
            .send({
              to: member.user.email,
              subject: `PG Pilot storage warning (${level}%)`,
              text: `Your project database has reached the ${level}% storage threshold. Increase storage or transfer data. Inserts and updates are blocked at the limit. Delete or truncate rows, use Free space, or increase storage. Allocated bytes may not shrink after deleting.`,
              html: `<p>Your project database has reached the ${level}% storage threshold. Increase storage or transfer data. Inserts and updates are blocked at the limit. Delete or truncate rows, use Free space, or increase storage. Allocated bytes may not shrink after deleting.</p>`,
            })
            .catch(() => undefined);
      }
    }
    return this.db.project.findUniqueOrThrow({ where: { id } });
  }
  async usage(orgId: string, ref: string): Promise<ProjectUsage> {
    const found = await this.db.project.findFirst({
      where: findProject(orgId, ref),
      include: { storageUsage: true },
    });
    if (!found) throw new NotFoundException('Project not found');
    const p = await this.measure(found.id),
      limits = projectQuota(p.tier, p.extraQuotaGb),
      databaseBytes = Number(p.databaseBytes),
      fileBytes = Number(found.storageUsage?.bytesUsed ?? 0);
    return {
      ...limits,
      databaseBytes,
      fileBytes,
      databasePercent: (databaseBytes / limits.databaseLimitBytes) * 100,
      filePercent: (fileBytes / limits.fileLimitBytes) * 100,
      readOnly: p.quotaReadOnly,
      measuredAt: p.quotaMeasuredAt?.toISOString() ?? null,
      maxExtraQuotaGb: this.config.get('MAX_EXTRA_QUOTA_GB', { infer: true }),
      gracePercent: this.config.get('QUOTA_GRACE_PERCENT', { infer: true }),
    };
  }
  async freeSpace(
    orgId: string,
    ref: string,
    input: {
      schema: string;
      table: string;
      action: 'vacuum' | 'truncate' | 'drop';
      confirmName?: string;
    },
    userId: string,
    ctx: RequestContext,
  ) {
    const p = await this.db.project.findFirst({
      where: findProject(orgId, ref),
      include: { instance: { include: { node: true } } },
    });
    if (!p) throw new NotFoundException('Project not found');
    if (p.status !== 'ACTIVE' || !p.instance)
      throw new BadRequestException('Free space requires an active project');
    if (input.action !== 'vacuum' && input.confirmName !== input.table)
      throw new BadRequestException('Type the exact table name to confirm');
    const result = await this.agent.call<{ databaseBytes: number; action: string }>(
      p.instance.node.agentUrl,
      'POST',
      `/v1/instances/${p.instance.id}/quota/free-space`,
      input,
      45000,
    );
    await this.audit.record({
      action: 'project.storage_cleanup',
      organizationId: orgId,
      actorUserId: userId,
      targetType: 'project',
      targetId: p.id,
      metadata: { table: input.schema + '.' + input.table, operation: input.action, count: 1 },
      ctx,
    });
    await this.measure(p.id);
    return result;
  }
  async update(
    orgId: string,
    ref: string,
    extraQuotaGb: number,
    userId: string,
    ctx: RequestContext,
  ) {
    const p = await this.db.project.findFirst({ where: findProject(orgId, ref) });
    if (!p) throw new NotFoundException('Project not found');
    if (
      !Number.isInteger(extraQuotaGb) ||
      extraQuotaGb < 0 ||
      extraQuotaGb > this.config.get('MAX_EXTRA_QUOTA_GB', { infer: true })
    )
      throw new BadRequestException('Extra quota exceeds the configured cap');
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM quota_configuration WHERE id=1 FOR SHARE`;
      await tx.project.update({ where: { id: p.id }, data: { extraQuotaGb } });
    });
    await this.audit.record({
      action: 'project.quota_updated',
      actorUserId: userId,
      organizationId: orgId,
      targetType: 'project',
      targetId: p.id,
      metadata: { old: p.extraQuotaGb, new: extraQuotaGb },
      ctx,
    });
    return this.usage(orgId, p.id);
  }
}
