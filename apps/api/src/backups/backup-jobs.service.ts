import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { backupKey, exportKey } from '@pg-pilot/storage';
import { BACKUP_LIMITS, type AgentOperation } from '@pg-pilot/types';
import type { Env } from '../config/env.schema';
import { AgentClient, AgentRequestError } from '../agent/agent-client';
import { AuditService, type AuditAction } from '../audit/audit.service';
import { BackupTrigger, JobStatus, ProjectStatus, type Backup } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectStateService } from '../provisioning/project-state.service';
import { setFinalBackupHook } from '../provisioning/final-backup-hook';
import { RouteSyncService } from '../provisioning/route-sync.service';
import { BackupsQueue } from './backups.queue';
import { computeNextRun } from './schedule';
import { StorageService } from './storage.service';

const SYSTEM = { ip: null, userAgent: null } as const;
const SIX_HOURS_MS = 6 * 3_600_000;

class OperationLost extends Error {}
class JobFailure extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The work behind backups, exports, restores, the scheduler and cleanup. Every failure ends
 * up as a status and a short, secret-free message on the record, never as a stuck job.
 */
@Injectable()
export class BackupJobs implements OnModuleInit, OnModuleDestroy, OnApplicationBootstrap {
  private readonly logger = new Logger(BackupJobs.name);
  /** How often the agent is asked how an operation is going. Tests shorten these. */
  pollMs = 1500;
  busyRetryMs = 5000;
  private readonly finalHook = (backupId: string) => this.runBackup(backupId);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentClient,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly state: ProjectStateService,
    private readonly routes: RouteSyncService,
    private readonly queue: BackupsQueue,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit(): void {
    setFinalBackupHook(this.finalHook);
  }

  /** After the API starts: work that was running when it stopped may be gone for good. */
  async onApplicationBootstrap(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    await this.failStuck(new Date(), true).catch((error: Error) =>
      this.logger.warn(`Startup check of unfinished jobs failed: ${error.name}`),
    );
  }

  onModuleDestroy(): void {
    setFinalBackupHook(null);
  }

  // --- backups ----------------------------------------------------------------------------------

  async runBackup(backupId: string): Promise<void> {
    const backup = await this.prisma.backup.findUnique({
      where: { id: backupId },
      include: { project: { include: { instance: { include: { node: true } } } } },
    });
    if (!backup || (backup.status !== JobStatus.PENDING && backup.status !== JobStatus.RUNNING)) {
      return;
    }
    const { project } = backup;
    const instance = project.instance;
    if (
      !instance ||
      (project.status !== ProjectStatus.ACTIVE && project.status !== ProjectStatus.DELETING)
    ) {
      return this.failBackup(backup, 'The project is not available for a backup');
    }
    const key = backupKey(project.ref, backup.id);
    await this.prisma.backup.update({
      where: { id: backup.id },
      data: { status: JobStatus.RUNNING, startedAt: new Date(), progress: 'Starting' },
    });
    try {
      await this.startWhenFree(() =>
        this.agent.startBackup(instance.node.agentUrl, instance.id, {
          backupId: backup.id,
          type: backup.type,
          format: backup.format,
          uploadTarget: { key },
        }),
      );
      const operation = await this.waitFor(instance.node.agentUrl, backup.id, (progress) =>
        this.prisma.backup.update({ where: { id: backup.id }, data: { progress } }),
      );
      if (operation.status !== 'completed') {
        return this.failBackup(backup, operation.error ?? 'The backup failed');
      }
      await this.prisma.backup.update({
        where: { id: backup.id },
        data: {
          status: JobStatus.COMPLETED,
          progress: null,
          storageKey: key,
          sizeBytes: BigInt(operation.sizeBytes ?? 0),
          checksumSha256: operation.checksumSha256 ?? null,
          encryptionKeyId: operation.encryptionKeyId ?? null,
          finishedAt: new Date(),
        },
      });
      await this.record('backup.completed', backup, { sizeBytes: operation.sizeBytes ?? 0 });
    } catch (error) {
      await this.failBackup(backup, this.messageOf(error), key);
    }
  }

  private async failBackup(
    backup: Backup & { project: { id: string; organizationId: string; name: string; ref: string } },
    message: string,
    key?: string,
  ): Promise<void> {
    // No half-written object may stay behind (the agent uploads through a temp key, but be sure).
    if (key) await this.storage.store.delete(key).catch(() => undefined);
    await this.prisma.backup.update({
      where: { id: backup.id },
      data: {
        status: JobStatus.FAILED,
        errorMessage: message,
        progress: null,
        storageKey: null,
        finishedAt: new Date(),
      },
    });
    await this.record('backup.failed', backup, { reason: message });
  }

