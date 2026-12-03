import { Module } from '@nestjs/common';
import { DockerService } from '../docker/docker.service';
import { DedicatedInstances } from './dedicated.service';
import { InstancesController } from './instances.controller';
import { InstancesService } from './instances.service';
import { PostgresContainers } from './postgres-containers';
import { SharedInstances } from './shared.service';

@Module({
  controllers: [InstancesController],
  providers: [
    DockerService,
    PostgresContainers,
    DedicatedInstances,
    SharedInstances,
    InstancesService,
  ],
  exports: [InstancesService, DockerService],
})
export class InstancesModule {}
