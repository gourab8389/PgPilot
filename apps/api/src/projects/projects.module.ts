import { QuotaService } from './quota.service';
import { Module } from '@nestjs/common';
import { OrgContextGuard } from '../orgs/rbac/org-context.guard';
import { PermissionsGuard } from '../orgs/rbac/permissions.guard';
import { ProvisioningModule } from '../provisioning/provisioning.module';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';
import { StorageInsightsController } from './storage-insights.controller';
import { StorageInsightsService } from './storage-insights.service';

@Module({
  imports: [ProvisioningModule],
  controllers: [ProjectsController, StorageInsightsController],
  providers: [
    QuotaService,
    ProjectsService,
    StorageInsightsService,
    OrgContextGuard,
    PermissionsGuard,
  ],
  exports: [ProjectsService, QuotaService],
})
export class ProjectsModule {}
