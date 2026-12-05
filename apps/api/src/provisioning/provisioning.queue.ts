import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import type { Env } from '../config/env.schema';
import {
  JobActor,
  PROVISIONING_JOB_OPTIONS,
  PROVISIONING_OPTIONS,
  type ProvisioningOptions,
  PROVISIONING_QUEUE,
  provisioningJobId,
  ProvisioningJobData,
  ProvisioningJobName,
  RECONCILE_INTERVAL_MS,
  RECONCILE_JOB,
} from './provisioning.constants';

/** Producer side of the "provisioning" queue (BullMQ on the existing Redis). */
@Injectable()
export class ProvisioningQueue implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(ProvisioningQueue.name);
  readonly queue: Queue<ProvisioningJobData>;

  constructor(
    config: ConfigService<Env, true>,
    @Inject(PROVISIONING_OPTIONS) private readonly options: ProvisioningOptions,
  ) {
    this.queue = new Queue<ProvisioningJobData>(PROVISIONING_QUEUE, {
      prefix: options.prefix,
      connection: { url: config.get('REDIS_URL', { infer: true }), maxRetriesPerRequest: null },
    });
  }

  /** Registers the reconciler: one repeatable job every minute, shared by all API instances. */
  async onModuleInit(): Promise<void> {
    if (!this.options.scheduleReconciler) return;
    await this.queue.upsertJobScheduler(
      RECONCILE_JOB,
      { every: RECONCILE_INTERVAL_MS },
      { name: RECONCILE_JOB, opts: { removeOnComplete: true, removeOnFail: true } },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }

  async enqueue(
    name: ProvisioningJobName,
    projectId: string,
    actor?: JobActor,
    finalBackupId?: string,
  ): Promise<void> {
    await this.queue.add(
      name,
      { projectId, ...(actor ? { actor } : {}), ...(finalBackupId ? { finalBackupId } : {}) },
      {
        ...PROVISIONING_JOB_OPTIONS,
        jobId: provisioningJobId(name, projectId),
      },
    );
  }

  /**
   * Enqueues without failing the caller. If Redis is briefly unavailable the project keeps its
   * status, and the reconciler enqueues the job on its next run.
   */
  async enqueueSafely(
    name: ProvisioningJobName,
    projectId: string,
    actor?: JobActor,
    finalBackupId?: string,
  ) {
    try {
      await this.enqueue(name, projectId, actor, finalBackupId);
    } catch (error) {
      this.logger.error(
        `Could not enqueue ${name} for project ${projectId}: ${(error as Error).message}`,
      );
    }
  }
}
