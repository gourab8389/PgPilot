import { Module } from '@nestjs/common';
import { OrgContextGuard } from '../orgs/rbac/org-context.guard';
import { PermissionsGuard } from '../orgs/rbac/permissions.guard';
import { ProvisioningModule } from '../provisioning/provisioning.module';
import { CredentialsController } from './credentials.controller';
import { CredentialsService } from './credentials.service';

@Module({
  imports: [ProvisioningModule],
  controllers: [CredentialsController],
  providers: [CredentialsService, OrgContextGuard, PermissionsGuard],
  exports: [CredentialsService],
})
export class CredentialsModule {}
