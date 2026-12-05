import { Module } from '@nestjs/common';
import { DockerService } from '../docker/docker.service';
import { GarageEngine } from './garage-engine.service';
import { GarageDriver } from './garage.driver';
import { STORAGE_DRIVER } from './storage-driver';
import { StorageController } from './storage.controller';
import { GatewayStorageController } from './gateway-storage.controller';

@Module({
  controllers: [StorageController, GatewayStorageController],
  providers: [DockerService, GarageEngine, GarageDriver, { provide: STORAGE_DRIVER, useExisting: GarageDriver }],
  exports: [GarageEngine, STORAGE_DRIVER],
})
export class StorageModule {}
