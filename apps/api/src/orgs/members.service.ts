import { Injectable, NotFoundException } from '@nestjs/common';
import { OrgRole } from '@pg-pilot/types';
import { AuditService } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import { MembershipRole, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { serializable } from '../prisma/transactions';
import { CursorPage, CursorPageQueryDto, toCursorPage } from './dto/common.dto';
import { MemberDto } from './dto/member.dto';
import { MembershipPolicy } from './rbac/membership-policy.service';
import { ORG_NOT_FOUND_MESSAGE } from './rbac/org-context.guard';
import { OrgContext } from './rbac/org-context';

const MEMBER_NOT_FOUND_MESSAGE = 'Member not found';

const withUser = { user: { select: { id: true, name: true, email: true } } } as const;
type MembershipWithUser = Prisma.MembershipGetPayload<{ include: typeof withUser }>;

function toMember(m: MembershipWithUser): MemberDto {
  return {
    userId: m.user.id,
    name: m.user.name,
    email: m.user.email,
    role: m.role,
    joinedAt: m.createdAt,
  };
}

/**
 * Membership changes run in SERIALIZABLE transactions and re-read both memberships, so the
 * hierarchy rules (including "at least one owner") hold even under concurrent requests.
 */
@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: MembershipPolicy,
    private readonly audit: AuditService,
  ) {}

  async list(orgId: string, query: CursorPageQueryDto): Promise<CursorPage<MemberDto>> {
    const rows = await this.prisma.membership.findMany({
      where: { organizationId: orgId },
      include: withUser,
      orderBy: { id: 'asc' },
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    return toCursorPage(rows, query.limit, (m) => m.id, toMember);
  }

  async changeRole(
    org: OrgContext,
    actorId: string,
    targetUserId: string,
    newRole: OrgRole,
    ctx: RequestContext,
  ): Promise<MemberDto> {
    const { member, previousRole } = await serializable(this.prisma, async (tx) => {
      const { actor, target, ownerCount } = await this.loadPair(tx, org.id, actorId, targetUserId);
      this.policy.assertCanChangeRole(actor, target, newRole, ownerCount);

      const updated = await tx.membership.update({
        where: { id: target.id },
        data: { role: newRole },
        include: withUser,
      });
      return { member: toMember(updated), previousRole: target.role };
    });

    if (previousRole !== newRole) {
      await this.audit.record({
        action: 'member.role_changed',
        actorUserId: actorId,
        organizationId: org.id,
        targetType: 'user',
        targetId: targetUserId,
        metadata: { userId: targetUserId, fromRole: previousRole, toRole: newRole },
        ctx,
      });
    }
    return member;
  }

  async remove(
    org: OrgContext,
    actorId: string,
    targetUserId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const removedRole = await serializable(this.prisma, async (tx) => {
      const { actor, target, ownerCount } = await this.loadPair(tx, org.id, actorId, targetUserId);
      this.policy.assertCanRemove(actor, target, ownerCount);
      await tx.membership.delete({ where: { id: target.id } });
      return target.role;
    });

    await this.audit.record({
      action: 'member.removed',
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'user',
      targetId: targetUserId,
      metadata: { userId: targetUserId, role: removedRole },
      ctx,
    });
  }

  async leave(org: OrgContext, userId: string, ctx: RequestContext): Promise<void> {
    const role = await serializable(this.prisma, async (tx) => {
      const membership = await tx.membership.findUnique({
        where: { userId_organizationId: { userId, organizationId: org.id } },
      });
      if (!membership) throw new NotFoundException(ORG_NOT_FOUND_MESSAGE);
      const ownerCount = await this.countOwners(tx, org.id);
      this.policy.assertCanLeave(membership.role, ownerCount);
      await tx.membership.delete({ where: { id: membership.id } });
      return membership.role;
    });

    await this.audit.record({
      action: 'member.left',
      actorUserId: userId,
      organizationId: org.id,
      targetType: 'user',
      targetId: userId,
      metadata: { userId, role },
      ctx,
    });
  }

  private async loadPair(
    tx: Prisma.TransactionClient,
    organizationId: string,
    actorId: string,
    targetUserId: string,
  ) {
    const [actor, target, ownerCount] = await Promise.all([
      tx.membership.findUnique({
        where: { userId_organizationId: { userId: actorId, organizationId } },
      }),
      tx.membership.findUnique({
        where: { userId_organizationId: { userId: targetUserId, organizationId } },
      }),
      this.countOwners(tx, organizationId),
    ]);
    if (!actor) throw new NotFoundException(ORG_NOT_FOUND_MESSAGE);
    if (!target) throw new NotFoundException(MEMBER_NOT_FOUND_MESSAGE);
    return { actor, target, ownerCount };
  }

  private countOwners(tx: Prisma.TransactionClient, organizationId: string): Promise<number> {
    return tx.membership.count({ where: { organizationId, role: MembershipRole.OWNER } });
  }
}
