import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import type { Env } from '../config/env.schema';
import {
  BACKUP_JOB_OPTIONS,
  BACKUPS_OPTIONS,
  BACKUPS_QUEUE,
  backupsJobId,
  CLEANUP_INTERVAL_MS,
  CLEANUP_JOB,
  SCHEDULER_INTERVAL_MS,
  SCHEDULER_JOB,
  type BackupJobData,
  type BackupsOptions,
} from './backups.constants';

export type BackupJobName = 'backup' | 'export' | 'restore';

/** Producer side of the "backups" queue (BullMQ on the existing Redis). */
@Injectable()
export class BackupsQueue implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(BackupsQueue.name);
  readonly queue: Queue<BackupJobData>;

  constructor(
    config: ConfigService<Env, true>,
    @Inject(BACKUPS_OPTIONS) private readonly options: BackupsOptions,
  ) {
    this.queue = new Queue<BackupJobData>(BACKUPS_QUEUE, {
      prefix: options.prefix,
      connection: { url: config.get('REDIS_URL', { infer: true }), maxRetriesPerRequest: null },
    });
  }

  /** Repeatable jobs shared by all API instances: the scheduler tick and the cleanup. */
  async onModuleInit(): Promise<void> {
    if (!this.options.scheduleRepeatables) return;
    const opts = { removeOnComplete: true, removeOnFail: true };
    await this.queue.upsertJobScheduler(
      SCHEDULER_JOB,
      { every: SCHEDULER_INTERVAL_MS },
      { name: SCHEDULER_JOB, opts },
    );
    await this.queue.upsertJobScheduler(
      CLEANUP_JOB,
      { every: CLEANUP_INTERVAL_MS },
      { name: CLEANUP_JOB, opts },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }

  async enqueue(name: BackupJobName, id: string): Promise<void> {
    try {
      await this.queue.add(
        name,
        { id },
        { ...BACKUP_JOB_OPTIONS, attempts: 1, jobId: backupsJobId(name, id) },
      );
    } catch (error) {
      // The record stays PENDING; the cleanup job fails it if nothing ever picks it up.
      this.logger.error(`Could not enqueue ${name} ${id}: ${(error as Error).message}`);
    }
  }
}
