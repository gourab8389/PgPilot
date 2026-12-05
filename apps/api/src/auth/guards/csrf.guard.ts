import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { Env } from '../../config/env.schema';
import { ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE } from '../auth.constants';
import { bearerToken } from './jwt-auth.guard';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Global CSRF check for cookie-authenticated requests: an unsafe method sent with a session
 * cookie must come from an allowed origin (Origin header, falling back to Referer).
 * Requests authenticated with an Authorization: Bearer header are exempt, because browsers
 * never attach that header automatically.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  private readonly allowedOrigins: Set<string>;

  constructor(config: ConfigService<Env, true>) {
    this.allowedOrigins = new Set(
      config.get('CORS_ORIGINS', { infer: true }).map((origin) => new URL(origin).origin),
    );
  }

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<Request>();

    if (SAFE_METHODS.has(req.method) || bearerToken(req)) return true;
    const cookies = req.cookies as Record<string, unknown> | undefined;
    if (!cookies?.[ACCESS_TOKEN_COOKIE] && !cookies?.[REFRESH_TOKEN_COOKIE]) return true;

    const origin = originOf(req.get('origin')) ?? originOf(req.get('referer'));
    if (origin && this.allowedOrigins.has(origin)) return true;
    throw new ForbiddenException('Cross-site request rejected');
  }
}
