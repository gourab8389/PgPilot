import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import {
  ARCHIVE,
  projectQuota,
  type TransferSelection,
  type TransferReport,
  type TransferDryRun,
  type AuditAction,
  type TransferOptions,
} from '@pg-pilot/types';
import { Prisma, DataTransferStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TransfersService } from '../transfers/transfers.service';
import { CreateTransferDto } from '../transfers/dto/transfer.dto';
import { ProjectsService } from '../projects/projects.service';
import { CreateProjectDto, DeleteProjectDto } from '../projects/dto/project.dto';
import { QuotaService } from '../projects/quota.service';
import { findProject } from '../projects/project-lookup';
import { AuditService } from '../audit/audit.service';
import { MailService } from '../mail/mail.service';
import { AgentClient } from '../agent/agent-client';
import { REDIS } from '../redis/redis.module';
import type { Env } from '../config/env.schema';
import type { RequestContext } from '../auth/auth.types';
import type { OrgContext } from '../orgs/rbac/org-context';
import { ArchiveRuleDto } from './dto';
import { nextArchiveSlot, archiveRunId, ageSelections } from './schedule';
const active: DataTransferStatus[] = [
  'PENDING',
  'PREPARING',
  'COPYING',
  'VERIFYING',
  'DELETING_SOURCE',
];
const system: RequestContext = { ip: null, userAgent: null };
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const include = {
  targetProject: { select: { id: true, name: true, slug: true, ref: true, status: true } },
  runs: {
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { id: true, status: true, finishedAt: true, createdAt: true },
  },
} as const;
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, x]) => [k, canonical(x)]),
    );
  return v;
}
type Options = TransferOptions & {
  autoRaiseTarget?: boolean;
  maxExtraQuotaGb?: number;
  cloneSchema?: boolean;
};
@Injectable()
export class ArchiveService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private busy = false;
  constructor(
    private readonly db: PrismaService,
    private readonly transfers: TransfersService,
    private readonly projects: ProjectsService,
    private readonly quotas: QuotaService,
    private readonly agent: AgentClient,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly config: ConfigService<Env, true>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}
  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(
      () => void this.tick().catch(() => undefined),
      this.config.get('ARCHIVE_POLL_MS', { infer: true }),
    );
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  private async project(org: string, ref: string) {
    const p = await this.db.project.findFirst({
      where: findProject(org, ref),
      include: { instance: { include: { node: true } } },
    });
    if (!p) throw new NotFoundException('Project not found');
    return p;
  }
  private async rule(org: string, ref: string, id: string) {
    const p = await this.project(org, ref);
    const r = await this.db.archiveRule.findFirst({ where: { id, projectId: p.id }, include });
    if (!r) throw new NotFoundException('Archive rule not found');
    return { p, r };
  }
  private view(r: Prisma.ArchiveRuleGetPayload<{ include: typeof include }>) {
    const { runs, ...rule } = r;
    return { ...rule, lastRun: runs[0] ?? null };
  }
  private validate(d: ArchiveRuleDto) {
    if (d.newerThanDays !== undefined && d.newerThanDays <= d.olderThanDays)
      throw new BadRequestException('Newer-than days must exceed older-than days');
    if (d.schedulePreset === 'WEEKLY' && d.dayOfWeek === undefined)
      throw new BadRequestException('Choose a UTC weekday');
    if (d.schedulePreset === 'MONTHLY' && d.dayOfMonth === undefined)
      throw new BadRequestException('Choose a day from 1 to 28');
    if (d.options.maxExtraQuotaGb > this.quotas.maxExtraQuotaGb)
      throw new BadRequestException('Automatic quota ceiling exceeds MAX_EXTRA_QUOTA_GB');
    if (!d.selections.some((s) => s.mode !== 'SKIP' && s.mode !== 'FOLLOW'))
      throw new BadRequestException('Select at least one date-filtered table');
    if (
      d.selections.some(
        (s) => s.from || s.to || (s.mode !== 'SKIP' && s.mode !== 'FOLLOW' && !s.dateColumn),
      )
    )
      throw new BadRequestException(
        'Choose a date column for each selected table and use the rule age boundaries',
      );
    if (!d.target || Boolean(d.target.projectId) === Boolean(d.target.newProject))
      throw new BadRequestException('Choose exactly one archive target');
  }
  private fingerprint(d: ArchiveRuleDto) {
    const { previewToken, confirmName, backupAcknowledged, ...values } = d;
    void previewToken;
    void confirmName;
    void backupAcknowledged;
    return createHash('sha256')
      .update(JSON.stringify(canonical(values)))
      .digest('hex');
  }
  async preview(
    org: OrgContext,
    ref: string,
    d: ArchiveRuleDto,
    user: string,
    ctx: RequestContext,
  ) {
    this.validate(d);
    const p = await this.project(org.id, ref);
    const cutoff = new Date();
    const request = Object.assign(new CreateTransferDto(), {
      mode: d.mode,
      target: d.target,
      tables: ageSelections(d.selections, d.olderThanDays, d.newerThanDays, cutoff),
      options: {
        conflict: d.options.conflict,
        foreignKeys: d.options.foreignKeys,
        batchRows: d.options.batchRows,
        bytesPerSecond: d.options.bytesPerSecond,
      },
    });
    const result = await this.transfers.dryRun(org, ref, request, user, ctx);
    const rows = result.tables.reduce((n, t) => n + t.rowsPlanned, 0);
    if (rows > d.maxRowsPerRun)
      throw new ConflictException('FK-expanded selection exceeds max rows per run');
    if (!result.quotaFits && !d.options.autoRaiseTarget)
      throw new ConflictException(
        'Target needs more quota; increase it or explicitly allow bounded automatic increases',
      );
    if (!result.quotaFits && d.options.autoRaiseTarget) {
      const tier =
        d.target.newProject?.tier ?? (await this.project(org.id, d.target.projectId!)).tier;
      if (
        result.targetBytes + result.estimatedBytes >
        projectQuota(tier, d.options.maxExtraQuotaGb).databaseLimitBytes
      )
        throw new ConflictException(
          'Preview exceeds the explicitly approved target extra-quota ceiling',
        );
    }
    const previewToken = randomUUID();
    await this.redis.set(
      `archive:preview:${previewToken}`,
      JSON.stringify({ org: org.id, project: p.id, user, hash: this.fingerprint(d) }),
      'EX',
      ARCHIVE.previewSeconds,
    );
    return { ...result, rows, cutoff: cutoff.toISOString(), previewToken };
  }
  private async receipt(org: string, project: string, user: string, d: ArchiveRuleDto) {
    if (!d.previewToken) throw new BadRequestException('Run a dry-run preview before saving');
    const saved = await this.redis.get(`archive:preview:${d.previewToken}`);
    let r: { org: string; project: string; user: string; hash: string } | null = null;
    try {
      r = saved ? JSON.parse(saved) : null;
    } catch {
      // Invalid/expired receipts are rejected by the binding checks below.
    }
    if (
      !r ||
      r.org !== org ||
      r.project !== project ||
      r.user !== user ||
      r.hash !== this.fingerprint(d)
    )
      throw new BadRequestException('Preview expired or configuration changed; run preview again');
  }
  private data(d: ArchiveRuleDto, target: string, cloneSchema: boolean, now: Date) {
    return {
      name: d.name,
      selections: json(d.selections),
      olderThanDays: d.olderThanDays,
      newerThanDays: d.newerThanDays ?? null,
      schedulePreset: d.schedulePreset,
      hourUtc: d.hourUtc,
      dayOfWeek: d.dayOfWeek ?? null,
      dayOfMonth: d.dayOfMonth ?? null,
      mode: d.mode,
      targetProjectId: target,
      options: json({ ...d.options, cloneSchema }),
      maxRowsPerRun: d.maxRowsPerRun,
      enabled: d.enabled,
      nextRunAt: nextArchiveSlot(d, now),
      moveAuthorizedAt: d.mode === 'MOVE' ? now : null,
    };
  }
  async create(org: OrgContext, ref: string, d: ArchiveRuleDto, user: string, ctx: RequestContext) {
    this.validate(d);
    const p = await this.project(org.id, ref);
    await this.receipt(org.id, p.id, user, d);
    if (d.mode === 'MOVE' && (d.confirmName !== p.name || d.backupAcknowledged !== true))
      throw new BadRequestException(
        'Type the exact source project name and acknowledge automatic backup for MOVE',
      );
    if (
      (await this.db.archiveRule.count({ where: { projectId: p.id } })) >=
      this.config.get('ARCHIVE_MAX_RULES_PER_PROJECT', { infer: true })
    )
      throw new ConflictException('Archive rule limit reached');
    let target = d.target.projectId ? await this.project(org.id, d.target.projectId) : null;
    if (
      target &&
      (target.id === p.id || !target.instance || target.instance.nodeId !== p.instance?.nodeId)
    )
      throw new ConflictException('Choose a different active target on the same node');
    // Consume one preview once. Its actor/config binding prevents double creation through retries.
    if (!(await this.redis.getdel(`archive:preview:${d.previewToken}`)))
      throw new ConflictException('Preview was already used');
    if (!target) {
      const n = d.target.newProject!;
      const created = await this.projects.create(
        org,
        user,
        Object.assign(new CreateProjectDto(), {
          name: n.name,
          tier: n.tier,
          environment: n.environment,
          postgresVersion: p.postgresVersion,
        }),
        ctx,
      );
      if (n.extraQuotaGb) await this.quotas.update(org.id, created.id, n.extraQuotaGb, user, ctx);
      target = await this.project(org.id, created.id);
    }
    const targetId = target.id;
    let r: Prisma.ArchiveRuleGetPayload<{ include: typeof include }>;
    try {
      r = await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM projects WHERE id=${p.id}::uuid FOR UPDATE`;
        if (
          (await tx.archiveRule.count({ where: { projectId: p.id } })) >=
          this.config.get('ARCHIVE_MAX_RULES_PER_PROJECT', { infer: true })
        )
          throw new ConflictException('Archive rule limit reached');
        const row = await tx.archiveRule.create({
          data: {
            projectId: p.id,
            createdById: user,
            ...this.data(d, targetId, !d.target.projectId, new Date()),
          },
          include,
        });
        await this.record(tx, 'archive.rule_created', org.id, user, row.id, ctx);
        return row;
      });
    } catch (error) {
      // A concurrent last-slot claim must not leave an unused newly provisioned project.
      if (
        !d.target.projectId &&
        !(await this.db.archiveRule.count({ where: { targetProjectId: targetId } }))
      )
        await this.projects.remove(
          org,
          user,
          targetId,
          Object.assign(new DeleteProjectDto(), {
            confirmName: target.name,
            keepFinalBackup: false,
          }),
          ctx,
        );
      throw error;
    }
    return this.view(r);
  }
  async list(org: string, ref: string) {
    const p = await this.project(org, ref);
    return (
      await this.db.archiveRule.findMany({
        where: { projectId: p.id },
        include,
        orderBy: { createdAt: 'desc' },
      })
    ).map((r) => this.view(r));
  }
  async get(org: string, ref: string, id: string) {
    return this.view((await this.rule(org, ref, id)).r);
  }
  async update(
    org: OrgContext,
    ref: string,
    id: string,
    d: ArchiveRuleDto,
    user: string,
    ctx: RequestContext,
  ) {
    this.validate(d);
    const { p, r } = await this.rule(org.id, ref, id);
    await this.receipt(org.id, p.id, user, d);
    if (!d.target.projectId)
      throw new BadRequestException('Edits must select an existing archive project');
    const target = await this.project(org.id, d.target.projectId);
    if (target.id === p.id || target.instance?.nodeId !== p.instance?.nodeId)
      throw new ConflictException('Target must be a different project on the same node');
    if (d.mode === 'MOVE' && (d.confirmName !== p.name || d.backupAcknowledged !== true))
      throw new BadRequestException('Type the exact source name and acknowledge backup for MOVE');
    if (!(await this.redis.getdel(`archive:preview:${d.previewToken}`)))
      throw new ConflictException('Preview was already used');
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM archive_rules WHERE id=${id}::uuid FOR UPDATE`;
      const row = await tx.archiveRule.update({
        where: { id: r.id },
        data: {
          ...this.data(
            d,
            target.id,
            target.id === r.targetProjectId &&
              Boolean((r.options as unknown as Options).cloneSchema),
            new Date(),
          ),
          createdById: user,
          consecutiveFailures: 0,
        },
        include,
      });
      await this.record(tx, 'archive.rule_updated', org.id, user, id, ctx);
      return this.view(row);
    });
  }
  async remove(org: string, ref: string, id: string, user: string, ctx: RequestContext) {
    await this.rule(org, ref, id);
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM archive_rules WHERE id=${id}::uuid FOR UPDATE`;
      await tx.dataTransfer.updateMany({
        where: { ruleId: id, status: { in: active } },
        data: { cancelRequested: true },
      });
      await tx.archiveRule.delete({ where: { id } });
      await this.record(tx, 'archive.rule_deleted', org, user, id, ctx);
    });
  }
  async pause(
    org: string,
    ref: string,
    id: string,
    enabled: boolean,
    user: string,
    ctx: RequestContext,
  ) {
    await this.rule(org, ref, id);
    const r = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM archive_rules WHERE id=${id}::uuid FOR UPDATE`;
      const current = await tx.archiveRule.findUniqueOrThrow({ where: { id } });
      const row = await tx.archiveRule.update({
        where: { id },
        data: {
          enabled,
          ...(enabled
            ? { consecutiveFailures: 0, nextRunAt: nextArchiveSlot(current, new Date()) }
            : {}),
        },
        include,
      });
      if (current.enabled !== enabled)
        await this.record(
          tx,
          enabled ? 'archive.rule_resumed' : 'archive.rule_paused',
          org,
          user,
          id,
          ctx,
        );
      return row;
    });
    return this.view(r);
  }
  async dryRun(org: OrgContext, ref: string, id: string, user: string, ctx: RequestContext) {
    const { p, r } = await this.rule(org.id, ref, id);
    const target = await this.project(org.id, r.targetProjectId);
    if (!p.instance || !target.instance || target.status !== 'ACTIVE')
      throw new ConflictException('Source and archive target must be active');
    const options = r.options as unknown as Options;
    const cutoff = new Date();
    const result = await this.agent.call<TransferDryRun>(
      p.instance.node.agentUrl,
      'POST',
      `/v1/instances/${p.instance.id}/transfer/dry-run`,
      {
        sourceInstanceId: p.instance.id,
        targetInstanceId: target.instance.id,
        mode: r.mode,
        tables: ageSelections(
          r.selections as unknown as TransferSelection[],
          r.olderThanDays,
          r.newerThanDays,
          cutoff,
        ),
        options: {
          conflict: options.conflict,
          foreignKeys: options.foreignKeys,
          batchRows: options.batchRows,
          bytesPerSecond: options.bytesPerSecond,
        },
        targetLimitBytes: projectQuota(target.tier, target.extraQuotaGb).databaseLimitBytes,
        cloneSchema: Boolean(options.cloneSchema),
        maxRows: r.maxRowsPerRun,
      },
      120000,
    );
    void user;
    void ctx;
    return { ...result, cutoff: cutoff.toISOString() };
  }
  async runs(org: string, ref: string, id: string) {
    await this.rule(org, ref, id);
    return this.db.dataTransfer.findMany({
      where: { ruleId: id },
      select: {
        id: true,
        trigger: true,
        mode: true,
        status: true,
        slotAt: true,
        createdAt: true,
        startedAt: true,
        finishedAt: true,
        errorMessage: true,
        sourceBackupId: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }
  async runNow(org: string, ref: string, id: string, actor?: string) {
    await this.rule(org, ref, id);
    const result = await this.enqueue(id, new Date(), true, actor);
    if (!result)
      throw new ConflictException(
        'Rule is paused, provisioning, busy, or this node is at its scheduled-run limit',
      );
    void this.transfers.tick().catch(() => undefined);
    return { id: result };
  }
  async enqueue(id: string, now: Date, manual = false, actor?: string): Promise<string | null> {
    return this.db.$transaction(async (tx) => {
      // The advisory lock covers node-capacity checks and serializes claims across API replicas.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(1936748408)::text`;
      await tx.$queryRaw`SELECT id FROM archive_rules WHERE id=${id}::uuid FOR UPDATE`;
      const r = await tx.archiveRule.findUnique({
        where: { id },
        include: {
          project: { include: { instance: true } },
          targetProject: { include: { instance: true } },
          createdBy: true,
        },
      });
      if (!r || !r.enabled || (!manual && r.nextRunAt > now)) return null;
      const source = r.project,
        target = r.targetProject;
      const fail = async (reason: string, pause = false) => {
        if (await tx.dataTransfer.count({ where: { ruleId: id, status: { in: active } } }))
          return null;
        const slot = manual ? now : r.nextRunAt,
          job = archiveRunId(id, slot);
        if (await tx.dataTransfer.findUnique({ where: { id: job } })) return job;
        const report: TransferReport = {
          id: job,
          mode: r.mode,
          status: 'FAILED',
          tables: [],
          warnings: [],
          startedAt: now.toISOString(),
          finishedAt: now.toISOString(),
          errorMessage: reason,
          awaitingConfirmation: false,
          bytes: 0,
          elapsedMs: 0,
        };
        await tx.dataTransfer.create({
          data: {
            id: job,
            sourceProjectId: source.id,
            targetProjectId: target.id,
            createdById: r.createdById,
            mode: r.mode,
            trigger: 'SCHEDULED',
            ruleId: id,
            slotAt: slot,
            createdAt: now,
            finishedAt: now,
            status: 'FAILED',
            errorMessage: reason,
            report: json({ ...report, ...(pause ? { archiveAutoPaused: true } : {}) }),
          },
        });
        await tx.archiveRule.update({
          where: { id },
          data: {
            lastRunAt: now,
            nextRunAt: nextArchiveSlot(r, now),
            ...(pause ? { enabled: false } : {}),
          },
        });
        await this.record(
          tx,
          'archive.run_started',
          source.organizationId,
          actor ?? r.createdById,
          job,
          system,
        );
        if (pause)
          await this.record(
            tx,
            'archive.rule_paused',
            source.organizationId,
            r.createdById,
            id,
            system,
          );
        return job;
      };
      if (
        source.deletedAt ||
        target.deletedAt ||
        ['FAILED', 'DELETED', 'DELETING'].includes(source.status) ||
        ['FAILED', 'DELETED', 'DELETING'].includes(target.status)
      )
        return fail('Source or archive target is unavailable');
      if (source.status !== 'ACTIVE' || target.status !== 'ACTIVE') return null;
      if (!source.instance || !target.instance || source.instance.nodeId !== target.instance.nodeId)
        return fail('Source and archive target must be active on the same node');
      const member = await tx.membership.findFirst({
        where: {
          organizationId: source.organizationId,
          userId: r.createdById,
          role: { in: ['OWNER', 'ADMIN'] },
        },
      });
      if (!member || !r.createdBy.emailVerifiedAt || r.createdBy.status !== 'ACTIVE')
        return fail(
          'Rule creator no longer has verified owner/admin permission; edit and re-authorize the rule',
          true,
        );
      await tx.$queryRaw`SELECT id FROM projects WHERE id=${source.id}::uuid OR id=${target.id}::uuid ORDER BY id FOR UPDATE`;
      if (
        await tx.dataTransfer.count({
          where: {
            status: { in: active },
            OR: [
              { sourceProjectId: { in: [source.id, target.id] } },
              { targetProjectId: { in: [source.id, target.id] } },
            ],
          },
        })
      )
        return null;
      if (
        (await tx.dataTransfer.count({
          where: {
            trigger: 'SCHEDULED',
            status: { in: active },
            sourceProject: { instance: { nodeId: source.instance.nodeId } },
          },
        })) >= this.config.get('ARCHIVE_MAX_CONCURRENT_PER_NODE', { infer: true })
      )
        return null;
      const slot = manual ? now : r.nextRunAt,
        job = archiveRunId(id, slot);
      if (await tx.dataTransfer.findUnique({ where: { id: job } })) return job;
      const o = r.options as unknown as Options;
      await tx.dataTransfer.create({
        data: {
          id: job,
          sourceProjectId: source.id,
          targetProjectId: target.id,
          createdById: r.createdById,
          mode: r.mode,
          trigger: 'SCHEDULED',
          ruleId: id,
          slotAt: slot,
          createdAt: now,
          options: json({
            tables: ageSelections(
              r.selections as unknown as TransferSelection[],
              r.olderThanDays,
              r.newerThanDays,
              now,
            ),
            options: {
              conflict: o.conflict,
              foreignKeys: o.foreignKeys,
              batchRows: o.batchRows,
              bytesPerSecond: o.bytesPerSecond,
            },
            cloneSchema: Boolean(o.cloneSchema),
            archive: {
              ruleId: id,
              cutoff: now.toISOString(),
              authorizedAt: r.moveAuthorizedAt?.toISOString() ?? null,
              maxRows: r.maxRowsPerRun,
              maxDurationMs: this.config.get('ARCHIVE_RUN_TIMEOUT_MS', { infer: true }),
              autoRaiseTarget: o.autoRaiseTarget === true,
              maxExtraQuotaGb: o.maxExtraQuotaGb ?? 0,
            },
          }),
        },
      });
      await tx.archiveRule.update({
        where: { id },
        data: { lastRunAt: now, nextRunAt: nextArchiveSlot(r, now) },
      });
      await this.record(
        tx,
        'archive.run_started',
        source.organizationId,
        actor ?? r.createdById,
        job,
        system,
      );
      return job;
    });
  }
  async tick(now = new Date()) {
    if (this.busy) return;
    this.busy = true;
    try {
      const due = await this.db.archiveRule.findMany({
        where: { enabled: true, nextRunAt: { lte: now } },
        orderBy: { nextRunAt: 'asc' },
        select: { id: true },
        take: 100,
      });
      for (const r of due) await this.enqueue(r.id, now).catch(() => undefined);
      const expired = await this.db.dataTransfer.findMany({
        where: {
          trigger: 'SCHEDULED',
          status: { in: active },
          createdAt: {
            lt: new Date(
              now.getTime() - this.config.get('ARCHIVE_RUN_TIMEOUT_MS', { infer: true }),
            ),
          },
        },
        select: { id: true },
      });
      for (const r of expired)
        await this.db.dataTransfer.updateMany({
          where: { id: r.id, status: { in: active } },
          data: { cancelRequested: true },
        });
      await this.settle();
      await this.notify();
    } finally {
      this.busy = false;
    }
  }
  private async settle() {
    const jobs = await this.db.dataTransfer.findMany({
      where: {
        trigger: 'SCHEDULED',
        status: { in: ['COMPLETED', 'FAILED', 'CANCELLED'] },
        archiveHandledAt: null,
      },
      select: { id: true },
      take: 100,
    });
    for (const job of jobs)
      await this.db.$transaction(async (tx) => {
        const pending = await tx.dataTransfer.findUnique({
          where: { id: job.id },
          select: { ruleId: true },
        });
        // Match rule deletion/claim lock order: rule first, then its run.
        if (pending?.ruleId)
          await tx.$queryRaw`SELECT id FROM archive_rules WHERE id=${pending.ruleId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM data_transfers WHERE id=${job.id}::uuid FOR UPDATE`;
        const r = await tx.dataTransfer.findUniqueOrThrow({
          where: { id: job.id },
          include: { sourceProject: true },
        });
        if (r.archiveHandledAt) return;
        let paused = false;
        if (r.ruleId) {
          const rule = await tx.archiveRule.findUnique({ where: { id: r.ruleId } });
          if (rule) {
            const failures =
              r.status === 'COMPLETED'
                ? 0
                : r.status === 'FAILED'
                  ? rule.consecutiveFailures + 1
                  : rule.consecutiveFailures;
            paused =
              rule.enabled &&
              failures >= this.config.get('ARCHIVE_FAILURE_PAUSE_THRESHOLD', { infer: true });
            await tx.archiveRule.update({
              where: { id: rule.id },
              data: { consecutiveFailures: failures, ...(paused ? { enabled: false } : {}) },
            });
            if (paused)
              await this.record(
                tx,
                'archive.rule_paused',
                r.sourceProject.organizationId,
                r.createdById,
                rule.id,
                system,
              );
          }
        }
        const report = r.report as unknown as TransferReport | null;
        await tx.dataTransfer.update({
          where: { id: r.id },
          data: {
            archiveHandledAt: new Date(),
            ...(paused ? { report: json({ ...report, archiveAutoPaused: true }) } : {}),
          },
        });
        await this.record(
          tx,
          r.status === 'COMPLETED' ? 'archive.run_completed' : 'archive.run_failed',
          r.sourceProject.organizationId,
          r.createdById,
          r.id,
          system,
          {
            tables: report?.tables?.length ?? 0,
            count:
              report?.tables?.reduce(
                (n, t) => n + (r.mode === 'MOVE' ? t.rowsDeleted : t.rowsCopied),
                0,
              ) ?? 0,
          },
        );
      });
  }
  private async notify() {
    const now = new Date();
    const jobs = await this.db.dataTransfer.findMany({
      where: {
        trigger: 'SCHEDULED',
        archiveHandledAt: { not: null },
        archiveNotifiedAt: null,
        OR: [
          { archiveNotificationLeaseUntil: null },
          { archiveNotificationLeaseUntil: { lt: now } },
        ],
      },
      select: { id: true },
      take: 50,
    });
    for (const job of jobs) {
      const claim = await this.db.dataTransfer.updateMany({
        where: {
          id: job.id,
          archiveNotifiedAt: null,
          OR: [
            { archiveNotificationLeaseUntil: null },
            { archiveNotificationLeaseUntil: { lt: now } },
          ],
        },
        data: { archiveNotificationLeaseUntil: new Date(now.getTime() + 120000) },
      });
      if (!claim.count) continue;
      try {
        const r = await this.db.dataTransfer.findUniqueOrThrow({
          where: { id: job.id },
          include: { sourceProject: true },
        });
        const report = r.report as unknown as
          (TransferReport & { archiveAutoPaused?: boolean }) | null;
        const members = await this.db.membership.findMany({
          where: {
            organizationId: r.sourceProject.organizationId,
            role: { in: ['OWNER', 'ADMIN'] },
          },
          include: { user: true },
        });
        const count =
          report?.tables?.reduce(
            (n, t) => n + (r.mode === 'MOVE' ? t.rowsDeleted : t.rowsCopied),
            0,
          ) ?? 0;
        const text = `Scheduled archive ${r.status.toLowerCase()}. Rows ${r.status === 'COMPLETED' ? 'completed' : 'reported'}: ${count}. ${report?.archiveAutoPaused ? 'The rule was automatically paused after repeated failures.' : ''} Open the transfer report for details.`;
        for (const member of members)
          await this.mail.send({
            to: member.user.email,
            subject: report?.archiveAutoPaused
              ? 'PG Pilot archive failed and rule paused'
              : `PG Pilot archive ${r.status.toLowerCase()}`,
            text,
            html: `<p>${text}</p>`,
          });
        await this.db.dataTransfer.update({
          where: { id: r.id },
          data: { archiveNotifiedAt: new Date(), archiveNotificationLeaseUntil: null },
        });
      } catch {
        await this.db.dataTransfer.updateMany({
          where: { id: job.id, archiveNotifiedAt: null },
          data: { archiveNotificationLeaseUntil: new Date(Date.now() + 60000) },
        });
      }
    }
  }
  private record(
    tx: Prisma.TransactionClient,
    action: AuditAction,
    org: string,
    actor: string,
    target: string,
    ctx: RequestContext,
    metadata: Record<string, number> = {},
  ) {
    return tx.auditLog.create({
      data: {
        action,
        organizationId: org,
        actorUserId: actor,
        targetType: action.startsWith('archive.run_') ? 'data_transfer' : 'archive_rule',
        targetId: target,
        metadata,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
      },
    });
  }
}
