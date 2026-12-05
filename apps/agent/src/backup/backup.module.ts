import { Module } from '@nestjs/common';
import { InstancesModule } from '../instances/instances.module';
import { BackupController } from './backup.controller';
import { BackupService } from './backup.service';
import { HelperService } from './helper.service';
import { OperationsService } from './operations.service';
import { StorageService } from './storage.service';

@Module({
  imports: [InstancesModule],
  controllers: [BackupController],
  providers: [BackupService, HelperService, OperationsService, StorageService],
  exports: [HelperService, StorageService, OperationsService],
})
export class BackupModule {}