  // --- exports ----------------------------------------------------------------------------------

  async runExport(exportId: string): Promise<void> {
    const row = await this.prisma.export.findUnique({
      where: { id: exportId },
      include: { project: { include: { instance: { include: { node: true } } } } },
    });
    if (!row || (row.status !== JobStatus.PENDING && row.status !== JobStatus.RUNNING)) return;
    const { project } = row;
    const instance = project.instance;
    const fail = (message: string) =>
      this.prisma.export.update({
        where: { id: row.id },
        data: {
          status: JobStatus.FAILED,
          errorMessage: message,
          progress: null,
          finishedAt: new Date(),
        },
      });
    if (!instance || project.status !== ProjectStatus.ACTIVE) {
      await fail('The project is not available for an export');
      return;
    }
    const key = exportKey(project.ref, row.id);
    await this.prisma.export.update({
      where: { id: row.id },
      data: { status: JobStatus.RUNNING, progress: 'Starting' },
    });
    try {
      await this.startWhenFree(() =>
        this.agent.startExport(instance.node.agentUrl, instance.id, {
          exportId: row.id,
          kind: row.kind,
          tables: row.tables,
          uploadTarget: { key },
        }),
      );
      const operation = await this.waitFor(instance.node.agentUrl, row.id, (progress) =>
        this.prisma.export.update({ where: { id: row.id }, data: { progress } }),
      );
      if (operation.status !== 'completed') {
        await this.storage.store.delete(key).catch(() => undefined);
        await fail(operation.error ?? 'The export failed');
        return;
      }
      await this.prisma.export.update({
        where: { id: row.id },
        data: {
          status: JobStatus.COMPLETED,
          progress: null,
          storageKey: key,
          sizeBytes: BigInt(operation.sizeBytes ?? 0),
          checksumSha256: operation.checksumSha256 ?? null,
          encryptionKeyId: operation.encryptionKeyId ?? null,
          finishedAt: new Date(),
        },
      });
    } catch (error) {
      await this.storage.store.delete(key).catch(() => undefined);
      await fail(this.messageOf(error));
    }
  }

  // --- restore ----------------------------------------------------------------------------------

