import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import type { Env } from '../config/env.schema';

export const STORAGE_QUEUE = 'storage';
export const BUCKET_DELETE_JOB = 'bucket-delete';
export const USAGE_JOB = 'usage-refresh';
export const USAGE_INTERVAL_MS = 60_000;

export interface StorageOptions {
  prefix: string;
  /** Whether this process registers the repeatable usage job (tests turn it off). */
  scheduleRepeatables: boolean;
}
export const STORAGE_OPTIONS = Symbol('STORAGE_OPTIONS');
export const DEFAULT_STORAGE_OPTIONS: StorageOptions = { prefix: 'bull', scheduleRepeatables: true };

export interface StorageJobData {
  id?: string;
}

/** Producer side of the "storage" queue: bucket deletion (can take long) and the periodic usage refresh. */
@Injectable()
export class StorageQueue implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(StorageQueue.name);
  readonly queue: Queue<StorageJobData>;

  constructor(
    private readonly config: ConfigService<Env, true>,
    @Inject(STORAGE_OPTIONS) private readonly options: StorageOptions,
  ) {
    const connection = { url: config.get('REDIS_URL', { infer: true }), maxRetriesPerRequest: null };
    this.queue = new Queue<StorageJobData>(STORAGE_QUEUE, { prefix: options.prefix, connection });
  }

  async onModuleInit(): Promise<void> {
    if (this.options.scheduleRepeatables) {
      await this.queue.upsertJobScheduler(
        USAGE_JOB,
        { every: USAGE_INTERVAL_MS },
        { name: USAGE_JOB, opts: { removeOnComplete: true, removeOnFail: true } },
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }

  async enqueueBucketDelete(bucketId: string): Promise<void> {
    try {
      await this.queue.add(
        BUCKET_DELETE_JOB,
        { id: bucketId },
        {
          attempts: 5,
          backoff: { type: 'exponential', delay: 10_000 },
          jobId: `${BUCKET_DELETE_JOB}-${bucketId}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch (error) {
      // The bucket stays DELETING; the usage job picks it up again.
      this.logger.error(`Could not enqueue deletion of ${bucketId}: ${(error as Error).message}`);
    }
  }
}
