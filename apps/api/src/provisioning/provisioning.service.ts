import { runQuotaReconcile } from '../projects/quota-hook';
import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { PROJECT_TIER_RESOURCES, type AgentInstanceStatus } from '@pg-pilot/types';
import { runFinalBackup } from './final-backup-hook';
import { runDataApiCleanup, runDataApiReconcile } from './project-dataapi-hook';
import { runProjectStorageCleanup } from './project-storage-hook';
import { AgentClient, AgentRequestError } from '../agent/agent-client';
import { AuditService } from '../audit/audit.service';
import { Prisma, ProjectStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { isUniqueViolation } from '../prisma/transactions';
import { SecretBox } from '../secrets/secret-box';
import { generateCredentials } from './credentials';
import { ProjectSecretsService } from './project-secrets.service';
import { ProjectStateService } from './project-state.service';
import {
  DRIFT_PREFIX,
  JobActor,
  MISSING_DRIFT,
  PASSWORD_CHECK_EVERY_MS,
  PASSWORD_DRIFT,
} from './provisioning.constants';
import { ProvisioningQueue } from './provisioning.queue';
import { RouteSyncService } from './route-sync.service';

/** Where a job is in its retry budget. attemptsMade counts the attempts that already failed. */
export interface JobAttempt {
  attemptsMade: number;
  maxAttempts: number;
}

/** A failure with a message that is safe to store on the project and show to users. */
export class ProvisioningError extends Error {
  override name = 'ProvisioningError';
}

const SYSTEM_ACTOR: JobActor = { userId: null, ip: null, userAgent: null };
const MAX_STATUS_MESSAGE = 200;

const withInstance = { instance: { include: { node: true } } } as const;
type ProjectWithInstance = Prisma.ProjectGetPayload<{ include: typeof withInstance }>;
type InstanceWithNode = NonNullable<ProjectWithInstance['instance']>;

/** Never the raw error: only agent messages (secret-free by contract) or fixed texts. */
export function safeFailureMessage(error: unknown): string {
  const message =
    error instanceof AgentRequestError || error instanceof ProvisioningError
      ? error.message
      : 'Unexpected error';
  return message.slice(0, MAX_STATUS_MESSAGE);
}

const isLastAttempt = ({ attemptsMade, maxAttempts }: JobAttempt) =>
  attemptsMade + 1 >= maxAttempts;

/**
 * What the provisioning worker does for each job. Every method can run again after a crash
 * at any point: it re-reads the project, skips work that no longer applies, and relies on the
 * agent's idempotent operations.
 */
@Injectable()
export class ProvisioningService {
  private readonly logger = new Logger(ProvisioningService.name);
  private readonly passwordChecked = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentClient,
    private readonly secrets: SecretBox,
    private readonly state: ProjectStateService,
    private readonly audit: AuditService,
    private readonly queue: ProvisioningQueue,
    private readonly routes: RouteSyncService,
    private readonly projectSecrets: ProjectSecretsService,
  ) {}

  /** PENDING -> PROVISIONING -> ACTIVE, or FAILED (with cleanup) after the last attempt. */
  async provision(projectId: string, attempt: JobAttempt): Promise<void> {
    const project = await this.load(projectId);
    if (!project) return;
    if (project.status === ProjectStatus.PENDING) {
      const started = await this.state.transition(projectId, ProjectStatus.PROVISIONING, {
        statusMessage: 'Provisioning database',
      });
      if (!started) return;
    } else if (project.status !== ProjectStatus.PROVISIONING) {
      return; // Deleted, retried or finished in the meantime.
    }

    try {
      const instance = project.instance ?? (await this.createInstance(project));
      const password = this.secrets.open(
        { ciphertext: instance.passwordCiphertext, keyId: instance.passwordKeyId },
        projectId,
      );
      const created = await this.agent.ensureInstance(instance.node.agentUrl, instance.id, {
        kind: instance.kind,
        postgresVersion: instance.postgresVersion,
        databaseName: instance.databaseName,
        roleName: instance.roleName,
        password,
        cpuLimit: Number(instance.cpuLimit),
        memoryLimitMb: instance.memoryLimitMb,
        maxConnections: instance.maxConnections,
      });
      const verified = await this.agent.getInstance(instance.node.agentUrl, instance.id);
      if (verified.status !== 'RUNNING') {
        throw new ProvisioningError(`The database reported ${verified.status} after creation`);
      }

      await this.prisma.projectInstance.update({
        where: { id: instance.id },
        data: {
          host: created.host ?? instance.host,
          port: created.port ?? instance.port,
          containerName: created.containerName ?? null,
          volumeName: created.volumeName ?? null,
        },
      });
      // API-key secret and pooler route exist before the project is announced as ACTIVE.
      await this.projectSecrets.ensure(projectId);
      await this.routes.syncNode(instance.nodeId, [projectId]);
      // A restore target is filled before anyone can reach it: RESTORING, never an empty ACTIVE.
      const restoring = await this.prisma.restoreJob.findFirst({
        where: { targetProjectId: projectId, status: { in: ['PENDING', 'RUNNING'] } },
        select: { id: true },
      });
      if (
        restoring
          ? await this.state.transition(projectId, ProjectStatus.RESTORING, {
              statusMessage: 'Waiting to restore a backup',
            })
          : await this.state.transition(projectId, ProjectStatus.ACTIVE, { statusMessage: null })
      ) {
        await this.record('project.provisioned', project, SYSTEM_ACTOR, {
          kind: instance.kind,
          postgresVersion: instance.postgresVersion,
          node: instance.node.name,
        });
      }
    } catch (error) {
      const reason = safeFailureMessage(error);
      if (!isLastAttempt(attempt)) {
        await this.setMessage(
          projectId,
          ProjectStatus.PROVISIONING,
          `Attempt ${attempt.attemptsMade + 1} failed (${reason}); retrying`,
        );
        throw error;
      }
      await this.cleanUpFailedInstance(projectId);
      if (
        await this.state.transition(projectId, ProjectStatus.FAILED, {
          statusMessage: `Provisioning failed: ${reason}`.slice(0, MAX_STATUS_MESSAGE),
        })
      ) {
        await this.record('project.provision_failed', project, SYSTEM_ACTOR, { reason });
      }
      throw error;
    }
  }

  /** DELETING -> DELETED once the agent confirms everything is gone. Failures stay DELETING. */
  async deprovision(projectId: string, attempt: JobAttempt, finalBackupId?: string): Promise<void> {
    const project = await this.load(projectId);
    if (!project || project.status !== ProjectStatus.DELETING) return;

    // The user asked to keep a last backup: take it while the database still exists. A failure
    // is recorded on the backup, and the deletion the user asked for still goes ahead.
    if (finalBackupId) {
      await runFinalBackup(finalBackupId).catch((error: Error) =>
        this.logger.warn(`Final backup failed: ${safeFailureMessage(error)}`),
      );
    }

    try {
      // Buckets, objects and keys go first, confirmed by the agent; a failure retries the job.
      await runProjectStorageCleanup(projectId);
      // PostgREST, its roles and the realtime triggers go before the database does.
      await runDataApiCleanup(projectId);
      if (project.instance) {
        // The project is DELETING, so this sync removes its route before any resource goes.
        await this.routes.syncNode(project.instance.nodeId);
        await this.agent.deleteInstance(project.instance.node.agentUrl, project.instance.id);
        await this.prisma.projectInstance.deleteMany({ where: { id: project.instance.id } });
      }
      await this.state.transition(projectId, ProjectStatus.DELETED, {
        statusMessage: null,
        deletedAt: new Date(),
      });
    } catch (error) {
      const reason = safeFailureMessage(error);
      await this.setMessage(
        projectId,
        ProjectStatus.DELETING,
        `Deletion failed (${reason}); retrying`,
      );
      await this.record('project.delete_failed', project, SYSTEM_ACTOR, {
        reason,
        attempt: attempt.attemptsMade + 1,
      });
      throw error;
    }
  }

  /** ACTIVE -> PAUSED after the agent confirms the instance refuses connections. */
  async pause(projectId: string, actor: JobActor, attempt: JobAttempt): Promise<void> {
    await this.toggle(projectId, actor, attempt, {
      from: ProjectStatus.ACTIVE,
      to: ProjectStatus.PAUSED,
      expect: 'STOPPED',
      verb: 'Pause',
      action: 'project.paused',
      call: (url, id) => this.agent.stopInstance(url, id),
    });
  }

  /** PAUSED -> ACTIVE after the agent confirms the instance answers again. */
  async resume(projectId: string, actor: JobActor, attempt: JobAttempt): Promise<void> {
    await this.toggle(projectId, actor, attempt, {
      from: ProjectStatus.PAUSED,
      to: ProjectStatus.ACTIVE,
      expect: 'RUNNING',
      verb: 'Resume',
      action: 'project.resumed',
      call: (url, id) => this.agent.startInstance(url, id),
    });
  }

  /**
   * Runs every minute: refreshes node heartbeats, compares ACTIVE/PAUSED projects with what the
   * agent reports (drift goes into statusMessage, nothing is ever deleted), and re-enqueues
   * work for projects whose job was lost.
   */
  async reconcile(): Promise<void> {
    for (const node of await this.prisma.node.findMany()) {
      let reachable = false;
      try {
        reachable = (await this.agent.capacity(node.agentUrl)).dockerReachable;
      } catch {
        reachable = false;
      }
      await this.prisma.node.update({
        where: { id: node.id },
        data: {
          ...(reachable ? { lastHeartbeatAt: new Date() } : {}),
          status: node.status === 'DRAINING' ? 'DRAINING' : reachable ? 'ONLINE' : 'OFFLINE',
        },
      });
    }

    await runQuotaReconcile().catch(() => undefined);
    await this.reconcileRoutes();
    await runDataApiReconcile().catch((error: Error) =>
      this.logger.warn(`Data API reconcile failed: ${error.name}`),
    );

    const running = await this.prisma.project.findMany({
      where: { status: { in: [ProjectStatus.ACTIVE, ProjectStatus.PAUSED] }, deletedAt: null },
      include: withInstance,
    });
    for (const project of running) await this.checkDrift(project);

    const unfinished = await this.prisma.project.findMany({
      where: {
        status: { in: [ProjectStatus.PENDING, ProjectStatus.PROVISIONING, ProjectStatus.DELETING] },
      },
      select: { id: true, status: true },
    });
    for (const project of unfinished) {
      await this.queue.enqueueSafely(
        project.status === ProjectStatus.DELETING ? 'deprovision' : 'provision',
        project.id,
      );
    }
  }

  /** Pushes routes to any node whose applied routes hash differs (also recovers agent restarts). */
  private async reconcileRoutes(): Promise<void> {
    for (const node of await this.prisma.node.findMany({ where: { status: 'ONLINE' } })) {
      try {
        const [state, desired] = await Promise.all([
          this.agent.poolerState(node.agentUrl),
          this.routes.desiredHash(node.id),
        ]);
        if (state.routesHash !== desired) {
          this.logger.warn(`Pooler routes on ${node.name} differ from the desired state; syncing`);
          await this.routes.syncNode(node.id);
        }
      } catch (error) {
        this.logger.warn(`Pooler route check on ${node.name} failed: ${safeFailureMessage(error)}`);
      }
    }
  }

  private async checkDrift(project: ProjectWithInstance): Promise<void> {
    const expected: AgentInstanceStatus =
      project.status === ProjectStatus.ACTIVE ? 'RUNNING' : 'STOPPED';
    let observed: string = 'MISSING';
    if (project.instance) {
      try {
        observed = (
          await this.agent.getInstance(project.instance.node.agentUrl, project.instance.id)
        ).status;
      } catch {
        observed = 'UNREACHABLE';
      }
    }
    let drift: string | null = null;
    if (observed === 'MISSING') {
      drift = MISSING_DRIFT;
    } else if (observed !== expected) {
      drift = `${DRIFT_PREFIX} expected ${expected}, agent reports ${observed}`;
    } else if (observed === 'RUNNING' && project.instance) {
      drift = await this.checkPassword(project);
    }
    const current = project.statusMessage;
    // Only touch messages the reconciler owns (none, or an earlier drift note).
    if (current !== null && !current.startsWith(DRIFT_PREFIX)) return;
    if (current === drift) return;
    if (drift) {
      this.logger.warn(`Project ${project.id}: ${drift}`);
      await this.record(
        drift === MISSING_DRIFT
          ? 'project.instance_missing'
          : drift === PASSWORD_DRIFT
            ? 'project.password_mismatch'
            : 'project.drift_detected',
        project,
        SYSTEM_ACTOR,
        { observed },
      );
    }
    await this.setMessage(project.id, project.status, drift);
  }

  /**
   * Whether the stored password still authenticates, asked of the agent (not the pooler).
   * A session that runs SET ROLE NONE can still ALTER ROLE ... PASSWORD despite the guard;
   * this check is the safety net. Only an authentication failure counts: a busy or
   * unreachable database is not a mismatch.
   */
  private async checkPassword(project: ProjectWithInstance): Promise<string | null> {
    const instance = project.instance!;
    const flagged = project.statusMessage === PASSWORD_DRIFT;
    const last = this.passwordChecked.get(project.id) ?? 0;
    if (!flagged && Date.now() - last < PASSWORD_CHECK_EVERY_MS) return null;
    this.passwordChecked.set(project.id, Date.now());
    try {
      const password = this.secrets.open(
        { ciphertext: instance.passwordCiphertext, keyId: instance.passwordKeyId },
        project.id,
      );
      const response = await this.agent.runQuery(instance.node.agentUrl, instance.id, {
        sql: 'SELECT 1',
        mode: 'read',
        timeoutMs: 5000,
        maxRows: 1,
        maxBytes: 1024,
        queryId: randomUUID(),
        database: instance.databaseName,
        role: instance.roleName,
        password,
      });
      return response.error?.code === '28P01' || response.error?.code === '28000'
        ? PASSWORD_DRIFT
        : null;
    } catch {
      return null;
    }
  }

  private async toggle(
    projectId: string,
    actor: JobActor,
    attempt: JobAttempt,
    step: {
      from: ProjectStatus;
      to: ProjectStatus;
      expect: AgentInstanceStatus;
      verb: string;
      action: 'project.paused' | 'project.resumed';
      call: (agentUrl: string, id: string) => Promise<{ status: AgentInstanceStatus }>;
    },
  ): Promise<void> {
    const project = await this.load(projectId);
    if (!project || project.status !== step.from) return;
    try {
      if (!project.instance) throw new ProvisioningError('The project has no database instance');
      const result = await step.call(project.instance.node.agentUrl, project.instance.id);
      if (result.status !== step.expect) {
        throw new ProvisioningError(`The database reported ${result.status}`);
      }
      if (await this.state.transition(projectId, step.to, { statusMessage: null })) {
        await this.record(step.action, project, actor, {});
        await this.routes.syncNode(project.instance.nodeId);
      }
    } catch (error) {
      if (isLastAttempt(attempt)) {
        await this.setMessage(
          projectId,
          step.from,
          `${step.verb} failed: ${safeFailureMessage(error)}`,
        );
      }
      throw error;
    }
  }

  /** Picks the ONLINE node with the fewest instances that is below its capacity. */
  private async pickNode() {
    const nodes = await this.prisma.node.findMany({
      where: { status: 'ONLINE' },
      include: { _count: { select: { instances: true } } },
      orderBy: { name: 'asc' },
    });
    return nodes
      .filter((node) => node._count.instances < node.maxProjects)
      .sort((a, b) => a._count.instances - b._count.instances)[0];
  }

  /** Records names, limits and the encrypted password before calling the agent. */
  private async createInstance(project: ProjectWithInstance): Promise<InstanceWithNode> {
    const node = await this.pickNode();
    if (!node) throw new ProvisioningError('No database node has capacity right now');
    const resources = PROJECT_TIER_RESOURCES[project.tier];
    const credentials = generateCredentials();
    const sealed = this.secrets.seal(credentials.password, project.id);
    try {
      return await this.prisma.projectInstance.create({
        data: {
          projectId: project.id,
          nodeId: node.id,
          kind: resources.kind,
          host: '',
          port: 0,
          databaseName: credentials.databaseName,
          roleName: credentials.roleName,
          passwordCiphertext: sealed.ciphertext,
          passwordKeyId: sealed.keyId,
          postgresVersion: project.postgresVersion,
          cpuLimit: resources.cpuLimit,
          memoryLimitMb: resources.memoryLimitMb,
          maxConnections: resources.maxConnections,
        },
        include: { node: true },
      });
    } catch (error) {
      // A concurrent run of the same job created it first: use that one.
      if (!isUniqueViolation(error)) throw error;
      return this.prisma.projectInstance.findUniqueOrThrow({
        where: { projectId: project.id },
        include: { node: true },
      });
    }
  }

  /** Best effort: remove whatever the agent created, then forget the instance. */
  private async cleanUpFailedInstance(projectId: string): Promise<void> {
    const instance = await this.prisma.projectInstance.findUnique({
      where: { projectId },
      include: { node: true },
    });
    if (!instance) return;
    try {
      await this.agent.deleteInstance(instance.node.agentUrl, instance.id);
      await this.prisma.projectInstance.deleteMany({ where: { id: instance.id } });
    } catch (error) {
      // Kept, so deleting the project later removes it.
      this.logger.warn(`Cleanup of failed instance ${instance.id}: ${safeFailureMessage(error)}`);
    }
  }

  private load(projectId: string): Promise<ProjectWithInstance | null> {
    return this.prisma.project.findUnique({ where: { id: projectId }, include: withInstance });
  }

  /** Updates statusMessage only while the project is still in the given status. */
  private async setMessage(projectId: string, status: ProjectStatus, message: string | null) {
    await this.prisma.project.updateMany({
      where: { id: projectId, status },
      data: { statusMessage: message === null ? null : message.slice(0, MAX_STATUS_MESSAGE) },
    });
  }

  private record(
    action: Parameters<AuditService['record']>[0]['action'],
    project: { id: string; organizationId: string; name: string },
    actor: JobActor,
    metadata: Record<string, string | number | null>,
  ) {
    return this.audit.record({
      action,
      actorUserId: actor.userId,
      organizationId: project.organizationId,
      targetType: 'project',
      targetId: project.id,
      metadata: { projectId: project.id, name: project.name, ...metadata },
      ctx: { ip: actor.ip, userAgent: actor.userAgent },
    });
  }
}
