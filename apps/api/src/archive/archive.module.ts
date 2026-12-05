import { Module } from '@nestjs/common';
import { TransfersModule } from '../transfers/transfers.module';
import { ProjectsModule } from '../projects/projects.module';
import { OrgContextGuard } from '../orgs/rbac/org-context.guard';
import { PermissionsGuard } from '../orgs/rbac/permissions.guard';
import { ArchiveController } from './archive.controller';
import { ArchiveService } from './archive.service';
@Module({
  imports: [TransfersModule, ProjectsModule],
  controllers: [ArchiveController],
  providers: [ArchiveService, OrgContextGuard, PermissionsGuard],
  exports: [ArchiveService],
})
export class ArchiveModule {}
