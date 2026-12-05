import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { ACCESS_TOKEN_COOKIE } from '../auth.constants';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { AccessTokenRevocationService } from '../session/access-token-revocation.service';

const INVALID_TOKEN_MESSAGE = 'Invalid or expired access token';

/** Returns the bearer token from the Authorization header, if any. */
export function bearerToken(req: Request): string | undefined {
  const [scheme, token] = req.get('authorization')?.split(' ') ?? [];
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined;
}

/**
 * Global guard: every route requires a valid access token unless marked @Public().
 * The token comes from `Authorization: Bearer` (SDKs, API clients) or the spx_at cookie.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly revocation: AccessTokenRevocationService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const token = bearerToken(req) ?? (req.cookies?.[ACCESS_TOKEN_COOKIE] as string | undefined);
    if (!token) throw new UnauthorizedException('Authentication required');

    let payload: { sub?: unknown; iat?: unknown };
    try {
      payload = await this.jwt.verifyAsync<{ sub?: unknown; iat?: unknown }>(token);
    } catch {
      throw new UnauthorizedException(INVALID_TOKEN_MESSAGE);
    }
    if (typeof payload.sub !== 'string' || typeof payload.iat !== 'number') {
      throw new UnauthorizedException(INVALID_TOKEN_MESSAGE);
    }
    // Fails closed: if Redis is unreachable the request errors rather than skipping the check.
    if (await this.revocation.isRevoked(payload.sub, payload.iat)) {
      throw new UnauthorizedException(INVALID_TOKEN_MESSAGE);
    }
    req.user = { id: payload.sub };
    return true;
  }
}
