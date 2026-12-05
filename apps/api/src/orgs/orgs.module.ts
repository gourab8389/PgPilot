import { Module } from '@nestjs/common';
import { AuditLogsController } from './audit-logs.controller';
import { AuditLogsService } from './audit-logs.service';
import { InvitationsController, OrgInvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';
import { OrgController, OrgsController } from './orgs.controller';
import { OrgsService } from './orgs.service';
import { MembershipPolicy } from './rbac/membership-policy.service';
import { OrgContextGuard } from './rbac/org-context.guard';
import { PermissionsGuard } from './rbac/permissions.guard';

@Module({
  controllers: [
    OrgsController,
    OrgController,
    MembersController,
    OrgInvitationsController,
    InvitationsController,
    AuditLogsController,
  ],
  providers: [
    OrgsService,
    MembersService,
    InvitationsService,
    AuditLogsService,
    MembershipPolicy,
    OrgContextGuard,
    PermissionsGuard,
  ],
})
export class OrgsModule {}
