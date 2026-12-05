import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ObjectStore, parseMasterKeys, type MasterKeys } from '@pg-pilot/storage';
import type { Env } from '../config/env.schema';
import { DownloadTokens } from './download-token';

/** The API's S3 client, master keys and download tokens. Credentials stay in this process. */
@Injectable()
export class StorageService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(StorageService.name);
  readonly store: ObjectStore;
  readonly masters: MasterKeys;
  readonly tokens: DownloadTokens;

  constructor(config: ConfigService<Env, true>) {
    this.store = new ObjectStore({
      endpoint: config.get('S3_ENDPOINT', { infer: true }),
      region: config.get('S3_REGION', { infer: true }),
      bucket: config.get('S3_BUCKET_BACKUPS', { infer: true }),
      accessKey: config.get('S3_ACCESS_KEY', { infer: true }),
      secretKey: config.get('S3_SECRET_KEY', { infer: true }),
      forcePathStyle: config.get('S3_FORCE_PATH_STYLE', { infer: true }),
    });
    const masterKey = config.get('BACKUP_MASTER_KEY', { infer: true });
    this.masters = parseMasterKeys(masterKey, config.get('BACKUP_MASTER_KEY_ID', { infer: true }));
    this.tokens = new DownloadTokens(Buffer.from(masterKey, 'base64'));
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.store.ensureBucket().catch((error: Error) => {
      this.logger.warn(`Could not prepare the backup bucket: ${error.name}`);
    });
  }

  onApplicationShutdown(): void {
    this.store.destroy();
  }
}
