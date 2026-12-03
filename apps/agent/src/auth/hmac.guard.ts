import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  RawBodyRequest,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AGENT_NONCE_HEADER, AGENT_SIGNATURE_HEADER, AGENT_TIMESTAMP_HEADER } from '@pg-pilot/types';
import { verifyAgentSignature } from '@pg-pilot/types/agent-signing';
import { Request } from 'express';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import { IS_PUBLIC } from './public.decorator';
import { ReplayCache } from './replay-cache';

const MESSAGES = {
  missing: 'Missing signature headers',
  malformed: 'Malformed signature headers',
  expired: 'Request timestamp is outside the accepted window',
  invalid: 'Invalid signature',
  replayed: 'Request was already used',
} as const;

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' ? value : undefined;
}

/** Requires a valid HMAC signature (see @pg-pilot/types agent-protocol) on every non-public route. */
@Injectable()
export class HmacGuard implements CanActivate {
  constructor(
    @Inject(AGENT_ENV) private readonly env: AgentEnv,
    private readonly reflector: Reflector,
    private readonly replays: ReplayCache,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<RawBodyRequest<Request>>();
    const timestamp = header(req, AGENT_TIMESTAMP_HEADER);
    const signature = header(req, AGENT_SIGNATURE_HEADER);
    const tableStream =
      req.method === 'POST' &&
      /^\/v1\/instances\/[0-9a-f-]+\/tables\/import\/(validate|run)$/.test(req.originalUrl) &&
      req.headers['content-type'] === 'application/x-spernix-table-stream';
    const metadata = tableStream ? header(req, 'x-spernix-table-metadata') : undefined;
    if (tableStream && (!metadata || metadata.length > 8192)) this.reject('malformed');
    const result = verifyAgentSignature(
      this.env.AGENT_SHARED_SECRET,
      { method: req.method, path: req.originalUrl, body: metadata ?? req.rawBody ?? '' },
      timestamp,
      signature,
      Date.now(),
      header(req, AGENT_NONCE_HEADER),
    );
    if (result !== 'ok') this.reject(result);
    if (!this.replays.remember(signature!, Number(timestamp))) this.reject('replayed');
    return true;
  }

  private reject(reason: keyof typeof MESSAGES): never {
    throw new UnauthorizedException({ error: 'unauthorized', message: MESSAGES[reason] });
  }
}
