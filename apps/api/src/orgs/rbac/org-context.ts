import { createParamDecorator, ExecutionContext, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import { MembershipRole, OrganizationType } from '../../generated/prisma/client';

/** The organization resolved from :orgId and the caller's membership in it. */
export interface OrgContext {
  id: string;
  name: string;
  slug: string;
  type: OrganizationType;
  createdAt: Date;
  role: MembershipRole;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express exposes Request via this namespace
  namespace Express {
    interface Request {
      orgContext?: OrgContext;
    }
  }
}

/** Injects the OrgContext attached by OrgContextGuard. */
export const CurrentOrg = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const org = ctx.switchToHttp().getRequest<Request>().orgContext;
  if (!org) throw new NotFoundException('Organization not found');
  return org;
});
