import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, Worker } from 'bullmq';
import type { Env } from '../config/env.schema';
import { BackupJobs } from './backup-jobs.service';
import {
  BACKUPS_OPTIONS,
  BACKUPS_QUEUE,
  CLEANUP_JOB,
  SCHEDULER_JOB,
  type BackupJobData,
  type BackupsOptions,
} from './backups.constants';

/** Consumer of the "backups" queue. Runs inside the API process. */
@Injectable()
export class BackupsWorker implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(BackupsWorker.name);
  private worker?: Worker<BackupJobData>;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly jobs: BackupJobs,
    @Inject(BACKUPS_OPTIONS) private readonly options: BackupsOptions,
  ) {}

  onModuleInit(): void {
    this.worker = new Worker<BackupJobData>(BACKUPS_QUEUE, (job) => this.process(job), {
      connection: {
        url: this.config.get('REDIS_URL', { infer: true }),
        maxRetriesPerRequest: null,
      },
      prefix: this.options.prefix,
      concurrency: 4,
      // Backups can run for hours; the lock is renewed while this process is alive.
      lockDuration: 120_000,
    });
    this.worker.on('failed', (job, error) =>
      this.logger.warn(`Job ${job?.name ?? '?'} ${job?.data?.id ?? ''} failed: ${error.name}`),
    );
    this.worker.on('error', (error) => this.logger.error(`Worker error: ${error.message}`));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }

  async process(job: Job<BackupJobData>): Promise<void> {
    switch (job.name) {
      case 'backup':
        return this.jobs.runBackup(job.data.id);
      case 'export':
        return this.jobs.runExport(job.data.id);
      case 'restore':
        return this.jobs.runRestore(job.data.id);
      case SCHEDULER_JOB:
        await this.jobs.schedulerTick();
        return;
      case CLEANUP_JOB:
        await this.jobs.cleanup();
        return;
      default:
        this.logger.warn(`Ignoring unknown job ${job.name}`);
    }
  }
}
