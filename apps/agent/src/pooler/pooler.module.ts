import { Module } from '@nestjs/common';
import { DockerService } from '../docker/docker.service';
import { PoolerController } from './pooler.controller';
import { PoolerService } from './pooler.service';

@Module({
  controllers: [PoolerController],
  providers: [DockerService, PoolerService],
})
export class PoolerModule {}
