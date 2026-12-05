import { Module } from '@nestjs/common';
import { ProjectSecretsService } from './project-secrets.service';
import { ProjectStateService } from './project-state.service';
import { DEFAULT_PROVISIONING_OPTIONS, PROVISIONING_OPTIONS } from './provisioning.constants';
import { ProvisioningQueue } from './provisioning.queue';
import { ProvisioningService } from './provisioning.service';
import { ProvisioningWorker } from './provisioning.worker';
import { RouteSyncService } from './route-sync.service';

@Module({
  providers: [
    { provide: PROVISIONING_OPTIONS, useValue: DEFAULT_PROVISIONING_OPTIONS },
    ProjectStateService,
    ProjectSecretsService,
    RouteSyncService,
    ProvisioningQueue,
    ProvisioningService,
    ProvisioningWorker,
  ],
  exports: [ProjectStateService, ProvisioningQueue, ProjectSecretsService, RouteSyncService],
})
export class ProvisioningModule {}
