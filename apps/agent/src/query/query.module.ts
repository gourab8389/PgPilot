import { Module } from '@nestjs/common';
import { InstancesModule } from '../instances/instances.module';
import { QueryController } from './query.controller';
import { QueryService } from './query.service';

@Module({
  imports: [InstancesModule],
  controllers: [QueryController],
  providers: [QueryService],
  exports: [QueryService],
})
export class QueryModule {}
