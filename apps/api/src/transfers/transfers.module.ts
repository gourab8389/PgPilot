import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { BackupsModule } from '../backups/backups.module';
import { OrgContextGuard } from '../orgs/rbac/org-context.guard';
import { PermissionsGuard } from '../orgs/rbac/permissions.guard';
import { TransfersController } from './transfers.controller';
import { TransfersService } from './transfers.service';
@Module({
  imports: [ProjectsModule, BackupsModule],
  controllers: [TransfersController],
  providers: [TransfersService, OrgContextGuard, PermissionsGuard],
  exports: [TransfersService],
})
export class TransfersModule {}
