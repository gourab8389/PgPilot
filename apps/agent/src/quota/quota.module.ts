import { Module } from '@nestjs/common';
import { InstancesModule } from '../instances/instances.module';
import { QuotaAgentController } from './quota.controller';
import { QuotaAgentService } from './quota.service';
@Module({
  imports: [InstancesModule],
  providers: [QuotaAgentService],
  controllers: [QuotaAgentController],
  exports: [QuotaAgentService],
})
export class QuotaModule {}
