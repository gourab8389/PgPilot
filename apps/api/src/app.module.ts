import { ArchiveModule } from './archive/archive.module';
import { TransfersModule } from './transfers/transfers.module';
import { TablesModule } from './tables/tables.controller';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { AgentModule } from './agent/agent.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { CredentialsModule } from './credentials/credentials.module';
import { BackupsModule } from './backups/backups.module';
import { StorageModule } from './storage/storage.module';
import { DataApiModule } from './dataapi/dataapi.module';
import { QueryModule } from './query/query.module';
import { CsrfGuard } from './auth/guards/csrf.guard';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { validateEnv } from './config/env.schema';
import { HealthModule } from './health/health.module';
import { LoggingModule } from './logging/logging.module';
import { MailModule } from './mail/mail.module';
import { NodesModule } from './nodes/nodes.module';
import { OrgsModule } from './orgs/orgs.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProjectsModule } from './projects/projects.module';
import { RedisModule } from './redis/redis.module';
import { SecretsModule } from './secrets/secrets.module';
import { AppThrottlerGuard } from './throttling/app-throttler.guard';
import { ThrottlingModule } from './throttling/throttling.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv }),
    LoggingModule,
    PrismaModule,
    RedisModule,
    SecretsModule,
    NodesModule,
    AgentModule,
    ThrottlingModule,
    MailModule,
    AuditModule,
    AuthModule,
    OrgsModule,
    ProjectsModule,
    CredentialsModule,
    QueryModule,
    TablesModule,
    BackupsModule,
    TransfersModule,
    ArchiveModule,
    StorageModule,
    DataApiModule,
    HealthModule,
  ],
  // Global guards run in this order: CSRF origin check, authentication, then rate limiting
  // (after authentication so authenticated routes are limited per user instead of per IP).
  providers: [
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
  ],
})
export class AppModule {}
