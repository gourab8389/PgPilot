import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import {
  projectQuota,
  roleHasPermission,
  TRANSFER,
  type AgentTransferRequest,
  type TransferCatalogResponse,
  type TransferDryRun,
  type TransferReport,
  type TransferTableProgress,
} from '@pg-pilot/types';
import { Prisma, DataTransferStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AgentClient, AgentRequestError } from '../agent/agent-client';
import { AuditService } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import type { OrgContext } from '../orgs/rbac/org-context';
import { findProject } from '../projects/project-lookup';
import { ProjectsService } from '../projects/projects.service';
import { QuotaService } from '../projects/quota.service';
import { CreateProjectDto } from '../projects/dto/project.dto';
import { BackupsQueue } from '../backups/backups.queue';
import { CreateTransferDto, ConfirmMoveDto } from './dto/transfer.dto';
const active: DataTransferStatus[] = [
  'PENDING',
  'PREPARING',
  'COPYING',
  'VERIFYING',
  'DELETING_SOURCE',
];
const withInstance = { instance: { include: { node: true } } } as const;
const details = {
  tables: true,
  archiveRule: { select: { id: true, projectId: true, createdById: true, moveAuthorizedAt: true } },
  sourceBackup: {
    select: { id: true, status: true, trigger: true, projectId: true, createdAt: true },
  },
  sourceProject: { include: withInstance },
  targetProject: { include: withInstance },
} as const;
type Row = Prisma.DataTransferGetPayload<{ include: typeof details }>;
type Project = Prisma.ProjectGetPayload<{ include: typeof withInstance }>;
interface Options {
  tables: CreateTransferDto['tables'];
  options: CreateTransferDto['options'];
  cloneSchema: boolean;
  archive?: {
    ruleId: string;
    cutoff: string;
    authorizedAt: string | null;
    maxRows: number;
    maxDurationMs: number;
    autoRaiseTarget: boolean;
    maxExtraQuotaGb: number;
  };
  agentRequest?: AgentTransferRequest;
  agentUrl?: string;
  deleteAuthorized?: boolean;
  deleteActorId?: string;
  cancelActorId?: string;
}
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const system: RequestContext = { ip: null, userAgent: null };
@Injectable()
export class TransfersService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private busy = false;
  constructor(
    private readonly db: PrismaService,
    private readonly agent: AgentClient,
    private readonly projects: ProjectsService,
    private readonly quotas: QuotaService,
    private readonly backups: BackupsQueue,
    private readonly audit: AuditService,
  ) {}
  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.tick().catch(() => undefined), TRANSFER.pollMs);
    this.timer.unref();
    void this.tick().catch(() => undefined);
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  private async project(orgId: string, ref: string, requireActive = true) {
    const p = await this.db.project.findFirst({
      where: findProject(orgId, ref),
      include: withInstance,
    });
    if (!p) throw new NotFoundException('Project not found');
    if (requireActive && (p.status !== 'ACTIVE' || !p.instance))
      throw new ConflictException('Transfers require an active project');
    return p;
  }
  private node(p: Project) {
    if (!p.instance) throw new ConflictException('Project has no database instance');
    return p.instance.node.agentUrl;
  }
  private check(dto: CreateTransferDto, org: OrgContext) {
    if ((dto.target?.newProject?.extraQuotaGb ?? 0) > this.quotas.maxExtraQuotaGb)
      throw new BadRequestException('Extra quota exceeds the configured cap');
    if (!dto.target || Boolean(dto.target.projectId) === Boolean(dto.target.newProject))
      throw new BadRequestException('Choose exactly one existing or new target project');
    if (dto.mode === 'MOVE' && !roleHasPermission(org.role, 'transfer.move'))
      throw new ForbiddenException('MOVE permission is required');
  }
  private request(
    source: Project,
    target: Project | null,
    dto: CreateTransferDto,
  ): AgentTransferRequest {
    if (target && (source.id === target.id || source.instance?.nodeId !== target.instance?.nodeId))
      throw new ConflictException('Target must be a different project on the same node');
    return {
      sourceInstanceId: source.instance!.id,
      targetInstanceId: target?.instance?.id ?? source.instance!.id,
      mode: dto.mode,
      tables: dto.tables,
      options: dto.options,
      targetLimitBytes: projectQuota(
        target?.tier ?? dto.target.newProject!.tier,
        target?.extraQuotaGb ?? dto.target.newProject?.extraQuotaGb ?? 0,
      ).databaseLimitBytes,
      cloneSchema: !target,
    };
  }
  async tables(orgId: string, ref: string) {
    const p = await this.project(orgId, ref);
    return this.agent.call<TransferCatalogResponse>(
      this.node(p),
      'POST',
      `/v1/instances/${p.instance!.id}/transfer/analyze`,
      {},
    );
  }
  private async preview(source: Project, target: Project | null, dto: CreateTransferDto) {
    try {
      return await this.agent.call<TransferDryRun>(
        this.node(source),
        'POST',
        `/v1/instances/${source.instance!.id}/transfer/dry-run`,
        this.request(source, target, dto),
        120000,
      );
    } catch (error) {
      if (error instanceof AgentRequestError) {
        if (error.status === 400) throw new BadRequestException(error.message);
        if (error.status === 409) throw new ConflictException(error.message);
        throw new ServiceUnavailableException(error.message);
      }
      throw error;
    }
  }
  async dryRun(
    org: OrgContext,
    ref: string,
    dto: CreateTransferDto,
    userId: string,
    ctx: RequestContext,
  ) {
    this.check(dto, org);
    const source = await this.project(org.id, ref),
      target = dto.target.projectId ? await this.project(org.id, dto.target.projectId) : null;
    const result = await this.preview(source, target, dto);
    await this.event('transfer.dry_run', source.id, org.id, userId, ctx, {
      tables: result.tables.length,
      estimatedBytes: result.estimatedBytes,
    });
    return result;
  }
  async create(
    org: OrgContext,
    ref: string,
    dto: CreateTransferDto,
    userId: string,
    ctx: RequestContext,
  ) {
    this.check(dto, org);
    const source = await this.project(org.id, ref);
    if (dto.mode === 'MOVE' && (dto.confirmName !== source.name || dto.backupAcknowledged !== true))
      throw new BadRequestException(
        'Type the source project name and acknowledge the automatic backup',
      );
    const exists = await this.db.dataTransfer.count({
      where: {
        status: { in: active },
        OR: [{ sourceProjectId: source.id }, { targetProjectId: source.id }],
      },
    });
    if (exists) throw new ConflictException('A transfer is already using this source project');
    const previewTarget = dto.target.projectId
      ? await this.project(org.id, dto.target.projectId)
      : null;
    if (!(await this.preview(source, previewTarget, dto)).quotaFits)
      throw new ConflictException(
        'Target quota is insufficient. Increase target storage before starting.',
      );
    let target: Project;
    if (dto.target.projectId) target = await this.project(org.id, dto.target.projectId);
    else {
      const input = dto.target.newProject!;
      const created = await this.projects.create(
        org,
        userId,
        Object.assign(new CreateProjectDto(), {
          name: input.name,
          tier: input.tier,
          environment: input.environment,
          postgresVersion: source.postgresVersion,
        }),
        ctx,
      );
      if (input.extraQuotaGb)
        await this.quotas.update(org.id, created.id, input.extraQuotaGb, userId, ctx);
      target = await this.project(org.id, created.id, false);
    }
    if (
      target.id === source.id ||
      (target.instance && target.instance.nodeId !== source.instance!.nodeId)
    )
      throw new ConflictException('Target must be a different project on the same node');
    const opts: Options = {
      tables: dto.tables,
      options: dto.options,
      cloneSchema: !dto.target.projectId,
    };
    const row = await this.db.$transaction(async (tx) => {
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
        throw new ConflictException('Another transfer is using source or target');
      return tx.dataTransfer.create({
        data: {
          sourceProjectId: source.id,
          targetProjectId: target.id,
          mode: dto.mode,
          options: json(opts),
          createdById: userId,
          tables: {
            create: dto.tables.map((t) => ({
              schema: t.schema,
              table: t.table,
              mode: t.mode,
              dateColumn: t.dateColumn,
              fromTs: t.from ? new Date(t.from) : null,
              toTs: t.to ? new Date(t.to) : null,
            })),
          },
        },
      });
    });
    await this.event('transfer.started', row.id, org.id, userId, ctx, {
      sourceProjectId: source.id,
      targetProjectId: target.id,
      mode: dto.mode,
    });
    void this.tick().catch(() => undefined);
    return this.get(org.id, ref, row.id);
  }
  private view(row: Row) {
    const report = row.report as unknown as TransferReport | null;
    return {
      id: row.id,
      sourceProjectId: row.sourceProjectId,
      targetProjectId: row.targetProjectId,
      mode: row.mode,
      status: row.status,
      createdById: row.createdById,
      startedAt: row.startedAt?.toISOString() ?? null,
      finishedAt: row.finishedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      errorMessage: row.errorMessage,
      cancelRequested: row.cancelRequested,
      backup: row.sourceBackup,
      awaitingConfirmation: report?.awaitingConfirmation ?? false,
      targetProject: {
        id: row.targetProject.id,
        name: row.targetProject.name,
        slug: row.targetProject.slug,
        status: row.targetProject.status,
      },
      tables:
        report?.tables ??
        row.tables.map((t) => ({
          schema: t.schema,
          table: t.table,
          mode: t.mode,
          dateColumn: t.dateColumn,
          rowsPlanned: Number(t.rowsPlanned),
          rowsCopied: Number(t.rowsCopied),
          rowsVerified: Number(t.rowsVerified),
          rowsDeleted: Number(t.rowsDeleted),
          rowsSkipped: Number(t.rowsSkipped),
          bytes: Number(t.bytes),
          status: t.status,
          sourceKeyChecksum: t.sourceKeyChecksum,
          targetKeyChecksum: t.targetKeyChecksum,
          sourceChecksum: t.sourceChecksum,
          targetChecksum: t.targetChecksum,
        })),
      report,
    };
  }
  async list(orgId: string, ref: string) {
    const p = await this.project(orgId, ref, false);
    return (
      await this.db.dataTransfer.findMany({
        where: { sourceProjectId: p.id },
        include: details,
        orderBy: { createdAt: 'desc' },
        take: 50,
      })
    ).map((r) => this.view(r));
  }
  private async row(orgId: string, ref: string, id: string) {
    const p = await this.project(orgId, ref, false),
      row = await this.db.dataTransfer.findFirst({
        where: { id, sourceProjectId: p.id, sourceProject: { organizationId: orgId } },
        include: details,
      });
    if (!row) throw new NotFoundException('Transfer not found');
    return row;
  }
  async get(orgId: string, ref: string, id: string) {
    return this.view(await this.row(orgId, ref, id));
  }
  async cancel(org: OrgContext, ref: string, id: string, userId: string, ctx: RequestContext) {
    const row = await this.row(org.id, ref, id);
    if (!active.includes(row.status)) return this.view(row);
    await this.db
      .$executeRaw`UPDATE data_transfers SET cancel_requested=true,options=options || ${JSON.stringify({ cancelActorId: userId })}::jsonb WHERE id=${id}::uuid AND status IN('PENDING','PREPARING','COPYING','VERIFYING','DELETING_SOURCE')`;
    void ctx;
    void this.tick().catch(() => undefined);
    return this.get(org.id, ref, id);
  }
  async confirm(
    org: OrgContext,
    ref: string,
    id: string,
    body: ConfirmMoveDto,
    userId: string,
    ctx: RequestContext,
  ) {
    const row = await this.row(org.id, ref, id);
    if (
      row.mode !== 'MOVE' ||
      row.status !== 'VERIFYING' ||
      !(row.report as unknown as TransferReport)?.awaitingConfirmation ||
      row.cancelRequested
    )
      throw new ConflictException('MOVE is not ready for its second confirmation');
    if (body.confirmName !== row.sourceProject.name || body.backupAcknowledged !== true)
      throw new BadRequestException(
        'Type the source project name again and acknowledge the completed backup',
      );
    if (
      !row.sourceBackup ||
      row.sourceBackup.status !== 'COMPLETED' ||
      row.sourceBackup.trigger !== 'PRE_TRANSFER' ||
      row.sourceBackup.projectId !== row.sourceProjectId ||
      !row.verifiedAt
    )
      throw new ConflictException('A completed PRE_TRANSFER source backup is required');
    const opts = row.options as unknown as Options;
    await this.db.dataTransfer.updateMany({
      where: { id, status: 'VERIFYING', cancelRequested: false },
      data: {
        options: json({ ...opts, deleteAuthorized: true, deleteActorId: userId }),
        status: 'DELETING_SOURCE',
      },
    });
    void ctx;
    void this.tick().catch(() => undefined);
    return this.get(org.id, ref, id);
  }
  async report(orgId: string, ref: string, id: string) {
    const row = await this.row(orgId, ref, id);
    return {
      id: row.id,
      mode: row.mode,
      status: row.status,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      errorMessage: row.errorMessage,
      tables: this.view(row).tables,
      timings: (row.report as unknown as TransferReport)?.timings ?? {},
      bytes: (row.report as unknown as TransferReport)?.bytes ?? 0,
    };
  }
  private async backup(row: Row) {
    if (row.sourceBackupId) {
      if (row.sourceBackup?.status === 'PENDING')
        await this.backups.enqueue('backup', row.sourceBackupId);
      return;
    }
    const id = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM data_transfers WHERE id=${row.id}::uuid FOR UPDATE`;
      const current = await tx.dataTransfer.findUniqueOrThrow({ where: { id: row.id } });
      if (current.cancelRequested || !active.includes(current.status)) return null;
      if (current.sourceBackupId) return current.sourceBackupId;
      const b = await tx.backup.create({
        data: {
          projectId: row.sourceProjectId,
          createdById: row.createdById,
          type: 'FULL',
          format: 'CUSTOM',
          trigger: 'PRE_TRANSFER',
          postgresVersion: row.sourceProject.postgresVersion,
          expiresAt: new Date(Date.now() + 7 * 86400000),
        },
      });
      await tx.dataTransfer.update({ where: { id: row.id }, data: { sourceBackupId: b.id } });
      return b.id;
    });
    if (id) await this.backups.enqueue('backup', id);
  }
  private async sync(row: Row, report: TransferReport) {
    const old = row.status;
    await this.db.$transaction(async (tx) => {
      const result = await tx.dataTransfer.updateMany({
        where: { id: row.id, status: row.status },
        data: {
          status: report.status,
          errorMessage: report.errorMessage,
          report: json(report),
          startedAt: new Date(report.startedAt),
          finishedAt: report.finishedAt ? new Date(report.finishedAt) : null,
          verifiedAt: report.awaitingConfirmation ? (row.verifiedAt ?? new Date()) : row.verifiedAt,
        },
      });
      if (!result.count) return false;
      for (const t of report.tables)
        await tx.dataTransferTable.upsert({
          where: {
            transferId_schema_table: { transferId: row.id, schema: t.schema, table: t.table },
          },
          create: {
            transferId: row.id,
            schema: t.schema,
            table: t.table,
            mode: t.mode,
            ...this.tableData(t),
          },
          update: this.tableData(t),
        });

      const record = async (
        action: string,
        actorUserId: string,
        metadata: Record<string, string | number | boolean | null>,
      ) =>
        tx.auditLog.create({
          data: {
            action,
            actorUserId,
            organizationId: row.sourceProject.organizationId,
            targetType: 'data_transfer',
            targetId: row.id,
            metadata,
            ip: null,
            userAgent: null,
          },
        });
      // The final state and its audit commit together; a restart cannot lose the source-deletion event.
      if (old !== report.status && ['COMPLETED', 'FAILED', 'CANCELLED'].includes(report.status))
        await record(
          report.status === 'COMPLETED'
            ? 'transfer.completed'
            : report.status === 'CANCELLED'
              ? 'transfer.cancelled'
              : 'transfer.failed',
          report.status === 'CANCELLED'
            ? ((row.options as unknown as Options).cancelActorId ?? row.createdById)
            : row.createdById,
          { tables: report.tables.length, bytes: report.bytes },
        );
      if (old !== 'COMPLETED' && report.status === 'COMPLETED' && report.mode === 'MOVE')
        await record(
          'transfer.source_deleted',
          (row.options as unknown as Options).deleteActorId ?? row.createdById,
          {
            rowsDeleted: report.tables.reduce((n, t) => n + t.rowsDeleted, 0),
            backupId: row.sourceBackupId,
          },
        );
      return true;
    });
  }
  private tableData(t: TransferTableProgress) {
    return {
      dateColumn: t.dateColumn ?? null,
      fromTs: t.from ? new Date(t.from) : null,
      toTs: t.to ? new Date(t.to) : null,
      rowsPlanned: BigInt(t.rowsPlanned),
      rowsCopied: BigInt(t.rowsCopied),
      rowsVerified: BigInt(t.rowsVerified),
      rowsDeleted: BigInt(t.rowsDeleted),
      rowsSkipped: BigInt(t.rowsSkipped),
      bytes: BigInt(t.bytes),
      status: t.status,
      checkpoint: BigInt(t.checkpoint),
      sourceKeyChecksum: t.sourceKeyChecksum,
      targetKeyChecksum: t.targetKeyChecksum,
      sourceChecksum: t.sourceChecksum,
      targetChecksum: t.targetChecksum,
    };
  }
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const rows = await this.db.dataTransfer.findMany({
        where: { status: { in: active } },
        include: details,
        take: 100,
      });
      for (const row of rows) {
        try {
          await this.work(row);
        } catch (error) {
          const expired =
            !(row.options as unknown as Options).agentRequest &&
            Date.now() - row.createdAt.getTime() > TRANSFER.maxDurationMs;
          if (
            expired ||
            error instanceof BadRequestException ||
            error instanceof ConflictException ||
            error instanceof NotFoundException ||
            (error instanceof AgentRequestError &&
              error.failure === 'rejected' &&
              error.status !== 404)
          ) {
            await this.db.dataTransfer.update({
              where: { id: row.id },
              data: {
                status: 'FAILED',
                finishedAt: new Date(),
                errorMessage:
                  error instanceof AgentRequestError
                    ? error.message
                    : error instanceof Error &&
                        [BadRequestException, ConflictException, NotFoundException].some(
                          (c) => error instanceof c,
                        )
                      ? error.message
                      : 'Transfer exceeded its maximum duration',
              },
            });
            await this.event(
              'transfer.failed',
              row.id,
              row.sourceProject.organizationId,
              row.createdById,
              system,
              {},
            );
          }
        }
      }
    } finally {
      this.busy = false;
    }
  }
  private async work(row: Row) {
    let opts = row.options as unknown as Options;
    if (row.trigger === 'SCHEDULED' && !row.cancelRequested) {
      if (!row.ruleId || !row.archiveRule || !opts.archive)
        throw new ConflictException('Archive rule was removed; deletion is blocked');
      const actor = await this.db.membership.findFirst({
        where: {
          userId: row.createdById,
          organizationId: row.sourceProject.organizationId,
          role: { in: ['OWNER', 'ADMIN'] },
          user: { status: 'ACTIVE', emailVerifiedAt: { not: null } },
        },
      });
      if (!actor)
        throw new ConflictException(
          'Archive creator no longer has permission; deletion is blocked',
        );
    }

    if (
      ['DELETED', 'FAILED'].includes(row.sourceProject.status) ||
      ['DELETED', 'FAILED'].includes(row.targetProject.status)
    )
      throw new ConflictException('Source or target project is no longer available');
    if (row.cancelRequested && !opts.agentRequest) {
      await this.db.dataTransfer.update({
        where: { id: row.id },
        data: { status: 'CANCELLED', finishedAt: new Date() },
      });
      await this.event(
        'transfer.cancelled',
        row.id,
        row.sourceProject.organizationId,
        opts.cancelActorId ?? row.createdById,
        system,
        {},
      );
      return;
    }
    if (!opts.agentRequest) {
      if (Date.now() - row.createdAt.getTime() > TRANSFER.maxDurationMs)
        throw new ConflictException('Transfer provisioning exceeded its maximum duration');
      if (
        row.sourceProject.status !== 'ACTIVE' ||
        ['FAILED', 'DELETED', 'PAUSED'].includes(row.targetProject.status)
      )
        throw new ConflictException('Source or target is not active');
      if (row.targetProject.status !== 'ACTIVE' || !row.targetProject.instance) return;
      if (row.sourceProject.instance?.nodeId !== row.targetProject.instance.nodeId)
        throw new ConflictException('Source and target must be on the same node');
      const request: AgentTransferRequest = {
        sourceInstanceId: row.sourceProject.instance!.id,
        targetInstanceId: row.targetProject.instance.id,
        mode: row.mode,
        tables: opts.tables,
        options: opts.options,
        targetLimitBytes: projectQuota(row.targetProject.tier, row.targetProject.extraQuotaGb)
          .databaseLimitBytes,
        cloneSchema: opts.cloneSchema,
        ...(opts.archive
          ? { maxRows: opts.archive.maxRows, maxDurationMs: opts.archive.maxDurationMs }
          : {}),
      };
      const url = this.node(row.sourceProject);
      let dry = await this.agent.call<TransferDryRun>(
        url,
        'POST',
        `/v1/instances/${request.sourceInstanceId}/transfer/dry-run`,
        request,
        120000,
      );

      if (!dry.quotaFits && row.trigger === 'SCHEDULED' && opts.archive?.autoRaiseTarget) {
        const limits = projectQuota(row.targetProject.tier, 0);
        const needed = Math.max(
          row.targetProject.extraQuotaGb,
          Math.ceil((dry.targetBytes + dry.estimatedBytes - limits.databaseLimitBytes) / 1024 ** 3),
        );
        const cap = Math.min(opts.archive.maxExtraQuotaGb, this.quotas.maxExtraQuotaGb);
        if (!Number.isFinite(needed) || needed > cap)
          throw new ConflictException(
            'Archive target needs more than its approved extra-quota ceiling',
          );
        await this.quotas.update(
          row.sourceProject.organizationId,
          row.targetProjectId,
          needed,
          row.createdById,
          system,
        );
        request.targetLimitBytes = projectQuota(row.targetProject.tier, needed).databaseLimitBytes;
        dry = await this.agent.call<TransferDryRun>(
          url,
          'POST',
          `/v1/instances/${request.sourceInstanceId}/transfer/dry-run`,
          request,
          120000,
        );
      }
      if (!dry.quotaFits)
        throw new ConflictException(
          'Target quota is insufficient. Increase target storage and retry.',
        );
      opts = { ...opts, agentRequest: request, agentUrl: url };
      const changed = await this.db.dataTransfer.updateMany({
        where: { id: row.id, status: 'PENDING', cancelRequested: false },
        data: { status: 'PREPARING', options: json(opts), startedAt: new Date() },
      });
      if (!changed.count) return;
    }
    const request = opts.agentRequest!,
      base = `/v1/instances/${request.sourceInstanceId}/transfer/${row.id}`;
    let report: TransferReport;
    if (row.cancelRequested)
      report = await this.agent.call<TransferReport>(opts.agentUrl!, 'POST', base + '/cancel', {
        mode: row.mode,
      });
    else {
      try {
        report = await this.agent.call<TransferReport>(opts.agentUrl!, 'GET', base + '/status');
      } catch (error) {
        if (!(error instanceof AgentRequestError) || error.status !== 404) throw error;
        report = await this.agent.call<TransferReport>(
          opts.agentUrl!,
          'POST',
          base + '/run',
          request,
        );
      }
    }
    if (report.awaitingConfirmation) {
      if (!row.verifiedAt) {
        await this.sync(row, report);
        await this.backup(row);
        return;
      }
      if (row.sourceBackup?.status === 'FAILED' || row.sourceBackup?.status === 'DELETED') {
        await this.agent.call<TransferReport>(opts.agentUrl!, 'POST', base + '/cancel', {
          mode: row.mode,
        });
        throw new ConflictException(
          'Automatic source backup failed or was deleted; source deletion is blocked',
        );
      }
      await this.backup(row);

      if (
        row.trigger === 'SCHEDULED' &&
        opts.archive?.authorizedAt &&
        row.sourceBackup?.status === 'COMPLETED'
      ) {
        if (
          !row.archiveRule?.moveAuthorizedAt ||
          row.archiveRule.projectId !== row.sourceProjectId ||
          row.archiveRule.createdById !== row.createdById ||
          row.archiveRule.moveAuthorizedAt.toISOString() !== opts.archive.authorizedAt
        )
          throw new ConflictException(
            'Scheduled MOVE authorization changed; source deletion is blocked',
          );
        opts = { ...opts, deleteAuthorized: true, deleteActorId: row.createdById };
        await this.db.dataTransfer.updateMany({
          where: { id: row.id, status: 'VERIFYING', cancelRequested: false },
          data: { options: json(opts) },
        });
      }
      if (opts.deleteAuthorized) {
        if (
          row.sourceBackup?.status !== 'COMPLETED' ||
          row.sourceBackup.trigger !== 'PRE_TRANSFER' ||
          row.sourceBackup.projectId !== row.sourceProjectId
        )
          throw new ConflictException('Completed source backup is required');
        report = await this.agent.call<TransferReport>(opts.agentUrl!, 'POST', base + '/confirm', {
          backupId: row.sourceBackupId,
        });
      }
    }
    await this.sync(row, report);
  }
  private event(
    action:
      | 'transfer.dry_run'
      | 'transfer.started'
      | 'transfer.completed'
      | 'transfer.failed'
      | 'transfer.cancelled'
      | 'transfer.source_deleted',
    id: string,
    orgId: string,
    userId: string,
    ctx: RequestContext,
    metadata: Record<string, string | number | boolean | null>,
  ) {
    return this.audit.record({
      action,
      actorUserId: userId,
      organizationId: orgId,
      targetType: 'data_transfer',
      targetId: id,
      metadata,
      ctx,
    });
  }
}
