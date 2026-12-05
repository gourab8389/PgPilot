import { Module } from '@nestjs/common';
import { OrgContextGuard } from '../orgs/rbac/org-context.guard';
import { PermissionsGuard } from '../orgs/rbac/permissions.guard';
import { QueryController } from './query.controller';
import { QueryService } from './query.service';
import { SavedQueriesService } from './saved-queries.service';

@Module({
  controllers: [QueryController],
  providers: [QueryService, SavedQueriesService, OrgContextGuard, PermissionsGuard],
})
export class QueryModule {}
