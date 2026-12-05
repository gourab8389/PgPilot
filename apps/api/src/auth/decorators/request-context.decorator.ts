import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { RequestContext } from '../auth.types';

const MAX_USER_AGENT_LENGTH = 512;

/** Injects the caller's IP, user agent and request id. */
export const ReqContext = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestContext => {
    const req = ctx.switchToHttp().getRequest<Request>();
    return {
      ip: req.ip ?? null,
      userAgent: req.get('user-agent')?.slice(0, MAX_USER_AGENT_LENGTH) ?? null,
      requestId: req.id ? String(req.id) : undefined,
    };
  },
);
