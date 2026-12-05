import {
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import { generateToken, hashToken } from '../auth/tokens/token.util';
import { Invitation, Prisma } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { isUniqueViolation, serializable } from '../prisma/transactions';
import {
  AcceptedInvitationDto,
  CreateInvitationDto,
  InvitationDto,
  InvitationPreviewDto,
} from './dto/invitation.dto';
import { INVITATION_TTL_MS, MAX_PENDING_INVITATIONS_PER_ORG } from './orgs.constants';
import { MembershipPolicy } from './rbac/membership-policy.service';
import { OrgContext } from './rbac/org-context';

const INVITATION_NOT_FOUND_MESSAGE = 'Invitation not found';
const INVITATION_UNUSABLE_MESSAGE =
  'This invitation has expired, been revoked or already been used';

const withInviter = { invitedBy: { select: { id: true, name: true } } } as const;
type InvitationWithInviter = Prisma.InvitationGetPayload<{ include: typeof withInviter }>;

/** Not accepted and not revoked (it may still be expired). */
const OPEN = { acceptedAt: null, revokedAt: null } as const;

function toInvitation(invitation: InvitationWithInviter): InvitationDto {
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    invitedBy: invitation.invitedBy,
    expiresAt: invitation.expiresAt,
    createdAt: invitation.createdAt,
  };
}

function isUsable(invitation: Pick<Invitation, 'acceptedAt' | 'revokedAt' | 'expiresAt'>): boolean {
  return !invitation.acceptedAt && !invitation.revokedAt && invitation.expiresAt > new Date();
}

