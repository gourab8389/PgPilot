import { Module } from '@nestjs/common';
import { InstancesModule } from '../instances/instances.module';
import { RealtimeService } from '../realtime/realtime.service';
import { DataApiController, RealtimeController } from './dataapi.controller';
import { DataApiService } from './dataapi.service';

@Module({
  imports: [InstancesModule],
  controllers: [DataApiController, RealtimeController],
  providers: [DataApiService, RealtimeService],
  exports: [DataApiService, RealtimeService],
})
export class DataApiModule {}
