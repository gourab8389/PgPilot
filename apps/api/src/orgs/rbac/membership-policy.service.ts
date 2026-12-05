import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
} from '@nestjs/common';
import { OrgRole } from '@pg-pilot/types';
import { OrganizationType } from '../../generated/prisma/client';
import {
  invitationViolation,
  leaveViolation,
  Member,
  MembershipViolation,
  removalViolation,
  roleChangeViolation,
} from './membership-rules';

const VIOLATION_ERRORS: Record<MembershipViolation, () => HttpException> = {
  missing_permission: () => new ForbiddenException('Your role does not allow this action'),
  self_change: () => new ForbiddenException('You cannot change your own role'),
  self_remove: () =>
    new BadRequestException('You cannot remove yourself; leave the organization instead'),
  admin_cannot_manage_privileged: () =>
    new ForbiddenException('Admins cannot modify or remove owners or other admins'),
  owner_required: () =>
    new ForbiddenException('Only an owner can grant or revoke the ADMIN or OWNER role'),
  owner_not_invitable: () =>
    new BadRequestException('Invitations cannot grant OWNER; transfer ownership instead'),
  last_owner: () => new ConflictException('An organization must keep at least one owner'),
};

export type PersonalOrgAction = 'delete' | 'invite' | 'transfer' | 'add_member';

const PERSONAL_ORG_MESSAGES: Record<PersonalOrgAction, string> = {
  delete: 'Personal organizations cannot be deleted',
  invite: 'Personal organizations cannot have invitations or additional members',
  transfer: 'Personal organizations cannot be transferred',
  add_member: 'Personal organizations cannot have invitations or additional members',
};

/** Enforces the role hierarchy and PERSONAL-organization rules, throwing HTTP errors. */
@Injectable()
export class MembershipPolicy {
  assertCanChangeRole(actor: Member, target: Member, newRole: OrgRole, ownerCount: number): void {
    this.throwIf(roleChangeViolation({ actor, target, newRole, ownerCount }));
  }

  assertCanRemove(actor: Member, target: Member, ownerCount: number): void {
    this.throwIf(removalViolation({ actor, target, ownerCount }));
  }

  assertCanLeave(role: OrgRole, ownerCount: number): void {
    this.throwIf(leaveViolation({ role, ownerCount }));
  }

  assertCanInvite(actorRole: OrgRole, invitedRole: OrgRole): void {
    this.throwIf(invitationViolation({ actorRole, invitedRole }));
  }

  /** PERSONAL organizations cannot be deleted, transferred or gain members/invitations. */
  assertTeamOrganization(type: OrganizationType, action: PersonalOrgAction): void {
    if (type === OrganizationType.PERSONAL) {
      throw new BadRequestException(PERSONAL_ORG_MESSAGES[action]);
    }
  }

  private throwIf(violation: MembershipViolation | null): void {
    if (violation) throw VIOLATION_ERRORS[violation]();
  }
}
