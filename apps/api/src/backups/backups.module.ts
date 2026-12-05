import { Module } from '@nestjs/common';
import { OrgContextGuard } from '../orgs/rbac/org-context.guard';
import { PermissionsGuard } from '../orgs/rbac/permissions.guard';
import { ProjectsModule } from '../projects/projects.module';
import { ProvisioningModule } from '../provisioning/provisioning.module';
import { BackupJobs } from './backup-jobs.service';
import { BACKUPS_OPTIONS, DEFAULT_BACKUPS_OPTIONS } from './backups.constants';
import { BackupsController } from './backups.controller';
import { BackupsQueue } from './backups.queue';
import { BackupsService } from './backups.service';
import { BackupsWorker } from './backups.worker';
import { DownloadsController } from './downloads.controller';
import { DeletedProjectsController } from './deleted-projects.controller';
import { StorageService } from './storage.service';

@Module({
  imports: [ProvisioningModule, ProjectsModule],
  controllers: [BackupsController, DeletedProjectsController, DownloadsController],
  providers: [
    { provide: BACKUPS_OPTIONS, useValue: DEFAULT_BACKUPS_OPTIONS },
    StorageService,
    BackupsQueue,
    BackupsService,
    BackupJobs,
    BackupsWorker,
    OrgContextGuard,
    PermissionsGuard,
  ],
  exports: [BackupsQueue, BackupJobs, BackupsService, StorageService],
})
export class BackupsModule {}
