import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, Worker } from 'bullmq';
import type { Env } from '../config/env.schema';
import {
  PROVISIONING_OPTIONS,
  PROVISIONING_QUEUE,
  ProvisioningJobData,
  type ProvisioningOptions,
  RECONCILE_JOB,
} from './provisioning.constants';
import { JobAttempt, ProvisioningService, safeFailureMessage } from './provisioning.service';

const SYSTEM = { userId: null, ip: null, userAgent: null };

/** Consumer of the "provisioning" queue. Runs inside the API process. */
@Injectable()
export class ProvisioningWorker implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(ProvisioningWorker.name);
  private worker?: Worker<ProvisioningJobData>;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly provisioning: ProvisioningService,
    @Inject(PROVISIONING_OPTIONS) private readonly options: ProvisioningOptions,
  ) {}

  onModuleInit(): void {
    this.worker = new Worker<ProvisioningJobData>(PROVISIONING_QUEUE, (job) => this.process(job), {
      connection: {
        url: this.config.get('REDIS_URL', { infer: true }),
        maxRetriesPerRequest: null,
      },
      prefix: this.options.prefix,
      concurrency: 4,
    });
    this.worker.on('failed', (job, error) => {
      // Only the safe message: driver errors could in theory carry details we do not log.
      this.logger.warn(
        `Job ${job?.name ?? '?'} ${job?.id ?? ''} failed (attempt ${job?.attemptsMade ?? '?'}): ${safeFailureMessage(error)}`,
      );
    });
    this.worker.on('error', (error) => this.logger.error(`Worker error: ${error.message}`));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }

  async process(job: Job<ProvisioningJobData>): Promise<void> {
    const attempt: JobAttempt = {
      attemptsMade: job.attemptsMade,
      maxAttempts: job.opts.attempts ?? 1,
    };
    const { projectId, actor = SYSTEM, finalBackupId } = job.data;
    switch (job.name) {
      case 'provision':
        return this.provisioning.provision(projectId, attempt);
      case 'deprovision':
        return this.provisioning.deprovision(projectId, attempt, finalBackupId);
      case 'pause':
        return this.provisioning.pause(projectId, actor, attempt);
      case 'resume':
        return this.provisioning.resume(projectId, actor, attempt);
      case RECONCILE_JOB:
        return this.provisioning.reconcile();
      default:
        this.logger.warn(`Ignoring unknown job ${job.name}`);
    }
  }
}
