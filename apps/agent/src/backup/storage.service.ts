import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ObjectStore, parseMasterKeys, type MasterKeys } from '@pg-pilot/storage';
import { AGENT_ENV, type AgentEnv } from '../config/env';

/** The agent's S3 client and master keys. Credentials come from the environment only. */
@Injectable()
export class StorageService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(StorageService.name);
  readonly store: ObjectStore;
  readonly masters: MasterKeys;

  constructor(@Inject(AGENT_ENV) private readonly env: AgentEnv) {
    this.store = new ObjectStore({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      bucket: env.S3_BUCKET_BACKUPS,
      accessKey: env.S3_ACCESS_KEY,
      secretKey: env.S3_SECRET_KEY,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    });
    this.masters = parseMasterKeys(env.BACKUP_MASTER_KEY, env.BACKUP_MASTER_KEY_ID);
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.env.NODE_ENV === 'test') return;
    await this.store.ensureBucket().catch((error: Error) => {
      this.logger.warn(`Could not prepare the backup bucket: ${error.name}`);
    });
  }

  onModuleDestroy(): void {
    this.store.destroy();
  }
}
