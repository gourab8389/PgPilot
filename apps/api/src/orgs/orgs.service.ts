import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ROLE_PERMISSIONS } from '@pg-pilot/types';
import { AuditService } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import { nextAvailableSlug, slugify } from '../auth/slug.util';
import { MembershipRole, Organization, OrganizationType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { isUniqueViolation, serializable } from '../prisma/transactions';
import {
  CreateOrgDto,
  DeleteOrgDto,
  OrgDetailDto,
  OrgSummaryDto,
  TransferOwnershipDto,
  UpdateOrgDto,
} from './dto/org.dto';
import { MAX_TEAM_ORGS_PER_USER } from './orgs.constants';
import { MembershipPolicy } from './rbac/membership-policy.service';
import { OrgContext } from './rbac/org-context';

const SLUG_TAKEN_MESSAGE = 'This slug is already taken';
/** Retries when a concurrent request claims the same generated slug. */
const MAX_CREATE_ATTEMPTS = 3;

function toSummary(
  org: Pick<Organization, 'id' | 'name' | 'slug' | 'type' | 'createdAt'>,
  role: MembershipRole,
): OrgSummaryDto {
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    type: org.type,
    createdAt: org.createdAt,
    role,
  };
}

@Injectable()
export class OrgsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: MembershipPolicy,
    private readonly audit: AuditService,
  ) {}

  /** Creates a TEAM organization owned by the caller. */
  async create(userId: string, dto: CreateOrgDto, ctx: RequestContext): Promise<OrgSummaryDto> {
    const created = await this.prisma.organization.count({
      where: { createdById: userId, type: OrganizationType.TEAM, deletedAt: null },
    });
    if (created >= MAX_TEAM_ORGS_PER_USER) {
      throw new ForbiddenException(
        `You can create at most ${MAX_TEAM_ORGS_PER_USER} team organizations`,
      );
    }

    const baseSlug = dto.slug ?? slugify(dto.name);
    for (let attempt = 1; ; attempt++) {
      try {
        const org = await serializable(this.prisma, async (tx) => {
          let slug = dto.slug;
          if (!slug) {
            const taken = await tx.organization.findMany({
              where: { slug: { startsWith: baseSlug } },
              select: { slug: true },
            });
            slug = nextAvailableSlug(
              baseSlug,
              taken.map((o) => o.slug),
            );
          }
          const organization = await tx.organization.create({
            data: { name: dto.name, slug, type: OrganizationType.TEAM, createdById: userId },
          });
          await tx.membership.create({
            data: { userId, organizationId: organization.id, role: MembershipRole.OWNER },
          });
          return organization;
        });

        await this.audit.record({
          action: 'org.created',
          actorUserId: userId,
          organizationId: org.id,
          targetType: 'organization',
          targetId: org.id,
          ctx,
        });
        return toSummary(org, MembershipRole.OWNER);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        if (dto.slug) throw new ConflictException(SLUG_TAKEN_MESSAGE);
        if (attempt >= MAX_CREATE_ATTEMPTS) throw error;
      }
    }
  }

  /** Organizations the user belongs to, oldest first. */
  async listForUser(userId: string): Promise<OrgSummaryDto[]> {
    const memberships = await this.prisma.membership.findMany({
      where: { userId, organization: { deletedAt: null } },
      include: { organization: true },
      orderBy: { organization: { createdAt: 'asc' } },
    });
    return memberships.map((m) => toSummary(m.organization, m.role));
  }

  async detail(org: OrgContext): Promise<OrgDetailDto> {
    const memberCount = await this.prisma.membership.count({ where: { organizationId: org.id } });
    return {
      ...toSummary(org, org.role),
      permissions: [...ROLE_PERMISSIONS[org.role]],
      memberCount,
    };
  }

  async update(
    org: OrgContext,
    actorId: string,
    dto: UpdateOrgDto,
    ctx: RequestContext,
  ): Promise<OrgDetailDto> {
    if (dto.name === undefined && dto.slug === undefined) {
      throw new BadRequestException('Provide a new name and/or slug');
    }
    let updated: { name: string; slug: string };
    try {
      updated = await this.prisma.organization.update({
        where: { id: org.id },
        data: { name: dto.name, slug: dto.slug },
        select: { name: true, slug: true },
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(SLUG_TAKEN_MESSAGE);
      throw error;
    }

    await this.audit.record({
      action: 'org.updated',
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'organization',
      targetId: org.id,
      metadata: {
        oldName: org.name,
        newName: updated.name,
        oldSlug: org.slug,
        newSlug: updated.slug,
      },
      ctx,
    });
    return this.detail({ ...org, name: updated.name, slug: updated.slug });
  }

  /** Soft-deletes a TEAM organization and revokes its pending invitations. */
  async remove(
    org: OrgContext,
    actorId: string,
    dto: DeleteOrgDto,
    ctx: RequestContext,
  ): Promise<void> {
    this.policy.assertTeamOrganization(org.type, 'delete');
    if (dto.confirmName !== org.name) {
      throw new BadRequestException('confirmName does not match the organization name');
    }

    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.organization.update({ where: { id: org.id }, data: { deletedAt: now } }),
      this.prisma.invitation.updateMany({
        where: { organizationId: org.id, acceptedAt: null, revokedAt: null },
        data: { revokedAt: now },
      }),
    ]);

    await this.audit.record({
      action: 'org.deleted',
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'organization',
      targetId: org.id,
      ctx,
    });
  }

  /** Makes another member OWNER and demotes the caller to ADMIN. */
  async transferOwnership(
    org: OrgContext,
    actorId: string,
    dto: TransferOwnershipDto,
    ctx: RequestContext,
  ): Promise<OrgDetailDto> {
    this.policy.assertTeamOrganization(org.type, 'transfer');
    if (dto.newOwnerUserId === actorId) {
      throw new BadRequestException('You cannot transfer ownership to yourself');
    }

    const previousRole = await serializable(this.prisma, async (tx) => {
      const [actor, target] = await Promise.all([
        tx.membership.findUnique({
          where: { userId_organizationId: { userId: actorId, organizationId: org.id } },
        }),
        tx.membership.findUnique({
          where: { userId_organizationId: { userId: dto.newOwnerUserId, organizationId: org.id } },
        }),
      ]);
      if (actor?.role !== MembershipRole.OWNER) {
        throw new ForbiddenException('Only an owner can transfer ownership');
      }
      if (!target) throw new NotFoundException('Member not found');
      if (target.role === MembershipRole.OWNER) {
        throw new BadRequestException('This member is already an owner');
      }

      await tx.membership.update({
        where: { id: target.id },
        data: { role: MembershipRole.OWNER },
      });
      await tx.membership.update({ where: { id: actor.id }, data: { role: MembershipRole.ADMIN } });
      return target.role;
    });

    await this.audit.record({
      action: 'org.ownership_transferred',
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'user',
      targetId: dto.newOwnerUserId,
      metadata: {
        fromUserId: actorId,
        toUserId: dto.newOwnerUserId,
        newOwnerPreviousRole: previousRole,
        previousOwnerNewRole: MembershipRole.ADMIN,
      },
      ctx,
    });
    return this.detail({ ...org, role: MembershipRole.ADMIN });
  }
}
