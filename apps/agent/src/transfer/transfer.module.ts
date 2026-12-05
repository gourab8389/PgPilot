import { Module } from '@nestjs/common';
import { InstancesModule } from '../instances/instances.module';
import { BackupModule } from '../backup/backup.module';
import { TransferAgentService } from './transfer.service';
import { TransferAgentController } from './transfer.controller';
@Module({
  imports: [InstancesModule, BackupModule],
  providers: [TransferAgentService],
  controllers: [TransferAgentController],
  exports: [TransferAgentService],
})
export class TransferModule {}