  /**
   * Waits for the new project to be ACTIVE, marks it RESTORING, has the agent load the backup
   * into it, and then activates it, or marks it FAILED with the reason. The source project is
   * only ever read.
   */
  async runRestore(restoreId: string): Promise<void> {
    const restore = await this.prisma.restoreJob.findUnique({
      where: { id: restoreId },
      include: {
        backup: true,
        sourceProject: true,
        targetProject: { include: { instance: { include: { node: true } } } },
      },
    });
    if (
      !restore ||
      (restore.status !== JobStatus.PENDING && restore.status !== JobStatus.RUNNING)
    ) {
      return;
    }
    const target = restore.targetProject;
    const setProgress = (progress: string) =>
      this.prisma.restoreJob.update({ where: { id: restore.id }, data: { progress } });
    const fail = async (message: string) => {
      await this.prisma.restoreJob.update({
        where: { id: restore.id },
        data: {
          status: JobStatus.FAILED,
          errorMessage: message,
          progress: null,
          finishedAt: new Date(),
        },
      });
      if (target) {
        await this.state.transition(target.id, ProjectStatus.FAILED, {
          statusMessage: `Restore failed: ${message}`,
        });
      }
      await this.audit.record({
        action: 'backup.restore_failed',
        actorUserId: restore.createdById,
        organizationId: restore.sourceProject.organizationId,
        targetType: 'project',
        targetId: restore.sourceProjectId,
        metadata: { backupId: restore.backupId, restoreId: restore.id, reason: message },
        ctx: SYSTEM,
      });
    };
    if (!target) return fail('The new project is missing');

    await this.prisma.restoreJob.update({
      where: { id: restore.id },
      data: { status: JobStatus.RUNNING, progress: 'Waiting for the new project to be created' },
    });
    try {
      // 1. The new project must be provisioned first, through the normal flow.
      const deadline = Date.now() + 20 * 60_000;
      let current = target;
      while (
        current.status !== ProjectStatus.ACTIVE &&
        current.status !== ProjectStatus.RESTORING
      ) {
        if (
          current.status === ProjectStatus.FAILED ||
          current.status === ProjectStatus.DELETING ||
          current.status === ProjectStatus.DELETED
        ) {
          return fail('The new project could not be created');
        }
        if (Date.now() > deadline) return fail('The new project took too long to create');
        await sleep(Math.min(this.pollMs * 2, 3000));
        current = (await this.prisma.project.findUniqueOrThrow({
          where: { id: target.id },
          include: { instance: { include: { node: true } } },
        })) as typeof target;
      }
      const instance = current.instance;
      if (!instance || !restore.backup.storageKey || !restore.backup.checksumSha256) {
        return fail('The backup is not available');
      }

      // 2. From here the project is RESTORING: nobody should use it half filled.
      if (
        current.status !== ProjectStatus.RESTORING &&
        !(await this.state.transition(target.id, ProjectStatus.RESTORING, {
          statusMessage: 'Restoring a backup',
        }))
      ) {
        return fail('The new project changed while the restore was starting');
      }
      await this.routes.syncNode(instance.nodeId).catch(() => undefined);
      await setProgress('Restoring the data');

      // 3. The agent loads it into this NEW, empty instance.
      await this.startWhenFree(() =>
        this.agent.startRestore(instance.node.agentUrl, instance.id, {
          backupId: restore.backupId,
          format: restore.backup.format,
          downloadFrom: {
            key: restore.backup.storageKey!,
            checksumSha256: restore.backup.checksumSha256!,
          },
          targetInstance: instance.id,
        }),
      );
      const operation = await this.waitFor(
        instance.node.agentUrl,
        `restore-${instance.id}`,
        async (progress) => {
          await setProgress(progress);
          await this.prisma.project.updateMany({
            where: { id: target.id, status: ProjectStatus.RESTORING },
            data: { statusMessage: progress },
          });
        },
      );
      if (operation.status !== 'completed') return fail(operation.error ?? 'The restore failed');

      await this.state.transition(target.id, ProjectStatus.ACTIVE, { statusMessage: null });
      await this.routes.syncNode(instance.nodeId).catch(() => undefined);
      await this.prisma.restoreJob.update({
        where: { id: restore.id },
        data: { status: JobStatus.COMPLETED, progress: null, finishedAt: new Date() },
      });
      await this.audit.record({
        action: 'backup.restore_completed',
        actorUserId: restore.createdById,
        organizationId: restore.sourceProject.organizationId,
        targetType: 'project',
        targetId: restore.sourceProjectId,
        metadata: { backupId: restore.backupId, restoreId: restore.id, newProjectId: target.id },
        ctx: SYSTEM,
      });
    } catch (error) {
      await fail(this.messageOf(error));
    }
  }

  // --- scheduler and cleanup --------------------------------------------------------------------------

  /**
   * Enqueues the scheduled backups that are due. Safe across API instances: a schedule slot is
   * claimed with a compare-and-set on `nextRunAt`, so exactly one instance creates the backup.
   */
  async schedulerTick(now: Date = new Date()): Promise<number> {
    const due = await this.prisma.backupSchedule.findMany({
      where: { enabled: true, nextRunAt: { lte: now } },
      include: { project: true },
      take: 100,
    });
    let created = 0;
    for (const schedule of due) {
      const claimed = await this.prisma.backupSchedule.updateMany({
        where: { id: schedule.id, nextRunAt: schedule.nextRunAt },
        data: { nextRunAt: computeNextRun(schedule.preset, schedule.hourUtc, now), lastRunAt: now },
      });
      if (claimed.count !== 1) continue; // another scheduler took this slot
      const { project } = schedule;
      if (project.status !== ProjectStatus.ACTIVE) continue;
      const stored = await this.prisma.backup.count({
        where: {
          projectId: project.id,
          trigger: { not: BackupTrigger.PRE_DELETE },
          status: { in: [JobStatus.PENDING, JobStatus.RUNNING, JobStatus.COMPLETED] },
        },
      });
      if (stored >= BACKUP_LIMITS.maxPerProject) {
        this.logger.warn(
          `Scheduled backup skipped for project ${project.id}: backup limit reached`,
        );
        continue;
      }
      const backup = await this.prisma.backup.create({
        data: {
          projectId: project.id,
          type: 'FULL',
          format: 'CUSTOM',
          trigger: BackupTrigger.SCHEDULED,
          postgresVersion: project.postgresVersion,
          expiresAt: new Date(now.getTime() + schedule.retentionDays * 86_400_000),
        },
      });
      await this.audit.record({
        action: 'backup.created',
        organizationId: project.organizationId,
        targetType: 'project',
        targetId: project.id,
        metadata: {
          projectId: project.id,
          name: project.name,
          ref: project.ref,
          backupId: backup.id,
          trigger: 'SCHEDULED',
        },
        ctx: SYSTEM,
      });
      await this.queue.enqueue('backup', backup.id);
      created++;
    }
    return created;
  }