@Injectable()
export class InvitationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: MembershipPolicy,
    private readonly mail: MailService,
    private readonly audit: AuditService,
  ) {}

  async create(
    org: OrgContext,
    actorId: string,
    dto: CreateInvitationDto,
    ctx: RequestContext,
  ): Promise<InvitationDto> {
    this.policy.assertTeamOrganization(org.type, 'invite');
    this.policy.assertCanInvite(org.role, dto.role);

    const alreadyMember = await this.prisma.membership.count({
      where: { organizationId: org.id, user: { email: dto.email } },
    });
    if (alreadyMember) throw new ConflictException('This user is already a member');

    const pending = await this.prisma.invitation.count({
      where: { organizationId: org.id, ...OPEN, expiresAt: { gt: new Date() } },
    });
    if (pending >= MAX_PENDING_INVITATIONS_PER_ORG) {
      throw new ConflictException(
        `An organization can have at most ${MAX_PENDING_INVITATIONS_PER_ORG} pending invitations`,
      );
    }

    const { raw, hash } = generateToken();
    let invitation: InvitationWithInviter;
    try {
      invitation = await serializable(this.prisma, async (tx) => {
        const existing = await tx.invitation.findFirst({
          where: { organizationId: org.id, email: dto.email, ...OPEN },
        });
        if (existing && existing.expiresAt > new Date()) {
          throw new ConflictException(
            'An invitation is already pending for this email; resend it instead',
          );
        }
        // An expired one still occupies the "one pending invitation" slot; retire it.
        if (existing) {
          await tx.invitation.update({
            where: { id: existing.id },
            data: { revokedAt: new Date() },
          });
        }
        return tx.invitation.create({
          data: {
            organizationId: org.id,
            email: dto.email,
            role: dto.role,
            tokenHash: hash,
            invitedById: actorId,
            expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
          },
          include: withInviter,
        });
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('An invitation is already pending for this email');
      }
      throw error;
    }

    this.sendEmail(org, invitation, raw, ctx);
    await this.audit.record({
      action: 'invitation.created',
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'invitation',
      targetId: invitation.id,
      metadata: { invitationId: invitation.id, email: invitation.email, role: invitation.role },
      ctx,
    });
    return toInvitation(invitation);
  }

  /** Pending invitations: not accepted, not revoked and not expired. Newest first. */
  async listPending(orgId: string): Promise<InvitationDto[]> {
    const invitations = await this.prisma.invitation.findMany({
      where: { organizationId: orgId, ...OPEN, expiresAt: { gt: new Date() } },
      include: withInviter,
      orderBy: { createdAt: 'desc' },
    });
    return invitations.map(toInvitation);
  }

  async revoke(
    org: OrgContext,
    actorId: string,
    invitationId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const invitation = await this.findOpen(org.id, invitationId);
    const { count } = await this.prisma.invitation.updateMany({
      where: { id: invitation.id, ...OPEN },
      data: { revokedAt: new Date() },
    });
    if (count !== 1) throw new NotFoundException(INVITATION_NOT_FOUND_MESSAGE);

    await this.audit.record({
      action: 'invitation.revoked',
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'invitation',
      targetId: invitation.id,
      metadata: { invitationId: invitation.id, email: invitation.email, role: invitation.role },
      ctx,
    });
  }

  /** Issues a new token (the old link stops working) and extends the expiry by 7 days. */
  async resend(
    org: OrgContext,
    actorId: string,
    invitationId: string,
    ctx: RequestContext,
  ): Promise<InvitationDto> {
    const existing = await this.findOpen(org.id, invitationId);
    this.policy.assertCanInvite(org.role, existing.role);

    const { raw, hash } = generateToken();
    const invitation = await this.prisma.invitation.update({
      where: { id: existing.id },
      data: { tokenHash: hash, expiresAt: new Date(Date.now() + INVITATION_TTL_MS) },
      include: withInviter,
    });

    this.sendEmail(org, invitation, raw, ctx);
    await this.audit.record({
      action: 'invitation.resent',
      actorUserId: actorId,
      organizationId: org.id,
      targetType: 'invitation',
      targetId: invitation.id,
      metadata: { invitationId: invitation.id, email: invitation.email, role: invitation.role },
      ctx,
    });
    return toInvitation(invitation);
  }

  /** Public: just enough to render "X invited you to Y as Z". */
  async preview(token: string): Promise<InvitationPreviewDto> {
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { organization: true, invitedBy: { select: { name: true } } },
    });
    if (!invitation || !isUsable(invitation) || invitation.organization.deletedAt) {
      throw new NotFoundException('Invitation not found or no longer valid');
    }
    return {
      organizationName: invitation.organization.name,
      role: invitation.role,
      inviterName: invitation.invitedBy.name,
    };
  }

  /** Joins the organization. The signed-in user's email must match the invitation's. */
  async accept(userId: string, token: string, ctx: RequestContext): Promise<AcceptedInvitationDto> {
    const [user, invitation] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
      this.prisma.invitation.findUnique({
        where: { tokenHash: hashToken(token) },
        include: { organization: true },
      }),
    ]);
    if (!user) throw new UnauthorizedException('Authentication required');
    if (!invitation || invitation.organization.deletedAt) {
      throw new NotFoundException(INVITATION_NOT_FOUND_MESSAGE);
    }
    if (!isUsable(invitation)) throw new GoneException(INVITATION_UNUSABLE_MESSAGE);
    if (invitation.email !== user.email.toLowerCase()) {
      throw new ForbiddenException('This invitation was sent to a different email address');
    }

    try {
      await serializable(this.prisma, async (tx) => {
        // Conditional update: a concurrent accept, revoke or expiry makes this a no-op.
        const { count } = await tx.invitation.updateMany({
          where: { id: invitation.id, ...OPEN, expiresAt: { gt: new Date() } },
          data: { acceptedAt: new Date() },
        });
        if (count !== 1) throw new GoneException(INVITATION_UNUSABLE_MESSAGE);
        await tx.membership.create({
          data: { userId, organizationId: invitation.organizationId, role: invitation.role },
        });
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('You are already a member of this organization');
      }
      throw error;
    }

    await this.audit.record({
      action: 'invitation.accepted',
      actorUserId: userId,
      organizationId: invitation.organizationId,
      targetType: 'invitation',
      targetId: invitation.id,
      metadata: { invitationId: invitation.id, email: invitation.email, role: invitation.role },
      ctx,
    });
    const { organization } = invitation;
    return {
      organization: {
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        type: organization.type,
      },
      role: invitation.role,
    };
  }

  private async findOpen(organizationId: string, invitationId: string): Promise<Invitation> {
    const invitation = await this.prisma.invitation.findFirst({
      where: { id: invitationId, organizationId, ...OPEN },
    });
    if (!invitation) throw new NotFoundException(INVITATION_NOT_FOUND_MESSAGE);
    return invitation;
  }

  private sendEmail(
    org: OrgContext,
    invitation: InvitationWithInviter,
    rawToken: string,
    ctx: RequestContext,
  ): void {
    this.mail.sendInvitationEmail(
      invitation.email,
      { inviterName: invitation.invitedBy.name, organizationName: org.name, role: invitation.role },
      rawToken,
      { requestId: ctx.requestId, userId: invitation.invitedById },
    );
  }
}
