import { pipeline } from 'node:stream';
import {
  BadGatewayException,
  ConflictException,
  GoneException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createDecryptStream } from '@pg-pilot/storage';
import { BACKUP_FILE_EXTENSIONS, BACKUP_LIMITS, type BackupFormat } from '@pg-pilot/types';
import type { Response } from 'express';
import { AuditService, type AuditAction } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import {
  BackupTrigger,
  JobStatus,
  ProjectStatus,
  type Backup,
  type Project,
  type Export as ExportRow,
} from '../generated/prisma/client';
import type { OrgContext } from '../orgs/rbac/org-context';
import { PrismaService } from '../prisma/prisma.service';
import { findProject } from '../projects/project-lookup';
import { ProjectsService } from '../projects/projects.service';
import { BackupsQueue } from './backups.queue';
import {
  BackupDto,
  BackupScheduleDto,
  CreateBackupDto,
  CreateExportDto,
  DownloadLinkDto,
  ExportDto,
  RestoreBackupDto,
  DeletedProjectDto,
  RestoreJobDto,
  UpdateBackupScheduleDto,
} from './dto/backups.dto';
import { computeNextRun } from './schedule';
import { StorageService } from './storage.service';

const TABLE_NAME = /^[^.\s][^\s]*\.[^\s]+$/;
const MAX_ACTIVE_EXPORTS = 3;

export function toBackupDto(row: Backup & { createdBy?: { name: string } | null }): BackupDto {
  return {
    id: row.id,
    type: row.type,
    trigger: row.trigger,
    format: row.format,
    status: row.status,
    progress: row.status === JobStatus.RUNNING ? row.progress : null,
    sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
    postgresVersion: row.postgresVersion,
    errorMessage: row.errorMessage,
    createdByName: row.createdBy?.name ?? null,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    expiresAt: row.expiresAt,
  };
}

export function toExportDto(row: ExportRow): ExportDto {
  return {
    id: row.id,
    kind: row.kind,
    tables: row.tables,
    status: row.status,
    progress: row.status === JobStatus.RUNNING ? row.progress : null,
    sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
    errorMessage: row.errorMessage,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    finishedAt: row.finishedAt,
  };
}

const withCreator = { createdBy: { select: { name: true } } } as const;

