import { Module } from '@nestjs/common';
import { OrgContextGuard } from '../orgs/rbac/org-context.guard';
import { PermissionsGuard } from '../orgs/rbac/permissions.guard';
import { DataApiAgent } from './dataapi-agent';
import { DataApiController } from './dataapi.controller';
import { DataApiService } from './dataapi.service';

@Module({
  controllers: [DataApiController],
  providers: [DataApiAgent, DataApiService, OrgContextGuard, PermissionsGuard],
  exports: [DataApiService],
})
export class DataApiModule {}
