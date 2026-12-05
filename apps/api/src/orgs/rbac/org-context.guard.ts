import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ORG_NOT_FOUND_MESSAGE = 'Organization not found';

/**
 * Resolves :orgId (UUID or slug) to an organization the caller belongs to and attaches it,
 * with the caller's role, to the request. Unknown, soft-deleted and not-a-member all return
 * the same 404, so the existence of an organization is never revealed to outsiders.
 */
@Injectable()
export class OrgContextGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    if (!req.user) throw new UnauthorizedException('Authentication required');

    const ref = req.params.orgId;
    if (typeof ref !== 'string' || !ref) throw new NotFoundException(ORG_NOT_FOUND_MESSAGE);

    const membership = await this.prisma.membership.findFirst({
      where: {
        userId: req.user.id,
        organization: {
          ...(UUID_PATTERN.test(ref) ? { id: ref.toLowerCase() } : { slug: ref.toLowerCase() }),
          deletedAt: null,
        },
      },
      include: { organization: true },
    });
    if (!membership) throw new NotFoundException(ORG_NOT_FOUND_MESSAGE);

    const { organization } = membership;
    req.orgContext = {
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      type: organization.type,
      createdAt: organization.createdAt,
      role: membership.role,
    };
    return true;
  }
}