  /** Retention, 24 hour export expiry, stuck jobs and abandoned temporary objects. */
  async cleanup(
    now: Date = new Date(),
  ): Promise<{ backups: number; exports: number; stuck: number; temp: number }> {
    let backups = 0;
    const expired = await this.prisma.backup.findMany({
      where: {
        status: JobStatus.COMPLETED,
        expiresAt: { lt: now },
        transfer: {
          isNot: {
            status: { in: ['PENDING', 'PREPARING', 'COPYING', 'VERIFYING', 'DELETING_SOURCE'] },
          },
        },
      },
      include: { project: true },
      take: 200,
    });
    for (const backup of expired) {
      try {
        if (backup.storageKey) await this.storage.store.delete(backup.storageKey);
        await this.prisma.backup.update({
          where: { id: backup.id },
          data: { status: JobStatus.DELETED, storageKey: null },
        });
        await this.record('backup.deleted', backup, { reason: 'expired' });
        backups++;
      } catch (error) {
        this.logger.warn(`Could not delete expired backup ${backup.id}: ${(error as Error).name}`);
      }
    }

    let exports = 0;
    const oldExports = await this.prisma.export.findMany({
      where: { status: { in: [JobStatus.COMPLETED, JobStatus.FAILED] }, expiresAt: { lt: now } },
      take: 200,
    });
    for (const row of oldExports) {
      try {
        if (row.storageKey) await this.storage.store.delete(row.storageKey);
        await this.prisma.export.update({
          where: { id: row.id },
          data: { status: JobStatus.DELETED, storageKey: null },
        });
        exports++;
      } catch (error) {
        this.logger.warn(`Could not delete expired export ${row.id}: ${(error as Error).name}`);
      }
    }

    // Jobs that never finished (a crashed worker or agent) must not look busy forever.
    const stuck = await this.failStuck(now, false);

    const temp = await this.storage.store.sweepTemp(60 * 60_000, now.getTime()).catch(() => 0);
    return { backups, exports, stuck, temp };
  }

