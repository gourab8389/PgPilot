import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MetadataRetentionService } from '../projects/metadata-retention.service';
import { Job, Worker } from 'bullmq';
import type { Env } from '../config/env.schema';
import { BucketsService } from './buckets.service';
import { StorageUsageService } from './storage-usage.service';
import {
  BUCKET_DELETE_JOB,
  STORAGE_OPTIONS,
  STORAGE_QUEUE,
  StorageQueue,
  USAGE_JOB,
  type StorageJobData,
  type StorageOptions,
} from './storage.queue';

/** Consumer of the "storage" queue, inside the API process. */
@Injectable()
export class StorageWorker implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(StorageWorker.name);
  private worker?: Worker<StorageJobData>;

  constructor(
    private readonly config: ConfigService<Env, true>,
    @Inject(STORAGE_OPTIONS) private readonly options: StorageOptions,
    private readonly queue: StorageQueue,
    private readonly buckets: BucketsService,
    private readonly usage: StorageUsageService,
    private readonly retention: MetadataRetentionService,
  ) {}

  onModuleInit(): void {
    this.worker = new Worker<StorageJobData>(STORAGE_QUEUE, (job) => this.process(job), {
      connection: {
        url: this.config.get('REDIS_URL', { infer: true }),
        maxRetriesPerRequest: null,
      },
      prefix: this.options.prefix,
      concurrency: 2,
      lockDuration: 120_000,
    });
    this.worker.on('failed', (job, error) =>
      this.logger.warn(`Job ${job?.name ?? '?'} failed: ${error.name}`),
    );
    this.worker.on('error', (error) => this.logger.error(`Worker error: ${error.message}`));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }

  async process(job: Job<StorageJobData>): Promise<void> {
    if (job.name === BUCKET_DELETE_JOB && job.data.id) {
      return this.buckets.runDelete(job.data.id);
    }
    if (job.name === USAGE_JOB) {
      await this.usage.refreshAll();
      await this.retention.purge();
      // Deletions whose job was lost (for example a Redis flush) are started again.
      for (const id of await this.buckets.stuckDeleting()) await this.queue.enqueueBucketDelete(id);
    }
  }
}
