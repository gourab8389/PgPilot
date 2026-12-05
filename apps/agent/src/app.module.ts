import { TransferModule } from './transfer/transfer.module';
import { TablesModule } from './tables/tables.controller';
import { DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AuthModule } from './auth/auth.module';
import { AgentExceptionFilter } from './common/agent-exception.filter';
import { AgentConfigModule } from './config/config.module';
import { AgentEnv } from './config/env';
import { HealthModule } from './health/health.module';
import { InstancesModule } from './instances/instances.module';
import { LoggingModule } from './logging/logging.module';
import { PoolerModule } from './pooler/pooler.module';
import { BackupModule } from './backup/backup.module';
import { QuotaModule } from './quota/quota.module';
import { QueryModule } from './query/query.module';
import { StorageModule } from './storage/storage.module';
import { DataApiModule } from './dataapi/dataapi.module';

@Module({})
export class AppModule {
  static forRoot(env: AgentEnv): DynamicModule {
    return {
      module: AppModule,
      imports: [
        AgentConfigModule.forRoot(env),
        LoggingModule.forRoot(env),
        AuthModule,
        HealthModule,
        InstancesModule,
        PoolerModule,
        QueryModule,
        TablesModule,
        QuotaModule,
        TransferModule,
        BackupModule,
        StorageModule,
        DataApiModule,
      ],
      providers: [{ provide: APP_FILTER, useClass: AgentExceptionFilter }],
    };
  }
}