/** What users do with backups, exports and schedules. The heavy work happens in BackupJobs. */
@Injectable()
export class BackupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly queue: BackupsQueue,
    private readonly storage: StorageService,
    private readonly projects: ProjectsService,
  ) {}

  // --- backups ------------------------------------------------------------------------------

  async create(
    org: OrgContext,
    userId: string,
    projectRef: string,
    dto: CreateBackupDto,
    ctx: RequestContext,
  ): Promise<BackupDto> {
    const project = await this.activeProject(org.id, projectRef);
    const stored = await this.prisma.backup.count({
      where: {
        projectId: project.id,
        trigger: { not: BackupTrigger.PRE_DELETE },
        status: { in: [JobStatus.PENDING, JobStatus.RUNNING, JobStatus.COMPLETED] },
      },
    });
    if (stored >= BACKUP_LIMITS.maxPerProject) {
      throw new ConflictException(
        `A project can keep ${BACKUP_LIMITS.maxPerProject} backups. Delete one to make room.`,
      );
    }
    const row = await this.prisma.backup.create({
      data: {
        projectId: project.id,
        createdById: userId,
        type: dto.type,
        format: dto.format,
        trigger: BackupTrigger.MANUAL,
        postgresVersion: project.postgresVersion,
      },
      include: withCreator,
    });
    await this.record('backup.created', org, userId, project, ctx, {
      backupId: row.id,
      type: dto.type,
      format: dto.format,
    });
    await this.queue.enqueue('backup', row.id);
    return toBackupDto(row);
  }

  async list(org: OrgContext, projectRef: string): Promise<BackupDto[]> {
    const project = await this.project(org.id, projectRef);
    const rows = await this.prisma.backup.findMany({
      where: { projectId: project.id, status: { not: JobStatus.DELETED } },
      include: withCreator,
      orderBy: { id: 'desc' },
      take: 100,
    });
    return rows.map(toBackupDto);
  }

  async get(org: OrgContext, projectRef: string, id: string): Promise<BackupDto> {
    const project = await this.project(org.id, projectRef);
    return toBackupDto(await this.backup(project.id, id));
  }

  async downloadLink(
    org: OrgContext,
    userId: string,
    projectRef: string,
    id: string,
    ctx: RequestContext,
  ): Promise<DownloadLinkDto> {
    const project = await this.project(org.id, projectRef);
    const backup = await this.backup(project.id, id);
    this.assertDownloadable(backup);
    await this.record('backup.downloaded', org, userId, project, ctx, { backupId: backup.id });
    return this.link('backup', backup.id, userId);
  }

  async remove(
    org: OrgContext,
    userId: string,
    projectRef: string,
    id: string,
    ctx: RequestContext,
  ): Promise<void> {
    const project = await this.project(org.id, projectRef);
    const backup = await this.backup(project.id, id);
    if (backup.status === JobStatus.RUNNING || backup.status === JobStatus.PENDING) {
      throw new ConflictException('This backup is still running');
    }
    if (
      await this.prisma.dataTransfer.count({
        where: {
          sourceBackupId: backup.id,
          status: { in: ['PENDING', 'PREPARING', 'COPYING', 'VERIFYING', 'DELETING_SOURCE'] },
        },
      })
    )
      throw new ConflictException('This backup protects an active MOVE transfer');
    // The object first: if that fails the record stays and the delete can be repeated.
    if (backup.storageKey) await this.storage.store.delete(backup.storageKey);
    await this.prisma.backup.update({
      where: { id: backup.id },
      data: { status: JobStatus.DELETED, storageKey: null },
    });
    await this.record('backup.deleted', org, userId, project, ctx, { backupId: backup.id });
  }

  // --- restore --------------------------------------------------------------------------------

  /** Creates a NEW project and a job that fills it with the backup. The source is never touched. */
  async restore(
    org: OrgContext,
    userId: string,
    projectRef: string,
    id: string,
    dto: RestoreBackupDto,
    ctx: RequestContext,
  ): Promise<RestoreJobDto> {
    const source = await this.project(org.id, projectRef);
    const backup = await this.backup(source.id, id);
    if (backup.status !== JobStatus.COMPLETED || !backup.storageKey) {
      throw new ConflictException('Only completed backups can be restored');
    }
    if (backup.expiresAt && backup.expiresAt <= new Date()) {
      throw new GoneException('This backup has expired');
    }
    return this.startRestore(org, userId, source, backup, dto, ctx);
  }

  /** Projects deleted with "keep a final backup" whose backup is still retained. */
  async listDeleted(orgId: string): Promise<DeletedProjectDto[]> {
    const now = new Date();
    const rows = await this.prisma.backup.findMany({
      where: {
        trigger: BackupTrigger.PRE_DELETE,
        status: JobStatus.COMPLETED,
        storageKey: { not: null },
        expiresAt: { gt: now },
        project: { organizationId: orgId, deletedAt: { not: null } },
      },
      include: { project: true },
      orderBy: { finishedAt: 'desc' },
    });
    const seen = new Set<string>();
    const out: DeletedProjectDto[] = [];
    for (const row of rows) {
      if (seen.has(row.projectId)) continue; // The newest final backup per project.
      seen.add(row.projectId);
      out.push({
        projectId: row.projectId,
        name: row.project.name,
        ref: row.project.ref,
        tier: row.project.tier,
        environment: row.project.environment,
        postgresVersion: row.postgresVersion,
        deletedAt: row.project.deletedAt!,
        backupId: row.id,
        sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
        expiresAt: row.expiresAt!,
        daysRemaining: Math.max(
          0,
          Math.ceil((row.expiresAt!.getTime() - now.getTime()) / 86_400_000),
        ),
      });
    }
    return out;
  }

  /** Restores the final backup of a deleted project into a NEW project (same flow as any restore). */
  async restoreDeleted(
    org: OrgContext,
    userId: string,
    deletedProjectId: string,
    dto: RestoreBackupDto,
    ctx: RequestContext,
  ): Promise<RestoreJobDto> {
    const available = (await this.listDeleted(org.id)).find(
      (d) => d.projectId === deletedProjectId,
    );
    if (!available) throw new NotFoundException('No retained final backup for this project');
    const source = await this.prisma.project.findFirstOrThrow({
      where: { id: deletedProjectId, organizationId: org.id },
    });
    const backup = await this.prisma.backup.findFirstOrThrow({
      where: { id: available.backupId },
      include: withCreator,
    });
    return this.startRestore(org, userId, source, backup, dto, ctx);
  }

  async deletedRestoreJob(org: OrgContext, deletedProjectId: string, restoreId: string) {
    const found = await this.prisma.restoreJob.findFirst({
      where: {
        id: restoreId,
        sourceProjectId: deletedProjectId,
        sourceProject: { organizationId: org.id },
      },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Restore not found');
    return this.toRestoreDto(restoreId);
  }

  private async startRestore(
    org: OrgContext,
    userId: string,
    source: Project,
    backup: Backup,
    dto: RestoreBackupDto,
    ctx: RequestContext,
  ): Promise<RestoreJobDto> {
    // 409 at the project limit, exactly like creating a project.
    // The restore job exists before provisioning starts, so provisioning moves the new project
    // to RESTORING instead of ACTIVE: it is never reachable as an empty ACTIVE project.
    let restoreId = '';
    const created = await this.projects.createForRestore(
      org,
      userId,
      {
        name: dto.newProjectName,
        environment: dto.environment ?? source.environment,
        tier: dto.tier ?? source.tier,
        postgresVersion: backup.postgresVersion as '16' | '17',
      },
      ctx,
      async (projectId) => {
        const job = await this.prisma.restoreJob.create({
          data: {
            backupId: backup.id,
            sourceProjectId: source.id,
            targetProjectId: projectId,
            createdById: userId,
          },
        });
        restoreId = job.id;
      },
    );
    const restore = { id: restoreId };
    await this.record('backup.restore_started', org, userId, source, ctx, {
      backupId: backup.id,
      restoreId: restore.id,
      newProjectId: created.id,
    });
    await this.queue.enqueue('restore', restore.id);
    return this.toRestoreDto(restore.id);
  }

  async restoreJob(org: OrgContext, projectRef: string, restoreId: string): Promise<RestoreJobDto> {
    const project = await this.project(org.id, projectRef);
    const found = await this.prisma.restoreJob.findFirst({
      where: { id: restoreId, sourceProjectId: project.id },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Restore not found');
    return this.toRestoreDto(restoreId);
  }

  private async toRestoreDto(id: string): Promise<RestoreJobDto> {
    const row = await this.prisma.restoreJob.findUniqueOrThrow({
      where: { id },
      include: { targetProject: { select: { slug: true, name: true } } },
    });
    return {
      id: row.id,
      status: row.status,
      progress: row.progress,
      errorMessage: row.errorMessage,
      targetProjectSlug: row.targetProject?.slug ?? null,
      targetProjectName: row.targetProject?.name ?? null,
      createdAt: row.createdAt,
      finishedAt: row.finishedAt,
    };
  }

  // --- exports ----------------------------------------------------------------------------------

  async createExport(
    org: OrgContext,
    userId: string,
    projectRef: string,
    dto: CreateExportDto,
    ctx: RequestContext,
  ): Promise<ExportDto> {
    const project = await this.activeProject(org.id, projectRef);
    const tables = [...new Set(dto.tables ?? [])];
    if (tables.some((name) => !TABLE_NAME.test(name))) {
      throw new ConflictException('Table names look like schema.table');
    }
    const running = await this.prisma.export.count({
      where: { projectId: project.id, status: { in: [JobStatus.PENDING, JobStatus.RUNNING] } },
    });
    if (running >= MAX_ACTIVE_EXPORTS) {
      throw new ConflictException(
        'This project already has exports running. Wait for them to finish.',
      );
    }
    const row = await this.prisma.export.create({
      data: {
        projectId: project.id,
        createdById: userId,
        kind: dto.kind,
        tables,
        expiresAt: new Date(Date.now() + BACKUP_LIMITS.exportTtlHours * 3_600_000),
      },
    });
    await this.record('export.created', org, userId, project, ctx, {
      exportId: row.id,
      kind: dto.kind,
      tables: tables.length,
    });
    await this.queue.enqueue('export', row.id);
    return toExportDto(row);
  }

  async listExports(org: OrgContext, projectRef: string): Promise<ExportDto[]> {
    const project = await this.project(org.id, projectRef);
    const rows = await this.prisma.export.findMany({
      where: { projectId: project.id, status: { not: JobStatus.DELETED } },
      orderBy: { id: 'desc' },
      take: 50,
    });
    return rows.map(toExportDto);
  }

  async exportDownloadLink(
    org: OrgContext,
    userId: string,
    projectRef: string,
    id: string,
    ctx: RequestContext,
  ): Promise<DownloadLinkDto> {
    const project = await this.project(org.id, projectRef);
    const row = await this.prisma.export.findFirst({ where: { id, projectId: project.id } });
    if (!row || row.status === JobStatus.DELETED) throw new NotFoundException('Export not found');
    if (row.status !== JobStatus.COMPLETED || !row.storageKey) {
      throw new ConflictException('This export is not ready');
    }
    if (row.expiresAt <= new Date()) throw new GoneException('This export has expired');
    await this.record('export.downloaded', org, userId, project, ctx, { exportId: row.id });
    return this.link('export', row.id, userId);
  }

  // --- schedule -----------------------------------------------------------------------------------

  async getSchedule(org: OrgContext, projectRef: string): Promise<BackupScheduleDto> {
    const project = await this.project(org.id, projectRef);
    const row = await this.prisma.backupSchedule.findUnique({ where: { projectId: project.id } });
    return {
      enabled: row?.enabled ?? false,
      preset: row?.preset ?? 'DAILY',
      hourUtc: row?.hourUtc ?? 3,
      retentionDays: row?.retentionDays ?? BACKUP_LIMITS.retentionDays.default,
      lastRunAt: row?.lastRunAt ?? null,
      nextRunAt: row?.enabled ? (row.nextRunAt ?? null) : null,
    };
  }

  async putSchedule(
    org: OrgContext,
    userId: string,
    projectRef: string,
    dto: UpdateBackupScheduleDto,
    ctx: RequestContext,
  ): Promise<BackupScheduleDto> {
    const project = await this.project(org.id, projectRef);
    const nextRunAt = dto.enabled ? computeNextRun(dto.preset, dto.hourUtc, new Date()) : null;
    await this.prisma.backupSchedule.upsert({
      where: { projectId: project.id },
      create: {
        projectId: project.id,
        enabled: dto.enabled,
        preset: dto.preset,
        hourUtc: dto.hourUtc,
        retentionDays: dto.retentionDays,
        nextRunAt,
      },
      update: {
        enabled: dto.enabled,
        preset: dto.preset,
        hourUtc: dto.hourUtc,
        retentionDays: dto.retentionDays,
        nextRunAt,
      },
    });
    await this.record('backup.schedule_updated', org, userId, project, ctx, {
      enabled: dto.enabled,
      preset: dto.preset,
      hourUtc: dto.hourUtc,
      retentionDays: dto.retentionDays,
    });
    return this.getSchedule(org, projectRef);
  }

  // --- downloads (token, no cookies) ----------------------------------------------------------------

  /**
   * Streams a decrypted backup or export to whoever holds a valid, unexpired token. The file is
   * decrypted on the fly; if it is damaged the connection is cut instead of ending cleanly.
   */
  async stream(token: string, res: Response): Promise<void> {
    const claims = this.storage.tokens.verify(token);
    if (!claims) throw new UnauthorizedException('This download link is invalid or has expired');

    let key: string | null;
    let filename: string;
    let type: string;
    if (claims.kind === 'backup') {
      const backup = await this.prisma.backup.findUnique({
        where: { id: claims.id },
        include: { project: { select: { slug: true } } },
      });
      if (!backup || backup.status !== JobStatus.COMPLETED)
        throw new NotFoundException('Backup not found');
      key = backup.storageKey;
      const extension = BACKUP_FILE_EXTENSIONS[backup.format as BackupFormat];
      filename = `${backup.project.slug}-${backup.createdAt.toISOString().slice(0, 10)}${backup.type === 'SCHEMA_ONLY' ? '-schema' : ''}.${extension}`;
      type = 'application/octet-stream';
    } else {
      const row = await this.prisma.export.findUnique({
        where: { id: claims.id },
        include: { project: { select: { slug: true } } },
      });
      if (!row || row.status !== JobStatus.COMPLETED || row.expiresAt <= new Date()) {
        throw new NotFoundException('Export not found');
      }
      key = row.storageKey;
      filename = `${row.project.slug}-export-${row.createdAt.toISOString().slice(0, 10)}.zip`;
      type = 'application/zip';
    }
    if (!key) throw new NotFoundException('The file is no longer available');

    let body;
    try {
      body = await this.storage.store.get(key);
    } catch {
      throw new BadGatewayException('The file could not be read from storage');
    }
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    await new Promise<void>((resolve) => {
      pipeline(body, createDecryptStream(this.storage.masters), res, (error) => {
        if (error) res.destroy();
        resolve();
      });
    });
  }

  // --- shared -----------------------------------------------------------------------------------------

  private link(kind: 'backup' | 'export', id: string, userId: string): DownloadLinkDto {
    const exp = Math.floor(Date.now() / 1000) + BACKUP_LIMITS.downloadLinkSeconds;
    const token = this.storage.tokens.sign({ kind, id, userId, exp });
    // A path on the API: the web app prefixes its API address.
    return { url: `/v1/downloads/${token}`, expiresAt: new Date(exp * 1000) };
  }

  private assertDownloadable(backup: Backup): void {
    if (backup.status !== JobStatus.COMPLETED || !backup.storageKey) {
      throw new ConflictException('This backup is not ready');
    }
    if (backup.expiresAt && backup.expiresAt <= new Date()) {
      throw new GoneException('This backup has expired');
    }
  }

  async project(orgId: string, projectRef: string) {
    const project = await this.prisma.project.findFirst({ where: findProject(orgId, projectRef) });
    if (!project) throw new NotFoundException('Project not found');
    return project;
  }

  private async activeProject(orgId: string, projectRef: string) {
    const project = await this.project(orgId, projectRef);
    if (project.status !== ProjectStatus.ACTIVE) {
      throw new ConflictException('This needs an active project');
    }
    return project;
  }

  private async backup(projectId: string, id: string) {
    const row = await this.prisma.backup.findFirst({
      where: { id, projectId },
      include: withCreator,
    });
    if (!row || row.status === JobStatus.DELETED) throw new NotFoundException('Backup not found');
    return row;
  }

  /** Audit entries carry ids, names and sizes only: never keys, storage paths or data. */
  private record(
    action: AuditAction,
    org: OrgContext,
    actorId: string,
    project: { id: string; name: string; ref: string },
    ctx: RequestContext,
    extra: Record<string, string | number | boolean | null> = {},
  ) {
    return this.audit.record({
      action,
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'project',
      targetId: project.id,
      metadata: { projectId: project.id, name: project.name, ref: project.ref, ...extra },
      ctx,
    });
  }
}
