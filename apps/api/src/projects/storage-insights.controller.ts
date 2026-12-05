import { Controller, Get, Param, UseInterceptors } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { OrgScoped, RequirePermission } from '../orgs/rbac/permissions.guard';
import { CurrentOrg, type OrgContext } from '../orgs/rbac/org-context';
import { NoStoreInterceptor } from '../credentials/no-store.interceptor';
import { StorageInsightsService } from './storage-insights.service';
@OrgScoped()
@UseInterceptors(NoStoreInterceptor)
@ApiTags('storage insights')
@Controller('orgs/:orgId')
export class StorageInsightsController {
  constructor(private readonly insights: StorageInsightsService) {}
  @Get('storage-insights')
  @RequirePermission('project.read')
  @ApiOperation({
    summary:
      'Organization database usage and projects nearing their quota, with measurement timestamps',
  })
  org(@CurrentOrg() org: OrgContext) {
    return this.insights.org(org.id);
  }
  @Get('projects/:projectId/storage-insights')
  @RequirePermission('project.read')
  @ApiOperation({
    summary: 'Hourly usage, per-table allocation, growth and bounded archive estimates',
  })
  project(@CurrentOrg() org: OrgContext, @Param('projectId') project: string) {
    return this.insights.project(org.id, project);
  }
}
