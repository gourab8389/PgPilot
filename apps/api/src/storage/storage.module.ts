import { PoliciesController, PoliciesService } from './policies.controller';
import { Module } from '@nestjs/common';
import { MetadataRetentionService } from '../projects/metadata-retention.service';
import { OrgContextGuard } from '../orgs/rbac/org-context.guard';
import { PermissionsGuard } from '../orgs/rbac/permissions.guard';
import { BucketsService } from './buckets.service';
import { ObjectsService } from './objects.service';
import { StorageKeysService } from './storage-keys.service';
import { StorageAgent } from './storage-agent';
import { StorageProjects } from './storage-projects';
import { StorageUsageService } from './storage-usage.service';
import { OrgStorageController, StorageController } from './storage.controller';
import { DEFAULT_STORAGE_OPTIONS, STORAGE_OPTIONS, StorageQueue } from './storage.queue';
import { StorageWorker } from './storage.worker';

@Module({
  controllers: [StorageController, OrgStorageController, PoliciesController],
  providers: [
    { provide: STORAGE_OPTIONS, useValue: DEFAULT_STORAGE_OPTIONS },
    StorageAgent,
    StorageProjects,
    StorageUsageService,
    StorageQueue,
    BucketsService,
    PoliciesService,
    ObjectsService,
    StorageKeysService,
    StorageWorker,
    MetadataRetentionService,
    OrgContextGuard,
    PermissionsGuard,
  ],
  exports: [BucketsService],
})
export class StorageModule {}
