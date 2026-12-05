import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiForbiddenResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { EMAIL_VERIFICATION_REQUIRED_MESSAGE } from '@pg-pilot/types';
import { PrismaService } from '../../prisma/prisma.service';

/** Shared with the web app so it can show a "verify your email" hint for this 403. */
const EMAIL_NOT_VERIFIED_MESSAGE = EMAIL_VERIFICATION_REQUIRED_MESSAGE;

/** Allows the request only if the authenticated user has verified their email address. */
@Injectable()
export class VerifiedEmailGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const user = context.switchToHttp().getRequest<Request>().user;
    if (!user) throw new UnauthorizedException('Authentication required');

    const record = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { emailVerifiedAt: true },
    });
    if (!record?.emailVerifiedAt) throw new ForbiddenException(EMAIL_NOT_VERIFIED_MESSAGE);
    return true;
  }
}

/** Requires a verified email address on top of authentication (403 otherwise). */
export const RequireVerifiedEmail = () =>
  applyDecorators(
    UseGuards(VerifiedEmailGuard),
    ApiForbiddenResponse({ description: EMAIL_NOT_VERIFIED_MESSAGE }),
  );