  /**
   * Marks backups, exports and restores that cannot finish as FAILED with a clear message:
   * running longer than BACKUP_STUCK_AFTER_MINUTES, or (with `verifyAgent`, used at startup)
   * RUNNING while the agent no longer knows the operation, as after an agent restart.
   */
  async failStuck(now: Date = new Date(), verifyAgent = false): Promise<number> {
    const minutes = this.config.get('BACKUP_STUCK_AFTER_MINUTES', { infer: true }) as number;
    const tooOld = new Date(now.getTime() - minutes * 60_000);
    const settleBefore = new Date(now.getTime() - 2 * 60_000);
    const unfinished = { in: [JobStatus.PENDING, JobStatus.RUNNING] };
    const timedOut = `The operation did not finish within ${minutes} minutes and was stopped`;
    const lost = 'The database host no longer has this operation (it restarted); please try again';
    let failed = 0;

    const lostAtAgent = async (agentUrl: string | undefined, operationId: string) => {
      if (!verifyAgent || !agentUrl) return false;
      try {
        await this.agent.operation(agentUrl, operationId);
        return false;
      } catch (error) {
        return error instanceof AgentRequestError && error.status === 404;
      }
    };
    const verdict = async (
      row: { createdAt: Date; status: JobStatus },
      agentUrl: string | undefined,
      operationId: string,
    ) => {
      if (row.createdAt < tooOld) return timedOut;
      if (row.status === JobStatus.RUNNING && row.createdAt < settleBefore) {
        if (await lostAtAgent(agentUrl, operationId)) return lost;
      }
      return null;
    };
    const failData = (message: string) => ({
      status: JobStatus.FAILED,
      errorMessage: message,
      progress: null,
      finishedAt: now,
    });

    const backups = await this.prisma.backup.findMany({
      where: { status: unfinished },
      include: { project: { include: { instance: { include: { node: true } } } } },
    });
    for (const row of backups) {
      const message = await verdict(row, row.project.instance?.node.agentUrl, row.id);
      if (!message) continue;
      const updated = await this.prisma.backup.updateMany({
        where: { id: row.id, status: unfinished },
        data: { ...failData(message), storageKey: null },
      });
      if (updated.count) {
        failed++;
        await this.record('backup.failed', row, { reason: message });
      }
    }

    const exportRows = await this.prisma.export.findMany({
      where: { status: unfinished },
      include: { project: { include: { instance: { include: { node: true } } } } },
    });
    for (const row of exportRows) {
      const message = await verdict(row, row.project.instance?.node.agentUrl, row.id);
      if (!message) continue;
      failed += (
        await this.prisma.export.updateMany({
          where: { id: row.id, status: unfinished },
          data: failData(message),
        })
      ).count;
    }

    const restores = await this.prisma.restoreJob.findMany({
      where: { status: unfinished },
      include: {
        sourceProject: true,
        targetProject: { include: { instance: { include: { node: true } } } },
      },
    });
    for (const row of restores) {
      const target = row.targetProject;
      const message = await verdict(
        row,
        target?.instance?.node.agentUrl,
        `restore-${target?.instance?.id ?? ''}`,
      );
      if (!message) continue;
      const updated = await this.prisma.restoreJob.updateMany({
        where: { id: row.id, status: unfinished },
        data: failData(message),
      });
      if (!updated.count) continue;
      failed++;
      if (target) {
        await this.state.transition(target.id, ProjectStatus.FAILED, {
          statusMessage: `Restore failed: ${message}`,
        });
      }
      await this.audit.record({
        action: 'backup.restore_failed',
        actorUserId: row.createdById,
        organizationId: row.sourceProject.organizationId,
        targetType: 'project',
        targetId: row.sourceProjectId,
        metadata: { backupId: row.backupId, restoreId: row.id, reason: message },
        ctx: SYSTEM,
      });
    }
    return failed;
  }

  // --- helpers ------------------------------------------------------------------------------------------

  /** The agent allows one backup per database and two per node: wait a little when it is busy. */
  private async startWhenFree(start: () => Promise<unknown>): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await start();
        return;
      } catch (error) {
        const busy = error instanceof AgentRequestError && error.status === 429;
        if (!busy || attempt >= 24) throw error;
        await sleep(this.busyRetryMs);
      }
    }
  }

  private async waitFor(
    agentUrl: string,
    operationId: string,
    onProgress: (message: string) => Promise<unknown>,
  ): Promise<AgentOperation> {
    const deadline = Date.now() + SIX_HOURS_MS;
    let last = '';
    let unreachable = 0;
    while (Date.now() < deadline) {
      let operation: AgentOperation;
      try {
        operation = await this.agent.operation(agentUrl, operationId);
        unreachable = 0;
      } catch (error) {
        if (error instanceof AgentRequestError && error.status === 404) {
          throw new JobFailure('The database host restarted during the operation');
        }
        if (++unreachable > 20) throw error;
        await sleep(this.pollMs);
        continue;
      }
      if (operation.status !== 'running') return operation;
      if (operation.progress !== last) {
        last = operation.progress;
        await onProgress(last).catch(() => undefined);
      }
      await sleep(this.pollMs);
    }
    throw new JobFailure('The operation took too long');
  }

  private messageOf(error: unknown): string {
    if (error instanceof JobFailure) return error.message;
    if (error instanceof OperationLost) return 'The database host lost track of the operation';
    if (error instanceof AgentRequestError) return error.message;
    return 'The operation failed unexpectedly';
  }

  private record(
    action: AuditAction,
    backup: {
      id: string;
      trigger?: string;
      project: { id: string; organizationId: string; name: string; ref: string };
      createdById?: string | null;
    },
    extra: Record<string, string | number | boolean | null> = {},
  ) {
    return this.audit.record({
      action,
      actorUserId: backup.createdById ?? null,
      organizationId: backup.project.organizationId,
      targetType: 'project',
      targetId: backup.project.id,
      metadata: {
        projectId: backup.project.id,
        name: backup.project.name,
        ref: backup.project.ref,
        backupId: backup.id,
        ...(backup.trigger ? { trigger: backup.trigger } : {}),
        ...extra,
      },
      ctx: SYSTEM,
    });
  }
}
